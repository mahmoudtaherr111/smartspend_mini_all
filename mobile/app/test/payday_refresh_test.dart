import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/account/payday_refresh.dart';
import 'package:smartspend_app/src/features/account/smart_profile.dart';
import 'package:smartspend_app/src/features/ai/ai_providers.dart';
import 'package:smartspend_app/src/features/budgets/budget_providers.dart';
import 'package:smartspend_app/src/features/commitments/commitment_api.dart';
import 'package:smartspend_app/src/features/commitments/commitment_models.dart';

void main() {
  testWidgets(
    'changing the payday reads again what is counted from payday to payday',
    (tester) async {
      final reads = <String, int>{};
      void read(String name) => reads[name] = (reads[name] ?? 0) + 1;
      late WidgetRef widgetRef;
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            budgetsProvider.overrideWithBuild((ref, notifier) {
              read('budgets');
              return const [];
            }),
            commitmentsOverviewProvider.overrideWith((ref) {
              read('commitments');
              return const CommitmentsOverview(today: '2026-12-24');
            }),
            yearlyInsightsFamily.overrideWith((ref, year) {
              read('yearly analysis');
              return null;
            }),
            smartProfileProvider.overrideWithBuild((ref, notifier) {
              read('payday');
              return {
                'financialInfo': {'hasFixedSalary': true, 'salaryDay': 25},
              };
            }),
          ],
          child: Consumer(
            builder: (context, ref, _) {
              widgetRef = ref;
              ref
                ..watch(budgetsProvider)
                ..watch(commitmentsOverviewProvider)
                ..watch(yearlyInsightsFamily('2026'))
                ..watch(smartProfileProvider);
              return const SizedBox();
            },
          ),
        ),
      );
      await tester.pump();
      expect(reads.values.toSet(), {1});

      refreshAfterPaydayChange(widgetRef);
      await tester.pump();
      expect(reads, {
        'budgets': 2,
        'commitments': 2,
        'yearly analysis': 2,
        'payday': 2,
      });
    },
  );
}
