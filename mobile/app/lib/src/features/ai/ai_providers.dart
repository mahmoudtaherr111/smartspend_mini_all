import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/preferences.dart';
import '../../core/providers.dart';
import '../account/smart_profile.dart';
import '../auth/session_controller.dart';
import '../ledger/ledger_providers.dart';
import 'agent_blocks.dart';
import 'ai_api.dart';
import 'ai_models.dart';
import 'chat_turns.dart';
import 'voice/voice_models.dart';
import 'voice/voice_protocol.dart';

export 'chat_turns.dart' show ChatSendFailure, ChatSendFailureKind;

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

/// Messages in the active conversation thread (AI-01). A message on its way to its answer is drawn here by [ChatTurns],
/// only while the conversation it belongs to is the open one.
class ChatMessagesNotifier extends Notifier<AsyncValue<List<ChatMessage>>> {
  @override
  AsyncValue<List<ChatMessage>> build() {
    final turns = ref.read(chatTurnsProvider);
    // The open thread's cards are the server's words: read again in the new language, never in the middle of an answer.
    ref.listen(languageProvider, (_, _) {
      final open = ref.read(activeConversationIdProvider);
      if (open == null || turns.running != null) return;
      unawaited(loadConversation(open));
    });
    final convId = ref.watch(activeConversationIdProvider);
    final underway = turns.opened(convId);
    if (underway != null) return AsyncValue.data(underway);
    if (convId == null) return const AsyncValue.data([]);

    // Load existing messages asynchronously
    Future.microtask(() => loadConversation(convId));
    return const AsyncValue.loading();
  }

  /// Draws a thread as [ChatTurns] has it.
  void show(List<ChatMessage> messages) => state = AsyncValue.data(messages);

  /// Reads a thread from the server. [inPlace] keeps what shows until the new one is here, and when it cannot be read:
  /// an earlier card of the open thread changed there (a corrected or deleted entry).
  Future<void> loadConversation(
    int conversationId, {
    bool inPlace = false,
  }) async {
    final turns = ref.read(chatTurnsProvider);
    final thread = turns.openThread;
    // Another thread was opened, or a message was sent in this one, while it was read: what shows now is newer.
    bool stale() =>
        !ref.mounted ||
        turns.openThread != thread ||
        turns.running?.thread == thread;
    if (!inPlace) state = const AsyncValue.loading();
    try {
      final messages = await ref
          .read(aiApiProvider)
          .getConversation(conversationId);
      if (!stale()) state = AsyncValue.data(messages);
    } catch (e, st) {
      if (!stale() && !inPlace) state = AsyncValue.error(e, st);
    }
  }

  /// Sends a message (AI-01). Null when it has its answer; otherwise why it does not, so the screen can say so instead
  /// of silently putting the text back.
  Future<ChatSendFailure?> sendMessage(String text) =>
      ref.read(chatTurnsProvider).send(text);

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
      final block = res['block'];
      final status = ok
          ? (confirm ? VoiceDraftStatus.executed : VoiceDraftStatus.cancelled)
          // Nobody knows yet whether it was done: tapping it again finds out, and never does it twice.
          : block is Map && block['status'] == 'executing'
          ? VoiceDraftStatus.pending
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

  /// Undoes a receipt block (`chat.undoReceipt`): the entries it recorded are deleted, or the one it deleted comes back.
  /// Returns an error message on failure, or null on success.
  Future<String?> undoReceipt(AgentReceipt receipt) async {
    final convId = ref.read(activeConversationIdProvider);
    final expenseIds = receipt.expenseIds;
    if (convId == null || expenseIds.isEmpty) return '';
    try {
      final res = await ref
          .read(aiApiProvider)
          .undoReceipt(
            conversationId: convId,
            expenseIds: expenseIds,
            deleted: receipt.deleted,
          );
      if (res['ok'] == false) {
        return (res['message'] as String?) ?? '';
      }
      _markReceiptUndone(receipt);
      refreshLedgerViews(ref);
      // The entry is back, and so is its line in the receipt that recorded it.
      if (receipt.deleted) {
        unawaited(loadConversation(convId, inPlace: true));
      }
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

  void _markReceiptUndone(AgentReceipt undone) {
    final list = state.value;
    if (list == null) return;
    final target = undone.expenseIds.toSet();
    final updated = list.map((msg) {
      final agent = msg.agent;
      if (agent == null || agent.receipts.isEmpty) return msg;
      var changed = false;
      final nextReceipts = [
        for (final receipt in agent.receipts)
          if (!receipt.undone &&
              receipt.deleted == undone.deleted &&
              receipt.expenseIds.any(target.contains))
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
    ref.read(chatTurnsProvider).opened(null);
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
/// months. Its figures are the ledger's of today, so a ledger change reads it again (`invalidateLedgerContainer`).
final monthlyReportFamily = FutureProvider.family<MonthlyInsights?, String>((
  ref,
  month,
) async {
  // The server writes these in the interface language, so a change of language asks again.
  ref.watch(languageProvider);
  return ref.watch(aiApiProvider).getCachedMonthlyInsights(month);
});

/// Two months side by side (AI-07), worked out by the server from the ledger with no model: asked for each time the
/// comparison opens, and again when the ledger changes.
final monthComparisonFamily = FutureProvider.autoDispose
    .family<MonthComparison, (String, String)>((ref, pair) async {
      ref.watch(languageProvider);
      return ref
          .watch(aiApiProvider)
          .compareMonths(firstMonth: pair.$1, secondMonth: pair.$2);
    });

/// The analysis of one year (AI-11), worked out from the ledger with no model, read as the comparison is. Null when
/// there is too little data to say anything.
final yearlyInsightsFamily = FutureProvider.autoDispose.family<String?, String>(
  (ref, year) async {
    ref.watch(languageProvider);
    final res = await ref.watch(aiApiProvider).generateYearlyInsights(year);
    return (res['insights'] as String?) ??
        (res['response_text'] as String?) ??
        (res['summary'] as String?);
  },
);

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
/// The profile is asked for too: the assistant can change the income and the payday the month runs from.
void refreshLedgerViews(Ref ref) => _refreshLedgerViews(ref.container);

/// The same as [refreshLedgerViews] from a widget.
void refreshLedgerViewsFromWidget(WidgetRef ref) =>
    _refreshLedgerViews(ref.container);

void _refreshLedgerViews(ProviderContainer container) {
  invalidateLedgerContainer(container);
  container.read(smartProfileProvider.notifier).ask().ignore();
}
