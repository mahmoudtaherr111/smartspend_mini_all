import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/providers.dart';
import '../account/smart_profile.dart';
import '../auth/session_controller.dart';
import '../budgets/budget_providers.dart';
import '../business/business_providers.dart';
import '../ledger/ledger_api.dart';
import '../ledger/ledger_models.dart';
import '../ledger/ledger_providers.dart';
import 'stats_models.dart';

/// Reads a month's statistics from the server (`expense.getMonthlyStats`).
final class StatsRepository {
  const StatsRepository(this._client);

  final TrpcClient _client;

  Future<MonthStats> month(
    String month, {
    int? salaryDay,
    int? businessId,
    Set<int> withoutEntries = const {},
  }) async {
    final data = await _client.query(
      Procedures.expense.getMonthlyStats,
      input: {
        'month': month,
        'salaryDay': ?salaryDay,
        'businessId': ?businessId,
      },
    );
    if (data is! Map<String, Object?>) {
      throw ApiException(
        code: 'MALFORMED_RESPONSE',
        httpStatus: 200,
        message: friendlyHttpMessage(500, language: _client.language),
        path: Procedures.expense.getMonthlyStats.path,
      );
    }
    return MonthStats.fromJson(data, withoutEntries: withoutEntries);
  }
}

final statsRepositoryProvider = Provider<StatsRepository>(
  (ref) => StatsRepository(ref.watch(trpcClientProvider)),
);

/// Who owns cached statistics right now: signing out or switching to another account resets any provider that
/// watches it, while `me` filling in extra profile fields for the same account does not re-fetch.
final _statsSessionScopeProvider =
    Provider<({bool signedIn, String? accountKey})>(
      (ref) => switch (ref.watch(sessionProvider)) {
        SignedIn(:final user?) => (
          signedIn: true,
          accountKey: accountKeyOf(user),
        ),
        SignedIn() => (signedIn: true, accountKey: null),
        _ => (signedIn: false, accountKey: null),
      },
    );

/// How many months back from the current one the stats tab shows: 0 is the current month.
final statsMonthOffsetProvider = NotifierProvider<StatsMonthOffset, int>(
  StatsMonthOffset.new,
);

class StatsMonthOffset extends Notifier<int> {
  @override
  int build() => 0;

  void previous() => state = state + 1;

  void next() {
    if (state > 0) state = state - 1;
  }

  void setOffset(int offset) {
    state = offset < 0 ? 0 : offset;
  }
}

/// "2026-10" moved back by [monthsBack] months.
String monthBefore(String month, int monthsBack) {
  final parts = month.split('-').map(int.parse).toList();
  final shifted = DateTime.utc(parts[0], parts[1] - monthsBack);
  return '${shifted.year}-${shifted.month.toString().padLeft(2, '0')}';
}

/// How many calendar months [olderMonth] is behind [newerMonth] (positive when older).
int monthsBetween(String newerMonth, String olderMonth) {
  final a = newerMonth.split('-').map(int.parse).toList();
  final b = olderMonth.split('-').map(int.parse).toList();
  return (a[0] - b[0]) * 12 + (a[1] - b[1]);
}

/// The month the stats tab shows, as a key.
final statsMonthProvider = FutureProvider<String>((ref) async {
  final current = await ref.watch(currentMonthProvider.future);
  return monthBefore(current, ref.watch(statsMonthOffsetProvider));
});

/// Statistics for one [month] ("YYYY-MM"); without a network, the last answer seen for that month on this account.
final monthStatsByMonthProvider = FutureProvider.family<MonthStats, String>((
  ref,
  month,
) async {
  final scope = ref.watch(_statsSessionScopeProvider);
  if (!scope.signedIn) {
    return const MonthStats(
      expense: 0,
      income: 0,
      dailyAverage: 0,
      count: 0,
      previousExpense: 0,
      categories: [],
    );
  }
  final salaryDay = await ref.watch(salaryDayProvider.future);
  final businessId = ref.watch(activeBusinessIdProvider);
  final local = ref.watch(localLedgerProvider);
  try {
    final stats = await ref
        .watch(statsRepositoryProvider)
        .month(
          month,
          salaryDay: salaryDay,
          businessId: businessId,
          withoutEntries: ref.read(deletedEntryIdsProvider),
        );
    ref.read(networkStatusProvider.notifier).reached();
    if (businessId == null) {
      unawaited(
        local.update(
          (stored) => stored.copyWith(
            accountKey: scope.accountKey ?? stored.accountKey,
            statsByMonth: {...stored.statsByMonth, month: stats},
          ),
        ),
      );
    }
    return stats;
  } on ApiNetworkException {
    ref.read(networkStatusProvider.notifier).unreachable();
    if (businessId == null) {
      final stored = await local.snapshot();
      final sameAccount =
          scope.accountKey == null ||
          stored.accountKey == null ||
          stored.accountKey == scope.accountKey;
      final cached = sameAccount ? stored.statsByMonth[month] : null;
      if (cached != null) return cached;
    }
    rethrow;
  }
});

