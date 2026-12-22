import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/preferences.dart';
import '../../core/providers.dart';
import '../auth/session_controller.dart';
import '../ledger/ledger_providers.dart';
import '../ledger/offline/outbox.dart';
import 'agent_blocks.dart';
import 'ai_api.dart';
import 'ai_models.dart';
import 'assistant/assistant_providers.dart';
import 'voice/voice_models.dart';
import 'voice/voice_protocol.dart';

final aiApiProvider = Provider<AiApi>(
  (ref) => AiApi(ref.watch(trpcClientProvider)),
);

/// Whether the server answers chat through the streamed agent (`chat.agentInfo`).
/// Falls back to `false` if unavailable so legacy chat still works.
final chatUsesAgentProvider = FutureProvider<bool>((ref) async {
  ref.watch(sessionProvider);
  try {
    return await ref.watch(aiApiProvider).usesAgent();
  } catch (_) {
    return false;
  }
});

/// Holds the freshly-streamed thread for a conversation that was just created on its first turn, so selecting its new
/// id in [activeConversationIdProvider] does not flash a loading spinner over the answer already on screen.
class _SeededThreadBox {
  ({int id, List<ChatMessage> messages})? _pending;

  void set(int id, List<ChatMessage> messages) =>
      _pending = (id: id, messages: messages);

  ({int id, List<ChatMessage> messages})? take(int id) {
    final current = _pending;
    if (current == null || current.id != id) return null;
    _pending = null;
    return current;
  }
}

final _seededThreadProvider = Provider<_SeededThreadBox>(
  (ref) => _SeededThreadBox(),
);

/// Currently active conversation ID (null means a fresh conversation) (AI-03).
class ActiveConversationIdNotifier extends Notifier<int?> {
  @override
  int? build() => null;

  void select(int? conversationId) => state = conversationId;
}

final activeConversationIdProvider =
    NotifierProvider<ActiveConversationIdNotifier, int?>(
      ActiveConversationIdNotifier.new,
    );

/// Preserved message draft across network errors and daily limit errors (AI-01).
class ChatDraftNotifier extends Notifier<String> {
  @override
  String build() => '';

  void set(String text) => state = text;
  void clear() => state = '';
}

final chatDraftProvider = NotifierProvider<ChatDraftNotifier, String>(
  ChatDraftNotifier.new,
);

/// Error state when the daily message limit is reached (AI-01).
class DailyLimitErrorNotifier extends Notifier<String?> {
  @override
  String? build() => null;

  void set(String? error) => state = error;
  void clear() => state = null;
}

final dailyLimitErrorProvider =
    NotifierProvider<DailyLimitErrorNotifier, String?>(
      DailyLimitErrorNotifier.new,
    );

/// Indicates if the assistant is currently generating a response (AI-01).
class IsAssistantTypingNotifier extends Notifier<bool> {
  @override
  bool build() => false;

  void set(bool typing) => state = typing;
}

final isAssistantTypingProvider =
    NotifierProvider<IsAssistantTypingNotifier, bool>(
      IsAssistantTypingNotifier.new,
    );

/// Why a chat message got no answer (AI-01). The text goes back into the composer in every case.
final class ChatSendFailure {
  const ChatSendFailure.empty()
    : kind = ChatSendFailureKind.empty,
      message = null;
  const ChatSendFailure.offline()
    : kind = ChatSendFailureKind.offline,
      message = null;
  const ChatSendFailure.dailyLimit()
    : kind = ChatSendFailureKind.dailyLimit,
      message = null;

  /// The server refused or failed; [message] is its text in the interface language, safe to show, when it gave one.
  const ChatSendFailure.server(this.message)
    : kind = ChatSendFailureKind.server;

  final ChatSendFailureKind kind;
  final String? message;
}

enum ChatSendFailureKind { empty, offline, dailyLimit, server }

