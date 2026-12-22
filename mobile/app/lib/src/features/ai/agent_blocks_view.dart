import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../ledger/category_names.dart';
import 'agent_blocks.dart';
import 'ai_providers.dart';
import 'voice/voice_call_cards.dart';
import 'voice/voice_call_screen.dart';
import 'voice/voice_call_state.dart';
import 'voice/voice_protocol.dart';

/// Renders the structured blocks attached to an assistant message (`contracts/agent-blocks.ts`):
/// cards (fact, draft, guide, price), recording receipts with one-tap undo, tables, charts, and quick replies.
class AgentBlocksView extends ConsumerWidget {
  const AgentBlocksView({
    super.key,
    required this.payload,
    required this.onQuickReply,
    this.showQuickReplies = true,
  });

  final AgentPayload payload;
  final void Function(String text) onQuickReply;
  final bool showQuickReplies;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (var i = 0; i < payload.cards.length; i++) ...[
          const SizedBox(height: SmartSpendSpacing.sm),
          CallCardView(
            entry: CallCardEntry(
              key: _cardKey(payload.cards[i], i),
              card: payload.cards[i],
            ),
            onConfirm: (draftId) =>
                _handleDraft(context, ref, draftId, confirm: true, l10n: l10n),
            onCancel: (draftId) =>
                _handleDraft(context, ref, draftId, confirm: false, l10n: l10n),
            routeExists: (route) => routerHasRoute(context, route),
            onOpenRoute: (route) => context.push(route),
          ),
        ],
        for (final receipt in payload.receipts) ...[
          const SizedBox(height: SmartSpendSpacing.sm),
          _ReceiptCard(
            receipt: receipt,
            onUndo: () => _handleUndo(context, ref, receipt, l10n),
          ),
        ],
        for (final table in payload.tables) ...[
          const SizedBox(height: SmartSpendSpacing.sm),
          _TableCard(table: table),
        ],
        for (final chart in payload.charts) ...[
          const SizedBox(height: SmartSpendSpacing.sm),
          _ChartCard(chart: chart),
        ],
        if (showQuickReplies && payload.quickReplies.isNotEmpty) ...[
          const SizedBox(height: SmartSpendSpacing.sm),
          Wrap(
            spacing: SmartSpendSpacing.sm,
            runSpacing: SmartSpendSpacing.sm,
            children: [
              for (final reply in payload.quickReplies)
                ActionChip(
                  label: Text(reply),
                  onPressed: () => onQuickReply(reply),
                ),
            ],
          ),
        ],
      ],
    );
  }

  static String _cardKey(VoiceCard card, int index) => switch (card) {
    VoiceFactCard(:final id) => 'fact_$id',
    VoiceDraftCard(:final draftId) => 'draft_$draftId',
    VoiceGuideCard(:final title) => 'guide_${index}_$title',
    VoicePriceCard(:final title) => 'price_${index}_$title',
  };

  Future<void> _handleDraft(
    BuildContext context,
    WidgetRef ref,
    String draftId, {
    required bool confirm,
    required AppLocalizations l10n,
  }) async {
    final error = await ref
        .read(chatMessagesProvider.notifier)
        .actOnDraft(draftId: draftId, confirm: confirm);
    if (error != null && context.mounted) {
      showSmartSpendNotice(
        context,
        error.isNotEmpty ? error : l10n.aiDraftActionFailed,
      );
    }
  }

  Future<void> _handleUndo(
    BuildContext context,
    WidgetRef ref,
    AgentReceipt receipt,
    AppLocalizations l10n,
  ) async {
    final error = await ref
        .read(chatMessagesProvider.notifier)
        .undoReceipt(receipt.expenseIds);
    if (error != null && context.mounted) {
      showSmartSpendNotice(
        context,
        error.isNotEmpty ? error : l10n.aiReceiptUndoFailed,
      );
    }
  }
}

class _ReceiptCard extends StatefulWidget {
  const _ReceiptCard({required this.receipt, required this.onUndo});

  final AgentReceipt receipt;
  final Future<void> Function() onUndo;

  @override
  State<_ReceiptCard> createState() => _ReceiptCardState();
}

class _ReceiptCardState extends State<_ReceiptCard> {
  bool _undoing = false;

