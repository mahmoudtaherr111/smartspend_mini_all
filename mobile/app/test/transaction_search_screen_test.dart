// Transaction search screen (REC-11): debounced search, Arabic letter folding,
// empty query states, offline cache search with notice, and detail navigation.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ledger/ledger_models.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/features/ledger/transaction_search_screen.dart';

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
    'renders search field, shows initial prompt, and debounces query to api',
    (tester) async {
      final api = FakeApi();
      await _openApp(tester, api: api);

      String? queried;
      api.answer('expense.searchTransactions', (input) {
        if (input is Map) queried = input['query'] as String?;
        return [
          {
            'id': 101,
            'amount': 65,
            'type': 'expense',
            'category': 'مواصلات',
            'subCategory': 'عام',
            'description': 'مشوار أوبر',
            'rawText': 'أوبر 65 جنيه',
            'source': 'ai_parsed',
            'date': DateTime.utc(2026, 10, 20, 12, 0).toIso8601String(),
            'createdAt': DateTime.utc(2026, 10, 20, 12, 0).toIso8601String(),
          },
        ];
      });

      // Open search from RecordScreen AppBar
      await tester.tap(find.byIcon(Icons.search_rounded).first);
      await tester.pumpAndSettle();

      expect(find.byType(TransactionSearchScreen), findsOneWidget);
      expect(find.text('بحث في العمليات'), findsOneWidget);

      // Enter full query 'اوبر'
      await tester.enterText(find.byType(TextField).last, 'اوبر');
      await tester.pump(const Duration(milliseconds: 350));
      await tester.pumpAndSettle();

      expect(queried, 'اوبر');
      expect(find.text('مشوار أوبر'), findsOneWidget);
      expect(find.textContaining('مواصلات'), findsOneWidget);

      // Tap clear button
      await tester.tap(find.byIcon(Icons.clear_rounded));
      await tester.pumpAndSettle();
      expect(find.text('مشوار أوبر'), findsNothing);
    },
  );

  testWidgets('displays empty state when query returns no results', (
    tester,
  ) async {
    final api = FakeApi();
    await _openApp(tester, api: api);

    api.answer('expense.searchTransactions', (_) => []);

    await tester.tap(find.byIcon(Icons.search_rounded).first);
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField).last, 'سينما');
    await tester.pump(const Duration(milliseconds: 350));
    await tester.pumpAndSettle();

    expect(find.text('مفيش نتائج لـ "سينما"'), findsOneWidget);
    expect(
      find.text('جرّب تبحث بكلمة تانية أو اتأكد من الحروف.'),
      findsOneWidget,
    );
  });

  testWidgets(
    'offline search filters cached entries with Arabic normalization and shows notice',
    (tester) async {
      final api = FakeApi();
      final app = await _openApp(tester, api: api);

      // Seed local cache with sample transactions in recent page
      final local = app.container.read(localLedgerProvider);
      await local.update(
        (stored) => stored.copyWith(
          recent: LedgerPage(
            total: 1,
            entries: [
              LedgerEntry(
                id: 202,
                amount: 80,
                type: 'expense',
                category: 'علاج',
                subCategory: 'صيدلية',
                rawText: 'صيدلية 80 جنيه',
                source: 'ai_parsed',
                date: DateTime.utc(2026, 10, 21, 10, 0),
              ),
            ],
          ),
        ),
      );

      // Turn offline
      api.offline = true;

      await tester.tap(find.byIcon(Icons.search_rounded).first);
      await tester.pumpAndSettle();

      // Search with 'صيدليه' (ending in ha 'ه' instead of ta-marbuta 'ة')
      await tester.enterText(find.byType(TextField).last, 'صيدليه');
      await tester.pump(const Duration(milliseconds: 350));
      await tester.pumpAndSettle();

      // Offline notice shown
      expect(
        find.text('البحث دلوقتي شغال على العمليات المحفوظة على جهازك بس.'),
        findsOneWidget,
      );
      // Cached entry matched despite 'ه' vs 'ة'
      expect(find.textContaining('علاج'), findsOneWidget);
      expect(find.textContaining('صيدلية'), findsOneWidget);
    },
  );

  testWidgets(
    'supports stepping search to earlier windows and filtering by month',
    (tester) async {
      final api = FakeApi()
        ..answer('appConfig.get', (_) => {'today': '2026-10-18'});
      await _openApp(tester, api: api);

      final calls = <Map<Object?, Object?>>[];
      api.answer('expense.searchTransactions', (input) {
        if (input is Map) calls.add(Map<Object?, Object?>.from(input));
        return [];
      });

      await tester.tap(find.byIcon(Icons.search_rounded).first);
      await tester.pumpAndSettle();

      await tester.enterText(find.byType(TextField).last, 'إيجار');
      await tester.pump(const Duration(milliseconds: 350));
      await tester.pumpAndSettle();
      expect(calls, hasLength(1));
      expect(calls.last['startDate'], isNull);

      // Step back 6 months when nothing matched in the recent window.
      await tester.tap(find.text('ابحث في 6 شهور أقدم'));
      await tester.pumpAndSettle();
      expect(calls, hasLength(2));
      expect(calls.last['startDate'], isNotNull);
      expect(calls.last['endDate'], isNotNull);

      // Pick a specific month from the filter icon.
      await tester.tap(find.byTooltip('صفّي بالشهر'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('مارس'));
      await tester.pumpAndSettle();
      expect(calls.last['startDate'], '2026-03-01');
      expect(calls.last['endDate'], '2026-03-31');
    },
  );

  testWidgets(
    'offline search respects selected month filter and surfaces API errors',
    (tester) async {
      final api = FakeApi()
        ..answer('appConfig.get', (_) => {'today': '2026-10-18'})
        ..answer(
          'profile.getSmartProfile',
          (_) => {
            'profileCompleted': true,
            'financialInfo': {'hasFixedSalary': true, 'salaryDay': 25},
          },
        );
      final app = await _openApp(tester, api: api);

      api.answer('expense.searchTransactions', (_) {
        throw const TrpcFailure(
          'TOO_MANY_REQUESTS',
          429,
          'بتبحث بسرعة شوية. استنى ثواني وجرّب تاني.',
        );
      });

      await tester.tap(find.byIcon(Icons.search_rounded).first);
      await tester.pumpAndSettle();

      await tester.enterText(find.byType(TextField).last, 'صيدليه');
      await tester.pump(const Duration(milliseconds: 350));
      await tester.pumpAndSettle();
      expect(
        find.text('بتبحث بسرعة شوية. استنى ثواني وجرّب تاني.'),
        findsOneWidget,
      );

      final local = app.container.read(localLedgerProvider);
      await local.update(
        (stored) => stored.copyWith(
          recent: LedgerPage(
            total: 1,
            entries: [
              LedgerEntry(
                id: 303,
                amount: 80,
                type: 'expense',
                category: 'علاج',
                subCategory: 'صيدلية',
                rawText: 'صيدلية 80 جنيه',
                source: 'ai_parsed',
                date: DateTime.utc(2026, 10, 21, 10, 0),
              ),
            ],
          ),
        ),
      );

      api.offline = true;
      await tester.tap(find.byTooltip('صفّي بالشهر'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('أكتوبر'));
      await tester.pumpAndSettle();
      expect(find.textContaining('صيدلية'), findsOneWidget);

      await tester.tap(find.byTooltip('صفّي بالشهر'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('مارس'));
      await tester.pumpAndSettle();
      expect(find.textContaining('صيدلية'), findsNothing);
    },
  );

  testWidgets(
    'personTransactionsProvider fetches older linked rows using contactId',
    (tester) async {
      final api = FakeApi();
      Map<Object?, Object?>? listInput;
      final app = await _openApp(tester, api: api);
      api
        ..answer('expense.list', (input) {
          if (input is Map) listInput = input;
          return {
            'items': [
              {
                'id': 505,
                'amount': '500',
                'type': 'transfer',
                'category': 'تحويل',
                'subCategory': 'دين/سلفة',
                'description': 'سلفة قديمة',
                'contactId': 42,
                'date': '2024-01-10T10:00:00.000Z',
              },
            ],
            'nextCursor': null,
            'total': null,
          };
        })
        ..answer('expense.searchTransactions', (_) => []);

      final entries = await app.container.read(
        personTransactionsProvider((contactId: 42, name: 'أحمد')).future,
      );
      expect(listInput?['contactId'], 42);
      expect(entries.map((e) => e.id), [505]);
    },
  );
}
