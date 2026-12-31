/// The live call's wire protocol, as Dart types. It mirrors `contracts/voice-protocol.ts`, the single source of
/// truth, and `test/voice_protocol_fixtures_test.dart` fails when the two drift apart.
///
/// Text frames are the JSON messages below; binary frames are PCM16 mono audio, 16 kHz up and 24 kHz down. What the
/// server may add later degrades: an unknown message, state, wait detail or card kind is skipped or shown as the
/// generic "thinking", never a crash.
library;

import 'dart:convert';

const voiceProtocolVersion = 2;
const voiceSocketPath = '/api/voice/v2';

/// How long the server keeps a dropped call waiting for the app.
const voiceResumeGrace = Duration(milliseconds: 45000);

/// The longest typed message the server accepts in a call.
const voiceTextMaxLength = 500;

/// The state the server says the call is in. [VoiceServerState.unknown] is a state this build does not know.
enum VoiceServerState {
  connecting('connecting'),
  listening('listening'),
  thinking('thinking'),
  speaking('speaking'),
  awaitingConfirmation('awaiting_confirmation'),
  paused('paused'),
  reconnecting('reconnecting'),
  unknown('');

  const VoiceServerState(this.wire);
  final String wire;

  static VoiceServerState parse(Object? value) {
    for (final state in values) {
      if (state.wire == value && state != unknown) return state;
    }
    return unknown;
  }
}

/// What the assistant is fetching while it thinks. A code this build does not know reads as [unknown]: the screen
/// then shows the generic thinking text.
enum VoiceWaitDetail {
  records('records'),
  report('report'),
  memory('memory'),
  thinking('thinking'),
  price('price'),
  guide('guide'),
  saving('saving'),
  analysis('analysis'),
  market('market'),
  search('search'),
  unknown('');

  const VoiceWaitDetail(this.wire);
  final String wire;

  static VoiceWaitDetail? parse(Object? value) {
    if (value is! String) return null;
    for (final detail in values) {
      if (detail.wire == value && detail != unknown) return detail;
    }
    return unknown;
  }
}

enum VoiceNoticeKind {
  timeWarning('time_warning'),
  reconnecting('reconnecting'),
  degraded('degraded'),
  unknown('');

  const VoiceNoticeKind(this.wire);
  final String wire;

  static VoiceNoticeKind parse(Object? value) {
    for (final kind in values) {
      if (kind.wire == value && kind != unknown) return kind;
    }
    return unknown;
  }
}

enum VoiceEndReason {
  user('user'),
  timeLimit('time_limit'),
  monthUsed('month_used'),
  dailyCostCap('daily_cost_cap'),
  inactive('inactive'),
  provider('provider'),
  network('network'),
  server('server'),
  unknown('');

  const VoiceEndReason(this.wire);
  final String wire;

  static VoiceEndReason parse(Object? value) {
    for (final reason in values) {
      if (reason.wire == value && reason != unknown) return reason;
    }
    return unknown;
  }
}

enum VoiceErrorCode {
  ticket('ticket'),
  notAllowed('not_allowed'),
  monthUsed('month_used'),
  dailyCostCap('daily_cost_cap'),
  killSwitch('kill_switch'),
  providerUnavailable('provider_unavailable'),
  protocol('protocol'),
  internal('internal'),
  unknown('');

  const VoiceErrorCode(this.wire);
  final String wire;

  static VoiceErrorCode parse(Object? value) {
    for (final code in values) {
      if (code.wire == value && code != unknown) return code;
    }
    return unknown;
  }
}

enum VoiceDraftStatus {
  pending('pending'),
  executing('executing'),
  executed('executed'),
  cancelled('cancelled'),
  expired('expired'),
  failed('failed'),
  unknown('');

  const VoiceDraftStatus(this.wire);
  final String wire;

  static VoiceDraftStatus parse(Object? value) {
    for (final status in values) {
      if (status.wire == value && status != unknown) return status;
    }
    return unknown;
  }
}

// ─── Cards ──────────────────────────────────────────────────────────

sealed class VoiceCard {
  const VoiceCard();
}

