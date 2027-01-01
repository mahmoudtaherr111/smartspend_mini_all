import AVFoundation
import Flutter
import Foundation
import UIKit

/// A flag the audio thread reads while the main thread sets it.
private final class Flag {
  private let lock = NSLock()
  private var stored = false

  var value: Bool {
    get {
      lock.lock()
      defer { lock.unlock() }
      return stored
    }
    set {
      lock.lock()
      stored = newValue
      lock.unlock()
    }
  }
}

/// One call's audio on iOS: ONE `AVAudioEngine` for the microphone and for the assistant's voice, with voice
/// processing (echo cancellation, noise suppression, gain) on the input, so the canceller knows what the speaker
/// plays. The session is `.playAndRecord` in `.voiceChat` mode.
///
/// - Capture: the input tap is cut to mono, converted to 16 kHz PCM16 and handed out in 20 ms frames.
/// - Playback: 24 kHz mono PCM16 chunks become buffers on an `AVAudioPlayerNode`; playing starts once the jitter
///   cushion is queued (or 150 ms after the first chunk, for a short answer).
/// - Route changes, interruptions (a phone call) and a media services reset are reported as events.
///
/// Every method is called on the main thread. `emit` may be called from any thread and hops to the main thread itself.
final class CallAudioEngine {
  private static let frameSamples = 320
  private static let outputRate = 24_000.0
  private static let maxCushionWait = 0.15
  /// Wait briefly after the last scheduled buffer finishes before reporting playback drained, so a short network gap
  /// mid-sentence does not drop the speech detector out of barge-in protection and let speaker echo cut the reply off.
  private static let drainGraceSeconds = 0.15
  /// Smooth output gain (+5.1 dB) applied before AVAudioPlayerNode so .voiceChat + VPIO sounds clear on iPhone speaker
  /// while hardware echo cancellation still receives the exact boosted playback reference.
  private static let playbackGain: Float = 1.8

  private let emit: (CallAudioEvent) -> Void
  private let muted = Flag()
  private let interrupted = Flag()

  private var config: CallAudioConfig?
  private var engine: AVAudioEngine?
  private var player: AVAudioPlayerNode?
  private var converter: AVAudioConverter?
  private var monoInputFormat: AVAudioFormat?
  private let targetFormat = AVAudioFormat(
    commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: false)!
  private let playbackFormat = AVAudioFormat(
    commonFormat: .pcmFormatFloat32, sampleRate: CallAudioEngine.outputRate, channels: 1, interleaved: false)!

  /// Bytes of 16 kHz PCM16 waiting for the rest of their frame; touched only by the audio thread.
  private var pending = Data()

  private var running = false
  private var restarting = false
  private var desiredRoute = CallAudioRoute.speaker
  private var observers: [NSObjectProtocol] = []

  // Playback state (main thread).
  private var generation = 0
  private var scheduled = 0
  private var queuedFrames = 0
  private var playing = false
  private var carry: UInt8?
  private var cushionTimer: Timer?
  private var drainTimer: Timer?

  init(emit: @escaping (CallAudioEvent) -> Void) {
    self.emit = emit
  }

  var isRunning: Bool { running }

  // MARK: Start and stop

  func start(config: CallAudioConfig) throws {
    if running { stop() }
    self.config = config
    desiredRoute = config.startOnSpeaker ? .speaker : .earpiece
    muted.value = false
    interrupted.value = false
    voiceProcessingOff = false
    do {
      try configureSession(config)
      do {
        try buildEngine(voiceProcessing: true)
      } catch {
        // Some devices and routes refuse the engine with voice processing on. The call still needs to be heard: try
        // once more without it (no echo canceller, the app's detector then works on louder speech).
        teardownEngine()
        try buildEngine(voiceProcessing: false)
        voiceProcessingOff = true
      }
    } catch {
      stop()
      throw error
    }
    running = true
    observe()
    emitRoute()
  }

