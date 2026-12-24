import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/cairo_time.dart';
import '../../l10n/app_localizations.dart';
import '../infrastructure/remote_config.dart';
import 'ledger_models.dart';
import 'ledger_providers.dart';
import 'ledger_widgets.dart';
import 'offline/removals.dart';
import 'removal_notice.dart';

/// Every transaction, newest first, a page at a time as the person scrolls. A row swiped away disappears at once
/// and can be undone (rule 7.5: undo instead of asking). Supports jumping straight to any month.
class TransactionsScreen extends ConsumerWidget {
  const TransactionsScreen({super.key});

  static const path = '/record/transactions';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final words = DateWords.of(context);
    final selectedMonth = ref.watch(transactionsMonthFilterProvider);
    final entriesProvider = allEntriesForMonthProvider(selectedMonth);
    final list = ref.watch(entriesProvider);
    final hiddenIds = ref.watch(hiddenEntryIdsProvider);
    final today = ref.watch(cairoTodayProvider);
    final currentMonth =
        ref.watch(serverMonthProvider).value ??
        '${today.year}-${today.month.toString().padLeft(2, '0')}';

    Future<void> pickMonth() async {
      final picked = await showSmartSpendMonthPicker(
        context: context,
        selectedMonth: selectedMonth ?? currentMonth,
        maxMonth: currentMonth,
        title: l10n.monthPickerTitle,
        clearLabel: l10n.monthPickerAllMonths,
      );
      if (picked == null || !context.mounted) return;
      ref
          .read(transactionsMonthFilterProvider.notifier)
          .select(picked.isEmpty ? null : picked);
    }

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.transactionsTitle),
        actions: [
          IconButton(
            tooltip: l10n.monthFilterTooltip,
            icon: const Icon(Icons.calendar_month_rounded),
            onPressed: pickMonth,
          ),
        ],
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (selectedMonth != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(
                SmartSpendSpacing.screen,
                SmartSpendSpacing.xs,
                SmartSpendSpacing.screen,
                SmartSpendSpacing.xs,
              ),
              child: Align(
                alignment: AlignmentDirectional.centerStart,
                child: InputChip(
                  avatar: const Icon(Icons.calendar_month_rounded, size: 18),
                  label: Text(words.month(selectedMonth)),
                  onPressed: pickMonth,
                  onDeleted: () => ref
                      .read(transactionsMonthFilterProvider.notifier)
                      .select(null),
                ),
              ),
            ),
          Expanded(
            child: RefreshIndicator(
              onRefresh: () async {
                try {
                  ref.invalidate(entriesProvider);
                  await ref.read(entriesProvider.future);
                } catch (_) {
                  if (context.mounted) {
                    showSmartSpendNotice(context, l10n.refreshFailedNotice);
                  }
                }
              },
              child: NotificationListener<ScrollNotification>(
                onNotification: (notification) {
                  if (notification.metrics.extentAfter < 400) {
                    ref.read(entriesProvider.notifier).loadMore();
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
                            if (value.loadingMore)
                              const LedgerSkeleton(rows: 2),
                          ],
                        );
                      }
                      if (list.hasError) {
                        return ErrorState(
                          message: l10n.ledgerLoadFailed,
                          retryLabel: l10n.retry,
                          onRetry: () => ref.invalidate(entriesProvider),
                        );
                      }
                      return const LedgerSkeleton(rows: 6);
                    }(),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
