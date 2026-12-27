import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/capture/capture_activity_providers.dart';
import 'package:smartspend_app/src/features/capture/capture_review_screen.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/features/ledger/taxonomy_catalog.dart';
import 'package:smartspend_app/src/routing/app_router.dart';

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
      (_) => sampleLedgerEntry(
        id: 12,
        amount: '100.25',
        category: 'تحويل',
        subCategory: 'تحويل بنكي',
        description: 'إرسال إلى Sara · CIB',
        source: 'sms',
        movementKind: 'personal_transfer',
        movement: 'out',
        date: DateTime.now().toUtc().toIso8601String(),
      )..['needsPurpose'] = true,
    )
    ..answer('expense.update', (_) => {'success': true})
    ..answer(
      'expense.list',
      (_) => {'items': <Object?>[], 'nextCursor': null, 'total': 0},
    )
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

/// The bank messages' full list: on its own page since the record tab only shows a short notice per new message.
Future<void> _openBankMessages(TestApp app, WidgetTester tester) async {
  app.container.read(routerProvider).go(CaptureReviewScreen.path);
  await tester.pumpAndSettle();
}

void main() {
  accountQuestionTests();
  noticeTests();

  testWidgets(
    'lists saved bank payments without opening anything, and marks the one with no category',
    (tester) async {
      final api = _api();
      final app = TestApp(token: 'synthetic-session', api: api);
      await app.pump(tester);
      await _openBankMessages(app, tester);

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

  testWidgets('a message that could not be read says who sent it and when', (
    tester,
  ) async {
    final app = TestApp(
      token: 'synthetic-session',
      api: _api()
        ..answer(
          'capture.activity',
          (_) => [
            {
              'key': 'job:9',
              'state': 'failed',
              'amountEgp': null,
              'reason': 'expired',
              'source': 'cib',
              'sourceName': {'ar': 'البنك التجاري الدولي', 'en': 'CIB'},
              'at': '2026-12-20T10:15:00.000Z',
            },
          ],
        ),
    );
    await app.pump(tester);
    await _openBankMessages(app, tester);

    expect(find.textContaining('ماقدرناش نقراها'), findsOneWidget);
    expect(find.textContaining('البنك التجاري الدولي'), findsOneWidget);
    expect(find.textContaining(':15'), findsOneWidget);
  });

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
      await _openBankMessages(app, tester);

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
    await _openBankMessages(app, tester);
    app.container.read(networkStatusProvider.notifier).unreachable();
    await tester.pumpAndSettle();
    final menuButton = find.byKey(const ValueKey('capture-row-actions-3'));
    await tester.ensureVisible(menuButton);
    await tester.pumpAndSettle();
    await tester.tap(menuButton, warnIfMissed: false);
    await tester.pumpAndSettle();
    expect(find.text('تراجع عن التسجيل'), findsNothing);
    expect(app.api.paths, isNot(contains('capture.answer')));
  });
}

void noticeTests() {
  const sara = {
    'key': 'event:3',
    'state': 'recorded',
    'eventId': 3,
    'expenseId': 12,
    'amountEgp': 100.25,
    'canUndo': true,
    'title': 'إرسال إلى Sara · CIB',
    'needsPurpose': true,
  };

  testWidgets(
    'the record tab lists no bank messages; a new one shows a short notice that opens it',
    (tester) async {
      var items = <Map<String, Object?>>[];
      final api = _api()..answer('capture.activity', (_) => items);
      final app = TestApp(
        token: 'synthetic-session',
        api: api,
        overrides: [
          taxonomyCatalogProvider.overrideWith((ref) async => _taxonomy),
        ],
      );
      await app.pump(tester);
      expect(find.text('رسايل البنك'), findsNothing);

      items = [sara];
      app.container.invalidate(captureActivityProvider);
      await tester.pump();
      await tester.pumpAndSettle();
      expect(find.textContaining('اتسجلت من رسالة البنك'), findsOneWidget);
      expect(find.textContaining('محتاجة منك اختيار واحد'), findsOneWidget);

      // It still needs its purpose, so the notice opens the transaction, where it is asked.
      await tester.tap(find.text('افتح'));
      await tester.pumpAndSettle();
      expect(find.text('الفلوس دي كانت في إيه؟'), findsOneWidget);
    },
  );

  testWidgets('a message already known when the app opens shows no notice', (
    tester,
  ) async {
    final app = TestApp(
      token: 'synthetic-session',
      api: _api()..answer('capture.activity', (_) => [sara]),
    );
    await app.pump(tester);
    expect(find.textContaining('اتسجلت من رسالة البنك'), findsNothing);
  });

  testWidgets('one line stays while the newest message could not be read', (
    tester,
  ) async {
    final app = TestApp(
      token: 'synthetic-session',
      api: _api()
        ..answer(
          'capture.activity',
          (_) => [
            {
              'key': 'job:9',
              'state': 'failed',
              'amountEgp': null,
              'reason': 'unreadable',
            },
          ],
        ),
    );
    await app.pump(tester);
    expect(find.textContaining('ماقدرناش نقراها'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('capture-problem-line')));
    await tester.pumpAndSettle();
    expect(find.text('رسايل البنك'), findsWidgets);
  });
}

