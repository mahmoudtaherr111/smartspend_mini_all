import 'dart:convert';
import 'dart:io';

import '../../stats/stats_models.dart';
import '../../wallets/wallet_models.dart';
import '../ledger_models.dart';

/// What a sentence waiting in the outbox is doing.
enum OutboxState {
  /// Kept on the phone until the server can read it.
  queued,

  /// Being read or saved right now.
  sending,

  /// Read, but the person has to review it or answer the server's question.
  needsYou,

  /// The server refused it; the person can send it again or delete it.
  failed,
}

/// Metadata for a voice recording whose audio waits in `PendingVoiceStore` under the outbox item's id.
final class VoiceAudioMeta {
  const VoiceAudioMeta({required this.mimeType, required this.durationSeconds});

  factory VoiceAudioMeta.fromJson(Map<String, Object?> json) => VoiceAudioMeta(
    mimeType: json['mimeType'] as String? ?? 'audio/mp4',
    durationSeconds: (json['durationSeconds'] as num?)?.toInt() ?? 1,
  );

  final String mimeType;
  final int durationSeconds;

  Map<String, Object?> toJson() => {
    'mimeType': mimeType,
    'durationSeconds': durationSeconds,
  };
}

/// A sentence the person recorded that is not in the ledger yet.
final class OutboxItem {
  const OutboxItem({
    required this.id,
    required this.text,
    required this.createdAt,
    this.state = OutboxState.queued,
    this.message,
    this.parse,
    this.isVoice = false,
    this.businessMode,
    this.attemptedRequestIds = const [],
    this.voiceAudio,
    this.serverErrors = 0,
  });

  factory OutboxItem.fromJson(Map<String, Object?> json) => OutboxItem(
    id: json['id']! as String,
    text: json['text']! as String,
    createdAt: DateTime.parse(json['createdAt']! as String),
    // A sentence caught mid-send when the app closed is sent again.
    state: switch (json['state']) {
      'needsYou' => OutboxState.needsYou,
      'failed' => OutboxState.failed,
      _ => OutboxState.queued,
    },
    message: json['message'] as String?,
    parse: switch (json['parse']) {
      final Map<String, Object?> parse => ParseResult.fromJson(parse),
      _ => null,
    },
    isVoice: json['isVoice'] == true,
    businessMode: json['businessMode'] as bool?,
    attemptedRequestIds: [
      for (final key
          in json['attemptedRequestIds'] as List<Object?>? ?? const [])
        if (key is String && key.isNotEmpty) key,
    ],
    voiceAudio: switch (json['voiceAudio']) {
      final Map<String, Object?> meta => VoiceAudioMeta.fromJson(meta),
      _ => null,
    },
    serverErrors: (json['serverErrors'] as num?)?.toInt() ?? 0,
  );

  /// The request id its save carries, so a save retried after a lost answer is not saved twice.
  final String id;
  final String text;
  final DateTime createdAt;
  final OutboxState state;

  /// Why the server refused it, in the server's words.
  final String? message;

  /// What the server read, while it waits for the person's review or answer.
  final ParseResult? parse;

  /// For voice and receipts, [text] is a display label with nothing to put back in the composer. The outbox does
  /// not store the audio, the transcript or the photo.
  final bool isVoice;

  /// Whether business mode was active when the entry was recorded (captured at write time, not flush time).
  final bool? businessMode;

  /// Every `clientRequestId` already sent in a save attempt whose reply did not arrive cleanly.
  final List<String> attemptedRequestIds;

  /// True when a save was attempted without a confirmed server answer, so the server must be checked before editing,
  /// removing, or re-sending as new.
  bool get hasUncertainSave => attemptedRequestIds.isNotEmpty;

  /// Every `clientRequestId` associated with this outbox item (both attempted and current items).
  List<String> get requestIds {
    final keys = <String>{...attemptedRequestIds};
    final items = parse?.items;
    if (items != null) {
      for (final (index, entry) in items.indexed) {
        keys.add(
          entry.clientRequestId ?? (items.length == 1 ? id : '$id:$index'),
        );
      }
    }
    if (keys.isEmpty) keys.add(id);
    return keys.toList();
  }

  /// How many times the server failed on this entry itself (a 500), so one it cannot handle goes after the others.
  final int serverErrors;

  /// A voice note that was never read and whose audio is no longer on the phone: only its label is left, so there is
  /// nothing to send.
  bool get lostAudio => isVoice && parse == null && voiceAudio == null;

  /// Metadata for an unsent voice recording whose bytes live in `PendingVoiceStore` (never in `ledger.json`).
  final VoiceAudioMeta? voiceAudio;

