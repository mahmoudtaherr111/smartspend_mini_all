import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:clock/clock.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../auth/session_controller.dart';
import '../../business/business_providers.dart';
import '../ledger_api.dart';
import '../ledger_models.dart';
import '../ledger_providers.dart';
import '../voice/pending_voice_store.dart';
import '../voice/voice_providers.dart';
import 'ledger_store.dart';
import 'offline_rules.dart';

/// How long an unsent voice recording may stay on the phone before it is deleted automatically.
const _voiceAudioMaxAge = Duration(hours: 24);

/// Whether the phone has a network at all. It cannot promise the internet works (a café's login page), so a
/// failed call still counts as offline; it only says when to try again.
final connectivityProvider = StreamProvider<bool>((ref) async* {
  final connectivity = Connectivity();
  bool connected(List<ConnectivityResult> results) =>
      results.any((result) => result != ConnectivityResult.none);
  yield connected(await connectivity.checkConnectivity());
  yield* connectivity.onConnectivityChanged.map(connected);
});

/// How long the outbox waits before trying again after the network failed, longer each time. Tests use none.
final outboxRetryDelaysProvider = Provider<List<Duration>>(
  (ref) => const [
    Duration(seconds: 15),
    Duration(seconds: 30),
    Duration(minutes: 1),
    Duration(minutes: 2),
    Duration(minutes: 5),
  ],
);

final outboxProvider = AsyncNotifierProvider<Outbox, OutboxView>(Outbox.new);

/// The outbox as screens show it.
final class OutboxView {
  const OutboxView({this.items = const [], this.recoveredBooking});

  final List<OutboxItem> items;
  final SubmitSaved? recoveredBooking;
}

/// What happened to a sentence the person just sent.
sealed class SubmitOutcome {
  const SubmitOutcome();
}

/// In the ledger: [ids] can be deleted to undo it.
final class SubmitSaved extends SubmitOutcome {
  const SubmitSaved(
    this.items,
    this.ids, {
    required this.automatic,
    this.partial,
  });
  final List<ParsedItem> items;
  final List<int> ids;

  /// Saved without asking, because the server was sure.
  final bool automatic;

  /// The server has kept the incomplete transactions as pending questions.
  final PartialBookingResult? partial;
}

/// Read; waits for the person to look at [OutboxItem.parse] and agree.
final class SubmitNeedsReview extends SubmitOutcome {
  const SubmitNeedsReview(this.item);
  final OutboxItem item;
}

/// Read; waits for the person's answer to the server's question.
final class SubmitNeedsAnswer extends SubmitOutcome {
  const SubmitNeedsAnswer(this.item);
  final OutboxItem item;
}

/// The sentence was rejected as unclear (`restateSentence`) or held nothing to record (`noticeOnly`):
/// nothing is persisted in the outbox so dead prompts never accumulate on the Record tab.
final class SubmitNeedsRestatement extends SubmitOutcome {
  const SubmitNeedsRestatement({
    required this.question,
    required this.isVoice,
    required this.noticeOnly,
    this.originalText,
    this.transcript,
  });

  final String? question;
  final bool isVoice;
  final bool noticeOnly;
  final String? originalText;
  final String? transcript;
}

/// Kept on the phone until the server can take it (no network, a busy server, or a temporary limit).
final class SubmitQueued extends SubmitOutcome {
  const SubmitQueued({this.message, this.fromServer = false});

  /// Why it waits when the server answered with a temporary refusal; null when offline.
  final String? message;

  /// True when the server answered with a temporary refusal, so offline-only sentence filters do not drop it.
  final bool fromServer;
}

/// Not kept: offline and not a sentence worth keeping, or the outbox is full.
final class SubmitRefused extends SubmitOutcome {
  const SubmitRefused({this.reason, this.fullAt});
  final OfflineRefusal? reason;

  /// The plan's offline limit, when the outbox is full.
  final int? fullAt;
}

/// The server refused it; the sentence stays in the outbox if [kept], otherwise in the composer.
final class SubmitFailed extends SubmitOutcome {
  const SubmitFailed(
    this.message, {
    this.kept = false,
    this.code,
    this.limitKind,
  });
  final String message;
  final bool kept;
  final String? code;
  final String? limitKind;
}

