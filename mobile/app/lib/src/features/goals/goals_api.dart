import 'package:smartspend_api/smartspend_api.dart';

import 'goal_models.dart';

Map<String, Object?> _object(Object? value) =>
    value is Map<String, Object?> ? value : const {};

class GoalsApi {
  const GoalsApi(this._client);

  final TrpcClient _client;

  Future<GoalsListResponse> listGoals() async {
    final data = await _client.query(Procedures.goals.list);
    final dto = GoalsListDto.fromJson(
      requirePayloadObject(data, type: 'GoalsListDto'),
    );
    return GoalsListResponse(
      goals: [for (final item in dto.goals) Goal.fromDto(item)],
      isPro: dto.isPro,
    );
  }

  Future<int> createGoal({
    required String title,
    String? description,
    required double targetAmount,
    DateTime? targetDate,
  }) async {
    final args = <String, Object?>{
      'title': title.trim(),
      if (description != null && description.trim().isNotEmpty)
        'description': description.trim(),
      'targetAmount': targetAmount,
      if (targetDate != null) 'targetDate': targetDate.toIso8601String(),
    };

    final response = _object(
      await _client.mutate(Procedures.goals.create, input: args),
    );
    return (response['id'] as num?)?.toInt() ?? 0;
  }

  /// Changes the goal in place; its status and analysis stay. Answers with the goal as the server keeps it now.
  Future<Goal> updateGoal({
    required int goalId,
    required String title,
    String? description,
    required double targetAmount,
    DateTime? targetDate,
  }) async {
    final response = _object(
      await _client.mutate(
        Procedures.goals.update,
        input: {
          'goalId': goalId,
          'title': title.trim(),
          'description': description?.trim(),
          'targetAmount': targetAmount,
          'targetDate': targetDate?.toIso8601String(),
        },
      ),
    );
    return Goal.fromJson(
      requirePayloadObject(response['goal'], type: 'GoalDto'),
    );
  }

  Future<bool> setStatus({required int goalId, required String status}) async {
    final response = _object(
      await _client.mutate(
        Procedures.goals.setStatus,
        input: {'goalId': goalId, 'status': status},
      ),
    );
    return response['success'] == true;
  }

  Future<bool> deleteGoal(int goalId) async {
    final response = _object(
      await _client.mutate(Procedures.goals.delete, input: {'goalId': goalId}),
    );
    return response['success'] == true;
  }

  Future<List<GoalContribution>> contributions(int goalId) async {
    final response = await _client.query(
      Procedures.goals.contributions,
      input: {'goalId': goalId},
    );
    return [
      for (final raw in requirePayloadList(
        response,
        type: 'GoalContributionDto',
      ))
        requireDto(
          raw,
          GoalContribution.fromJson,
          type: 'GoalContributionDto',
          field: '<item>',
        ),
    ];
  }

  Future<void> addContribution({
    required int goalId,
    required double amount,
    required String clientRequestId,
  }) async {
    await _client.mutate(
      Procedures.goals.addContribution,
      input: {
        'goalId': goalId,
        'amount': amount,
        'clientRequestId': clientRequestId,
      },
    );
  }

  Future<void> removeContribution(int id) async {
    await _client.mutate(
      Procedures.goals.removeContribution,
      input: {'id': id},
    );
  }

  Future<GoalAnalysis> analyzeGoal(int goalId) async {
    final response = _object(
      await _client.mutate(Procedures.goals.analyze, input: {'goalId': goalId}),
    );
    final rawAnalysis = response['analysis'];
    if (rawAnalysis is Map<String, dynamic>) {
      return GoalAnalysis.fromJson(rawAnalysis);
    }
    return const GoalAnalysis();
  }
}