/// Messages in the active conversation thread (AI-01).
class ChatMessagesNotifier extends Notifier<AsyncValue<List<ChatMessage>>> {
  ({String text, int? conversationId, String id})? _retryTurn;

  @override
  AsyncValue<List<ChatMessage>> build() {
    // The open thread's cards are the server's words: read again in the new language, never in the middle of an answer.
    ref.listen(languageProvider, (_, _) {
      final open = ref.read(activeConversationIdProvider);
      if (open == null || ref.read(isAssistantTypingProvider)) return;
      unawaited(loadConversation(open));
    });
    final convId = ref.watch(activeConversationIdProvider);
    if (convId == null) {
      return const AsyncValue.data([]);
    }
    final seeded = ref.read(_seededThreadProvider).take(convId);
    if (seeded != null) {
      return AsyncValue.data(seeded.messages);
    }

    // Load existing messages asynchronously
    Future.microtask(() => loadConversation(convId));
    return const AsyncValue.loading();
  }

  Future<void> loadConversation(int conversationId) async {
    state = const AsyncValue.loading();
    try {
      final messages = await ref
          .read(aiApiProvider)
          .getConversation(conversationId);
      state = AsyncValue.data(messages);
    } catch (e, st) {
      state = AsyncValue.error(e, st);
    }
  }

  /// Sends a message, adding it optimistically, displaying typing indicator,
  /// and handling daily limit / offline cases (AI-01). Null when the answer arrived; otherwise why it did not, so
  /// the screen can say so instead of silently putting the text back.
  Future<ChatSendFailure?> sendMessage(String text) async {
    final cleanText = text.trim();
    if (cleanText.isEmpty) return const ChatSendFailure.empty();

    // Check connectivity
    final isOnline = ref.read(connectivityProvider).asData?.value ?? true;
    if (!isOnline) {
      ref.read(chatDraftProvider.notifier).set(cleanText);
      return const ChatSendFailure.offline();
    }

    final currentMessages = state.value ?? [];
    final tempUserMessage = ChatMessage(
      id: DateTime.now().millisecondsSinceEpoch,
      role: 'user',
      content: cleanText,
      createdAt: DateTime.now(),
    );

    // Optimistically append user message and start typing indicator
    state = AsyncValue.data([...currentMessages, tempUserMessage]);
    ref.read(isAssistantTypingProvider.notifier).set(true);
    ref.read(dailyLimitErrorProvider.notifier).clear();

    final activeConvId = ref.read(activeConversationIdProvider);
    final retryTurn = _retryTurn;
    final turnId =
        retryTurn?.text == cleanText &&
            retryTurn?.conversationId == activeConvId
        ? retryTurn!.id
        : ref.read(ledgerApiProvider).newRequestId();
    _retryTurn = (text: cleanText, conversationId: activeConvId, id: turnId);

    final useAgent =
        ref.read(chatUsesAgentProvider).value ??
        await ref.read(chatUsesAgentProvider.future).catchError((_) => false);

    try {
      if (useAgent) {
        return await _sendStreamed(
          cleanText: cleanText,
          currentMessages: currentMessages,
          tempUserMessage: tempUserMessage,
          activeConvId: activeConvId,
          turnId: turnId,
        );
      }

      final res = await ref
          .read(aiApiProvider)
          .sendMessage(
            message: cleanText,
            conversationId: activeConvId,
            clientTurnId: turnId,
          );

      final newConvId = (res['conversationId'] as num?)?.toInt();
      final responseText = (res['response'] as String?) ?? '';
      if (res['ledgerChanged'] == true ||
          ((res['recordedExpenseIds'] as List?)?.isNotEmpty ?? false)) {
        refreshLedgerViews(ref);
      }
      _followAssistant(ref, res['persona']);
      AiActionDraft? actionDraft;
      AiClarification? clarification;

      final structured = res['structured'] as Map<String, Object?>?;
      if (structured != null) {
        final actionData = chatActionData(structured);
        if (actionData != null) {
          actionDraft = AiActionDraft.fromJson(actionData);
        }
        final clarificationData =
            structured['clarification'] as Map<String, Object?>?;
        if (clarificationData != null) {
          clarification = AiClarification.fromJson(clarificationData);
        }
      }

      final assistantMessage = ChatMessage(
        id:
            (res['messageId'] as num?)?.toInt() ??
            DateTime.now().millisecondsSinceEpoch + 1,
        role: 'assistant',
        content: responseText,
        createdAt: DateTime.now(),
        actionDraft: actionDraft,
        clarification: clarification,
        agent: AgentPayload.fromJson(res['agent']),
      );

      final updated = [...currentMessages, tempUserMessage, assistantMessage];
      if (newConvId != null && activeConvId == null) {
        ref.read(_seededThreadProvider).set(newConvId, updated);
        ref.read(activeConversationIdProvider.notifier).select(newConvId);
        ref.invalidate(chatConversationsProvider);
      } else {
        state = AsyncValue.data(updated);
      }
      _retryTurn = null;
      ref.read(chatDraftProvider.notifier).clear();
      ref.read(isAssistantTypingProvider.notifier).set(false);
      return null;
    } on ApiException catch (e) {
      ref.read(isAssistantTypingProvider.notifier).set(false);
      // Roll back optimistic user bubble so no stuck bubble or duplicate send occurs
      state = AsyncValue.data(currentMessages);
      ref.read(chatDraftProvider.notifier).set(cleanText);
      if (e.code == 'TOO_MANY_REQUESTS') {
        // Daily limit reached: keep draft and show server's message + upgrade path
        ref.read(dailyLimitErrorProvider.notifier).set(e.message);
        return const ChatSendFailure.dailyLimit();
      }
      return ChatSendFailure.server(e.message);
    } on ApiNetworkException {
      ref.read(isAssistantTypingProvider.notifier).set(false);
      state = AsyncValue.data(currentMessages);
      ref.read(chatDraftProvider.notifier).set(cleanText);
      return const ChatSendFailure.offline();
    } catch (_) {
      ref.read(isAssistantTypingProvider.notifier).set(false);
      // Roll back optimistic user bubble
      state = AsyncValue.data(currentMessages);
      ref.read(chatDraftProvider.notifier).set(cleanText);
      return const ChatSendFailure.server(null);
    }
  }

