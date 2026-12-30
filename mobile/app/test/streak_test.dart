import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/features/streak/streak_badge.dart';

import 'support/test_app.dart';

void main() {
  group('Recording streak (REC-17)', () {
    testWidgets('StreakBadge shows nothing before the first day', (
      tester,
    ) async {
      final api = FakeApi();
      api.answer('localAuth.me', (_) => phoneUser());
      api.answer(
        'profile.getSmartProfile',
        (_) => sampleSmartProfile(currentStreak: 0),
      );

      final app = TestApp(token: 'test-token', api: api);
      await app.pump(tester);
      await tester.pumpAndSettle();

      expect(find.byType(StreakBadge), findsOneWidget);
      // Nothing to celebrate yet: the badge stays out of the way.
      expect(find.byIcon(Icons.local_fire_department_rounded), findsNothing);
    });

    testWidgets(
      'StreakBadge displays active streak with consecutive day label',
      (tester) async {
        final api = FakeApi();
        api.answer('localAuth.me', (_) => phoneUser());
        api.answer(
          'profile.getSmartProfile',
          (_) => sampleSmartProfile(currentStreak: 7),
        );

        final app = TestApp(token: 'test-token', api: api);
        await app.pump(tester);
        await tester.pumpAndSettle();

        expect(find.byType(StreakBadge), findsOneWidget);
        expect(find.text('7 يوم ورا بعض'), findsOneWidget);
      },
    );

    testWidgets('StreakBadge displays high streak (14 days) with fire emoji', (
      tester,
    ) async {
      final api = FakeApi();
      api.answer('localAuth.me', (_) => phoneUser());
      api.answer(
        'profile.getSmartProfile',
        (_) => sampleSmartProfile(currentStreak: 14),
      );

      final app = TestApp(token: 'test-token', api: api);
      await app.pump(tester);
      await tester.pumpAndSettle();

      expect(find.byType(StreakBadge), findsOneWidget);
      expect(find.text('14 يوم ورا بعض'), findsOneWidget);
      expect(
        api.paths.where((path) => path == 'profile.getSmartProfile'),
        hasLength(1),
      );
    });

    testWidgets(
      'StreakBadge refreshes silently after ledger writes invalidate the container',
      (tester) async {
        var streak = 3;
        final api = FakeApi();
        api
          ..answer('localAuth.me', (_) => phoneUser())
          ..answer(
            'profile.getSmartProfile',
            (_) => sampleSmartProfile(currentStreak: streak),
          );

        final app = TestApp(token: 'test-token', api: api);
        await app.pump(tester);
        await tester.pumpAndSettle();

        expect(find.text('3 يوم ورا بعض'), findsOneWidget);

        streak = 4;
        invalidateLedgerContainer(app.container);
        await tester.pumpAndSettle();

        expect(find.text('4 يوم ورا بعض'), findsOneWidget);
        expect(
          api.paths.where((path) => path == 'profile.getSmartProfile'),
          hasLength(2),
        );
      },
    );
  });
}
