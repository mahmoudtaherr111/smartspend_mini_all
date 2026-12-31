import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/calendar/calendar_grid.dart';
import 'package:smartspend_app/src/features/calendar/calendar_models.dart';
import 'package:smartspend_app/src/features/calendar/calendar_providers.dart';
import 'package:smartspend_app/src/features/calendar/calendar_screen.dart';
import 'package:smartspend_app/src/features/calendar/day_transactions_sheet.dart';
import 'package:smartspend_app/src/features/commitments/add_commitment_screen.dart';
import 'package:smartspend_app/src/features/commitments/commitment_ui.dart';
import 'package:smartspend_app/src/features/commitments/commitments_screen.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/ledger/offline/removals.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/sample_calendar.dart';
import 'support/sample_commitments.dart';
import 'support/sample_month.dart';
import 'support/test_app.dart';

void _answerCalendarData(FakeApi api, {int? salaryDay}) {
  api.answer('localAuth.me', (_) => phoneUser());
  // The server's Cairo day: the calendar opens on the sample month (November 2026), whatever the computer's clock says.
  api.answer('appConfig.get', (_) => {'today': '2026-11-09'});
  answerSampleCalendar(api, salaryDay: salaryDay);
  api.answer(
    'expense.getMonthlyStats',
    (_) => {
      'totalExpense': 5000,
      'totalIncome': 15000,
      'dailyAverage': 160,
      'totalTxnCount': 20,
      'categoryBreakdown': <Map<String, Object?>>[],
      'dayTrend': [
        {'date': '2026-10-01', 'amount': 250, 'income': 0},
        {'date': '2026-10-02', 'amount': 150, 'income': 0},
        {'date': '2026-10-15', 'amount': 350, 'income': 0},
      ],
    },
  );
  answerSampleMonth(api);
}

Future<TestApp> _openCalendar(
  WidgetTester tester,
  FakeApi api, {
  int? salaryDay,
}) async {
  tester.view.devicePixelRatio = 1.0;
  tester.view.physicalSize = const Size(800, 1400);
  _answerCalendarData(api, salaryDay: salaryDay);
  final app = TestApp(token: 'stored-token', api: api);
  await app.pump(tester);
  await tester.tap(find.text('تقويم').last);
  await tester.pumpAndSettle();
  return app;
}

Finder _calendarScroll(WidgetTester tester) {
  return find.descendant(
    of: find.byType(CalendarScreen),
    matching: find.byType(ListView),
  );
}

