// The iPhone's waiting bank messages hold raw message text. iOS backs up UserDefaults (App Group ones too) to iCloud,
// so the text waits in CaptureSharedStore's files, excluded from backups, and nowhere else. No iOS simulator runs in
// CI or on the development machine, so this reads the Swift sources: it would have caught the queue and the
// hand-off being written to UserDefaults.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

const _store = 'ios/bank_capture/Sources/bank_capture/CaptureSharedStore.swift';
const _plugin = 'ios/bank_capture/Sources/bank_capture/BankCapturePlugin.swift';
const _intent = '../../app/ios/Runner/RecordBankMessageIntent.swift';
const _bridge = '../../app/ios/Runner/AppDelegate.swift';

String _read(String path) => File(path).readAsStringSync();

void main() {
  test('the waiting messages live in files excluded from backups', () {
    final store = _read(_store);
    expect(store, contains('isExcludedFromBackup = true'));
    expect(
      store,
      contains('completeFileProtectionUntilFirstUserAuthentication'),
    );
    // A UserDefaults write would put message text back into the backup; the store only reads and removes the keys
    // earlier builds left there.
    expect(RegExp(r'defaults\.set\(').hasMatch(store), isFalse);
  });

  test('no iOS code writes message text to UserDefaults', () {
    for (final path in [_plugin, _intent, _bridge]) {
      final source = _read(path);
      expect(
        source,
        isNot(contains('pendingSignals')),
        reason: '$path keeps the queue outside CaptureSharedStore',
      );
      expect(
        source,
        isNot(contains('pendingSharedText')),
        reason: '$path keeps the hand-off outside CaptureSharedStore',
      );
    }
    expect(_read(_intent), contains('CaptureSharedStore.enqueue('));
    // A bank SMS waits for capture to connect and goes the capture way; it is never handed to the typed-entry
    // reader, which would cost a bigger model call and lose all but the newest message.
    expect(_read(_intent), isNot(contains('CaptureSharedStore.storeHandoff(')));
    expect(_read(_bridge), contains('CaptureSharedStore.takeHandoff()'));
  });

  test('signing out and a new account empty what waits', () {
    final plugin = _read(_plugin);
    final disconnect = plugin.substring(plugin.indexOf('func disconnect()'));
    expect(
      disconnect.substring(0, disconnect.indexOf('\n  }')),
      allOf(
        contains('CaptureSharedStore.clearQueue()'),
        contains('CaptureSharedStore.clearHandoff()'),
      ),
    );
    final connect = plugin.substring(plugin.indexOf('func connect('));
    expect(
      connect.substring(0, connect.indexOf('\n  }')),
      contains('CaptureSharedStore.clearQueue()'),
    );
  });
}
