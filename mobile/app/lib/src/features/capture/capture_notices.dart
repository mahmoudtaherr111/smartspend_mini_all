import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../../routing/app_router.dart';
import '../ledger/ledger_providers.dart';
import '../ledger/transaction_detail_screen.dart';
import '../wallets/wallet_detail_screen.dart';
import 'capture_activity_api.dart';
import 'capture_activity_providers.dart';
import 'capture_controller.dart';
import 'capture_review_screen.dart';

/// What the record tab shows of bank messages, in place of the box that listed them (owner decision of 2026-12-08):
/// nothing while all is well. A message recorded while the app is open shows as a short notice for six seconds, and
/// a tap opens the card or wallet it landed on (or the transaction, when it still needs an answer or has no wallet).
/// One line stays only while the newest message could not be read or is late; a tap opens the full list.
class CaptureNotices extends ConsumerStatefulWidget {
  const CaptureNotices({super.key});

  @override
  ConsumerState<CaptureNotices> createState() => _CaptureNoticesState();
}

class _CaptureNoticesState extends ConsumerState<CaptureNotices> {
  late final AppLifecycleListener _lifecycle;

  /// The messages already known when the list first loaded, and every one since: only a new one shows a notice.
  Set<String>? _seen;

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

  void _onActivity(
    AsyncValue<List<CaptureActivityItem>>? before,
    AsyncValue<List<CaptureActivityItem>> after,
  ) {
    final items = after.value;
    if (items == null) return;
    String recorded(List<CaptureActivityItem>? list) =>
        (list ?? const <CaptureActivityItem>[])
            .where((item) => item.state == 'recorded')
            .map((item) => item.key)
            .join('|');
    if (recorded(before?.value) != recorded(items)) refreshLedger(ref);

    final seen = _seen;
    if (seen == null) {
      _seen = {for (final item in items) item.key};
      return;
    }
    final fresh = [
      for (final item in items)
        if (!seen.contains(item.key) && item.state == 'recorded') item,
    ];
    seen.addAll(items.map((item) => item.key));
    if (fresh.isEmpty) return;
    _announce(fresh.first, more: fresh.length - 1);
  }

  void _announce(CaptureActivityItem item, {required int more}) {
    final l10n = AppLocalizations.of(context);
    final amount = item.amount;
    final title = item.title;
    final parts = [
      if (title != null && title.isNotEmpty) inlineName(title),
      if (amount != null) moneyText(context, amount),
    ];
    final line = parts.isEmpty
        ? l10n.captureNoticeRecordedBare
        : l10n.captureNoticeRecorded(parts.join(' · '));
    final message = [
      line,
      if (item.needsAnswer) l10n.captureNoticeNeedsAnswer,
      if (more > 0) l10n.captureNoticeMore(more),
    ].join(' ');
    final walletId = item.walletId;
    final expenseId = item.expenseId;
    final String? target = item.needsAnswer || walletId == null
        ? (expenseId == null
              ? null
              : TransactionDetailScreen.pathFor(expenseId))
        : WalletDetailScreen.pathFor(walletId);
    final router = GoRouter.of(context);
    showSmartSpendNotice(
      context,
      message,
      actionLabel: target == null ? null : l10n.captureNoticeOpen,
      onAction: target == null ? null : () => openAppRoute(router, target),
      messenger: ref.read(recordMessengerKeyProvider).currentState,
    );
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
    ref.listen(captureActivityProvider, _onActivity);
    final items = ref.watch(captureActivityProvider).value;
    final newest = items?.firstOrNull;
    final troubled =
        newest != null &&
        (newest.state == 'failed' || newest.state == 'delayed');
    if (!troubled) return const SizedBox.shrink();

    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: SmartSpendSpacing.md),
      child: Card(
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          key: const ValueKey('capture-problem-line'),
          onTap: () => context.push(CaptureReviewScreen.path),
          child: Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: SmartSpendSpacing.md,
              vertical: SmartSpendSpacing.sm,
            ),
            child: Row(
              children: [
                Icon(
                  Icons.sync_problem_rounded,
                  color: colors.warning,
                  size: 20,
                ),
                const SizedBox(width: SmartSpendSpacing.sm),
                Expanded(
                  child: Text(
                    newest.state == 'failed'
                        ? l10n.captureProblemFailed
                        : l10n.captureProblemDelayed,
                    style: textTheme.bodySmall,
                  ),
                ),
                Icon(
                  Directionality.of(context) == TextDirection.rtl
                      ? Icons.chevron_left_rounded
                      : Icons.chevron_right_rounded,
                  color: colors.mutedForeground,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
