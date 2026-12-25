import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/cairo_time.dart';
import '../../l10n/app_localizations.dart';
import '../ledger/ledger_providers.dart';
import '../ledger/transaction_detail_screen.dart';
import 'capture_activity_api.dart';
import 'capture_activity_providers.dart';
import 'capture_api.dart';
import 'capture_controller.dart';
import 'pending_capture_sheet.dart';

/// The latest bank payments, organized into "Needs your review" and "Recorded" so the user can scan what arrived
/// and fix missing categories or accounts in one tap.
class CaptureOverviewCard extends ConsumerStatefulWidget {
  const CaptureOverviewCard({super.key});
  @override
  ConsumerState<CaptureOverviewCard> createState() =>
      _CaptureOverviewCardState();
}

class _CaptureOverviewCardState extends ConsumerState<CaptureOverviewCard> {
  late final AppLifecycleListener _lifecycle;
  bool _undoing = false;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(
      onResume: () {
        if (!mounted) return;
        ref.invalidate(captureActivityProvider);
        ref.invalidate(captureServerStatusProvider);
        refreshLedger(ref);
      },
    );
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  Future<void> _undo(int eventId) async {
    setState(() => _undoing = true);
    try {
      await ref.read(captureActivityApiProvider).undo(eventId);
      if (!mounted) return;
      refreshLedger(ref);
      ref.invalidate(captureActivityProvider);
    } on Object {
      if (mounted) {
        showSmartSpendNotice(
          context,
          AppLocalizations.of(context).captureChangeFailed,
        );
      }
    } finally {
      if (mounted) setState(() => _undoing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final server = ref.watch(captureServerStatusProvider).value;
    if (server == null ||
        !server.automatic ||
        !server.enabled ||
        !server.consented) {
      return const SizedBox.shrink();
    }
    final activity = ref.watch(captureActivityProvider);
    ref.listen(captureActivityProvider, (before, after) {
      String recorded(List<CaptureActivityItem>? items) =>
          (items ?? const <CaptureActivityItem>[])
              .where((item) => item.state == 'recorded')
              .map((item) => item.key)
              .join('|');
      if (after.hasValue && recorded(before?.value) != recorded(after.value)) {
        refreshLedger(ref);
      }
      String waiting(List<CaptureActivityItem>? items) =>
          (items ?? const <CaptureActivityItem>[])
              .where((item) => item.waitsForPerson)
              .map((item) => item.key)
              .join('|');
      if (after.hasValue &&
          before?.hasValue == true &&
          waiting(before?.value) != waiting(after.value)) {
        ref.invalidate(capturePendingProvider);
      }
    });

    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final online = ref.watch(networkStatusProvider);
    final items = activity.value ?? const <CaptureActivityItem>[];
    final toFile = items.where((item) => item.needsAnswer).length;
    final reviewItems = items.where((item) => item.needsReview).toList();
    final completedItems = items.where((item) => !item.needsReview).toList();
    final unanswered = items.where((item) => item.waitsForPerson).length;
    // What each waiting payment is: its shop or bank, and its amount as the message wrote it.
    final pending = {
      if (unanswered > 0)
        for (final item
            in ref.watch(capturePendingProvider).value ??
                const <PendingCapture>[])
          item.eventId: item,
    };

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _StatusStrip(
          active: server.aiReading,
          headline: server.aiReading
              ? l10n.captureStatusActive
              : l10n.captureAutomaticStopped,
          subtitle: unanswered + toFile == 0
              ? l10n.captureStatusAllSet
              : [
                  if (unanswered > 0) l10n.captureReviewEntry(unanswered),
                  if (toFile > 0) l10n.captureToFile(toFile),
                ].join(' · '),
          hasPending: unanswered + toFile > 0,
        ),
        if (activity.isLoading && items.isEmpty) ...[
          const SizedBox(height: SmartSpendSpacing.xl),
          const Center(child: CircularProgressIndicator.adaptive()),
        ] else if (activity.hasError && items.isEmpty) ...[
          const SizedBox(height: SmartSpendSpacing.lg),
          ErrorState(
            message: l10n.captureReviewFailed,
            retryLabel: l10n.retry,
            onRetry: () => ref.invalidate(captureActivityProvider),
          ),
        ] else if (items.isEmpty) ...[
          const SizedBox(height: SmartSpendSpacing.lg),
          EmptyState(
            icon: Icons.sms_outlined,
            title: l10n.captureStatusActive,
            message: l10n.captureEmptyHistory,
          ),
        ] else ...[
          if (reviewItems.isNotEmpty) ...[
            const SizedBox(height: SmartSpendSpacing.lg),
            _SectionHeading(
              title: l10n.captureSectionNeedsReview,
              count: reviewItems.length,
              highlight: true,
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            _ActivityGroupCard(
              items: reviewItems,
              pending: pending,
              undoing: _undoing,
              online: online,
              onUndo: _undo,
            ),
          ],
          if (completedItems.isNotEmpty) ...[
            const SizedBox(height: SmartSpendSpacing.lg),
            _SectionHeading(
              title: l10n.captureSectionCompleted,
              count: completedItems.length,
              highlight: false,
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            _ActivityGroupCard(
              items: completedItems,
              undoing: _undoing,
              online: online,
              onUndo: _undo,
            ),
          ],
          if (activity.hasError) ...[
            const SizedBox(height: SmartSpendSpacing.md),
            SmartSpendButton(
              label: l10n.retry,
              variant: ButtonVariant.quiet,
              onPressed: () => ref.invalidate(captureActivityProvider),
            ),
          ],
        ],
        if (textTheme.bodySmall != null && colors.border.a >= 0)
          const SizedBox(height: SmartSpendSpacing.md),
      ],
    );
  }
}

class _StatusStrip extends StatelessWidget {
  const _StatusStrip({
    required this.active,
    required this.headline,
    required this.subtitle,
    required this.hasPending,
  });

  final bool active;
  final String headline;
  final String subtitle;
  final bool hasPending;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final dotColor = active ? colors.accent : colors.warning;

    return Container(
      padding: const EdgeInsets.all(SmartSpendSpacing.md),
      decoration: BoxDecoration(
        color: colors.surface,
        borderRadius: BorderRadius.circular(SmartSpendRadii.lg),
        border: Border.all(color: colors.border),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: SmartSpendSpacing.xs),
            child: Container(
              width: 10,
              height: 10,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: dotColor,
              ),
            ),
          ),
          const SizedBox(width: SmartSpendSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(headline, style: textTheme.titleSmall),
                const SizedBox(height: SmartSpendSpacing.xs / 2),
                Text(
                  subtitle,
                  style: textTheme.bodySmall?.copyWith(
                    color: hasPending ? colors.warning : colors.mutedForeground,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _SectionHeading extends StatelessWidget {
  const _SectionHeading({
    required this.title,
    required this.count,
    required this.highlight,
  });

  final String title;
  final int count;
  final bool highlight;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: SmartSpendSpacing.xs),
      child: Row(
        children: [
          Flexible(
            child: Text(
              title,
              style: textTheme.labelLarge?.copyWith(
                color: highlight ? colors.warning : colors.mutedForeground,
              ),
            ),
          ),
          const SizedBox(width: SmartSpendSpacing.sm),
          Container(
            padding: const EdgeInsets.symmetric(
              horizontal: SmartSpendSpacing.sm,
              vertical: SmartSpendSpacing.xs / 2,
            ),
            decoration: BoxDecoration(
              color: highlight
                  ? colors.warning.withValues(alpha: 0.14)
                  : colors.surfaceRaised,
              borderRadius: BorderRadius.circular(SmartSpendRadii.pill),
            ),
            child: Text(
              '$count',
              style: textTheme.labelSmall?.copyWith(
                color: highlight ? colors.warning : colors.mutedForeground,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ActivityGroupCard extends StatelessWidget {
  const _ActivityGroupCard({
    required this.items,
    required this.undoing,
    required this.online,
    required this.onUndo,
    this.pending = const {},
  });

  final List<CaptureActivityItem> items;
  final Map<int, PendingCapture> pending;
  final bool undoing;
  final bool online;
  final ValueChanged<int> onUndo;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return Material(
      color: colors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(SmartSpendRadii.lg),
        side: BorderSide(color: colors.border),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (var i = 0; i < items.length; i++) ...[
            if (i > 0) Divider(height: 1, color: colors.border),
            _ActivityRow(
              item: items[i],
              pending: pending[items[i].eventId],
              undoing: undoing,
              online: online,
              onUndo: () => onUndo(items[i].eventId!),
            ),
          ],
        ],
      ),
    );
  }
}

/// One captured bank message: semantic icon, clean title + amount on line 1, date/time + missing chips on line 2,
/// and overflow undo action so rows stay calm and scannable.
class _ActivityRow extends ConsumerWidget {
  const _ActivityRow({
    required this.item,
    required this.pending,
    required this.undoing,
    required this.online,
    required this.onUndo,
  });

  final CaptureActivityItem item;

  /// The payment as it waits for the person, when it does and is loaded.
  final PendingCapture? pending;
  final bool undoing;
  final bool online;
  final VoidCallback onUndo;

  String _stateLabel(AppLocalizations l10n) => switch (item.state) {
    'recorded' => l10n.captureStateRecorded,
    'held' => l10n.captureStateHeld,
    'removed' => l10n.captureStateRemoved,
    'processing' => l10n.captureStateProcessing,
    'delayed' => switch (item.reason) {
      'server_upgrade' => l10n.captureStateDelayedUpgrade,
      'over_budget' => l10n.captureStateDelayedBudget,
      'needs_consent' => l10n.captureStateDelayedConsent,
      _ => l10n.captureStateDelayed,
    },
    'failed' => l10n.captureStateFailed,
    'review' => l10n.captureNeedsConfirm,
    _ => l10n.captureStateWaiting,
  };

  (IconData, Color, Color) _iconStyle(SmartSpendColors colors) {
    if (item.state == 'failed' || item.state == 'held') {
      return (
        Icons.error_outline_rounded,
        colors.danger,
        colors.danger.withValues(alpha: 0.12),
      );
    }
    if (item.state == 'processing' ||
        item.state == 'delayed' ||
        item.state == 'review' ||
        item.state == 'waiting') {
      return (
        Icons.schedule_rounded,
        colors.warning,
        colors.warning.withValues(alpha: 0.14),
      );
    }
    if (item.state == 'removed') {
      return (
        Icons.remove_circle_outline_rounded,
        colors.mutedForeground,
        colors.surfaceRaised,
      );
    }
    if (item.isIncoming) {
      return (
        Icons.south_west_rounded,
        colors.accent,
        colors.accent.withValues(alpha: 0.12),
      );
    }
    if (item.needsAnswer) {
      return (
        Icons.edit_note_rounded,
        colors.warning,
        colors.warning.withValues(alpha: 0.14),
      );
    }
    return (
      Icons.north_east_rounded,
      colors.mutedForeground,
      colors.surfaceRaised,
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final expenseId = item.expenseId;
    final eventId = item.eventId;
    final stateLabel = _stateLabel(l10n);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final title =
        item.title ?? pending?.party ?? pending?.sourceName(arabic: arabic);
    // A message that could not be read says who sent it and when, so the person can find it on the phone.
    final sender = title == null ? item.sourceName(arabic: arabic) : null;
    final answer = item.waitsForPerson && eventId != null;
    final open = item.state == 'recorded' && expenseId != null;
    final (icon, iconColor, iconBg) = _iconStyle(colors);

    final words = DateWords.of(context);
    final timeLabel = item.at != null
        ? '${words.day(item.at!.toLocal(), now: cairoNow())} · ${words.clock(item.at!.toLocal())}'
        : null;

    final missingLabels = [
      if (answer && title != null) l10n.captureNeedsConfirm,
      if (item.needsPurpose) l10n.captureNeedsPurpose,
      if (item.needsWallet) l10n.captureNeedsWallet,
      if (item.needsOwnPair) l10n.captureNeedsOwnPair,
      if (item.needsSameCheck) l10n.captureNeedsSameCheck,
    ];

    return InkWell(
      onTap: open
          ? () => context.push(TransactionDetailScreen.pathFor(expenseId))
          : answer
          ? () => unawaited(openPendingCapture(context, ref, eventId))
          : null,
      child: Padding(
        padding: const EdgeInsets.symmetric(
          horizontal: SmartSpendSpacing.md,
          vertical: SmartSpendSpacing.md,
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              width: 36,
              height: 36,
              decoration: BoxDecoration(color: iconBg, shape: BoxShape.circle),
              child: Icon(icon, size: 18, color: iconColor),
            ),
            const SizedBox(width: SmartSpendSpacing.md),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Wrap(
                    alignment: WrapAlignment.spaceBetween,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    spacing: SmartSpendSpacing.sm,
                    runSpacing: SmartSpendSpacing.xs / 2,
                    children: [
                      Text(
                        title != null && title.isNotEmpty
                            ? inlineName(title)
                            : stateLabel,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: textTheme.titleSmall,
                      ),
                      if (item.amount case final num amount)
                        AmountText(
                          amount,
                          kind: item.isIncoming
                              ? AmountKind.income
                              : AmountKind.neutral,
                          style: textTheme.titleSmall,
                        )
                      else if (pending case final PendingCapture waiting)
                        Text(
                          inlineName(waiting.writtenAmount),
                          style: textTheme.titleSmall,
                        ),
                    ],
                  ),
                  const SizedBox(height: SmartSpendSpacing.xs),
                  Wrap(
                    spacing: SmartSpendSpacing.xs,
                    runSpacing: SmartSpendSpacing.xs,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      if (sender != null)
                        Text(
                          inlineName(sender),
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                      if (timeLabel != null)
                        Text(
                          timeLabel,
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        )
                      else if (item.state != 'recorded' ||
                          title == null ||
                          title.isEmpty)
                        Text(
                          stateLabel,
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                      for (final label in missingLabels)
                        _AttentionTag(label: label),
                    ],
                  ),
                ],
              ),
            ),
            if (item.canUndo && item.eventId != null)
              PopupMenuButton<String>(
                key: ValueKey('capture-row-actions-${item.eventId}'),
                tooltip: l10n.captureRowActions,
                enabled: online && !undoing,
                icon: Icon(
                  Icons.more_horiz_rounded,
                  size: 20,
                  color: online && !undoing
                      ? colors.mutedForeground
                      : colors.mutedForeground.withValues(alpha: 0.4),
                ),
                onSelected: (choice) {
                  if (choice == 'undo') onUndo();
                },
                itemBuilder: (_) => [
                  PopupMenuItem<String>(
                    value: 'undo',
                    child: Text(l10n.captureUndoRecording),
                  ),
                ],
              )
            else if (open || answer)
              Padding(
                padding: const EdgeInsets.only(top: SmartSpendSpacing.xs),
                child: Icon(
                  Icons.chevron_right_rounded,
                  size: 20,
                  color: colors.mutedForeground,
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _AttentionTag extends StatelessWidget {
  const _AttentionTag({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: SmartSpendSpacing.sm,
        vertical: SmartSpendSpacing.xs / 2,
      ),
      decoration: BoxDecoration(
        color: colors.warning.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(SmartSpendRadii.pill),
      ),
      child: Text(
        label,
        style: Theme.of(context).textTheme.labelSmall
            ?.copyWith(color: colors.warning),
      ),
    );
  }
}
