import '../commitments/commitment_models.dart';
import '../ledger/ledger_models.dart' show readAmount;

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

  factory PlanStep.fromJson(Map<String, Object?> json) {
    return PlanStep(
      id: (json['id'] as num?)?.toInt() ?? 0,
      title: json['title'] as String? ?? '',
      status: json['status'] as String? ?? 'pending',
      reminderStatus: json['reminderStatus'] as String?,
      remindAt: json['remindAt'] as String?,
    );
  }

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

  factory ActivePlan.fromJson(Map<String, Object?> json) {
    final rawSteps = json['steps'] as List<Object?>? ?? const [];
    return ActivePlan(
      id: (json['id'] as num?)?.toInt() ?? 0,
      title: json['title'] as String? ?? '',
      goal: json['goal'] as String?,
      reviewDay: json['reviewDay'] as String?,
      acceptedAt: json['acceptedAt'] as String?,
      steps: [
        for (final raw in rawSteps)
          if (raw is Map<String, Object?>) PlanStep.fromJson(raw),
      ],
    );
  }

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

  factory CashPosition.fromJson(Map<String, Object?> json) {
    final wallets = json['wallets'] as Map<String, Object?>? ?? const {};
    final duesUnknown = json['duesUnknownAmount'] as List<Object?>? ?? const [];
    final undated = json['undated'] as List<Object?>? ?? const [];

    String titles(List<Object?> items) => items
        .map((e) => (e as Map<String, Object?>?)?['title'] as String? ?? '')
        .where((s) => s.isNotEmpty)
        .join('، ');
    final walletsCount = (wallets['count'] as num?)?.toInt() ?? 0;

    return CashPosition(
      untilIsPayday: json['untilIsPayday'] == true,
      until: json['until'] as String? ?? '',
      days: (json['days'] as num?)?.toInt() ?? 0,
      walletsTotal: readAmount(wallets['total']) ?? 0,
      walletsCount: walletsCount,
      duesKnown: readAmount(json['duesKnown']) ?? 0,
      freeBeforeIncome: readAmount(json['freeBeforeIncome']),
      unmarkedCount: (json['unmarked'] as List<Object?>? ?? const []).length,
      incomeConfirmed: readAmount(json['incomeConfirmed']) ?? 0,
      incomeEstimated: readAmount(json['incomeEstimated']) ?? 0,
      // The number of wallets whose balance has no known date.
      unknownBalanceAge: ((wallets['unknownAge'] as num?) ?? 0) > 0,
      unknownAmounts: titles(duesUnknown),
      undatedItems: titles(undated),
    );
  }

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

  factory CoachOverviewData.fromJson(Map<String, Object?> json) {
    final posRaw = json['position'] as Map<String, Object?>? ?? const {};
    final dueRaw = json['due'] as List<Object?>? ?? const [];
    final settlementsRaw = json['settlements'] as List<Object?>? ?? const [];
    final planRaw = json['plan'] as Map<String, Object?>?;

    // The server lists what paid the dates apart; each date carries its own payments here, as on its own page.
    final settlements = settlementsRaw.whereType<Map<String, Object?>>();
    return CoachOverviewData(
      position: CashPosition.fromJson(posRaw),
      today: json['today'] as String?,
      due: [
        for (final item in dueRaw)
          if (item is Map<String, Object?>)
            DueDate.fromJson({
              ...item,
              'settlements': [
                for (final settlement in settlements)
                  if (settlement['cashflowId'] == item['cashflowId'] &&
                      settlement['dueDay'] == item['dueDay'])
                    settlement,
              ],
            }),
      ],
      plan: planRaw != null ? ActivePlan.fromJson(planRaw) : null,
    );
  }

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
