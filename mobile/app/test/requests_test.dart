// What the app asks the server for: once each as it opens, nothing while nothing happens, one small question when it
// comes back, and after a save only what the save changed.
import 'dart:convert';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ai/ai_providers.dart';
import 'package:smartspend_app/src/features/capture/capture_activity_watcher.dart';
import 'package:smartspend_app/src/features/infrastructure/return_refresh.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/routing/app_router.dart';

import 'support/sample_month.dart';
import 'support/test_app.dart';

/// What the record tab shows of the ledger.
const _ledger = [
  'commitments.overview',
  'expense.getMonthSummary',
  'expense.getPendingClarifications',
  'expense.list',
];

final _refProvider = Provider<Ref>((ref) => ref);

/// A session token as the server signs it, for a phone account.
final _token = [
  'h',
  base64Url.encode(
    utf8.encode(jsonEncode({'userId': 42, 'userType': 'local'})),
  ),
  's',
].join('.');

/// A signed-in person with bank messages on, whose records the test can change.
class _Phone {
  _Phone(this.tester) {
    answerSampleMonth(api);
    api
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer('pro.myPlan', (_) => {'plan': 'free'})
      ..answer('ads.list', (_) => <Object?>[])
      ..answer(
        'appConfig.get',
        (_) => {'today': today, 'ledgerVersion': version},
      )
      ..answer(
        'expense.getMonthSummary',
        (_) => {
          'totalIncome': 0,
          'totalExpense': 100,
          'count': 1,
          'ledgerVersion': version,
        },
      )
      ..answer('profile.getSmartProfile', (_) => profile)
      ..answer(
        'commitments.questions',
        (_) => {'today': today, 'dueChecks': <Object?>[], 'links': <Object?>[]},
      )
      ..answer(
        'commitments.overview',
        (_) => {
          'today': today,
          'due': <Object?>[],
          'items': <Object?>[],
          'summary': {
            'dueThisMonth': 0,
            'paidThisMonth': 0,
            'leftThisMonth': 0,
            'overdue': 0,
            'installmentsLeft': 0,
          },
        },
      )
      ..answer('commitments.month', (_) => <Object?>[])
      ..answer(
        'coach.overview',
        (_) => {
          'today': today,
          'position': {
            'untilIsPayday': false,
            'until': today,
            'days': 0,
            'wallets': {'total': 0, 'count': 0, 'unknownAge': 0},
            'duesKnown': 0,
            'freeBeforeIncome': null,
            'incomeConfirmed': 0,
            'incomeEstimated': 0,
          },
          'due': <Object?>[],
          'settlements': <Object?>[],
          'plan': null,
        },
      )
      ..answer('capture.nextQuestion', (_) => null)
      ..answer(
        'capture.status',
        (_) => {
          'enabled': true,
          'mode': 'automatic',
          'questionsEnabled': true,
          'consent': {'capture': true, 'aiReading': true},
          'consentTextVersion': '2026-12-24',
        },
      )
      ..answer(
        'capture.activity',
        (_) => [
          for (final MapEntry(:key, :value) in messages.entries)
            {'key': key, 'state': value, 'eventId': 1, 'amountEgp': 100},
        ],
      );
  }

  final WidgetTester tester;
  final api = FakeApi();
  late final app = TestApp(token: _token, api: api);
  int version = 1;
  String today = '2026-12-22';
  Map<String, Object?> profile = sampleSmartProfile();
  Map<String, String> messages = {'event:1': 'recorded'};

  Future<void> open() async {
    tester.view.physicalSize = const Size(900, 2400);
    addTearDown(tester.view.reset);
    await app.pump(tester);
    await pass(const Duration(seconds: 5));
  }

  Future<void> pass(Duration time) async {
    for (var left = time; left > Duration.zero;) {
      final step = left < const Duration(seconds: 5)
          ? left
          : const Duration(seconds: 5);
      await tester.pump(step);
      left -= step;
    }
    await tester.pump();
  }

