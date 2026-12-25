import 'dart:async';
import 'dart:convert' as convert;
import 'dart:io' show Platform;

import 'package:smartspend_api/smartspend_api.dart';

import 'ai_models.dart';
import 'assistant/assistant_models.dart';
import 'voice/voice_models.dart';

/// Calls the tRPC chat, ai, voice, and export routers for AI Center.
final class AiApi {
  const AiApi(this._client);

  final TrpcClient _client;

  /// Sends a message to the assistant (AI-01).
  Future<Map<String, Object?>> sendMessage({
    required String message,
    int? conversationId,
    String? clientTurnId,
    bool? devQaBypassDailyLimit,
  }) async {
    final res = await _client.mutate(
      Procedures.chat.sendMessage,
      input: {
        'message': message,
        'conversationId': ?conversationId,
        'clientTurnId': ?clientTurnId,
        if (devQaBypassDailyLimit == true)
          'devQaBypassDailyLimit': devQaBypassDailyLimit,
      },
    );
    if (res is Map<String, Object?>) {
      return res;
    }
    return const {};
  }

  /// Whether the new assistant answers the chat (`chat.agentInfo`); the old engine answers through [sendMessage] only.
  Future<bool> usesAgent() async {
    final res = await _client.query(Procedures.chat.agentInfo);
    return res is Map && res['engine'] == 'agent';
  }

  /// How long an answer's connection may say nothing before it counts as gone: the server sends a `ping` every 15
  /// seconds while it works, so a silent one no longer delivers.
  static const silenceLimit = Duration(seconds: 45);

  /// The new assistant's answer as it is written: `accepted` (the message is stored, in this conversation), `status`,
  /// `delta`, `block`, `notice`, then `done` or `error` (decision 0077). It ends without `done` when the connection
  /// drops or goes silent; [turnStatus] says what became of the message. Retrying with the same [clientTurnId] gets the
  /// stored answer, never a second turn.
  Stream<ServerEvent> streamMessage({
    required String message,
    int? conversationId,
    String? clientTurnId,
  }) {
    return _untilSilent(
      _client.stream(
        ServerRoutes.chatStream,
        input: {
          'message': message,
          'conversationId': ?conversationId,
          'clientTurnId': ?clientTurnId,
        },
      ),
    );
  }

  /// [events] up to [silenceLimit] with none, when it ends. `Stream.timeout` would end only once the connection is
  /// cancelled, and cancelling waits for the next bytes, which are not coming; here nothing waits for that.
  static Stream<ServerEvent> _untilSilent(Stream<ServerEvent> events) {
    late final StreamController<ServerEvent> out;
    StreamSubscription<ServerEvent>? source;
    Timer? silence;
    void end() {
      silence?.cancel();
      unawaited(source?.cancel());
      unawaited(out.close());
    }

    void heard() {
      silence?.cancel();
      silence = Timer(silenceLimit, end);
    }

    out = StreamController<ServerEvent>(
      onListen: () {
        heard();
        source = events.listen(
          (event) {
            heard();
            out.add(event);
          },
          onError: (Object error, StackTrace stack) {
            out.addError(error, stack);
            end();
          },
          onDone: end,
        );
      },
      onCancel: end,
    );
    return out.stream;
  }

  /// What became of a message whose answer did not arrive: `{state: done, answer}`, `running`, `stopped` (sending it
  /// again with the same [clientTurnId] finishes it) or `none` (nothing was done with it). It only reads.
  Future<Map<Object?, Object?>> turnStatus({
    required String clientTurnId,
    int? conversationId,
  }) async {
    final res = await _client.query(
      Procedures.chat.turnStatus,
      input: {'clientTurnId': clientTurnId, 'conversationId': ?conversationId},
    );
    return res is Map ? res : const {};
  }

  /// A tap on a draft card of the new assistant: confirm runs it, cancel drops it.
  Future<Map<String, Object?>> draftAction({
    required int conversationId,
    required String draftId,
    required bool confirm,
  }) async {
    final res = await _client.mutate(
      Procedures.chat.draftAction,
      input: {
        'conversationId': conversationId,
        'draftId': draftId,
        'action': confirm ? 'confirm' : 'cancel',
      },
    );
    return res is Map<String, Object?> ? res : const {};
  }

  /// Undoes what a card says, while its undo still works: the entries it recorded, or with [deleted] their deletion.
  Future<Map<String, Object?>> undoReceipt({
    required int conversationId,
    required List<int> expenseIds,
    required bool deleted,
  }) async {
    final res = await _client.mutate(
      Procedures.chat.undoReceipt,
      input: {
        'conversationId': conversationId,
        'expenseIds': expenseIds,
        'deleted': deleted,
      },
    );
    return res is Map<String, Object?> ? res : const {};
  }