  func stop() {
    running = false
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers.removeAll()
    cushionTimer?.invalidate()
    cushionTimer = nil
    drainTimer?.invalidate()
    drainTimer = nil
    teardownEngine()
    generation += 1
    scheduled = 0
    queuedFrames = 0
    playing = false
    carry = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  func setMuted(_ value: Bool) {
    muted.value = value
  }

  func resumeAudio() -> Bool {
    guard running else { return false }
    if !interrupted.value {
      return engine?.isRunning == true || restartEngine(rebuild: false)
    }
    do {
      try AVAudioSession.sharedInstance().setActive(true)
    } catch {
      return false
    }
    guard restartEngine(rebuild: false), engine?.isRunning == true else {
      return false
    }
    interrupted.value = false
    emit(InterruptionEvent(began: false))
    return true
  }

  // MARK: Session and engine

  private func configureSession(_ config: CallAudioConfig) throws {
    let session = AVAudioSession.sharedInstance()
    var options: AVAudioSession.CategoryOptions = []
    if config.allowBluetooth { options.insert(.allowBluetooth) }
    if desiredRoute == .speaker { options.insert(.defaultToSpeaker) }
    try step("category") { try session.setCategory(.playAndRecord, mode: .voiceChat, options: options) }
    // A preference only: a device that keeps its own buffer still runs the call.
    try? session.setPreferredIOBufferDuration(0.02)
    try step("activate") { try session.setActive(true) }
    // Apply loudspeaker before the engine starts, never after, so VPIO initializes on the right port instead of
    // firing an immediate route/configuration change that tears down the audio graph.
    if desiredRoute == .speaker, !availableRoutes().contains(.wired), !availableRoutes().contains(.bluetooth) {
      try? session.overrideOutputAudioPort(.speaker)
    }
  }

  /// Runs one step of the start; a failure names the step and the system's own error domain and code.
  private func step(_ name: String, _ body: () throws -> Void) throws {
    do {
      try body()
    } catch {
      let ns = error as NSError
      throw CallAudioFailure.code("\(name):\(ns.domain):\(ns.code)")
    }
  }

  /// True when the engine runs without voice processing because the device refused it.
  private(set) var voiceProcessingOff = false

  private func buildEngine(voiceProcessing: Bool = true) throws {
    let engine = AVAudioEngine()
    let capture = config?.captureMicrophone ?? true

    let player = AVAudioPlayerNode()
    engine.attach(player)

    if capture && voiceProcessing {
      // Voice processing (VPIO) removes the assistant's voice from the microphone; iOS requires enabling it on both
      // input and output nodes before connecting the graph, otherwise AVAudioPlayerNode playback can go silent.
      try step("voice-processing-in") { try engine.inputNode.setVoiceProcessingEnabled(true) }
      try step("voice-processing-out") { try engine.outputNode.setVoiceProcessingEnabled(true) }
    }

    let mixer = engine.mainMixerNode
    player.volume = 1.0
    mixer.volume = 1.0
    engine.connect(player, to: mixer, format: playbackFormat)
    engine.connect(mixer, to: engine.outputNode, format: nil)

    if capture {
      let input = engine.inputNode
      let inputFormat = input.outputFormat(forBus: 0)
      guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0,
        let mono = AVAudioFormat(
          commonFormat: .pcmFormatFloat32, sampleRate: inputFormat.sampleRate, channels: 1, interleaved: false),
        let converter = AVAudioConverter(from: mono, to: targetFormat)
      else {
        throw CallAudioFailure.code("microphone-unsupported")
      }
      monoInputFormat = mono
      self.converter = converter
      pending.removeAll(keepingCapacity: true)
      input.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { [weak self] buffer, _ in
        self?.handleInput(buffer)
      }
    }

    // Kept before starting, so a failed start is torn down with its tap.
    self.engine = engine
    engine.prepare()
    try step(voiceProcessing ? "engine-start" : "engine-start-plain") { try engine.start() }
    self.player = player
  }

  private func teardownEngine() {
    player?.stop()
    if converter != nil { engine?.inputNode.removeTap(onBus: 0) }
    engine?.stop()
    player = nil
    engine = nil
    converter = nil
    monoInputFormat = nil
  }

  /// The engine stopped under us (a route or configuration change) or media services were reset: start again.
  @discardableResult
  private func restartEngine(rebuild: Bool) -> Bool {
    guard running, !restarting, let config else { return false }
    restarting = true
    defer { restarting = false }
    if !rebuild {
      if let engine, engine.isRunning {
        emitRoute()
        return true
      }
      if let engine {
        do {
          try engine.start()
          if engine.isRunning {
            emitRoute()
            emit(EngineRestartedEvent())
            return true
          }
        } catch {
          // Fall back once to a full graph rebuild below when restarting the existing engine fails.
        }
      }
    }
    return rebuildEngineGraph(config: config)
  }

  private func rebuildEngineGraph(config: CallAudioConfig) -> Bool {
    do {
      teardownEngine()
      try configureSession(config)
      do {
        try buildEngine(voiceProcessing: !voiceProcessingOff)
      } catch {
        teardownEngine()
        try buildEngine(voiceProcessing: false)
        voiceProcessingOff = true
      }
      generation += 1
      scheduled = 0
      queuedFrames = 0
      playing = false
      drainTimer?.invalidate()
      drainTimer = nil
      guard engine?.isRunning == true else {
        emit(CallAudioErrorEvent(code: "engine-restart-failed:not-running"))
        return false
      }
      emitRoute()
      emit(EngineRestartedEvent())
      return true
    } catch {
      emit(CallAudioErrorEvent(code: "engine-restart-failed:\(CallAudioEngine.describe(error))"))
      return false
    }
  }

  // MARK: Capture

  /// Runs on the audio thread: channel 0 -> 16 kHz PCM16 -> 20 ms frames.
  private func handleInput(_ buffer: AVAudioPCMBuffer) {
    if muted.value || interrupted.value {
      pending.removeAll(keepingCapacity: true)
      return
    }
    guard let channel = buffer.floatChannelData?[0], let mono = monoInputFormat, let converter,
      let source = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: buffer.frameLength)
    else { return }
    source.frameLength = buffer.frameLength
    memcpy(source.floatChannelData![0], channel, Int(buffer.frameLength) * MemoryLayout<Float>.size)

    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * 16_000 / mono.sampleRate) + 32
    guard let converted = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }
    var supplied = false
    var failure: NSError?
    converter.convert(to: converted, error: &failure) { _, status in
      if supplied {
        status.pointee = .noDataNow
        return nil
      }
      supplied = true
      status.pointee = .haveData
      return source
    }
    guard failure == nil, converted.frameLength > 0, let samples = converted.int16ChannelData?[0] else { return }
    pending.append(Data(bytes: samples, count: Int(converted.frameLength) * 2))

    let frameBytes = CallAudioEngine.frameSamples * 2
    while pending.count >= frameBytes {
      let frame = pending.prefix(frameBytes)
      pending.removeFirst(frameBytes)
      let event = MicFrameEvent(pcm16: FlutterStandardTypedData(bytes: Data(frame)))
      emit(event)
    }
  }

  // MARK: Playback

  func play(_ data: Data) {
    guard running, let player, let config else { return }
    drainTimer?.invalidate()
    drainTimer = nil
    var bytes = [UInt8]()
    bytes.reserveCapacity(data.count + 1)
    if let held = carry { bytes.append(held) }
    bytes.append(contentsOf: data)
    carry = nil
    if bytes.count % 2 == 1 { carry = bytes.removeLast() }
    let frames = bytes.count / 2
    guard frames > 0,
      let buffer = AVAudioPCMBuffer(pcmFormat: playbackFormat, frameCapacity: AVAudioFrameCount(frames))
    else { return }
    buffer.frameLength = AVAudioFrameCount(frames)
    let out = buffer.floatChannelData![0]
    for index in 0..<frames {
      let sample = Int16(bitPattern: UInt16(bytes[index * 2]) | UInt16(bytes[index * 2 + 1]) << 8)
      let boosted = (Float(sample) / 32768.0) * CallAudioEngine.playbackGain
      if boosted > 0.8 {
        out[index] = 0.8 + 0.18 * tanh((boosted - 0.8) / 0.18)
      } else if boosted < -0.8 {
        out[index] = -0.8 + 0.18 * tanh((boosted + 0.8) / 0.18)
      } else {
        out[index] = boosted
      }
    }

    let current = generation
    scheduled += 1
    queuedFrames += frames
    player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
      DispatchQueue.main.async { self?.bufferPlayed(generation: current) }
    }

    if playing {
      if let engine, !engine.isRunning { try? engine.start() }
      if !player.isPlaying { player.play() }
    } else {
      let cushion = Int(Double(config.playbackCushionMillis) / 1000 * CallAudioEngine.outputRate)
      if queuedFrames >= cushion {
        startPlaying()
      } else if cushionTimer == nil {
        cushionTimer = Timer.scheduledTimer(withTimeInterval: CallAudioEngine.maxCushionWait, repeats: false) {
          [weak self] _ in
          self?.cushionTimer = nil
          self?.startPlaying()
        }
      }
    }
  }

  func flushPlayback() {
    generation += 1
    cushionTimer?.invalidate()
    cushionTimer = nil
    drainTimer?.invalidate()
    drainTimer = nil
    player?.stop()
    scheduled = 0
    queuedFrames = 0
    playing = false
    carry = nil
  }

  private func startPlaying() {
    cushionTimer?.invalidate()
    cushionTimer = nil
    guard running, let player, scheduled > 0 else { return }
    if let engine, !engine.isRunning { try? engine.start() }
    if !player.isPlaying { player.play() }
    playing = true
  }

  private func bufferPlayed(generation played: Int) {
    guard played == generation, scheduled > 0 else { return }
    scheduled -= 1
    if scheduled == 0 {
      queuedFrames = 0
      playing = false
      player?.pause()
      drainTimer?.invalidate()
      drainTimer = Timer.scheduledTimer(withTimeInterval: CallAudioEngine.drainGraceSeconds, repeats: false) {
        [weak self] _ in
        guard let self, self.running, self.generation == played, self.scheduled == 0 else { return }
        self.drainTimer = nil
        self.emit(PlaybackDrainedEvent())
      }
    }
  }

  // MARK: Routes

  func setRoute(_ route: CallAudioRoute) {
    if route == .speaker || route == .earpiece { desiredRoute = route }
    applyRoute(route)
    emitRoute()
  }

  private func applyRoute(_ route: CallAudioRoute) {
    let session = AVAudioSession.sharedInstance()
    let inputs = session.availableInputs ?? []
    var options: AVAudioSession.CategoryOptions = []
    if config?.allowBluetooth == true { options.insert(.allowBluetooth) }
    if route == .speaker { options.insert(.defaultToSpeaker) }
    do {
      switch route {
      case .speaker:
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
        try session.overrideOutputAudioPort(.speaker)
      case .earpiece:
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
        try session.overrideOutputAudioPort(.none)
        try session.setPreferredInput(inputs.first { $0.portType == .builtInMic })
      case .bluetooth:
        try session.overrideOutputAudioPort(.none)
        try session.setPreferredInput(inputs.first { $0.portType == .bluetoothHFP })
      case .wired:
        try session.overrideOutputAudioPort(.none)
        try session.setPreferredInput(inputs.first { $0.portType == .headsetMic })
      }
    } catch {
      // The route stays as the system chose it; the person hears the call either way.
    }
  }

  func currentRoute() -> CallAudioRoute {
    let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
    for port in outputs {
      switch port.portType {
      case .builtInSpeaker: return .speaker
      case .builtInReceiver: return .earpiece
      case .bluetoothHFP, .bluetoothA2DP, .bluetoothLE: return .bluetooth
      case .headphones, .headsetMic, .usbAudio: return .wired
      default: continue
      }
    }
    return desiredRoute
  }

  func availableRoutes() -> [CallAudioRoute] {
    let session = AVAudioSession.sharedInstance()
    var routes: [CallAudioRoute] = [.speaker]
    if UIDevice.current.userInterfaceIdiom == .phone { routes.append(.earpiece) }
    let inputs = session.availableInputs ?? []
    if config?.allowBluetooth == true, inputs.contains(where: { $0.portType == .bluetoothHFP }) {
      routes.append(.bluetooth)
    }
    let wired = session.currentRoute.outputs.contains { $0.portType == .headphones || $0.portType == .usbAudio }
      || inputs.contains { $0.portType == .headsetMic }
    if wired { routes.append(.wired) }
    return routes
  }

  private func emitRoute() {
    emit(RouteChangedEvent(route: currentRoute(), available: availableRoutes()))
  }

  // MARK: System notifications

  private func observe() {
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    observers.append(
      center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) {
        [weak self] note in
        guard let self, self.running else { return }
        let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
        let reason = raw.flatMap(AVAudioSession.RouteChangeReason.init(rawValue:))
        switch reason {
        case .newDeviceAvailable:
          let available = self.availableRoutes()
          if available.contains(.wired) {
            self.applyRoute(.wired)
          } else if available.contains(.bluetooth) {
            self.applyRoute(.bluetooth)
          }
        case .oldDeviceUnavailable:
          // The system drops the loudspeaker override when a headset goes away; ask for the person's choice again.
          if self.currentRoute() != self.desiredRoute, !self.availableRoutes().contains(.wired) {
            self.applyRoute(self.desiredRoute)
          }
        default:
          break
        }
        self.emitRoute()
      })
    observers.append(
      center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) {
        [weak self] note in
        guard let self, self.running else { return }
        let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        switch raw.flatMap(AVAudioSession.InterruptionType.init(rawValue:)) {
        case .began:
          self.interrupted.value = true
          self.flushPlayback()
          self.emit(InterruptionEvent(began: true))
        case .ended:
          do {
            try AVAudioSession.sharedInstance().setActive(true)
          } catch {
            return
          }
          guard self.restartEngine(rebuild: false), self.engine?.isRunning == true else { return }
          self.interrupted.value = false
          self.emit(InterruptionEvent(began: false))
        default:
          break
        }
      })
    observers.append(
      center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) {
        [weak self] _ in
        self?.restartEngine(rebuild: true)
      })
    observers.append(
      center.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: .main) {
        [weak self] _ in
        guard let self, self.running, let engine = self.engine, !engine.isRunning else { return }
        self.restartEngine(rebuild: true)
      })
  }
}

enum CallAudioFailure: Error {
  case code(String)
}

extension CallAudioEngine {
  /// A short code for an error: a step's own code, or the system's domain and number. Never content.
  static func describe(_ error: Error) -> String {
    if case let CallAudioFailure.code(code) = error { return code }
    let ns = error as NSError
    return "\(ns.domain):\(ns.code)"
  }
}
