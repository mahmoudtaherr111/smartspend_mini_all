import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:clock/clock.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../../core/cairo_time.dart';
import '../../../core/preferences.dart';
import '../../auth/session_controller.dart';
import '../../business/business_providers.dart';
import '../../limits/limits_api.dart';
import '../../privacy/ai_consent.dart';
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
  const OutboxView({
    this.items = const [],
    this.recoveredBooking,
    this.discardedFromOtherAccount = 0,
  });

  final List<OutboxItem> items;
  final SubmitSaved? recoveredBooking;

  /// How many unsent entries belonging to another account were removed when this account signed in.
  final int discardedFromOtherAccount;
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
    this.news,
  });
  final List<ParsedItem> items;
  final List<int> ids;

  /// Saved without asking, because the server was sure.
  final bool automatic;

  /// The server has kept the incomplete transactions as pending questions.
  final PartialBookingResult? partial;

  /// What the server said with the save; null when it must be asked.
  final SaveNews? news;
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

/// What a failed call means for the entries that wait.
enum OutboxSetback {
  /// No answer from the server: everything waits for the network.
  offline,

  /// The server, or the session, takes nothing now: everything waits.
  everything,

  /// Reading is not available now (a busy provider, today's recordings used up, no yes to AI reading): sentences and voice notes wait,
  /// and what needs no reading still goes.
  readings,

  /// Only this entry waits; the others go on.
  thisEntry,

  /// The answer will not change by asking again: the person decides.
  refused,
}

/// Sorts an API error, met while reading an entry or while saving it, by who has to wait because of it.
OutboxSetback setbackOf(ApiException error, {required bool reading}) {
  if (error.code == 'MALFORMED_RESPONSE') return OutboxSetback.offline;
  if (error.isUnauthorized) return OutboxSetback.everything;
  // Not our server's answer: a proxy that is up while the server is not, or a network that wants a sign-in first.
  if (error.code.startsWith('HTTP_')) {
    if (error.httpStatus >= 500) return OutboxSetback.everything;
    if (error.httpStatus < 400 ||
        const {403, 404, 407}.contains(error.httpStatus)) {
      return OutboxSetback.offline;
    }
  }
  if (const {408, 429, 502, 503, 504}.contains(error.httpStatus)) {
    return reading ? OutboxSetback.readings : OutboxSetback.everything;
  }
  if (error.httpStatus >= 500) return OutboxSetback.thisEntry;
  // Another attempt holds the recording; the server says when to ask again. Other conflicts never clear.
  if (error.httpStatus == 409 && error.retryAfter != null) {
    return OutboxSetback.thisEntry;
  }
  if (reading &&
      const {
        'daily_recordings',
        aiConsentLimitKind,
      }.contains(error.limitKind)) {
    return OutboxSetback.readings;
  }
  return OutboxSetback.refused;
}

/// Limits that open again next month, or with another plan: a voice note refused on one keeps its audio, so it can
/// still be sent within its day.
const _monthlyLimits = {'monthly_recordings', 'recording_tokens', 'ai_tokens'};

/// How many times the server may fail on reading one entry before it stops being sent on its own.
const _maxReadingErrors = 8;

/// What became of an entry the person wants out of the outbox ([Outbox.takeBack]).
sealed class TakeBack {
  const TakeBack();
}

/// Out of the outbox, and certainly not in the ledger.
final class TakenBack extends TakeBack {
  const TakenBack(this.item);
  final OutboxItem item;
}

/// It had been saved already; [entries] is empty when it is simply gone.
final class TakeBackSaved extends TakeBack {
  const TakeBackSaved(this.entries);
  final List<LedgerEntry> entries;
}

/// It may be in the ledger and the server cannot say now, so it stays.
final class TakeBackUnknown extends TakeBack {
  const TakeBackUnknown();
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

  /// Why nothing is sent although the network answers, in the server's words; null when it is.
  String? _paused;

  /// Why nothing is read although entries that need no reading are still saved; null when it is.
  String? _readingsPaused;

  /// Entries this drain has sent, each once.
  final _tried = <String>{};

  /// Entries the person is taking back: no drain sends them meanwhile.
  final _takingBack = <String>{};

  /// How many unsent entries from a different account were removed on sign-in, until the notice is shown.
  int _discardedFromOtherAccount = 0;

