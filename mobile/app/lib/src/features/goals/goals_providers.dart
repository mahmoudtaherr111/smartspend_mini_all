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

  /// Asks for the goals again. The ones shown stay on the screen meanwhile, and when the server cannot be reached.
  Future<void> refresh() async {
    if (!state.hasValue) state = const AsyncLoading();
    final next = await AsyncValue.guard(ref.read(goalsApiProvider).listGoals);
    if (!ref.mounted || (next.hasError && state.hasValue)) return;
    state = next;
  }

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
    unawaited(refresh());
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
    if (!ref.mounted) return;
    final shown = state.value;
    if (shown != null) {
      state = AsyncData(
        GoalsListResponse(
          goals: [
            for (final goal in shown.goals) goal.id == goalId ? changed : goal,
          ],
          isPro: shown.isPro,
        ),
      );
    }
    unawaited(refresh());
  }

  Future<bool> setStatus({required int goalId, required String status}) async {
    final api = ref.read(goalsApiProvider);
    final ok = await api.setStatus(goalId: goalId, status: status);
    unawaited(refresh());
    return ok;
  }

  Future<bool> deleteGoal(int goalId) async {
    final api = ref.read(goalsApiProvider);
    final ok = await api.deleteGoal(goalId);
    unawaited(refresh());
    return ok;
  }

  Future<GoalAnalysis> analyzeGoal(int goalId) async {
    final api = ref.read(goalsApiProvider);
    final analysis = await api.analyzeGoal(goalId);
    unawaited(refresh());
    return analysis;
  }
}

final goalsProvider = AsyncNotifierProvider<GoalsNotifier, GoalsListResponse>(
  GoalsNotifier.new,
);
