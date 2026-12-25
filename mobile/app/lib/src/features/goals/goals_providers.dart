import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';
import 'goal_models.dart';
import 'goals_api.dart';

final goalsApiProvider = Provider<GoalsApi>((ref) {
  final client = ref.watch(trpcClientProvider);
  return GoalsApi(client);
});

class GoalsNotifier extends AsyncNotifier<GoalsListResponse> {
  @override
  Future<GoalsListResponse> build() async {
    final api = ref.watch(goalsApiProvider);
    return api.listGoals();
  }

  /// Asks for the goals again. The ones shown stay on the screen meanwhile, and when the server cannot be reached:
  /// false says that they are the old ones.
  Future<bool> refresh() async {
    if (!state.hasValue) state = const AsyncLoading();
    final next = await AsyncValue.guard(ref.read(goalsApiProvider).listGoals);
    if (!ref.mounted) return true;
    if (next.hasError && state.hasValue) return false;
    state = next;
    return true;
  }

  /// Shows what an action the server confirmed did to the goals, whether or not the reload after it arrives.
  void _apply(Iterable<Goal> Function(List<Goal> goals) change) {
    if (!ref.mounted) return;
    if (state.value case final shown?) {
      state = AsyncData(
        GoalsListResponse(
          goals: change(shown.goals).toList(),
          isPro: shown.isPro,
        ),
      );
    }
    unawaited(refresh());
  }

  void _replace(int goalId, Goal Function(Goal goal) change) => _apply(
    (goals) => goals.map((goal) => goal.id == goalId ? change(goal) : goal),
  );

  Future<int> createGoal({
    required String title,
    String? description,
    required double targetAmount,
    DateTime? targetDate,
  }) async {
    final api = ref.read(goalsApiProvider);
    final id = await api.createGoal(
      title: title,
      description: description,
      targetAmount: targetAmount,
      targetDate: targetDate,
    );
    _apply(
      (goals) => [
        Goal(
          id: id,
          title: title,
          description: description,
          targetAmount: targetAmount,
          targetDate: targetDate,
          status: 'active',
        ),
        ...goals,
      ],
    );
    return id;
  }

  /// Changes a goal; the list shows the new one as soon as the server has it.
  Future<void> updateGoal({
    required int goalId,
    required String title,
    String? description,
    required double targetAmount,
    DateTime? targetDate,
  }) async {
    final changed = await ref
        .read(goalsApiProvider)
        .updateGoal(
          goalId: goalId,
          title: title,
          description: description,
          targetAmount: targetAmount,
          targetDate: targetDate,
        );
    _replace(goalId, (_) => changed);
  }

  Future<bool> setStatus({required int goalId, required String status}) async {
    final api = ref.read(goalsApiProvider);
    final ok = await api.setStatus(goalId: goalId, status: status);
    _replace(goalId, (goal) => goal.withStatus(status));
    return ok;
  }

  Future<bool> deleteGoal(int goalId) async {
    final api = ref.read(goalsApiProvider);
    final ok = await api.deleteGoal(goalId);
    _apply((goals) => goals.where((goal) => goal.id != goalId));
    return ok;
  }

  /// Records money put aside; the saved total and the monthly figure come back with the list.
  Future<void> addContribution({
    required int goalId,
    required double amount,
    required String clientRequestId,
  }) async {
    await ref
        .read(goalsApiProvider)
        .addContribution(
          goalId: goalId,
          amount: amount,
          clientRequestId: clientRequestId,
        );
    if (!ref.mounted) return;
    ref.invalidate(goalContributionsProvider(goalId));
    await refresh();
  }

  Future<void> removeContribution({
    required int goalId,
    required int id,
  }) async {
    await ref.read(goalsApiProvider).removeContribution(id);
    if (!ref.mounted) return;
    ref.invalidate(goalContributionsProvider(goalId));
    await refresh();
  }

  Future<GoalAnalysis> analyzeGoal(int goalId) async {
    final api = ref.read(goalsApiProvider);
    final analysis = await api.analyzeGoal(goalId);
    _replace(goalId, (goal) => goal.withAnalysis(analysis));
    return analysis;
  }
}

final goalContributionsProvider = FutureProvider.autoDispose
    .family<List<GoalContribution>, int>(
      (ref, goalId) => ref.watch(goalsApiProvider).contributions(goalId),
    );

final goalsProvider = AsyncNotifierProvider<GoalsNotifier, GoalsListResponse>(
  GoalsNotifier.new,
);