final class VoiceFactItem {
  const VoiceFactItem({required this.label, required this.value, this.unit});

  final String label;
  final double value;
  final String? unit;
}

/// A figure from the user's records: the period it covers and what it leaves out.
final class VoiceFactCard extends VoiceCard {
  const VoiceFactCard({
    required this.id,
    required this.title,
    required this.items,
    this.period,
    this.coverage,
  });

  final String id;
  final String title;
  final String? period;
  final List<VoiceFactItem> items;

  /// Arabic note on what the numbers do not cover.
  final String? coverage;
}

final class VoiceDraftItem {
  const VoiceDraftItem({
    required this.label,
    this.amount,
    this.detail,
    this.date,
    this.account,
  });

  final String label;
  final double? amount;
  final String? detail;

  /// Cairo business day (`YYYY-MM-DD`) when the entry is not for today.
  final String? date;

  /// Wallet or account name matched by the reader, when any.
  final String? account;
}

final class VoiceDraftCard extends VoiceCard {
  const VoiceDraftCard({
    required this.draftId,
    required this.title,
    required this.items,
    required this.status,
    this.total,
    this.requiresTap = false,
    this.expiresAt,
    this.message,
  });

  final String draftId;
  final String title;
  final List<VoiceDraftItem> items;
  final double? total;
  final VoiceDraftStatus status;

  /// Cannot be confirmed by voice: only a tap on the card executes it.
  final bool requiresTap;
  final DateTime? expiresAt;

  /// Arabic outcome shown once the draft is settled.
  final String? message;

  VoiceDraftCard copyWith({VoiceDraftStatus? status, String? message}) =>
      VoiceDraftCard(
        draftId: draftId,
        title: title,
        items: items,
        total: total,
        status: status ?? this.status,
        requiresTap: requiresTap,
        expiresAt: expiresAt,
        message: message ?? this.message,
      );
}

final class VoiceGuideCard extends VoiceCard {
  const VoiceGuideCard({required this.title, required this.steps, this.route});

  final String title;
  final List<String> steps;

  /// An in-app route a button could open; the screen shows it only when the router has that route.
  final String? route;
}

final class VoicePriceCard extends VoiceCard {
  const VoicePriceCard({
    required this.title,
    required this.value,
    required this.unit,
    required this.source,
    required this.asOf,
    this.url,
  });

  final String title;
  final double value;
  final String unit;
  final String source;
  final String? url;

  /// When the price was read, as the server wrote it (an ISO time).
  final String asOf;

  DateTime? get asOfTime => DateTime.tryParse(asOf);
}

/// Reads one card; a kind this build does not know (or a card missing what it needs) is null: skip it.
VoiceCard? parseVoiceCard(Object? json) {
  if (json is! Map) return null;
  final map = json.cast<String, Object?>();
  final title = _string(map['title']);
  switch (map['kind']) {
    case 'fact':
      final id = _string(map['id']);
      if (id == null || title == null) return null;
      return VoiceFactCard(
        id: id,
        title: title,
        period: _string(map['period']),
        coverage: _string(map['coverage']),
        items: [
          for (final item in _list(map['items']))
            if (item is Map &&
                _string(item['label']) != null &&
                _number(item['value']) != null)
              VoiceFactItem(
                label: _string(item['label'])!,
                value: _number(item['value'])!,
                unit: _string(item['unit']),
              ),
        ],
      );
    case 'draft':
      final draftId = _string(map['draftId']);
      if (draftId == null || title == null) return null;
      return VoiceDraftCard(
        draftId: draftId,
        title: title,
        status: VoiceDraftStatus.parse(map['status']),
        total: _number(map['total']),
        requiresTap: map['requiresTap'] == true,
        expiresAt: DateTime.tryParse(_string(map['expiresAt']) ?? ''),
        message: _string(map['message']),
        items: [
          for (final item in _list(map['items']))
            if (item is Map && _string(item['label']) != null)
              VoiceDraftItem(
                label: _string(item['label'])!,
                amount: _number(item['amount']),
                detail: _string(item['detail']),
                date: _string(item['date']),
                account: _string(item['account']),
              ),
        ],
      );
    case 'guide':
      if (title == null) return null;
      return VoiceGuideCard(
        title: title,
        steps: [
          for (final step in _list(map['steps']))
            if (step is String && step.isNotEmpty) step,
        ],
        route: _string(map['route']),
      );
    case 'price':
      final value = _number(map['value']);
      final unit = _string(map['unit']);
      final source = _string(map['source']);
      final asOf = _string(map['asOf']);
      if (title == null ||
          value == null ||
          unit == null ||
          source == null ||
          asOf == null) {
        return null;
      }
      return VoicePriceCard(
        title: title,
        value: value,
        unit: unit,
        source: source,
        asOf: asOf,
        url: _string(map['url']),
      );
    default:
      return null;
  }
}