  Future<ChatSendFailure?> _sendStreamed({
    required String cleanText,
    required List<ChatMessage> currentMessages,
    required ChatMessage tempUserMessage,
    required int? activeConvId,
    required String turnId,
  }) async {
    final tempAssistantId = DateTime.now().millisecondsSinceEpoch + 1;
    var pending = ChatMessage(
      id: tempAssistantId,
      role: 'assistant',
      content: '',
      createdAt: DateTime.now(),
      isPending: true,
      status: 'thinking',
    );
    state = AsyncValue.data([...currentMessages, tempUserMessage, pending]);

    var finished = false;
    await for (final event
        in ref
            .read(aiApiProvider)
            .streamMessage(
              message: cleanText,
              conversationId: activeConvId,
              clientTurnId: turnId,
            )) {
      final data = event.data is Map
          ? event.data! as Map
          : const <String, Object?>{};
      switch (event.event) {
        case 'status':
          final status = data['status'] as String?;
          if (status != null && status.isNotEmpty) {
            pending = pending.copyWith(status: status);
            state = AsyncValue.data([
              ...currentMessages,
              tempUserMessage,
              pending,
            ]);
          }
        case 'delta':
          final delta = data['text'] as String? ?? '';
          if (delta.isNotEmpty) {
            pending = pending.copyWith(
              content: '${pending.content}$delta',
              clearStatus: true,
            );
            state = AsyncValue.data([
              ...currentMessages,
              tempUserMessage,
              pending,
            ]);
          }
        case 'block':
          final nextAgent = (pending.agent ?? const AgentPayload()).withBlock(
            data['block'],
          );
          pending = pending.copyWith(agent: nextAgent);
          state = AsyncValue.data([
            ...currentMessages,
            tempUserMessage,
            pending,
          ]);
        case 'error':
          final code = (data['code'] as String?) ?? 'INTERNAL_SERVER_ERROR';
          final message = (data['message'] as String?) ?? '';
          throw ApiException(
            code: code,
            message: message,
            httpStatus: code == 'TOO_MANY_REQUESTS' ? 429 : 500,
          );
        case 'done':
          finished = true;
          final newConvId = (data['conversationId'] as num?)?.toInt();
          final responseText = (data['response'] as String?) ?? pending.content;
          final payload =
              AgentPayload.fromJson(data['agent'] ?? data['payload']) ??
              pending.agent;
          if (data['ledgerChanged'] == true ||
              ((data['recordedExpenseIds'] as List?)?.isNotEmpty ?? false) ||
              (payload?.ledgerChanged ?? false) ||
              (payload?.recordedExpenseIds.isNotEmpty ?? false)) {
            refreshLedgerViews(ref);
          }
          _followAssistant(ref, data['persona']);
          final finalAssistant = pending.copyWith(
            id: (data['messageId'] as num?)?.toInt() ?? tempAssistantId,
            content: responseText,
            agent: payload,
            isPending: false,
            clearStatus: true,
          );
          final finalList = [
            ...currentMessages,
            tempUserMessage,
            finalAssistant,
          ];
          if (newConvId != null && activeConvId == null) {
            ref.read(_seededThreadProvider).set(newConvId, finalList);
            ref.read(activeConversationIdProvider.notifier).select(newConvId);
            ref.invalidate(chatConversationsProvider);
          } else {
            state = AsyncValue.data(finalList);
          }
      }
    }

    if (!finished) {
      // Connection ended without `done`: keep `_retryTurn` with the same `turnId` so retry replays cleanly.
      throw ApiNetworkException(
        'Stream ended before done',
        language: ref.read(languageProvider).code,
      );
    }

    _retryTurn = null;
    ref.read(chatDraftProvider.notifier).clear();
    ref.read(isAssistantTypingProvider.notifier).set(false);
    return null;
  }

