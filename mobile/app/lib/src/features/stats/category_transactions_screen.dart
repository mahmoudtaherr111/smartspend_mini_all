import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../ledger/category_names.dart';
import '../ledger/category_style.dart';
import '../ledger/ledger_models.dart';
import '../ledger/ledger_providers.dart';
import '../ledger/ledger_widgets.dart';
import '../ledger/offline/removals.dart';
import '../ledger/removal_notice.dart';
import 'stats_providers.dart';
import 'stats_screen.dart';

/// One category's transactions in a chosen month (STA-02 in .agents/mobile-program/features.json): its total for the
/// month as the hero, then its rows grouped by day, with swipe-to-delete and undo.
class CategoryTransactionsScreen extends ConsumerStatefulWidget {
  const CategoryTransactionsScreen({
    super.key,
    required this.category,
    this.month,
    this.purposeCategoryId,
    this.legacyCategory,
  });

  static const subPath = 'category';
  static const path = '${StatsScreen.path}/$subPath';

  static String pathFor(
    String category, {
    String? month,
    String? purposeCategoryId,
    String? legacyCategory,
  }) => Uri(
    path: path,
    queryParameters: {
      'name': category,
      'month': ?month,
      'purpose': ?purposeCategoryId,
      'legacyCategory': ?legacyCategory,
    },
  ).toString();

  final String category;
  final String? month;
  final String? purposeCategoryId;
  final String? legacyCategory;

  @override
  ConsumerState<CategoryTransactionsScreen> createState() =>
      _CategoryTransactionsScreenState();
}

class _CategoryTransactionsScreenState
    extends ConsumerState<CategoryTransactionsScreen> {
  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final online = ref.watch(networkStatusProvider);
    final resolvedMonth = widget.month ?? ref.watch(statsMonthProvider).value;
    final words = DateWords.of(context);

    if (resolvedMonth == null || widget.category.isEmpty) {
      return Scaffold(
        appBar: AppBar(
          title: Text(inlineName(context.categoryText(widget.category))),
        ),
        body: const _Loading(),
      );
    }

    final query = (
      category: widget.category,
      month: resolvedMonth,
      purposeCategoryId: widget.purposeCategoryId,
      legacyCategory: widget.legacyCategory,
    );
    final list = ref.watch(categoryTransactionsProvider(query));
    final hiddenIds = ref.watch(hiddenEntryIdsProvider);
    final stats = ref.watch(monthStatsByMonthProvider(resolvedMonth)).value;
    final fromStats = stats?.categories
        .where(
          (item) =>
              item.name == widget.category &&
              item.purposeCategoryId == widget.purposeCategoryId &&
              item.legacyCategory == widget.legacyCategory,
        )
        .firstOrNull
        ?.amount;
    final monthLabel = words.month(resolvedMonth);

    Future<void> refresh() async {
      try {
        ref
          ..invalidate(monthStatsByMonthProvider(resolvedMonth))
          ..invalidate(categoryTransactionsProvider(query));
        await ref.read(categoryTransactionsProvider(query).future);
      } catch (_) {
        if (context.mounted) {
          showSmartSpendNotice(context, l10n.refreshFailedNotice);
        }
      }
    }

    return Scaffold(
      appBar: AppBar(
        title: Text(inlineName(context.categoryText(widget.category))),
      ),
      body: Column(
        children: [
          if (!online) OfflineBanner(l10n.offlineBanner),
          Expanded(
            child: RefreshIndicator(
              onRefresh: refresh,
              child: NotificationListener<ScrollNotification>(
                onNotification: (notification) {
                  if (notification.metrics.extentAfter < 400) {
                    ref
                        .read(categoryTransactionsProvider(query).notifier)
                        .loadMore();
                  }
                  return false;
                },
                child: () {
                  final LedgerListState? value = list.value;
                  if (value != null) {
                    final hidden = value.entries.where(
                      (entry) => entry.goneWith(hiddenIds),
                    );
                    if (value.entries.length == hidden.length &&
                        !value.hasMore) {
                      return _Scrolling(
                        children: [
                          EmptyState(
                            icon: categoryIcon(widget.category),
                            title: l10n.statsCategoryEmptyTitle,
                            message: l10n.statsCategoryEmptyBody(
                              context.categoryText(widget.category),
                              monthLabel,
                            ),
                          ),
                        ],
                      );
                    }
                    return _Scrolling(
                      children: [
                        StaggeredReveal(
                          children: [
                            _buildHero(
                              l10n,
                              monthLabel,
                              value,
                              hidden,
                              fromStats,
                              stats?.withoutEntries ?? const {},
                            ),
                            LedgerDayList(
                              entries: value.entries,
                              onDelete: (entry) =>
                                  deleteEntryWithUndo(context, entry),
                            ),
                            if (value.loadingMore)
                              const LedgerSkeleton(rows: 2),
                          ],
                        ),
                      ],
                    );
                  }
                  if (list.hasError) {
                    return _Scrolling(
                      children: [
                        ErrorState(
                          message: switch (list.error) {
                            ApiException(:final message) => message,
                            _ => l10n.ledgerLoadFailed,
                          },
                          retryLabel: l10n.retry,
                          onRetry: () => ref.invalidate(
                            categoryTransactionsProvider(query),
                          ),
                        ),
                      ],
                    );
                  }
                  return const _Loading();
                }(),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildHero(
    AppLocalizations l10n,
    String monthLabel,
    LedgerListState value,
    Iterable<LedgerEntry> hidden,
    num? fromStats,
    Set<int> leftOutOfStats,
  ) {
    num sumOf(Iterable<LedgerEntry> entries) =>
        entries.fold(0, (sum, entry) => sum + entry.amount);
    // What the person deleted leaves the total with its row, before the server has counted again. Figures the server
    // counted after the deletion leave it out already.
    final net = fromStats == null
        ? sumOf(value.entries) - sumOf(hidden)
        : fromStats -
              sumOf(hidden.where((entry) => !entry.goneWith(leftOutOfStats)));
    final refund = net < 0;
    return HeroFigure(
      label: refund
          ? l10n.statsCategoryRefundInMonth(monthLabel)
          : l10n.statsCategoryInMonth(monthLabel),
      amount: net.abs(),
      kind: refund ? AmountKind.income : AmountKind.neutral,
      story: l10n.summaryCount(
        (value.total ?? value.entries.length) - hidden.length,
      ),
      wash: true,
    );
  }
}

class _Scrolling extends StatelessWidget {
  const _Scrolling({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) => ListView(
    physics: const AlwaysScrollableScrollPhysics(),
    padding: const EdgeInsets.fromLTRB(
      SmartSpendSpacing.screen,
      SmartSpendSpacing.sm,
      SmartSpendSpacing.screen,
      SmartSpendSpacing.xxl,
    ),
    children: children,
  );
}

class _Loading extends StatelessWidget {
  const _Loading();

  @override
  Widget build(BuildContext context) => const _Scrolling(
    children: [
      Skeleton(height: 148, radius: SmartSpendRadii.lg),
      SizedBox(height: SmartSpendSpacing.lg),
      LedgerSkeleton(rows: 5),
    ],
  );
}
