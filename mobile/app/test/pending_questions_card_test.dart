// Unified pending area on the Record tab (REC-09, GAP-01): single compact card for 1 waiting item,
// single collapsed summary card opening an organized tray sheet for 2+ items, direct reply, and
// one-tap dismiss with undo.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/ledger/outbox_section.dart';

import 'support/sample_month.dart';
import 'support/test_app.dart';

Future<TestApp> _openApp(
  WidgetTester tester,
  FakeApi api, {
  List<OutboxItem> outbox = const [],
}) async {
  api.answer('localAuth.me', (_) => phoneUser());
  tester.view.physicalSize = const Size(1080, 2400);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final app = TestApp(token: 'stored-token', api: api);
  if (outbox.isNotEmpty) {
    app.ledgerStore.ledger = StoredLedger(
      accountKey: 'phone:42',
      outbox: outbox,
    );
  }
  await app.pump(tester);
  return app;
}

Map<String, Object?> _sampleClarification({
  int id = 101,
  String text = 'دفعت 200 جنيه لمحمد',
  String question = 'الـ 200 دي سلفة ولا هدية؟',
}) => {
  'id': id,
  'originalText': text,
  'question': question,
  'createdAt': DateTime.now().toUtc().toIso8601String(),
};

void main() {
  testWidgets('hidden completely when no pending items wait', (tester) async {
    final api = FakeApi();
    answerSampleMonth(api);
    api.answer('expense.getPendingClarifications', (_) => <Object?>[]);

    await _openApp(tester, api);

    expect(find.byType(OutboxSection), findsOneWidget);
    expect(find.byKey(const ValueKey('pending-tray-summary')), findsNothing);
    expect(find.text('لسه ماتسجّلتش'), findsNothing);
  });

  testWidgets(
    'renders a single compact card when one pending question waits on server',
    (tester) async {
      final api = FakeApi();
      answerSampleMonth(api);
      api.answer(
        'expense.getPendingClarifications',
        (_) => [_sampleClarification()],
      );

      await _openApp(tester, api);

      expect(
        find.byKey(const ValueKey('pending-clarification-101')),
        findsOneWidget,
      );
      expect(find.text('الـ 200 دي سلفة ولا هدية؟'), findsOneWidget);
      expect(find.textContaining('دفعت 200 جنيه لمحمد'), findsOneWidget);
      expect(find.byKey(const ValueKey('pending-tray-summary')), findsNothing);
    },
  );

  testWidgets('tapping a server question opens clarify sheet and saves reply', (
    tester,
  ) async {
    final api = FakeApi();
    answerSampleMonth(api);
    api.answer(
      'expense.getPendingClarifications',
      (_) => [_sampleClarification()],
    );

    int answeredId = 0;
    String answeredText = '';
    api.answer('expense.answerClarification', (input) {
      if (input is Map) {
        answeredId = input['clarificationId'] as int? ?? 0;
        answeredText = input['answer'] as String? ?? '';
      }
      return {
        'success': true,
        'saved': [
          {
            'id': 102,
            'amount': 200,
            'type': 'expense',
            'category': 'هدايا وتبرعات',
            'subCategory': 'هدية',
            'description': 'هدية لمحمد',
          },
        ],
      };
    });

    await _openApp(tester, api);

    await tester.tap(find.byKey(const ValueKey('pending-clarification-101')));
    await tester.pumpAndSettle();

    expect(find.text('الكلام الأصلي'), findsOneWidget);
    expect(find.text('شيلها'), findsOneWidget);
    await tester.enterText(find.widgetWithText(TextField, 'ردّك'), 'هدية');
    await tester.tap(find.text('ابعت الرد'));
    await tester.pumpAndSettle();

    expect(answeredId, 101);
    expect(answeredText, 'هدية');
    expect(find.text('تراجع'), findsOneWidget);
  });

  testWidgets('entries waiting for a yes are saved with one tap', (
    tester,
  ) async {
    final api = FakeApi();
    answerSampleMonth(api);
    api.answer(
      'expense.getPendingClarifications',
      (_) => [
        {
          ..._sampleClarification(
            text: 'اشتريت تلاجة 6000',
            question: 'خارج 6000 جنيه، سكن/أجهزة منزلية',
          ),
          'contextData': {
            'awaitingReadingReview': true,
            'items': [
              {
                'amount': 6000,
                'type': 'expense',
                'category': 'سكن',
                'subCategory': 'أجهزة منزلية',
                'description': 'تلاجة',
              },
            ],
          },
        },
      ],
    );
    final answers = <String>[];
    api.answer('expense.answerClarification', (input) {
      final answer = (input! as Map)['answer'] as String;
      answers.add(answer);
      if (answer != 'save') {
        return {
          'success': false,
          'needsClarification': true,
          'noEntryInAnswer': true,
          if (answer.contains('دولار')) 'answerQuestion': 'كام بالجنيه؟',
          'clarificationId': 101,
          'clarificationQuestion': 'خارج 6000 جنيه، سكن/أجهزة منزلية',
          'reviewItems': [
            {
              'amount': 6000,
              'type': 'expense',
              'category': 'سكن',
              'description': 'تلاجة',
            },
          ],
        };
      }
      return {
        'success': true,
        'saved': [
          {'id': 7, 'amount': 6000, 'type': 'expense', 'category': 'سكن'},
        ],
      };
    });

    await _openApp(tester, api);
    await tester.tap(find.byKey(const ValueKey('pending-clarification-101')));
    await tester.pumpAndSettle();

    expect(find.text('تلاجة'), findsOneWidget);
    await tester.enterText(find.byType(TextField).last, 'مش عارف');
    await tester.tap(find.text('ابعت الرد'));
    await tester.pumpAndSettle();
    expect(find.text('الرد ده مفيهوش عملية كاملة بمبلغها.'), findsOneWidget);
    expect(find.text('تلاجة'), findsOneWidget);

    await tester.enterText(find.byType(TextField).last, 'دفعت 100 دولار');
    await tester.tap(find.text('ابعت الرد'));
    await tester.pumpAndSettle();
    expect(find.text('كام بالجنيه؟'), findsOneWidget);
    expect(find.text('الرد ده مفيهوش عملية كاملة بمبلغها.'), findsNothing);

    await tester.tap(find.byKey(const ValueKey('clarify-agree')));
    await tester.pumpAndSettle();
    expect(answers, ['مش عارف', 'دفعت 100 دولار', 'save']);
    expect(find.text('تراجع'), findsOneWidget);
  });

  testWidgets('one-tap dismiss hides question with undo, restoring on undo', (
    tester,
  ) async {
    final api = FakeApi();
    answerSampleMonth(api);
    api.answer(
      'expense.getPendingClarifications',
      (_) => [_sampleClarification()],
    );

    var dismissed = false;
    api.answer('expense.dismissClarification', (_) {
      dismissed = true;
      return {'success': true};
    });

    await _openApp(tester, api);

    expect(find.text('الـ 200 دي سلفة ولا هدية؟'), findsOneWidget);

    await tester.tap(
      find.byKey(const ValueKey('pending-dismiss-clarification-101')),
    );
    await tester.pumpAndSettle();

    expect(find.text('الـ 200 دي سلفة ولا هدية؟'), findsNothing);
    expect(find.text('اتشال السؤال.'), findsOneWidget);
    expect(find.text('تراجع'), findsOneWidget);

    await tester.tap(find.text('تراجع'));
    await tester.pumpAndSettle();

    expect(find.text('الـ 200 دي سلفة ولا هدية؟'), findsOneWidget);
    expect(dismissed, isFalse);
  });

  testWidgets(
    'collapses 2+ mixed pending items into one summary card opening the tray sheet',
    (tester) async {
      final api = FakeApi();
      answerSampleMonth(api);
      api.answer(
        'expense.getPendingClarifications',
        (_) => [
          _sampleClarification(id: 101, question: 'الكهربا كانت بكام؟'),
          _sampleClarification(
            id: 102,
            text: 'سلفت أحمد',
            question: 'سلفت أحمد كام؟',
          ),
        ],
      );
      final dismissedIds = <int>[];
      api.answer('expense.dismissClarification', (input) {
        if (input is Map && input['clarificationId'] is int) {
          dismissedIds.add(input['clarificationId'] as int);
        }
        return {'success': true};
      });

      final app = await _openApp(
        tester,
        api,
        outbox: [
          OutboxItem(
            id: 'failed-1',
            text: 'قهوه 50 و اوبر 110',
            createdAt: DateTime(2026, 12, 9, 4, 15),
            state: OutboxState.failed,
            message: 'مش قادرين نقرا الجملة دلوقتي. جرّب كمان شوية.',
          ),
        ],
      );

      // Home stays clean: ONE summary card instead of 3 stacked rows.
      expect(
        find.byKey(const ValueKey('pending-tray-summary')),
        findsOneWidget,
      );
      expect(find.text('3 عمليات لسه ماتسجّلتش'), findsOneWidget);
      expect(find.text('الكهربا كانت بكام؟'), findsNothing);

      // Tapping opens the organized tray sheet with both sections and Clear All.
      await tester.tap(find.byKey(const ValueKey('pending-tray-summary')));
      await tester.pumpAndSettle();

      expect(find.text('محتاجة رد أو مراجعة'), findsOneWidget);
      expect(find.text('مستنية النت أو الإرسال'), findsOneWidget);
      expect(find.text('الكهربا كانت بكام؟'), findsOneWidget);
      expect(find.text('سلفت أحمد كام؟'), findsOneWidget);
      expect(find.text('قهوه 50 و اوبر 110'), findsOneWidget);

      // Clear all asks confirmation before clearing both local and server entries.
      await tester.tap(find.byKey(const ValueKey('pending-clear-all')));
      await tester.pumpAndSettle();
      expect(find.text('تشيل كل العمليات اللي لسه ماتسجّلتش؟'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('pending-clear-all-confirm')));
      await tester.pumpAndSettle();

      expect(app.ledgerStore.ledger.outbox, isEmpty);
      expect(dismissedIds, containsAll([101, 102]));
    },
  );
}
