import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/features/ledger/transactions_screen.dart';
import 'package:smartspend_app/src/routing/app_router.dart';

import 'support/sample_month.dart';
import 'support/test_app.dart';

/// 100 entries answered the way the server pages them: newest first, with where the next page starts.
Object? _page(Object? input) {
  final args = input! as Map;
  final limit = args['limit'] as int;
  final before = args['cursor'] as int? ?? 101;
  final ids = [
    for (var id = before - 1; id >= 1 && id >= before - limit; id--) id,
  ];
  return {
    'items': [
      for (final id in ids)
        {
          'id': id,
          'amount': '10',
          'type': 'expense',
          'category': 'أكل وشرب',
          'description': 'رقم $id',
          'date': '2026-10-18T10:00:00.000Z',
        },
    ],
    'nextCursor': ids.isNotEmpty && ids.last > 1 ? ids.last : null,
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
      await tester.drag(find.byType(ListView).last, const Offset(0, -4000));
      await tester.pumpAndSettle();
    }
    expect(find.text('رقم 1'), findsOneWidget);
    final list = app.container.read(allEntriesProvider).requireValue;
    expect(list.entries.map((entry) => entry.id).toSet(), hasLength(100));
    expect(list.hasMore, isFalse);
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
}
