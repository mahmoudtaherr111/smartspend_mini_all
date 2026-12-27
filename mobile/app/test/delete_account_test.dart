import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/features/account/delete_account_sheet.dart';
import 'package:smartspend_app/src/features/more/settings_screen.dart';
import 'package:smartspend_app/src/features/plans/plan_providers.dart';
import 'package:smartspend_app/src/routing/app_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/test_app.dart';

void main() {
  Future<TestApp> open(
    WidgetTester tester,
    Object? Function() plan, {
    AppLanguage language = AppLanguage.arabic,
  }) async {
    final api = FakeApi();
    api.answer('localAuth.me', (_) => phoneUser());
    api.answer('pro.myPlan', (_) => plan());
    final app = TestApp(token: 'test-token', api: api);
    app.preferences.preferences = DevicePreferences(language: language);
    await app.pump(tester);
    await tester.pumpAndSettle();
    app.container.read(routerProvider).go(SettingsScreen.path);
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.byIcon(Icons.person_remove_outlined),
      200,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.tap(find.byIcon(Icons.person_remove_outlined));
    await tester.pumpAndSettle();
    expect(find.byType(DeleteAccountSheet), findsOneWidget);
    return app;
  }

  testWidgets('a running store subscription is said before anything else', (
    tester,
  ) async {
    final opened = <String>[];
    const channel = MethodChannel('plugins.flutter.io/url_launcher');
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (
      call,
    ) async {
      opened.add((call.arguments as Map<Object?, Object?>)['url']! as String);
      return true;
    });
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        channel,
        null,
      ),
    );
    await open(
      tester,
      () => {'plan': 'pro', 'role': 'user', 'chargingStore': 'app_store'},
    );

    final warning = find.textContaining('اشتراكك من App Store لسه شغال');
    expect(warning, findsOneWidget);
    expect(
      tester.getTopLeft(warning).dy,
      lessThan(tester.getTopLeft(find.textContaining('هنمسح حسابك')).dy),
    );
    // The store they paid, whatever phone this is.
    await tester.tap(find.text('افتح اشتراكاتك في App Store'));
    await tester.pumpAndSettle();
    expect(opened, ['https://apps.apple.com/account/subscriptions']);
  });

  testWidgets('nothing is said to a person no store is charging', (
    tester,
  ) async {
    final app = await open(
      tester,
      () => {'plan': 'free', 'role': 'user', 'chargingStore': null},
      language: AppLanguage.english,
    );
    expect(app.container.read(userPlanProvider).value?.confirmed, true);
    expect(find.byType(InlineMessage), findsNothing);
    expect(find.textContaining('up to 30 more days'), findsOneWidget);
  });

  testWidgets('a plan that cannot be read is said as a condition', (
    tester,
  ) async {
    await open(
      tester,
      () => throw const TrpcFailure('INTERNAL_SERVER_ERROR', 500, 'x'),
      language: AppLanguage.english,
    );
    expect(
      find.textContaining('If you subscribed through Google Play'),
      findsOneWidget,
    );
  });

  test('both languages say how long the backup copies stay', () {
    for (final language in ['ar', 'en']) {
      final words = jsonDecode(
        File('lib/src/l10n/app_$language.arb').readAsStringSync(),
      );
      expect((words as Map)['deleteAccountBody'], contains('30'));
    }
  });

  testWidgets(
    'accepts trailing punctuation like the server and rejects zero-width spaces',
    (tester) async {
      await open(
        tester,
        () => {'plan': 'free', 'role': 'user', 'chargingStore': null},
        language: AppLanguage.english,
      );

      final fields = find.descendant(
        of: find.byType(DeleteAccountSheet),
        matching: find.byType(TextField),
      );
      expect(fields, findsNWidgets(2));
      // Supply a non-empty password so only the confirmation phrase gates submit.
      await tester.enterText(fields.at(1), 'secret123');
      await tester.pump();

      SmartSpendButton confirmButton() => tester
          .widgetList<SmartSpendButton>(
            find.descendant(
              of: find.byType(DeleteAccountSheet),
              matching: find.byType(SmartSpendButton),
            ),
          )
          .firstWhere((b) => b.variant == ButtonVariant.destructive);

      for (final accepted in [
        'احذف حسابي',
        'احذف حسابي!',
        'delete my account.',
        '  إحـذف   حسابي  ',
      ]) {
        await tester.enterText(fields.at(0), accepted);
        await tester.pump();
        expect(
          confirmButton().onPressed,
          isNotNull,
          reason: '"$accepted" should enable confirmation',
        );
      }

      for (final rejected in ['delete\u200B my account', 'احذف', '']) {
        await tester.enterText(fields.at(0), rejected);
        await tester.pump();
        expect(
          confirmButton().onPressed,
          isNull,
          reason: '"$rejected" should not enable confirmation',
        );
      }
    },
  );
}
