// Transaction search screen (REC-11): debounced search, Arabic letter folding,
// empty query states, offline cache search with notice, and detail navigation.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/contacts/person_transactions_sheet.dart';
import 'package:smartspend_app/src/features/ledger/ledger_models.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/features/ledger/transaction_search_screen.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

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
        return {
          'items': [
            sampleLedgerEntry(
              id: 101,
              amount: 65,
              category: 'مواصلات',
              subCategory: 'عام',
              description: 'مشوار أوبر',
              rawText: 'أوبر 65 جنيه',
              source: 'ai_parsed',
              date: DateTime.utc(2026, 10, 20, 12, 0).toIso8601String(),
            ),
          ],
          'nextCursor': null,
          'searchedFrom': null,
        };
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

    api.answer(
      'expense.searchTransactions',
      (_) => {'items': <Object?>[], 'nextCursor': null, 'searchedFrom': null},
    );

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
    'goes on past a full page and past empty months, and stops at the first entry',
    (tester) async {
      final api = FakeApi()
        ..answer('appConfig.get', (_) => {'today': '2026-10-18'});
      await _openApp(tester, api: api);

      Map<String, Object?> coffee(int id, String date) => sampleLedgerEntry(
        id: id,
        amount: 40,
        category: 'أكل وشرب',
        description: 'قهوة $id',
        date: '${date}T10:00:00.000Z',
      );
      final calls = <Map<Object?, Object?>>[];
      var failNext = false;
      api.answer('expense.searchTransactions', (input) {
        final map = input! as Map<Object?, Object?>;
        calls.add(map);
        if (failNext) {
          failNext = false;
          throw const TrpcFailure(
            'TOO_MANY_REQUESTS',
            429,
            'بتبحث بسرعة شوية. استنى ثواني وجرّب تاني.',
          );
        }
        if (map['startDate'] != null) {
          return {
            'items': <Object?>[],
            'nextCursor': null,
            'searchedFrom': null,
          };
        }
        return switch (map['cursor']) {
          null => {
            'items': [coffee(3, '2026-10-10')],
            'nextCursor': 'a|3',
            'searchedFrom': '2026-10-10T10:00:00.000Z',
          },
          'a|3' => {
            'items': [coffee(2, '2026-10-09')],
            'nextCursor': 'b|2',
            'searchedFrom': '2026-04-12T10:00:00.000Z',
          },
          _ => {
            'items': [coffee(1, '2024-01-05')],
            'nextCursor': null,
            'searchedFrom': '2023-08-01T10:00:00.000Z',
          },
        };
      });

      await tester.tap(find.byIcon(Icons.search_rounded).first);
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).last, 'قهوة');
      await tester.pump(const Duration(milliseconds: 350));
      await tester.pumpAndSettle();
      expect(calls.single['startDate'], isNull);
      expect(calls.single['cursor'], isNull);

      final older = find.text('دوّر في العمليات الأقدم');
      await tester.tap(older);
      await tester.pumpAndSettle();
      expect(calls.last['cursor'], 'a|3');
      expect(find.text('قهوة 3'), findsOneWidget);
      expect(find.text('قهوة 2'), findsOneWidget);
      expect(find.text('دوّرنا لحد 12 إبريل 2026.'), findsOneWidget);

      // A refusal says why, and keeps what was found and the way on.
      failNext = true;
      await tester.tap(older);
      await tester.pumpAndSettle();
      expect(
        find.text('بتبحث بسرعة شوية. استنى ثواني وجرّب تاني.'),
        findsOneWidget,
      );
      expect(find.text('قهوة 2'), findsOneWidget);

      await tester.tap(older);
      await tester.pumpAndSettle();
      expect(calls.last['cursor'], 'b|2');
      for (final id in [1, 2, 3]) {
        expect(find.text('قهوة $id'), findsOneWidget);
      }
      expect(older, findsNothing);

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
          (_) => sampleSmartProfile(
            profileCompleted: true,
            financialInfo: {'hasFixedSalary': true, 'salaryDay': 25},
          ),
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
              sampleLedgerEntry(
                id: 505,
                amount: '500',
                type: 'transfer',
                category: 'تحويل',
                subCategory: 'دين/سلفة',
                description: 'سلفة قديمة',
                contactId: 42,
                date: '2024-01-10T10:00:00.000Z',
              ),
            ],
            'nextCursor': null,
            'total': null,
          };
        })
        ..answer(
          'expense.searchTransactions',
          (_) => {
            'items': <Object?>[],
            'nextCursor': null,
            'searchedFrom': null,
          },
        );

      final entries = await app.container.read(
        personTransactionsProvider((contactId: 42, name: 'أحمد')).future,
      );
      expect(listInput?['contactId'], 42);
      expect(entries.entries.map((e) => e.id), [505]);
      expect(entries.hasMore, isFalse);
    },
  );

  testWidgets(
    'the older entries that only mention a person can be reached from their sheet',
    (tester) async {
      final api = FakeApi();
      await _openApp(tester, api: api);
      Map<String, Object?> entry(int id, String date, {int? contactId}) =>
          sampleLedgerEntry(
            id: id,
            amount: '500',
            type: 'transfer',
            category: 'تحويل',
            subCategory: 'دين/سلفة',
            description: 'سلفة أحمد $id',
            contactId: contactId,
            date: '${date}T10:00:00.000Z',
          );
      var lists = 0;
      api
        ..answer('expense.list', (_) {
          lists++;
          return {
            'items': [entry(9, '2026-10-01', contactId: 42)],
            'nextCursor': null,
          };
        })
        ..answer('expense.searchTransactions', (input) {
          final cursor = (input! as Map<Object?, Object?>)['cursor'];
          return cursor == null
              ? {
                  'items': <Object?>[],
                  'nextCursor': 'x|8',
                  'searchedFrom': '2026-04-21T10:00:00.000Z',
                }
              : {
                  // The second is linked to somebody else of the same name.
                  'items': [
                    entry(7, '2024-02-01'),
                    entry(6, '2024-01-01', contactId: 43),
                  ],
                  'nextCursor': null,
                  'searchedFrom': '2023-08-01T10:00:00.000Z',
                };
        });

      unawaited(
        showSmartSpendSheet<void>(
          context: tester.element(find.byType(Scaffold).first),
          scrollable: true,
          builder: (_) =>
              const PersonTransactionsSheet(name: 'أحمد', contactId: 42),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('سلفة أحمد 9'), findsOneWidget);
      expect(find.text('سلفة أحمد 7'), findsNothing);

      final older = find.text('دوّر في العمليات الأقدم');
      await tester.ensureVisible(older);
      await tester.tap(older);
      await tester.pumpAndSettle();
      expect(find.text('سلفة أحمد 7'), findsOneWidget);
      expect(find.text('سلفة أحمد 6'), findsNothing);
      expect(older, findsNothing);
      // The linked entries were finished, so they are not read again.
      expect(lists, 1);
    },
  );

  testWidgets(
    'search refreshes after ledger invalidation and retries server even after offline state',
    (tester) async {
      final api = FakeApi();
      final app = await _openApp(tester, api: api);
      var description = 'قهوة قديمة';
      var calls = 0;
      api.answer('expense.searchTransactions', (_) {
        calls++;
        return {
          'items': [
            sampleLedgerEntry(
              id: 707,
              amount: 45,
              category: 'أكل وشرب',
              description: description,
              date: DateTime.utc(2026, 10, 20, 10).toIso8601String(),
            ),
          ],
          'nextCursor': null,
          'searchedFrom': null,
        };
      });

      await tester.tap(find.byIcon(Icons.search_rounded).first);
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).last, 'قهوة');
      await tester.pump(const Duration(milliseconds: 350));
      await tester.pumpAndSettle();
      expect(find.text('قهوة قديمة'), findsOneWidget);
      expect(calls, 1);

      // Edit/refresh invalidates mounted search results.
      description = 'قهوة جديدة';
      invalidateLedgerContainer(app.container);
      await tester.pumpAndSettle();
      expect(find.text('قهوة جديدة'), findsOneWidget);
      expect(calls, 2);

      // Even if networkStatusProvider was marked offline elsewhere, search tries the server first and recovers.
      app.container.read(networkStatusProvider.notifier).unreachable();
      expect(app.container.read(networkStatusProvider), isFalse);
      await tester.tap(find.byIcon(Icons.clear_rounded));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).last, 'قهوه');
      await tester.pump(const Duration(milliseconds: 350));
      await tester.pumpAndSettle();
      expect(calls, 3);
      expect(app.container.read(networkStatusProvider), isTrue);
      expect(find.text('قهوة جديدة'), findsOneWidget);
    },
  );
}