  Future<void> _tapUndo() async {
    if (_undoing) return;
    setState(() => _undoing = true);
    try {
      await widget.onUndo();
    } finally {
      if (mounted) setState(() => _undoing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final l10n = AppLocalizations.of(context);
    final receipt = widget.receipt;
    final canUndo = receipt.canUndo(DateTime.now());

    return Container(
      padding: const EdgeInsets.all(SmartSpendSpacing.md),
      decoration: BoxDecoration(
        color: colors.surfaceRaised,
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
        border: Border.all(
          color: receipt.undone ? colors.border : colors.accent,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Icon(
                receipt.undone
                    ? Icons.undo_rounded
                    : Icons.check_circle_outline_rounded,
                color: receipt.undone ? colors.mutedForeground : colors.accent,
              ),
              const SizedBox(width: SmartSpendSpacing.sm),
              Expanded(
                child: Text(
                  receipt.title,
                  style: textTheme.titleSmall?.copyWith(
                    color: colors.foreground,
                  ),
                ),
              ),
            ],
          ),
          if (receipt.items.isNotEmpty) ...[
            const SizedBox(height: SmartSpendSpacing.xs),
            for (final item in receipt.items)
              Padding(
                padding: const EdgeInsets.symmetric(
                  vertical: SmartSpendSpacing.xs / 2,
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            inlineName(context.looseText(item.label)),
                            style: textTheme.bodyMedium?.copyWith(
                              color: colors.foreground,
                            ),
                          ),
                          if (item.category != null &&
                              item.category!.isNotEmpty)
                            Text(
                              context.categoryText(item.category!),
                              style: textTheme.bodySmall?.copyWith(
                                color: colors.mutedForeground,
                              ),
                            ),
                        ],
                      ),
                    ),
                    const SizedBox(width: SmartSpendSpacing.md),
                    Text(
                      moneyText(context, item.amount),
                      style: textTheme.titleSmall?.copyWith(
                        color: colors.foreground,
                      ),
                    ),
                  ],
                ),
              ),
          ],
          if (receipt.undone) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            Text(
              l10n.aiReceiptUndone,
              style: textTheme.labelLarge?.copyWith(
                color: colors.mutedForeground,
              ),
            ),
          ] else if (canUndo) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            SmartSpendButton(
              label: l10n.aiReceiptUndo,
              variant: ButtonVariant.secondary,
              busy: _undoing,
              onPressed: _tapUndo,
            ),
          ],
        ],
      ),
    );
  }
}

class _TableCard extends StatelessWidget {
  const _TableCard({required this.table});

  final AgentTable table;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    return Container(
      padding: const EdgeInsets.all(SmartSpendSpacing.md),
      decoration: BoxDecoration(
        color: colors.surfaceRaised,
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
        border: Border.all(color: colors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (table.title.isNotEmpty) ...[
            Text(
              table.title,
              style: textTheme.titleSmall?.copyWith(color: colors.foreground),
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
          ],
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Table(
              defaultColumnWidth: const IntrinsicColumnWidth(),
              border: TableBorder(
                horizontalInside: BorderSide(color: colors.border),
              ),
              children: [
                TableRow(
                  children: [
                    for (final col in table.columns)
                      Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: SmartSpendSpacing.sm,
                          vertical: SmartSpendSpacing.xs,
                        ),
                        child: Text(
                          col,
                          style: textTheme.labelLarge?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                      ),
                  ],
                ),
                for (final row in table.rows)
                  TableRow(
                    children: [
                      for (var i = 0; i < table.columns.length; i++)
                        Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: SmartSpendSpacing.sm,
                            vertical: SmartSpendSpacing.xs,
                          ),
                          child: Text(
                            i < row.length ? inlineName(row[i]) : '',
                            style: textTheme.bodyMedium?.copyWith(
                              color: colors.foreground,
                            ),
                          ),
                        ),
                    ],
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _ChartCard extends StatelessWidget {
  const _ChartCard({required this.chart});

  final AgentChart chart;

  static String _formatValue(BuildContext context, double value, String? unit) {
    final isMoney =
        unit == null ||
        unit.contains('ج.م') ||
        unit.contains('جنيه') ||
        unit.toUpperCase().contains('EGP');
    if (isMoney) return moneyText(context, value);
    return '${moneyDigits(value)} $unit';
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final maxValue = chart.points.fold<double>(
      0,
      (best, p) => p.value.abs() > best ? p.value.abs() : best,
    );
    final summary = [
      if (chart.title.isNotEmpty) chart.title,
      for (final p in chart.points)
        '${context.looseText(p.label)}: ${_formatValue(context, p.value, chart.unit)}',
    ].join(', ');

    return Semantics(
      label: summary,
      child: Container(
        padding: const EdgeInsets.all(SmartSpendSpacing.md),
        decoration: BoxDecoration(
          color: colors.surfaceRaised,
          borderRadius: BorderRadius.circular(SmartSpendRadii.md),
          border: Border.all(color: colors.border),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (chart.title.isNotEmpty) ...[
              Text(
                chart.title,
                style: textTheme.titleSmall?.copyWith(color: colors.foreground),
              ),
              const SizedBox(height: SmartSpendSpacing.sm),
            ],
            for (final point in chart.points) ...[
              Padding(
                padding: const EdgeInsets.symmetric(
                  vertical: SmartSpendSpacing.xs,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            inlineName(context.looseText(point.label)),
                            style: textTheme.bodyMedium?.copyWith(
                              color: colors.foreground,
                            ),
                          ),
                        ),
                        const SizedBox(width: SmartSpendSpacing.sm),
                        Text(
                          _formatValue(context, point.value, chart.unit),
                          style: textTheme.titleSmall?.copyWith(
                            color: colors.foreground,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: SmartSpendSpacing.xs),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
                      child: LinearProgressIndicator(
                        value: maxValue > 0
                            ? (point.value.abs() / maxValue).clamp(0.0, 1.0)
                            : 0.0,
                        minHeight: SmartSpendSpacing.sm,
                        backgroundColor: colors.surface,
                        color: colors.ai,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
