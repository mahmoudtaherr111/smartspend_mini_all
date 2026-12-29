import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/auth/session_controller.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/ledger/offline/removals.dart';
import 'package:smartspend_app/src/features/ledger/transaction_search_screen.dart';
import 'package:smartspend_app/src/features/ledger/transactions_screen.dart';
import 'package:smartspend_app/src/features/more/more_screen.dart';
import 'package:smartspend_app/src/features/stats/stats_screen.dart';
import 'package:smartspend_app/src/routing/app_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/sample_month.dart';
import 'support/test_app.dart';

final _talabat = find.text(inlineName('Talabat'));
final _undo = find.text('تراجع');

/// The server's ledger with one entry that a delete removes.
FakeApi _api() {
  final api = FakeApi();
  answerSampleMonth(api);
  var there = true;
  Map<String, Object?> entry() => sampleLedgerEntry(
    id: 3,
    amount: '185.00',
    category: 'أكل وشرب',
    description: 'Talabat',
    date: clock.now().toUtc().toIso8601String(),
  );
  return api
    ..answer('localAuth.me', (_) => phoneUser())
    ..answer(
      'expense.list',
      (_) => {
        'items': [if (there) entry()],
        'nextCursor': null,
      },
    )
    ..answer(
      'expense.searchTransactions',
      (_) => {
        'items': [if (there) entry()],
        'nextCursor': null,
        'searchedFrom': null,
      },
    )
    ..answer('expense.getById', (_) => there ? entry() : null)
    ..answer('expense.delete', (_) {
      if (!there) throw const TrpcFailure('NOT_FOUND', 404, 'gone');
      there = false;
      return {'success': true};
    });
}

Future<TestApp> _open(
  WidgetTester tester,
  FakeApi api, {
  TestApp? after,
}) async {
  final app = TestApp(
    token: 'session-token',
    api: api,
    ledgerStore: after?.ledgerStore,
  );
  await app.pump(tester);
  return app;
}

Future<void> _swipeFromFullList(WidgetTester tester, TestApp app) async {
  app.container.read(routerProvider).go(TransactionsScreen.path);
  await tester.pumpAndSettle();
  await tester.drag(_talabat, const Offset(500, 0));
  await tester.pumpAndSettle();
  expect(_talabat, findsNothing);
}

/// The app process ends: nothing in memory is left.
Future<void> _kill(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump();
}

int _deletes(FakeApi api) =>
    api.paths.where((path) => path == 'expense.delete').length;

