/// The live call's audio, in one native engine per platform: the microphone (16 kHz, 20 ms frames), the assistant's
/// voice (24 kHz) and the phone's echo cancellation share it, so the canceller knows what the speaker plays. The
/// rules of the call (when to send audio, when to interrupt) live in the app; see
/// docs/decisions/0022-flutter-mobile-app.md and mobile/README.md.
library;

import 'dart:typed_data';

import 'src/call_audio_api.g.dart' as api;

export 'src/call_audio_api.g.dart'
    show
        CallAudioCapabilities,
        CallAudioConfig,
        CallAudioErrorEvent,
        CallAudioEvent,
        CallAudioRoute,
        EndRequestedEvent,
        EngineRestartedEvent,
        InterruptionEvent,
        MicFrameEvent,
        MicrophonePermission,
        PlaybackDrainedEvent,
        RouteChangedEvent;

/// Samples per second of the microphone frames, and the length of one frame.
const callInputSampleRate = 16000;
const callInputFrameSamples = 320;

/// Samples per second of the assistant's voice that [CallAudio.play] takes.
const callOutputSampleRate = 24000;

/// The native calls the live call makes. The app talks to this interface, so its tests answer it in Dart.
abstract interface class CallAudio {
  factory CallAudio() = _PigeonCallAudio;

  Future<api.CallAudioCapabilities> capabilities();

  Future<api.MicrophonePermission> microphonePermission();

  /// Shows the system prompt when it can still be shown.
  Future<api.MicrophonePermission> requestMicrophonePermission();

  /// Android 12 and newer: asks to list Bluetooth headsets. True when granted; always true elsewhere.
  Future<bool> requestBluetoothPermission();

  /// Starts the engine: the microphone sends [events] `MicFrameEvent`s until [stop]. Throws a `PlatformException`
  /// when the microphone is refused or taken, or the audio system cannot start.
  Future<void> start(api.CallAudioConfig config);

  Future<void> stop();

  Future<void> setMuted(bool muted);

  Future<void> setRoute(api.CallAudioRoute route);

  /// Queues 24 kHz mono PCM16 (little endian) of the assistant's voice.
  Future<void> play(Uint8List pcm16);

  /// Drops everything queued and stops at once.
  Future<void> flushPlayback();

  /// Reclaims audio focus or reactivates the session after an interruption. True when capture can continue.
  Future<bool> resumeAudio();

  /// Microphone frames and engine events, from the moment the engine starts. A broadcast stream.
  Stream<api.CallAudioEvent> get events;
}

class _PigeonCallAudio implements CallAudio {
  _PigeonCallAudio() : _api = api.CallAudioHostApi();

  final api.CallAudioHostApi _api;
  Stream<api.CallAudioEvent>? _events;

  @override
  Future<api.CallAudioCapabilities> capabilities() => _api.capabilities();

  @override
  Future<api.MicrophonePermission> microphonePermission() =>
      _api.microphonePermission();

  @override
  Future<api.MicrophonePermission> requestMicrophonePermission() =>
      _api.requestMicrophonePermission();

  @override
  Future<bool> requestBluetoothPermission() =>
      _api.requestBluetoothPermission();

  @override
  Future<void> start(api.CallAudioConfig config) => _api.start(config);

  @override
  Future<void> stop() => _api.stop();

  @override
  Future<void> setMuted(bool muted) => _api.setMuted(muted);

  @override
  Future<void> setRoute(api.CallAudioRoute route) => _api.setRoute(route);

  @override
  Future<void> play(Uint8List pcm16) => _api.play(pcm16);

  @override
  Future<void> flushPlayback() => _api.flushPlayback();

  @override
  Future<bool> resumeAudio() => _api.resumeAudio();

  @override
  Stream<api.CallAudioEvent> get events => _events ??= api.callEvents();
}
