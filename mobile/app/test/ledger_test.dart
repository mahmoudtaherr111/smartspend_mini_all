import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_app/src/features/ledger/ledger_api.dart';
import 'package:smartspend_app/src/features/ledger/ledger_models.dart';
import 'package:smartspend_app/src/features/ledger/record_flow.dart';
import 'package:smartspend_app/src/features/ledger/taxonomy_catalog.dart';
import 'package:smartspend_app/src/features/ledger/transactions_screen.dart';
import 'package:smartspend_app/src/routing/app_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/test_app.dart';

final _now = DateTime(2026, 10, 19, 14, 30);

/// A row of `expenses` as `expense.list` returns it: MySQL decimals arrive as strings.
Map<String, Object?> _entry(
  int id,
  String amount,
  String category, {
  String type = 'expense',
  String? description,
  String? subCategory,
  DateTime? date,
}) => sampleLedgerEntry(
  id: id,
  amount: amount,
  category: category,
  type: type,
  subCategory: subCategory,
  description: description,
  date: (date ?? _now.subtract(const Duration(hours: 2)))
      .toUtc()
      .toIso8601String(),
);

/// What `ai.parseExpense` answers.
Map<String, Object?> _parsed(
  String decision,
  List<Map<String, Object?>> items, {
  String text = 'غدا 100',
  String? question,
  int? clarificationId,
}) => {
  'text': text,
  'decision': decision,
  'items': items,
  'clarificationQuestion': question,
  'clarificationId': clarificationId,
  'classificationLogId': 901,
};

Map<String, Object?> _item(num amount, String category, {String? sub}) => {
  'amount': amount,
  'type': 'expense',
  'category': category,
  'subCategory': sub ?? 'عام',
  'description': category,
  'currency': 'EGP',
};

Future<TestApp> _signedIn(WidgetTester tester, FakeApi api) async {
  api.answer('localAuth.me', (_) => phoneUser());
  final app = TestApp(token: 'session-token', api: api);
  await app.pump(tester);
  return app;
}

/// Signed in with the server's category catalog, as the review card's correction sheet reads it.
Future<TestApp> _signedInWithCatalog(WidgetTester tester, FakeApi api) async {
  api.answer('localAuth.me', (_) => phoneUser());
  final app = TestApp(
    token: 'session-token',
    api: api,
    overrides: [
      taxonomyCatalogProvider.overrideWith(
        (ref) async => const [
          TaxonomyPurpose(
            id: 'transport',
            name: 'مواصلات',
            group: 'spending',
            kinds: ['spending'],
            subs: [
              (id: 'ride_apps', name: 'أوبر وتاكسي'),
              (id: 'other', name: 'أخرى'),
            ],
          ),
          TaxonomyPurpose(
            id: 'dining',
            name: 'أكل برّه',
            group: 'spending',
            kinds: ['spending'],
            subs: [
              (id: 'restaurant', name: 'مطاعم'),
              (id: 'other', name: 'أخرى'),
            ],
          ),
        ],
      ),
    ],
  );
  await app.pump(tester);
  return app;
}

Future<void> _send(WidgetTester tester, String sentence) async {
  await tester.enterText(find.byType(TextField), sentence);
  await tester.tap(find.byTooltip('ابعت'));
  await tester.pumpAndSettle();
}

