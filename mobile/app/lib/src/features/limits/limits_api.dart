import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/providers.dart';
import 'limits_models.dart';

Map<String, Object?> _object(Object? value) =>
    value is Map<String, Object?> ? value : const {};

class LimitsApi {
  const LimitsApi(this._client);

  final TrpcClient _client;

  Future<UserLimits> getUserLimits() async {
    final response = _object(await _client.query(Procedures.ai.getUserLimits));
    return UserLimits.fromJson(response);
  }

  Future<List<PlanAllowance>> getAllowances() async {
    final rows = await _client.query(Procedures.ai.getAllowances);
    return [
      if (rows is List<Object?>)
        for (final row in rows)
          if (row is Map<String, Object?>) PlanAllowance.fromJson(row),
    ];
  }
}

final limitsApiProvider = Provider<LimitsApi>((ref) {
  final client = ref.watch(trpcClientProvider);
  return LimitsApi(client);
});

final userLimitsProvider = FutureProvider<UserLimits>((ref) async {
  final api = ref.watch(limitsApiProvider);
  return api.getUserLimits();
});

/// What is left of the plan, for the usage card. It follows [userLimitsProvider], which is asked again after every
/// recording; it is also asked again when the app comes back, and when the More tab or the plans page is opened.
final planAllowancesProvider = FutureProvider.autoDispose<List<PlanAllowance>>((
  ref,
) {
  ref.listen(userLimitsProvider, (before, after) {
    if (before?.value != null && after.hasValue && !after.isLoading) {
      ref.invalidateSelf();
    }
  });
  return ref.watch(limitsApiProvider).getAllowances();
});