// ─── Server → app ───────────────────────────────────────────────────

sealed class VoiceServerMessage {
  const VoiceServerMessage();
}

final class VoiceReady extends VoiceServerMessage {
  const VoiceReady({
    required this.callId,
    required this.resumeToken,
    required this.maxSeconds,
    required this.resumed,
  });

  final String callId;
  final String resumeToken;
  final int maxSeconds;

  /// True when this `ready` continues a call after a reconnect.
  final bool resumed;
}

final class VoiceStateMessage extends VoiceServerMessage {
  const VoiceStateMessage({required this.state, this.detail});

  final VoiceServerState state;
  final VoiceWaitDetail? detail;
}

/// Live captions arrive in pieces; the screen joins the pieces of one turn. Shown, never stored.
final class VoiceCaption extends VoiceServerMessage {
  const VoiceCaption({required this.fromUser, required this.text});

  final bool fromUser;
  final String text;
}

final class VoiceCardMessage extends VoiceServerMessage {
  const VoiceCardMessage(this.card);

  final VoiceCard card;
}

/// The user spoke over the assistant: drop any queued audio.
final class VoiceInterrupted extends VoiceServerMessage {
  const VoiceInterrupted();
}

final class VoiceNotice extends VoiceServerMessage {
  const VoiceNotice({
    required this.kind,
    required this.message,
    this.secondsLeft,
  });

  final VoiceNoticeKind kind;
  final String message;
  final int? secondsLeft;
}

final class VoiceCallSummary {
  const VoiceCallSummary({
    required this.done,
    required this.notDone,
    required this.billedSeconds,
  });

  /// What was written to the ledger or the app, verified.
  final List<String> done;

  /// Drafts that were not executed.
  final List<String> notDone;
  final int billedSeconds;
}

final class VoiceEnded extends VoiceServerMessage {
  const VoiceEnded({required this.reason, this.summary});

  final VoiceEndReason reason;
  final VoiceCallSummary? summary;
}

final class VoiceError extends VoiceServerMessage {
  const VoiceError({
    required this.code,
    required this.message,
    this.fallbackToChat = false,
  });

  final VoiceErrorCode code;
  final String message;
  final bool fallbackToChat;
}

final class VoicePong extends VoiceServerMessage {
  const VoicePong(this.t);

  final int t;
}

/// A message this build does not understand, or one the server is dropping (the call's old "mode" messages).
final class VoiceIgnored extends VoiceServerMessage {
  const VoiceIgnored(this.type);

  final String type;
}

