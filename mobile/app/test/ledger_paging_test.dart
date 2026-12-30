import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ledger/ledger_models.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/ledger/offline/removals.dart';
import 'package:smartspend_app/src/features/ledger/transactions_screen.dart';
import 'package:smartspend_app/src/features/stats/stats_screen.dart';
import 'package:smartspend_app/src/routing/app_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/sample_month.dart';
import 'support/test_app.dart';

/// 100 entries, without the [deleted] ones, answered the way the server pages them: newest first, with where the next
/// page starts (`<iso>|<id>`).
Object? _page(Object? input, [Set<int> deleted = const {}]) {
  final args = input! as Map;
  final limit = args['limit'] as int;
  final rawCursor = args['cursor'] as String?;
  final before = rawCursor == null ? 101 : int.parse(rawCursor.split('|').last);
  final ids = [
    for (var id = before - 1; id >= 1; id--)
      if (!deleted.contains(id)) id,
  ].take(limit).toList();
  return {
    'items': [
      for (final id in ids)
        sampleLedgerEntry(
          id: id,
          amount: '10',
          category: 'أكل وشرب',
          description: 'رقم $id',
          date: '2026-10-18T10:00:00.000Z',
        ),
    ],
    'nextCursor': ids.isNotEmpty && ids.last > 1
        ? '2026-10-18T10:00:00.000Z|${ids.last}'
        : null,
    'total': null,
  };
}

