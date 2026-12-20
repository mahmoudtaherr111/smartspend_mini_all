import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/preferences.dart';
import 'audio_recorder_service.dart';

/// Provides the active [AudioRecorderService] instance.
final audioRecorderServiceProvider = Provider<AudioRecorderService>((ref) {
  final service = DeviceAudioRecorderService();
  ref.onDispose(service.dispose);
  return service;
});

class TapToRecordNotifier extends Notifier<bool> {
  @override
  bool build() => !ref.read(initialPreferencesProvider).holdToRecord;

  /// Switches the mode and keeps it on the phone, so it survives closing the app.
  void toggle() => setMode(!state);

  void setMode(bool value) {
    state = value;
    final store = ref.read(preferencesStoreProvider);
    unawaited(
      store
          .read()
          .then((saved) => store.write(saved.copyWith(holdToRecord: !value)))
          .catchError((Object _) {}),
    );
  }
}

/// Whether the mic records with one tap to start and one to send (the default, as most apps do), or only while held
/// (the switch in the composer turns it off, and the phone keeps the choice). Accessibility Rule 12.2.
final tapToRecordModeProvider = NotifierProvider<TapToRecordNotifier, bool>(
  TapToRecordNotifier.new,
);
