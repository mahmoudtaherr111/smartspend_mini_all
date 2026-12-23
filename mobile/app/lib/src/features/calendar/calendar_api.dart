import 'package:smartspend_api/smartspend_api.dart';

import '../ledger/ledger_models.dart';
import 'calendar_models.dart';

/// The cash position, the plan and its steps, and one day's transactions. Commitments are paid, unlinked and stopped
/// through `CommitmentApi` only, from here as from their own screens.
final class CalendarApi {
  const CalendarApi(this._client);

  final TrpcClient _client;

  Future<CoachOverviewData> getOverview() async {
    final data = await _client.query(Procedures.coach.overview);
    if (data is! Map<String, Object?>) {
      throw ApiException(
        code: 'MALFORMED_RESPONSE',
        httpStatus: 200,
        message: friendlyHttpMessage(500, language: _client.language),
        path: Procedures.coach.overview.path,
      );
    }
    return CoachOverviewData.fromJson(data);
  }

  Future<void> setStepStatus({
    required int stepId,
    required String status,
  }) async {
    await _client.mutate(
      Procedures.coach.setStepStatus,
      input: {'stepId': stepId, 'status': status},
    );
  }

  /// [at] is the day and hour on Cairo's clock, "2026-11-07T09:00", whatever the phone's time zone.
  Future<void> setReminder({required int stepId, required String at}) async {
    await _client.mutate(
      Procedures.coach.setReminder,
      input: {'stepId': stepId, 'at': at},
    );
  }

  Future<void> cancelReminder(int stepId) async {
    await _client.mutate(
      Procedures.coach.cancelReminder,
      input: {'stepId': stepId},
    );
  }

  Future<void> endPlan(int planId, {String status = 'completed'}) async {
    await _client.mutate(
      Procedures.coach.endPlan,
      input: {'planId': planId, 'status': status},
    );
  }

  Future<List<LedgerEntry>> getDayTransactions(String dateStr) async {
    final data = await _client.query(
      Procedures.expense.list,
      input: {
        'startDate': '${dateStr}T00:00:00.000',
        'endDate': '${dateStr}T23:59:59.999',
        'limit': 100,
      },
    );
    if (data is! Map<String, Object?>) return const [];
    final items = data['items'] as List<Object?>? ?? const [];
    return [
      for (final raw in items)
        if (raw is Map<String, Object?>) LedgerEntry.fromJson(raw),
    ];
  }
}