/// The read was fine but held nothing to save.
final class SubmitEmpty extends SubmitOutcome {
  const SubmitEmpty();
}

/// Whether an API error is temporary so a waiting outbox item should stay queued and retry later instead of turning
/// failed: 5xx, 408, 409, 429, 401, 403 (plan limits reset on their own), and non-JSON captive-portal pages.
bool isTransientOutboxError(ApiException error) {
  if (error.code == 'MALFORMED_RESPONSE') return true;
  if (error.isUnauthorized) return true;
  if (error.httpStatus >= 500 ||
      error.code == 'INTERNAL_SERVER_ERROR' ||
      error.code == 'SERVICE_UNAVAILABLE' ||
      error.code == 'BAD_GATEWAY' ||
      error.code == 'GATEWAY_TIMEOUT') {
    return true;
  }
  return switch (error.httpStatus) {
    403 || 408 || 409 || 429 => true,
    _ => switch (error.code) {
      'FORBIDDEN' || 'TIMEOUT' || 'CONFLICT' || 'TOO_MANY_REQUESTS' => true,
      _ => false,
    },
  };
}

/// Every sentence goes through the outbox (docs/decisions/0022-flutter-mobile-app.md, point 6): it is stored on the
/// phone first, then read and saved in the order it was written. Without a network it waits and is sent when the
/// network returns, the app comes back to the foreground, or a retry timer fires; its save always carries the
/// sentence's own request id, so a save repeated after a lost answer is stored once. Signing out empties the
/// outbox, and another account signing in on the phone never sends the previous one's sentences, as the web does.
class Outbox extends AsyncNotifier<OutboxView> {
  /// The send in progress, which every caller of [flush] shares, so sentences go out one at a time.
  Future<void>? _flushing;
  bool _offline = false;
  bool _paused = false;
  int _failures = 0;
  Timer? _retry;
  AppLifecycleListener? _lifecycle;

  LocalLedger get _local => ref.read(localLedgerProvider);
  PendingVoiceStore get _voiceStore => ref.read(pendingVoiceStoreProvider);

  @override
  Future<OutboxView> build() async {
    ref.onDispose(() {
      _retry?.cancel();
      _lifecycle?.dispose();
    });
    _lifecycle = AppLifecycleListener(onResume: () => unawaited(flush()));
    ref.listen(sessionProvider, (_, session) => unawaited(_follow(session)));
    ref.listen(connectivityProvider, (_, connected) {
      if (connected.value == true) unawaited(flush());
    });
    await _follow(ref.read(sessionProvider));
    await _pruneExpiredVoiceAudio();
    // How many sentences may wait offline, known before the network is ever lost.
    if (ref.read(sessionProvider) is SignedIn) {
      unawaited(_rememberOfflineLimit());
    }
    final ledger = await _local.snapshot();
    if (ledger.outbox.any((item) => item.state == OutboxState.queued)) {
      unawaited(Future.microtask(flush));
    }
    return OutboxView(items: ledger.outbox);
  }

  Future<void> _pruneExpiredVoiceAudio() async {
    final cutoff = clock.now().subtract(_voiceAudioMaxAge);
    final ledger = await _local.snapshot();
    final expired = [
      for (final item in ledger.outbox)
        if (item.voiceAudio != null && item.createdAt.isBefore(cutoff)) item,
    ];
    for (final item in expired) {
      await _voiceStore.delete(item.id);
    }
    if (expired.isNotEmpty) {
      final expiredIds = {for (final item in expired) item.id};
      await _change(
        (items) => [
          for (final entry in items)
            if (!expiredIds.contains(entry.id)) entry,
        ],
      );
    }
    await _voiceStore.pruneOlderThan(cutoff);
  }

  /// Keeps the outbox to the account signed in now.
  Future<void> _follow(SessionState session) async {
    switch (session) {
      case SignedOut(expired: false):
        await _voiceStore.clearAll();
        await _local.wipe();
        _publish(const []);
      case SignedIn(:final user?):
        final key = accountKeyOf(user);
        final ledger = await _local.snapshot();
        if (ledger.accountKey != null && ledger.accountKey != key) {
          await _voiceStore.clearAll();
          await _local.wipe();
          _publish(const []);
        }
        if (ledger.accountKey != key) {
          await _local.update((stored) => stored.copyWith(accountKey: key));
        }
      default:
      // Restoring, signed in before the server named the user, or a session that expired: the same person
      // usually signs back in, so the outbox waits.
    }
  }