  OutboxItem copyWith({
    OutboxState? state,
    String? message,
    ParseResult? parse,
    List<String>? attemptedRequestIds,
    VoiceAudioMeta? voiceAudio,
    bool clearVoiceAudio = false,
    int? serverErrors,
  }) => OutboxItem(
    id: id,
    text: text,
    createdAt: createdAt,
    state: state ?? this.state,
    message: message,
    parse: parse ?? this.parse,
    isVoice: isVoice,
    businessMode: businessMode,
    attemptedRequestIds: attemptedRequestIds ?? this.attemptedRequestIds,
    voiceAudio: clearVoiceAudio ? null : (voiceAudio ?? this.voiceAudio),
    serverErrors: serverErrors ?? this.serverErrors,
  );

  Map<String, Object?> toJson() => {
    'id': id,
    'text': text,
    'createdAt': createdAt.toUtc().toIso8601String(),
    'state': state.name,
    'message': message,
    'parse': parse?.toJson(),
    if (isVoice) 'isVoice': true,
    if (businessMode != null) 'businessMode': businessMode,
    if (attemptedRequestIds.isNotEmpty)
      'attemptedRequestIds': attemptedRequestIds,
    if (voiceAudio != null) 'voiceAudio': voiceAudio!.toJson(),
    if (serverErrors > 0) 'serverErrors': serverErrors,
  };
}

/// What a person can remove with an undo: an entry of the ledger, or a question the server keeps about a sentence.
enum RemovalKind { entry, question }

/// One removal, by the server's id.
typedef Removal = ({RemovalKind kind, int id});

T? _tryRead<T>(T Function() decode) {
  try {
    return decode();
  } on ApiContractException {
    return null;
  }
}

/// Everything the app keeps on the phone for one signed-in account: the outbox, the removals the server has not heard
/// of yet, and the last answers it showed,
/// so the record tab, statistics and wallets list have something to show without a network.
final class StoredLedger {
  const StoredLedger({
    this.accountKey,
    this.outbox = const [],
    this.removals = const [],
    this.recent,
    this.summaryMonth,
    this.summary,
    this.statsByMonth = const {},
    this.wallets,
    this.offlineLimit,
    this.plan,
  });

  factory StoredLedger.fromJson(Map<String, Object?> json) => StoredLedger(
    accountKey: json['accountKey'] as String?,
    outbox: [
      for (final item in json['outbox'] as List<Object?>? ?? const [])
        if (item is Map<String, Object?>) OutboxItem.fromJson(item),
    ],
    removals: [
      for (final item in json['removals'] as List<Object?>? ?? const [])
        if (item case {'kind': final String kind, 'id': final int id})
          if (RemovalKind.values.asNameMap()[kind] case final RemovalKind known)
            (kind: known, id: id),
    ],
    recent: switch (json['recent']) {
      final Map<String, Object?> page => _tryRead(
        () => LedgerPage.fromJson(page),
      ),
      _ => null,
    },
    summaryMonth: json['summaryMonth'] as String?,
    summary: switch (json['summary']) {
      final Map<String, Object?> summary => _tryRead(
        () => MonthSummary.fromJson(summary),
      ),
      _ => null,
    },
    statsByMonth: switch (json['statsByMonth']) {
      final Map<String, Object?> months => {
        for (final MapEntry(:key, :value) in months.entries)
          if (value is Map<String, Object?>)
            if (_tryRead(() => MonthStats.fromJson(value))
                case final MonthStats stats)
              key: stats,
      },
      _ => const {},
    },
    wallets: switch (json['wallets']) {
      final List<Object?> rows => _tryRead(
        () => [
          for (final row in rows)
            if (row is Map<String, Object?>) Wallet.fromJson(row),
        ],
      ),
      _ => null,
    },
    offlineLimit: (json['offlineLimit'] as num?)?.toInt(),
    plan: switch (json['plan']) {
      final Map<String, Object?> plan => plan,
      _ => null,
    },
  );

  /// Whose data this is ("phone:42"); a different account signing in on the phone starts from nothing.
  final String? accountKey;
  final List<OutboxItem> outbox;

  /// What the person removed and the server has not been told yet (`RemovalQueue`).
  final List<Removal> removals;
  final LedgerPage? recent;
  final String? summaryMonth;
  final MonthSummary? summary;
  final Map<String, MonthStats> statsByMonth;
  final List<Wallet>? wallets;

  /// How many sentences the plan lets wait offline (`ai.getUserLimits`); the web's 3 when unknown.
  final int? offlineLimit;

  /// The last answer of `pro.myPlan`, as the server wrote it.
  final Map<String, Object?>? plan;

