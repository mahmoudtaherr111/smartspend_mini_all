import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/preferences.dart';
import '../../core/providers.dart';
import '../auth/session_controller.dart';
import '../budgets/budget_providers.dart';
import '../calendar/calendar_providers.dart';
import '../goals/goals_providers.dart';
import '../ledger/ledger_providers.dart';
import '../stats/stats_providers.dart';
import 'business_api.dart';
import 'business_models.dart';

final businessApiProvider = Provider<BusinessApi>(
  (ref) => BusinessApi(ref.watch(trpcClientProvider)),
);

/// The current user's business state and categories (BIZ-01).
final businessDashboardProvider = FutureProvider<BusinessState>((ref) async {
  final session = ref.watch(sessionProvider);
  if (session is! SignedIn) {
    return const BusinessState();
  }
  return ref.watch(businessApiProvider).get();
});

/// Available preset business types (BIZ-01).
final businessTypesProvider = FutureProvider<List<BusinessTypeOption>>((
  ref,
) async {
  // The server writes these in the interface language, so a change of language asks again.
  ref.watch(languageProvider);
  return ref.watch(businessApiProvider).types();
});

/// Whether the user is currently working in business scope (BIZ-03).
class BusinessModeActiveNotifier extends Notifier<bool> {
  @override
  bool build() => false;

  void set(bool value) {
    if (state == value) return;
    state = value;
    _refreshWorkspaceData();
  }

  void toggle() {
    state = !state;
    _refreshWorkspaceData();
  }

  void _refreshWorkspaceData() {
    ref
      ..invalidate(monthSummaryProvider)
      ..invalidate(recentEntriesProvider)
      ..invalidate(allEntriesProvider)
      ..invalidate(monthStatsProvider)
      ..invalidate(monthStatsByMonthProvider)
      ..invalidate(yearlyStatsProvider)
      ..invalidate(calendarMonthStatsProvider)
      ..invalidate(categoryTransactionsProvider)
      ..invalidate(budgetsProvider)
      ..invalidate(goalsProvider);
  }
}

final isBusinessModeActiveProvider =
    NotifierProvider<BusinessModeActiveNotifier, bool>(
      BusinessModeActiveNotifier.new,
    );

/// The active business id when Work Mode is on and the account has an active business; null in personal mode.
final activeBusinessIdProvider = Provider<int?>((ref) {
  if (!ref.watch(isBusinessModeActiveProvider)) return null;
  final business = ref.watch(businessDashboardProvider).value?.business;
  return business != null && business.isActive ? business.id : null;
});