  /// Records [text]: stored first, then read at once when the network allows. Earlier sentences still waiting
  /// are sent before it.
  Future<SubmitOutcome> submit(String text) async {
    final api = ref.read(ledgerApiProvider);
    // Stored as already being sent, so a send in progress leaves it to the person who wrote it: they review it or
    // answer for it now. Read back after a restart, it is queued again.
    final item = OutboxItem(
      id: api.newRequestId(),
      text: text,
      createdAt: clock.now(),
      state: OutboxState.sending,
      businessMode: ref.read(isBusinessModeActiveProvider),
    );
    await _change((items) => [...items, item]);
    // Older sentences go first.
    await flush();
    if (_offline || _paused || ref.read(connectivityProvider).value == false) {
      return _keepOffline(item);
    }
    final outcome = await _process(item, interactive: true);
    if (outcome is! SubmitQueued || outcome.fromServer) return outcome;
    final waiting = (await _local.snapshot()).outbox
        .where((entry) => entry.id == item.id)
        .firstOrNull;
    // The offline input rules apply only to sentences that have not been read yet.
    return waiting == null || waiting.parse != null
        ? outcome
        : _keepOffline(waiting);
  }

  /// Persists a finished voice recording under a stable request id before sending, keeping the audio file until the
  /// server answers (or at most 24 hours) so a network blink, 409, or app kill never throws the note away.
  Future<SubmitOutcome> submitVoiceAudio({
    required String label,
    required Uint8List audioBytes,
    required String mimeType,
    required int durationSeconds,
  }) async {
    final id = ref.read(ledgerApiProvider).newRequestId();
    await _voiceStore.write(id, audioBytes);
    final item = OutboxItem(
      id: id,
      text: label,
      createdAt: clock.now(),
      state: OutboxState.sending,
      isVoice: true,
      businessMode: ref.read(isBusinessModeActiveProvider),
      voiceAudio: VoiceAudioMeta(
        mimeType: mimeType,
        durationSeconds: durationSeconds,
      ),
    );
    await _change((items) => [...items, item]);
    await flush();
    if (_offline || _paused || ref.read(connectivityProvider).value == false) {
      await _replace(item.copyWith(state: OutboxState.queued));
      return const SubmitQueued();
    }
    return _process(item, interactive: true);
  }

  /// Keeps only the returned transactions or question from a voice recording.
  Future<SubmitOutcome> submitVoice(String label, ParseResult parse) {
    final id = ref.read(ledgerApiProvider).newRequestId();
    return _submitParsed(
      OutboxItem(
        id: id,
        text: label,
        createdAt: clock.now(),
        state: OutboxState.sending,
        parse: _stampRequestIds(id, parse),
        isVoice: true,
      ),
    );
  }

  /// Keeps what was read from a receipt photo (REC-06) for the same review card a sentence gets. Like a voice note,
  /// it has no typed sentence to put back in the composer, and its save carries this item's id as its request id,
  /// so a save retried after a lost answer is stored once.
  Future<SubmitOutcome> submitReceipt(String label, ParsedItem item) {
    final id = ref.read(ledgerApiProvider).newRequestId();
    return _submitParsed(
      OutboxItem(
        id: id,
        text: label,
        createdAt: clock.now(),
        state: OutboxState.sending,
        parse: _stampRequestIds(
          id,
          ParseResult(decision: ParseDecision.review, items: [item]),
        ),
        isVoice: true,
      ),
    );
  }

  /// Saves receipt items already reviewed and confirmed inside [ReceiptReviewSheet] through the outbox
  /// so they carry stable per-item `clientRequestId`s, queue and retry on network failure, and never stay `sending`.
  Future<SubmitOutcome> confirmReceipt(String label, List<ParsedItem> items) {
    final id = ref.read(ledgerApiProvider).newRequestId();
    return _submitParsed(
      OutboxItem(
        id: id,
        text: label,
        createdAt: clock.now(),
        state: OutboxState.sending,
        parse: _stampRequestIds(
          id,
          ParseResult(decision: ParseDecision.autoSave, items: items),
        ),
        isVoice: true,
      ),
    );
  }

