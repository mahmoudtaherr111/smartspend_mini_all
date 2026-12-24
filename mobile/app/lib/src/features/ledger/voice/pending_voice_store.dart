import 'dart:io';
import 'dart:typed_data';

import 'package:path_provider/path_provider.dart';

/// Stores voice note audio files temporarily while their request waits in the outbox.
///
/// Every file is keyed by the outbox item's `requestId`, deleted as soon as the server answers (or the item is
/// discarded/signed out). The outbox deletes what waited 24 hours, and at each start whatever no item owns any more,
/// so no audio lingers on the phone.
abstract interface class PendingVoiceStore {
  Future<void> write(String id, Uint8List bytes);
  Future<Uint8List?> read(String id);
  Future<void> delete(String id);
  Future<void> clearAll();

  /// Deletes every file but those of [ids].
  Future<void> keepOnly(Set<String> ids);
}

/// Private subfolder inside Application Support (already excluded from iCloud/Android backups by `bootstrap()`).
class FilePendingVoiceStore implements PendingVoiceStore {
  FilePendingVoiceStore([Future<Directory> Function()? directory])
    : _directory = directory ?? getApplicationSupportDirectory;

  final Future<Directory> Function() _directory;

  Future<Directory> _folder() async => Directory(
    '${(await _directory()).path}${Platform.pathSeparator}pending_voice',
  );

  String _safeName(String id) => id.replaceAll(RegExp(r'[^a-zA-Z0-9_-]'), '_');

  Future<File> _fileFor(String id) async {
    final folder = await _folder();
    return File(
      '${folder.path}${Platform.pathSeparator}${_safeName(id)}.audio',
    );
  }

  @override
  Future<void> write(String id, Uint8List bytes) async {
    final file = await _fileFor(id);
    await file.parent.create(recursive: true);
    final temp = File('${file.path}.tmp');
    await temp.writeAsBytes(bytes, flush: true);
    await temp.rename(file.path);
  }

  @override
  Future<Uint8List?> read(String id) async {
    try {
      final file = await _fileFor(id);
      if (!await file.exists()) return null;
      return await file.readAsBytes();
    } on Object {
      return null;
    }
  }

  @override
  Future<void> delete(String id) async {
    try {
      final file = await _fileFor(id);
      if (await file.exists()) await file.delete();
    } on Object {
      // Best-effort cleanup.
    }
  }

  @override
  Future<void> clearAll() async {
    try {
      final folder = await _folder();
      if (await folder.exists()) await folder.delete(recursive: true);
    } on Object {
      // Best-effort cleanup.
    }
  }

  @override
  Future<void> keepOnly(Set<String> ids) async {
    try {
      final kept = {for (final id in ids) '${_safeName(id)}.audio'};
      final folder = await _folder();
      if (!await folder.exists()) return;
      await for (final entity in folder.list()) {
        if (entity is! File) continue;
        final name = entity.path.split(Platform.pathSeparator).last;
        if (!kept.contains(name)) await entity.delete();
      }
    } on Object {
      // Best-effort cleanup.
    }
  }
}

/// In-memory store for tests: survives simulated app restarts when passed to a second `TestApp`.
class MemoryPendingVoiceStore implements PendingVoiceStore {
  final Map<String, Uint8List> _files = {};

  bool contains(String id) => _files.containsKey(id);
  int get count => _files.length;

  @override
  Future<void> write(String id, Uint8List bytes) async {
    _files[id] = Uint8List.fromList(bytes);
  }

  @override
  Future<Uint8List?> read(String id) async => _files[id];

  @override
  Future<void> delete(String id) async => _files.remove(id);

  @override
  Future<void> clearAll() async => _files.clear();

  @override
  Future<void> keepOnly(Set<String> ids) async =>
      _files.removeWhere((id, _) => !ids.contains(id));
}
