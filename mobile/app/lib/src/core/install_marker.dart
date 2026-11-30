import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';

/// Tells the first start of an installation from every later one.
///
/// iOS keeps Keychain items when the app is deleted, so a reinstalled app would find the previous session, the app
/// lock's record and its PIN key, and open signed in to an account the person may have left. Files in Application
/// Support go with the app on both platforms, so a file there marks this installation. `SessionController` asks at
/// startup and, on a first start, forgets the session; `AppLock` follows and removes the lock with its keys.
abstract interface class InstallMarker {
  /// True on the first start of this installation, until [markStarted].
  Future<bool> isFirstStart();

  /// Records that this installation has started.
  Future<void> markStarted();
}

class FileInstallMarker implements InstallMarker {
  FileInstallMarker([this._directory = getApplicationSupportDirectory]);

  static const fileName = 'installation';

  /// Files a build of this installation from before the marker leaves beside it (the ledger copy, the phone's
  /// preferences): with one of them, the app was updated, not installed again.
  static const _earlierFiles = ['ledger.json', 'preferences.json'];

  final Future<Directory> Function() _directory;

  Future<File> _file(String name) async =>
      File('${(await _directory()).path}${Platform.pathSeparator}$name');

  @override
  Future<bool> isFirstStart() async {
    try {
      if (await (await _file(fileName)).exists()) return false;
      for (final name in _earlierFiles) {
        if (await (await _file(name)).exists()) return false;
      }
      return true;
    } on Object {
      // When the folder cannot be read, keep what is stored rather than sign the person out.
      return false;
    }
  }

  @override
  Future<void> markStarted() async {
    try {
      final file = await _file(fileName);
      if (await file.exists()) return;
      await file.parent.create(recursive: true);
      await file.writeAsString('1', flush: true);
    } on Object {
      // Asked again at the next start, which then finds the files of this one.
    }
  }
}

/// For tests.
class MemoryInstallMarker implements InstallMarker {
  MemoryInstallMarker({this.firstStart = false});

  bool firstStart;

  @override
  Future<bool> isFirstStart() async => firstStart;

  @override
  Future<void> markStarted() async => firstStart = false;
}

final installMarkerProvider = Provider<InstallMarker>(
  (ref) => FileInstallMarker(),
);
