import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../ledger/ledger_providers.dart';
import '../ledger/transaction_detail_screen.dart';
import 'capture_activity_api.dart';
import 'capture_activity_providers.dart';
import 'capture_controller.dart';

/// The latest bank payments, already saved. Nothing opens on its own: a payment saved without knowing what it was
/// for carries a quiet «حدد التصنيف» mark, and a tap opens the transaction, where the person picks its category.
/// Never asks permission to record a payment.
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
    });
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final muted = textTheme.bodySmall?.copyWith(
      color: context.smartSpendColors.mutedForeground,
    );
    final online = ref.watch(networkStatusProvider);
    final items = activity.value ?? const <CaptureActivityItem>[];
    final toFile = items
        .where(
          (item) =>
              item.needsPurpose ||
              item.needsWallet ||
              item.needsOwnPair ||
              item.needsSameCheck,
        )
        .length;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(l10n.captureAutomaticTitle, style: textTheme.titleMedium),
            const SizedBox(height: SmartSpendSpacing.xs),
            Text(
              server.aiReading
                  ? l10n.captureAutomaticBody
                  : l10n.captureAutomaticStopped,
            ),
            if (toFile > 0) ...[
              const SizedBox(height: SmartSpendSpacing.xs),
              Text(l10n.captureToFile(toFile), style: muted),
            ],
            for (final item in items)
              _ActivityRow(
                item: item,
                undoing: _undoing,
                online: online,
                onUndo: () => _undo(item.eventId!),
              ),
            if (activity.hasError)
              SmartSpendButton(
                label: l10n.retry,
                variant: ButtonVariant.quiet,
                onPressed: () => ref.invalidate(captureActivityProvider),
              ),
          ],
        ),
      ),
    );
  }
}

/// One message: what it became, its line and amount, and undo while it can be taken back. A recorded one opens its
/// transaction.
class _ActivityRow extends StatelessWidget {
  const _ActivityRow({
    required this.item,
    required this.undoing,
    required this.online,
    required this.onUndo,
  });

  final CaptureActivityItem item;
  final bool undoing;
  final bool online;
  final VoidCallback onUndo;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final expenseId = item.expenseId;
    final state = switch (item.state) {
      'recorded' => l10n.captureStateRecorded,
      'held' => l10n.captureStateHeld,
      'removed' => l10n.captureStateRemoved,
      'processing' => l10n.captureStateProcessing,
      'delayed' => switch (item.reason) {
        'server_upgrade' => l10n.captureStateDelayedUpgrade,
        'over_budget' => l10n.captureStateDelayedBudget,
        _ => l10n.captureStateDelayed,
      },
      'failed' => l10n.captureStateFailed,
      _ => l10n.captureStateWaiting,
    };
    final title = item.title;
    final open = item.state == 'recorded' && expenseId != null;
    return InkWell(
      onTap: open
          ? () => context.push(TransactionDetailScreen.pathFor(expenseId))
          : null,
      borderRadius: BorderRadius.circular(SmartSpendRadii.md),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: SmartSpendSpacing.sm),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (title != null && title.isNotEmpty)
              Text(
                inlineName(title),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: textTheme.bodyMedium,
              ),
            Wrap(
              alignment: WrapAlignment.spaceBetween,
              crossAxisAlignment: WrapCrossAlignment.center,
              spacing: SmartSpendSpacing.sm,
              runSpacing: SmartSpendSpacing.xs,
              children: [
                Text(state, style: textTheme.bodySmall),
                if (item.needsPurpose) StatusTag(l10n.captureNeedsPurpose),
                if (item.needsWallet) StatusTag(l10n.captureNeedsWallet),
                if (item.needsOwnPair) StatusTag(l10n.captureNeedsOwnPair),
                if (item.needsSameCheck) StatusTag(l10n.captureNeedsSameCheck),
                if (item.amount case final num amount) AmountText(amount),
                if (item.canUndo && item.eventId != null)
                  SmartSpendButton(
                    label: l10n.undo,
                    variant: ButtonVariant.quiet,
                    expand: false,
                    onPressed: online && !undoing ? onUndo : null,
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
