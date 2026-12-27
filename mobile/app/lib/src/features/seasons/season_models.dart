import 'package:flutter/foundation.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../l10n/app_localizations.dart';

@immutable
class SeasonCategorySpending {
  const SeasonCategorySpending({
    required this.category,
    required this.amount,
    required this.count,
  });

  final String category;
  final double amount;
  final int count;

  factory SeasonCategorySpending.fromDto(SeasonCategorySpendingDto dto) =>
      SeasonCategorySpending(
        category: dto.category.trim(),
        amount: dto.amount.toDouble(),
        count: dto.count,
      );

  factory SeasonCategorySpending.fromJson(Map<String, Object?> json) =>
      SeasonCategorySpending.fromDto(SeasonCategorySpendingDto.fromJson(json));
}

@immutable
class PreviousSeasonSpending {
  const PreviousSeasonSpending({
    required this.startDay,
    required this.endDay,
    required this.total,
  });

  final String startDay;
  final String endDay;
  final double total;

  factory PreviousSeasonSpending.fromDto(PreviousSeasonSpendingDto dto) =>
      PreviousSeasonSpending(
        startDay: dto.startDay.trim(),
        endDay: dto.endDay.trim(),
        total: dto.total.toDouble(),
      );

  factory PreviousSeasonSpending.fromJson(Map<String, Object?> json) =>
      PreviousSeasonSpending.fromDto(PreviousSeasonSpendingDto.fromJson(json));
}

@immutable
class SeasonSpending {
  const SeasonSpending({
    required this.season,
    required this.label,
    required this.startDay,
    required this.endDay,
    required this.total,
    required this.count,
    required this.byCategory,
    this.previous,
  });

  final String season;
  final String label;
  final String startDay;
  final String endDay;
  final double total;
  final int count;
  final List<SeasonCategorySpending> byCategory;
  final PreviousSeasonSpending? previous;

  int? get percentageChange {
    if (previous == null || previous!.total <= 0) return null;
    return (((total - previous!.total) / previous!.total) * 100).round();
  }

  factory SeasonSpending.fromDto(SeasonSpendingDto dto) => SeasonSpending(
    season: dto.season.trim(),
    label: dto.label.trim(),
    startDay: dto.startDay.trim(),
    endDay: dto.endDay.trim(),
    total: dto.total.toDouble(),
    count: dto.count,
    byCategory: [
      for (final item in dto.byCategory) SeasonCategorySpending.fromDto(item),
    ],
    previous: dto.previous != null
        ? PreviousSeasonSpending.fromDto(dto.previous!)
        : null,
  );

  factory SeasonSpending.fromJson(Map<String, Object?> json) =>
      SeasonSpending.fromDto(SeasonSpendingDto.fromJson(json));
}

/// The seasons the screen offers, by the ids `ai.getSeasonSpending` takes.
const List<String> kAvailableSeasons = [
  'ramadan',
  'eid_fitr',
  'eid_adha',
  'school',
  'summer',
];

/// A season's name in the interface language; an id this build does not know keeps [fallback], the server's name.
String seasonName(AppLocalizations l10n, String id, [String fallback = '']) =>
    switch (id) {
      'ramadan' => l10n.seasonRamadan,
      'eid_fitr' => l10n.seasonEidFitr,
      'eid_adha' => l10n.seasonEidAdha,
      'school' => l10n.seasonSchool,
      'summer' => l10n.seasonSummer,
      _ => fallback.isNotEmpty ? fallback : id,
    };
