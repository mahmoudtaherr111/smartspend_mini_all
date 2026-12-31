import 'dart:async';
import 'dart:typed_data';

import 'package:smartspend_call_audio/smartspend_call_audio.dart';

/// The phone's call audio for tests: it makes no sound, records what the app asked of it, and plays the part of the
/// microphone when the test calls [emitFrame].
class FakeCallAudio implements CallAudio {
  FakeCallAudio({
    this.permission = MicrophonePermission.granted,
    this.echoCancellation = true,
    this.keepsRunningInBackground = true,
  });

  MicrophonePermission permission;
  bool echoCancellation;
  bool keepsRunningInBackground;

  /// Makes `start` fail, as a microphone another app holds does.
  Object? startError;

  final configs = <CallAudioConfig>[];
  final played = <Uint8List>[];
  final routes = <CallAudioRoute>[];
  final mutes = <bool>[];
  int flushes = 0;
  int stops = 0;
  int resumeCalls = 0;
  bool resumeSucceeds = true;
  bool running = false;

  final _events = StreamController<CallAudioEvent>.broadcast();

  @override
  Stream<CallAudioEvent> get events => _events.stream;

  @override
  Future<CallAudioCapabilities> capabilities() async => CallAudioCapabilities(
    echoCancellation: echoCancellation,
    noiseSuppression: true,
    automaticGain: true,
    keepsRunningInBackground: keepsRunningInBackground,
    canChooseRoute: true,
    bluetoothNeedsPermission: false,
    platformVersion: 34,
  );

  @override
  Future<MicrophonePermission> microphonePermission() async => permission;

  @override
  Future<MicrophonePermission> requestMicrophonePermission() async =>
      permission;

  @override
  Future<bool> requestBluetoothPermission() async => true;

  @override
  Future<void> start(CallAudioConfig config) async {
    final error = startError;
    if (error != null) throw error;
    configs.add(config);
    running = true;
  }

  @override
  Future<void> stop() async {
    running = false;
    stops += 1;
  }

  @override
  Future<void> setMuted(bool muted) async => mutes.add(muted);

  @override
  Future<void> setRoute(CallAudioRoute route) async => routes.add(route);

  @override
  Future<void> play(Uint8List pcm16) async => played.add(pcm16);

  @override
  Future<void> flushPlayback() async => flushes += 1;

  @override
  Future<bool> resumeAudio() async {
    resumeCalls += 1;
    if (!running || !resumeSucceeds) return false;
    emit(InterruptionEvent(began: false));
    return true;
  }

  void emit(CallAudioEvent event) => _events.add(event);

  /// One 20 ms frame of the microphone at [amplitude] (0 is silence, up to 32767).
  void emitFrame(int amplitude) {
    final samples = Int16List(320);
    for (var i = 0; i < samples.length; i++) {
      samples[i] = i.isEven ? amplitude : -amplitude;
    }
    emit(MicFrameEvent(pcm16: samples.buffer.asUint8List()));
  }
}