  StoredLedger copyWith({
    String? accountKey,
    List<OutboxItem>? outbox,
    List<Removal>? removals,
    LedgerPage? recent,
    String? summaryMonth,
    MonthSummary? summary,
    Map<String, MonthStats>? statsByMonth,
    List<Wallet>? wallets,
    int? offlineLimit,
    Map<String, Object?>? plan,
  }) => StoredLedger(
    accountKey: accountKey ?? this.accountKey,
    outbox: outbox ?? this.outbox,
    removals: removals ?? this.removals,
    recent: recent ?? this.recent,
    summaryMonth: summaryMonth ?? this.summaryMonth,
    summary: summary ?? this.summary,
    statsByMonth: statsByMonth ?? this.statsByMonth,
    wallets: wallets ?? this.wallets,
    offlineLimit: offlineLimit ?? this.offlineLimit,
    plan: plan ?? this.plan,
  );

  Map<String, Object?> toJson() => {
    'version': 1,
    'accountKey': accountKey,
    'outbox': [for (final item in outbox) item.toJson()],
    'removals': [
      for (final (:kind, :id) in removals) {'kind': kind.name, 'id': id},
    ],
    'recent': recent?.toJson(),
    'summaryMonth': summaryMonth,
    'summary': summary?.toJson(),
    'statsByMonth': {
      for (final MapEntry(:key, :value) in statsByMonth.entries)
        key: value.toJson(),
    },
    'wallets': switch (wallets) {
      final List<Wallet> rows => [for (final wallet in rows) wallet.toJson()],
      null => null,
    },
    'offlineLimit': offlineLimit,
    'plan': plan,
  };
}

/// Where [StoredLedger] lives.
abstract interface class LedgerStore {
  Future<StoredLedger> read();
  Future<void> write(StoredLedger ledger);
  Future<void> clear();
}

/// One JSON file in the app's private support folder, which other apps cannot read and Android does not back up
/// (`android:allowBackup="false"`). Written to a temporary file first and then renamed over the old one, so a
/// crash in the middle never leaves half a file. Encrypting it is part of the security milestone.
class FileLedgerStore implements LedgerStore {
  FileLedgerStore(this._directory);

  final Future<Directory> Function() _directory;

  Future<File> _file() async =>
      File('${(await _directory()).path}${Platform.pathSeparator}ledger.json');

  @override
  Future<StoredLedger> read() async {
    try {
      final file = await _file();
      if (!await file.exists()) return const StoredLedger();
      final data = jsonDecode(await file.readAsString());
      return data is Map<String, Object?>
          ? StoredLedger.fromJson(data)
          : const StoredLedger();
    } on Object {
      // An unreadable file is treated as empty, as the web treats an unreadable queue.
      return const StoredLedger();
    }
  }

  @override
  Future<void> write(StoredLedger ledger) async {
    final file = await _file();
    await file.parent.create(recursive: true);
    final temporary = File('${file.path}.tmp');
    await temporary.writeAsString(jsonEncode(ledger.toJson()), flush: true);
    await temporary.rename(file.path);
  }

  @override
  Future<void> clear() async {
    final file = await _file();
    if (await file.exists()) await file.delete();
  }
}

/// The store in memory, for tests.
class MemoryLedgerStore implements LedgerStore {
  MemoryLedgerStore([this.ledger = const StoredLedger()]);

  StoredLedger ledger;
  int writes = 0;

  @override
  Future<StoredLedger> read() async => StoredLedger.fromJson(
    jsonDecode(jsonEncode(ledger.toJson())) as Map<String, Object?>,
  );

  @override
  Future<void> write(StoredLedger ledger) async {
    writes++;
    this.ledger = ledger;
  }

  @override
  Future<void> clear() async => ledger = const StoredLedger();
}

/// The one way the app changes [StoredLedger]: every change reads the latest copy and writes it back, one after
/// another, so the outbox and the offline copy of the ledger never overwrite each other's change.
class LocalLedger {
  LocalLedger(this._store);

  final LedgerStore _store;
  StoredLedger? _current;
  Future<void> _tail = Future.value();
  bool _closed = false;

  /// The account's providers are going: what a late answer still wants to keep is no longer written, so it cannot
  /// land in the file of the account that signs in next.
  void close() => _closed = true;

  /// The ledger as stored now.
  Future<StoredLedger> snapshot() => _serialized(() async => _load());

  /// Applies [change] to the latest copy, stores the result and returns it.
  Future<StoredLedger> update(StoredLedger Function(StoredLedger) change) =>
      _serialized(() async {
        final next = change(await _load());
        if (_closed) return next;
        await _store.write(next);
        return _current = next;
      });

  /// Forgets everything: on sign-out, or when another account signs in.
  Future<void> wipe() => _serialized(() async {
    await _store.clear();
    _current = const StoredLedger();
  });

  Future<StoredLedger> _load() async => _current ??= await _store.read();

  Future<T> _serialized<T>(Future<T> Function() operation) {
    final run = _tail.then((_) => operation());
    _tail = run.then<void>((_) {}, onError: (Object _) {});
    return run;
  }
}