  /// Records a manual transaction directly with known values (REC-12).
  /// Saves immediately when online, or queues into the outbox when offline.
  Future<SubmitOutcome> submitManual({
    required double amount,
    required String type,
    required String category,
    String? subCategory,
    SpendingPurpose? purpose,
    String? description,
    String? direction,
    int? contactId,
    String? personName,
    String? personRelationship,
    DateTime? date,
    int? walletId,
  }) async {
    final api = ref.read(ledgerApiProvider);
    final rawText = (description ?? '').trim().isNotEmpty
        ? description!.trim()
        : '$category ${amount.toStringAsFixed(amount.truncateToDouble() == amount ? 0 : 2)}';
    final dateIso = date != null
        ? '${date.year.toString().padLeft(4, '0')}-${date.month.toString().padLeft(2, '0')}-${date.day.toString().padLeft(2, '0')}T12:00:00.000Z'
        : null;
    final id = api.newRequestId();
    final item = OutboxItem(
      id: id,
      text: rawText,
      createdAt: clock.now(),
      state: OutboxState.sending,
      parse: _stampRequestIds(
        id,
        ParseResult(
          decision: ParseDecision.autoSave,
          items: [
            ParsedItem(
              amount: amount,
              type: type,
              category: category,
              subCategory: subCategory,
              purpose: purpose,
              description: description,
              direction: direction,
              contactId: contactId,
              personName: personName,
              personRelationship: personRelationship,
              date: dateIso,
              walletId: walletId,
              source: 'manual',
            ),
          ],
        ),
      ),
    );
    return _submitParsed(item);
  }

  Future<SubmitOutcome> _submitParsed(OutboxItem item) async {
    await _change((items) => [...items, item]);
    await flush();
    if ((item.parse?.decision == ParseDecision.autoSave ||
            item.parse?.partialReady == true) &&
        (_offline ||
            _paused ||
            ref.read(connectivityProvider).value == false)) {
      await _replace(item.copyWith(state: OutboxState.queued));
      return const SubmitQueued();
    }
    return _process(item, interactive: true);
  }

  /// Sends what waits in the outbox, oldest first, until the network fails or the server asks to wait. A call while a
  /// send is in progress waits for that send instead of starting a second one.
  Future<void> flush() {
    if (ref.read(sessionProvider) is! SignedIn) return Future.value();
    return _flushing ??= _drain().whenComplete(() => _flushing = null);
  }

  Future<void> _drain() async {
    _offline = false;
    _paused = false;
    while (true) {
      final ledger = await _local.snapshot();
      final next = ledger.outbox
          .where((item) => item.state == OutboxState.queued)
          .firstOrNull;
      if (next == null) break;
      final outcome = await _process(next, interactive: false);
      if (outcome is SubmitQueued) break;
      if (outcome is SubmitSaved &&
          outcome.partial != null &&
          outcome.ids.isNotEmpty) {
        state = AsyncData(
          OutboxView(
            items: state.value?.items ?? const [],
            recoveredBooking: outcome,
          ),
        );
      }
    }
  }

