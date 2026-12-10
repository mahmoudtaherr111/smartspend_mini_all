import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/providers.dart';
import '../auth/session_controller.dart';
import '../ledger/ledger_providers.dart';
import '../ledger/offline/outbox.dart';
import 'ai_api.dart';
import 'ai_models.dart';
import 'voice/voice_models.dart';

final aiApiProvider = Provider<AiApi>(
  (ref) => AiApi(ref.watch(trpcClientProvider)),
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

  /// The server refused or failed; [message] is its Egyptian Arabic text, safe to show, when it gave one.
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
    final convId = ref.watch(activeConversationIdProvider);
    if (convId == null) {
      return const AsyncValue.data([]);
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

    try {
      final res = await ref
          .read(aiApiProvider)
          .sendMessage(
            message: cleanText,
            conversationId: activeConvId,
            clientTurnId: turnId,
          );

      final newConvId = (res['conversationId'] as num?)?.toInt();
      if (newConvId != null && activeConvId == null) {
        ref.read(activeConversationIdProvider.notifier).select(newConvId);
        ref.invalidate(chatConversationsProvider);
      }

      final responseText = (res['response'] as String?) ?? '';
      if (res['ledgerChanged'] == true ||
          ((res['recordedExpenseIds'] as List?)?.isNotEmpty ?? false)) {
        refreshLedgerViews(ref);
      }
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
        id: DateTime.now().millisecondsSinceEpoch + 1,
        role: 'assistant',
        content: responseText,
        createdAt: DateTime.now(),
        actionDraft: actionDraft,
        clarification: clarification,
      );

      state = AsyncValue.data([...state.value ?? [], assistantMessage]);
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

/// Quick questions suggestion chips (AI-04).
final quickQuestionsProvider = FutureProvider<List<QuickQuestion>>((ref) async {
  return ref.watch(aiApiProvider).getQuickActions();
});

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
  return ref.watch(aiApiProvider).getCachedMonthlyInsights(month);
});

/// Month-over-month comparison provider (AI-07).
final monthComparisonFamily =
    FutureProvider.family<MonthComparison, (String, String)>((ref, pair) async {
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
  final res = await ref.watch(aiApiProvider).generateYearlyInsights(year);
  return (res['insights'] as String?) ??
      (res['response_text'] as String?) ??
      (res['summary'] as String?);
});

/// Whether the live call shows at all (`voice.eligibility`). It follows the session: another account on the phone
/// never sees the previous one's answer.
final voiceEligibilityProvider = FutureProvider<VoiceEligibility>((ref) async {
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
