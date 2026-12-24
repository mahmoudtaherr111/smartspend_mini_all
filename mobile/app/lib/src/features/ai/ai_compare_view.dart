import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';

import '../ledger/ledger_api.dart';
import '../ledger/ledger_providers.dart';
import '../stats/stats_providers.dart';
import 'ai_chat_view.dart';
import 'ai_models.dart';
import 'ai_providers.dart';

/// Month-over-month comparison view with validation preventing identical months (AI-07).
class AiCompareView extends ConsumerStatefulWidget {
  const AiCompareView({super.key});

  @override
  ConsumerState<AiCompareView> createState() => _AiCompareViewState();
}

class _AiCompareViewState extends ConsumerState<AiCompareView> {
  String? _firstMonth;
  String? _secondMonth;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final salaryDay = ref.watch(salaryDayProvider).value;
    return ref
        .watch(currentMonthProvider)
        .when(
          loading: () => const Padding(
            padding: EdgeInsets.all(SmartSpendSpacing.screen),
            child: Skeleton(height: 180),
          ),
          error: (_, _) => Center(
            child: ErrorState(
              message: l10n.aiWeCouldnTCompareThem,
              retryLabel: l10n.retry,
              onRetry: () => ref.invalidate(currentMonthProvider),
            ),
          ),
          data: (current) {
            // The server says which month it is (mobile rule 8); the list is the twelve before it.
            final months = [
              for (var back = 0; back < 12; back++) monthBefore(current, back),
            ];
            final first = _firstMonth ?? months[0];
            final second = _secondMonth ?? months[1];
            return ListView(
              padding: const EdgeInsets.symmetric(
                horizontal: SmartSpendSpacing.screen,
                vertical: SmartSpendSpacing.lg,
              ),
              children: [
                Text(l10n.aiCompareTwoMonths, style: textTheme.titleLarge),
                const SizedBox(height: SmartSpendSpacing.xs),
                Text(
                  l10n.aiPickTwoDifferentMonthsTo,
                  style: textTheme.bodyMedium?.copyWith(
                    color: colors.mutedForeground,
                  ),
                ),
                const SizedBox(height: SmartSpendSpacing.lg),
                _monthField(
                  label: l10n.aiFirstMonth,
                  value: first,
                  months: months,
                  salaryDay: salaryDay,
                  onChanged: (month) => setState(() => _firstMonth = month),
                ),
                const SizedBox(height: SmartSpendSpacing.md),
                _monthField(
                  label: l10n.aiSecondMonth,
                  value: second,
                  months: months,
                  salaryDay: salaryDay,
                  onChanged: (month) => setState(() => _secondMonth = month),
                ),
                const SizedBox(height: SmartSpendSpacing.lg),
                if (first == second)
                  InlineMessage(l10n.aiPickTwoDifferentMonths)
                else
                  ...ref
                      .watch(monthComparisonFamily((first, second)))
                      .when(
                        loading: () => [const Skeleton(height: 180)],
                        error: (_, _) => [
                          ErrorState(
                            message: l10n.aiWeCouldnTCompareThem,
                            retryLabel: l10n.retry,
                            onRetry: () => ref.invalidate(
                              monthComparisonFamily((first, second)),
                            ),
                          ),
                        ],
                        data: _comparisonResults,
                      ),
              ],
            );
          },
        );
  }

  Widget _monthField({
    required String label,
    required String value,
    required List<String> months,
    required int? salaryDay,
    required ValueChanged<String> onChanged,
  }) {
    final words = DateWords.of(context);
    String monthLabel(String month) {
      if (salaryDay == null || salaryDay <= 1) return words.month(month);
      final range = financialMonthDayRange(month, salaryDay: salaryDay);
      return '${words.month(month)} (${words.cycleRange(range.startDay, range.endDay)})';
    }

    return DropdownButtonFormField<String>(
      initialValue: value,
      isExpanded: true,
      decoration: InputDecoration(labelText: label),
      items: [
        for (final month in months)
          DropdownMenuItem(value: month, child: Text(monthLabel(month))),
      ],
      onChanged: (month) {
        if (month != null) onChanged(month);
      },
    );
  }

  List<Widget> _comparisonResults(MonthComparison comparison) {
    final l10n = AppLocalizations.of(context);
    final words = DateWords.of(context);
    final title = l10n.aiComparisonP0AndP1(
      words.month(comparison.firstMonth),
      words.month(comparison.secondMonth),
    );
    final first = comparison.first;
    final second = comparison.second;
    if (first == null || second == null) {
      // Without figures the server's own sentences are shown; with neither there is nothing true to say.
      if (comparison.responseText.trim().isEmpty) {
        return [InlineMessage(l10n.aiWeCouldnTCompareThem)];
      }
      return [
        GroupedCard(
          title: title,
          child: AiMarkdownBody(text: comparison.responseText),
        ),
        const SizedBox(height: SmartSpendSpacing.lg),
      ];
    }
    final firstName = words.monthName(comparison.firstMonth);
    final secondName = words.monthName(comparison.secondMonth);
    final difference = first.expense - second.expense;
    final finding = first.count == 0 && second.count == 0
        ? l10n.aiCompareNothing
        : difference == 0
        ? l10n.aiCompareSpentSame(
            firstName,
            secondName,
            moneyText(context, first.expense),
          )
        : (difference < 0 ? l10n.aiCompareSpentLess : l10n.aiCompareSpentMore)(
            firstName,
            moneyText(context, first.expense),
            secondName,
            moneyText(context, difference.abs()),
          );
    String both(num a, num b) => l10n.aiCompareBoth(
      firstName,
      moneyText(context, a),
      secondName,
      moneyText(context, b),
    );
    return [
      GroupedCard(
        title: title,
        child: Text(finding, style: Theme.of(context).textTheme.bodyLarge),
      ),
      const SizedBox(height: SmartSpendSpacing.md),
      GroupedSection(
        children: [
          GroupedRow(
            icon: Icons.arrow_upward_rounded,
            title: l10n.aiCompareSpending,
            subtitle: both(first.expense, second.expense),
          ),
          GroupedRow(
            icon: Icons.arrow_downward_rounded,
            title: l10n.aiCompareIncome,
            subtitle: both(first.income, second.income),
          ),
          GroupedRow(
            icon: Icons.account_balance_wallet_outlined,
            title: l10n.aiCompareNet,
            subtitle: both(first.net, second.net),
          ),
        ],
      ),
      const SizedBox(height: SmartSpendSpacing.lg),
    ];
  }
}