void main() {
  testWidgets(
    'Calendar screen mounts and renders hero, grid, commitments and plan',
    (tester) async {
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });
      final api = FakeApi();
      await _openCalendar(tester, api, salaryDay: 25);

      expect(find.byType(CalendarScreen), findsOneWidget);
      // Payday month banner (STA-12)
      expect(
        find.text('شهرك المالي بيبدأ يوم 25 وبيخلص يوم 24.'),
        findsOneWidget,
      );
      // Hero free before income (CAL-02)
      expect(find.text('المتاح لحد القبض'), findsOneWidget);
      expect(find.text('9,000 ج.م'), findsOneWidget);
      expect(
        find.textContaining('الأيام الباقية على القبض (يوم 25): 6'),
        findsOneWidget,
      );

      // Calendar grid (CAL-01)
      expect(find.byType(CalendarGrid), findsOneWidget);
      expect(find.text('السبت'), findsOneWidget);
      expect(find.text('الأحد'), findsWidgets);

      // Commitments list (CAL-03, CAL-04)
      expect(find.text('الالتزامات والدخل المتوقع'), findsOneWidget);
      expect(find.text('إيجار الشقة'), findsOneWidget);
      expect(find.text('2,500 ج.م'), findsOneWidget);
      expect(find.text('دفعته'), findsOneWidget);
      expect(find.text('فاتورة الكهرباء'), findsOneWidget);
      expect(find.text('اتدفع'), findsOneWidget);

      // Drag slightly to reveal active plan (CAL-05, CAL-06)
      await tester.drag(_calendarScroll(tester), const Offset(0, -300));
      await tester.pumpAndSettle();

      expect(find.text('خطة التوفير الحالية'), findsOneWidget);
      expect(find.text('توفير 5000 ج.م قبل نهاية الشهر'), findsOneWidget);
      expect(find.text('تقليل الأكل برة'), findsOneWidget);
      expect(find.text('شراء مستلزمات بالجملة'), findsOneWidget);
    },
  );

  testWidgets('Paying from the calendar records the payment, like the hub', (
    tester,
  ) async {
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    final api = FakeApi();
    answerSampleCommitments(api);
    await _openCalendar(tester, api);
    await tester.drag(_calendarScroll(tester), const Offset(0, -200));
    await tester.pumpAndSettle();

    await tester.tap(find.text('دفعته').first);
    await tester.pumpAndSettle();
    expect(find.byType(PaySheet), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('pay-save')));
    await tester.pumpAndSettle();

    // The rent was due on the 1st and today is the 9th: it is filed on its own day.
    final input = api.lastInput('commitments.pay')! as Map<String, Object?>;
    expect(input, {
      'cashflowId': 101,
      'dueDay': '2026-11-01',
      'amount': 2500,
      'record': true,
      'date': '2026-11-01',
      'clientRequestId': input['clientRequestId'],
    });
  });

  testWidgets('The grid asks for the calendar month, whatever the payday is', (
    tester,
  ) async {
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    final api = FakeApi();
    await _openCalendar(tester, api, salaryDay: 25);

    final asked = [
      for (final call in api.calls)
        if (call.path == 'expense.getMonthlyStats') call.input,
    ];
    expect(asked, contains(equals({'month': '2026-11'})));
  });

  testWidgets(
    'the calendar goes up to a year ahead, asking for the commitment dates of the months to come',
    (tester) async {
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });
      final api = FakeApi();
      answerSampleCommitments(api);
      await _openCalendar(tester, api);

      final next = find.ancestor(
        of: find.byTooltip('الشهر اللي بعده'),
        matching: find.byType(IconButton),
      );
      for (var month = 0; month < 12; month++) {
        expect(tester.widget<IconButton>(next).onPressed, isNotNull);
        await tester.tap(next);
        await tester.pumpAndSettle();
      }
      // Twelve months on, the button stops.
      expect(tester.widget<IconButton>(next).onPressed, isNull);
      final asked = [
        for (final call in api.calls)
          if (call.path == 'commitments.month')
            (call.input! as Map<String, Object?>)['month'],
      ];
      expect(asked.last, isNot(asked.first));
    },
  );

  testWidgets('Adding from the calendar opens the commitment types', (
    tester,
  ) async {
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    final api = FakeApi();
    answerSampleCommitments(api);
    await _openCalendar(tester, api);

    await tester.tap(find.byTooltip('ضيف التزام أو دخل'));
    await tester.pumpAndSettle();

    expect(find.byType(AddCommitmentScreen), findsOneWidget);
    expect(find.text('إيه اللي عايز تسجله؟'), findsOneWidget);
    expect(find.text('اشتراك'), findsOneWidget);
    expect(find.text('جمعية'), findsOneWidget);
  });

  testWidgets(
    'A subscription shows its logo on its day, and the day says it is due',
    (tester) async {
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });
      final api = FakeApi();
      answerSampleCommitments(api);
      await _openCalendar(tester, api);

      // Netflix's mark sits on the 12th of the month shown.
      final mark = find.descendant(
        of: find.byType(CalendarGrid),
        matching: find.byWidgetPredicate(
          (widget) => widget is LogoBadge && widget.label == 'Netflix',
        ),
      );
      expect(mark, findsOneWidget);
      expect(api.lastInput('commitments.month'), {'month': '2026-11'});

      await tester.tap(find.text('12').first);
      await tester.pumpAndSettle();

      expect(find.byType(DayTransactionsSheet), findsOneWidget);
      expect(find.text('عليك تدفع اليوم ده'), findsOneWidget);
      expect(
        find.descendant(
          of: find.byType(DayTransactionsSheet),
          matching: find.text('دفعته'),
        ),
        findsOneWidget,
      );
    },
  );

  testWidgets('Undoing a paid date unlinks its payment', (tester) async {
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    final api = FakeApi();
    answerSampleCommitments(api);
    await _openCalendar(tester, api);
    await tester.drag(_calendarScroll(tester), const Offset(0, -200));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('اتدفع (دوس للإلغاء)'));
    await tester.pumpAndSettle();

    expect(api.lastInput('commitments.unlink'), {'settlementId': 77});
  });

  testWidgets('Stopping a commitment ends it after the user confirms', (
    tester,
  ) async {
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    final api = FakeApi();
    answerSampleCommitments(api);
    await _openCalendar(tester, api);
    await tester.drag(_calendarScroll(tester), const Offset(0, -200));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('اختيارات تانية').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('وقّف الالتزام ده'));
    await tester.pumpAndSettle();
    expect(find.textContaining('«إيجار الشقة»'), findsOneWidget);
    await tester.tap(find.text('وقّف'));
    await tester.pumpAndSettle();

    expect(api.lastInput('commitments.setStatus'), {
      'id': 101,
      'status': 'ended',
    });
  });

  testWidgets('A step reminder is set for 9:00 tomorrow on the server day', (
    tester,
  ) async {
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    final api = FakeApi();
    await _openCalendar(tester, api);
    await tester.drag(_calendarScroll(tester), const Offset(0, -600));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('شغّل تذكير').first);
    await tester.pumpAndSettle();

    expect(api.lastInput('coach.setReminder'), {
      'stepId': 201,
      'at': '2026-10-20T09:00',
    });
  });

  test('The overview reads the server answer as it is', () {
    final overview = CoachOverviewData.fromJson(sampleCoachOverview());

    expect(overview.today, '2026-10-19');
    expect(overview.due.map((item) => item.dueDay), [
      '2026-10-15',
      '2026-11-01',
    ]);
    final electricity = overview.due.first;
    expect(electricity.isPaid, isTrue);
    expect(electricity.settlements.single.id, 77);
    expect(electricity.settlements.single.amount, 350);
    final rent = overview.due.last;
    expect(rent.cashflowId, 101);
    expect(rent.remaining, 2500);
    expect(rent.settlements, isEmpty);
    expect(overview.position.unknownBalanceAge, isFalse);
    expect(overview.plan!.steps.first.hasReminder, isFalse);

    final withUndated = sampleCoachOverview();
    (withUndated['position']! as Map<String, Object?>)['wallets'] = {
      'total': 0,
      'count': 1,
      'oldestObservedDay': null,
      'unknownAge': 1,
    };
    expect(
      CoachOverviewData.fromJson(withUndated).position.unknownBalanceAge,
      isTrue,
    );
  });

  test('Day keys move on calendar days', () {
    expect(addDaysToDayKey('2026-10-31', 1), '2026-11-01');
    expect(addDaysToDayKey('2026-12-31', 1), '2027-01-01');
    expect(addDaysToDayKey('2028-02-28', 1), '2028-02-29');
    expect(addDaysToDayKey('not a day', 1), isNull);
  });

  testWidgets('Tapping a day in the grid opens DayTransactionsSheet', (
    tester,
  ) async {
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    final api = FakeApi();
    await _openCalendar(tester, api);

    final dayCell = find.text('15').first;
    await tester.tap(dayCell);
    await tester.pumpAndSettle();

    expect(find.byType(DayTransactionsSheet), findsOneWidget);
  });

  testWidgets('an entry being deleted is not in its day', (tester) async {
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    final app = await _openCalendar(tester, FakeApi());
    Finder uber() => find.descendant(
      of: find.byType(DayTransactionsSheet),
      matching: find.textContaining('UBER'),
    );
    await tester.tap(find.text('15').first);
    await tester.pumpAndSettle();
    expect(uber(), findsOneWidget);
    await tester.tap(find.byIcon(Icons.close_rounded).last);
    await tester.pumpAndSettle();

    final queue = app.container.read(removalQueueProvider.notifier);
    const removal = (kind: RemovalKind.entry, id: 8);
    queue.add(removal, undoFor: const Duration(minutes: 1));
    await tester.tap(find.text('15').first);
    await tester.pumpAndSettle();
    expect(find.byType(DayTransactionsSheet), findsOneWidget);
    expect(uber(), findsNothing);
    queue.undo(removal);
    await tester.pumpAndSettle();
    expect(uber(), findsOneWidget);
  });

  testWidgets(
    'At text scale 2.0 calendar renders vertical day list without overflow',
    (tester) async {
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });
      tester.platformDispatcher.textScaleFactorTestValue = 2.0;
      addTearDown(() {
        tester.platformDispatcher.clearTextScaleFactorTestValue();
      });

      final api = FakeApi();
      await _openCalendar(tester, api);

      expect(find.byType(CalendarScreen), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'Tapping update on calendar old-balance warning opens quick update sheet and refreshes overview',
    (tester) async {
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });
      final api = FakeApi();
      api.answer('wallet.updateWallet', (_) => {'success': true});
      await _openCalendar(tester, api);

      // sample_month includes InstaPay with null balanceObservedAt, triggering calOldBalances.
      expect(find.text('رقم المتاح مبني على رصيد قديم.'), findsOneWidget);
      await tester.tap(find.text('حدّث'));
      await tester.pumpAndSettle();

      expect(find.text('حدّث أرصدتك'), findsOneWidget);
      final overviewCallsBefore = api.calls
          .where((call) => call.path == 'coach.overview')
          .length;

      await tester.enterText(
        find.byKey(const ValueKey('quick-balance-3')),
        '7500',
      );
      await tester.tap(find.text('تأكيد وحفظ'));
      await tester.pumpAndSettle();

      expect(api.lastInput('wallet.updateWallet'), {
        'id': 3,
        'balance': '7500',
      });
      final overviewCallsAfter = api.calls
          .where((call) => call.path == 'coach.overview')
          .length;
      expect(overviewCallsAfter, greaterThan(overviewCallsBefore));
    },
  );

  Map<String, Object?> overviewWith(Map<String, Object?> position) {
    final overview = sampleCoachOverview();
    return {
      ...overview,
      'position': {
        ...(overview['position']! as Map<String, Object?>),
        ...position,
      },
    };
  }

  testWidgets('with no known balance the calendar says what is due, and never '
      'a figure of what is left', (tester) async {
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    final api = FakeApi();
    final app = await _openCalendar(tester, api, salaryDay: 25);
    api.answer(
      'coach.overview',
      (_) => overviewWith({
        'wallets': {'total': 0, 'count': 0, 'known': 0, 'unknownAge': 0},
        'duesKnown': 4000,
        'freeBeforeIncome': null,
        'freeWithConfirmedIncome': null,
      }),
    );
    app.container.invalidate(coachOverviewProvider);
    await tester.pumpAndSettle();

    expect(find.text('اللي عليك لحد القبض'), findsOneWidget);
    expect(find.text('المتاح لحد القبض'), findsNothing);
    expect(find.text('4,000 ج.م'), findsWidgets);
    expect(find.textContaining(RegExp('[-−]')), findsNothing);
    expect(find.text('0 ج.م'), findsNothing);
    expect(find.byKey(const ValueKey('calendar-add-balance')), findsOneWidget);
    expect(find.text('رقم المتاح مبني على رصيد قديم.'), findsNothing);
  });

  testWidgets('older dates nobody marked are one line that opens them', (
    tester,
  ) async {
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    final api = FakeApi();
    answerSampleCommitments(api);
    final app = await _openCalendar(tester, api);
    expect(find.byKey(const ValueKey('calendar-unmarked')), findsNothing);
    api.answer(
      'coach.overview',
      (_) => overviewWith({
        'unmarked': [
          for (var i = 0; i < 11; i++) {'cashflowId': 101, 'title': 'إيجار'},
        ],
      }),
    );
    app.container.invalidate(coachOverviewProvider);
    await tester.pumpAndSettle();
    expect(find.textContaining('فيه 11 ميعاد قديم'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('calendar-unmarked')));
    await tester.pumpAndSettle();
    expect(find.byType(CommitmentsScreen), findsOneWidget);
  });

  testWidgets('without a network the calendar says it could not load, and '
      'draws no plan of zeros', (tester) async {
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(800, 1400);
    final api = FakeApi();
    _answerCalendarData(api, salaryDay: 25);
    api.offline = true;
    await TestApp(token: 'stored-token', api: api).pump(tester);
    await tester.tap(find.text('تقويم').last);
    await tester.pumpAndSettle();

    expect(find.text('مش قادرين نجيب خطتك دلوقتي.'), findsOneWidget);
    expect(
      find.text('مش قادرين نجيب مصروف الشهر ده ومواعيده دلوقتي.'),
      findsOneWidget,
    );
    expect(find.textContaining('0 ج.م'), findsNothing);
    expect(find.text('الالتزامات والدخل المتوقع'), findsNothing);
  });

  testWidgets('a plan seen before stays when the network goes, and says it is '
      'old', (tester) async {
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    final api = FakeApi();
    final app = await _openCalendar(tester, api, salaryDay: 25);
    const old = 'دي آخر خطة وصلتنا. حدّث الصفحة لما النت يرجع.';
    expect(find.text(old), findsNothing);
    api.offline = true;
    app.container
      ..invalidate(coachOverviewProvider)
      ..invalidate(calendarMonthStatsProvider);
    await tester.pumpAndSettle(const Duration(seconds: 1));
    expect(find.text(old), findsOneWidget);
    expect(find.text('9,000 ج.م'), findsOneWidget);
    expect(find.text('إيجار الشقة'), findsOneWidget);
  });

  testWidgets('the payday line closes with its button and stays closed', (
    tester,
  ) async {
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    final app = await _openCalendar(tester, FakeApi(), salaryDay: 25);
    const line = 'شهرك المالي بيبدأ يوم 25 وبيخلص يوم 24.';
    expect(find.text(line), findsOneWidget);
    expect(app.preferences.preferences.paydayTip.daysShown, 1);

    await tester.tap(find.byKey(const Key('payday-month-banner-close')));
    await tester.pumpAndSettle();

    expect(find.text(line), findsNothing);
    expect(app.preferences.preferences.paydayTip.done, isTrue);
  });

  testWidgets(
    'when commitments are turned off for the plan, the calendar hides commitment actions and does not query commitments.month',
    (tester) async {
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });
      tester.view.devicePixelRatio = 1.0;
      tester.view.physicalSize = const Size(800, 1400);
      final api = FakeApi();
      _answerCalendarData(api);
      api.answer(
        'pro.myPlan',
        (_) => {
          'plan': 'free',
          'role': 'user',
          'features': {'commitments': false},
        },
      );
      final app = TestApp(token: 'stored-token', api: api);
      await app.pump(tester);
      await tester.tap(find.text('تقويم').last);
      await tester.pumpAndSettle();

      expect(find.byTooltip('ضيف التزام أو دخل'), findsNothing);
      expect(find.text('الالتزامات والدخل المتوقع'), findsNothing);
      expect(find.text('إجمالي الالتزامات'), findsNothing);
      expect(api.paths, isNot(contains('commitments.month')));

      // Opening a day's transactions sheet must also skip commitments.month and hide dues.
      await tester.tap(find.text('12').first);
      await tester.pumpAndSettle();

      expect(find.byType(DayTransactionsSheet), findsOneWidget);
      expect(api.paths, isNot(contains('commitments.month')));
      expect(find.text('عليك تدفع اليوم ده'), findsNothing);
      expect(find.text('اتدفع اليوم ده'), findsNothing);
    },
  );
}
