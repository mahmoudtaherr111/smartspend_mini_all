import 'package:smartspend_api/smartspend_api.dart';

/// A category's spending in a month (`expense.getMonthlyStats`, `categoryBreakdown`).
final class CategoryAmount {
  const CategoryAmount({
    required this.name,
    required this.amount,
    required this.count,
    this.purposeCategoryId,
    this.legacyCategory,
  });

  final String name;
  final num amount;
  final int count;
  final String? purposeCategoryId;
  final String? legacyCategory;

  Map<String, Object?> toJson() => {
    'name': name,
    'value': amount,
    'count': count,
    if (purposeCategoryId case final String id)
      'category': {'kind': 'purpose', 'id': id}
    else if (legacyCategory case final String name)
      'category': {'kind': 'legacy', 'name': name},
  };
}

/// A day's spending and income in the month (CAL-01).
final class DayTrendPoint {
  const DayTrendPoint({
    required this.date,
    required this.amount,
    this.income = 0,
  });

  final String date;
  final num amount;
  final num income;
}

/// A weekday's spending rollup (STA-03).
final class WeekdayTrendPoint {
  const WeekdayTrendPoint({required this.name, required this.amount});

  final String name;
  final num amount;
}

/// One month's statistics as `expense.getMonthlyStats` answers them; the server computes every figure, in Cairo
/// time and from payday when the person has one (mobile rule 8).
final class MonthStats {
  const MonthStats({
    required this.expense,
    required this.income,
    required this.dailyAverage,
    required this.count,
    required this.previousExpense,
    required this.categories,
    this.changePercent,
    this.comparisonDays,
    this.comparisonCurrent = 0,
    this.comparisonPrevious = 0,
    this.topDay,
    this.topDayAmount,
    this.mostRecurring,
    this.mostRecurringCount,
    this.dayTrend = const [],
    this.dayOfWeekTrend = const [],
    this.automatedExpense = 0,
    this.automatedIncome = 0,
    this.netFlow = 0,
    this.firstEntryMonth,
    this.withoutEntries = const {},
  });

  factory MonthStats.fromDto(
    MonthStatsDto dto, {
    Set<int> withoutEntries = const {},
  }) {
    final insights = dto.behavioralInsights;
    final previous = dto.comparativeAnalysis.previousMonth;
    final compared = insights.comparison;
    final topDay = insights.topSpendingDay;
    final recurring = insights.mostRecurringExpense;
    final breakdown =
        dto.purposeBreakdown.isNotEmpty || dto.categoryBreakdown.isEmpty
        ? dto.purposeBreakdown
        : dto.categoryBreakdown;
    final categories = [
      for (final raw in breakdown)
        CategoryAmount(
          name: raw.name,
          amount: raw.value,
          count: raw.count,
          purposeCategoryId: raw.category?.kind == 'purpose'
              ? raw.category?.id
              : null,
          legacyCategory: raw.category?.kind == 'legacy'
              ? raw.category?.name
              : null,
        ),
    ];
    final dayTrend = [
      for (final raw in dto.dayTrend)
        DayTrendPoint(date: raw.date, amount: raw.amount, income: raw.income),
    ];
    final dayOfWeekTrend = [
      for (final raw in dto.dayOfWeekTrend)
        WeekdayTrendPoint(name: raw.name, amount: raw.amount),
    ];
    return MonthStats(
      expense: dto.totalExpense,
      income: dto.totalIncome,
      dailyAverage: dto.dailyAverage,
      count: dto.totalTxnCount,
      previousExpense: previous.totalExpense,
      categories: categories,
      changePercent: insights.expenseChangePercent?.round(),
      comparisonDays: compared.days,
      comparisonCurrent: compared.current,
      comparisonPrevious: compared.previous,
      topDay: switch (topDay?.date) {
        final String date => DateTime.tryParse(date),
        _ => null,
      },
      topDayAmount: topDay?.amount,
      mostRecurring: recurring?.name,
      mostRecurringCount: recurring?.count,
      dayTrend: dayTrend,
      dayOfWeekTrend: dayOfWeekTrend,
      automatedExpense: dto.automatedExpense,
      automatedIncome: dto.automatedIncome,
      netFlow: dto.netFlow,
      firstEntryMonth: switch (dto.firstEntryMonth) {
        final String month when month.isNotEmpty => month,
        _ => null,
      },
      withoutEntries: withoutEntries,
    );
  }

  factory MonthStats.fromJson(
    Map<String, Object?> json, {
    Set<int> withoutEntries = const {},
  }) => MonthStats.fromDto(
    MonthStatsDto.fromJson(json),
    withoutEntries: withoutEntries,
  );

