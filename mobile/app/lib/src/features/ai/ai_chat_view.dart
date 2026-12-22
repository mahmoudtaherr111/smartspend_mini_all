import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../account/account_providers.dart';
import '../account/onboarding_questions_screen.dart';
import '../auth/session_controller.dart';
import '../infrastructure/remote_config.dart';
import '../ledger/category_names.dart';
import '../ledger/ledger_providers.dart';
import '../ledger/offline/outbox.dart';
import '../stats/stats_providers.dart';
import 'agent_blocks_view.dart';
import 'ai_action_card.dart';
import 'ai_models.dart';
import 'ai_providers.dart';
import 'assistant/assistant_row.dart';

/// The interactive AI chatbot conversation view (AI-01, AI-02, AI-04).
class AiChatView extends ConsumerStatefulWidget {
  const AiChatView({super.key});

  @override
  ConsumerState<AiChatView> createState() => _AiChatViewState();
}

class _AiChatViewState extends ConsumerState<AiChatView> {
  final _textController = TextEditingController();
  final _scrollController = ScrollController();
  final _focusNode = FocusNode();

  @override
  void initState() {
    super.initState();
    final savedDraft = ref.read(chatDraftProvider);
    if (savedDraft.isNotEmpty) {
      _textController.text = savedDraft;
    }
  }

