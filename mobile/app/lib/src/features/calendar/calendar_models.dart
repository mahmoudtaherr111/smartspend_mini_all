import 'package:smartspend_api/smartspend_api.dart';

import '../commitments/commitment_models.dart';

/// Day cell model for the calendar month grid (CAL-01).
final class CalendarDayCell {
  const CalendarDayCell({
    required this.dateStr,
    required this.dayNumber,
    required this.amount,
    required this.income,
    required this.isToday,
    required this.isPayday,
    this.isEmpty = false,
    this.intensity = 0.0,
  });

  const CalendarDayCell.empty()
    : dateStr = '',
      dayNumber = 0,
      amount = 0,
      income = 0,
      isToday = false,
      isPayday = false,
      isEmpty = true,
      intensity = 0.0;

  final String dateStr; // YYYY-MM-DD
  final int dayNumber;
  final num amount;
  final num income;
  final bool isToday;
  final bool isPayday;
  final bool isEmpty;
  final double intensity; // 0.0 to 1.0 relative to month max daily spend
}

/// One step in the user's active financial plan (CAL-06).
final class PlanStep {
  const PlanStep({
    required this.id,
    required this.title,
    required this.status,
    this.reminderStatus,
    this.remindAt,
  });

  factory PlanStep.fromDto(PlanStepDto dto) => PlanStep(
    id: dto.id,
    title: dto.title,
    status: dto.status,
    reminderStatus: dto.reminderStatus,
    remindAt: dto.remindAt,
  );

  factory PlanStep.fromJson(Map<String, Object?> json) =>
      PlanStep.fromDto(PlanStepDto.fromJson(json));

  final int id;
  final String title;
  final String status; // 'pending' | 'done' | 'skipped'
  final String? reminderStatus; // 'scheduled' | 'sent' | 'cancelled' | 'none'
  final String? remindAt;

  bool get isDone => status == 'done';
  bool get isSkipped => status == 'skipped';

  /// A cancelled or delivered reminder keeps its time on the server, so the status says whether one is waiting.
  bool get hasReminder => reminderStatus == 'scheduled';
}

/// The user's active financial plan (CAL-06).
final class ActivePlan {
  const ActivePlan({
    required this.id,
    required this.title,
    this.goal,
    this.reviewDay,
    this.acceptedAt,
    this.steps = const [],
  });

  factory ActivePlan.fromDto(ActivePlanDto dto) => ActivePlan(
    id: dto.id,
    title: dto.title,
    goal: dto.goal,
    reviewDay: dto.reviewDay,
    acceptedAt: dto.acceptedAt,
    steps: [for (final step in dto.steps) PlanStep.fromDto(step)],
  );

  factory ActivePlan.fromJson(Map<String, Object?> json) =>
      ActivePlan.fromDto(ActivePlanDto.fromJson(json));

  final int id;
  final String title;
  final String? goal;
  final String? reviewDay;
  final String? acceptedAt;
  final List<PlanStep> steps;
}

/// Cash position summary from `coach.overview` (CAL-02).
final class CashPosition {
  const CashPosition({
    required this.untilIsPayday,
    required this.until,
    required this.days,
    required this.walletsTotal,
    required this.walletsCount,
    required this.duesKnown,
    required this.freeBeforeIncome,
    this.unmarkedCount = 0,
    this.incomeConfirmed = 0,
    this.incomeEstimated = 0,
    this.unknownBalanceAge = false,
    this.unknownAmounts = '',
    this.undatedItems = '',
  });

  factory CashPosition.fromDto(CashPositionDto dto) {
    String titles(List<TitledItemDto> items) =>
        items.map((e) => e.title).where((s) => s.isNotEmpty).join('، ');

    return CashPosition(
      untilIsPayday: dto.untilIsPayday,
      until: dto.until,
      days: dto.days,
      walletsTotal: dto.wallets.total,
      walletsCount: dto.wallets.count,
      duesKnown: dto.duesKnown,
      freeBeforeIncome: dto.freeBeforeIncome,
      unmarkedCount: dto.unmarked?.length ?? 0,
      incomeConfirmed: dto.incomeConfirmed,
      incomeEstimated: dto.incomeEstimated,
      unknownBalanceAge: (dto.wallets.unknownAge ?? 0) > 0,
      unknownAmounts: titles(dto.duesUnknownAmount ?? const []),
      undatedItems: titles(dto.undated ?? const []),
    );
  }

  factory CashPosition.fromJson(Map<String, Object?> json) =>
      CashPosition.fromDto(CashPositionDto.fromJson(json));

  final bool untilIsPayday;
  final String until;
  final int days;
  final num walletsTotal;
  final int walletsCount;
  final num duesKnown;

  /// Null while no balance is known: then nobody can say what is left.
  final num? freeBeforeIncome;

  /// Older dates nobody marked paid or unpaid: listed on the commitments page, not counted here.
  final int unmarkedCount;
  final num incomeConfirmed;
  final num incomeEstimated;
  final bool unknownBalanceAge;

  /// Commitments the plan cannot count, as names in one sentence; empty when there are none.
  final String unknownAmounts;
  final String undatedItems;
}

/// Full overview returned by `coach.overview`: `today` (the Cairo day), `due` (the due dates 45 days either side,
/// each with its status), `settlements` (what paid them), `position` and `plan`.
final class CoachOverviewData {
  const CoachOverviewData({
    required this.position,
    this.today,
    this.due = const [],
    this.plan,
  });

  factory CoachOverviewData.fromDto(CoachOverviewDto dto) {
    // The server lists what paid the dates apart; each date carries its own payments here, as on its own page.
    return CoachOverviewData(
      position: CashPosition.fromDto(dto.position),
      today: dto.today,
      due: [
        for (final item in dto.due)
          DueDate.fromDto(
            item,
            overrideSettlements: [
              for (final settlement
                  in dto.settlements ?? const <CoachSettlementDto>[])
                if (settlement.cashflowId == item.cashflowId &&
                    settlement.dueDay == item.dueDay)
                  LinkedPayment(
                    id: settlement.id,
                    amount: settlement.amount,
                    source: settlement.source,
                    matchedBy: 'user',
                    expenseId: settlement.expenseId,
                  ),
            ],
          ),
      ],
      plan: dto.plan != null ? ActivePlan.fromDto(dto.plan!) : null,
    );
  }

  factory CoachOverviewData.fromJson(Map<String, Object?> json) =>
      CoachOverviewData.fromDto(CoachOverviewDto.fromJson(json));

  final CashPosition position;

  /// The server's Cairo day ("2026-11-06"); null until the server has answered.
  final String? today;

  /// Due dates in the server's order (by date).
  final List<DueDate> due;
  final ActivePlan? plan;
}

/// The Cairo day key [days] after [dayKey] ("2026-11-06" → "2026-11-07"), counted on UTC dates so no
/// daylight-saving change can shift it. Null when [dayKey] is not a day key.
String? addDaysToDayKey(String? dayKey, int days) {
  final match = RegExp(r'^(\d{4})-(\d{2})-(\d{2})$').firstMatch(dayKey ?? '');
  if (match == null) return null;
  final day = DateTime.utc(
    int.parse(match.group(1)!),
    int.parse(match.group(2)!),
    int.parse(match.group(3)!) + days,
  );
  return dayKeyOf(day);
}

/// "2026-11-06" for a calendar date.
String dayKeyOf(DateTime day) =>
    '${day.year.toString().padLeft(4, '0')}-'
    '${day.month.toString().padLeft(2, '0')}-'
    '${day.day.toString().padLeft(2, '0')}';