  /// Entries the server had deleted before it was asked for these figures, so they leave them out. Known only while
  /// the app is open, like the rows it hides.
  final Set<int> withoutEntries;

  final num expense;
  final num income;
  final num dailyAverage;
  final int count;
  final num previousExpense;
  final List<CategoryAmount> categories;

  /// Spending against the comparison period, in whole percent; null with nothing to compare with.
  final int? changePercent;

  /// What [changePercent] compares: the first [comparisonDays] days of this month and of the month before, or both
  /// months whole when null.
  final int? comparisonDays;
  final num comparisonCurrent;
  final num comparisonPrevious;
  final DateTime? topDay;
  final num? topDayAmount;
  final String? mostRecurring;
  final int? mostRecurringCount;
  final List<DayTrendPoint> dayTrend;
  final List<WeekdayTrendPoint> dayOfWeekTrend;
  final num automatedExpense;
  final num automatedIncome;
  final num netFlow;

  /// The Cairo month ("YYYY-MM") of the user's earliest entry in this ledger, when known.
  final String? firstEntryMonth;

  /// Nothing recorded in the month.
  bool get isEmpty => count == 0 && expense == 0 && income == 0;

  /// Everything [MonthStats.fromJson] reads, so a month cached for offline use shows the same cards.
  Map<String, Object?> toJson() => {
    'totalExpense': expense,
    'totalIncome': income,
    'dailyAverage': dailyAverage,
    'firstEntryMonth': firstEntryMonth,
    'totalTxnCount': count,
    'count': count,
    'categoryBreakdown': [for (final category in categories) category.toJson()],
    'purposeBreakdown': [for (final category in categories) category.toJson()],
    'comparativeAnalysis': {
      'previousMonth': {
        'totalExpense': previousExpense,
        'totalIncome': 0,
        'netFlow': -previousExpense,
      },
    },
    'dayTrend': [
      for (final day in dayTrend)
        {'date': day.date, 'amount': day.amount, 'income': day.income},
    ],
    'dayOfWeekTrend': [
      for (final day in dayOfWeekTrend)
        {'name': day.name, 'amount': day.amount},
    ],
    'automatedExpense': automatedExpense,
    'automatedIncome': automatedIncome,
    'netFlow': netFlow,
    'behavioralInsights': {
      'expenseChangePercent': changePercent,
      'incomeChangePercent': null,
      'spendingIncreased': changePercent == null ? null : changePercent! > 0,
      'comparison': {
        'days': comparisonDays,
        'current': comparisonCurrent,
        'previous': comparisonPrevious,
      },
      'topSpendingDay': topDay != null && topDayAmount != null
          ? {'date': topDay!.toIso8601String(), 'amount': topDayAmount}
          : null,
      'mostRecurringExpense':
          mostRecurring != null && mostRecurringCount != null
          ? {'name': mostRecurring, 'count': mostRecurringCount}
          : null,
    },
  };
}

/// A person's debt or loan balance (STA-05).
final class DebtBalanceItem {
  const DebtBalanceItem({
    this.contactId,
    required this.name,
    required this.balance,
    required this.lent,
    required this.received,
    required this.count,
    this.note,
    this.expenseId,
  });

  factory DebtBalanceItem.fromDto(DebtBalanceDto dto) => DebtBalanceItem(
    contactId: dto.contactId,
    name: dto.name,
    balance: dto.balance,
    lent: dto.lent,
    received: dto.received,
    count: dto.count,
    note: dto.note?.trim(),
    expenseId: dto.expenseId,
  );

  factory DebtBalanceItem.fromJson(Map<String, Object?> json) =>
      DebtBalanceItem.fromDto(DebtBalanceDto.fromJson(json));

  final int? contactId;
  final String name;

  /// Positive: person owes the user (ليك). Negative: user owes the person (عليك).
  final num balance;
  final num lent;
  final num received;
  final int count;
  final String? note;
  final int? expenseId;
}

/// The user's debts and loans overview (STA-05).
final class DebtsOverview {
  const DebtsOverview({
    required this.balances,
    required this.totalLent,
    required this.totalBorrowed,
    required this.net,
  });

  factory DebtsOverview.fromDto(DebtsSummaryDto dto) {
    final balances = [
      for (final item in dto.balances) DebtBalanceItem.fromDto(item),
    ];
    return DebtsOverview(
      balances: balances,
      totalLent: dto.owedToYou,
      totalBorrowed: dto.youOwe,
      net: dto.owedToYou - dto.youOwe,
    );
  }

  factory DebtsOverview.fromJson(Map<String, Object?> json) =>
      DebtsOverview.fromDto(DebtsSummaryDto.fromJson(json));

