import 'dart:async';

import 'package:bank_capture/bank_capture.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/features/auth/auth_api.dart';
import 'package:smartspend_app/src/features/auth/session_controller.dart';
import 'package:smartspend_app/src/features/auth/sign_in_screen.dart';
import 'package:smartspend_app/src/features/ledger/record_screen.dart';
import 'package:smartspend_app/src/features/ledger/transaction_search_screen.dart';
import 'package:smartspend_app/src/features/support/help_center_screen.dart';
import 'package:smartspend_app/src/routing/app_router.dart';

import 'support/sample_calendar.dart';
import 'support/sample_commitments.dart';
import 'support/sample_money.dart';
import 'support/sample_month.dart';
import 'support/test_app.dart';

const _marked = {'title', 'description', 'name', 'message', 'content'};

/// The answer with every text a person could have written followed by [mark].
Object? _markTexts(Object? answer, String mark) => switch (answer) {
  final Map<Object?, Object?> map => {
    for (final MapEntry(:key, :value) in map.entries)
      '$key': value is String && _marked.contains(key)
          ? '$value$mark'
          : _markTexts(value, mark),
  },
  final List<Object?> list => [for (final item in list) _markTexts(item, mark)],
  _ => answer,
};

SignedInAnswer _answer(int id, {AccountKind kind = AccountKind.phone}) =>
    SignedInAnswer(
      token: 'token-$id',
      user: AppUser.fromJson({...phoneUser(), 'id': id}, kind),
    );

/// Every screen a signed-in person can open from the tabs, and the search that sits above them.
const _screens = [
  '/record',
  '/record/transactions',
  '/stats',
  '/ai',
  '/calendar',
  '/commitments',
  '/notifications',
  '/more',
  '/more/wallets',
  '/more/contacts',
  '/more/budgets',
  '/more/goals',
  '/more/seasons',
  '/more/plan',
  '/more/help',
  '/more/business',
  '/more/sessions',
];

