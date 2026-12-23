import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../plans/plan_providers.dart';
import 'goal_detail_sheet.dart';
import 'goal_form_sheet.dart';
import 'goal_models.dart';
import 'goals_providers.dart';

/// The screen displaying the person's financial saving goals (`MON-04`).
class GoalsScreen extends ConsumerWidget {
  const GoalsScreen({super.key});

  static const path = '/more/goals';

  Future<void> _onAddGoal(
    BuildContext context,
    WidgetRef ref,
    GoalsListResponse data,
  ) async {
    final activeCount = data.goals.where((g) => g.isActive).length;
    final planInfo = ref.read(userPlanProvider).asData?.value;
    final limit = planInfo?.goalsActiveLimit ?? (data.isPro ? 0 : 3);
    if (limit > 0 && activeCount >= limit) {
      await showUpgradePromptSheet(
        context: context,
        reason: UpgradeLimitReason.goals,
      );
      return;
    }
    await GoalFormSheet.show(context);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final goalsAsync = ref.watch(goalsProvider);

    return Scaffold(
      appBar: AppBar(
        title: Text(AppLocalizations.of(context).monSavingGoals),
        actions: [
          IconButton(
            icon: const Icon(Icons.add_rounded),
            tooltip: AppLocalizations.of(context).monNewGoal,
            onPressed: () {
              goalsAsync.whenData((data) {
                unawaited(_onAddGoal(context, ref, data));
              });
            },
          ),
        ],
      ),
      body: goalsAsync.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (error, stack) => Center(
          child: Padding(
            padding: const EdgeInsets.all(SmartSpendSpacing.screen),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Icon(
                  Icons.wifi_off_rounded,
                  size: 48,
                  color: colors.mutedForeground,
                ),
                const SizedBox(height: SmartSpendSpacing.md),
                Text(
                  AppLocalizations.of(context).monWeCanTLoadYour2,
                  style: textTheme.titleMedium?.copyWith(
                    color: colors.foreground,
                  ),
                ),
                const SizedBox(height: SmartSpendSpacing.xs),
                Text(
                  AppLocalizations.of(context).monCheckYourConnectionAndTry,
                  style: textTheme.bodyMedium?.copyWith(
                    color: colors.mutedForeground,
                  ),
                ),
                const SizedBox(height: SmartSpendSpacing.lg),
                SmartSpendButton(
                  label: AppLocalizations.of(context).monTryAgain,
                  onPressed: () => ref.read(goalsProvider.notifier).refresh(),
                ),
              ],
            ),
          ),
        ),
        data: (data) {
          final goals = data.goals;
          if (goals.isEmpty) {
            return Center(
              child: Padding(
                padding: const EdgeInsets.all(SmartSpendSpacing.screen),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(Icons.flag_outlined, size: 64, color: colors.accent),
                    const SizedBox(height: SmartSpendSpacing.lg),
                    Text(
                      AppLocalizations.of(context).monNoSavingGoalsYet,
                      style: textTheme.titleLarge?.copyWith(
                        color: colors.foreground,
                      ),
                    ),
                    const SizedBox(height: SmartSpendSpacing.sm),
                    Text(
                      AppLocalizations.of(context).monSetAGoalLikeUmrah,
                      textAlign: TextAlign.center,
                      style: textTheme.bodyMedium?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                    const SizedBox(height: SmartSpendSpacing.xl),
                    SmartSpendButton(
                      label: AppLocalizations.of(context).monCreateASavingGoal,
                      onPressed: () =>
                          unawaited(_onAddGoal(context, ref, data)),
                    ),
                  ],
                ),
              ),
            );
          }

          final activeGoals = goals.where((g) => g.isActive).toList();
          final completedGoals = goals.where((g) => g.isCompleted).toList();
          final pausedGoals = goals.where((g) => g.isPaused).toList();