void main() {
  group('the month', () {
    test('runs from the 1st without a payday', () {
      expect(currentMonthKey(_now), '2026-10');
      expect(currentMonthKey(_now, salaryDay: 1), '2026-10');
    });

    test('before payday, today belongs to last month\'s cycle', () {
      expect(currentMonthKey(_now, salaryDay: 25), '2026-09');
      expect(currentMonthKey(_now, salaryDay: 19), '2026-10');
      expect(currentMonthKey(DateTime(2026, 1, 3), salaryDay: 5), '2025-12');
    });

    test('a payday past the month\'s last day falls on that last day', () {
      expect(currentMonthKey(DateTime(2026, 2, 28), salaryDay: 31), '2026-02');
    });
  });

  group('reading the API', () {
    test('amounts arrive as numbers or as decimal strings', () {
      expect(readAmount('185.00'), 185);
      expect(readAmount(96), 96);
      expect(readAmount(null), isNull);
    });

    test('a refund keeps its direction, and a named person saves without requiring a relationship', () {
      final refund = ParsedItem.fromJson({
        'amount': 600,
        'type': 'expense',
        'category': 'سفر',
        'direction': 'incoming',
        'person_mentioned': 'أحمد',
      });
      expect(refund.directionToSave, 'incoming');
      expect(refund.personToSave, {'personName': 'أحمد'});
      final withRelation = ParsedItem.fromJson({
        'amount': 680,
        'type': 'transfer',
        'category': 'تحويل',
        'subCategory': 'دين/سلفة',
        'direction': 'outgoing',
        'person_mentioned': 'أحمد',
        'person_relationship': 'صديق',
      });
      expect(withRelation.personToSave, {
        'personName': 'أحمد',
        'personRelationship': 'صديق',
      });
      final withContactId = ParsedItem.fromJson({
        'amount': 680,
        'type': 'transfer',
        'category': 'تحويل',
        'subCategory': 'دين/سلفة',
        'direction': 'outgoing',
        'contactId': 12,
        'person_mentioned': 'أحمد',
      });
      expect(withContactId.contactId, 12);
      expect(withContactId.personToSave, isEmpty);
      expect(
        ParsedItem.fromJson({
          'amount': 1,
          'type': 'transfer',
          'category': 'تحويل',
          'direction': 'sideways',
        }).directionToSave,
        isNull,
      );
    });

    test('a saved purpose survives the cache without changing its accounting category', () {
      final entry = LedgerEntry.fromJson({
        ..._entry(1, '35', 'أكل وشرب', subCategory: 'بقالة'),
        'purposeLabels': {
          'categoryAr': 'بقالة وتموين',
          'subAr': 'سناكس ومشروبات',
          'categoryEn': 'Groceries',
          'subEn': 'Packaged snacks & drinks',
        },
      });
      final cached = LedgerEntry.fromJson(entry.toJson());
      expect(cached.category, 'أكل وشرب');
      expect(cached.titleFor(arabic: false), contains('Packaged snacks'));
      expect(cached.title, contains('سناكس ومشروبات'));
    });
    test('an entry is called by its description, else what it was', () {
      expect(
        LedgerEntry.fromJson(_entry(1, '50', 'أكل وشرب')).title,
        'أكل وشرب',
      );
      expect(
        LedgerEntry.fromJson(
          _entry(2, '50', 'مواصلات', subCategory: 'أوبر/كريم'),
        ).title,
        'أوبر/كريم',
      );
      expect(
        LedgerEntry.fromJson(
          _entry(3, '50', 'أكل وشرب', description: 'Talabat'),
        ).title,
        'Talabat',
      );
    });
  });

  group('saving', () {
    test('one item goes through expense.create, with a request id', () async {
      final api = FakeApi()..answer('expense.create', (_) => {'id': 77});
      final ledger = LedgerApi(
        TrpcClient(baseUri: Uri.parse('http://test'), httpClient: api.client),
      );

      final saved = await ledger.save(
        [ParsedItem.fromJson(_item(185, 'أكل وشرب'))],
        rawText: 'طلبات 185',
        classificationLogId: 901,
      );

      expect(saved.ids, [77]);
      final input = api.lastInput('expense.create')! as Map<String, Object?>;
      expect(input['source'], 'ai_parsed');
      expect(input['rawText'], 'طلبات 185');
      expect(input['classificationLogId'], 901);
      expect((input['clientRequestId']! as String).length, 32);
    });

    test(
      'several go through expense.batchCreate, numbered from one request',
      () async {
        final api = FakeApi()
          ..answer(
            'expense.batchCreate',
            (_) => {
              'ids': [5, 6],
            },
          );
        final ledger = LedgerApi(
          TrpcClient(baseUri: Uri.parse('http://test'), httpClient: api.client),
        );

        final saved = await ledger.save([
          ParsedItem.fromJson(_item(50, 'أكل وشرب')),
          ParsedItem.fromJson(_item(120, 'مواصلات')),
        ], rawText: 'قهوة 50 وأوبر 120');

        expect(saved.ids, [5, 6]);
        final input = api.lastInput('expense.batchCreate')! as List<Object?>;
        final first = (input[0]! as Map)['clientRequestId'] as String;
        final second = (input[1]! as Map)['clientRequestId'] as String;
        expect(first.endsWith(':0'), isTrue);
        expect(second, '${first.substring(0, first.length - 2)}:1');
      },
    );
  });

  group('the record tab', () {
    testWidgets('shows the month and the latest transactions by day', (
      tester,
    ) async {
      await withClock(Clock.fixed(_now), () async {
        final api = FakeApi()
          ..answer(
            'expense.getMonthSummary',
            (_) => {
              'totalIncome': '15000.00',
              'totalExpense': '4250.50',
              'count': 12,
            },
          )
          ..answer(
            'expense.list',
            (_) => {
              'items': [
                _entry(3, '185.00', 'أكل وشرب', description: 'Talabat'),
                _entry(
                  2,
                  '15000.00',
                  'مرتب',
                  type: 'income',
                  date: DateTime(2026, 10, 18, 9),
                ),
              ],
              'nextCursor': null,
              'total': 2,
            },
          );
        await _signedIn(tester, api);

        expect(find.text('صرفت في أكتوبر'), findsOneWidget);
        expect(find.text('\u20664,250.5\u2069 ج.م'), findsOneWidget);
        expect(find.text('12 عملية'), findsOneWidget);
        expect(find.text('النهارده'), findsOneWidget);
        expect(find.text('امبارح'), findsOneWidget);
        expect(find.text('\u2066Talabat\u2069'), findsOneWidget);
        expect(find.text('\u2066+15,000\u2069 ج.م'), findsWidgets);
      });
    });

    testWidgets('a sentence the server is sure of is saved and can be undone', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => _parsed('auto_save', [_item(185, 'أكل وشرب')]),
        )
        ..answer('expense.create', (_) => {'id': 77})
        ..answer('expense.delete', (_) => {'success': true});
      await _signedIn(tester, api);

      await _send(tester, 'طلبات 185');

      expect(find.text('اتحفظت لوحدها: 185 ج.م · أكل وشرب'), findsOneWidget);
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller?.text,
        isEmpty,
      );

      await tester.tap(find.text('تراجع'));
      await tester.pumpAndSettle();
      expect(api.lastInput('expense.delete'), {'id': 77});
      expect(find.text('اترجعت.'), findsOneWidget);
    });

    testWidgets('a sentence to review is saved only after the person agrees', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => _parsed('review', [
            _item(50, 'أكل وشرب', sub: 'قهوة وكافيه'),
            _item(120, 'مواصلات', sub: 'أوبر/كريم'),
          ]),
        )
        ..answer(
          'expense.batchCreate',
          (_) => {
            'ids': [5, 6],
          },
        );
      await _signedIn(tester, api);

      await _send(tester, 'قهوة 50 وأوبر 120');

      expect(find.text('راجع قبل ما نحفظ'), findsOneWidget);
      expect(api.paths, isNot(contains('expense.batchCreate')));

      await tester.tap(find.text('احفظ'));
      await tester.pumpAndSettle();

      expect(api.paths, contains('expense.batchCreate'));
      expect(find.text('اتحفظت: عمليتين · 170 ج.م'), findsOneWidget);
    });

    testWidgets('editing instead of saving keeps the sentence', (tester) async {
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => _parsed('review', [_item(50, 'أكل وشرب')]),
        );
      await _signedIn(tester, api);

      await _send(tester, 'قهوة 50');
      await tester.tap(find.text('عدّل الجملة'));
      await tester.pumpAndSettle();

      expect(api.paths, isNot(contains('expense.create')));
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller?.text,
        'قهوة 50',
      );
    });

    testWidgets(
      'a reading is corrected on the review card and saved as corrected',
      (tester) async {
        final api = FakeApi()
          ..answer(
            'ai.parseExpense',
            (_) => _parsed('review', [
              {
                ..._item(60, 'مواصلات', sub: 'أوبر/كريم'),
                'description': 'taxi',
                'purpose': {'category': 'transport', 'sub': 'ride_apps'},
                'readingItemId': 'e1',
              },
            ]),
          )
          ..answer('expense.create', (_) => {'id': 81});
        await _signedInWithCatalog(tester, api);

        await _send(tester, 'taxi 60');
        await tester.tap(find.text(inlineName('taxi')));
        await tester.pumpAndSettle();

        expect(find.text('صلّح العملية'), findsOneWidget);
        // The current filing is selected; another category is one tap.
        expect(
          tester
              .widget<ChoiceChip>(find.widgetWithText(ChoiceChip, 'مواصلات'))
              .selected,
          isTrue,
        );
        await tester.enterText(
          find.byKey(const ValueKey('review-fix-amount')),
          '٧٥',
        );
        await tester.tap(find.widgetWithText(ChoiceChip, 'أكل برّه'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('تمام'));
        await tester.pumpAndSettle();

        expect(find.text('صلّح العملية'), findsNothing);
        expect(api.paths, isNot(contains('expense.create')));
        await tester.tap(find.text('احفظ'));
        await tester.pumpAndSettle();

        final saved = api.lastInput('expense.create')! as Map;
        expect(saved['amount'], 75);
        expect(saved['category'], 'أكل برّه');
        expect(saved['subCategory'], 'أخرى');
        expect(saved['purpose'], {'category': 'dining', 'sub': 'other'});
        // What the server needs to learn the correction from the reading.
        expect(saved['classificationLogId'], 901);
        expect(saved['readingItemId'], 'e1');
        final parsedWith =
            (api.lastInput('ai.parseExpense')! as Map)['clientRequestId'];
        expect(saved['clientRequestId'], parsedWith);
      },
    );

    testWidgets('a correction survives a lost save and is sent as corrected', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => _parsed('review', [_item(60, 'مواصلات')]),
        )
        ..answer('expense.create', (_) => {'id': 82});
      final app = await _signedInWithCatalog(tester, api);

      await _send(tester, 'taxi 60');
      await tester.tap(find.text('مواصلات').first);
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const ValueKey('review-fix-amount')),
        '65',
      );
      await tester.tap(find.text('تمام'));
      await tester.pumpAndSettle();
      api.offline = true;
      await tester.tap(find.text('احفظ'));
      await tester.pumpAndSettle();

      final waiting = app.ledgerStore.ledger.outbox.single;
      expect(waiting.parse!.items.single.amount, 65);

      api.offline = false;
      await tester.tap(find.text('taxi 60'));
      await tester.pumpAndSettle();
      expect(find.textContaining('65'), findsWidgets);
      await tester.tap(find.text('احفظ'));
      await tester.pumpAndSettle();

      final saved = api.lastInput('expense.create')! as Map;
      expect(saved['amount'], 65);
      expect(saved['clientRequestId'], waiting.id);
      expect(app.ledgerStore.ledger.outbox, isEmpty);
    });

    testWidgets('an item left out on the review card is not saved', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => _parsed('review', [
            _item(50, 'أكل وشرب', sub: 'قهوة وكافيه'),
            _item(120, 'مواصلات', sub: 'أوبر/كريم'),
          ]),
        )
        ..answer('expense.create', (_) => {'id': 83});
      await _signedIn(tester, api);

      await _send(tester, 'قهوة 50 وأوبر 120');
      await tester.tap(find.byTooltip('شيل العملية دي').last);
      await tester.pumpAndSettle();
      // The last one cannot be left out: the person edits or discards the sentence instead.
      expect(find.byTooltip('شيل العملية دي'), findsNothing);
      await tester.tap(find.text('احفظ'));
      await tester.pumpAndSettle();

      expect(api.paths, isNot(contains('expense.batchCreate')));
      expect(api.lastInput('expense.create'), containsPair('amount', 50));
    });

    testWidgets('review shows the date, direction and reasons from the API', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => _parsed('review', [
            {
              ..._item(900, 'تحويل'),
              'type': 'investment',
              'direction': 'incoming',
              'date': '2026-11-08T12:00:00.000Z',
              'purposeLabels': {
                'categoryAr': 'استثمارات',
                'subAr': 'أسهم',
                'categoryEn': 'Investments',
                'subEn': 'Shares',
              },
              'reviewReasons': [
                'dated',
                'total_mismatch',
                'context_incomplete',
                'future_reason',
              ],
            },
            {
              ..._item(20, 'مواصلات'),
              'reviewReasons': ['total_mismatch', 'context_incomplete'],
            },
          ]),
        )
        ..answer(
          'expense.batchCreate',
          (_) => {
            'ids': [77, 78],
          },
        );
      final app = await _signedIn(tester, api);

      await _send(tester, 'استرديت 900 من الاستثمار يوم 8 ودفعت 20 مواصلات');

      expect(find.text('استثمارات/أسهم'), findsOneWidget);
      expect(find.textContaining('هتتسجّل في تحويل'), findsOneWidget);
      expect(
        find.textContaining('فلوس داخلالي · 8 نوفمبر 2026'),
        findsOneWidget,
      );
      expect(find.text('فلوس طالعة مني · بتاريخ يوم الحفظ'), findsOneWidget);
      expect(find.textContaining('اتأكد من تاريخ العملية.'), findsOneWidget);
      expect(
        find.textContaining('راجع المبالغ اللي اتقرَت من الجملة.'),
        findsOneWidget,
      );
      expect(
        find.textContaining('بعض بيانات الحساب ما وصلتناش.'),
        findsOneWidget,
      );
      expect(find.textContaining('future_reason'), findsNothing);
      expect(api.paths, isNot(contains('expense.batchCreate')));

      final parse = app.ledgerStore.ledger.outbox.single.parse!;
      final restored = ParseResult.fromJson(parse.toJson());
      expect(
        restored.items.first.purposeLabels?.label(arabic: false),
        'Investments/Shares',
      );
      expect(restored.items.last.purposeLabels, isNull);
      expect(restored.items.first.reviewReasons, [
        'dated',
        'total_mismatch',
        'context_incomplete',
        'future_reason',
      ]);

      await tester.ensureVisible(find.text('احفظ'));
      await tester.tap(find.text('احفظ'));
      await tester.pumpAndSettle();
      final saved = api.lastInput('expense.batchCreate')! as List;
      expect(saved.first, containsPair('direction', 'incoming'));
      expect(saved.first, containsPair('date', '2026-11-08T12:00:00.000Z'));
      expect(saved.first, containsPair('category', 'تحويل'));
      expect(saved.last, containsPair('category', 'مواصلات'));
    });

    testWidgets('a question is answered and the sentence saved', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => _parsed(
            'clarify',
            [],
            question: 'مين محمد؟',
            clarificationId: 31,
          ),
        )
        ..answer(
          'expense.answerClarification',
          (_) => {
            'success': true,
            'needsClarification': false,
            'saved': [
              {
                'id': 88,
                'amount': 500,
                'category': 'تحويل',
                'subCategory': 'سلفة',
                'type': 'transfer',
              },
            ],
          },
        );
      await _signedIn(tester, api);

      await _send(tester, 'سلفت محمد 500');
      expect(find.text('مين محمد؟'), findsOneWidget);

      await tester.enterText(find.byType(TextField).last, 'صاحبي');
      await tester.tap(find.text('ابعت الرد'));
      await tester.pumpAndSettle();

      expect(api.lastInput('expense.answerClarification'), {
        'clarificationId': 31,
        'answer': 'صاحبي',
      });
      expect(find.text('اتحفظت: 500 ج.م · تحويل/سلفة'), findsOneWidget);
    });

    testWidgets(
      'asks right after saving when the bank message had recorded the payment already',
      (tester) async {
        final api = FakeApi()
          ..answer(
            'ai.parseExpense',
            (_) => _parsed('auto_save', [_item(250, 'بقالة وتموين')]),
          )
          ..answer('expense.create', (_) => {'id': 77})
          ..answer(
            'capture.samePayments',
            (_) => [
              {'expenseId': 77, 'amount': 250},
            ],
          )
          ..answer(
            'capture.answerSamePayment',
            (_) => {'result': 'merged', 'keptId': 70},
          );
        await _signedIn(tester, api);

        await _send(tester, 'دفعت 250 في كارفور');

        expect(api.lastInput('capture.samePayments'), {
          'ids': [77],
        });
        expect(
          find.text('رسالة البنك كانت مسجلة 250 ج.م قبلها. نفس العملية؟'),
          findsOneWidget,
        );
        await tester.tap(find.text('آه، نفس العملية'));
        await tester.pumpAndSettle();
        expect(api.lastInput('capture.answerSamePayment'), {
          'expenseId': 77,
          'same': true,
        });
        expect(find.textContaining('بقت عملية واحدة'), findsOneWidget);
      },
    );

    testWidgets(
      'a saved payment of a commitment says which one it counted for',
      (tester) async {
        final api = FakeApi()
          ..answer(
            'ai.parseExpense',
            (_) => _parsed('auto_save', [
              _item(2000, 'أقساط وفوايد', sub: 'أقساط'),
            ]),
          )
          ..answer('expense.create', (_) => {'id': 77})
          ..answer(
            'commitments.linksFor',
            (_) => [
              {
                'expenseId': 77,
                'status': 'linked',
                'cashflowId': 1,
                'title': 'التلاجة',
                'number': 5,
                'total': 12,
                'remainingAmount': 14000,
                'settlementIds': [40],
                'candidates': <Object?>[],
              },
            ],
          )
          ..answer('commitments.unlink', (_) => {'success': true});
        await _signedIn(tester, api);

        await _send(tester, 'دفعت قسط التلاجة 2000');

        expect(api.lastInput('commitments.linksFor'), {
          'expenseIds': [77],
        });
        expect(
          find.text('اتحسبت على: التلاجة · 5 من 12 · فاضل 14,000 ج.م'),
          findsOneWidget,
        );
        // «تراجع» here unlinks it; the payment stays in the ledger.
        await tester.tap(find.text('تراجع'));
        await tester.pumpAndSettle();
        expect(api.lastInput('commitments.unlink'), {'settlementId': 40});
        expect(api.paths, isNot(contains('expense.delete')));
      },
    );

    testWidgets(
      'a charge at a moved price offers the new price instead of a popup',
      (tester) async {
        final api = FakeApi()
          ..answer(
            'ai.parseExpense',
            (_) => _parsed('auto_save', [
              _item(270, 'اشتراكات', sub: 'منصات مشاهدة'),
            ]),
          )
          ..answer('expense.create', (_) => {'id': 78})
          ..answer(
            'commitments.linksFor',
            (_) => [
              {
                'expenseId': 78,
                'status': 'linked',
                'cashflowId': 3,
                'title': 'Netflix',
                'settlementIds': [41],
                'priceChange': {'from': 240, 'to': 270},
                'candidates': <Object?>[],
              },
            ],
          )
          ..answer('commitments.update', (_) => {'success': true});
        await _signedIn(tester, api);

        await _send(tester, 'دفعت نتفليكس 270');

        expect(
          find.text('اتحسبت على Netflix، والسعر اتغير من 240 ج.م لـ 270 ج.م.'),
          findsOneWidget,
        );
        await tester.tap(find.text('خليه السعر الجديد'));
        await tester.pumpAndSettle();
        expect(api.lastInput('commitments.update'), {'id': 3, 'amount': 270});
      },
    );

    testWidgets(
      'a payment that may belong to a commitment says so and opens nothing until asked',
      (tester) async {
        final api = FakeApi()
          ..answer(
            'ai.parseExpense',
            (_) => _parsed('auto_save', [_item(4000, 'تعليم', sub: 'مدرسة')]),
          )
          ..answer('expense.create', (_) => {'id': 79})
          ..answer(
            'commitments.linksFor',
            (_) => [
              {
                'expenseId': 79,
                'status': 'ask',
                'questionKey': 'link:79',
                'candidates': [
                  {
                    'cashflowId': 5,
                    'title': 'مدرسة ملك',
                    'dueDay': '2026-11-01',
                    'amount': 4000,
                  },
                ],
              },
            ],
          );
        await _signedIn(tester, api);

        await _send(tester, 'دفعت قسط المدرسة 4000');

        expect(
          find.text('الدفعة دي ممكن تكون لالتزام من التزاماتك.'),
          findsOneWidget,
        );
        expect(find.textContaining('مدرسة ملك'), findsNothing);
        await tester.tap(find.text('اختار'));
        await tester.pumpAndSettle();
        expect(find.textContaining('مدرسة ملك'), findsWidgets);
      },
    );

    testWidgets('«دفعت نتفليكس» with no amount pays Netflix from one button', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => _parsed(
            'clarify',
            [],
            question: 'دفعت كام؟',
            clarificationId: 32,
          ),
        )
        ..answer(
          'commitments.forSentence',
          (_) => {
            'cashflowId': 2,
            'title': 'Netflix',
            'dueDay': '2026-11-12',
            'amount': 240,
            'number': null,
            'total': null,
          },
        )
        ..answer(
          'commitments.pay',
          (_) => {'expenseId': 99, 'settlementId': 41},
        )
        ..answer('expense.dismissClarification', (_) => {'success': true});
      await _signedIn(tester, api);

      await _send(tester, 'دفعت نتفليكس');
      expect(api.lastInput('commitments.forSentence'), {
        'text': 'دفعت نتفليكس',
      });
      await tester.tap(find.byKey(const ValueKey('pay-named-commitment')));
      await tester.pumpAndSettle();

      final pay = api.lastInput('commitments.pay')! as Map<String, Object?>;
      expect(pay['cashflowId'], 2);
      expect(pay['dueDay'], '2026-11-12');
      expect(pay['amount'], 240);
      expect(pay['record'], isTrue);
      // The outbox item's id, so a repeated tap is stored once.
      expect(pay['clientRequestId'], isA<String>());
      expect(api.lastInput('expense.dismissClarification'), {
        'clarificationId': 32,
      });
      expect(find.text('اتحسبت على: Netflix'), findsOneWidget);
    });

    testWidgets('a refusal from the server is shown and the sentence kept', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => throw const TrpcFailure(
            'BAD_REQUEST',
            400,
            'مش قادرين نفهم الجملة دي. جرّب تكتبها بطريقة تانية.',
          ),
        );
      await _signedIn(tester, api);

      await _send(tester, 'قهوة 50');

      expect(
        find.text('مش قادرين نفهم الجملة دي. جرّب تكتبها بطريقة تانية.'),
        findsOneWidget,
      );
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller?.text,
        'قهوة 50',
      );
    });
  });

  group('the full list', () {
    testWidgets('a swiped row can be brought back before it is deleted', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'expense.list',
          (_) => {
            'items': [_entry(3, '185.00', 'أكل وشرب', description: 'Talabat')],
            'nextCursor': null,
            'total': 1,
          },
        )
        ..answer('expense.delete', (_) => {'success': true});
      final app = await _signedIn(tester, api);
      app.container.read(routerProvider).go(TransactionsScreen.path);
      await tester.pumpAndSettle();
      expect(find.text('كل العمليات'), findsOneWidget);

      await tester.drag(find.text('\u2066Talabat\u2069'), const Offset(500, 0));
      await tester.pumpAndSettle();
      expect(find.text('\u2066Talabat\u2069'), findsNothing);

      await tester.tap(find.text('تراجع'));
      await tester.pumpAndSettle();
      expect(find.text('\u2066Talabat\u2069'), findsOneWidget);
      expect(api.paths, isNot(contains('expense.delete')));
    });

    testWidgets('a swiped row is deleted once its notice closes', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'expense.list',
          (_) => {
            'items': [_entry(3, '185.00', 'أكل وشرب', description: 'Talabat')],
            'nextCursor': null,
            'total': 1,
          },
        )
        ..answer('expense.delete', (_) => {'success': true});
      final app = await _signedIn(tester, api);
      app.container.read(routerProvider).go(TransactionsScreen.path);
      await tester.pumpAndSettle();

      await tester.drag(find.text('\u2066Talabat\u2069'), const Offset(500, 0));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.close).last);
      await tester.pumpAndSettle();

      expect(api.lastInput('expense.delete'), {'id': 3});
    });

    testWidgets(
      'a server error on record screen pull-to-refresh keeps summary and shows a notice',
      (tester) async {
        await withClock(Clock.fixed(_now), () async {
          final api = FakeApi()
            ..answer(
              'expense.getMonthSummary',
              (_) => {'totalIncome': 5000, 'totalExpense': 1200, 'count': 4},
            )
            ..answer(
              'expense.list',
              (_) => {
                'items': [
                  _entry(3, '185.00', 'أكل وشرب', description: 'Talabat'),
                ],
                'nextCursor': null,
                'total': 1,
              },
            );
          await _signedIn(tester, api);
          expect(find.text('صرفت في أكتوبر'), findsOneWidget);

          api.answer(
            'expense.getMonthSummary',
            (_) => throw const ApiException(
              code: 'INTERNAL_SERVER_ERROR',
              httpStatus: 500,
              message: 'Internal error',
            ),
          );
          await tester.fling(
            find.byType(ListView).first,
            const Offset(0, 500),
            1500,
          );
          await tester.pumpAndSettle();

          expect(find.text('صرفت في أكتوبر'), findsOneWidget);
          expect(
            find.text(
              'ماقدرناش نحدّث البيانات دلوقتي. البيانات المعروضة هي آخر نسخة محفوظة.',
            ),
            findsOneWidget,
          );
        });
      },
    );

    testWidgets(
      'a server error on transactions screen pull-to-refresh keeps transactions and shows a notice',
      (tester) async {
        final api = FakeApi()
          ..answer(
            'expense.list',
            (_) => {
              'items': [
                _entry(3, '185.00', 'أكل وشرب', description: 'Talabat'),
              ],
              'nextCursor': null,
              'total': 1,
            },
          );
        final app = await _signedIn(tester, api);
        app.container.read(routerProvider).go(TransactionsScreen.path);
        await tester.pumpAndSettle();
        expect(find.text('\u2066Talabat\u2069'), findsOneWidget);

        api.answer(
          'expense.list',
          (_) => throw const ApiException(
            code: 'INTERNAL_SERVER_ERROR',
            httpStatus: 500,
            message: 'Internal error',
          ),
        );
        await tester.fling(
          find.byType(CustomScrollView).first,
          const Offset(0, 500),
          1500,
        );
        await tester.pumpAndSettle();

        expect(find.text('\u2066Talabat\u2069'), findsOneWidget);
        expect(
          find.text(
            'ماقدرناش نحدّث البيانات دلوقتي. البيانات المعروضة هي آخر نسخة محفوظة.',
          ),
          findsOneWidget,
        );
      },
    );

    testWidgets(
      'ReviewSheet shows extracted person and lets user pick an existing contact before saving',
      (tester) async {
        final api = FakeApi()
          ..answer(
            'profile.listContacts',
            (_) => {
              'contacts': [
                {'id': 7, 'name': 'أحمد سامي', 'relation': 'صديق'},
              ],
            },
          );
        await _signedIn(tester, api);
        final context = tester.element(find.byType(Scaffold).first);
        final item = ParsedItem.fromJson({
          'amount': 680,
          'type': 'transfer',
          'category': 'تحويل',
          'subCategory': 'دين/سلفة',
          'description': 'سلفت أحمد',
          'direction': 'outgoing',
          'person_mentioned': 'أحمد',
          'reviewReasons': ['person_needed'],
        });

        List<ParsedItem>? result;
        final future =
            showSmartSpendSheet<Object>(
              context: context,
              scrollable: true,
              builder: (_) => ReviewSheet(items: [item], editLabel: 'إلغاء'),
            ).then((value) {
              if (value is List<ParsedItem>) result = value;
            });
        await tester.pumpAndSettle();

        expect(find.textContaining('مع أحمد'), findsOneWidget);

        await tester.tap(find.byKey(const ValueKey('review-item-0')));
        await tester.pumpAndSettle();

        expect(find.byKey(const ValueKey('review-fix-person')), findsOneWidget);
        await tester.tap(find.text('أحمد سامي'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('تمام'));
        await tester.pumpAndSettle();

        expect(find.textContaining('مع أحمد سامي'), findsOneWidget);

        await tester.tap(find.text('احفظ'));
        await tester.pumpAndSettle();
        await future;

        expect(result, isNotNull);
        expect(result!.single.contactId, 7);
        expect(result!.single.personName, 'أحمد سامي');
      },
    );
  });
}