  /// Saves a sentence the person reviewed and agreed to, with their corrections. Returns the ids to undo it with.
  /// Every item keeps its own stable `clientRequestId`. When a previous save ended without an answer, the server is
  /// checked first so removed items are deleted, edited items are updated, and nothing is saved twice.
  Future<List<int>> confirm(OutboxItem item) async {
    final api = ref.read(ledgerApiProvider);
    final stored = (await _local.snapshot()).outbox
        .where((entry) => entry.id == item.id)
        .firstOrNull;
    final stampedParse = item.parse == null
        ? null
        : _stampRequestIds(item.id, item.parse!);
    final chosen = [...?stampedParse?.items.where((entry) => entry.isSavable)];
    final chosenKeys = [
      for (final (index, entry) in chosen.indexed)
        entry.clientRequestId ??
            (chosen.length == 1 ? item.id : '${item.id}:$index'),
    ];
    final priorAttempted = <String>{
      ...?stored?.attemptedRequestIds,
      ...item.attemptedRequestIds,
    };
    final allAttempted = <String>{...priorAttempted, ...chosenKeys}.toList();
    final pending = item.copyWith(
      state: OutboxState.sending,
      parse: stampedParse,
      attemptedRequestIds: allAttempted,
    );
    await _replace(pending);

    try {
      if (priorAttempted.isNotEmpty) {
        final existing = await api.byClientRequestIds(priorAttempted);
        if (existing.isNotEmpty) {
          final existingByKey = <String, LedgerEntry>{
            for (final row in existing)
              if (row.clientRequestId != null) row.clientRequestId!: row,
          };
          final chosenKeySet = chosenKeys.toSet();
          for (final row in existing) {
            final key = row.clientRequestId;
            if (key != null && !chosenKeySet.contains(key)) {
              await api.delete(row.id);
            }
          }
          final finalIds = <int>[];
          final toCreate = <ParsedItem>[];
          for (final (index, entry) in chosen.indexed) {
            final key = chosenKeys[index];
            final saved = existingByKey[key];
            if (saved != null) {
              if (_itemDiffersFromSaved(entry, saved)) {
                await api.update(
                  id: saved.id,
                  amount: entry.amount,
                  type: entry.type,
                  refund:
                      entry.type == 'expense' &&
                          entry.directionToSave == 'incoming'
                      ? true
                      : null,
                  direction: entry.directionToSave,
                  category: entry.category,
                  subCategory: entry.subCategory,
                  purpose: entry.purpose,
                  description: entry.description,
                  date: entry.date,
                  walletId: entry.walletId ?? unchangedField,
                  contactId: entry.contactId ?? unchangedField,
                );
              }
              finalIds.add(saved.id);
            } else {
              toCreate.add(entry.withClientRequestId(key));
            }
          }
          if (toCreate.isNotEmpty) {
            final createdIds = await api.save(
              toCreate,
              rawText: item.text,
              classificationLogId: stampedParse?.classificationLogId,
              requestId: item.id,
              defaultSource: item.isVoice ? 'voice' : 'ai_parsed',
              recordedAt: item.createdAt,
            );
            finalIds.addAll(createdIds);
          }
          await _remove(item.id);
          _refreshLedger();
          return finalIds;
        }
      }

      final ids = await api.save(
        chosen,
        rawText: item.text,
        classificationLogId: stampedParse?.classificationLogId,
        requestId: item.id,
        defaultSource: item.isVoice ? 'voice' : 'ai_parsed',
        recordedAt: item.createdAt,
      );
      await _remove(item.id);
      _refreshLedger();
      return ids;
    } on Object {
      // Never leave an item stuck in `sending`; keep it ready for review with its attempted keys preserved.
      await _replace(pending.copyWith(state: OutboxState.needsYou));
      rethrow;
    }
  }

  /// Checks with the server whether an item whose save reply was lost is already in the ledger.
  /// Returns an empty list when nothing was saved (safe to edit or remove), the saved rows (removing the item from
  /// the outbox) when the server already holds them, or null when the server could not be reached.
  Future<List<LedgerEntry>?> resolveUncertainSave(OutboxItem item) async {
    final stored = (await _local.snapshot()).outbox
        .where((entry) => entry.id == item.id)
        .firstOrNull;
    final current = stored ?? item;
    if (!current.hasUncertainSave) return const [];
    try {
      final found = await ref
          .read(ledgerApiProvider)
          .byClientRequestIds(current.requestIds);
      if (found.isNotEmpty) {
        await _remove(current.id);
        _refreshLedger();
        return found;
      }
      await _replace(current.copyWith(attemptedRequestIds: const []));
      return const [];
    } on Object {
      return null;
    }
  }

  static ParseResult _stampRequestIds(String baseId, ParseResult parse) {
    final items = parse.items;
    if (items.isEmpty ||
        items.every((entry) => entry.clientRequestId != null)) {
      return parse;
    }
    return parse.withItems([
      for (final (index, entry) in items.indexed)
        entry.withClientRequestId(
          items.length == 1 ? baseId : '$baseId:$index',
        ),
    ]);
  }

