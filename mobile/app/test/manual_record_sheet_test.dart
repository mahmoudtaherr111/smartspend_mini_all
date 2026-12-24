// Manual record sheet (REC-12): Egyptian numeric keypad, Western & Eastern numerals,
// type switch, category selection, discard protection, and offline enqueueing.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ledger/manual_record_sheet.dart';
import 'package:smartspend_app/src/features/ledger/taxonomy_catalog.dart';

import 'support/sample_month.dart';
import 'support/test_app.dart';

Future<TestApp> _openApp(WidgetTester tester, {FakeApi? api}) async {
  final fakeApi = api ?? FakeApi();
  fakeApi.answer('localAuth.me', (_) => phoneUser());
  answerSampleMonth(fakeApi);
  final app = TestApp(token: 'stored-token', api: fakeApi);
  await app.pump(tester);
  return app;
}

void main() {
  testWidgets(
    'renders keypad, types amount with Western/Eastern numerals and validates empty save',
    (tester) async {
      await _openApp(tester);

      final context = tester.element(find.byType(Scaffold).first);
      unawaited(showManualRecordSheet(context));
      await tester.pumpAndSettle();

      expect(find.byType(ManualRecordSheet), findsOneWidget);
      expect(find.text('تسجيل يدوي'), findsOneWidget);

      // Initial state: 0 amount, default category 'أكل وشرب'
      // Western digits, as every amount in the app (docs/guides/mobile-design.md 2.3).
      expect(find.text('0 ج.م'), findsOneWidget);
      expect(find.text('أكل وشرب'), findsOneWidget);

      // Tap save with 0 amount -> validation error
      await tester.tap(find.text('حفظ العملية'));
      await tester.pumpAndSettle();
      expect(find.text('اكتب المبلغ الأول'), findsOneWidget);

      // Tap numeric keypad keys: 5, then 0, then decimal dot, then 5
      // Keypad displays '5' with subtitle '٥'
      await tester.tap(find.widgetWithText(InkWell, '5'));
      await tester.pumpAndSettle();
      expect(find.text('5 ج.م'), findsOneWidget);

      await tester.tap(find.widgetWithText(InkWell, '0'));
      await tester.pumpAndSettle();
      expect(find.text('50 ج.م'), findsOneWidget);

      // Tap decimal dot
      await tester.tap(find.widgetWithText(InkWell, '.'));
      await tester.pumpAndSettle();
      expect(find.text('50. ج.م'), findsOneWidget);

      await tester.tap(find.widgetWithText(InkWell, '5'));
      await tester.pumpAndSettle();
      expect(find.text('50.5 ج.م'), findsOneWidget);

      // Delete back
      await tester.tap(find.byIcon(Icons.backspace_outlined));
      await tester.pumpAndSettle();
      expect(find.text('50. ج.م'), findsOneWidget);
    },
  );

  testWidgets(
    'switching type updates canonical category and submits manual expense successfully',
    (tester) async {
      final api = FakeApi();
      Map<String, Object?>? createdExpense;
      api.answer('expense.create', (input) {
        if (input is Map) createdExpense = Map<String, Object?>.from(input);
        return {
          'id': 999,
          'amount': 120,
          'type': 'expense',
          'category': 'أكل وشرب',
          'date': DateTime.now().toUtc().toIso8601String(),
          'createdAt': DateTime.now().toUtc().toIso8601String(),
        };
      });

      await _openApp(tester, api: api);

      final context = tester.element(find.byType(Scaffold).first);
      unawaited(showManualRecordSheet(context));
      await tester.pumpAndSettle();

      // Type switch: switch to income
      await tester.tap(find.text('دخل'));
      await tester.pumpAndSettle();
      expect(find.text('مرتب'), findsOneWidget);

      // Switch back to expense
      await tester.tap(find.text('مصروف'));
      await tester.pumpAndSettle();
      expect(find.text('أكل وشرب'), findsOneWidget);

      // Type 1, 2, 0
      await tester.tap(find.widgetWithText(InkWell, '1'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(InkWell, '2'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(InkWell, '0'));
      await tester.pumpAndSettle();
      expect(find.text('120 ج.م'), findsOneWidget);

      // Save
      await tester.tap(find.text('حفظ العملية'));
      await tester.pumpAndSettle();

      // Sheet dismissed, success notice shown
      expect(find.byType(ManualRecordSheet), findsNothing);
      expect(find.text('اتسجلت العملية بنجاح'), findsOneWidget);
      expect(createdExpense != null, isTrue);
      expect(createdExpense!['amount'], 120);
      expect(createdExpense!['type'], 'expense');
      expect(createdExpense!['category'], 'أكل وشرب');
      expect(createdExpense!['source'], 'manual');
    },
  );

  testWidgets('a transaction of today is dated by the server, not at noon', (
    tester,
  ) async {
    final api = FakeApi();
    api.answer('expense.create', (input) => {'id': 1000});
    await _openApp(tester, api: api);

    final context = tester.element(find.byType(Scaffold).first);
    unawaited(showManualRecordSheet(context));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(InkWell, '4'));
    await tester.tap(find.widgetWithText(InkWell, '5'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('حفظ العملية'));
    await tester.pumpAndSettle();

    final sent = api.lastInput('expense.create')! as Map;
    // No made-up noon on the phone's day: the server dates it when saved, in Cairo time (mobile rule 8).
    expect(sent.containsKey('date'), isFalse);
    expect(sent['amount'], 45);
  });

  testWidgets(
    'opens on the first purpose of the server catalog and saves exactly that, not a local name the server does not know',
    (tester) async {
      final api = FakeApi();
      api.answer('expense.create', (input) => {'id': 1001});
      api.answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(api);
      await TestApp(
        token: 'stored-token',
        api: api,
        overrides: [
          taxonomyCatalogProvider.overrideWith(
            (ref) async => const [
              TaxonomyPurpose(
                id: 'food',
                name: 'أكل',
                group: 'spending',
                kinds: ['spending'],
                subs: [
                  (id: 'restaurants', name: 'مطاعم'),
                  (id: 'other', name: 'أكل تاني'),
                ],
              ),
            ],
          ),
        ],
      ).pump(tester);

      final context = tester.element(find.byType(Scaffold).first);
      unawaited(showManualRecordSheet(context));
      await tester.pumpAndSettle();
      expect(find.text('أكل'), findsWidgets);
      expect(find.text('أكل وشرب'), findsNothing);

      await tester.tap(find.widgetWithText(InkWell, '7'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('حفظ العملية'));
      await tester.pumpAndSettle();

      final sent = jsonEncode(api.lastInput('expense.create'));
      expect(sent, contains('"food"'));
      expect(sent, contains('"other"'));
    },
  );

  testWidgets(
    'discard confirmation dialog shown on attempt to dismiss dirty sheet',
    (tester) async {
      await _openApp(tester);

      final context = tester.element(find.byType(Scaffold).first);
      unawaited(showManualRecordSheet(context));
      await tester.pumpAndSettle();

      // Clean sheet: tapping close icon pops without confirmation
      await tester.tap(find.byIcon(Icons.close_rounded));
      await tester.pumpAndSettle();
      expect(find.byType(ManualRecordSheet), findsNothing);

      // Reopen and type an amount
      final context2 = tester.element(find.byType(Scaffold).first);
      unawaited(showManualRecordSheet(context2));
      await tester.pumpAndSettle();

      await tester.tap(find.widgetWithText(InkWell, '7'));
      await tester.pumpAndSettle();

      // Now dirty: tap close icon -> triggers discard confirmation
      await tester.tap(find.byIcon(Icons.close_rounded));
      await tester.pumpAndSettle();

      expect(find.text('تجاهل التعديلات؟'), findsOneWidget);
      expect(
        find.text('لو رجعت دلوقتي، التعديلات اللي كتبتها مش هتتحفظ.'),
        findsOneWidget,
      );

      // Tap "كمّل تعديل" (continue editing)
      await tester.tap(find.text('كمّل تعديل'));
      await tester.pumpAndSettle();
      expect(find.byType(ManualRecordSheet), findsOneWidget);
      expect(find.text('7 ج.م'), findsOneWidget);

      // Tap close again and confirm discard
      await tester.tap(find.byIcon(Icons.close_rounded));
      await tester.pumpAndSettle();
      await tester.tap(find.text('تجاهل'));
      await tester.pumpAndSettle();

      expect(find.byType(ManualRecordSheet), findsNothing);
    },
  );

  testWidgets(
    'each of the five manual tabs sends a valid payload with direction for transfer, investment and refund',
    (tester) async {
      final sent = <Map<String, Object?>>[];
      final api = FakeApi();
      api.answer('expense.create', (input) {
        if (input is Map) sent.add(Map<String, Object?>.from(input));
        return {'id': 2000 + sent.length};
      });
      api.answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(api);

      await TestApp(
        token: 'stored-token',
        api: api,
        overrides: [
          taxonomyCatalogProvider.overrideWith(
            (ref) async => const [
              TaxonomyPurpose(
                id: 'groceries',
                name: 'بقالة',
                group: 'spending',
                kinds: ['spending'],
                subs: [(id: 'supermarket', name: 'سوبرماركت')],
              ),
              TaxonomyPurpose(
                id: 'salary',
                name: 'مرتب',
                group: 'income',
                kinds: ['income'],
                subs: [(id: 'base', name: 'مرتب أساسي')],
              ),
              TaxonomyPurpose(
                id: 'investment',
                name: 'استثمار',
                group: 'movement',
                kinds: ['investment'],
                subs: [(id: 'gold', name: 'دهب')],
              ),
            ],
          ),
        ],
      ).pump(tester);

      Future<void> recordTab(String tabLabel, {String? directionLabel}) async {
        final context = tester.element(find.byType(Scaffold).first);
        unawaited(showManualRecordSheet(context));
        await tester.pumpAndSettle();
        await tester.tap(find.text(tabLabel));
        await tester.pumpAndSettle();
        if (directionLabel != null) {
          await tester.tap(find.text(directionLabel));
          await tester.pumpAndSettle();
        }
        await tester.tap(find.widgetWithText(InkWell, '5'));
        await tester.tap(find.widgetWithText(InkWell, '0'));
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.text('حفظ العملية'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('حفظ العملية'));
        await tester.pumpAndSettle();
        expect(find.byType(ManualRecordSheet), findsNothing);
      }

      await recordTab('مصروف');
      await recordTab('دخل');
      await recordTab('تحويل');
      await recordTab('تحويل', directionLabel: 'فلوس داخلة');
      await recordTab('استثمار');
      await recordTab('استثمار', directionLabel: 'فلوس داخلة');
      await recordTab('مرتجع');

      expect(sent, hasLength(7));
      expect(sent[0]['type'], 'expense');
      expect(sent[0].containsKey('direction'), isFalse);
      expect(sent[1]['type'], 'income');
      expect(sent[1].containsKey('direction'), isFalse);
      expect(sent[2]['type'], 'transfer');
      expect(sent[2]['direction'], 'outgoing');
      expect(sent[3]['type'], 'transfer');
      expect(sent[3]['direction'], 'incoming');
      expect(sent[4]['type'], 'investment');
      expect(sent[4]['direction'], 'outgoing');
      expect(sent[4]['purpose'], {'category': 'investment', 'sub': 'gold'});
      expect(sent[5]['type'], 'investment');
      expect(sent[5]['direction'], 'incoming');
      expect(sent[5]['purpose'], {'category': 'investment', 'sub': 'gold'});
      expect(sent[6]['type'], 'expense');
      expect(sent[6]['direction'], 'incoming');
    },
  );
}