  final List<DebtBalanceItem> balances;
  final num totalLent;
  final num totalBorrowed;
  final num net;

  bool get isEmpty => balances.isEmpty;
}

/// Fallback source for budget comparison when no general budget exists (GAP-15).
enum BudgetFallbackKind { budget, profileIncome, monthIncome, none }

/// Month's spending vs budget or income fallback (STA-04, GAP-15).
final class BudgetComparisonData {
  const BudgetComparisonData({
    required this.allocated,
    required this.spent,
    required this.remaining,
    required this.percentage,
    required this.isExceeded,
    required this.fallbackKind,
    this.title,
  });

  final num allocated;
  final num spent;
  final num remaining;
  final int percentage;
  final bool isExceeded;
  final BudgetFallbackKind fallbackKind;
  final String? title;
}

/// A month in the yearly review (STA-09, GAP-18).
final class YearlyMonthPoint {
  const YearlyMonthPoint({
    required this.month,
    required this.monthKey,
    required this.amount,
    required this.hasData,
  });

  factory YearlyMonthPoint.fromDto(YearlyMonthPointDto dto) => YearlyMonthPoint(
    month: dto.month,
    monthKey: dto.monthKey,
    amount: dto.amount,
    hasData: dto.hasData,
  );

  factory YearlyMonthPoint.fromJson(Map<String, Object?> json) =>
      YearlyMonthPoint.fromDto(YearlyMonthPointDto.fromJson(json));

  final String month;
  final String monthKey;
  final num amount;
  final bool hasData;
}

/// Yearly statistics for the year in review (STA-09, GAP-18).
final class YearlyStatsData {
  const YearlyStatsData({
    required this.year,
    required this.totalExpense,
    required this.totalIncome,
    required this.netFlow,
    required this.count,
    required this.monthlyData,
  });

  factory YearlyStatsData.fromDto(String year, YearlyStatsDto dto) =>
      YearlyStatsData(
        year: year,
        totalExpense: dto.totalExpense,
        totalIncome: dto.totalIncome,
        netFlow: dto.netFlow,
        count: dto.count,
        monthlyData: [
          for (final item in dto.monthlyData) YearlyMonthPoint.fromDto(item),
        ],
      );

  factory YearlyStatsData.fromJson(String year, Map<String, Object?> json) =>
      YearlyStatsData.fromDto(year, YearlyStatsDto.fromJson(json));

  final String year;
  final num totalExpense;
  final num totalIncome;
  final num netFlow;
  final int count;
  final List<YearlyMonthPoint> monthlyData;

  /// Top spending month: the server's Arabic name, its key ("2026-10") for the interface's own words, and amount.
  ({String name, String monthKey, num amount})? get topMonth {
    YearlyMonthPoint? top;
    for (final m in monthlyData) {
      if (!m.hasData) continue;
      if (top == null || m.amount > top.amount) {
        top = m;
      }
    }
    if (top == null || top.amount <= 0) return null;
    return (name: top.month, monthKey: top.monthKey, amount: top.amount);
  }
}

/// Learned facts summary from the user's Smart Profile (STA-11).
final class SmartProfileSummary {
  const SmartProfileSummary({
    this.monthlyIncome,
    this.salaryDay,
    this.financialGoal,
    this.personality,
    required this.profileCompleted,
    this.streak = 0,
  });

  factory SmartProfileSummary.fromDto(SmartProfileDto dto) {
    final financial = dto.financialInfo;
    final monthlyIncome =
        optionalAmount(
          financial,
          'monthlyIncome',
          type: 'SmartProfileFinancialInfo',
        ) ??
        dto.legacy.monthlyIncome;
    final salaryDay = optionalInt(
      financial,
      'salaryDay',
      type: 'SmartProfileFinancialInfo',
    );
    final financialGoal =
        optionalString(
          financial,
          'primaryGoal',
          type: 'SmartProfileFinancialInfo',
        ) ??
        dto.legacy.financialGoal;
    final personality =
        optionalString(
          financial,
          'spendingStyle',
          type: 'SmartProfileFinancialInfo',
        ) ??
        dto.legacy.financialPersonality;

    return SmartProfileSummary(
      monthlyIncome: monthlyIncome,
      salaryDay: salaryDay,
      financialGoal: financialGoal,
      personality: personality,
      profileCompleted: dto.profileCompleted,
      streak: dto.gamification.currentStreak,
    );
  }

  factory SmartProfileSummary.fromJson(Map<String, Object?> json) =>
      SmartProfileSummary.fromDto(SmartProfileDto.fromJson(json));

  final num? monthlyIncome;
  final int? salaryDay;
  final String? financialGoal;
  final String? personality;
  final bool profileCompleted;
  final int streak;
}