/// The statistics of the month the tab shows.
final monthStatsProvider = FutureProvider<MonthStats>((ref) async {
  final month = await ref.watch(statsMonthProvider.future);
  return ref.watch(monthStatsByMonthProvider(month).future);
});

/// Identifies one category's transactions in one month ("2026-10").
typedef CategoryMonthQuery = ({
  String category,
  String month,
  String? purposeCategoryId,
  String? legacyCategory,
});

/// One category's expense rows in one month (`expense.list`), a page at a time.
final categoryTransactionsProvider =
    AsyncNotifierProvider.family<
      CategoryTransactions,
      LedgerListState,
      CategoryMonthQuery
    >(CategoryTransactions.new);

class CategoryTransactions extends AsyncNotifier<LedgerListState> {
  CategoryTransactions(this.query);

  static const pageSize = 30;
  final CategoryMonthQuery query;

  Map<String, String>? get _spendingCategory {
    if (query.purposeCategoryId case final String id) {
      return {'kind': 'purpose', 'id': id};
    }
    if (query.legacyCategory case final String name) {
      return {'kind': 'legacy', 'name': name};
    }
    return null;
  }

  bool _inCategory(LedgerEntry entry, int? businessId) {
    if (_spendingCategory == null) return entry.category == query.category;
    if ((entry.businessId ?? 0) != (businessId ?? 0) ||
        (entry.status != null && entry.status != 'confirmed')) {
      return false;
    }
    final id = query.purposeCategoryId;
    return id != null
        ? entry.reportPurposeCategoryId == id
        : entry.reportPurposeCategoryId == null &&
              entry.category == query.legacyCategory;
  }

  @override
  Future<LedgerListState> build() async {
    final scope = ref.watch(_statsSessionScopeProvider);
    if (!scope.signedIn) {
      return const LedgerListState(entries: [], total: 0);
    }
    final businessId = ref.watch(activeBusinessIdProvider);
    // A deleted row this list shows is hidden where it is. One it never showed may be in its count: it asks again.
    final leftOut = ref.read(deletedEntryIdsProvider);
    ref.listen(deletedEntryIdsProvider, (_, deleted) async {
      await null;
      if (!ref.mounted) return;
      final shown = {...?state.value?.entries.map((entry) => entry.id)};
      if (!shown.containsAll(deleted.difference(leftOut))) {
        ref.invalidateSelf();
      } else if (shown.difference(deleted).length < pageSize) {
        await loadMore();
      }
    });
    final salaryDay = await ref.watch(salaryDayProvider.future);
    final range = financialMonthDayRange(query.month, salaryDay: salaryDay);
    try {
      final page = await ref
          .watch(ledgerApiProvider)
          .list(
            limit: pageSize,
            category: _spendingCategory == null ? query.category : null,
            spendingCategory: _spendingCategory,
            businessId: businessId,
            personalOnly: businessId == null,
            type: 'expense',
            startDate: range.startDay,
            endDate: range.endDay,
            count: true,
          );
      ref.read(networkStatusProvider.notifier).reached();
      return LedgerListState(
        entries: page.entries,
        nextCursor: page.nextCursor,
        total: page.total,
      );
    } on ApiNetworkException {
      ref.read(networkStatusProvider.notifier).unreachable();
      if (businessId == null) {
        final stored = await ref.read(localLedgerProvider).snapshot();
        final sameAccount =
            scope.accountKey == null ||
            stored.accountKey == null ||
            stored.accountKey == scope.accountKey;
        final recent = sameAccount ? stored.recent : null;
        if (recent != null) {
          final matching = [
            for (final entry in recent.entries)
              if (entry.displayType == 'expense' &&
                  _inCategory(entry, businessId) &&
                  _inRange(entry.date, range))
                entry,
          ];
          if (matching.isNotEmpty) {
            return LedgerListState(entries: matching, total: matching.length);
          }
        }
      }
      rethrow;
    }
  }

  static bool _inRange(
    DateTime date,
    ({String startDay, String endDay}) range,
  ) {
    final key =
        '${date.year}-${date.month.toString().padLeft(2, '0')}-${date.day.toString().padLeft(2, '0')}';
    return key.compareTo(range.startDay) >= 0 &&
        key.compareTo(range.endDay) <= 0;
  }

  /// Loads the next page after the last entry shown.
  Future<void> loadMore() async {
    final current = state.value;
    if (current == null || current.loadingMore || !current.hasMore) return;
    state = AsyncData(current.loading(true));
    try {
      final salaryDay = await ref.read(salaryDayProvider.future);
      final businessId = ref.read(activeBusinessIdProvider);
      final range = financialMonthDayRange(query.month, salaryDay: salaryDay);
      final page = await ref
          .read(ledgerApiProvider)
          .list(
            limit: pageSize,
            before: current.nextCursor,
            category: _spendingCategory == null ? query.category : null,
            spendingCategory: _spendingCategory,
            businessId: businessId,
            personalOnly: businessId == null,
            type: 'expense',
            startDate: range.startDay,
            endDate: range.endDay,
          );
      state = AsyncData(current.followedBy(page));
    } on Object {
      if (ref.mounted) state = AsyncData(current.loading(false));
    }
  }
}