  static bool _itemDiffersFromSaved(ParsedItem entry, LedgerEntry saved) {
    if ((entry.amount.abs() * 100).round() !=
        (saved.amount.abs() * 100).round()) {
      return true;
    }
    if (entry.purpose != null && saved.purpose != null) {
      if (entry.purpose != saved.purpose) return true;
    } else {
      if (entry.category != saved.category) return true;
      if (entry.subCategory != null &&
          (entry.subCategory ?? 'عام') != (saved.subCategory ?? 'عام')) {
        return true;
      }
    }
    if (entry.date != null) {
      final wantedDay = entry.date!.split('T').first;
      final savedDay =
          '${saved.date.year.toString().padLeft(4, '0')}-${saved.date.month.toString().padLeft(2, '0')}-${saved.date.day.toString().padLeft(2, '0')}';
      if (wantedDay != savedDay) return true;
    }
    if (entry.walletId != null && entry.walletId != saved.walletId) return true;
    if (entry.contactId != null && entry.contactId != saved.contactId) {
      return true;
    }
    if ((entry.description ?? '').trim() != (saved.description ?? '').trim()) {
      return true;
    }
    return false;
  }

  /// Sends the person's answer to the server's question about [item]. The sentence leaves the outbox once
  /// it is saved; another question keeps it waiting with that question.
  Future<ClarificationResult> answer(OutboxItem item, String answer) async {
    final clarificationId = item.parse?.clarificationId;
    if (clarificationId == null) {
      throw StateError('No question to answer for ${item.id}');
    }
    final ClarificationResult result;
    try {
      result = await ref
          .read(ledgerApiProvider)
          .answer(clarificationId, answer);
    } on ApiException catch (error) {
      if (error.code == 'NOT_FOUND') {
        // An answer may already have been applied even if its response never arrived.
        await _remove(item.id);
        _refreshLedger();
      }
      rethrow;
    }
    if (result.nextQuestion == null) {
      await _remove(item.id);
      _refreshLedger();
    } else {
      final parse = item.parse!;
      await _replace(
        item.copyWith(
          state: OutboxState.needsYou,
          parse: ParseResult(
            decision: ParseDecision.clarify,
            items: parse.items,
            clarificationQuestion: result.nextQuestion,
            clarificationId: result.clarificationId ?? clarificationId,
            classificationLogId: parse.classificationLogId,
          ),
        ),
      );
    }
    return result;
  }

  /// Takes [item] out of the outbox without saving it.
  Future<void> discard(OutboxItem item) async {
    if (item.voiceAudio != null) await _voiceStore.delete(item.id);
    await _remove(item.id);
  }

  /// Puts a discarded [item] back in its place, after an undo. One that was waiting to be sent goes on waiting.
  Future<void> restore(OutboxItem item) async {
    await _change(
      (items) => [
        for (final entry in items)
          if (entry.id != item.id) entry,
        item,
      ]..sort((a, b) => a.createdAt.compareTo(b.createdAt)),
    );
    if (item.state == OutboxState.queued) await flush();
  }

  /// Sends a refused sentence again.
  Future<void> retry(OutboxItem item) async {
    await _replace(item.copyWith(state: OutboxState.queued));
    await flush();
  }

