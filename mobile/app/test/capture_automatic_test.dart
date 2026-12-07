import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/features/ledger/taxonomy_catalog.dart';

import 'support/test_app.dart';

FakeApi _api() {
  var answered = false;
  return FakeApi()
    ..answer('localAuth.me', (_) => phoneUser())
    ..answer(
      'capture.status',
      (_) => {
        'enabled': true,
        'mode': 'automatic',
        'questionsEnabled': true,
        'consent': {'capture': true, 'aiReading': true},
        'consentTextVersion': '2026-11-04',
      },
    )
    ..answer(
      'capture.activity',
      (_) => [
        {
          'key': 'event:3',
          'state': 'recorded',
          'eventId': 3,
          'expenseId': 12,
          'amountEgp': 100.25,
          'canUndo': true,
          'title': 'إرسال إلى Sara · CIB',
          'needsPurpose': true,
        },
      ],
    )
    ..answer(
      'capture.nextQuestion',
      (_) => answered
          ? null
          : {
              'questionId': 7,
              'expenseId': 12,
              'title': 'Synthetic payment',
              'amountEgp': 100.25,
              'feeEgp': 0,
              'direction': 'out',
              'categories': [
                {
                  'id': 'food',
                  'name': 'أكل وشرب',
                  'subcategories': [
                    {'id': 'general_food', 'name': 'عام'},
                  ],
                },
              ],
            },
    )
    ..answer('capture.answerQuestion', (_) {
      answered = true;
      return {'result': 'skipped', 'expenseId': 12};
    })
    ..answer(
      'expense.getById',
      (_) => {
        'id': 12,
        'amount': '100.25',
        'type': 'expense',
        'category': 'تحويل',
        'subCategory': 'تحويل بنكي',
        'description': 'إرسال إلى Sara · CIB',
        'source': 'sms',
        'needsPurpose': true,
        'parsedMetadata': {
          'financial': {
            'version': 1,
            'kind': 'personal_transfer',
            'movement': 'out',
            'excluded': false,
          },
        },
        'date': DateTime.now().toUtc().toIso8601String(),
      },
    )
    ..answer('expense.update', (_) => {'success': true})
    ..answer('expense.list', (_) => {'items': <Object?>[], 'total': 0})
    ..answer(
      'expense.getMonthSummary',
      (_) => {'totalIncome': 0, 'totalExpense': 100.25, 'count': 1},
    );
}

const _taxonomy = [
  TaxonomyPurpose(
    id: 'groceries',
    name: 'بقالة وتموين',
    group: 'spending',
    kinds: ['spending', 'refund'],
    subs: [(id: 'bakery', name: 'عيش ومخبوزات'), (id: 'other', name: 'أخرى')],
  ),
];

void main() {
  accountQuestionTests();

  testWidgets(
    'lists saved bank payments without opening anything, and marks the one with no category',
    (tester) async {
      final api = _api();
      final app = TestApp(token: 'synthetic-session', api: api);
      await app.pump(tester);

      expect(find.text('إرسال إلى Sara · CIB'), findsOneWidget);
      expect(find.text('حدد التصنيف'), findsOneWidget);
      expect(find.textContaining('عملية واحدة محتاجة تصنيف'), findsOneWidget);
      expect(find.textContaining('100.25'), findsWidgets);
      // No question is fetched or shown on its own, and nothing is saved.
      expect(api.paths, isNot(contains('capture.nextQuestion')));
      expect(api.paths, isNot(contains('expense.create')));
      expect(api.paths, isNot(contains('expense.update')));
    },
  );

  testWidgets(
    'opens the payment on a tap and saves its category with the subcategory',
    (tester) async {
      final api = _api();
      final app = TestApp(
        token: 'synthetic-session',
        api: api,
        overrides: [
          taxonomyCatalogProvider.overrideWith((ref) async => _taxonomy),
        ],
      );
      await app.pump(tester);

      await tester.tap(find.text('إرسال إلى Sara · CIB'));
      await tester.pumpAndSettle();
      expect(find.text('الفلوس دي كانت في إيه؟'), findsOneWidget);

      await tester.tap(find.text('بقالة وتموين'));
      await tester.pumpAndSettle();
      // Opening a category saves nothing yet: the subcategory is the choice.
      expect(api.paths, isNot(contains('expense.update')));
      await tester.tap(find.text('عيش ومخبوزات'));
      await tester.pumpAndSettle();

      expect(api.lastInput('expense.update'), {
        'id': 12,
        'purpose': {'category': 'groceries', 'sub': 'bakery'},
      });
    },
  );

  testWidgets('undo is not offered offline, at large text scale', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(360, 800);
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    final app = TestApp(token: 'synthetic-session', api: _api());
    await app.pump(tester);
    app.container.read(networkStatusProvider.notifier).unreachable();
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('تراجع'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('تراجع'), warnIfMissed: false);
    await tester.pumpAndSettle();
    expect(app.api.paths, isNot(contains('capture.answer')));
  });
}