void main() {
  testWidgets('the full list goes on to the first entry ever recorded', (
    tester,
  ) async {
    final api = FakeApi();
    answerSampleMonth(api);
    api
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer('expense.list', _page);
    final app = TestApp(token: 'session-token', api: api);
    await app.pump(tester);
    app.container.read(routerProvider).go(TransactionsScreen.path);
    await tester.pumpAndSettle();

    for (var i = 0; i < 20; i++) {
      await tester.drag(
        find.byType(CustomScrollView).last,
        const Offset(0, -4000),
      );
      await tester.pumpAndSettle();
    }
    expect(find.text('رقم 1'), findsOneWidget);
    final list = app.container.read(allEntriesProvider).requireValue;
    expect(list.entries.map((entry) => entry.id).toSet(), hasLength(100));
    expect(list.hasMore, isFalse);
  });

  group('deleting', () {
    late Set<int> deleted;
    Future<TestApp> open(WidgetTester tester) async {
      deleted = {};
      final api = FakeApi();
      answerSampleMonth(api);
      api
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer('expense.list', (input) => _page(input, deleted))
        ..answer('expense.delete', (input) {
          deleted.add((input! as Map)['id'] as int);
          return {'success': true};
        });
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(TransactionsScreen.path);
      await tester.pumpAndSettle();
      return app;
    }

    ScrollPosition position(WidgetTester tester) => tester
        .state<ScrollableState>(
          find.descendant(
            of: find.byType(TransactionsScreen),
            matching: find.byType(Scrollable),
          ),
        )
        .position;

    testWidgets('a row far back keeps the person where they were', (
      tester,
    ) async {
      final app = await open(tester);
      for (var i = 0; i < 2; i++) {
        await tester.drag(
          find.byType(CustomScrollView).last,
          const Offset(0, -4000),
        );
        await tester.pumpAndSettle();
      }
      final loaded = app.container
          .read(allEntriesProvider)
          .requireValue
          .entries
          .length;
      expect(loaded, greaterThan(60));

      for (final id in [45, 44]) {
        final row = find.text('رقم $id');
        await tester.ensureVisible(row);
        await tester.pumpAndSettle();
        await tester.drag(row, const Offset(500, 0));
        await tester.pumpAndSettle();
        final place = position(tester).pixels;
        expect(place, greaterThan(2000));
        await tester.pump(const Duration(seconds: 10));
        await tester.pumpAndSettle();
        expect(deleted, contains(id));
        expect(find.text('رقم $id'), findsNothing);
        expect(position(tester).pixels, place);
        expect(
          app.container.read(allEntriesProvider).requireValue.entries,
          hasLength(greaterThanOrEqualTo(loaded)),
        );
      }
    });

    testWidgets('clearing the newest rows brings the older ones', (
      tester,
    ) async {
      final app = await open(tester);
      final queue = app.container.read(removalQueueProvider.notifier);
      // From elsewhere, while the list is closed: opening it again finds the older ones.
      app.container.read(routerProvider).go(StatsScreen.path);
      await tester.pumpAndSettle();
      for (var id = 100; id > 70; id--) {
        queue.add((
          kind: RemovalKind.entry,
          id: id,
        ), undoFor: const Duration(seconds: 1));
      }
      await tester.pump(const Duration(seconds: 2));
      await tester.pumpAndSettle();
      expect(deleted, hasLength(30));
      app.container.read(routerProvider).go(TransactionsScreen.path);
      await tester.pumpAndSettle();
      expect(find.byType(EmptyState), findsNothing);
      expect(find.text('رقم 71'), findsNothing);
      expect(find.text('رقم 70'), findsOneWidget);
    });
  });

  testWidgets('a page that did not arrive is asked for again', (tester) async {
    final api = FakeApi();
    answerSampleMonth(api);
    api
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer('expense.list', _page);
    final app = TestApp(token: 'session-token', api: api);
    await app.pump(tester);
    app.container.read(routerProvider).go(TransactionsScreen.path);
    await tester.pumpAndSettle();
    final ProviderContainer container = app.container;
    api.offline = true;
    await container.read(allEntriesProvider.notifier).loadMore();
    expect(container.read(allEntriesProvider).requireValue.hasMore, isTrue);
    api.offline = false;
    await container.read(allEntriesProvider.notifier).loadMore();
    expect(
      container.read(allEntriesProvider).requireValue.entries,
      hasLength(60),
    );
  });

  testWidgets(
    'filtering the full list by a month sends that month date range',
    (tester) async {
      final api = FakeApi();
      answerSampleMonth(api);
      Map<Object?, Object?>? lastInput;
      api
        ..answer('appConfig.get', (_) => {'today': '2026-10-18'})
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer('expense.list', (input) {
          if (input is Map) lastInput = input;
          return _page(input);
        });
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(TransactionsScreen.path);
      await tester.pumpAndSettle();

      await tester.tap(find.byTooltip('صفّي بالشهر'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('مارس'));
      await tester.pumpAndSettle();

      expect(lastInput?['startDate'], '2026-03-01');
      expect(lastInput?['endDate'], '2026-03-31');
      expect(find.text('مارس 2026'), findsOneWidget);
    },
  );

  testWidgets(
    'payday users can still pick the current calendar month on Transactions',
    (tester) async {
      final api = FakeApi();
      answerSampleMonth(api);
      Map<Object?, Object?>? lastInput;
      api
        ..answer('appConfig.get', (_) => {'today': '2026-10-18'})
        ..answer(
          'profile.getSmartProfile',
          (_) => {
            'profileCompleted': true,
            'financialInfo': {'hasFixedSalary': true, 'salaryDay': 25},
          },
        )
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer('expense.list', (input) {
          if (input is Map) lastInput = input;
          return _page(input);
        });
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(TransactionsScreen.path);
      await tester.pumpAndSettle();

      await tester.tap(find.byTooltip('صفّي بالشهر'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('أكتوبر'));
      await tester.pumpAndSettle();

      expect(lastInput?['startDate'], '2026-10-01');
      expect(lastInput?['endDate'], '2026-10-31');
    },
  );

  testWidgets(
    'switching month filter offline shows error instead of stale rows',
    (tester) async {
      final api = FakeApi();
      answerSampleMonth(api);
      api
        ..answer('appConfig.get', (_) => {'today': '2026-10-18'})
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer('expense.list', _page);
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(TransactionsScreen.path);
      await tester.pumpAndSettle();
      expect(find.text('رقم 100'), findsOneWidget);

      api.offline = true;
      await tester.tap(find.byTooltip('صفّي بالشهر'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('مارس'));
      await tester.pumpAndSettle();

      expect(find.text('رقم 100'), findsNothing);
      expect(find.byType(ErrorState), findsOneWidget);
    },
  );

  testWidgets('builds only visible rows when hundreds of entries are loaded', (
    tester,
  ) async {
    final api = FakeApi();
    answerSampleMonth(api);
    api
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer('expense.list', (input) {
        final args = input! as Map;
        final limit = args['limit'] as int;
        final rawCursor = args['cursor'] as String?;
        final before = rawCursor == null
            ? 301
            : int.parse(rawCursor.split('|').last);
        final ids = [for (var id = before - 1; id >= 1; id--) id]
            .take(limit)
            .toList();
        return {
          'items': [
            for (final id in ids)
              sampleLedgerEntry(
                id: id,
                amount: '10',
                category: 'أكل وشرب',
                description: 'صف $id',
                date: '2026-10-18T10:00:00.000Z',
              ),
          ],
          'nextCursor': ids.isNotEmpty && ids.last > 1
              ? '2026-10-18T10:00:00.000Z|${ids.last}'
              : null,
          'total': null,
        };
      });
    final app = TestApp(token: 'session-token', api: api);
    await app.pump(tester);
    app.container.read(routerProvider).go(TransactionsScreen.path);
    await tester.pumpAndSettle();

    // Load 210 entries (7 pages of 30).
    for (var i = 0; i < 6; i++) {
      await app.container.read(allEntriesProvider.notifier).loadMore();
    }
    await tester.pumpAndSettle();

    expect(
      app.container.read(allEntriesProvider).requireValue.entries.length,
      greaterThanOrEqualTo(210),
    );
    // SliverList builds only the viewport slice, never all 210 rows at once.
    expect(find.byType(TransactionRow).evaluate().length, lessThan(40));
  });

  testWidgets(
    'shows offline banner for cached rows and retry footer when loading more fails',
    (tester) async {
      final api = FakeApi();
      answerSampleMonth(api);
      api
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer('expense.list', _page);
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);

      // Seed offline cache with 10 rows and a cursor.
      await app.container
          .read(localLedgerProvider)
          .update(
            (stored) => stored.copyWith(
              recent: LedgerPage(
                entries: [
                  for (var id = 100; id > 90; id--)
                    LedgerEntry(
                      id: id,
                      amount: 10,
                      type: 'expense',
                      category: 'أكل وشرب',
                      description: 'مخبأ $id',
                      date: DateTime.utc(2026, 10, 18, 10),
                    ),
                ],
                nextCursor: '2026-10-18T10:00:00.000Z|91',
              ),
            ),
          );

      api.offline = true;
      app.container.read(routerProvider).go(TransactionsScreen.path);
      await tester.pumpAndSettle();
      expect(find.byType(OfflineBanner), findsOneWidget);
      expect(find.text('مخبأ 100'), findsOneWidget);

      // Go online, refresh, then fail loadMore and retry from the footer.
      api.offline = false;
      app.container.invalidate(allEntriesProvider);
      await tester.pumpAndSettle();
      expect(find.byType(OfflineBanner), findsNothing);

      api.offline = true;
      await app.container.read(allEntriesProvider.notifier).loadMore();
      await tester.pumpAndSettle();
      expect(find.byType(OfflineBanner), findsOneWidget);
      await tester.drag(
        find.byType(CustomScrollView).last,
        const Offset(0, -4000),
      );
      await tester.pumpAndSettle();
      final retryButton = find.widgetWithText(SmartSpendButton, 'جرّب تاني');
      expect(retryButton, findsOneWidget);

      api.offline = false;
      await tester.ensureVisible(retryButton);
      await tester.tap(retryButton);
      await tester.pumpAndSettle();
      expect(
        app.container.read(allEntriesProvider).requireValue.entries,
        hasLength(60),
      );
    },
  );

  testWidgets(
    'refresh keeps loaded depth and hides a row swiped while loading more',
    (tester) async {
      final api = FakeApi();
      answerSampleMonth(api);
      api
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer('expense.list', _page)
        ..answer('expense.delete', (_) => {'success': true});
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(TransactionsScreen.path);
      await tester.pumpAndSettle();

      // Load 90 entries across 3 pages.
      await app.container.read(allEntriesProvider.notifier).loadMore();
      await app.container.read(allEntriesProvider.notifier).loadMore();
      await tester.pumpAndSettle();
      expect(
        app.container.read(allEntriesProvider).requireValue.entries,
        hasLength(90),
      );

      // Swipe row 99 away.
      await tester.drag(find.text('رقم 99'), const Offset(500, 0));
      await tester.pumpAndSettle();
      expect(find.text('رقم 99'), findsNothing);

      // Refreshing ledger (e.g. after edit or return) keeps 90 rows loaded instead of jumping back to 30.
      invalidateLedgerContainer(app.container);
      await tester.pumpAndSettle();
      expect(
        app.container.read(allEntriesProvider).requireValue.entries,
        hasLength(90),
      );
      expect(find.text('رقم 99'), findsNothing);

      // Simulate an in-flight loadMore whose arrival follows a hide: row 98 stays hidden.
      final queue = app.container.read(removalQueueProvider.notifier);
      queue.add((
        kind: RemovalKind.entry,
        id: 98,
      ), undoFor: const Duration(seconds: 10));
      await app.container.read(allEntriesProvider.notifier).loadMore();
      await tester.pumpAndSettle();
      expect(find.text('رقم 98'), findsNothing);
      expect(find.text('رقم 99'), findsNothing);
      expect(
        app.container.read(allEntriesProvider).requireValue.entries,
        hasLength(100),
      );
    },
  );

  testWidgets(
    'invalidateLedgerContainer invalidates active and cached month filters even when another filter has >30 rows',
    (tester) async {
      var revision = 1;
      final api = FakeApi();
      answerSampleMonth(api);
      api
        ..answer('appConfig.get', (_) => {'today': '2026-10-18'})
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer('expense.list', (input) {
          final args = input! as Map;
          final startDate = args['startDate'] as String?;
          if (startDate == '2026-03-01') {
            return {
              'items': [
                sampleLedgerEntry(
                  id: 301,
                  amount: '15',
                  category: 'أكل وشرب',
                  description: 'مارس نسخة $revision',
                  date: '2026-03-10T10:00:00.000Z',
                ),
              ],
              'nextCursor': null,
              'total': null,
            };
          }
          if (startDate == '2026-02-01') {
            return {
              'items': [
                sampleLedgerEntry(
                  id: 201,
                  amount: '20',
                  category: 'أكل وشرب',
                  description: 'فبراير نسخة $revision',
                  date: '2026-02-10T10:00:00.000Z',
                ),
              ],
              'nextCursor': null,
              'total': null,
            };
          }
          final page = _page(input)! as Map<String, Object?>;
          final items = (page['items']! as List<Object?>)
              .cast<Map<String, Object?>>()
              .map(
                (item) => {
                  ...item,
                  'description': '${item['description']} نسخة $revision',
                },
              )
              .toList();
          return {...page, 'items': items};
        });

      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(TransactionsScreen.path);
      await tester.pumpAndSettle();

      // Load 60 rows (> pageSize) on the unfiltered list.
      await app.container.read(allEntriesProvider.notifier).loadMore();
      await tester.pumpAndSettle();
      expect(
        app.container.read(allEntriesProvider).requireValue.entries,
        hasLength(60),
      );

      // Open February (<= 30 rows), then switch active filter to March (<= 30 rows).
      await app.container.read(allEntriesForMonthProvider('2026-02').future);
      app.container
          .read(transactionsMonthFilterProvider.notifier)
          .select('2026-03');
      await tester.pumpAndSettle();
      expect(find.text('مارس نسخة 1'), findsOneWidget);

      // Simulate a new ledger write and refresh.
      revision = 2;
      invalidateLedgerContainer(app.container);
      await tester.pumpAndSettle();

      // Active month filter (March) was invalidated and shows fresh revision 2.
      expect(find.text('مارس نسخة 2'), findsOneWidget);
      // Unfiltered list (> 30 rows) refreshed in place without losing its 60-row depth.
      final allList = app.container
          .read(allEntriesProvider)
          .requireValue
          .entries;
      expect(allList, hasLength(60));
      expect(allList.first.description, contains('نسخة 2'));
      // Previously cached month filter (February) was also invalidated.
      final feb = await app.container.read(
        allEntriesForMonthProvider('2026-02').future,
      );
      expect(feb.entries.single.description, 'فبراير نسخة 2');
    },
  );

  testWidgets(
    'scrolling near retry footer while moreError is set does not re-fire loadMore',
    (tester) async {
      final api = FakeApi();
      answerSampleMonth(api);
      api
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer('expense.list', _page);
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(TransactionsScreen.path);
      await tester.pumpAndSettle();

      api.offline = true;
      await app.container.read(allEntriesProvider.notifier).loadMore();
      await tester.pumpAndSettle();
      expect(
        app.container.read(allEntriesProvider).requireValue.moreError,
        isNotNull,
      );

      final callsBeforeScroll = api.paths
          .where((p) => p == 'expense.list')
          .length;
      for (var i = 0; i < 3; i++) {
        await tester.drag(
          find.byType(CustomScrollView).last,
          const Offset(0, -4000),
        );
        await tester.pumpAndSettle();
      }
      expect(
        api.paths.where((p) => p == 'expense.list').length,
        callsBeforeScroll,
      );
      final retryButton = find.widgetWithText(SmartSpendButton, 'جرّب تاني');
      expect(retryButton, findsOneWidget);

      // Explicitly tapping retry does fire loadMore and recovers.
      api.offline = false;
      await tester.ensureVisible(retryButton);
      await tester.tap(retryButton);
      await tester.pumpAndSettle();
      expect(
        app.container.read(allEntriesProvider).requireValue.entries,
        hasLength(60),
      );
    },
  );

  testWidgets(
    'concurrent refreshInPlace and loadMore never shrink loaded entries or apply stale cursors',
    (tester) async {
      var revision = 1;
      final api = FakeApi();
      answerSampleMonth(api);
      api
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer('expense.list', (input) {
          final page = _page(input)! as Map<String, Object?>;
          final items = (page['items']! as List<Object?>)
              .cast<Map<String, Object?>>()
              .map(
                (item) => {
                  ...item,
                  'description': '${item['description']} v$revision',
                },
              )
              .toList();
          return {...page, 'items': items};
        });
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(TransactionsScreen.path);
      await tester.pumpAndSettle();

      // Load 60 entries first.
      await app.container.read(allEntriesProvider.notifier).loadMore();
      await tester.pumpAndSettle();
      expect(
        app.container.read(allEntriesProvider).requireValue.entries,
        hasLength(60),
      );

      // Case A: refreshInPlace starts while 60 rows are loaded, loadMore finishes first (grows to 90),
      // then refreshInPlace resumes and fetches up to 90 without shrinking back to 60.
      revision = 2;
      final refreshGate = api.hold('expense.list');
      final refreshFuture = app.container
          .read(allEntriesProvider.notifier)
          .refreshInPlace();
      await tester.pump();
      await app.container.read(allEntriesProvider.notifier).loadMore();
      expect(
        app.container.read(allEntriesProvider).requireValue.entries,
        hasLength(90),
      );
      refreshGate.complete();
      await refreshFuture;
      final afterCaseA = app.container.read(allEntriesProvider).requireValue;
      expect(afterCaseA.entries, hasLength(90));
      expect(afterCaseA.entries.first.description, contains('v2'));

      // Case B: loadMore starts and hangs while refreshInPlace completes with revision 3;
      // when the stale loadMore finally completes, its response is dropped cleanly.
      final loadMoreGate = api.hold('expense.list');
      final staleLoadMore = app.container
          .read(allEntriesProvider.notifier)
          .loadMore();
      await tester.pump();
      revision = 3;
      await app.container.read(allEntriesProvider.notifier).refreshInPlace();
      expect(
        app.container
            .read(allEntriesProvider)
            .requireValue
            .entries
            .first
            .description,
        contains('v3'),
      );
      loadMoreGate.complete();
      await staleLoadMore;
      final afterCaseB = app.container.read(allEntriesProvider).requireValue;
      expect(afterCaseB.entries, hasLength(90));
      expect(afterCaseB.entries.first.description, contains('v3'));
      expect(afterCaseB.loadingMore, isFalse);
    },
  );

  testWidgets(
    'failed refreshInPlace keeps loadingMore when a newer loadMore is still in flight, and clears stale ones',
    (tester) async {
      var failRefresh = false;
      final api = FakeApi();
      answerSampleMonth(api);
      api
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer('expense.list', (input) {
          final args = input! as Map;
          if (failRefresh && args['cursor'] == null) {
            throw const TrpcFailure('INTERNAL_SERVER_ERROR', 500, 'failed');
          }
          return _page(input);
        });
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(TransactionsScreen.path);
      await tester.pumpAndSettle();

      // Load 60 entries so refreshInPlace runs in place instead of invalidating.
      await app.container.read(allEntriesProvider.notifier).loadMore();
      await tester.pumpAndSettle();
      expect(
        app.container.read(allEntriesProvider).requireValue.entries,
        hasLength(60),
      );

      // Start refreshInPlace (held), then start a newer loadMore (also held).
      failRefresh = true;
      final refreshGate = api.hold('expense.list');
      final refreshFuture = app.container
          .read(allEntriesProvider.notifier)
          .refreshInPlace();
      await tester.pump();

      final newerLoadMoreGate = api.hold('expense.list');
      final newerLoadMore = app.container
          .read(allEntriesProvider.notifier)
          .loadMore();
      await tester.pump();
      expect(
        app.container.read(allEntriesProvider).requireValue.loadingMore,
        isTrue,
      );

      // When refreshInPlace fails, loadingMore must remain true for the newer in-flight loadMore.
      refreshGate.complete();
      await refreshFuture;
      expect(
        app.container.read(allEntriesProvider).requireValue.loadingMore,
        isTrue,
      );

      // Finishing the newer loadMore commits page 3 and clears loadingMore.
      newerLoadMoreGate.complete();
      await newerLoadMore;
      final afterNewer = app.container.read(allEntriesProvider).requireValue;
      expect(afterNewer.entries, hasLength(90));
      expect(afterNewer.loadingMore, isFalse);

      // Complementary case: an older loadMore started before refreshInPlace is orphaned when refresh fails,
      // so refreshInPlace clears loadingMore instead of leaving the footer spinner stuck.
      final olderLoadMoreGate = api.hold('expense.list');
      final olderLoadMore = app.container
          .read(allEntriesProvider.notifier)
          .loadMore();
      await tester.pump();
      expect(
        app.container.read(allEntriesProvider).requireValue.loadingMore,
        isTrue,
      );

      await app.container.read(allEntriesProvider.notifier).refreshInPlace();
      expect(
        app.container.read(allEntriesProvider).requireValue.loadingMore,
        isFalse,
      );
      olderLoadMoreGate.complete();
      await olderLoadMore;
      expect(
        app.container.read(allEntriesProvider).requireValue.entries,
        hasLength(90),
      );
    },
  );
}