  Future<SubmitOutcome> _process(
    OutboxItem item, {
    required bool interactive,
  }) async {
    final api = ref.read(ledgerApiProvider);
    await _replace(item.copyWith(state: OutboxState.sending));
    var pending = item;
    try {
      final bool isBiz =
          item.businessMode ?? ref.read(isBusinessModeActiveProvider);
      final ParseResult rawParse;
      if (item.parse != null) {
        rawParse = item.parse!;
      } else if (item.voiceAudio != null) {
        final cutoff = clock.now().subtract(_voiceAudioMaxAge);
        if (item.createdAt.isBefore(cutoff)) {
          await _voiceStore.delete(item.id);
          await _remove(item.id);
          return const SubmitEmpty();
        }
        final bytes = await _voiceStore.read(item.id);
        if (bytes == null || bytes.isEmpty) {
          await _remove(item.id);
          return const SubmitEmpty();
        }
        rawParse = await api.parseVoice(
          audioBase64: base64Encode(bytes),
          mimeType: item.voiceAudio!.mimeType,
          durationSeconds: item.voiceAudio!.durationSeconds,
          businessMode: isBiz ? true : null,
          requestId: item.id,
          recordedAt: item.createdAt,
        );
        // The server answered: delete the audio file immediately so nothing stays on the phone.
        await _voiceStore.delete(item.id);
        pending = pending.copyWith(clearVoiceAudio: true);
      } else {
        rawParse = await api.parse(
          item.text,
          businessMode: isBiz ? true : null,
          requestId: item.id,
          recordedAt: item.createdAt,
        );
      }
      final parse = _stampRequestIds(item.id, rawParse);
      if (item.parse == null) _online();
      if (parse.partialReady) {
        // Persist the server's plan before the write. A lost reply retries the
        // same plan ID without reading the sentence or recording voice again.
        pending = pending.copyWith(state: OutboxState.sending, parse: parse);
        await _replace(pending);
        final logId = parse.classificationLogId;
        if (logId == null ||
            logId <= 0 ||
            parse.decision != ParseDecision.review) {
          throw const ApiNetworkException(
            FormatException('Invalid partial booking'),
          );
        }
        final result = await api.commitPartialReading(logId);
        _online();
        await _remove(item.id);
        _refreshLedger();
        return SubmitSaved(
          parse.items,
          result.savedIds,
          automatic: true,
          partial: result,
        );
      }
      switch (parse.decision) {
        case ParseDecision.autoSave:
          final items = parse.items.where((entry) => entry.isSavable).toList();
          if (items.isEmpty) {
            await _remove(item.id);
            return const SubmitEmpty();
          }
          // Persist the reading and attempted request ids before saving, so a lost reply can be reconciled or retried.
          final attemptedKeys = <String>{
            ...item.attemptedRequestIds,
            for (final (index, entry) in items.indexed)
              entry.clientRequestId ??
                  (items.length == 1 ? item.id : '${item.id}:$index'),
          }.toList();
          pending = pending.copyWith(
            state: OutboxState.sending,
            parse: parse,
            attemptedRequestIds: attemptedKeys,
          );
          await _replace(pending);
          final ids = await api.save(
            items,
            rawText: item.text,
            classificationLogId: parse.classificationLogId,
            requestId: item.id,
            defaultSource: item.isVoice ? 'voice' : 'ai_parsed',
            recordedAt: item.createdAt,
          );
          _online();
          await _remove(item.id);
          _refreshLedger();
          final isConfirmedReceipt =
              item.isVoice && items.every((entry) => entry.source == 'image');
          return SubmitSaved(items, ids, automatic: !isConfirmedReceipt);
        case ParseDecision.review:
          if (!parse.items.any((entry) => entry.isSavable)) {
            await _remove(item.id);
            return const SubmitEmpty();
          }
          final waiting = pending.copyWith(
            state: OutboxState.needsYou,
            parse: parse,
          );
          await _replace(waiting);
          return SubmitNeedsReview(waiting);
        case ParseDecision.clarify:
          if (parse.noticeOnly ||
              parse.restateSentence ||
              parse.clarificationId == null) {
            if (interactive) {
              await _remove(item.id);
              return SubmitNeedsRestatement(
                question: parse.clarificationQuestion,
                isVoice: item.isVoice,
                noticeOnly: parse.noticeOnly,
                originalText: item.isVoice ? null : item.text,
                transcript: parse.transcript,
              );
            }
            if (parse.noticeOnly) {
              await _remove(item.id);
              return const SubmitEmpty();
            }
            await _replace(
              pending.copyWith(
                state: OutboxState.failed,
                message: parse.clarificationQuestion,
              ),
            );
            return SubmitFailed(parse.clarificationQuestion ?? '', kept: true);
          }
          final waiting = pending.copyWith(
            state: OutboxState.needsYou,
            parse: parse,
          );
          await _replace(waiting);
          return SubmitNeedsAnswer(waiting);
      }
    } on ApiNetworkException {
      await _replace(pending.copyWith(state: OutboxState.queued));
      _wentOffline();
      return const SubmitQueued();
    } on ApiException catch (error) {
      final isHardVoiceLimit =
          pending.voiceAudio != null &&
          const {
            'voice_seconds',
            'voice_duration',
            'feature_parse',
            'feature_disabled',
          }.contains(error.limitKind);
      if (isHardVoiceLimit) {
        await _voiceStore.delete(item.id);
        await _remove(item.id);
        return SubmitFailed(
          error.message,
          kept: false,
          code: error.code,
          limitKind: error.limitKind,
        );
      }
      if (isTransientOutboxError(error)) {
        final captivePortal = error.code == 'MALFORMED_RESPONSE';
        await _replace(
          pending.copyWith(
            state: OutboxState.queued,
            message: captivePortal ? null : error.message,
          ),
        );
        if (captivePortal) {
          _wentOffline();
          return const SubmitQueued();
        }
        _paused = true;
        final isAuthOrPlanLimit =
            error.isUnauthorized ||
            error.httpStatus == 403 ||
            error.code == 'FORBIDDEN';
        if (!isAuthOrPlanLimit) {
          _scheduleRetry(retryAfter: error.retryAfter);
        }
        return SubmitQueued(message: error.message, fromServer: true);
      }
      if (pending.voiceAudio != null) {
        await _voiceStore.delete(item.id);
      }
      final kept =
          !interactive ||
          (item.isVoice && pending.voiceAudio == null) ||
          pending.parse?.partialReady == true;
      if (!kept) {
        // The person can fix a refusal while the sentence is still in the composer.
        await _remove(item.id);
      } else {
        await _replace(
          pending.copyWith(
            state: OutboxState.failed,
            message: error.message,
            clearVoiceAudio: true,
          ),
        );
      }
      return SubmitFailed(
        error.message,
        kept: kept,
        code: error.code,
        limitKind: error.limitKind,
      );
    }
  }