  @override
  void dispose() {
    _textController.dispose();
    _scrollController.dispose();
    _focusNode.dispose();
    super.dispose();
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scrollController.hasClients) {
        _scrollController.animateTo(
          _scrollController.position.maxScrollExtent,
          duration: const Duration(milliseconds: 250),
          curve: Curves.easeOut,
        );
      }
    });
  }

  /// The admin stopped the chat (`appConfig.get`): nothing can be sent until it is back.
  bool get _chatStopped =>
      ref.read(remoteConfigProvider).value?.aiOff.contains('chat') ?? false;

  Future<void> _handleSend([String? prompt]) async {
    final text = (prompt ?? _textController.text).trim();
    if (text.isEmpty || _chatStopped) return;
    final l10n = AppLocalizations.of(context);

    final isOnline = ref.read(connectivityProvider).asData?.value ?? true;
    if (!isOnline) {
      showSmartSpendNotice(context, l10n.aiWeNeedInternetToAnswer);
      return;
    }

    final typed = prompt == null;
    if (typed) _textController.clear();
    _scrollToBottom();

    final failure = await ref
        .read(chatMessagesProvider.notifier)
        .sendMessage(text);
    if (!mounted) return;
    if (failure == null) {
      _scrollToBottom();
      return;
    }
    // A typed message goes back into the composer; a suggested one was never typed.
    final draft = ref.read(chatDraftProvider);
    if (typed && draft.isNotEmpty && _textController.text.isEmpty) {
      _textController.text = draft;
    } else if (!typed) {
      ref.read(chatDraftProvider.notifier).set(_textController.text);
    }
    switch (failure.kind) {
      case ChatSendFailureKind.offline:
        showSmartSpendNotice(context, l10n.aiWeNeedInternetToAnswer);
      case ChatSendFailureKind.server:
        showSmartSpendNotice(context, failure.message ?? l10n.aiNoAnswer);
      case ChatSendFailureKind.dailyLimit || ChatSendFailureKind.empty:
        break;
    }
  }

  @override
  Widget build(BuildContext context) {
    final messagesAsync = ref.watch(chatMessagesProvider);
    final isTyping = ref.watch(isAssistantTypingProvider);
    final dailyLimitError = ref.watch(dailyLimitErrorProvider);
    final isOnline = ref.watch(connectivityProvider).asData?.value ?? true;
    final chatStopped =
        ref.watch(remoteConfigProvider).value?.aiOff.contains('chat') ?? false;
    // Watched only while the opening shows, so it is asked afresh each time the opening comes back.
    final showOpening =
        (messagesAsync.value?.isEmpty ?? false) && isOnline && !chatStopped;
    final suggestions = showOpening
        ? _suggestions(ref.watch(quickQuestionsProvider))
        : null;

    return Column(
      children: [
        if (!isOnline)
          OfflineBanner(AppLocalizations.of(context).aiYouReOfflineYourDraft),

        // Who answers, and the way to change it (decision 0085).
        const AssistantChatHeader(),

        // Daily limit reached, with the way past it
        if (dailyLimitError != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(
              SmartSpendSpacing.screen,
              SmartSpendSpacing.sm,
              SmartSpendSpacing.screen,
              0,
            ),
            child: InlineMessage(
              dailyLimitError,
              tone: MessageTone.warning,
              icon: Icons.bolt_rounded,
              action: TextButton(
                onPressed: () => showUpgradePromptSheet(
                  context: context,
                  reason: UpgradeLimitReason.aiTokens,
                ),
                child: Text(AppLocalizations.of(context).aiUpgradeToPro),
              ),
            ),
          ),

        if (chatStopped)
          Padding(
            padding: const EdgeInsets.fromLTRB(
              SmartSpendSpacing.screen,
              SmartSpendSpacing.sm,
              SmartSpendSpacing.screen,
              0,
            ),
            child: InlineMessage(
              AppLocalizations.of(context).aiChatStopped,
              tone: MessageTone.warning,
            ),
          ),

        // Message List
        Expanded(
          child: messagesAsync.when(
            loading: () => const Center(child: CircularProgressIndicator()),
            error: (err, _) => Center(
              child: ErrorState(
                message: AppLocalizations.of(context).aiWeCanTLoadYour,
                retryLabel: AppLocalizations.of(context).retry,
                onRetry: () {
                  final id = ref.read(activeConversationIdProvider);
                  if (id != null) {
                    ref
                        .read(chatMessagesProvider.notifier)
                        .loadConversation(id);
                  }
                },
              ),
            ),
            data: (messages) {
              final hasPendingAssistant =
                  messages.isNotEmpty &&
                  messages.last.role == 'assistant' &&
                  messages.last.isPending;
              final showTypingBubble = isTyping && !hasPendingAssistant;

              return ListView.builder(
                controller: _scrollController,
                keyboardDismissBehavior:
                    ScrollViewKeyboardDismissBehavior.onDrag,
                padding: const EdgeInsets.symmetric(
                  horizontal: SmartSpendSpacing.screen,
                  vertical: SmartSpendSpacing.md,
                ),
                itemCount:
                    messages.length +
                    (showTypingBubble ? 1 : 0) +
                    (showOpening ? 1 : 0),
                itemBuilder: (context, index) {
                  if (showOpening && index == 0) {
                    return _buildOpening(suggestions);
                  }

                  final msgIndex = showOpening ? index - 1 : index;
                  if (msgIndex < messages.length) {
                    return _buildMessageBubble(
                      messages[msgIndex],
                      isLatest: msgIndex == messages.length - 1,
                    );
                  }

                  // Typing indicator bubble
                  return _buildTypingIndicator();
                },
              );
            },
          ),
        ),

        // Composer at bottom above keyboard
        SmartSpendGlassDock(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              Expanded(
                child: TextField(
                  controller: _textController,
                  focusNode: _focusNode,
                  enabled: !chatStopped,
                  minLines: 1,
                  maxLines: 6,
                  textInputAction: TextInputAction.send,
                  onChanged: (value) =>
                      ref.read(chatDraftProvider.notifier).set(value),
                  onSubmitted: (_) => _handleSend(),
                  decoration: InputDecoration(
                    hintText: isOnline
                        ? AppLocalizations.of(context).aiAskAboutYourSpending
                        : AppLocalizations.of(context).aiSendingNeedsInternet,
                  ),
                ),
              ),
              const SizedBox(width: SmartSpendSpacing.sm),
              IconButton.filled(
                tooltip: AppLocalizations.of(context).aiSend,
                constraints: const BoxConstraints.tightFor(
                  width: 48,
                  height: 48,
                ),
                onPressed: isTyping || chatStopped ? null : _handleSend,
                icon: const Icon(Icons.arrow_upward_rounded),
              ),
            ],
          ),
        ),
      ],
    );
  }

  /// The line about the person's own month, read from the statistics the app already has, so it costs no model
  /// call. Null until something was recorded this month.
  String? _monthLine() {
    final month = ref.watch(currentMonthProvider).value;
    final stats = month == null
        ? null
        : ref.watch(monthStatsByMonthProvider(month)).value;
    if (stats == null || stats.expense <= 0 || stats.categories.isEmpty) {
      return null;
    }
    final top = stats.categories.reduce((a, b) => a.amount >= b.amount ? a : b);
    return AppLocalizations.of(context).aiOpeningMonth(
      moneyText(context, stats.expense),
      context.categoryText(top.name),
    );
  }

  /// The suggestions to draw: null while they load, empty when there is none to show. After another account or
  /// language the earlier ones are not shown while the new ones are on their way.
  static List<QuickQuestion>? _suggestions(
    AsyncValue<List<QuickQuestion>> async,
  ) {
    if (async.isReloading) return null;
    if (async.hasError) return const [];
    return async.value?.take(_suggestionsShown).toList();
  }

  /// The person's first name, as much of it as a greeting holds; null until the session knows it.
  static String? _firstName(SessionState session) {
    if (session is! SignedIn) return null;
    final word = session.user?.name.trim().split(RegExp(r'\s+')).first ?? '';
    return word.isEmpty ? null : String.fromCharCodes(word.runes.take(20));
  }

  Widget _buildOpening(List<QuickQuestion>? suggestions) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final monthLine = _monthLine();
    final name = _firstName(ref.watch(sessionProvider));
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: SmartSpendSpacing.sm),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const _AssistantMark(),
              const SizedBox(width: SmartSpendSpacing.sm),
              Expanded(
                child: Text(
                  name == null
                      ? l10n.aiHiThere
                      : l10n.aiHiName(inlineName(name)),
                  style: textTheme.titleMedium,
                ),
              ),
            ],
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          Text(
            monthLine ?? l10n.aiAskAboutYourSpendingOr,
            style: monthLine == null
                ? textTheme.bodyMedium?.copyWith(color: colors.mutedForeground)
                : textTheme.bodyLarge,
          ),
          if (suggestions == null)
            GroupedSection(
              title: l10n.aiTryAsking,
              children: [
                for (var i = 0; i < _suggestionsShown; i++)
                  const _SuggestionPlaceholder(),
              ],
            )
          else if (suggestions.isNotEmpty)
            GroupedSection(
              title: l10n.aiTryAsking,
              children: [
                for (final question in suggestions)
                  GroupedRow(
                    icon: _starterIcons[question.icon] ?? Icons.auto_awesome,
                    tint: colors.ai,
                    title: _shown(context, question.label),
                    onTap: () => _handleSend(question.prompt),
                  ),
              ],
            ),
          // A question that makes the answers better is asked here, where its use is plain.
          if (ref.watch(nextPersonalQuestionProvider).value != null) ...[
            const SizedBox(height: SmartSpendSpacing.lg),
            GroupedSection(
              children: [
                GroupedRow(
                  icon: Icons.psychology_outlined,
                  tint: colors.ai,
                  title: l10n.aiOneQuestion,
                  subtitle: l10n.aiOneQuestionBody,
                  onTap: () => context.push(OnboardingQuestionsScreen.path),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  String _agentStatusText(AppLocalizations l10n, String? status) =>
      switch (status) {
        'looking_up' => l10n.callWaitRecords,
        'analyzing' => l10n.callWaitAnalysis,
        'saving' => l10n.callWaitSaving,
        'guide' => l10n.callWaitGuide,
        'market' => l10n.callWaitMarket,
        'memory' => l10n.callWaitMemory,
        _ => l10n.aiThinking,
      };

  Widget _buildMessageBubble(ChatMessage msg, {bool isLatest = false}) {
    final isUser = msg.role == 'user';
    final colors = context.smartSpendColors;
    final l10n = AppLocalizations.of(context);
    const tail = Radius.circular(SmartSpendSpacing.xs);
    const corner = Radius.circular(SmartSpendRadii.md);
    // The mark's width and the gap after it, so what belongs to a message lines up under its text.
    const indent = _AssistantMark.size + SmartSpendSpacing.sm;
    final showStatus = !isUser && msg.isPending && msg.content.isEmpty;

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: SmartSpendSpacing.xs),
      child: Column(
        crossAxisAlignment: isUser
            ? CrossAxisAlignment.end
            : CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: isUser
                ? MainAxisAlignment.end
                : MainAxisAlignment.start,
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              if (!isUser) ...[
                const _AssistantMark(),
                const SizedBox(width: SmartSpendSpacing.sm),
              ],
              Flexible(
                child: Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: SmartSpendSpacing.md,
                    vertical: SmartSpendSpacing.sm,
                  ),
                  decoration: BoxDecoration(
                    color: isUser ? colors.accent : colors.surface,
                    borderRadius: BorderRadiusDirectional.only(
                      topStart: corner,
                      topEnd: corner,
                      bottomStart: isUser ? corner : tail,
                      bottomEnd: isUser ? tail : corner,
                    ),
                  ),
                  child: showStatus
                      ? _buildInlineStatus(_agentStatusText(l10n, msg.status))
                      : Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            _renderFormattedText(msg.content, isUser),
                            if (!isUser &&
                                msg.isPending &&
                                msg.status != null) ...[
                              const SizedBox(height: SmartSpendSpacing.xs),
                              _buildInlineStatus(
                                _agentStatusText(l10n, msg.status),
                              ),
                            ],
                          ],
                        ),
                ),
              ),
            ],
          ),

          // Agent structured blocks (cards, receipts with undo, tables, charts, quick replies)
          if (!isUser && msg.agent != null && !msg.agent!.isEmpty)
            Padding(
              padding: const EdgeInsetsDirectional.only(start: indent),
              child: AgentBlocksView(
                payload: msg.agent!,
                onQuickReply: _handleSend,
                showQuickReplies: isLatest,
              ),
            ),

          // Clarification replies (if any)
          if (msg.clarification != null &&
              msg.clarification!.replies.isNotEmpty)
            Padding(
              padding: const EdgeInsetsDirectional.only(
                top: SmartSpendSpacing.sm,
                start: indent,
              ),
              child: Wrap(
                spacing: SmartSpendSpacing.sm,
                runSpacing: SmartSpendSpacing.sm,
                children: [
                  for (final reply in msg.clarification!.replies)
                    AiReplyChip(reply, onPressed: () => _handleSend(reply)),
                ],
              ),
            ),

          // Embedded Action Card (AI-02)
          if (msg.actionDraft != null)
            Padding(
              padding: const EdgeInsetsDirectional.only(start: indent),
              child: AiActionCard(draft: msg.actionDraft!),
            ),
        ],
      ),
    );
  }

  Widget _buildInlineStatus(String label) {
    final colors = context.smartSpendColors;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        SizedBox.square(
          dimension: SmartSpendSpacing.md,
          child: CircularProgressIndicator(strokeWidth: 2, color: colors.ai),
        ),
        const SizedBox(width: SmartSpendSpacing.sm),
        Flexible(
          child: Text(
            label,
            style: Theme.of(context).textTheme.bodySmall
                ?.copyWith(color: colors.mutedForeground),
          ),
        ),
      ],
    );
  }

  /// Formats message text ensuring Latin text isolation, amount styling, lists, bolding and copying (AI-01).
  Widget _renderFormattedText(String text, bool isUser) {
    final lines = text.split('\n');
    // As wide as its longest line, up to the bubble's most, so a short message makes a short bubble.
    return SelectionArea(
      child: IntrinsicWidth(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (int i = 0; i < lines.length; i++) ...[
              if (i > 0) const SizedBox(height: SmartSpendSpacing.xs),
              _buildFormattedLine(lines[i], isUser),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildFormattedLine(String line, bool isUser) {
    final trimmed = line.trim();
    if (trimmed.isEmpty) return const SizedBox(height: SmartSpendSpacing.sm);
    final direction = AiMarkdownBody.lineDirection(
      trimmed,
      Directionality.of(context),
    );

    final headingMatch = RegExp(r'^(#{1,4})\s+(.+)$').firstMatch(trimmed);
    if (headingMatch != null) {
      final headingText = headingMatch.group(2)!.trim();
      return Padding(
        padding: const EdgeInsets.only(top: SmartSpendSpacing.xs),
        child: Text.rich(
          TextSpan(children: _parseSpans(headingText, isUser, forceBold: true)),
          textDirection: direction,
        ),
      );
    }

    // List item (bullet)
    final isBullet =
        trimmed.startsWith('* ') ||
        trimmed.startsWith('- ') ||
        trimmed.startsWith('• ');
    final content = isBullet ? trimmed.substring(2).trim() : trimmed;

    final spans = _parseSpans(content, isUser);

    if (isBullet) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: SmartSpendSpacing.xs / 2),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          textDirection: direction,
          children: [
            Text(
              '• ',
              style: Theme.of(context).textTheme.titleSmall
                  ?.copyWith(color: _textColor(isUser)),
            ),
            Expanded(
              child: Text.rich(
                TextSpan(children: spans),
                textDirection: direction,
              ),
            ),
          ],
        ),
      );
    }

    return Text.rich(TextSpan(children: spans), textDirection: direction);
  }

  List<InlineSpan> _parseSpans(
    String text,
    bool isUser, {
    bool forceBold = false,
  }) {
    final spans = <InlineSpan>[];
    final tokenRegex = RegExp(r'\*\*(.+?)\*\*|__(.+?)__|\*([^*]+?)\*');
    int lastMatchEnd = 0;

    for (final match in tokenRegex.allMatches(text)) {
      if (match.start > lastMatchEnd) {
        final preceding = text.substring(lastMatchEnd, match.start);
        spans.add(
          _buildSpan(_isolateLatin(preceding), isUser, isBold: forceBold),
        );
      }
      final boldContent = match.group(1) ?? match.group(2);
      final italicContent = match.group(3);
      if (boldContent != null) {
        spans.add(_buildSpan(_isolateLatin(boldContent), isUser, isBold: true));
      } else if (italicContent != null) {
        spans.add(
          _buildSpan(
            _isolateLatin(italicContent),
            isUser,
            isBold: forceBold,
            isItalic: true,
          ),
        );
      }
      lastMatchEnd = match.end;
    }

    if (lastMatchEnd < text.length) {
      final remaining = text.substring(lastMatchEnd);
      spans.add(
        _buildSpan(_isolateLatin(remaining), isUser, isBold: forceBold),
      );
    }

    return spans;
  }

  String _isolateLatin(String text) => AiMarkdownBody.isolateLatin(text);

  Color _textColor(bool isUser) {
    final colors = context.smartSpendColors;
    return isUser ? colors.onAccent : colors.foreground;
  }

  InlineSpan _buildSpan(
    String text,
    bool isUser, {
    required bool isBold,
    bool isItalic = false,
  }) {
    final theme = Theme.of(context).textTheme;
    return TextSpan(
      text: text,
      style: (isBold ? theme.titleSmall : theme.bodyMedium)?.copyWith(
        color: _textColor(isUser),
        fontStyle: isItalic ? FontStyle.italic : null,
      ),
    );
  }

  Widget _buildTypingIndicator() {
    final colors = context.smartSpendColors;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: SmartSpendSpacing.xs),
      child: Row(
        children: [
          const _AssistantMark(),
          const SizedBox(width: SmartSpendSpacing.sm),
          Container(
            padding: const EdgeInsets.symmetric(
              horizontal: SmartSpendSpacing.md,
              vertical: SmartSpendSpacing.sm,
            ),
            decoration: BoxDecoration(
              color: colors.surface,
              borderRadius: BorderRadius.circular(SmartSpendRadii.md),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                SizedBox.square(
                  dimension: SmartSpendSpacing.md,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: colors.ai,
                  ),
                ),
                const SizedBox(width: SmartSpendSpacing.sm),
                Text(
                  AppLocalizations.of(context).aiThinking,
                  style: Theme.of(context).textTheme.bodySmall
                      ?.copyWith(color: colors.mutedForeground),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// How many suggestions the opening shows (`STARTERS_SHOWN` in `contracts/chat-starters.ts`).
const _suggestionsShown = 4;

/// The marks named by `STARTER_ICONS` in `contracts/chat-starters.ts`.
const _starterIcons = <String, IconData>{
  'pulse': Icons.monitor_heart_outlined,
  'calendar': Icons.calendar_month_outlined,
  'wallet': Icons.account_balance_wallet_outlined,
  'pie': Icons.pie_chart_outline_rounded,
  'trim': Icons.content_cut_rounded,
  'repeat': Icons.repeat_rounded,
  'compare': Icons.compare_arrows_rounded,
  'due': Icons.event_outlined,
  'subscription': Icons.autorenew_rounded,
  'target': Icons.flag_outlined,
  'split': Icons.call_split_rounded,
  'save': Icons.savings_outlined,
  'budget': Icons.tune_rounded,
  'spark': Icons.auto_awesome,
  'record': Icons.edit_note_rounded,
  'market': Icons.trending_up_rounded,
  'bank': Icons.account_balance_outlined,
};

/// [text] as drawn in a line of its own direction: a Latin name inside Arabic stays in one piece.
String _shown(BuildContext context, String text) =>
    AiMarkdownBody.lineDirection(text, Directionality.of(context)) ==
        TextDirection.rtl
    ? AiMarkdownBody.isolateLatin(text)
    : text;

/// A reply offered under an answer. It wraps when it is longer than the line, where a plain chip would fade it out,
/// and reads in its own language's direction.
class AiReplyChip extends StatelessWidget {
  const AiReplyChip(this.reply, {super.key, required this.onPressed});

  final String reply;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    // The way on after an answer, so it reads as a button: the theme's quiet chip is lost on the light background.
    return ActionChip(
      backgroundColor: colors.surface,
      side: BorderSide(color: colors.border),
      labelStyle: Theme.of(context).textTheme.labelLarge
          ?.copyWith(color: colors.ai),
      label: Text(
        _shown(context, reply),
        textDirection: AiMarkdownBody.lineDirection(
          reply,
          Directionality.of(context),
        ),
        softWrap: true,
        maxLines: 6,
        overflow: TextOverflow.ellipsis,
      ),
      onPressed: onPressed,
    );
  }
}

/// The place of a suggestion while it loads, as tall as its row so nothing moves when it arrives.
class _SuggestionPlaceholder extends StatelessWidget {
  const _SuggestionPlaceholder();

  @override
  Widget build(BuildContext context) => const SizedBox(
    height: 60,
    child: Padding(
      padding: EdgeInsets.symmetric(horizontal: SmartSpendSpacing.lg),
      child: Row(
        children: [
          Skeleton(width: 36, height: 36),
          SizedBox(width: SmartSpendSpacing.md),
          Expanded(child: Skeleton()),
        ],
      ),
    ),
  );
}

/// The assistant's mark beside what it says, in the AI Center's colour.
class _AssistantMark extends StatelessWidget {
  const _AssistantMark();

  static const double size = 28;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return ExcludeSemantics(
      child: Container(
        width: size,
        height: size,
        decoration: BoxDecoration(
          color: colors.ai.withValues(alpha: 0.14),
          shape: BoxShape.circle,
        ),
        child: Icon(Icons.auto_awesome, size: 16, color: colors.ai),
      ),
    );
  }
}

/// Renders AI report, comparison, and yearly insight Markdown (`**bold**`, `*italic*`,
/// `# headings`, `- bullets`) into clean rich text widgets without raw Markdown markers.
class AiMarkdownBody extends StatelessWidget {
  const AiMarkdownBody({super.key, required this.text});

  final String text;

  static String stripMarkers(String raw) => raw
      .replaceAll(RegExp(r'\*\*(.+?)\*\*'), r'$1')
      .replaceAll(RegExp(r'__(.+?)__'), r'$1')
      .replaceAll(RegExp(r'\*([^*]+?)\*'), r'$1')
      .replaceAll(RegExp(r'^#{1,4}\s+', multiLine: true), '');

  @override
  Widget build(BuildContext context) {
    final lines = text.split('\n');
    return SelectionArea(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (var i = 0; i < lines.length; i++) ...[
            if (i > 0) const SizedBox(height: SmartSpendSpacing.xs),
            _buildLine(context, lines[i]),
          ],
        ],
      ),
    );
  }

  Widget _buildLine(BuildContext context, String line) {
    final trimmed = line.trim();
    if (trimmed.isEmpty) return const SizedBox(height: SmartSpendSpacing.xs);
    final direction = lineDirection(trimmed, Directionality.of(context));
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;

    final headingMatch = RegExp(r'^(#{1,4})\s+(.+)$').firstMatch(trimmed);
    if (headingMatch != null) {
      final level = headingMatch.group(1)!.length;
      final content = headingMatch.group(2)!.trim();
      final baseStyle =
          (level <= 2 ? textTheme.titleMedium : textTheme.titleSmall)?.copyWith(
            color: colors.foreground,
          );
      return Padding(
        padding: const EdgeInsets.only(top: SmartSpendSpacing.xs),
        child: Text.rich(
          TextSpan(
            children: _parseInline(
              context,
              content,
              baseStyle: baseStyle,
              boldStyle: baseStyle,
            ),
          ),
          textDirection: direction,
        ),
      );
    }

    final isBullet =
        trimmed.startsWith('* ') ||
        trimmed.startsWith('- ') ||
        trimmed.startsWith('• ');
    final content = isBullet ? trimmed.substring(2).trim() : trimmed;
    final spans = _parseInline(context, content);

    if (isBullet) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: SmartSpendSpacing.xs / 2),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          textDirection: direction,
          children: [
            Text(
              '• ',
              style: textTheme.titleSmall?.copyWith(color: colors.foreground),
            ),
            Expanded(
              child: Text.rich(
                TextSpan(children: spans),
                textDirection: direction,
              ),
            ),
          ],
        ),
      );
    }

    return Text.rich(TextSpan(children: spans), textDirection: direction);
  }

  List<InlineSpan> _parseInline(
    BuildContext context,
    String input, {
    TextStyle? baseStyle,
    TextStyle? boldStyle,
  }) {
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    final normal =
        baseStyle ?? textTheme.bodyLarge?.copyWith(color: colors.foreground);
    final bold =
        boldStyle ?? textTheme.titleSmall?.copyWith(color: colors.foreground);
    final tokenRegex = RegExp(r'\*\*(.+?)\*\*|__(.+?)__|\*([^*]+?)\*');
    final spans = <InlineSpan>[];
    var lastEnd = 0;

    for (final match in tokenRegex.allMatches(input)) {
      if (match.start > lastEnd) {
        spans.add(
          TextSpan(
            text: _isolateLatin(input.substring(lastEnd, match.start)),
            style: normal,
          ),
        );
      }
      final boldGroup = match.group(1) ?? match.group(2);
      final italicGroup = match.group(3);
      if (boldGroup != null) {
        spans.add(TextSpan(text: _isolateLatin(boldGroup), style: bold));
      } else if (italicGroup != null) {
        spans.add(
          TextSpan(
            text: _isolateLatin(italicGroup),
            style: normal?.copyWith(fontStyle: FontStyle.italic),
          ),
        );
      }
      lastEnd = match.end;
    }

    if (lastEnd < input.length) {
      spans.add(
        TextSpan(text: _isolateLatin(input.substring(lastEnd)), style: normal),
      );
    }
    return spans;
  }

  static String _isolateLatin(String text) => isolateLatin(text);

  /// Keeps each run of Latin words in one left-to-right piece inside Arabic text («دفعت Uber Eats 250»). Isolating
  /// word by word reversed a Latin phrase in a right-to-left line: "how much did I spend" read "spend I did much how".
  static String isolateLatin(String text) => text.replaceAllMapped(
    RegExp(r"[A-Za-z][A-Za-z0-9_.'\-]*(?: +[A-Za-z][A-Za-z0-9_.'\-]*)*"),
    (match) => inlineName(match.group(0)!),
  );

  /// A line is laid out in its own language (design rule 2.6): right to left when it has Arabic letters, left to
  /// right when it has only Latin ones, and as the interface otherwise.
  static TextDirection lineDirection(String line, TextDirection interface) {
    if (line.runes.any((rune) => rune >= 0x0600 && rune <= 0x06FF)) {
      return TextDirection.rtl;
    }
    if (RegExp(r'[A-Za-z]').hasMatch(line)) return TextDirection.ltr;
    return interface;
  }
}
