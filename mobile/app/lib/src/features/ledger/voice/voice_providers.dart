import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'audio_recorder_service.dart';

/// Provides the active [AudioRecorderService] instance.
final audioRecorderServiceProvider = Provider<AudioRecorderService>((ref) {
  final service = DeviceAudioRecorderService();
  ref.onDispose(service.dispose);
  return service;
});

class TapToRecordNotifier extends Notifier<bool> {
  @override
  bool build() => true;

  void toggle() => state = !state;
  void setMode(bool value) => state = value;
}

/// Whether the mic records with one tap to start and one to send (the default, as most apps do), or only while held
/// (the switch in the composer turns it off). Accessibility Rule 12.2.
final tapToRecordModeProvider = NotifierProvider<TapToRecordNotifier, bool>(
  TapToRecordNotifier.new,
);
