import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/features/limits/limits_api.dart';
import 'package:smartspend_app/src/features/limits/limits_models.dart';
import 'package:smartspend_app/src/features/more/more_screen.dart';
import 'package:smartspend_app/src/features/plans/plan_screen.dart';
import 'package:smartspend_app/src/routing/app_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/test_app.dart';

void main() {
  group('Limits I can see (REC-16)', () {
    test('what the recorder asks before it opens the microphone', () {
      final limits = UserLimits.fromJson({
        'voice': {
          'limit': 300,
          'used': 260,
          'remaining': 40,
          'maxPerRequest': 60,
        },
        'offline': {'limit': 50},
      });

      expect(limits.voice.remaining, 40);
      expect(limits.voice.isLow, true);
      expect(limits.offlineLimit, 50);
    });

    Map<String, Object?> row(
      String key,
      int? limit,
      int? remaining, [
      String unit = 'count',
    ]) => {'key': key, 'unit': unit, 'limit': limit, 'remaining': remaining};

    Future<TestApp> open(
      WidgetTester tester,
      String path,
      List<Map<String, Object?>> Function() rows, {
      String plan = 'free',
      AppLanguage language = AppLanguage.arabic,
    }) async {
      final api = FakeApi();
      api.answer('localAuth.me', (_) => phoneUser());
      api.answer('pro.myPlan', (_) => {'plan': plan, 'role': 'user'});
      api.answer('ai.getAllowances', (_) => rows());
      final app = TestApp(token: 'test-token', api: api);
      app.preferences.preferences = DevicePreferences(language: language);
      await app.pump(tester);
      app.container.read(routerProvider).go(path);
      await tester.pumpAndSettle();
      return app;
    }

    testWidgets('each limit is a row in its own words, on the plan page', (
      tester,
    ) async {
      await open(
        tester,
        PlanScreen.path,
        () => [
          row('recordings_day', 10, 0),
          row('recordings_month', 300, 120),
          row('voice_month', 300, 30, 'seconds'),
          row('chat_day', null, null),
          row('chat_month', 100, 40, 'percent'),
          row('call_month', 1800, 600, 'seconds'),
          row('bank_month', 50, 12),
          row('something_new', 5, 1),
        ],
        language: AppLanguage.english,
      );

      for (final text in [
        'Smart recording today',
        '0 of 10 left',
        '120 of 300 left',
        '30 sec left',
        'Unlimited',
        '40% left',
        '10 of 30 min left',
        '12 of 50 left',
        'Limit reached',
      ]) {
        expect(find.text(text), findsOneWidget, reason: text);
      }
      expect(
        find.widgetWithText(SmartSpendButton, 'Upgrade to Pro'),
        findsWidgets,
      );
    });

    testWidgets('the More tab shows only what is running out, and follows it', (
      tester,
    ) async {
      var left = 200;
      final app = await open(
        tester,
        MoreScreen.path,
        () => [
          row('recordings_day', 10, 8),
          row('recordings_month', 300, left),
        ],
      );
      expect(find.text('الباقي في باقتك'), findsNothing);

      left = 0;
      app.container.invalidate(userLimitsProvider);
      await app.container.read(userLimitsProvider.future);
      await tester.pumpAndSettle();

      expect(find.text('الباقي في باقتك'), findsOneWidget);
      expect(find.text('باقي 0 من 300'), findsOneWidget);
      expect(find.text('باقي 8 من 10'), findsNothing);
      expect(find.text('وصلت للحد'), findsOneWidget);
      expect(
        find.widgetWithText(SmartSpendButton, 'اشترك في Pro'),
        findsOneWidget,
      );
    });

    testWidgets('a new day, a call or a bank payment shows when the app comes '
        'back, and when the More tab or the plans page is opened', (
      tester,
    ) async {
      var left = 0;
      final app = await open(
        tester,
        MoreScreen.path,
        () => [row('recordings_day', 10, left)],
      );
      expect(find.text('وصلت للحد'), findsOneWidget);

      left = 10;
      for (final state in [
        AppLifecycleState.inactive,
        AppLifecycleState.hidden,
        AppLifecycleState.paused,
        AppLifecycleState.hidden,
        AppLifecycleState.inactive,
        AppLifecycleState.resumed,
      ]) {
        tester.binding.handleAppLifecycleStateChanged(state);
      }
      await tester.pumpAndSettle();
      expect(find.text('وصلت للحد'), findsNothing);

      left = 1;
      final bar = find.byType(SmartSpendNavigationBar);
      final tabs = tester.widget<SmartSpendNavigationBar>(bar).onSelected;
      tabs(0);
      await tester.pumpAndSettle();
      tester.widget<SmartSpendNavigationBar>(bar).onSelected(4);
      await tester.pumpAndSettle();
      expect(find.text('باقي 1 من 10'), findsOneWidget);

      left = 0;
      app.container.read(routerProvider).go(PlanScreen.path);
      await tester.pumpAndSettle();
      expect(find.text('باقي 0 من 10'), findsWidgets);
    });

    testWidgets('a person on Pro is not offered Pro', (tester) async {
      await open(
        tester,
        MoreScreen.path,
        () => [row('recordings_day', 100, 0)],
        plan: 'pro',
      );
      expect(find.text('باقي 0 من 100'), findsOneWidget);
      expect(
        find.widgetWithText(SmartSpendButton, 'اشترك في Pro'),
        findsNothing,
      );
    });
  });
}
