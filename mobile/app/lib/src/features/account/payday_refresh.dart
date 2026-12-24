import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../ai/ai_providers.dart';
import '../ledger/ledger_providers.dart';
import 'account_providers.dart';

/// Reloads what follows the payday and the income after the person changes them: the profile, the month itself and
/// everything counted over it (Home, the statistics, the budgets, the commitments' month and the yearly analysis).
void refreshAfterPaydayChange(WidgetRef ref) {
  ref
    ..invalidate(userProfileProvider)
    ..invalidate(salaryDayProvider)
    ..invalidate(currentMonthProvider)
    ..invalidate(yearlyInsightsFamily)
    ..invalidate(nextPersonalQuestionProvider);
  refreshLedger(ref);
}