          return RefreshIndicator(
            onRefresh: () async {
              final fresh = await ref.read(goalsProvider.notifier).refresh();
              if (!fresh && context.mounted) {
                showSmartSpendNotice(
                  context,
                  AppLocalizations.of(context).refreshFailedNotice,
                );
              }
            },
            child: ListView(
              padding: const EdgeInsets.all(SmartSpendSpacing.screen),
              children: [
                if (activeGoals.isNotEmpty) ...[
                  Text(
                    AppLocalizations.of(context).monCurrentGoals,
                    style: textTheme.titleMedium?.copyWith(
                      color: colors.foreground,
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.sm),
                  ...activeGoals.map(
                    (g) => _GoalCard(
                      goal: g,
                      isPro: data.isPro,
                      onTap: () => unawaited(
                        GoalDetailSheet.show(
                          context,
                          goal: g,
                          isPro: data.isPro,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.lg),
                ],
                if (completedGoals.isNotEmpty) ...[
                  Text(
                    AppLocalizations.of(context).monGoalsReached,
                    style: textTheme.titleMedium?.copyWith(
                      color: colors.foreground,
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.sm),
                  ...completedGoals.map(
                    (g) => _GoalCard(
                      goal: g,
                      isPro: data.isPro,
                      onTap: () => unawaited(
                        GoalDetailSheet.show(
                          context,
                          goal: g,
                          isPro: data.isPro,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.lg),
                ],
                if (pausedGoals.isNotEmpty) ...[
                  Text(
                    AppLocalizations.of(context).monPausedGoals,
                    style: textTheme.titleMedium?.copyWith(
                      color: colors.foreground,
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.sm),
                  ...pausedGoals.map(
                    (g) => _GoalCard(
                      goal: g,
                      isPro: data.isPro,
                      onTap: () => unawaited(
                        GoalDetailSheet.show(
                          context,
                          goal: g,
                          isPro: data.isPro,
                        ),
                      ),
                    ),
                  ),
                ],
              ],
            ),
          );
        },
      ),
    );
  }
}

class _GoalCard extends StatelessWidget {
  const _GoalCard({
    required this.goal,
    required this.isPro,
    required this.onTap,
  });

  final Goal goal;
  final bool isPro;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;

    return Padding(
      padding: const EdgeInsets.only(bottom: SmartSpendSpacing.md),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
        child: Container(
          padding: const EdgeInsets.all(SmartSpendSpacing.md),
          decoration: BoxDecoration(
            color: colors.surface,
            borderRadius: BorderRadius.circular(SmartSpendRadii.md),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  CircleAvatar(
                    radius: 20,
                    backgroundColor: colors.accent.withValues(alpha: 0.15),
                    child: Icon(
                      goal.isCompleted
                          ? Icons.emoji_events_rounded
                          : Icons.flag_rounded,
                      size: 20,
                      color: goal.isCompleted ? colors.accent : colors.accent,
                    ),
                  ),
                  const SizedBox(width: SmartSpendSpacing.sm),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          goal.title,
                          style: textTheme.titleSmall?.copyWith(
                            color: colors.foreground,
                          ),
                        ),
                        Text(
                          AppLocalizations.of(
                            context,
                          ).monTargetP0(moneyText(context, goal.targetAmount)),
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                        if (goal.aiPlan != null) ...[
                          const SizedBox(height: SmartSpendSpacing.xs),
                          StatusTag(
                            AppLocalizations.of(context).monSmartPlan,
                            color: colors.ai,
                          ),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(width: SmartSpendSpacing.xs),
                  Icon(Icons.chevron_right, color: colors.mutedForeground),
                ],
              ),
              if (goal.targetDate != null) ...[
                const SizedBox(height: SmartSpendSpacing.xs),
                Text(
                  AppLocalizations.of(context).monTargetDateP0P1P2(
                    DateWords.of(context).date(goal.targetDate!),
                  ),
                  style: textTheme.bodySmall?.copyWith(
                    color: colors.mutedForeground,
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