void main() {
  testWidgets('a swiped entry is deleted when its undo ends by itself', (
    tester,
  ) async {
    final api = _api();
    final app = await _open(tester, api);
    await _swipeFromFullList(tester, app);
    expect(_undo.hitTestable(), findsOneWidget);
    expect(_deletes(api), 0);
    expect(app.ledgerStore.ledger.removals.single.id, 3);

    await tester.pump(const Duration(seconds: 10));
    await tester.pumpAndSettle();
    expect(find.byType(SnackBar), findsNothing);
    expect(_deletes(api), 1);
    expect(app.ledgerStore.ledger.removals, isEmpty);
    expect(_talabat, findsNothing);
  });

  testWidgets('leaving the screen does not lose the deletion', (tester) async {
    final api = _api();
    final app = await _open(tester, api);
    await _swipeFromFullList(tester, app);
    app.container.read(routerProvider).go(StatsScreen.path);
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.close).hitTestable());
    await tester.pumpAndSettle();
    expect(_deletes(api), 1);
    app.container.read(routerProvider).go(TransactionsScreen.path);
    await tester.pumpAndSettle();
    expect(_talabat, findsNothing);
  });

  testWidgets('closing the app during the undo does not bring the entry back', (
    tester,
  ) async {
    final api = _api();
    final first = await _open(tester, api);
    await _swipeFromFullList(tester, first);
    await _kill(tester);
    expect(_deletes(api), 0);

    // The start after it never shows the entry, and tells the server.
    final list = api.hold('expense.delete');
    final second = await _open(tester, api, after: first);
    expect(_talabat, findsNothing);
    list.complete();
    await tester.pumpAndSettle();
    expect(_deletes(api), 1);
    expect(second.ledgerStore.ledger.removals, isEmpty);
  });

  testWidgets('going to the background sends it at once', (tester) async {
    final api = _api();
    final app = await _open(tester, api);
    await _swipeFromFullList(tester, app);
    for (final state in [
      AppLifecycleState.inactive,
      AppLifecycleState.hidden,
      AppLifecycleState.paused,
    ]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await tester.pump(const Duration(milliseconds: 100));
    expect(_deletes(api), 1);
    for (final state in [
      AppLifecycleState.hidden,
      AppLifecycleState.inactive,
      AppLifecycleState.resumed,
    ]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await tester.pumpAndSettle();
    // There is nothing left to undo, so nothing offers it.
    expect(_undo, findsNothing);
    expect(_deletes(api), 1);
  });

  testWidgets('a deletion made without a network waits for it, through closing '
      'the app', (tester) async {
    final api = _api();
    final first = await _open(tester, api);
    first.container.read(routerProvider).go(TransactionsScreen.path);
    await tester.pumpAndSettle();
    api.offline = true;
    await tester.drag(_talabat, const Offset(500, 0));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 11));
    await tester.pumpAndSettle();
    expect(find.byType(SnackBar), findsNothing);
    expect(_talabat, findsNothing);
    expect(first.ledgerStore.ledger.removals.single.id, 3);

    await _kill(tester);
    final second = await _open(tester, api, after: first);
    expect(_talabat, findsNothing);
    api.offline = false;
    second.connection.add(true);
    await tester.pumpAndSettle();
    expect(_deletes(api), 1);
    expect(second.ledgerStore.ledger.removals, isEmpty);
  });

  testWidgets('an undo keeps the entry and the server never hears of it', (
    tester,
  ) async {
    final api = _api();
    final app = await _open(tester, api);
    await _swipeFromFullList(tester, app);
    await tester.tap(_undo);
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 15));
    expect(_talabat, findsOneWidget);
    expect(_deletes(api), 0);
    expect(app.ledgerStore.ledger.removals, isEmpty);
  });

  testWidgets(
    'an entry the server refuses to delete comes back with a notice',
    (tester) async {
      final api = _api()
        ..answer(
          'expense.delete',
          (_) => throw const TrpcFailure('FORBIDDEN', 403, 'no'),
        );
      final app = await _open(tester, api);
      await _swipeFromFullList(tester, app);
      await tester.pump(const Duration(seconds: 10));
      await tester.pumpAndSettle();
      expect(_talabat, findsOneWidget);
      expect(find.byType(SnackBar), findsOneWidget);
      expect(app.ledgerStore.ledger.removals, isEmpty);
    },
  );

  testWidgets(
    'an entry the server keeps failing on does not hold the others back',
    (tester) async {
      final reached = <int>[];
      var status = 500;
      final api = _api()
        ..answer('expense.delete', (input) {
          final id = (input! as Map)['id'] as int;
          reached.add(id);
          if (id == 1) throw TrpcFailure('SERVER', status, 'failed');
          return {'success': true};
        });
      final app = await _open(tester, api);
      final queue = app.container.read(removalQueueProvider.notifier);
      Future<int?> unsent() async {
        int? left;
        unawaited(queue.unsent().then((count) => left = count));
        await tester.pumpAndSettle();
        return left;
      }

      for (final id in [1, 2]) {
        queue.add((
          kind: RemovalKind.entry,
          id: id,
        ), undoFor: const Duration(seconds: 5));
      }
      expect(await unsent(), 1);
      expect(reached, [1, 2]);
      expect(app.ledgerStore.ledger.removals.single.id, 1);

      // A server that is not there is not asked again and again in one round.
      status = 503;
      reached.clear();
      queue.add((
        kind: RemovalKind.entry,
        id: 3,
      ), undoFor: const Duration(seconds: 5));
      expect(await unsent(), 2);
      expect(reached, [1]);
      await tester.pumpAndSettle();
    },
  );

  testWidgets('signing out deletes what was swiped a moment before', (
    tester,
  ) async {
    final api = _api();
    final app = await _open(tester, api);
    await _swipeFromFullList(tester, app);
    await app.container.read(sessionProvider.notifier).signOut();
    await tester.pumpAndSettle();
    expect(_deletes(api), 1);
    expect(
      api.paths.indexOf('expense.delete'),
      lessThan(api.paths.indexOf('localAuth.logout')),
    );
  });

  testWidgets('signing out without a network says the deletion would be lost', (
    tester,
  ) async {
    final api = _api();
    final app = await _open(tester, api);
    await _swipeFromFullList(tester, app);
    api.offline = true;
    await tester.pump(const Duration(seconds: 11));
    app.container.read(routerProvider).go(MoreScreen.path);
    await tester.pumpAndSettle();
    final signOut = find.text('تسجيل الخروج');
    await tester.scrollUntilVisible(
      signOut,
      300,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.ensureVisible(signOut);
    await tester.pumpAndSettle();
    await tester.tap(signOut);
    await tester.pumpAndSettle();
    expect(find.textContaining('مسحت عملية بدون نت'), findsOneWidget);
    await tester.tap(find.text('استنى'));
    await tester.pumpAndSettle();
    expect(app.session, isA<SignedIn>());
    expect(app.ledgerStore.ledger.removals.single.id, 3);
  });

  group('from the page of a transaction opened from search', () {
    Future<TestApp> deleteFromPage(WidgetTester tester, FakeApi api) async {
      final app = await _open(tester, api);
      app.container.read(routerProvider).go(StatsScreen.path);
      await tester.pumpAndSettle();
      unawaited(
        app.container.read(routerProvider).push(TransactionSearchScreen.path),
      );
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).last, 'Tal');
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();
      await tester.tap(_talabat.last);
      await tester.pumpAndSettle();
      final delete = find.text('مسح العملية');
      await tester.scrollUntilVisible(
        delete,
        200,
        scrollable: find.byType(Scrollable).last,
      );
      await tester.ensureVisible(delete);
      await tester.pumpAndSettle();
      await tester.tap(delete);
      await tester.pumpAndSettle();
      expect(find.byType(TransactionSearchScreen), findsOneWidget);
      expect(_talabat, findsNothing);
      return app;
    }

    testWidgets('the undo is on the screen, and the entry is deleted', (
      tester,
    ) async {
      final api = _api();
      await deleteFromPage(tester, api);
      expect(_undo.hitTestable(), findsOneWidget);
      await tester.pump(const Duration(seconds: 10));
      await tester.pumpAndSettle();
      expect(find.byType(SnackBar, skipOffstage: false), findsNothing);
      expect(_deletes(api), 1);
    });

    testWidgets('the undo brings it back', (tester) async {
      final api = _api();
      await deleteFromPage(tester, api);
      await tester.tap(_undo.hitTestable());
      await tester.pumpAndSettle();
      expect(_talabat, findsWidgets);
      await tester.pump(const Duration(seconds: 15));
      expect(_deletes(api), 0);
    });
  });

  testWidgets('deleted from its page opened on the record tab, the notice sits '
      'above the sentence box', (tester) async {
    final api = _api();
    await _open(tester, api);
    await tester.ensureVisible(_talabat);
    await tester.pumpAndSettle();
    await tester.tap(_talabat);
    await tester.pumpAndSettle();
    final delete = find.text('مسح العملية');
    await tester.scrollUntilVisible(
      delete,
      200,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.pumpAndSettle();
    await tester.tap(delete);
    await tester.pumpAndSettle();
    expect(_undo.hitTestable(), findsOneWidget);
    expect(
      tester.getRect(find.byType(SnackBar)).bottom,
      lessThanOrEqualTo(tester.getRect(find.byType(TextField)).top + 1),
    );
    await tester.pump(const Duration(seconds: 10));
    await tester.pumpAndSettle();
    expect(_deletes(api), 1);
  });

  group('a sentence waiting to be sent', () {
    int saves(FakeApi api) =>
        api.paths.where((path) => path == 'expense.create').length;

    Future<(TestApp, FakeApi)> dismissed(WidgetTester tester) async {
      final api = _api()
        ..answer(
          'ai.parseExpense',
          (_) => {
            'text': 'قهوة 50',
            'decision': 'auto_save',
            'classificationLogId': 5,
            'items': [
              {
                'amount': 50,
                'type': 'expense',
                'category': 'أكل وشرب',
                'subCategory': 'عام',
              },
            ],
          },
        )
        ..answer('expense.create', (_) => {'id': 9});
      final app = await _open(tester, api);
      api.offline = true;
      await tester.enterText(find.byType(TextField), 'قهوة 50');
      await tester.tap(find.byTooltip('ابعت'));
      await tester.pumpAndSettle();
      final id = app.ledgerStore.ledger.outbox.single.id;
      await tester.tap(find.byKey(ValueKey('pending-dismiss-outbox-$id')));
      await tester.pumpAndSettle();
      return (app, api);
    }

    testWidgets('is not sent once it is deleted', (tester) async {
      final (app, api) = await dismissed(tester);
      expect(app.ledgerStore.ledger.outbox, isEmpty);
      expect(_undo, findsOneWidget);
      api.offline = false;
      app.connection.add(true);
      await tester.pump(const Duration(seconds: 12));
      await tester.pumpAndSettle();
      expect(saves(api), 0);
      expect(find.byType(SnackBar), findsNothing);
    });

    testWidgets('waits again after an undo, and is sent', (tester) async {
      final (app, api) = await dismissed(tester);
      await tester.tap(_undo);
      await tester.pumpAndSettle();
      expect(app.ledgerStore.ledger.outbox.single.text, 'قهوة 50');
      api.offline = false;
      app.connection.add(true);
      await tester.pumpAndSettle();
      expect(saves(api), 1);
      expect(app.ledgerStore.ledger.outbox, isEmpty);
    });
  });
}