  /// Lists user's active conversations (AI-03).
  Future<List<ChatConversation>> getConversations() async {
    final res = await _client.query(Procedures.chat.getConversations);
    if (res is List<Object?>) {
      return [
        for (final item in res)
          if (item is Map<String, Object?>) ChatConversation.fromJson(item),
      ];
    }
    return const [];
  }

  /// Fetches messages for a specific conversation (AI-03).
  Future<List<ChatMessage>> getConversation(int conversationId) async {
    final res = await _client.query(
      Procedures.chat.getConversation,
      input: {'conversationId': conversationId},
    );
    if (res is Map<String, Object?>) {
      final messages = res['messages'] as List<Object?>? ?? const [];
      return [
        for (final item in messages)
          if (item is Map<String, Object?>) ChatMessage.fromJson(item),
      ];
    }
    return const [];
  }

  /// Clears or deletes a conversation thread (AI-03).
  Future<bool> clearConversation(int conversationId) async {
    final res = await _client.mutate(
      Procedures.chat.clearConversation,
      input: {'conversationId': conversationId},
    );
    if (res is Map<String, Object?>) {
      return res['ok'] == true;
    }
    return true;
  }

  /// Confirms an action draft proposed by the AI (AI-02).
  Future<Map<String, Object?>> confirmAction({
    required int actionId,
    String? confirmationPhrase,
  }) async {
    final res = await _client.mutate(
      Procedures.chat.confirmAction,
      input: {'actionId': actionId, 'confirmationPhrase': ?confirmationPhrase},
    );
    if (res is Map<String, Object?>) {
      return res;
    }
    return const {'ok': true};
  }

  /// Cancels an action draft (AI-02).
  Future<bool> cancelAction(int actionId) async {
    final res = await _client.mutate(
      Procedures.chat.cancelAction,
      input: {'actionId': actionId},
    );
    if (res is Map<String, Object?>) {
      return res['ok'] == true;
    }
    return true;
  }

  /// The questions suggested on an empty chat (AI-04).
  Future<List<QuickQuestion>> getQuickActions() async {
    final res = await _client.query(Procedures.chat.getQuickActions);
    if (res is! List<Object?>) return const [];
    return [for (final item in res) ?QuickQuestion.fromJson(item)];
  }

  /// Lists remembered facts and preferences (AI-05).
  Future<List<AiMemory>> listMemories() async {
    final res = await _client.query(Procedures.chat.listMemories);
    if (res is List<Object?>) {
      return [
        for (final item in res)
          if (item is Map<String, Object?>) AiMemory.fromJson(item),
      ];
    }
    return const [];
  }

  /// Forgets a specific memory (AI-05).
  Future<bool> forgetMemory(int memoryId) async {
    final res = await _client.mutate(
      Procedures.chat.forgetMemory,
      input: {'memoryId': memoryId},
    );
    if (res is Map<String, Object?>) {
      return res['ok'] == true;
    }
    return true;
  }

  /// Clears all remembered facts (AI-05).
  Future<bool> clearAllMemories() async {
    final res = await _client.mutate(Procedures.chat.clearAllMemories);
    if (res is Map<String, Object?>) {
      return res['ok'] == true;
    }
    return true;
  }

  /// Fetches cached monthly insights for fast display (AI-06).
  /// The saved report of [month], or null when there is none; a failed call is an error, not a missing report.
  Future<MonthlyInsights?> getCachedMonthlyInsights(String month) async {
    final res = await _client.query(
      Procedures.ai.getCachedMonthlyInsights,
      input: {'month': month},
    );
    if (res is Map<String, Object?> && res['insights'] != null) {
      final isPreCloseDraft = res['isPreCloseDraft'] == true;
      final content = res['insights'];
      if (content is String) {
        final parsed = tryParseJson(content);
        if (parsed != null) {
          return MonthlyInsights.fromJson(
            parsed,
            month: month,
            isPreCloseDraft: isPreCloseDraft,
          );
        }
      } else if (content is Map<String, Object?>) {
        return MonthlyInsights.fromJson(
          content,
          month: month,
          isPreCloseDraft: isPreCloseDraft,
        );
      }
    }
    return null;
  }