  /// Confirms or cancels a draft card produced by the new assistant (`chat.draftAction`).
  /// Returns an error message on failure, or null on success.
  Future<String?> actOnDraft({
    required String draftId,
    required bool confirm,
  }) async {
    final convId = ref.read(activeConversationIdProvider);
    if (convId == null) return '';
    _setDraftCardStatus(draftId, VoiceDraftStatus.executing);
    try {
      final res = await ref
          .read(aiApiProvider)
          .draftAction(
            conversationId: convId,
            draftId: draftId,
            confirm: confirm,
          );
      final ok = res['ok'] == true;
      final message = res['message'] as String?;
      final status = ok
          ? (confirm ? VoiceDraftStatus.executed : VoiceDraftStatus.cancelled)
          : VoiceDraftStatus.failed;
      _setDraftCardStatus(draftId, status, message: message);
      if (ok && confirm) {
        refreshLedgerViews(ref);
      }
      return ok ? null : (message ?? '');
    } on ApiException catch (e) {
      _setDraftCardStatus(draftId, VoiceDraftStatus.pending);
      return e.message;
    } catch (_) {
      _setDraftCardStatus(draftId, VoiceDraftStatus.pending);
      return '';
    }
  }

  /// Undoes expenses recorded by a receipt block (`chat.undoReceipt`).
  /// Returns an error message on failure, or null on success.
  Future<String?> undoReceipt(List<int> expenseIds) async {
    final convId = ref.read(activeConversationIdProvider);
    if (convId == null || expenseIds.isEmpty) return '';
    try {
      final res = await ref
          .read(aiApiProvider)
          .undoReceipt(conversationId: convId, expenseIds: expenseIds);
      if (res['ok'] == false) {
        return (res['message'] as String?) ?? '';
      }
      _markReceiptUndone(expenseIds);
      refreshLedgerViews(ref);
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (_) {
      return '';
    }
  }

  void _setDraftCardStatus(
    String draftId,
    VoiceDraftStatus status, {
    String? message,
  }) {
    final list = state.value;
    if (list == null) return;
    final updated = list.map((msg) {
      final agent = msg.agent;
      if (agent == null || agent.cards.isEmpty) return msg;
      var changed = false;
      final nextCards = [
        for (final card in agent.cards)
          if (card is VoiceDraftCard && card.draftId == draftId)
            (() {
              changed = true;
              return card.copyWith(status: status, message: message);
            })()
          else
            card,
      ];
      return changed
          ? msg.copyWith(agent: agent.copyWith(cards: nextCards))
          : msg;
    }).toList();
    state = AsyncValue.data(updated);
  }

  void _markReceiptUndone(List<int> expenseIds) {
    final list = state.value;
    if (list == null) return;
    final target = expenseIds.toSet();
    final updated = list.map((msg) {
      final agent = msg.agent;
      if (agent == null || agent.receipts.isEmpty) return msg;
      var changed = false;
      final nextReceipts = [
        for (final receipt in agent.receipts)
          if (!receipt.undone && receipt.expenseIds.any(target.contains))
            (() {
              changed = true;
              return receipt.asUndone();
            })()
          else
            receipt,
      ];
      return changed
          ? msg.copyWith(agent: agent.copyWith(receipts: nextReceipts))
          : msg;
    }).toList();
    state = AsyncValue.data(updated);
  }

  /// Updates status of an action draft in message list when confirmed or cancelled (AI-02).
  void updateActionStatus(String actionDraftId, String newStatus) {
    final list = state.value;
    if (list == null) return;
    final updated = list.map((msg) {
      if (msg.actionDraft?.id == actionDraftId) {
        return msg.copyWith(
          actionDraft: msg.actionDraft!.copyWith(status: newStatus),
        );
      }
      return msg;
    }).toList();
    state = AsyncValue.data(updated);
  }

  void showActionFollowUp(String content, List<Object?> artifacts) {
    for (final artifact in artifacts.whereType<Map<String, Object?>>()) {
      if (artifact['type'] != 'action_confirmation') continue;
      final payload = artifact['payload'];
      if (payload is! Map<String, Object?> ||
          payload['actionName'] != 'action.undo') {
        continue;
      }
      final draft = AiActionDraft.fromJson(payload);
      final messages = state.value ?? [];
      if (draft.actionId == 0 ||
          messages.any(
            (message) => message.actionDraft?.actionId == draft.actionId,
          )) {
        return;
      }
      final now = DateTime.now();
      state = AsyncValue.data([
        ...messages,
        ChatMessage(
          id: now.microsecondsSinceEpoch,
          role: 'assistant',
          content: content,
          createdAt: now,
          actionDraft: draft,
        ),
      ]);
      return;
    }
  }

  void clearLocal() {
    state = const AsyncValue.data([]);
    // A new conversation gets its own suggestions, also when the opening was already showing.
    ref.invalidate(quickQuestionsProvider);
    ref.read(chatDraftProvider.notifier).clear();
    ref.read(dailyLimitErrorProvider.notifier).clear();
  }
}

final chatMessagesProvider =
    NotifierProvider<ChatMessagesNotifier, AsyncValue<List<ChatMessage>>>(
      ChatMessagesNotifier.new,
    );

/// List of past conversation threads (AI-03).
final chatConversationsProvider = FutureProvider<List<ChatConversation>>((
  ref,
) async {
  return ref.watch(aiApiProvider).getConversations();
});

/// The questions suggested on an empty chat (AI-04). The server picks them from the person's records, so they are
/// asked again for another account or language, each time the opening comes back, and after the ledger changes. A
/// failure is not retried: the chat opens without them.
final quickQuestionsProvider = FutureProvider.autoDispose<List<QuickQuestion>>((
  ref,
) {
  // The account, not every step of restoring its session.
  ref.watch(
    sessionProvider.select(
      (session) => switch (session) {
        SignedIn(:final user?) => '${user.kind.name}:${user.id}',
        _ => null,
      },
    ),
  );
  ref.watch(languageProvider);
  return ref.watch(aiApiProvider).getQuickActions();
}, retry: (_, _) => null);

/// Long-term memories list (AI-05).
final aiMemoriesProvider = FutureProvider<List<AiMemory>>((ref) async {
  return ref.watch(aiApiProvider).listMemories();
});

/// How many months back from the current one the report shows: 0 is the current month, which the server names
/// (mobile rule 8).
class ReportMonthsBackNotifier extends Notifier<int> {
  @override
  int build() => 0;