/// Reads one text frame from the server; null when it is not a JSON object with a type.
VoiceServerMessage? parseVoiceServerMessage(String raw) {
  final Object? decoded;
  try {
    decoded = jsonDecode(raw);
  } on FormatException {
    return null;
  }
  if (decoded is! Map) return null;
  final map = decoded.cast<String, Object?>();
  final type = map['type'];
  if (type is! String) return null;
  switch (type) {
    case 'ready':
      final callId = _string(map['callId']);
      final token = _string(map['resumeToken']);
      if (callId == null || token == null) return const VoiceIgnored('ready');
      return VoiceReady(
        callId: callId,
        resumeToken: token,
        maxSeconds: _number(map['maxSeconds'])?.toInt() ?? 0,
        resumed: map['resumed'] == true,
      );
    case 'state':
      return VoiceStateMessage(
        state: VoiceServerState.parse(map['state']),
        detail: VoiceWaitDetail.parse(map['detail']),
      );
    case 'caption':
      final text = _string(map['text']);
      if (text == null) return const VoiceIgnored('caption');
      return VoiceCaption(fromUser: map['role'] == 'user', text: text);
    case 'card':
      final card = parseVoiceCard(map['card']);
      return card == null ? const VoiceIgnored('card') : VoiceCardMessage(card);
    case 'interrupted':
      return const VoiceInterrupted();
    case 'notice':
      final message = _string(map['message']);
      if (message == null) return const VoiceIgnored('notice');
      return VoiceNotice(
        kind: VoiceNoticeKind.parse(map['kind']),
        message: message,
        secondsLeft: _number(map['secondsLeft'])?.toInt(),
      );
    case 'ended':
      final summary = map['summary'];
      return VoiceEnded(
        reason: VoiceEndReason.parse(map['reason']),
        summary: summary is Map
            ? VoiceCallSummary(
                done: [
                  for (final line in _list(summary['done']))
                    if (line is String) line,
                ],
                notDone: [
                  for (final line in _list(summary['notDone']))
                    if (line is String) line,
                ],
                billedSeconds: _number(summary['billedSeconds'])?.toInt() ?? 0,
              )
            : null,
      );
    case 'error':
      return VoiceError(
        code: VoiceErrorCode.parse(map['code']),
        message: _string(map['message']) ?? '',
        fallbackToChat: map['fallback'] == 'chat',
      );
    case 'pong':
      return VoicePong(_number(map['t'])?.toInt() ?? 0);
    default:
      return VoiceIgnored(type);
  }
}

// ─── App → server ───────────────────────────────────────────────────

/// The messages the app sends, as the JSON text frames the server reads (`parseVoiceClientMessage`).
abstract final class VoiceClientMessages {
  static String hello({
    required String client,
    String? ticket,
    ({String callId, String token})? resume,
    String? language,
  }) {
    return jsonEncode({
      'type': 'hello',
      'v': voiceProtocolVersion,
      if (resume != null)
        'resume': {'callId': resume.callId, 'token': resume.token}
      else
        'ticket': ticket,
      'codecs': const ['pcm16'],
      'client': client,
      'language': ?language,
    });
  }

  /// The app's voice detection heard the user stop; the server tells the model to answer now.
  static String speechEnd() => jsonEncode({'type': 'speech_end'});

  static String text(String text) => jsonEncode({'type': 'text', 'text': text});

  static String confirm(String draftId) =>
      jsonEncode({'type': 'confirm', 'draftId': draftId});

  static String cancel(String draftId) =>
      jsonEncode({'type': 'cancel', 'draftId': draftId});

  static String pause() => jsonEncode({'type': 'pause'});

  static String resume() => jsonEncode({'type': 'resume'});

  static String end() => jsonEncode({'type': 'end'});

  static String ping(int t) => jsonEncode({'type': 'ping', 't': t});

  /// Counts of the phone's audio (numbers, flags and short codes only), for the server's record of the call.
  static String audioStats(Map<String, Object> stats) =>
      jsonEncode({'type': 'audio_stats', 'stats': stats});

  /// The phone's audio engine failed: the platform's code only (letters, digits and `_.:-`, at most 80), never content.
  static String audioIssue(String code) {
    final safe = code.replaceAll(RegExp(r'[^A-Za-z0-9_.:\-]'), '_');
    return jsonEncode({
      'type': 'audio_issue',
      'code': safe.isEmpty
          ? 'unknown'
          : (safe.length > 80 ? safe.substring(0, 80) : safe),
    });
  }
}

// ─── Reading JSON defensively ───────────────────────────────────────

String? _string(Object? value) =>
    value is String && value.isNotEmpty ? value : null;

double? _number(Object? value) =>
    value is num && value.isFinite ? value.toDouble() : null;

List<Object?> _list(Object? value) =>
    value is List ? value.cast<Object?>() : const [];
