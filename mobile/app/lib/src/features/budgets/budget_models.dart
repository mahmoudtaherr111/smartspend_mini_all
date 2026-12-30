import 'dart:math' as math;

import 'package:smartspend_api/smartspend_api.dart';

/// One budget status returned from `budget.list`.
final class BudgetStatus {
  const BudgetStatus({
    required this.id,
    required this.title,
    this.category,
    this.purposeCategoryId,
    this.purposeCategory,
    required this.monthlyLimit,
    this.periodStartDay = 1,
    this.linkedGoalId,
    this.alertThresholdPercent = 80,
    this.status = 'active',
    required this.currentSpent,
    required this.percentage,
    required this.isExceeded,
    required this.isNearLimit,
    this.cycleStart,
    this.cycleEnd,
  });

  final int id;
  final String title;
  final String? category;
  final String? purposeCategoryId;
  final String? purposeCategory;
  String? get categoryLabel => purposeCategory ?? category;
  final double monthlyLimit;
  final int periodStartDay;
  final int? linkedGoalId;
  final int alertThresholdPercent;
  final String status;
  final double currentSpent;
  final int percentage;
  final bool isExceeded;
  final bool isNearLimit;
  final DateTime? cycleStart;
  final DateTime? cycleEnd;

  bool get isOverall => categoryLabel?.trim().isNotEmpty != true;
  bool get isActive => status == 'active';
  double get remaining => math.max(0.0, monthlyLimit - currentSpent);
  double get overspent => math.max(0.0, currentSpent - monthlyLimit);

  factory BudgetStatus.fromDto(BudgetStatusDto dto) => BudgetStatus(
    id: dto.id,
    title: dto.title,
    category: dto.category,
    purposeCategoryId: dto.purposeCategoryId,
    purposeCategory: dto.purposeCategory,
    monthlyLimit: dto.monthlyLimit.toDouble(),
    periodStartDay: dto.periodStartDay ?? 1,
    linkedGoalId: dto.linkedGoalId,
    alertThresholdPercent: dto.alertThresholdPercent ?? 80,
    status: dto.status ?? 'active',
    currentSpent: dto.currentSpent.toDouble(),
    percentage: dto.percentage,
    isExceeded: dto.isExceeded,
    isNearLimit: dto.isNearLimit,
    cycleStart: dto.cycleStart != null
        ? DateTime.tryParse(dto.cycleStart!)
        : null,
    cycleEnd: dto.cycleEnd != null ? DateTime.tryParse(dto.cycleEnd!) : null,
  );

  factory BudgetStatus.fromJson(Map<String, dynamic> json) =>
      BudgetStatus.fromDto(
        BudgetStatusDto.fromJson(Map<String, Object?>.from(json)),
      );
}