/// Debts and loans balance overview (STA-05). A failure stays an error, so the section never claims "no debts yet"
/// when the server simply did not answer: the card hides instead and comes back on the next refresh.
final debtsOverviewProvider = FutureProvider<DebtsOverview>((ref) async {
  final scope = ref.watch(_statsSessionScopeProvider);
  if (!scope.signedIn) {
    return const DebtsOverview(
      balances: [],
      totalLent: 0,
      totalBorrowed: 0,
      net: 0,
    );
  }
  final res = await ref
      .watch(trpcClientProvider)
      .query(Procedures.expense.getDebtBalances);
  return DebtsOverview.fromJson(
    res is Map<String, Object?> ? res : const <String, Object?>{},
  );
});

/// Spending against the person's overall budget, or, without one, against their income (STA-04, GAP-15).
///
/// A budget describes only the cycle running now (`budget.list` takes no month), so it is compared only while the
/// tab shows the current month; an earlier month is compared with income. A budget on one category is never taken
/// for the overall one (`BudgetStatus.isOverall`), and a failure stays an error instead of a wrong fallback.
final budgetComparisonProvider = FutureProvider<BudgetComparisonData>((
  ref,
) async {
  final scope = ref.watch(_statsSessionScopeProvider);
  if (!scope.signedIn) {
    return const BudgetComparisonData(
      allocated: 0,
      spent: 0,
      remaining: 0,
      percentage: 0,
      isExceeded: false,
      fallbackKind: BudgetFallbackKind.none,
    );
  }
  final stats = await ref.watch(monthStatsProvider.future);
  final spent = stats.expense;

  if (ref.watch(statsMonthOffsetProvider) == 0) {
    final budgets = await ref.watch(budgetsProvider.future);
    final overall = budgets
        .where((budget) => budget.isOverall && budget.isActive)
        .firstOrNull;
    if (overall != null) {
      return BudgetComparisonData(
        allocated: overall.monthlyLimit,
        spent: overall.currentSpent,
        remaining: overall.remaining,
        percentage: overall.percentage,
        isExceeded: overall.isExceeded,
        fallbackKind: BudgetFallbackKind.budget,
        title: overall.title.isEmpty ? null : overall.title,
      );
    }
  }

  final profile = await ref.watch(smartProfileSummaryProvider.future);
  final profileIncome = profile.monthlyIncome ?? 0;
  final (num allocated, BudgetFallbackKind kind) = profileIncome > 0
      ? (profileIncome, BudgetFallbackKind.profileIncome)
      : (stats.income, BudgetFallbackKind.monthIncome);
  if (allocated <= 0) {
    return BudgetComparisonData(
      allocated: 0,
      spent: spent,
      remaining: 0,
      percentage: 0,
      isExceeded: false,
      fallbackKind: BudgetFallbackKind.none,
    );
  }
  return BudgetComparisonData(
    allocated: allocated,
    spent: spent,
    remaining: allocated > spent ? allocated - spent : 0,
    percentage: ((spent / allocated) * 100).round(),
    isExceeded: spent > allocated,
    fallbackKind: kind,
  );
});

/// Yearly stats provider for the year in review (STA-09, GAP-18).
final yearlyStatsProvider = FutureProvider.family<YearlyStatsData, String>((
  ref,
  year,
) async {
  final scope = ref.watch(_statsSessionScopeProvider);
  if (!scope.signedIn) {
    return YearlyStatsData(
      year: year,
      totalExpense: 0,
      totalIncome: 0,
      netFlow: 0,
      count: 0,
      monthlyData: [],
    );
  }
  final salaryDay = await ref.watch(salaryDayProvider.future);
  final businessId = ref.watch(activeBusinessIdProvider);
  final res = await ref
      .watch(trpcClientProvider)
      .query(
        Procedures.expense.getYearlyStats,
        input: {
          'year': year,
          'salaryDay': ?salaryDay,
          'businessId': ?businessId,
        },
      );
  return YearlyStatsData.fromJson(
    year,
    requirePayloadObject(res, type: 'YearlyStatsDto'),
  );
});

/// Smart profile summary provider (STA-11).
final smartProfileSummaryProvider = FutureProvider<SmartProfileSummary>((
  ref,
) async {
  final scope = ref.watch(_statsSessionScopeProvider);
  if (!scope.signedIn) {
    return const SmartProfileSummary(profileCompleted: false);
  }
  return SmartProfileSummary.fromJson(
    await ref.watch(smartProfileProvider.future),
  );
});
