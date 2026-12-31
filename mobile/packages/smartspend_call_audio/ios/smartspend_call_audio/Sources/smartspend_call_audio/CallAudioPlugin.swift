import AVFoundation
import Flutter
import UIKit

/// Forwards what the engine reports to the Dart side's event stream.
private final class CallEventsHandler: CallEventsStreamHandler {
  weak var plugin: CallAudioPlugin?

  override func onListen(withArguments arguments: Any?, sink: PigeonEventSink<CallAudioEvent>) {
    plugin?.eventSink = sink
  }

  override func onCancel(withArguments arguments: Any?) {
    plugin?.eventSink = nil
  }
}

/// Answers the Dart side of smartspend_call_audio (pigeons/call_audio_api.dart) on iOS: the microphone permission,
/// the one `CallAudioEngine` of the call, and the stream of events to Dart.
public class CallAudioPlugin: NSObject, FlutterPlugin, CallAudioHostApi {
  fileprivate var eventSink: PigeonEventSink<CallAudioEvent>?
  private var engine: CallAudioEngine?
  private let eventsHandler = CallEventsHandler()

  public static func register(with registrar: FlutterPluginRegistrar) {
    let plugin = CallAudioPlugin()
    CallAudioHostApiSetup.setUp(binaryMessenger: registrar.messenger(), api: plugin)
    plugin.eventsHandler.plugin = plugin
    CallEventsStreamHandler.register(with: registrar.messenger(), streamHandler: plugin.eventsHandler)
  }

  func capabilities() throws -> CallAudioCapabilities {
    let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String] ?? []
    return CallAudioCapabilities(
      echoCancellation: true,
      noiseSuppression: true,
      automaticGain: true,
      keepsRunningInBackground: modes.contains("audio"),
      canChooseRoute: true,
      bluetoothNeedsPermission: false,
      platformVersion: Int64(ProcessInfo.processInfo.operatingSystemVersion.majorVersion))
  }

  func microphonePermission() throws -> MicrophonePermission {
    if #available(iOS 17.0, *) {
      switch AVAudioApplication.shared.recordPermission {
      case .granted: return .granted
      case .denied: return .denied
      default: return .notDetermined
      }
    }
    switch AVAudioSession.sharedInstance().recordPermission {
    case .granted: return .granted
    case .denied: return .denied
    default: return .notDetermined
    }
  }

  func requestMicrophonePermission() async throws -> MicrophonePermission {
    let granted: Bool = await withCheckedContinuation { continuation in
      if #available(iOS 17.0, *) {
        AVAudioApplication.requestRecordPermission { continuation.resume(returning: $0) }
      } else {
        AVAudioSession.sharedInstance().requestRecordPermission { continuation.resume(returning: $0) }
      }
    }
    return granted ? .granted : .denied
  }

  func requestBluetoothPermission() async throws -> Bool {
    // iOS lists a Bluetooth headset without asking.
    return true
  }

  func start(config: CallAudioConfig) async throws {
    try await MainActor.run {
      let allowed = try self.microphonePermission() == .granted
      guard allowed || !config.captureMicrophone else {
        throw PigeonError(code: "microphone-denied", message: "The microphone is not allowed", details: nil)
      }
      self.engine?.stop()
      let created = CallAudioEngine { [weak self] event in
        DispatchQueue.main.async { self?.eventSink?.success(event) }
      }
      do {
        try created.start(config: config)
      } catch {
        throw PigeonError(code: "audio-start-failed", message: CallAudioEngine.describe(error), details: nil)
      }
      self.engine = created
    }
  }

  func stop() throws {
    engine?.stop()
    engine = nil
  }

  func setMuted(muted: Bool) throws {
    engine?.setMuted(muted)
  }

  func setRoute(route: CallAudioRoute) throws {
    engine?.setRoute(route)
  }

  func play(pcm16: FlutterStandardTypedData) throws {
    engine?.play(pcm16.data)
  }

  func flushPlayback() throws {
    engine?.flushPlayback()
  }

  func resumeAudio() throws -> Bool {
    return engine?.resumeAudio() ?? false
  }
}