  /// Offline: keeps [item] when it is a sentence worth keeping and the plan's outbox has room (the web's rules).
  Future<SubmitOutcome> _keepOffline(OutboxItem item) async {
    final refusal = checkOfflineSentence(item.text);
    if (refusal != null) {
      await _remove(item.id);
      return SubmitRefused(reason: refusal);
    }
    final ledger = await _local.snapshot();
    final limit = ledger.offlineLimit ?? 3;
    final waiting = ledger.outbox
        .where(
          (entry) => entry.state == OutboxState.queued && entry.id != item.id,
        )
        .length;
    if (waiting >= limit) {
      await _remove(item.id);
      return SubmitRefused(fullAt: limit);
    }
    await _replace(item.copyWith(state: OutboxState.queued));
    return const SubmitQueued();
  }

  void _online() {
    _failures = 0;
    _retry?.cancel();
    _offline = false;
    _paused = false;
    ref.read(networkStatusProvider.notifier).reached();
    unawaited(_rememberOfflineLimit());
  }

  void _wentOffline() {
    _offline = true;
    ref.read(networkStatusProvider.notifier).unreachable();
    _scheduleRetry();
  }

  void _scheduleRetry({Duration? retryAfter}) {
    final delays = ref.read(outboxRetryDelaysProvider);
    Duration? delay;
    if (delays.isNotEmpty) {
      delay = delays[_failures.clamp(0, delays.length - 1)];
    }
    if (retryAfter != null && retryAfter > Duration.zero) {
      delay = delay == null || retryAfter > delay ? retryAfter : delay;
    }
    _failures++;
    if (delay == null) return;
    _retry?.cancel();
    _retry = Timer(delay, () => unawaited(flush()));
  }

  bool _limitAsked = false;

  /// Asks once per session how many sentences may wait offline, for the next time the network fails.
  Future<void> _rememberOfflineLimit() async {
    if (_limitAsked) return;
    _limitAsked = true;
    try {
      final limit = await ref.read(ledgerApiProvider).offlineLimit();
      if (limit != null) {
        await _local.update((stored) => stored.copyWith(offlineLimit: limit));
      }
    } on Object {
      _limitAsked = false;
    }
  }

  void _refreshLedger() => invalidateLedgerContainer(ref.container);

  Future<void> _change(
    List<OutboxItem> Function(List<OutboxItem> items) change,
  ) async {
    final ledger = await _local.update(
      (stored) => stored.copyWith(outbox: change(stored.outbox)),
    );
    _publish(ledger.outbox);
  }

  Future<void> _replace(OutboxItem item) => _change(
    (items) => [for (final entry in items) entry.id == item.id ? item : entry],
  );

  Future<void> _remove(String id) => _change(
    (items) => [
      for (final entry in items)
        if (entry.id != id) entry,
    ],
  );

  void _publish(List<OutboxItem> items) =>
      state = AsyncData(OutboxView(items: items));
}