void main() {
  testWidgets(
    'the next account on the phone sees nothing of the previous one, on '
    'any tab',
    (tester) async {
      const mine = '◆A';
      const theirs = '◆B';
      var mark = mine;
      var userId = 42;
      final api = FakeApi();
      answerSampleMonth(api);
      answerSampleMoney(api);
      answerSampleCalendar(api);
      answerSampleCommitments(api);
      api
        ..answer('localAuth.me', (_) => {...phoneUser(), 'id': userId})
        ..answer(
          'expense.searchTransactions',
          (_) => {
            'items': [
              {
                'id': 1,
                'amount': '185.00',
                'type': 'expense',
                'category': 'أكل وشرب',
                'description': 'Talabat',
                'date': '2026-10-18T10:00:00.000Z',
              },
            ],
          },
        )
        ..answer(
          'budget.list',
          (_) => {
            'budgets': [
              {
                'id': 1,
                'title': 'مصيف',
                'monthlyLimit': '1000',
                'currentSpent': 0,
                'percentage': 0,
                'isExceeded': false,
                'isNearLimit': false,
                'cycleStart': '2026-09-30T22:00:00.000Z',
                'cycleEnd': '2026-10-31T22:00:00.000Z',
              },
            ],
          },
        )
        ..answer(
          'chat.getConversations',
          (_) => [
            {'id': 5, 'title': 'مصاريف الشهر', 'updatedAt': '2026-10-18'},
          ],
        )
        ..decorate = (answer) => _markTexts(answer, mark);
      final app = TestApp(token: 'token-42', api: api);
      await app.pump(tester);

      // Kept alive behind another tab counts as shown: one tap brings it back.
      bool shows(String mark, {bool behind = true}) => find
          .textContaining(mark, findRichText: true, skipOffstage: !behind)
          .evaluate()
          .isNotEmpty;

      Future<void> open(String path) async {
        final router = app.container.read(routerProvider)..go('/record');
        await tester.pumpAndSettle();
        router.go(path);
        await tester.pumpAndSettle();
      }

      Future<Set<String>> walk(String mark) async {
        final seen = <String>{};
        for (final path in _screens) {
          await open(path);
          if (shows(mark, behind: false)) seen.add(path);
        }
        unawaited(
          app.container.read(routerProvider).push(TransactionSearchScreen.path),
        );
        await tester.pumpAndSettle();
        await tester.enterText(find.byType(TextField).last, 'Tal');
        await tester.pump(const Duration(milliseconds: 400));
        await tester.pumpAndSettle();
        if (shows(mark, behind: false)) seen.add(TransactionSearchScreen.path);
        return seen;
      }

      final first = await walk(mine);
      // The walk proves something only where the first person's texts were on the screen.
      expect(
        first,
        containsAll([
          '/record',
          '/record/transactions',
          '/stats',
          '/commitments',
          '/more/wallets',
          '/more/contacts',
          '/more/budgets',
          '/more/goals',
          '/search',
        ]),
      );

      final asked = {...api.paths};
      final left = api.calls.length;
      await app.container.read(sessionProvider.notifier).signOut();
      await tester.pumpAndSettle();
      expect(find.byType(SignInScreen), findsOneWidget);
      expect(shows(mine), isFalse);

      mark = theirs;
      userId = 999;
      final before = api.calls.length;
      await app.container.read(sessionProvider.notifier).signIn(_answer(999));
      await tester.pumpAndSettle();

      for (final path in _screens) {
        await open(path);
        expect(shows(mine), isFalse, reason: '$path shows the previous person');
        if (first.contains(path)) {
          expect(
            shows(theirs, behind: false),
            isTrue,
            reason: '$path was not loaded again',
          );
        }
      }
      expect(await walk(theirs), containsAll(first));
      expect(shows(mine), isFalse);
      // Nothing at all was answered from what the first person had loaded, on the screens that show no words too.
      expect({
        for (final call in api.calls.skip(left)) call.path,
      }, containsAll(asked));
      expect(
        {for (final call in api.calls.skip(before)) call.token},
        {'token-999'},
      );
    },
  );

  testWidgets('an account that takes over without a sign-out starts afresh', (
    tester,
  ) async {
    final api = FakeApi();
    answerSampleMonth(api);
    api.answer('localAuth.me', (_) => phoneUser());
    final app = TestApp(token: 'token-42', api: api);
    await app.pump(tester);
    final first = app.container;
    final before = api.calls.length;
    api.answer('localAuth.me', (_) => {...phoneUser(), 'id': 999});
    await first.read(sessionProvider.notifier).signIn(_answer(999));
    await tester.pumpAndSettle();
    expect(app.container, isNot(same(first)));
    expect((app.session as SignedIn).user?.id, 999);
    expect(find.byType(RecordScreen), findsOneWidget);
    expect(
      {
        for (final call in api.calls.skip(before))
          if (call.path == 'expense.list') call.token,
      },
      {'token-999'},
    );
  });

  testWidgets('an answer that arrives after its account left is dropped', (
    tester,
  ) async {
    final api = FakeApi();
    answerSampleMonth(api);
    api.answer('localAuth.me', (_) => phoneUser());
    final app = TestApp(token: 'token-42', api: api);
    final late = api.hold('expense.list');
    await app.pump(tester, settle: false);
    await tester.pump(const Duration(milliseconds: 100));
    unawaited(app.container.read(sessionProvider.notifier).signOut());
    for (var i = 0; i < 5; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(find.byType(SignInScreen), findsOneWidget);
    late.complete();
    await tester.pumpAndSettle();
    expect(app.ledgerStore.ledger.recent, isNull);
  });

  testWidgets('the phone keeps its language and theme through a sign-out', (
    tester,
  ) async {
    final api = FakeApi();
    answerSampleMonth(api);
    api.answer('localAuth.me', (_) => phoneUser());
    final app = TestApp(token: 'token-42', api: api);
    await app.pump(tester);
    await app.container
        .read(languageProvider.notifier)
        .choose(AppLanguage.english);
    await app.container
        .read(themeModeProvider.notifier)
        .choose(ThemeChoice.dark);
    await app.container.read(sessionProvider.notifier).signOut();
    await tester.pumpAndSettle();
    expect(app.container.read(languageProvider), AppLanguage.english);
    expect(app.container.read(themeModeProvider), ThemeChoice.dark);
    expect(
      Directionality.of(tester.element(find.byType(SignInScreen))),
      TextDirection.ltr,
    );
  });

  testWidgets('a call the server refuses while signing out leaves nothing '
      'behind', (tester) async {
    final api = FakeApi();
    answerSampleMonth(api);
    api
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer(
        'localAuth.logout',
        (_) => throw const TrpcFailure('UNAUTHORIZED', 401, 'no session'),
      );
    final app = TestApp(token: 'token-42', api: api);
    await app.pump(tester);
    expect(app.ledgerStore.ledger.recent, isNotNull);
    await app.container.read(sessionProvider.notifier).signOut();
    await tester.pumpAndSettle();
    expect((app.session as SignedOut).expired, isFalse);
    expect(app.ledgerStore.ledger.recent, isNull);
    expect(app.bankCapture.disconnects, 1);
  });

  group('after a session ends', () {
    CaptureSetup setupOf(String owner) => CaptureSetup(
      baseUrl: 'http://localhost:3000',
      deviceToken: 'cap_test',
      ownerKey: owner,
      language: 'ar',
    );

    Future<TestApp> expired(WidgetTester tester) async {
      final api = FakeApi();
      answerSampleMonth(api);
      api.answer('localAuth.me', (_) => phoneUser());
      final app = TestApp(token: 'token-42', api: api);
      await app.bankCapture.connect(setupOf('local:42'));
      app.preferences.preferences = const DevicePreferences(
        supportDraft: SupportDraft(
          accountKey: 'phone:42',
          subject: 'مشكلة في المرتب',
          message: 'مرتبي 9,000 ومش ظاهر',
        ),
      );
      await app.pump(tester);
      await app.container.read(sessionProvider.notifier).expire();
      await tester.pumpAndSettle();
      // Still there for the same person coming back.
      expect(app.bankCapture.setup, isNotNull);
      return app;
    }

    testWidgets('bank messages stop when someone else signs in', (
      tester,
    ) async {
      final app = await expired(tester);
      app.api.answer(
        'localAuth.me',
        (_) => throw const TrpcFailure('INTERNAL', 500, 'later'),
      );
      await app.container
          .read(sessionProvider.notifier)
          .signIn(_answer(42, kind: AccountKind.google));
      await tester.pumpAndSettle();
      expect(app.bankCapture.disconnects, 1);
      expect(app.bankCapture.setup, isNull);
    });

    testWidgets('bank messages go on for the same person', (tester) async {
      final app = await expired(tester);
      await app.container.read(sessionProvider.notifier).signIn(_answer(42));
      await tester.pumpAndSettle();
      expect(app.bankCapture.disconnects, 0);
      expect(app.bankCapture.setup?.ownerKey, 'local:42');
      expect(app.preferences.preferences.supportDraft.isEmpty, isFalse);
    });

    testWidgets('a message to support that was never sent is not shown to '
        'someone else', (tester) async {
      final app = await expired(tester);
      app.api.answer('localAuth.me', (_) => {...phoneUser(), 'id': 999});
      await app.container.read(sessionProvider.notifier).signIn(_answer(999));
      await tester.pumpAndSettle();
      app.container.read(routerProvider).go(HelpCenterScreen.path);
      await tester.pumpAndSettle();
      expect(find.textContaining('مرتبي'), findsNothing);
      expect(app.preferences.preferences.supportDraft.isEmpty, isTrue);
    });
  });

  testWidgets('signing out forgets the message to support that was typed', (
    tester,
  ) async {
    final api = FakeApi();
    answerSampleMonth(api);
    api.answer('localAuth.me', (_) => phoneUser());
    final app = TestApp(token: 'token-42', api: api);
    await app.pump(tester);
    app.container.read(routerProvider).go(HelpCenterScreen.path);
    await tester.pumpAndSettle();
    final fields = find.byType(TextField, skipOffstage: false);
    await tester.ensureVisible(fields.last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, 'رقمي 01012345678');
    await tester.pump(const Duration(milliseconds: 600));
    await tester.pumpAndSettle();
    final draft = app.preferences.preferences.supportDraft;
    expect(draft.message, 'رقمي 01012345678');
    expect(draft.accountKey, 'phone:42');
    await app.container.read(sessionProvider.notifier).signOut();
    await tester.pumpAndSettle();
    expect(app.preferences.preferences.supportDraft.isEmpty, isTrue);
  });
}
