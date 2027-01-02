import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import 'account_providers.dart';
import 'payday_refresh.dart';
import 'smart_profile.dart';

/// Skippable payday prompt shown once on Home after the first saved entry when payday is not yet set or skipped.
class PaydayPromptCard extends ConsumerStatefulWidget {
  const PaydayPromptCard({super.key, required this.hasEntries});

  final bool hasEntries;

  static const quickDays = <int>[1, 25, 27, 30];

  @override
  ConsumerState<PaydayPromptCard> createState() => _PaydayPromptCardState();
}

class _PaydayPromptCardState extends ConsumerState<PaydayPromptCard> {
  bool _saving = false;
  bool _dismissed = false;

  bool _shouldAsk(Map<String, Object?>? profile) {
    if (!widget.hasEntries || _dismissed || profile == null) return false;
    final financial = profile['financialInfo'];
    if (financial is Map<String, Object?> &&
        financial['hasFixedSalary'] is bool) {
      return false;
    }
    final answers = profile['onboardingAnswers'];
    if (answers is Map<String, Object?> && answers.containsKey('salary_day')) {
      return false;
    }
    return true;
  }

  Future<void> _choose(int day) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _saving = true);
    try {
      await ref
          .read(accountRepositoryProvider)
          .submitOnboardingAnswer(key: 'salary_day', value: day);
      if (!mounted) return;
      setState(() => _dismissed = true);
      refreshAfterPaydayChange(ref);
      showSmartSpendNotice(context, l10n.moneyPrefsSaved);
    } on ApiException catch (e) {
      if (mounted) showSmartSpendNotice(context, e.message);
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.genericActionFailed);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _skip() async {
    setState(() {
      _saving = true;
      _dismissed = true;
    });
    try {
      await ref
          .read(accountRepositoryProvider)
          .submitOnboardingAnswer(key: 'salary_day', skipped: true);
      if (mounted) {
        ref
          ..invalidate(smartProfileProvider)
          ..invalidate(nextPersonalQuestionProvider);
      }
    } on Object {
      // Dismissed for this session; the user can still set payday in Money Preferences.
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final profile = ref.watch(smartProfileProvider).value;
    if (!_shouldAsk(profile)) return const SizedBox.shrink();

    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;

    return Padding(
      padding: const EdgeInsets.only(bottom: SmartSpendSpacing.md),
      child: Card(
        elevation: 0,
        margin: EdgeInsets.zero,
        color: colors.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(SmartSpendRadii.lg),
          side: BorderSide(color: colors.border),
        ),
        child: Padding(
          padding: const EdgeInsets.all(SmartSpendSpacing.md),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(
                    Icons.event_repeat_rounded,
                    color: colors.accent,
                    size: 20,
                  ),
                  const SizedBox(width: SmartSpendSpacing.sm),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          l10n.paydayPromptTitle,
                          style: textTheme.titleSmall,
                        ),
                        const SizedBox(height: SmartSpendSpacing.xs),
                        Text(
                          l10n.paydayPromptBody,
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                            height: 1.4,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: SmartSpendSpacing.md),
              Wrap(
                spacing: SmartSpendSpacing.sm,
                runSpacing: SmartSpendSpacing.sm,
                children: [
                  for (final day in PaydayPromptCard.quickDays)
                    ActionChip(
                      label: Text(l10n.paydayPromptDay(day)),
                      onPressed: _saving ? null : () => _choose(day),
                    ),
                  ActionChip(
                    label: Text(l10n.paydayPromptNoFixed),
                    onPressed: _saving ? null : () => _choose(0),
                  ),
                ],
              ),
              const SizedBox(height: SmartSpendSpacing.xs),
              Align(
                alignment: AlignmentDirectional.centerEnd,
                child: TextButton(
                  onPressed: _saving ? null : _skip,
                  child: Text(l10n.paydayPromptSkip),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