  Future<void> away(Duration time) async {
    for (final state in [
      AppLifecycleState.inactive,
      AppLifecycleState.hidden,
      AppLifecycleState.paused,
    ]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await pass(time);
    for (final state in [
      AppLifecycleState.hidden,
      AppLifecycleState.inactive,
      AppLifecycleState.resumed,
    ]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await pass(const Duration(seconds: 2));
  }

  /// What was asked while [run] ran, in the order of the alphabet.
  Future<List<String>> asked(Future<void> Function() run) async {
    final from = api.paths.length;
    await run();
    return api.paths.sublist(from)..sort();
  }

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 60));
  }
}

void main() {
  testWidgets('opening asks for each thing once', (tester) async {
    final phone = _Phone(tester);
    final asked = await phone.asked(phone.open);
    expect(asked, [
      'ads.list',
      'ai.getUserLimits',
      'appConfig.get',
      'capture.activity',
      'capture.status',
      'commitments.overview',
      'commitments.questions',
      'expense.getMonthSummary',
      'expense.getPendingClarifications',
      'expense.list',
      'localAuth.me',
      'privacy.aiConsent',
      'pro.myPlan',
      'profile.getSmartProfile',
    ]);
    await phone.close();
  });

  testWidgets(
    'opened without a network, the profile is asked for once it is back',
    (tester) async {
      final phone = _Phone(tester)..api.offline = true;
      await phone.open();
      phone.api.offline = false;
      phone.app.connection.add(true);
      phone.app.container.invalidate(recentEntriesProvider);
      final asked = await phone.asked(
        () => phone.pass(const Duration(seconds: 5)),
      );
      expect(
        asked.where((path) => path == 'profile.getSmartProfile'),
        hasLength(1),
      );
      await phone.close();
    },
  );

  testWidgets('an open app asks nothing while nothing happens', (tester) async {
    final phone = _Phone(tester);
    await phone.open();
    expect(
      await phone.asked(() => phone.pass(const Duration(minutes: 4))),
      isEmpty,
    );
    // What another phone sent is looked for now and then, on the tab that says so.
    expect(await phone.asked(() => phone.pass(CaptureActivityWatcher.quiet)), [
      'capture.activity',
    ]);
    phone.app.container.read(routerProvider).go('/calendar');
    await phone.pass(const Duration(seconds: 5));
    phone.app.bankCapture.lastCaptureAt = clock.now().millisecondsSinceEpoch;
    expect(
      await phone.asked(() => phone.pass(const Duration(minutes: 20))),
      isEmpty,
    );
    await phone.close();
  });

  testWidgets('a message this phone caught is asked for until it is recorded', (
    tester,
  ) async {
    final phone = _Phone(tester);
    await phone.open();
    await phone.pass(const Duration(minutes: 1));
    phone.app.bankCapture.lastCaptureAt = clock.now().millisecondsSinceEpoch;
    // It has not reached the server at the first question, and is being read at the second.
    expect(await phone.asked(() => phone.pass(CaptureActivityWatcher.look)), [
      'capture.activity',
    ]);
    phone.messages = {'job:2': 'processing', ...phone.messages};
    expect(await phone.asked(() => phone.pass(const Duration(seconds: 30))), [
      'capture.activity',
    ]);
    phone
      ..messages = {'event:2': 'recorded', 'event:1': 'recorded'}
      ..version = 2;
    final asked = await phone.asked(
      () => phone.pass(const Duration(seconds: 60)),
    );
    expect(asked, ['capture.activity', ..._ledger, 'profile.getSmartProfile']);
    expect(
      await phone.asked(() => phone.pass(const Duration(minutes: 4))),
      isEmpty,
    );
    await phone.close();
  });

  group('coming back', () {
    testWidgets('from a glance asks nothing', (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      for (final seconds in [2, 50]) {
        expect(
          await phone.asked(() => phone.away(Duration(seconds: seconds))),
          isEmpty,
        );
      }
      await phone.close();
    });

    testWidgets('with nothing new asks one small question', (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      expect(await phone.asked(() => phone.away(const Duration(minutes: 4))), [
        'appConfig.get',
      ]);
      await phone.close();
    });

    testWidgets('after a record from elsewhere loads the ledger once', (
      tester,
    ) async {
      final phone = _Phone(tester);
      await phone.open();
      phone.version = 2;
      expect(await phone.asked(() => phone.away(const Duration(minutes: 2))), [
        'appConfig.get',
        ..._ledger,
        'profile.getSmartProfile',
      ]);
      expect(await phone.asked(() => phone.away(const Duration(minutes: 2))), [
        'appConfig.get',
      ]);
      await phone.close();
    });

    testWidgets('to a message caught meanwhile asks for it at once', (
      tester,
    ) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.pass(const Duration(minutes: 2));
      phone.app.bankCapture.lastCaptureAt = clock.now().millisecondsSinceEpoch;
      phone.messages = {'event:2': 'recorded', ...phone.messages};
      expect(await phone.asked(() => phone.away(const Duration(seconds: 10))), [
        'capture.activity',
        ..._ledger,
        'profile.getSmartProfile',
      ]);
      await phone.close();
    });

    testWidgets('after hours loads what the screen shows, each thing once', (
      tester,
    ) async {
      final phone = _Phone(tester);
      await phone.open();
      final asked = await phone.asked(
        () => phone.away(ReturnRefresh.keeps * 1.5),
      );
      expect(asked, [
        'appConfig.get',
        'capture.activity',
        'capture.status',
        ..._ledger,
        'pro.myPlan',
        'profile.getSmartProfile',
      ]);
      await phone.close();
    });

    testWidgets('without a network keeps what is shown', (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      phone.api.offline = true;
      expect(
        await phone.asked(() => phone.away(const Duration(minutes: 2))),
        isEmpty,
      );
      phone.api.offline = false;
      expect(await phone.asked(() => phone.away(const Duration(minutes: 2))), [
        'appConfig.get',
      ]);
      await phone.close();
    });

    testWidgets('offline says so, and loads what changed once it is back', (
      tester,
    ) async {
      for (final heard in [true, false]) {
        final phone = _Phone(tester);
        await phone.open();
        bool online() => phone.app.container.read(networkStatusProvider);
        phone.api.offline = true;
        await phone.away(const Duration(hours: 20));
        expect(online(), isFalse);

        phone
          ..api.offline = false
          ..today = '2026-12-23'
          ..version = 2;
        final asked = await phone.asked(() async {
          // The phone says it has a network again, or nothing does.
          if (heard) phone.app.connection.add(true);
          await phone.pass(Duration(seconds: heard ? 5 : 90));
        });
        expect(online(), isTrue);
        expect(
          asked,
          containsAll([..._ledger, 'pro.myPlan', 'profile.getSmartProfile']),
        );
        expect(
          await phone.asked(() => phone.pass(const Duration(minutes: 2))),
          isEmpty,
        );
        await phone.close();
      }
    });
  });

  group('the profile', () {
    Map<String, Object?> earning(int income) => sampleSmartProfile(
      financialInfo: {
        'hasFixedSalary': true,
        'salaryDay': 25,
        'averageMonthlyIncome': income,
      },
    );

    testWidgets('is asked for again when a page that edits it opens', (
      tester,
    ) async {
      final phone = _Phone(tester)..profile = earning(9000);
      await phone.open();
      // Said to the assistant on WhatsApp meanwhile.
      phone.profile = earning(12000);
      final router = phone.app.container.read(routerProvider);
      final asked = await phone.asked(() async {
        router.go('/more/money-prefs');
        await phone.pass(const Duration(seconds: 2));
      });
      expect(asked.where((path) => path == 'profile.getSmartProfile'), [
        'profile.getSmartProfile',
      ]);
      expect(find.text('12000'), findsOneWidget);
      expect(find.text('9000'), findsNothing);
      await phone.close();
    });

    testWidgets('that did not change asks for nothing else', (tester) async {
      final phone = _Phone(tester)..profile = earning(9000);
      await phone.open();
      final asked = await phone.asked(() async {
        phone.app.container.read(routerProvider).go('/more/money-prefs');
        await phone.pass(const Duration(seconds: 2));
      });
      expect(asked.toSet().intersection(_ledger.toSet()), isEmpty);
      await phone.close();
    });

    testWidgets('that cannot be read leaves the month and is not saved over', (
      tester,
    ) async {
      final phone = _Phone(tester)..profile = earning(9000);
      await phone.open();
      final month = phone.app.container.read(currentMonthProvider).value;
      phone.api.offline = true;
      phone.app.container.read(routerProvider).go('/more/money-prefs');
      await phone.pass(const Duration(seconds: 2));
      expect(phone.app.container.read(currentMonthProvider).value, month);
      expect(phone.app.container.read(salaryDayProvider).value, 25);
      phone.api.offline = false;
      await tester.tap(find.text('احفظ'), warnIfMissed: false);
      expect(
        await phone.asked(() => phone.pass(const Duration(seconds: 1))),
        isNot(contains('profile.updateSmartProfile')),
      );
      await phone.close();
    });

    testWidgets('follows what the assistant changed', (tester) async {
      final phone = _Phone(tester)..profile = earning(9000);
      await phone.open();
      phone.profile = sampleSmartProfile(
        financialInfo: {'hasFixedSalary': true, 'salaryDay': 10},
      );
      refreshLedgerViews(phone.app.container.read(_refProvider));
      await phone.pass(const Duration(seconds: 2));
      expect(phone.app.container.read(salaryDayProvider).value, 10);
      await phone.close();
    });
  });

  group('a save', () {
    Future<_Phone> saved(
      WidgetTester tester, {
      List<Object?> links = const [],
    }) async {
      final phone = _Phone(tester);
      phone.api
        ..answer('ai.parseExpense', (_) {
          return {
            'text': 'تاكسي 50',
            'decision': 'auto_save',
            'items': [
              {
                'amount': 50,
                'type': 'expense',
                'category': 'مواصلات',
                'description': 'تاكسي',
              },
            ],
            'classificationLogId': 7,
          };
        })
        ..answer('expense.create', (_) {
          phone.version++;
          return {
            'id': 77,
            'commitmentLinks': links,
            'samePayments': <Object?>[],
          };
        });
      await phone.open();
      return phone;
    }

    Future<void> send(_Phone phone) async {
      await phone.tester.enterText(find.byType(TextField), 'تاكسي 50');
      await phone.tester.tap(find.byTooltip('ابعت'));
      await phone.pass(const Duration(seconds: 3));
    }

    testWidgets(
      'loads the list and the totals, and nothing it did not change',
      (tester) async {
        final phone = await saved(
          tester,
          links: [
            {'expenseId': 77, 'status': 'none'},
          ],
        );
        final asked = await phone.asked(() => send(phone));
        expect(asked.where((path) => path != 'expense.previewCategory'), [
          'ai.getUserLimits',
          'ai.parseExpense',
          'expense.create',
          'expense.getMonthSummary',
          'expense.list',
          'profile.getSmartProfile',
        ]);
        // The next return knows these totals already include it.
        expect(
          await phone.asked(() => phone.away(const Duration(minutes: 2))),
          ['appConfig.get'],
        );
        await phone.close();
      },
    );

    testWidgets('that pays a commitment loads the commitments too', (
      tester,
    ) async {
      final phone = await saved(
        tester,
        links: [
          {
            'expenseId': 77,
            'status': 'linked',
            'cashflowId': 1,
            'title': 'النت',
            'settlementIds': [4],
          },
        ],
      );
      final asked = await phone.asked(() => send(phone));
      expect(asked, contains('commitments.overview'));
      expect(asked, isNot(contains('commitments.linksFor')));
      expect(find.textContaining('اتحسبت على: النت'), findsOneWidget);
      await phone.close();
    });
  });
}
