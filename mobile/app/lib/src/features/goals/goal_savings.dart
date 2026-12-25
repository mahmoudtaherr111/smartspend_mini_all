import 'dart:async';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import 'goal_models.dart';
import 'goals_providers.dart';

/// The bar and the words of what is put aside toward a goal, the same on its card and its sheet.
class GoalProgress extends StatelessWidget {
  const GoalProgress({super.key, required this.goal});

  final Goal goal;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final style = Theme.of(context).textTheme.bodySmall
        ?.copyWith(color: colors.mutedForeground);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: SmartSpendSpacing.sm),
        ClipRRect(
          borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
          child: LinearProgressIndicator(
            value: goal.savedShare,
            minHeight: SmartSpendSpacing.sm,
            backgroundColor: colors.border,
            valueColor: AlwaysStoppedAnimation<Color>(colors.accent),
          ),
        ),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(
          l10n.goalSavedOf(
            moneyText(context, goal.savedAmount),
            moneyText(context, goal.targetAmount),
          ),
          style: style,
        ),
        if (goal.isActive)
          if (goal.monthlyNeeded case final monthly?)
            Text(
              l10n.goalMonthlyNeeded(moneyText(context, monthly)),
              style: style,
            ),
      ],
    );
  }
}

/// The sums put aside toward a goal, with one tap to add another.
class GoalContributions extends ConsumerStatefulWidget {
  const GoalContributions({super.key, required this.goal});

  final Goal goal;

  @override
  ConsumerState<GoalContributions> createState() => _GoalContributionsState();
}

class _GoalContributionsState extends ConsumerState<GoalContributions> {
  final _amount = TextEditingController();
  bool _busy = false;
  String? _error;

  /// Kept until a save is confirmed, so tapping again after a lost answer stores it once.
  String? _requestId;
  double? _requested;

  @override
  void dispose() {
    _amount.dispose();
    super.dispose();
  }

  static String _newRequestId() {
    final random = Random.secure();
    return List.generate(
      16,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
  }

  Future<void> _run(Future<void> Function() action) async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } on ApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } on Object {
      if (mounted) setState(() => _error = l10n.saveChangesFailed);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _add() async {
    final amount = parseAmount(_amount.text.trim())?.toDouble();
    if (amount == null || amount <= 0) {
      setState(
        () => _error = AppLocalizations.of(context).goalContributionAmount,
      );
      return;
    }
    if (amount != _requested) _requestId = null;
    _requested = amount;
    final requestId = _requestId ??= _newRequestId();
    await _run(() async {
      await ref
          .read(goalsProvider.notifier)
          .addContribution(
            goalId: widget.goal.id,
            amount: amount,
            clientRequestId: requestId,
          );
      _requestId = null;
      if (mounted) _amount.clear();
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    final saved = ref.watch(goalContributionsProvider(widget.goal.id));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        GoalProgress(goal: widget.goal),
        const SizedBox(height: SmartSpendSpacing.md),
        if (_error case final error?) ...[
          InlineMessage(error),
          const SizedBox(height: SmartSpendSpacing.sm),
        ],
        TextField(
          controller: _amount,
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          decoration: InputDecoration(labelText: l10n.goalContributionLabel),
          onSubmitted: (_) => unawaited(_add()),
        ),
        const SizedBox(height: SmartSpendSpacing.sm),
        SmartSpendButton(
          label: l10n.goalContributionAdd,
          busy: _busy,
          onPressed: () => unawaited(_add()),
        ),
        for (final entry in saved.value ?? const <GoalContribution>[])
          Row(
            children: [
              Expanded(
                child: Text(
                  moneyText(context, entry.amount),
                  style: textTheme.bodyMedium,
                ),
              ),
              if (entry.date case final date?)
                Text(
                  DateWords.of(context).date(date.toLocal()),
                  style: textTheme.bodySmall?.copyWith(
                    color: colors.mutedForeground,
                  ),
                ),
              IconButton(
                icon: const Icon(Icons.delete_outline_rounded),
                tooltip: l10n.goalContributionRemove,
                onPressed: _busy
                    ? null
                    : () => unawaited(
                        _run(
                          () => ref
                              .read(goalsProvider.notifier)
                              .removeContribution(
                                goalId: widget.goal.id,
                                id: entry.id,
                              ),
                        ),
                      ),
              ),
            ],
          ),
      ],
    );
  }
}