  /// How many entries in a row the server failed on: two are its trouble, not theirs.
  int _errorsInARow = 0;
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
    _lifecycle = AppLifecycleListener(
      onResume: () => unawaited(_expireVoiceAudio().then((_) => flush())),
    );
    ref.listen(sessionProvider, (_, session) => unawaited(_follow(session)));
    ref.listen(connectivityProvider, (_, connected) {
      if (connected.value == true) unawaited(flush());
    });
    await _follow(ref.read(sessionProvider));
    await _expireVoiceAudio();
    await _voiceStore.keepOnly({
      for (final item in (await _local.snapshot()).outbox)
        if (item.voiceAudio != null) item.id,
    });
    // How many sentences may wait offline, known before the network is ever lost.
    if (ref.read(sessionProvider) is SignedIn) {
      unawaited(_rememberOfflineLimit());
    }
    final ledger = await _local.snapshot();
    if (ledger.outbox.any((item) => item.state == OutboxState.queued)) {
      unawaited(Future.microtask(flush));
    }
    return OutboxView(
      items: ledger.outbox,
      discardedFromOtherAccount: _discardedFromOtherAccount,
    );
  }

  /// Deletes the audio of voice notes that waited a day. Each stays in the list saying so, for the person to dismiss.
  Future<void> _expireVoiceAudio() async {
    final cutoff = clock.now().subtract(_voiceAudioMaxAge);
    final expired = [
      for (final item in (await _local.snapshot()).outbox)
        if (item.voiceAudio != null &&
            item.state != OutboxState.sending &&
            item.createdAt.isBefore(cutoff))
          item,
    ];
    for (final item in expired) {
      await _loseAudio(item);
    }
  }

  Future<void> _loseAudio(OutboxItem item) async {
    await _voiceStore.delete(item.id);
    await _replace(
      item.copyWith(state: OutboxState.failed, clearVoiceAudio: true),
    );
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
          final discarded = ledger.outbox.length;
          if (discarded > 0) _discardedFromOtherAccount = discarded;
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
      businessMode: ref.read(activeBusinessIdProvider) != null,
    );
    await _change((items) => [...items, item]);
    // Older sentences go first.
    await flush();
    if (_noNetwork) return _keepOffline(item);
    if (_paused ?? _readingsPaused case final String reason) {
      return _keepWaiting(item, reason);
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
      businessMode: ref.read(activeBusinessIdProvider) != null,
      voiceAudio: VoiceAudioMeta(
        mimeType: mimeType,
        durationSeconds: durationSeconds,
      ),
    );
    await _change((items) => [...items, item]);
    await flush();
    final reason = _paused ?? _readingsPaused;
    if (_noNetwork || reason != null) return _queue(item, reason);
    return _process(item, interactive: true);
  }

  bool get _noNetwork =>
      _offline || ref.read(connectivityProvider).value == false;

  /// Leaves [item] waiting: for the network, or for the [reason] the server gave.
  Future<SubmitOutcome> _queue(OutboxItem item, String? reason) async {
    final message = _noNetwork ? null : reason;
    await _replace(item.copyWith(state: OutboxState.queued, message: message));
    return SubmitQueued(message: message, fromServer: message != null);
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
    final scoped = item.withBusinessId(ref.read(activeBusinessIdProvider));
    return _submitParsed(
      OutboxItem(
        id: id,
        text: label,
        createdAt: clock.now(),
        state: OutboxState.sending,
        parse: _stampRequestIds(
          id,
          ParseResult(decision: ParseDecision.review, items: [scoped]),
        ),
        isVoice: true,
      ),
    );
  }

  /// Saves receipt items already reviewed and confirmed inside [ReceiptReviewSheet] through the outbox
  /// so they carry stable per-item `clientRequestId`s, queue and retry on network failure, and never stay `sending`.
  Future<SubmitOutcome> confirmReceipt(String label, List<ParsedItem> items) {
    final id = ref.read(ledgerApiProvider).newRequestId();
    final activeBusinessId = ref.read(activeBusinessIdProvider);
    final scoped = [
      for (final entry in items) entry.withBusinessId(activeBusinessId),
    ];
    return _submitParsed(
      OutboxItem(
        id: id,
        text: label,
        createdAt: clock.now(),
        state: OutboxState.sending,
        parse: _stampRequestIds(
          id,
          ParseResult(decision: ParseDecision.autoSave, items: scoped),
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
    int? businessId,
  }) async {
    final api = ref.read(ledgerApiProvider);
    // Money lent, borrowed or moved stays personal in work mode, where people's balances are kept.
    final effectiveBusinessId =
        businessId ??
        (type == 'transfer' ? null : ref.read(activeBusinessIdProvider));
    final rawText = (description ?? '').trim().isNotEmpty
        ? description!.trim()
        : '$category ${amount.toStringAsFixed(amount.truncateToDouble() == amount ? 0 : 2)}';
    final now = clock.now();
    final cairoToday = cairoNowDate(now);
    final isToday =
        date != null &&
        date.year == cairoToday.year &&
        date.month == cairoToday.month &&
        date.day == cairoToday.day;
    final dateIso = date == null
        ? null
        : isToday
        ? now.toUtc().toIso8601String()
        : '${date.year.toString().padLeft(4, '0')}-${date.month.toString().padLeft(2, '0')}-${date.day.toString().padLeft(2, '0')}T12:00:00.000Z';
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
              businessId: effectiveBusinessId,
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
        (_noNetwork || _paused != null)) {
      return _queue(item, _paused);
    }
    return _process(item, interactive: true);
  }

  /// Sends what waits in the outbox, oldest first and each entry once, until the network fails or the server takes
  /// nothing. An entry the server cannot take now waits without holding the others ([OutboxSetback]). A call while a
  /// send is in progress waits for that send instead of starting a second one.
  Future<void> flush() {
    if (ref.read(sessionProvider) is! SignedIn) return Future.value();
    return _flushing ??= _drain().whenComplete(() => _flushing = null);
  }

  Future<void> _drain() async {
    _offline = false;
    _paused = null;
    _readingsPaused = null;
    _errorsInARow = 0;
    _tried.clear();
    while (!_offline && _paused == null) {
      OutboxItem? next;
      for (final item in (await _local.snapshot()).outbox) {
        if (item.state != OutboxState.queued ||
            _tried.contains(item.id) ||
            _takingBack.contains(item.id) ||
            (item.parse == null && _readingsPaused != null)) {
          continue;
        }
        if (next == null || item.serverErrors < next.serverErrors) next = item;
      }
      if (next == null) break;
      _tried.add(next.id);
      final outcome = await _process(next, interactive: false);
      if (outcome is SubmitSaved &&
          outcome.partial != null &&
          outcome.ids.isNotEmpty) {
        state = AsyncData(
          OutboxView(
            items: state.value?.items ?? const [],
            recoveredBooking: outcome,
            discardedFromOtherAccount: _discardedFromOtherAccount,
          ),
        );
      }
    }
  }

  /// Saves a sentence the person reviewed and agreed to, with their corrections. Returns the ids to undo it with.
  /// Every item keeps its own stable `clientRequestId`. When a previous save ended without an answer, the server is
  /// checked first so removed items are deleted, edited items are updated, and nothing is saved twice.
  Future<SavedEntries> confirm(OutboxItem item) async {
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
                  relinkPerson: entry.contactId != null
                      ? null
                      : (
                          name: entry.personToSave['personName'],
                          relationship:
                              entry.personToSave['personRelationship'],
                        ),
                );
              }
              finalIds.add(saved.id);
            } else {
              toCreate.add(entry.withClientRequestId(key));
            }
          }
          if (toCreate.isNotEmpty) {
            final created = await api.save(
              toCreate,
              rawText: item.text,
              classificationLogId: stampedParse?.classificationLogId,
              requestId: item.id,
              defaultSource: item.isVoice ? 'voice' : 'ai_parsed',
              recordedAt: item.createdAt,
            );
            finalIds.addAll(created.ids);
          }
          await _remove(item.id);
          _refreshLedger();
          return (ids: finalIds, news: null);
        }
      }

      final saved = await api.save(
        chosen,
        rawText: item.text,
        classificationLogId: stampedParse?.classificationLogId,
        requestId: item.id,
        defaultSource: item.isVoice ? 'voice' : 'ai_parsed',
        recordedAt: item.createdAt,
      );
      await _remove(item.id);
      _refreshAfterSave(saved.news);
      return saved;
    } on Object catch (error) {
      // Never leave an item stuck in `sending`; keep it ready for review. Its keys stay attempted unless the server
      // refused the save outright.
      await _replace(
        pending.copyWith(
          state: OutboxState.needsYou,
          attemptedRequestIds: _savedNothing(error)
              ? priorAttempted.toList()
              : null,
        ),
      );
      rethrow;
    }
  }

  /// Whether [error] is the server refusing a save, so nothing of it was stored. A conflict is the opposite: the
  /// request id is already in the ledger.
  static bool _savedNothing(Object error) =>
      error is ApiException &&
      error.httpStatus != 409 &&
      setbackOf(error, reading: false) == OutboxSetback.refused;

  /// The rows of the ledger that came from [item], when an earlier save of it went through unanswered.
  Future<List<LedgerEntry>> _savedRowsOf(OutboxItem item) => ref
      .read(ledgerApiProvider)
      .byClientRequestIds(
        item.requestIds,
        partialLogId: item.parse?.partialReady == true
            ? item.parse?.classificationLogId
            : null,
      );

  /// Takes [item] out of the outbox so the person can edit it or let it go, once it is certain it is not in the
  /// ledger: a save whose answer was lost is looked up on the server first, and nothing sends it meanwhile. Its audio,
  /// if any, stays until [forgetAudio], so an undo can put it back.
  Future<TakeBack> takeBack(OutboxItem item) async {
    Future<OutboxItem?> read() async => (await _local.snapshot()).outbox
        .where((entry) => entry.id == item.id)
        .firstOrNull;
    _takingBack.add(item.id);
    try {
      var stored = await read();
      if (stored?.state == OutboxState.sending && _flushing != null) {
        await _flushing;
        stored = await read();
      }
      if (stored?.state == OutboxState.sending) return const TakeBackUnknown();
      if (stored == null || stored.hasUncertainSave) {
        final List<LedgerEntry> saved;
        try {
          saved = await _savedRowsOf(stored ?? item);
        } on Object {
          return const TakeBackUnknown();
        }
        if (stored == null || saved.isNotEmpty) {
          await _remove(item.id);
          _refreshLedger();
          return TakeBackSaved(saved);
        }
      }
      await _remove(item.id);
      return TakenBack(
        stored.copyWith(message: stored.message, attemptedRequestIds: const []),
      );
    } finally {
      _takingBack.remove(item.id);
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
      // An entry of today carries its real time, whose UTC day may not be the day in Cairo.
      final wanted = entry.date!.contains('T')
          ? DateTime.tryParse(entry.date!)
          : null;
      final wantedDay = wanted == null
          ? entry.date!.split('T').first
          : formatCairoIsoDate(cairoNow(wanted));
      if (wantedDay != formatCairoIsoDate(cairoNow(saved.date))) return true;
    }
    if (entry.walletId != null && entry.walletId != saved.walletId) return true;
    if (entry.contactId != saved.contactId) return true;
    // A name alone: only the server knows whether it is the person the row is linked to.
    if (entry.contactId == null && entry.personToSave.isNotEmpty) return true;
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
            // The entries the question asks to confirm, kept so the person can agree to them later.
            items: result.reviewItems,
            clarificationQuestion: result.nextQuestion,
            clarificationId: result.clarificationId ?? clarificationId,
            classificationLogId: parse.classificationLogId,
          ),
        ),
      );
    }
    return result;
  }

  /// Takes [item] out of the outbox without saving it. With [keepAudio] an undo can still put a voice note back.
  Future<void> discard(OutboxItem item, {bool keepAudio = false}) async {
    await _remove(item.id);
    if (!keepAudio) await forgetAudio(item);
  }

  /// Deletes the audio of an [item] that left the outbox for good.
  Future<void> forgetAudio(OutboxItem item) async {
    if (item.voiceAudio != null) await _voiceStore.delete(item.id);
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
    if (item.lostAudio) return;
    _tried.remove(item.id);
    await _replace(item.copyWith(state: OutboxState.queued, serverErrors: 0));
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
          item.businessMode ?? ref.read(activeBusinessIdProvider) != null;
      final ParseResult rawParse;
      if (item.parse != null) {
        rawParse = item.parse!;
      } else if (item.lostAudio) {
        // The label of a voice note is not a sentence.
        await _loseAudio(item);
        return const SubmitEmpty();
      } else if (item.voiceAudio != null) {
        final cutoff = clock.now().subtract(_voiceAudioMaxAge);
        if (item.createdAt.isBefore(cutoff)) {
          await _loseAudio(item);
          return const SubmitEmpty();
        }
        final bytes = await _voiceStore.read(item.id);
        if (bytes == null || bytes.isEmpty) {
          await _loseAudio(item);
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
      if (item.parse == null) {
        _online();
        // One recording fewer is left.
        ref.invalidate(userLimitsProvider);
      }
      if (parse.partialReady) {
        // Persist the server's plan before the write. A lost reply retries the
        // same plan ID without reading the sentence or recording voice again.
        pending = pending.copyWith(
          state: OutboxState.sending,
          parse: parse,
          attemptedRequestIds: {...item.attemptedRequestIds, item.id}.toList(),
        );
        await _replace(pending);
        final logId = parse.classificationLogId;
        if (logId == null ||
            logId <= 0 ||
            parse.decision != ParseDecision.review) {
          throw const FormatException('Invalid partial booking');
        }
        final result = await api.commitPartialReading(logId);
        _online();
        await _remove(item.id);
        _refreshAfterSave(result.news, questions: true);
        return SubmitSaved(
          parse.items,
          result.savedIds,
          automatic: true,
          partial: result,
          news: result.news,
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
          final saved = await api.save(
            items,
            rawText: item.text,
            classificationLogId: parse.classificationLogId,
            requestId: item.id,
            defaultSource: item.isVoice ? 'voice' : 'ai_parsed',
            recordedAt: item.createdAt,
          );
          _online();
          await _remove(item.id);
          _refreshAfterSave(saved.news);
          final isConfirmedReceipt =
              item.isVoice && items.every((entry) => entry.source == 'image');
          return SubmitSaved(
            items,
            saved.ids,
            automatic: !isConfirmedReceipt,
            news: saved.news,
          );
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
    } on Object catch (error) {
      return _setBack(item, pending, error, interactive: interactive);
    }
  }

  /// What happens to [item], as far as it got ([pending]), when sending it failed with [error]. It never stays
  /// `sending`, whatever the error is.
  Future<SubmitOutcome> _setBack(
    OutboxItem item,
    OutboxItem pending,
    Object error, {
    required bool interactive,
  }) async {
    if (error is ApiNetworkException || error is IOException) {
      await _replace(pending.copyWith(state: OutboxState.queued));
      _wentOffline();
      return const SubmitQueued();
    }
    // An answer the app could not make sense of is the server's trouble with this entry.
    final refusal = error is ApiException
        ? error
        : ApiException(
            code: 'INTERNAL_SERVER_ERROR',
            httpStatus: 500,
            message: friendlyHttpMessage(
              500,
              language: ref.read(languageProvider).code,
            ),
          );
    final reading = pending.parse == null;
    if (reading && refusal.limitKind != null) {
      ref.invalidate(userLimitsProvider);
    }
    var setback = setbackOf(refusal, reading: reading);
    var errors = pending.serverErrors;
    if (refusal.httpStatus >= 500 && setback == OutboxSetback.thisEntry) {
      errors++;
      if (reading && errors >= _maxReadingErrors) {
        setback = OutboxSetback.refused;
      } else if (++_errorsInARow >= 2) {
        setback = reading ? OutboxSetback.readings : OutboxSetback.everything;
      }
    }
    if (setback == OutboxSetback.refused) {
      return _refuse(item, pending, refusal, interactive: interactive);
    }

    final message = setback == OutboxSetback.offline ? null : refusal.message;
    await _replace(
      pending.copyWith(
        state: OutboxState.queued,
        message: message,
        serverErrors: errors,
      ),
    );
    if (setback == OutboxSetback.offline) {
      _wentOffline();
      return const SubmitQueued();
    }
    if (setback == OutboxSetback.everything) _paused = refusal.message;
    if (setback == OutboxSetback.readings) _readingsPaused = refusal.message;
    // A new session or a new day brings its own reason to try again; asking before that is no use.
    if (!refusal.isUnauthorized && refusal.limitKind == null) {
      _scheduleRetry(retryAfter: refusal.retryAfter);
    }
    return SubmitQueued(message: message, fromServer: true);
  }

  /// The server will not take [item] as it is: it goes back to the person who is still in front of it, or stays in the
  /// list with the server's reason.
  Future<SubmitOutcome> _refuse(
    OutboxItem item,
    OutboxItem pending,
    ApiException error, {
    required bool interactive,
  }) async {
    if (pending.parse != null && error.httpStatus == 409) {
      // Its request id is taken: an earlier save went through. What the ledger holds is what was recorded.
      try {
        final saved = await _savedRowsOf(pending);
        if (saved.isNotEmpty) {
          await _remove(item.id);
          _refreshLedger();
          return SubmitSaved(
            [for (final entry in saved) savedItemOf(entry)],
            [for (final entry in saved) entry.id],
            automatic: true,
          );
        }
      } on Object {
        // Shown as refused below; sending it again asks again.
      }
    }
    final audioCanBeSent =
        pending.voiceAudio != null &&
        (_monthlyLimits.contains(error.limitKind) || error.httpStatus >= 500);
    final kept =
        !interactive ||
        audioCanBeSent ||
        (item.isVoice && pending.voiceAudio == null) ||
        pending.parse?.partialReady == true;
    if (!audioCanBeSent) await forgetAudio(pending);
    if (!kept) {
      // The person can fix a refusal while the sentence is still in the composer.
      await _remove(item.id);
    } else {
      await _replace(
        pending.copyWith(
          state: OutboxState.failed,
          message: error.message,
          clearVoiceAudio: !audioCanBeSent,
          attemptedRequestIds: _savedNothing(error)
              ? item.attemptedRequestIds
              : null,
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

  /// Online, but the server reads nothing now for [reason]: [item] waits its turn when the plan's outbox has room,
  /// and stays in the composer with that reason when it has none.
  Future<SubmitOutcome> _keepWaiting(OutboxItem item, String reason) async {
    if (await _fullAt(item) != null) {
      await _remove(item.id);
      return SubmitFailed(reason);
    }
    return _queue(item, reason);
  }

  /// The plan's limit of waiting sentences when [item] would pass it.
  Future<int?> _fullAt(OutboxItem item) async {
    final ledger = await _local.snapshot();
    final limit = ledger.offlineLimit ?? 3;
    final waiting = ledger.outbox
        .where(
          (entry) => entry.state == OutboxState.queued && entry.id != item.id,
        )
        .length;
    return waiting >= limit ? limit : null;
  }

  /// Offline: keeps [item] when it is a sentence worth keeping and the plan's outbox has room (the web's rules).
  Future<SubmitOutcome> _keepOffline(OutboxItem item) async {
    final refusal = checkOfflineSentence(item.text);
    if (refusal != null) {
      await _remove(item.id);
      return SubmitRefused(reason: refusal);
    }
    if (await _fullAt(item) case final int limit) {
      await _remove(item.id);
      return SubmitRefused(fullAt: limit);
    }
    await _replace(item.copyWith(state: OutboxState.queued));
    return const SubmitQueued();
  }

  void _online() {
    // A retry already set stays: another entry may be waiting for it.
    _failures = 0;
    _errorsInARow = 0;
    _offline = false;
    _paused = null;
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
      final limits = await ref.read(userLimitsProvider.future);
      await _local.update(
        (stored) => stored.copyWith(offlineLimit: limits.offlineLimit),
      );
    } on Object {
      _limitAsked = false;
    }
  }

  void _refreshLedger() => invalidateLedgerContainer(ref.container);

  /// After new entries: the commitments only when the server says one of them was paid, or did not say.
  void _refreshAfterSave(SaveNews? news, {bool questions = false}) =>
      invalidateLedgerContainer(
        ref.container,
        commitments: news == null || news.touchesCommitments,
        questions: questions,
      );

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

  /// Clears the notice count after the UI has told the person about removed entries from another account.
  void acknowledgeDiscardedOtherAccount() {
    if (_discardedFromOtherAccount == 0) return;
    _discardedFromOtherAccount = 0;
    final current = state.value;
    if (current != null) {
      state = AsyncData(
        OutboxView(
          items: current.items,
          recoveredBooking: current.recoveredBooking,
        ),
      );
    }
  }

  void _publish(List<OutboxItem> items) => state = AsyncData(
    OutboxView(
      items: items,
      discardedFromOtherAccount: _discardedFromOtherAccount,
    ),
  );
}