  /// Generates or refreshes monthly insights (AI-06).
  Future<MonthlyInsights> generateMonthlyInsights({
    required String month,
    bool forceRefresh = false,
  }) async {
    final res = await _client.mutate(
      Procedures.ai.generateMonthlyInsights,
      input: {'month': month, 'forceRefresh': forceRefresh},
      // The server answers within a minute, whether or not a model wrote the text.
      timeout: const Duration(seconds: 65),
    );
    if (res is Map<String, Object?>) {
      final model = res['model'] as String?;
      final explicitlyUnpersisted =
          res['persisted'] == false || model == 'backend';
      final content = res['insights'];
      if (content is String) {
        final parsed = tryParseJson(content);
        if (parsed != null) {
          final blocked = parsed['hallucination_blocked'] == true;
          return MonthlyInsights.fromJson(
            parsed,
            month: month,
            persisted: !explicitlyUnpersisted && !blocked,
          );
        }
      } else if (content is Map<String, Object?>) {
        final blocked = content['hallucination_blocked'] == true;
        return MonthlyInsights.fromJson(
          content,
          month: month,
          persisted: !explicitlyUnpersisted && !blocked,
        );
      }
    }
    return MonthlyInsights(month: month, responseText: '', persisted: false);
  }

  /// Compares two months' financial patterns (AI-07).
  Future<MonthComparison> compareMonths({
    required String firstMonth,
    required String secondMonth,
  }) async {
    // The server compares `month1` with `month2`; any other names are refused as a bad request.
    final res = await _client.mutate(
      Procedures.ai.compareMonths,
      input: {'month1': firstMonth, 'month2': secondMonth},
    );
    if (res is Map<String, Object?>) {
      return MonthComparison.fromJson(
        res,
        firstMonth: firstMonth,
        secondMonth: secondMonth,
      );
    }
    return MonthComparison(
      firstMonth: firstMonth,
      secondMonth: secondMonth,
      responseText: '',
    );
  }

  /// Generates yearly spending and behaviour insights (AI-11).
  Future<Map<String, Object?>> generateYearlyInsights(String year) async {
    final res = await _client.mutate(
      Procedures.ai.generateYearlyInsights,
      input: {'year': year},
    );
    if (res is Map<String, Object?>) {
      return res;
    }
    return const {};
  }

  /// Exports the monthly report as HTML (AI-08).
  Future<String> exportMonthlyReportHtml(String month) async {
    final res = await _client.mutate(
      Procedures.export.monthlyReportHtml,
      input: {'month': month},
    );
    if (res is Map<String, Object?> && res['data'] is String) {
      return res['data'] as String;
    }
    if (res is String) return res;
    return '';
  }

  /// Whether the live call shows at all, and what the plan allows (`voice.eligibility`).
  Future<VoiceEligibility> getVoiceEligibility() async {
    final res = await _client.query(Procedures.voice.eligibility);
    if (res is Map<String, Object?>) return VoiceEligibility.fromJson(res);
    return const VoiceEligibility(available: false);
  }

  /// Asks the server for a call (`voice.startCall`) with the person's assistant (decision 0085): a single-use ticket
  /// for the socket, or the reason it said no.
  Future<VoiceStartResult> startVoiceCall({String? persona}) async {
    final res = await _client.mutate(
      Procedures.voice.startCall,
      input: {
        'client': Platform.isIOS ? 'ios' : 'android',
        'persona': ?persona,
      },
    );
    if (res is Map<String, Object?>) return VoiceStartResult.fromJson(res);
    return const VoiceStartBlocked(reason: 'unavailable', message: null);
  }

  /// Every line was busy: asks for one notification when a line is free (`voice.notifyWhenFree`).
  Future<void> notifyWhenLineFree() async {
    await _client.mutate(
      Procedures.voice.notifyWhenFree,
      input: {'wanted': true},
    );
  }

  /// The assistants the admin has on and the person's choice (`assistant.get`).
  Future<AssistantChoice> getAssistant() async {
    final res = await _client.query(Procedures.assistant.get);
    if (res is Map<String, Object?>) return AssistantChoice.fromJson(res);
    return const AssistantChoice(personas: [], chosen: null, current: 'loji');
  }

  /// Saves the person's assistant (`assistant.set`); the call, the chat and WhatsApp follow it.
  Future<void> setAssistant(String persona) async {
    await _client.mutate(Procedures.assistant.set, input: {'persona': persona});
  }

  /// The person's recent calls (`voice.listCalls`).
  Future<List<VoiceCallItem>> listVoiceCalls() async {
    final res = await _client.query(Procedures.voice.listCalls);
    final list = res is Map<String, Object?> ? res['calls'] : res;
    if (list is! List<Object?>) return const [];
    return [
      for (final item in list)
        if (item is Map<String, Object?>) ?VoiceCallItem.tryParse(item),
    ];
  }
}

Map<String, Object?>? tryParseJson(String text) {
  try {
    final decoded = convert.jsonDecode(text);
    if (decoded is Map<String, Object?>) return decoded;
  } catch (_) {}
  return null;
}