FakeApi _detailApi(Map<String, Object?> flags) => _api()
  ..answer(
    'expense.getById',
    (_) => {
      'id': 12,
      'amount': '100.25',
      'type': 'expense',
      'category': 'تحويل',
      'subCategory': 'تحويل بنكي',
      'description': 'إرسال إلى Sara · CIB',
      'source': 'sms',
      ...flags,
      'parsedMetadata': {
        'financial': {
          'version': 1,
          'kind': 'personal_transfer',
          'movement': 'out',
          'excluded': false,
        },
      },
      'date': DateTime.now().toUtc().toIso8601String(),
    },
  )
  ..answer(
    'wallet.getWallets',
    (_) => [
      {
        'id': 4,
        'name': 'CIB Visa',
        'provider': 'Visa',
        'lastFourDigits': '1234',
      },
      {'id': 5, 'name': 'NBE', 'provider': 'Visa', 'lastFourDigits': '1234'},
    ],
  )
  ..answer('capture.answerOwnPair', (_) => {'result': 'own'})
  ..answer(
    'capture.answerSamePayment',
    (_) => {'result': 'merged', 'keptId': 12},
  );

void accountQuestionTests() {
  testWidgets(
    'asks which account inside the transaction and saves the one picked',
    (tester) async {
      final api = _detailApi({'needsWallet': true});
      await TestApp(token: 'synthetic-session', api: api).pump(tester);
      await tester.tap(find.text('إرسال إلى Sara · CIB'));
      await tester.pumpAndSettle();
      expect(find.text('العملية دي كانت من أنهي حساب؟'), findsOneWidget);
      await tester.tap(find.textContaining('NBE'));
      await tester.pumpAndSettle();
      expect(api.lastInput('expense.update'), {'id': 12, 'walletId': 5});
    },
  );

  testWidgets('asks whether a bank message repeats a typed payment', (
    tester,
  ) async {
    final api = _detailApi({'needsSameCheck': true});
    await TestApp(token: 'synthetic-session', api: api).pump(tester);
    await tester.tap(find.text('إرسال إلى Sara · CIB'));
    await tester.pumpAndSettle();
    expect(find.text('دي نفس العملية اللي سجلتها بإيدك؟'), findsOneWidget);
    await tester.ensureVisible(find.text('آه، نفس العملية'));
    await tester.tap(find.text('آه، نفس العملية'));
    await tester.pumpAndSettle();
    expect(api.lastInput('capture.answerSamePayment'), {
      'expenseId': 12,
      'same': true,
    });
  });

  testWidgets('asks once whether it was a move between own accounts', (
    tester,
  ) async {
    final api = _detailApi({'needsOwnPair': true});
    await TestApp(token: 'synthetic-session', api: api).pump(tester);
    await tester.tap(find.text('إرسال إلى Sara · CIB'));
    await tester.pumpAndSettle();
    expect(find.text('ده تحويل بين حساباتك؟'), findsOneWidget);
    await tester.ensureVisible(find.text('آه، بين حساباتي'));
    await tester.tap(find.text('آه، بين حساباتي'));
    await tester.pumpAndSettle();
    expect(api.lastInput('capture.answerOwnPair'), {
      'expenseId': 12,
      'own': true,
    });
  });
}
