import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/app_localizations.dart';
import '../privacy/ai_consent.dart';
import 'ai_chat_view.dart';
import 'ai_compare_view.dart';
import 'ai_conversations_sheet.dart';
import 'ai_memories_sheet.dart';
import 'ai_providers.dart';
import 'ai_report_view.dart';
import 'ai_yearly_insights_view.dart';
import 'assistant/assistant_picker_sheet.dart';
import 'assistant/assistant_providers.dart';
import 'voice/past_calls_view.dart';
import 'voice/voice_call_launcher.dart';

/// The central container screen for all AI features in SmartSpend AI (AI-01 through AI-11).
///
/// The call's button and its tab show only when the server says calls are available (`voice.eligibility`): the
/// admin's kill switch and the plan's settings decide, not a flag in the app.
class AiCenterScreen extends ConsumerStatefulWidget {
  const AiCenterScreen({super.key, this.initialConversationId, this.opening});

  final int? initialConversationId;

  /// Changes each time the app is sent here (`openAppRoute`): the same conversation asked for again is opened again.
  final Object? opening;

  @override
  ConsumerState<AiCenterScreen> createState() => _AiCenterScreenState();
}

class _AiCenterScreenState extends ConsumerState<AiCenterScreen>
    with TickerProviderStateMixin {
  /// The call tab sits after the comparison, before the yearly report.
  static const _callsTabIndex = 3;

  late TabController _tabController;
  late bool _showCalls;

  @override
  void initState() {
    super.initState();
    _showCalls = ref.read(voiceEligibilityProvider).value?.available ?? false;
    _tabController = TabController(length: _showCalls ? 5 : 4, vsync: this);
    _applyInitialConversation(widget.initialConversationId);
    WidgetsBinding.instance.addPostFrameCallback((_) => _askAssistantOnce());
  }

  /// The first time: who to talk to, Loji or Hazem (decision 0085). Closing the sheet keeps Loji for now; the call
  /// asks again, and Settings changes it any time.
  bool _askedAssistant = false;
  Future<void> _askAssistantOnce() async {
    if (_askedAssistant || !mounted) return;
    _askedAssistant = true;
    try {
      final choice = await ref.read(assistantChoiceProvider.future);
      if (!mounted || !choice.needsChoice) return;
      await pickAssistant(
        context,
        choice: choice,
        save: ref.read(assistantChoiceProvider.notifier).choose,
      );
    } on Object {
      // Without an answer from the server the chat still works, with Loji.
    }
  }

  @override
  void didUpdateWidget(covariant AiCenterScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.initialConversationId != oldWidget.initialConversationId ||
        widget.opening != oldWidget.opening) {
      _applyInitialConversation(widget.initialConversationId);
    }
  }

  void _startCall() => startVoiceCallFlow(
    context,
    ref,
    onChat: () => _tabController.animateTo(0),
  );

  void _applyInitialConversation(int? convId) {
    if (convId == null || convId <= 0) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (ref.read(activeConversationIdProvider) == convId) {
        // Already the open one: what was added to it since, such as a receipt from WhatsApp, is read.
        unawaited(
          ref
              .read(chatMessagesProvider.notifier)
              .loadConversation(convId, inPlace: true),
        );
      } else {
        ref.read(activeConversationIdProvider.notifier).select(convId);
      }
      if (_tabController.index != 0) {
        _tabController.animateTo(0);
      }
    });
  }

  @override
  void dispose() {
    _tabController.dispose();
    super.dispose();
  }

  /// The tabs change when the server's answer arrives; the person stays on the tab they were on.
  void _syncTabs(bool show) {
    if (show == _showCalls) return;
    final old = _tabController;
    var index = old.index;
    if (show && index >= _callsTabIndex) index += 1;
    if (!show && index > _callsTabIndex) index -= 1;
    if (!show && index == _callsTabIndex) index = 0;
    setState(() {
      _showCalls = show;
      _tabController = TabController(
        length: show ? 5 : 4,
        vsync: this,
        initialIndex: index,
      );
    });
    old.dispose();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(voiceEligibilityProvider, (previous, next) {
      _syncTabs(next.value?.available ?? false);
    });
    return Scaffold(
      appBar: AppBar(
        title: Text(AppLocalizations.of(context).aiAiCenter),
        actions: [
          // Live Voice Call button (AI-09)
          if (_showCalls)
            IconButton(
              icon: const Icon(Icons.phone_in_talk_outlined),
              tooltip: AppLocalizations.of(context).aiLiveCall2,
              onPressed: _startCall,
            ),
          // Long-term Memories list (AI-05)
          IconButton(
            icon: const Icon(Icons.psychology_outlined),
            tooltip: AppLocalizations.of(context).aiWhatTheAssistantRemembers,
            onPressed: () => AiMemoriesSheet.show(context),
          ),
          // Conversation threads (AI-03)
          IconButton(
            icon: const Icon(Icons.forum_outlined),
            tooltip: AppLocalizations.of(context).aiPastConversations,
            onPressed: () => AiConversationsSheet.show(context),
          ),
        ],
        bottom: TabBar(
          controller: _tabController,
          isScrollable: true,
          tabAlignment: TabAlignment.start,
          tabs: [
            Tab(text: AppLocalizations.of(context).aiChat),
            Tab(text: AppLocalizations.of(context).aiMonthlyReport),
            Tab(text: AppLocalizations.of(context).aiCompareMonths),
            if (_showCalls) Tab(text: AppLocalizations.of(context).aiCalls),
            Tab(text: AppLocalizations.of(context).aiYearlyReport),
          ],
        ),
      ),
      body: TabBarView(
        controller: _tabController,
        children: [
          // 1. Interactive Chat (AI-01, AI-02, AI-04)
          const AiChatView(),

          // 2. Monthly Financial Report (AI-06, AI-08)
          const AiConsentGate(child: AiReportView()),

          // 3. Month-over-Month Comparison (AI-07)
          const AiConsentGate(child: AiCompareView()),

          // 4. Past Voice Calls History (AI-10)
          if (_showCalls) PastCallsView(onStartNewCall: _startCall),

          // 5. Yearly Insights (AI-11)
          const AiConsentGate(child: AiYearlyInsightsView()),
        ],
      ),
    );
  }
}