  void previous() => state = state + 1;

  void next() {
    if (state > 0) state = state - 1;
  }
}

final reportMonthsBackProvider =
    NotifierProvider<ReportMonthsBackNotifier, int>(
      ReportMonthsBackNotifier.new,
    );

/// The month's saved report (AI-06), or null when none was made yet. Making one calls a model and costs money, so
/// it happens only when the person asks for it, as on the website, never by opening the tab or stepping through
/// months.
final monthlyReportFamily = FutureProvider.family<MonthlyInsights?, String>((
  ref,
  month,
) async {
  // The server writes these in the interface language, so a change of language asks again.
  ref.watch(languageProvider);
  return ref.watch(aiApiProvider).getCachedMonthlyInsights(month);
});

/// Month-over-month comparison provider (AI-07).
final monthComparisonFamily =
    FutureProvider.family<MonthComparison, (String, String)>((ref, pair) async {
      ref.watch(languageProvider);
      return ref
          .watch(aiApiProvider)
          .compareMonths(firstMonth: pair.$1, secondMonth: pair.$2);
    });

/// The analysis of one year (AI-11), kept for the session: each run costs a model call. Null when there is too little
/// data to say anything.
final yearlyInsightsFamily = FutureProvider.family<String?, String>((
  ref,
  year,
) async {
  ref.watch(languageProvider);
  final res = await ref.watch(aiApiProvider).generateYearlyInsights(year);
  return (res['insights'] as String?) ??
      (res['response_text'] as String?) ??
      (res['summary'] as String?);
});

/// Whether the live call shows at all (`voice.eligibility`). It follows the session: another account on the phone
/// never sees the previous one's answer.
final voiceEligibilityProvider = FutureProvider<VoiceEligibility>((ref) async {
  ref.watch(languageProvider);
  ref.watch(sessionProvider);
  return ref.watch(aiApiProvider).getVoiceEligibility();
});

/// Past voice call history (AI-10).
final pastVoiceCallsProvider = FutureProvider<List<VoiceCallItem>>((ref) async {
  ref.watch(sessionProvider);
  return ref.watch(aiApiProvider).listVoiceCalls();
});

/// Refreshes every ledger screen after the assistant changed the ledger (AI-02), through the ledger's own list so
/// the statistics of each month, budgets, debts, calendar and wallets all follow. A shorter copy of that list left
/// `monthStatsByMonthProvider` cached, so the stats tab kept showing the month as it was before the change.
void refreshLedgerViews(Ref ref) => invalidateLedgerContainer(ref.container);

/// The same as [refreshLedgerViews] from a widget.
void refreshLedgerViewsFromWidget(WidgetRef ref) => refreshLedger(ref);

/// The assistant that answered (decision 0085): «عايز أكلم حازم» switched it on the server, and the chat's header and
/// the next call follow.
void _followAssistant(Ref ref, Object? persona) {
  if (persona is String) {
    ref.read(assistantChoiceProvider.notifier).answeredBy(persona);
  }
}