FakeApi _detailApi(Map<String, Object?> flags) => _api()
  ..answer(
    'expense.getById',
    (_) => {
      ...sampleLedgerEntry(
        id: 12,
        amount: '100.25',
        category: 'تحويل',
        subCategory: 'تحويل بنكي',
        description: 'إرسال إلى Sara · CIB',
        source: 'sms',
        movementKind: 'personal_transfer',
        movement: 'out',
        date: DateTime.now().toUtc().toIso8601String(),
      ),
      ...flags,
    },
  )
  ..answer(
    'wallet.getWallets',
    (_) => [
      sampleWallet(
        id: 4,
        name: 'CIB Visa',
        provider: 'Visa',
        balance: '5000.00',
        lastFourDigits: '1234',
      ),
      sampleWallet(
        id: 5,
        name: 'NBE',
        provider: 'Visa',
        balance: '2000.00',
        lastFourDigits: '1234',
      ),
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
      final app = TestApp(token: 'synthetic-session', api: api);
      await app.pump(tester);
      await _openBankMessages(app, tester);
      await tester.tap(find.text('إرسال إلى Sara · CIB'));
      await tester.pumpAndSettle();
      expect(find.text('العملية دي كانت من أنهي حساب؟'), findsOneWidget);
      await tester.tap(find.textContaining('NBE'));
      await tester.pumpAndSettle();
      expect(api.lastInput('expense.update'), {'id': 12, 'walletId': 5});
    },
  );

  testWidgets(
    'a card that is none of the person\'s accounts is ignored from the question, and its payment goes',
    (tester) async {
      final api = _detailApi({'needsWallet': true})
        ..answer(
          'capture.ignoreTarget',
          (_) => {
            'walletId': null,
            'walletName': null,
            'sourceSlug': 'cib',
            'sender': null,
            'digits': ['9876'],
            'mark': null,
            'wholeSender': false,
            'past': {'count': 1, 'moneyOut': '100.25', 'moneyIn': '0.00'},
          },
        )
        ..answer(
          'capture.ignoreAccount',
          (_) => {'added': 1, 'removed': 1, 'walletRemoved': false},
        );
      final app = TestApp(token: 'synthetic-session', api: api);
      await app.pump(tester);
      await _openBankMessages(app, tester);
      await tester.tap(find.text('إرسال إلى Sara · CIB'));
      await tester.pumpAndSettle();
      final notMine = find.byKey(const ValueKey('pick-wallet-not-mine'));
      await tester.ensureVisible(notMine);
      await tester.pumpAndSettle();
      await tester.tap(notMine);
      await tester.pumpAndSettle();
      expect(api.lastInput('capture.ignoreTarget'), {'expenseId': 12});
      // No account of the person's holds it: only its payments go.
      expect(find.text('امسحها'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('not-mine-remove')));
      await tester.pumpAndSettle();
      expect(api.lastInput('capture.ignoreAccount'), {
        'expenseId': 12,
        'removePast': true,
      });
      expect(find.text('اتجاهلناه ومسحنا عملية واحدة.'), findsOneWidget);
      expect(find.text('العملية دي كانت من أنهي حساب؟'), findsNothing);
    },
  );

  testWidgets('asks whether a bank message repeats a typed payment', (
    tester,
  ) async {
    final api = _detailApi({'needsSameCheck': true});
    final app = TestApp(token: 'synthetic-session', api: api);
    await app.pump(tester);
    await _openBankMessages(app, tester);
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
    final app = TestApp(token: 'synthetic-session', api: api);
    await app.pump(tester);
    await _openBankMessages(app, tester);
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
