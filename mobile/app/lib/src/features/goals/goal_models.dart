import 'package:smartspend_api/smartspend_api.dart';

/// Parsed AI analysis saved on a goal (`financial_goals.ai_plan`).
final class GoalAnalysis {
  const GoalAnalysis({
    this.insight,
    this.plan = const [],
    this.weeklyActions = const [],
    this.alerts = const [],
    this.progressPercent,
  });

  final String? insight;
  final List<String> plan;
  final List<String> weeklyActions;
  final List<String> alerts;
  final int? progressPercent;

  factory GoalAnalysis.fromJson(Map<String, dynamic> json) {
    List<String> listFrom(dynamic v) {
      if (v is List) {
        return v
            .map((e) => e?.toString() ?? '')
            .where((s) => s.isNotEmpty)
            .toList();
      }
      return const [];
    }

    final rawPercent = json['progress_percent'] ?? json['progressPercent'];
    final percent = rawPercent is num
        ? rawPercent.toInt()
        : int.tryParse(rawPercent?.toString() ?? '');

    return GoalAnalysis(
      insight: json['insight'] as String?,
      plan: listFrom(json['plan']),
      weeklyActions: listFrom(json['weekly_actions'] ?? json['weeklyActions']),
      alerts: listFrom(json['alerts']),
      progressPercent: percent,
    );
  }
}

/// One financial goal (`financial_goals`).
final class Goal {
  const Goal({
    required this.id,
    required this.title,
    this.description,
    required this.targetAmount,
    this.targetDate,
    required this.status,
    this.aiPlan,
    this.lastAnalyzedAt,
    this.createdAt,
    this.savedAmount = 0,
    this.remainingAmount,
    this.monthlyNeeded,
  });

  final int id;
  final String title;
  final String? description;
  final double targetAmount;
  final DateTime? targetDate;
  final String status;
  final GoalAnalysis? aiPlan;
  final DateTime? lastAnalyzedAt;
  final DateTime? createdAt;

  /// Money the person said they put aside, and what the server makes of it against the target and its date.
  final double savedAmount;
  final double? remainingAmount;
  final double? monthlyNeeded;

  /// How much of the target is put aside, from 0 to 1.
  double get savedShare =>
      targetAmount > 0 ? (savedAmount / targetAmount).clamp(0.0, 1.0) : 0;

  bool get isActive => status == 'active';
  bool get isCompleted => status == 'completed';
  bool get isPaused => status == 'paused';

  Goal withStatus(String status) => Goal(
    id: id,
    title: title,
    description: description,
    targetAmount: targetAmount,
    targetDate: targetDate,
    status: status,
    aiPlan: aiPlan,
    lastAnalyzedAt: lastAnalyzedAt,
    createdAt: createdAt,
    savedAmount: savedAmount,
    remainingAmount: remainingAmount,
    monthlyNeeded: monthlyNeeded,
  );

  /// The goal with a new analysis; the server's list says when it was made.
  Goal withAnalysis(GoalAnalysis analysis) => Goal(
    id: id,
    title: title,
    description: description,
    targetAmount: targetAmount,
    targetDate: targetDate,
    status: status,
    aiPlan: analysis,
    createdAt: createdAt,
    savedAmount: savedAmount,
    remainingAmount: remainingAmount,
    monthlyNeeded: monthlyNeeded,
  );

  factory Goal.fromDto(GoalDto dto) {
    GoalAnalysis? parsedAnalysis;
    final rawPlan = dto.aiPlan;
    if (rawPlan is Map) {
      parsedAnalysis = GoalAnalysis.fromJson(
        Map<String, dynamic>.from(rawPlan),
      );
    }

    return Goal(
      id: dto.id,
      title: dto.title,
      description: dto.description,
      targetAmount: (dto.targetAmount ?? 0).toDouble(),
      targetDate: dto.targetDate != null
          ? DateTime.tryParse(dto.targetDate!)
          : null,
      status: dto.status,
      savedAmount: dto.savedAmount.toDouble(),
      remainingAmount: dto.remainingAmount?.toDouble(),
      monthlyNeeded: dto.monthlyNeeded?.toDouble(),
      aiPlan: parsedAnalysis,
      lastAnalyzedAt: dto.lastAnalyzedAt != null
          ? DateTime.tryParse(dto.lastAnalyzedAt!)
          : null,
      createdAt: dto.createdAt != null
          ? DateTime.tryParse(dto.createdAt!)
          : null,
    );
  }

  factory Goal.fromJson(Map<String, dynamic> json) {
    final map = Map<String, Object?>.from(json);
    if (!map.containsKey('aiPlan') && map.containsKey('ai_plan')) {
      map['aiPlan'] = map['ai_plan'];
    }
    return Goal.fromDto(GoalDto.fromJson(map));
  }
}

/// One sum put aside toward a goal (`goals.contributions`).
final class GoalContribution {
  const GoalContribution({
    required this.id,
    required this.amount,
    required this.date,
  });

  factory GoalContribution.fromDto(GoalContributionDto dto) => GoalContribution(
    id: dto.id,
    amount: dto.amount.toDouble(),
    date: dto.createdAt != null ? DateTime.tryParse(dto.createdAt!) : null,
  );

  factory GoalContribution.fromJson(Map<String, dynamic> json) =>
      GoalContribution.fromDto(
        GoalContributionDto.fromJson(Map<String, Object?>.from(json)),
      );

  final int id;
  final double amount;
  final DateTime? date;
}

final class GoalsListResponse {
  const GoalsListResponse({required this.goals, required this.isPro});

  final List<Goal> goals;
  final bool isPro;
}
