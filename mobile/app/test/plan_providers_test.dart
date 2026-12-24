import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:in_app_purchase/in_app_purchase.dart' show ProductDetails;
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/core/providers.dart';
import 'package:smartspend_app/src/features/auth/auth_api.dart';
import 'package:smartspend_app/src/features/auth/session_controller.dart';
import 'package:smartspend_app/src/features/infrastructure/data_stored_screen.dart';
import 'package:smartspend_app/src/features/infrastructure/terms_screen.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/plans/plan_models.dart';
import 'package:smartspend_app/src/features/plans/plan_providers.dart';
import 'package:smartspend_app/src/features/plans/plan_screen.dart';
import 'package:smartspend_app/src/features/plans/store_purchases.dart';
import 'package:smartspend_app/src/routing/app_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/test_app.dart';

void main() {
  test('the upgrade sheet lists Pro as the server words it', () {
    final catalog = {
      'pro': [
        for (final (key, value) in [
          ('daily_entries', '100 a day, about 304 a month'),
          ('voice', '30 minutes a month'),
          ('chat', false),
          ('receipts', true),
          ('goals', 'No limit'),
          ('no_ads', true),
        ])
          PlanCatalogItem(key: key, label: key, value: value),
      ],
    };
    expect(proHighlights(catalog, UpgradeLimitReason.voiceSeconds), [
      'voice: 30 minutes a month',
      'daily_entries: 100 a day, about 304 a month',
      'receipts',
      'no_ads',
    ]);
    expect(proHighlights(const {}, UpgradeLimitReason.general), isEmpty);
  });

  testWidgets('reads user plan and resolves isPro correctly', (tester) async {
    final api = FakeApi();
    api.answer(
      'pro.myPlan',
      (_) => {
        'plan': 'pro',
        'role': 'user',
        'features': {'receipts': true, 'business': true, 'ads': false},
      },
    );

    final app = TestApp(token: 'token-pro', api: api);
    await app.pump(tester);

    final plan = await app.container.read(userPlanProvider.future);
    expect(plan.plan, 'pro');
    expect(plan.isPro, true);
    expect(plan.receiptsEnabled, true);
    expect(app.container.read(isProUserProvider), true);
  });

  testWidgets('free user is not pro and has free features', (tester) async {
    final api = FakeApi();
    api.answer(
      'pro.myPlan',
      (_) => {
        'plan': 'free',
        'role': 'user',
        'features': {'receipts': false, 'business': false, 'ads': true},
      },
    );

    final app = TestApp(token: 'token-free', api: api);
    await app.pump(tester);

    final plan = await app.container.read(userPlanProvider.future);
    expect(plan.plan, 'free');
    expect(plan.isPro, false);
    expect(plan.receiptsEnabled, false);
    expect(app.container.read(isProUserProvider), false);
  });

  testWidgets('reads planCatalog correctly', (tester) async {
    final api = FakeApi();
    api.answer(
      'pro.planCatalog',
      (_) => {
        'pro': [
          {'key': 'voice', 'label': 'التسجيل الصوتي', 'value': 'بدون حد'},
          {'key': 'receipts', 'label': 'تصوير الفواتير', 'value': true},
        ],
      },
    );

    final app = TestApp(token: 'token', api: api);
    await app.pump(tester);

    final catalog = await app.container.read(planCatalogProvider.future);
    expect(catalog.containsKey('pro'), true);
    expect(catalog['pro']!.first.label, 'التسجيل الصوتي');
    expect(catalog['pro']!.first.value, 'بدون حد');
  });

  testWidgets('ultra user resolves isPro and isUltra', (tester) async {
    final api = FakeApi();
    api.answer(
      'pro.myPlan',
      (_) => {
        'plan': 'ultra',
        'role': 'user',
        'features': {
          'receipts': true,
          'business': true,
          'proReport': true,
          'goalAnalysis': true,
          'ads': false,
        },
      },
    );

    final app = TestApp(token: 'token-ultra', api: api);
    await app.pump(tester);

    final plan = await app.container.read(userPlanProvider.future);
    expect(plan.plan, 'ultra');
    expect(plan.isPro, true);
    expect(plan.isUltra, true);
    expect(plan.adsEnabled, false);
  });

  testWidgets('free user obeys admin-configured limits and feature switches', (
    tester,
  ) async {
    final api = FakeApi();
    api.answer(
      'pro.myPlan',
      (_) => {
        'plan': 'free',
        'role': 'user',
        'features': {
          'receipts': true,
          'business': false,
          'goalAnalysis': true,
          'ads': false,
        },
        'limits': {
          'goalsActiveLimit': 5,
          'commitmentsActiveLimit': 10,
          'offlineLimit': 15,
        },
      },
    );

    final app = TestApp(token: 'token-trial', api: api);
    await app.pump(tester);

    final plan = await app.container.read(userPlanProvider.future);
    expect(plan.isPro, false);
    expect(plan.receiptsEnabled, true);
    expect(plan.goalAnalysisEnabled, true);
    expect(plan.adsEnabled, false);
    expect(plan.goalsActiveLimit, 5);
    expect(plan.commitmentsActiveLimit, 10);
    expect(plan.offlineLimit, 15);
  });

  testWidgets(
    'PlanScreen renders store-only billing without Paymob and shows dynamic catalog',
    (tester) async {
      final api = FakeApi();
      api.answer('localAuth.me', (_) => phoneUser());
      api.answer(
        'pro.myPlan',
        (_) => {
          'plan': 'free',
          'role': 'user',
          'features': {'receipts': false, 'ads': true},
        },
      );
      api.answer(
        'pro.planCatalog',
        (_) => {
          'pro': [
            {
              'key': 'daily_entries',
              'label': 'تسجيل ذكي بالكلام',
              'value': '100 في اليوم',
            },
            {'key': 'no_ads', 'label': 'بدون إعلانات', 'value': true},
          ],
        },
      );
      api.answer(
        'pro.storeBilling',
        (_) => {
          'googlePlay': false,
          'appStore': false,
          'productIds': ['pro_monthly', 'pro_yearly', 'ultra_monthly'],
          'accountToken': '00000000-0000-4000-8000-000000000000',
        },
      );

      final app = TestApp(token: 'token-plan-screen', api: api);
      await app.pump(tester);

      app.container.read(routerProvider).go(PlanScreen.path);
      await tester.pumpAndSettle();

      expect(find.text('تسجيل ذكي بالكلام: 100 في اليوم'), findsOneWidget);
      expect(find.text('بدون إعلانات'), findsOneWidget);
      expect(find.textContaining('Paymob'), findsNothing);
    },
  );

  group('a plan the server does not answer about', () {
    testWidgets('a paying person is Pro again once the server is back', (
      tester,
    ) async {
      var down = true;
      final api = FakeApi();
      api.answer('localAuth.me', (_) => phoneUser());
      api.answer('pro.myPlan', (_) {
        if (down) throw const TrpcFailure('INTERNAL_SERVER_ERROR', 500, 'down');
        return {'plan': 'pro', 'role': 'user'};
      });
      final app = TestApp(token: 'token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(PlanScreen.path);
      await tester.pumpAndSettle();

      expect(find.byType(ErrorState), findsOneWidget);
      expect(find.text('إنت على الباقة المجانية.'), findsNothing);
      expect(app.container.read(offersProProvider), false);

      down = false;
      await tester.pump(const Duration(seconds: 41));
      await tester.pumpAndSettle();

      expect(find.text('إنت معاك كل مميزات Pro.'), findsOneWidget);
      expect(app.container.read(isProUserProvider), true);
    });

    testWidgets('the last plan it gave is kept, said to be unconfirmed, and '
        'never another account\'s', (tester) async {
      Future<TestApp> start(MemoryLedgerStore store) async {
        final api = FakeApi();
        api.answer('localAuth.me', (_) => phoneUser());
        api.answer(
          'pro.myPlan',
          (_) => throw const TrpcFailure('INTERNAL_SERVER_ERROR', 500, 'down'),
        );
        final app = TestApp(token: 'token', api: api, ledgerStore: store);
        await app.pump(tester);
        app.container.read(routerProvider).go(PlanScreen.path);
        await tester.pumpAndSettle();
        return app;
      }

      const plan = {
        'plan': 'pro',
        'role': 'user',
        'features': {'ads': false},
      };
      final app = await start(
        MemoryLedgerStore()
          ..ledger = const StoredLedger(accountKey: 'phone:42', plan: plan),
      );
      expect(find.text('إنت معاك كل مميزات Pro.'), findsOneWidget);
      expect(find.textContaining('مش قادرين نتأكد من باقتك'), findsOneWidget);
      expect(app.container.read(userPlanProvider).value?.adsEnabled, false);

      await tester.pumpWidget(const SizedBox());
      await start(
        MemoryLedgerStore()
          ..ledger = const StoredLedger(accountKey: 'phone:7', plan: plan),
      );
      expect(find.text('إنت معاك كل مميزات Pro.'), findsNothing);
    });

    testWidgets('an answer is kept on the phone for the next time', (
      tester,
    ) async {
      final api = FakeApi();
      api.answer('localAuth.me', (_) => phoneUser());
      api.answer('pro.myPlan', (_) => {'plan': 'ultra', 'role': 'user'});
      final app = TestApp(token: 'token', api: api);
      await app.pump(tester);
      await app.container.read(userPlanProvider.future);
      await tester.pumpAndSettle();
      final kept = StoredLedger.fromJson(
        jsonDecode(jsonEncode((await app.ledgerStore.read()).toJson()))
            as Map<String, Object?>,
      );
      expect(kept.plan?['plan'], 'ultra');
    });
  });

  testWidgets('the second account on a phone has its own plan and asks its own '
      'mark', (tester) async {
    var who = 'A';
    final api = FakeApi();
    api.answer('localAuth.me', (_) => phoneUser());
    api.answer(
      'pro.myPlan',
      (_) => {'plan': who == 'A' ? 'pro' : 'free', 'role': 'user'},
    );
    api.answer('pro.storeBilling', (_) => {'accountToken': 'mark-of-$who'});
    final app = TestApp(token: 'token-a', api: api);
    await app.pump(tester);
    expect((await app.container.read(userPlanProvider.future)).plan, 'pro');

    await app.container.read(sessionProvider.notifier).signOut();
    await tester.pumpAndSettle();
    who = 'B';
    await app.container
        .read(sessionProvider.notifier)
        .signIn(
          const SignedInAnswer(
            token: 'token-b',
            user: AppUser(id: 2, kind: AccountKind.phone, name: 'B'),
          ),
        );
    await tester.pumpAndSettle();

    expect((await app.container.read(userPlanProvider.future)).plan, 'free');
    final mark = await StoreBilling.ask(app.container.read(trpcClientProvider));
    expect(mark.accountToken, 'mark-of-B');
    expect(
      api.calls.lastWhere((call) => call.path == 'pro.storeBilling').token,
      'token-b',
    );
  });

  group('the paywall', () {
    ProductDetails product(String id, String price) => ProductDetails(
      id: id,
      title: '',
      description: '',
      price: price,
      rawPrice: 1,
      currencyCode: 'EGP',
    );

    Future<_Store> open(WidgetTester tester, AppLanguage language) async {
      final api = FakeApi();
      api.answer('localAuth.me', (_) => phoneUser());
      api.answer('pro.myPlan', (_) => {'plan': 'free', 'role': 'user'});
      api.answer(
        'pro.planCatalog',
        (_) => {
          'pro': [
            {'key': 'receipts', 'label': 'PRO-RECEIPTS', 'value': true},
          ],
          'ultra': [
            {'key': 'voice', 'label': 'ULTRA-VOICE', 'value': '99'},
            {'key': 'x', 'label': 'NOT-IN-ULTRA', 'value': false},
          ],
        },
      );
      api.answer(
        'pro.storeBilling',
        (_) => {
          'googlePlay': true,
          'appStore': true,
          'productIds': ['pro_monthly', 'pro_yearly', 'ultra_monthly'],
          'accountToken': 'mark',
        },
      );
      final store = _Store([
        product('pro_monthly', 'EGP 99'),
        product('pro_yearly', 'EGP 990'),
        product('ultra_monthly', 'EGP 199'),
        product('something_new', 'EGP 1'),
      ]);
      final app = TestApp(token: 'token', api: api, purchases: store);
      app.preferences.preferences = DevicePreferences(language: language);
      await app.pump(tester);
      app.container.read(routerProvider).go(PlanScreen.path);
      await tester.pumpAndSettle();
      return store;
    }

    for (final (language, texts, links) in [
      (
        AppLanguage.arabic,
        [
          'EGP 99 كل شهر',
          'EGP 990 كل سنة',
          'EGP 199 كل شهر',
          'بيتجدد لوحده كل سنة',
          'اشتراكاتك في Google Play',
        ],
        ['شروط الخدمة', 'البيانات والخصوصية'],
      ),
      (
        AppLanguage.english,
        [
          'EGP 99 every month',
          'EGP 990 every year',
          'EGP 199 every month',
          'renews by itself every year',
          'your Google Play subscriptions',
        ],
        ['Terms of Service', 'Data & Privacy'],
      ),
    ]) {
      testWidgets('says the price, the period, the renewal and what it gives, '
          'in ${language.name}', (tester) async {
        await open(tester, language);
        for (final text in texts) {
          expect(find.textContaining(text), findsWidgets, reason: text);
        }
        expect(find.textContaining('ULTRA-VOICE: 99'), findsOneWidget);
        expect(find.textContaining('NOT-IN-ULTRA'), findsNothing);
        expect(find.textContaining('EGP 1 '), findsNothing);
        for (final (link, screen) in [
          (links[0], TermsScreen),
          (links[1], DataStoredScreen),
        ]) {
          await tester.ensureVisible(find.widgetWithText(TextButton, link));
          await tester.tap(find.widgetWithText(TextButton, link));
          await tester.pumpAndSettle();
          expect(find.byType(screen), findsOneWidget);
          await tester.tap(find.byType(BackButton));
          await tester.pumpAndSettle();
        }
      });
    }

    for (final (outcome, text) in [
      (PurchaseOutcome.confirming, 'confirming it now'),
      (PurchaseOutcome.pending, 'still being reviewed'),
      (PurchaseOutcome.anotherAccount, 'another SmartSpend account'),
      (PurchaseOutcome.failed, 'did not go through'),
    ]) {
      testWidgets('tells ${outcome.name} for what it is', (tester) async {
        final store = await open(tester, AppLanguage.english);
        store.outcome = outcome;
        final buy = find.widgetWithText(SmartSpendButton, 'Get Ultra');
        await tester.ensureVisible(buy);
        await tester.tap(buy);
        await tester.pumpAndSettle();
        expect(find.textContaining(text), findsOneWidget);
        expect(store.bought, ['ultra_monthly']);
        expect(tester.widget<SmartSpendButton>(buy).busy, false);
      });
    }
  });
}

final class _Store extends NoStorePurchases {
  _Store(this.sells);

  final List<ProductDetails> sells;
  final bought = <String>[];
  PurchaseOutcome outcome = PurchaseOutcome.failed;

  @override
  Future<List<ProductDetails>> products(List<String> ids) async => sells;

  @override
  Future<PurchaseOutcome> buy(ProductDetails product) async {
    bought.add(product.id);
    return outcome;
  }
}
