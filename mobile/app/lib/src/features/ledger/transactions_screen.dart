import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import 'ledger_models.dart';
import 'ledger_providers.dart';
import 'ledger_widgets.dart';
import 'offline/removals.dart';
import 'removal_notice.dart';

/// Every transaction, newest first, a page at a time as the person scrolls. A row swiped away disappears at once
/// and can be undone (rule 7.5: undo instead of asking).
class TransactionsScreen extends ConsumerWidget {
  const TransactionsScreen({super.key});

  static const path = '/record/transactions';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final list = ref.watch(allEntriesProvider);
    final hiddenIds = ref.watch(hiddenEntryIdsProvider);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.transactionsTitle)),
      body: RefreshIndicator(
        onRefresh: () async {
          try {
            ref.invalidate(allEntriesProvider);
            await ref.read(allEntriesProvider.future);
          } catch (_) {
            if (context.mounted) {
              showSmartSpendNotice(context, l10n.refreshFailedNotice);
            }
          }
        },
        child: NotificationListener<ScrollNotification>(
          onNotification: (notification) {
            if (notification.metrics.extentAfter < 400) {
              ref.read(allEntriesProvider.notifier).loadMore();
            }
            return false;
          },
          child: ListView(
            padding: const EdgeInsets.fromLTRB(
              SmartSpendSpacing.screen,
              0,
              SmartSpendSpacing.screen,
              SmartSpendSpacing.xl,
            ),
            children: [
              () {
                final LedgerListState? value = list.value;
                if (value != null) {
                  final visible = value.entries
                      .where((LedgerEntry e) => !e.goneWith(hiddenIds))
                      .toList();
                  if (visible.isEmpty && !value.hasMore) {
                    return EmptyState(
                      icon: Icons.receipt_long_rounded,
                      title: l10n.ledgerEmptyTitle,
                      message: l10n.ledgerEmptyBody,
                    );
                  }
                  return Column(
                    children: [
                      LedgerDayList(
                        entries: value.entries,
                        onDelete: (entry) =>
                            deleteEntryWithUndo(context, entry),
                      ),
                      if (value.loadingMore) const LedgerSkeleton(rows: 2),
                    ],
                  );
                }
                if (list.hasError) {
                  return ErrorState(
                    message: l10n.ledgerLoadFailed,
                    retryLabel: l10n.retry,
                    onRetry: () => ref.invalidate(allEntriesProvider),
                  );
                }
                return const LedgerSkeleton(rows: 6);
              }(),
            ],
          ),
        ),
      ),
    );
  }
}
