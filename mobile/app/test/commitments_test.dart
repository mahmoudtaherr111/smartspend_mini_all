import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_app/src/features/commitments/commitment_detail_screen.dart';
import 'package:smartspend_app/src/features/commitments/commitment_models.dart';
import 'package:smartspend_app/src/features/commitments/commitment_ui.dart';
import 'package:smartspend_app/src/features/commitments/commitments_screen.dart';
import 'package:smartspend_app/src/features/commitments/due_prompt.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/sample_commitments.dart';
import 'support/sample_month.dart';
import 'support/test_app.dart';

Future<FakeApi> _open(
  WidgetTester tester, {
  String path = '/commitments',
  bool withQuestions = false,
  void Function(FakeApi api)? configure,
}) async {
  tester.view.devicePixelRatio = 1.0;
  tester.view.physicalSize = const Size(800, 1600);
  addTearDown(() {
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
  });
  final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
  answerSampleMonth(api);
  answerSampleCommitments(api, withQuestions: withQuestions);
  configure?.call(api);
  await TestApp(token: 'stored-token', api: api).pump(tester);
  if (withQuestions) return api;
  unawaited(GoRouter.of(tester.element(find.byType(NavigationBar))).push(path));
  await tester.pumpAndSettle();
  return api;
}

Finder _pageScroll() => find
    .descendant(
      of: find.byType(CommitmentDetailScreen),
      matching: find.byType(Scrollable),
    )
    .first;

Future<void> _payNetflix(WidgetTester tester) async {
  final row = find.byKey(const ValueKey('upcoming-2-2026-11-12'));
  await tester.ensureVisible(row);
  await tester.tap(find.descendant(of: row, matching: find.text('دفعته')));
  await tester.pumpAndSettle();
}

void main() {
  test('the overview reads every shape the server sends', () {
    final overview = CommitmentsOverview.fromJson(sampleCommitmentsOverview());
    expect(overview.today, '2026-11-09');
    expect(overview.items, hasLength(8));
    final flat = overview.items.first;
    expect(flat.shape, CommitmentShape.fixed);
    expect(flat.group, CommitmentGroup.installments);
    expect(flat.progress.fraction, closeTo(0.2, 0.001));
    expect(flat.progress.next!.status, 'overdue');
    final netflix = overview.items.firstWhere(
      (item) => item.kind == 'subscription',
    );
    expect(netflix.catalog!.slug, 'netflix');
    final farida = overview.items.firstWhere((item) => item.kind == 'debt');
    expect(farida.progress.next!.undated, isTrue);
    expect(farida.progress.next!.remaining, 2000);
    final gam3eya = overview.items.firstWhere((item) => item.kind == 'gam3eya');
    expect(gam3eya.payoutDay, '2027-02-05');
    expect(gam3eya.payoutAmount, 10000);
    expect(overview.summary.leftThisMonth, 40840);

    final detail = CommitmentDetail.fromJson(sampleFridgeDetail());
    expect(detail.filingCategory, 'أقساط وفوايد');
    expect(detail.dates.first.settlements.single.matchedBy, 'auto');
    expect(detail.dates.first.settlements.single.expenseSource, 'voice');
  });

  testWidgets(
    'the hub shows what is left this month, what needs the person, and every commitment',
    (tester) async {
      await _open(tester);

      expect(find.byType(CommitmentsScreen), findsOneWidget);
      expect(find.text('فاضل عليك الشهر ده'), findsOneWidget);
      expect(find.text('محتاجة رد منك'), findsOneWidget);
      // The flat's overdue installment needs the person; Netflix is coming up with its logo.
      expect(find.text('قسط الشقة'), findsWidgets);
      expect(
        find.byWidgetPredicate(
          (widget) => widget is LogoBadge && widget.label == 'Netflix',
        ),
        findsWidgets,
      );
      expect(find.text('دفعت 4 من 12'), findsOneWidget);
      // Each commitment is one row at the top: what waits on the person is not listed again as coming up.
      String? keyOf(Widget widget) {
        final key = widget.key;
        return key is ValueKey<String> ? key.value : null;
      }

      final rows = tester
          .widgetList(find.byType(DueRow))
          .map(keyOf)
          .whereType<String>()
          .toList();
      final waiting = rows
          .where((key) => key.startsWith('attention-'))
          .map((key) => key.split('-')[1])
          .toSet();
      final coming = rows
          .where((key) => key.startsWith('upcoming-'))
          .map((key) => key.split('-')[1])
          .toList();
      expect(waiting, isNotEmpty);
      expect(coming.where(waiting.contains), isEmpty);
      expect(coming.toSet(), hasLength(coming.length));

      // The filter keeps one group.
      await tester.tap(find.widgetWithText(ChoiceChip, 'تعليم'));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('commitment-3')), findsOneWidget);
      expect(find.byKey(const ValueKey('commitment-1')), findsNothing);
    },
  );

  testWidgets('«دفعته» records what is owed on that date and links it', (
    tester,
  ) async {
    final api = await _open(tester);

    final row = find.byKey(const ValueKey('upcoming-2-2026-11-12'));
    await tester.ensureVisible(row);
    await tester.tap(find.descendant(of: row, matching: find.text('دفعته')));
    await tester.pumpAndSettle();

    expect(find.text('دفعت Netflix'), findsOneWidget);
    expect(
      tester
          .widget<TextField>(find.byKey(const ValueKey('pay-amount')))
          .controller!
          .text,
      '240',
    );
    await tester.tap(find.widgetWithText(SmartSpendButton, 'دفعته'));
    await tester.pumpAndSettle();

    final input = api.lastInput('commitments.pay')! as Map<String, Object?>;
    expect(input, {
      'cashflowId': 2,
      'dueDay': '2026-11-12',
      'amount': 240,
      'record': true,
      'date': input['date'],
      'clientRequestId': input['clientRequestId'],
    });
    expect(input['clientRequestId'], startsWith('pay-'));
    expect(find.text('تمام، 240 ج.م اتحسبت على Netflix.'), findsOneWidget);
  });

  testWidgets(
    'a payment whose answer is lost says another tap is safe and sends the same key again',
    (tester) async {
      final api = await _open(tester);
      final row = find.byKey(const ValueKey('upcoming-2-2026-11-12'));
      await tester.ensureVisible(row);
      await tester.tap(find.descendant(of: row, matching: find.text('دفعته')));
      await tester.pumpAndSettle();

      api.offline = true;
      await tester.tap(find.widgetWithText(SmartSpendButton, 'دفعته'));
      await tester.pumpAndSettle();
      expect(
        find.text(
          'النت قطع قبل ما نتأكد إن الدفعة اتسجلت. دوس تاني، ومش هتتسجل مرتين.',
        ),
        findsOneWidget,
      );
      api.offline = false;
      // The answer to the next try is lost too, then the third one arrives: all three carry one key.
      final keys = <Object?>[];
      api.answer('commitments.pay', (input) {
        keys.add((input! as Map)['clientRequestId']);
        if (keys.length == 1) {
          throw const TrpcFailure('INTERNAL_SERVER_ERROR', 500, 'boom');
        }
        return {'expenseId': 950, 'settlementId': 40};
      });
      await tester.tap(find.widgetWithText(SmartSpendButton, 'دفعته'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(SmartSpendButton, 'دفعته'));
      await tester.pumpAndSettle();
      expect(keys, hasLength(2));
      expect(keys.first, startsWith('pay-'));
      expect(keys.last, keys.first);
      expect(find.text('دفعت Netflix'), findsNothing);
    },
  );

  testWidgets('a payment the date refuses says why, in the server\'s words', (
    tester,
  ) async {
    final api = await _open(tester);
    api.answer(
      'commitments.pay',
      (_) =>
          throw const TrpcFailure('CONFLICT', 409, 'الموعد ده متسدد بالفعل.'),
    );
    await _payNetflix(tester);
    await tester.tap(find.byKey(const ValueKey('pay-save')));
    await tester.pumpAndSettle();

    expect(find.text('الموعد ده متسدد بالفعل.'), findsOneWidget);
  });

  testWidgets('more than what is due is asked about once, then accepted', (
    tester,
  ) async {
    final api = await _open(tester);
    await _payNetflix(tester);
    await tester.enterText(find.byKey(const ValueKey('pay-amount')), '270');
    await tester.tap(find.byKey(const ValueKey('pay-save')));
    await tester.pumpAndSettle();
    expect(find.text('المطلوب 240 ج.م، وانت كاتب 270 ج.م.'), findsOneWidget);
    expect(api.paths, isNot(contains('commitments.pay')));

    await tester.tap(find.text('أيوه، صح'));
    await tester.pumpAndSettle();
    expect(
      api.lastInput('commitments.pay'),
      allOf(containsPair('amount', 270), containsPair('acceptMore', true)),
    );
  });

  testWidgets('a payment already recorded is offered first and linked, not '
      'recorded again', (tester) async {
    final api = await _open(
      tester,
      configure: (api) => api.answer(
        'commitments.paymentsFor',
        (_) => [
          {
            'id': 501,
            'amount': 240,
            'available': 240,
            'category': 'ترفيه',
            'description': 'اشتراك أفلام',
            'date': '2026-11-10T10:00:00Z',
          },
        ],
      ),
    );
    await _payNetflix(tester);
    expect(api.lastInput('commitments.paymentsFor'), {
      'cashflowId': 2,
      'dueDay': '2026-11-12',
    });
    expect(find.text('مسجلة عندك قبل كده؟'), findsOneWidget);
    // Nothing is recorded before the person says which it is.
    expect(find.byKey(const ValueKey('pay-amount')), findsNothing);
    expect(
      tester
          .widget<SmartSpendButton>(find.byKey(const ValueKey('pay-save')))
          .onPressed,
      isNull,
    );

    await tester.tap(find.byKey(const ValueKey('pay-as-new')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('pay-amount')), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('pay-recorded-501')));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(SmartSpendButton, 'هي دي'));
    await tester.pumpAndSettle();
    expect(api.lastInput('commitments.link'), {
      'expenseId': 501,
      'cashflowId': 2,
      'dueDay': '2026-11-12',
    });
    expect(api.paths, isNot(contains('commitments.pay')));
  });

  testWidgets(
    'a commitment page says what to say, where it is filed, and what paid each date',
    (tester) async {
      final api = await _open(tester, path: CommitmentDetailScreen.pathOf(1));

      expect(api.lastInput('commitments.detail'), {'id': 1});
      expect(find.text('لما تدفع قول: «دفعت قسط التلاجة»'), findsOneWidget);
      expect(find.text('أقساط وفوايد › أقساط'), findsOneWidget);
      expect(find.textContaining('اتحسب لوحده'), findsOneWidget);
      expect(find.text('قبلها بـ 3 أيام'), findsOneWidget);

      // One date skipped this time.
      await tester.tap(find.byKey(const ValueKey('date-2026-12-15')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('اتخطاه المرة دي'));
      await tester.pumpAndSettle();
      expect(api.lastInput('commitments.setOverride'), {
        'id': 1,
        'dueDay': '2026-12-15',
        'action': 'skip',
      });
    },
  );

  testWidgets(
    'a date waiting for an answer in the hub asks the question itself',
    (tester) async {
      final overview = sampleCommitmentsOverview();
      final due = [
        for (final raw in overview['due']! as List<Object?>)
          if ((raw! as Map)['cashflowId'] == 6)
            {...(raw as Map<String, Object?>), 'status': 'unconfirmed'}
          else
            raw,
      ];
      final api = await _open(
        tester,
        configure: (api) => api.answer(
          'commitments.overview',
          (_) => {...overview, 'due': due},
        ),
      );

      final row = find.byKey(const ValueKey('attention-6-2026-11-01'));
      await tester.ensureVisible(row);
      await tester.tap(row);
      await tester.pumpAndSettle();

      expect(find.text('المواعيد دي عدّت، اتدفعت؟'), findsOneWidget);
      await tester.tap(
        find.widgetWithText(OutlinedButton, 'اتدفع بره التسجيل'),
      );
      await tester.pumpAndSettle();
      expect(api.lastInput('commitments.answer'), {
        'key': 'due:6:2026-11-01',
        'answer': 'paid_off_records',
      });
    },
  );

  testWidgets('a catalog that failed to load can be tried again', (
    tester,
  ) async {
    var down = true;
    await _open(
      tester,
      path: '/commitments/add',
      configure: (api) => api.answer('commitments.subscriptions', (_) {
        if (down) {
          throw const TrpcFailure('INTERNAL_SERVER_ERROR', 500, 'down');
        }
        return [
          {
            'slug': 'netflix',
            'name': 'Netflix',
            'nameAr': 'نتفليكس',
            'brandColor': null,
            'logoUrl': null,
            'cycle': 'monthly',
            'group': 'streaming',
          },
        ];
      }),
    );
    await tester.tap(find.byKey(const ValueKey('type-subscription')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('brand-netflix')), findsNothing);

    down = false;
    await tester.tap(find.byKey(const ValueKey('subscriptions-retry')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('brand-netflix')), findsOneWidget);
  });

  testWidgets('a paused commitment says so on its page, with the way back', (
    tester,
  ) async {
    final detail = sampleFridgeDetail();
    final api = await _open(
      tester,
      path: CommitmentDetailScreen.pathOf(1),
      configure: (api) => api.answer(
        'commitments.detail',
        (_) => {
          ...detail,
          'commitment': {
            ...(detail['commitment']! as Map<String, Object?>),
            'status': 'paused',
          },
        },
      ),
    );

    expect(
      find.text('الالتزام ده متوقف مؤقتًا، ومش هنفكرك بمواعيده لحد ما ترجّعه.'),
      findsOneWidget,
    );
    await tester.tap(find.byKey(const ValueKey('commitment-resume')));
    await tester.pumpAndSettle();
    expect(api.lastInput('commitments.setStatus'), {
      'id': 1,
      'status': 'active',
    });
  });

  testWidgets('the reminder can come ten days before', (tester) async {
    final api = await _open(tester, path: CommitmentDetailScreen.pathOf(1));

    await tester.tap(find.text('التذكير'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(ChoiceChip, 'قبلها بـ 10 أيام'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(SmartSpendButton, 'احفظ'));
    await tester.pumpAndSettle();

    expect(api.lastInput('commitments.update'), {
      'id': 1,
      'remindersEnabled': true,
      'remindDaysBefore': 10,
      'remindHour': null,
    });
  });

  testWidgets(
    'a subscription is picked from the catalog with its logo, then its day and price',
    (tester) async {
      final api = await _open(tester, path: '/commitments/add');

      await tester.tap(find.byKey(const ValueKey('type-subscription')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('brand-shahid')), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('brand-netflix')));
      await tester.pumpAndSettle();

      await tester.enterText(find.byKey(const ValueKey('field-amount')), '240');
      await tester.tap(find.byKey(const ValueKey('field-day')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('12'));
      await tester.tap(
        find.text(
          MaterialLocalizations.of(
            tester.element(find.byType(DatePickerDialog)),
          ).okButtonLabel,
        ),
      );
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const ValueKey('commitment-save')));
      await tester.tap(find.byKey(const ValueKey('commitment-save')));
      await tester.pumpAndSettle();
      // The sample account already has it: asked before a second one is added.
      expect(find.text('متسجل قبل كده'), findsOneWidget);
      await tester.tap(find.text('ضيفه تاني'));
      await tester.pumpAndSettle();

      final input =
          api.lastInput('commitments.create')! as Map<String, Object?>;
      expect(input['shape'], 'recurring');
      expect(input['kind'], 'subscription');
      expect(input['catalogSlug'], 'netflix');
      expect(input['title'], 'Netflix');
      expect(input['amount'], 240);
      expect(input['recurrence'], 'monthly');
      expect((input['startDay']! as String).endsWith('-12'), isTrue);
      // Saved, it opens on its own page.
      expect(find.byType(CommitmentDetailScreen), findsOneWidget);
    },
  );

  Future<void> fillShahid(WidgetTester tester) async {
    await tester.tap(find.byKey(const ValueKey('type-subscription')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('brand-shahid')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('field-amount')), '120');
    await tester.tap(find.byKey(const ValueKey('field-day')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('12'));
    await tester.tap(
      find.text(
        MaterialLocalizations.of(tester.element(find.byType(DatePickerDialog)))
            .okButtonLabel,
      ),
    );
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byKey(const ValueKey('commitment-save')));
  }

  /// Taps save; the sample account already has Shahid, so the form asks first and the test adds it anyway.
  Future<void> saveAnyway(WidgetTester tester) async {
    await tester.tap(find.byKey(const ValueKey('commitment-save')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('ضيفه تاني'));
    await tester.pumpAndSettle();
  }

  testWidgets(
    'a save tried again after a failure carries the same key, so the server keeps one commitment',
    (tester) async {
      final api = await _open(tester, path: '/commitments/add');
      var tries = 0;
      api.answer('commitments.create', (input) {
        tries += 1;
        if (tries == 1) {
          throw const TrpcFailure('INTERNAL_SERVER_ERROR', 500, 'boom');
        }
        return {'id': 10, 'payoutId': null};
      });
      await fillShahid(tester);

      await saveAnyway(tester);
      expect(find.text('ماقدرناش نحفظه، جرّب تاني.'), findsOneWidget);
      await tester.ensureVisible(find.byKey(const ValueKey('commitment-save')));
      await saveAnyway(tester);

      final keys = [
        for (final call in api.calls)
          if (call.path == 'commitments.create')
            (call.input! as Map<String, Object?>)['clientRequestId'],
      ];
      expect(keys, hasLength(2));
      expect(keys.first, isA<String>());
      expect((keys.first! as String).length, greaterThanOrEqualTo(8));
      expect(keys.last, keys.first);
      expect(find.byType(CommitmentDetailScreen), findsOneWidget);
    },
  );

  testWidgets(
    'a save whose answer is lost says another tap is safe, not just "try again"',
    (tester) async {
      final api = await _open(tester, path: '/commitments/add');
      await fillShahid(tester);
      api.offline = true;

      await saveAnyway(tester);

      expect(
        find.text(
          'النت قطع قبل ما نتأكد إنه اتحفظ. دوس حفظ تاني، ومش هيتسجل مرتين.',
        ),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'an installment asks for its few fields and says what is missing',
    (tester) async {
      final api = await _open(tester, path: '/commitments/add');

      await tester.tap(find.byKey(const ValueKey('type-installment')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('commitment-save')));
      await tester.pumpAndSettle();
      expect(find.text('اكتب اسمه.'), findsOneWidget);
      expect(api.paths, isNot(contains('commitments.create')));

      await tester.enterText(
        find.byKey(const ValueKey('field-title')),
        'التلاجة',
      );
      await tester.enterText(
        find.byKey(const ValueKey('field-provider')),
        'B.TECH',
      );
      await tester.enterText(
        find.byKey(const ValueKey('field-amount')),
        '2000',
      );
      await tester.enterText(find.byKey(const ValueKey('field-count')), '8');
      await tester.tap(find.byKey(const ValueKey('field-day')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('15'));
      await tester.tap(
        find.text(
          MaterialLocalizations.of(
            tester.element(find.byType(DatePickerDialog)),
          ).okButtonLabel,
        ),
      );
      await tester.pumpAndSettle();
      // The count typed last does not take the focus back: its keyboard would cover «احفظ».
      expect(tester.testTextInput.isVisible, isFalse);
      await tester.ensureVisible(find.byKey(const ValueKey('field-remind')));
      await tester.tap(find.byKey(const ValueKey('field-remind')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('قبلها بيوم').last);
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const ValueKey('commitment-save')));
      await tester.tap(find.byKey(const ValueKey('commitment-save')));
      await tester.pumpAndSettle();
      // The sample account already has it: asked before a second one is added.
      expect(find.text('متسجل قبل كده'), findsOneWidget);
      await tester.tap(find.text('ضيفه تاني'));
      await tester.pumpAndSettle();

      final input =
          api.lastInput('commitments.create')! as Map<String, Object?>;
      expect(input, containsPair('shape', 'fixed'));
      expect(input, containsPair('kind', 'installment'));
      expect(input, containsPair('title', 'التلاجة'));
      expect(input, containsPair('provider', 'B.TECH'));
      expect(input, containsPair('amount', 2000));
      expect(input, containsPair('remainingCount', 8));
      expect(input, containsPair('remindDaysBefore', 1));
    },
  );

  /// Scrolls the screen's own list (not a grid inside it) until [finder] is on screen.
  Future<void> reveal(WidgetTester tester, Finder finder) async {
    await tester.scrollUntilVisible(
      finder,
      200,
      scrollable: find
          .descendant(
            of: find.byType(ListView).first,
            matching: find.byType(Scrollable),
          )
          .first,
    );
    await tester.pumpAndSettle();
  }

  Future<void> pickDay(WidgetTester tester, String key, String day) async {
    await reveal(tester, find.byKey(ValueKey(key)));
    await tester.tap(find.byKey(ValueKey(key)));
    await tester.pumpAndSettle();
    expect(
      find.byType(DatePickerDialog),
      findsOneWidget,
      reason: 'the date picker of $key opens',
    );
    await tester.tap(
      find.descendant(
        of: find.byType(DatePickerDialog),
        matching: find.text(day),
      ),
    );
    await tester.tap(
      find.text(
        MaterialLocalizations.of(tester.element(find.byType(DatePickerDialog)))
            .okButtonLabel,
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> save(WidgetTester tester) async {
    await reveal(tester, find.byKey(const ValueKey('commitment-save')));
    await tester.tap(find.byKey(const ValueKey('commitment-save')));
    await tester.pumpAndSettle();
  }

  testWidgets(
    'a flat paid every three months, with its handover payment, is two commitments',
    (tester) async {
      final api = await _open(tester, path: '/commitments/add');
      await tester.tap(find.byKey(const ValueKey('type-property')));
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const ValueKey('field-title')),
        'شقة التجمع',
      );
      await tester.enterText(
        find.byKey(const ValueKey('field-amount')),
        '45000',
      );
      await reveal(tester, find.widgetWithText(ChoiceChip, 'كل 3 شهور'));
      await tester.tap(find.widgetWithText(ChoiceChip, 'كل 3 شهور'));
      await tester.enterText(find.byKey(const ValueKey('field-count')), '20');
      await pickDay(tester, 'field-day', '20');
      await reveal(tester, find.text('ضيف دفعة'));
      await tester.tap(find.text('ضيف دفعة'));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const ValueKey('extra-label-0')),
        'دفعة الاستلام',
      );
      await tester.enterText(
        find.byKey(const ValueKey('extra-amount-0')),
        '300000',
      );
      await pickDay(tester, 'extra-day-0', '25');
      expect(find.textContaining('فاضل 20 ×'), findsOneWidget);
      await save(tester);

      final creates = [
        for (final call in api.calls)
          if (call.path == 'commitments.create')
            call.input! as Map<String, Object?>,
      ];
      expect(creates, hasLength(2));
      expect(creates.first, containsPair('shape', 'fixed'));
      expect(creates.first, containsPair('kind', 'property'));
      expect(creates.first, containsPair('intervalCount', 3));
      expect(creates.first, containsPair('remindDaysBefore', 7));
      expect(creates.last, containsPair('shape', 'schedule'));
      expect(creates.last['title'], 'شقة التجمع · دفعات تانية');
      expect(
        (creates.last['items']! as List).single,
        containsPair('label', 'دفعة الاستلام'),
      );
    },
  );

  testWidgets('an electricity bill changes every month and keeps an estimate', (
    tester,
  ) async {
    final api = await _open(tester, path: '/commitments/add');
    final tile = find.byKey(const ValueKey('type-bill'));
    await tester.ensureVisible(tile);
    await tester.tap(tile);
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(ChoiceChip, 'الكهربا'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('field-amount')), '900');
    await pickDay(tester, 'field-day', '18');
    await save(tester);

    final input = api.lastInput('commitments.create')! as Map<String, Object?>;
    expect(input, containsPair('kind', 'bill'));
    expect(input, containsPair('title', 'الكهربا'));
    expect(input, containsPair('amountVaries', true));
    expect(input, containsPair('amount', 900));
  });

  testWidgets(
    'a subscription on a free trial reminds two days before it is charged',
    (tester) async {
      final api = await _open(tester, path: '/commitments/add');
      await tester.tap(find.byKey(const ValueKey('type-subscription')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('brand-shahid')));
      await tester.pumpAndSettle();

      await tester.enterText(find.byKey(const ValueKey('field-amount')), '100');
      await tester.tap(find.text('لسه في فترة تجربة مجانية'));
      await tester.pumpAndSettle();
      expect(find.text('التجربة بتخلص يوم'), findsOneWidget);
      expect(find.text('يعني حوالي 1,200 ج.م في السنة.'), findsOneWidget);
      await pickDay(tester, 'field-day', '15');
      await save(tester);
      await tester.tap(find.text('ضيفه تاني'));
      await tester.pumpAndSettle();

      final input =
          api.lastInput('commitments.create')! as Map<String, Object?>;
      expect(input, containsPair('catalogSlug', 'shahid'));
      expect(input, containsPair('paymentMethod', 'card'));
      expect(input, containsPair('remindDaysBefore', 2));
    },
  );

  testWidgets(
    'a gam3eya says how much the turn pays, and a turn past the months is refused',
    (tester) async {
      final api = await _open(tester, path: '/commitments/add');
      final tile = find.byKey(const ValueKey('type-gam3eya'));
      await reveal(tester, tile);
      await tester.tap(tile);
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const ValueKey('field-amount')),
        '1000',
      );
      await tester.enterText(find.byKey(const ValueKey('field-count')), '10');
      await tester.enterText(find.byKey(const ValueKey('field-turn')), '12');
      await pickDay(tester, 'field-day', '5');
      await save(tester);
      expect(find.text('اكتب دورك، رقم من الشهور.'), findsOneWidget);
      expect(api.paths, isNot(contains('commitments.create')));

      await tester.enterText(find.byKey(const ValueKey('field-turn')), '6');
      await tester.pumpAndSettle();
      expect(find.textContaining('هتقبض 10,000 ج.م في دورك'), findsOneWidget);
    },
  );

  testWidgets(
    'two shares of a gam3eya: one share\'s amount, a turn for each, and what each turn pays',
    (tester) async {
      final api = await _open(tester, path: '/commitments/add');
      final tile = find.byKey(const ValueKey('type-gam3eya'));
      await reveal(tester, tile);
      await tester.tap(tile);
      await tester.pumpAndSettle();

      await tester.tap(find.widgetWithText(ChoiceChip, 'سهمين'));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const ValueKey('field-amount')),
        '1000',
      );
      await tester.enterText(find.byKey(const ValueKey('field-count')), '10');
      await tester.enterText(find.byKey(const ValueKey('field-turn')), '7');
      await tester.enterText(find.byKey(const ValueKey('field-turn-2')), '3');
      await pickDay(tester, 'field-day', '5');
      expect(
        find.textContaining(
          'هتدفع 2,000 ج.م كل شهر، وتقبض 10,000 ج.م في كل دور: الشهر 3 و7',
        ),
        findsOneWidget,
      );
      await save(tester);

      final input =
          api.lastInput('commitments.create')! as Map<String, Object?>;
      expect(input, containsPair('amount', 1000));
      expect(input, containsPair('gam3eyaTurns', [7, 3]));
    },
  );

  testWidgets(
    'a date that passed is asked about when the app opens; «تخطي» leaves it open',
    (tester) async {
      final api = await _open(tester, withQuestions: true);

      expect(find.byType(DueChecksSheet), findsOneWidget);
      expect(find.text('المواعيد دي عدّت، اتدفعت؟'), findsOneWidget);
      expect(find.text('قسط الشقة'), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('due-checks-skip')));
      await tester.pumpAndSettle();

      expect(find.byType(DueChecksSheet), findsNothing);
      expect(api.lastInput('commitments.answer'), {
        'key': 'due:6:2026-11-01',
        'answer': 'skip',
      });
    },
  );

  testWidgets('«دفعته» on the question shows what will be recorded: the '
      'amount, its own day and the account', (tester) async {
    final api = await _open(
      tester,
      withQuestions: true,
      configure: (api) =>
          api.answer('appConfig.get', (_) => {'today': '2026-11-09'}),
    );

    await tester.tap(
      find.descendant(
        of: find.byType(DueChecksSheet),
        matching: find.text('دفعته'),
      ),
    );
    await tester.pumpAndSettle();

    expect(api.paths, isNot(contains('commitments.pay')));
    await tester.tap(find.byKey(const ValueKey('pay-wallet')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('كارت CIB').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('pay-save')));
    await tester.pumpAndSettle();

    final input = api.lastInput('commitments.pay')! as Map<String, Object?>;
    expect(input, {
      'cashflowId': 6,
      'dueDay': '2026-11-01',
      'amount': 30000,
      'record': true,
      'date': '2026-11-01',
      'walletId': 1,
      'clientRequestId': input['clientRequestId'],
    });
    expect(find.byType(DueChecksSheet), findsNothing);
  });

  testWidgets('a bill that varies is shown as a guess and never recorded as '
      'one', (tester) async {
    final api = await _open(
      tester,
      withQuestions: true,
      configure: (api) => api.answer(
        'commitments.questions',
        (_) => {
          'today': '2026-11-09',
          'dueChecks': [
            {
              'cashflowId': 12,
              'dueDay': '2026-11-05',
              'title': 'الكهربا',
              'kind': 'bill',
              'direction': 'out',
              'status': 'overdue',
              'amount': 437.67,
              'paid': 0,
              'remaining': 437.67,
              'estimated': true,
              'key': 'due:12:2026-11-05',
            },
          ],
          'links': <Object?>[],
        },
      ),
    );
    expect(find.text('حوالي 437.67 ج.م'), findsOneWidget);

    // Paid by someone else: the app still needs what it came to.
    await tester.tap(find.text('اتدفع بره التسجيل'));
    await tester.pumpAndSettle();
    final field = find.byKey(const ValueKey('pay-amount'));
    expect(tester.widget<TextField>(field).controller!.text, isEmpty);
    await tester.tap(find.byKey(const ValueKey('pay-save')));
    await tester.pumpAndSettle();
    expect(api.paths, isNot(contains('commitments.pay')));

    await tester.enterText(field, '512');
    await tester.tap(find.byKey(const ValueKey('pay-save')));
    await tester.pumpAndSettle();
    expect(
      api.lastInput('commitments.pay'),
      allOf(
        containsPair('amount', 512),
        containsPair('record', false),
        isNot(contains('acceptMore')),
      ),
    );
  });

  testWidgets('a gam3eya whose months had begun asks once which were paid', (
    tester,
  ) async {
    final api = await _open(
      tester,
      path: '/commitments/add',
      configure: (api) => api.answer('commitments.create', (input) {
        commitmentsInput(
          input,
          required: {'shape', 'kind'},
          optional: createKeys,
        );
        return {
          'id': 10,
          'payoutId': 11,
          'past': [
            for (final day in ['2026-09-05', '2026-10-05'])
              {
                'cashflowId': 10,
                'dueDay': day,
                'title': 'جمعية',
                'kind': 'gam3eya',
                'direction': 'out',
                'status': 'overdue',
                'amount': 1000,
                'paid': 0,
                'remaining': 1000,
              },
          ],
        };
      }),
    );
    final tile = find.byKey(const ValueKey('type-gam3eya'));
    await reveal(tester, tile);
    await tester.tap(tile);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('field-amount')), '1000');
    await tester.enterText(find.byKey(const ValueKey('field-count')), '10');
    await tester.enterText(find.byKey(const ValueKey('field-turn')), '6');
    await pickDay(tester, 'field-day', '5');
    await save(tester);

    expect(find.text('أنهي دول اتدفع؟'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('past-10-2026-09-05')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('past-save')));
    await tester.pumpAndSettle();
    expect(api.lastInput('commitments.settlePast'), {
      'id': 10,
      'paid': [
        {'cashflowId': 10, 'dueDay': '2026-09-05'},
      ],
    });
    expect(find.byType(PastDatesSheet), findsNothing);
    expect(find.byType(CommitmentDetailScreen), findsOneWidget);
  });

  testWidgets('a long plan shows a year of its dates at a time', (
    tester,
  ) async {
    await _open(
      tester,
      path: CommitmentDetailScreen.pathOf(1),
      configure: (api) => api.answer('commitments.detail', (_) {
        final detail = sampleFridgeDetail();
        return {
          ...detail,
          'dates': [
            for (var index = 0; index < 96; index++)
              {
                'cashflowId': 1,
                'dueDay':
                    '${2027 + index ~/ 12}-${(index % 12 + 1).toString().padLeft(2, '0')}-10',
                'title': 'شقة',
                'kind': 'property',
                'direction': 'out',
                'status': 'due',
                'amount': 10000,
                'paid': 0,
                'remaining': 10000,
              },
          ],
        };
      }),
    );
    expect(find.byType(DueRow, skipOffstage: false), findsNWidgets(12));
    final more = find.byKey(const ValueKey('more-dates'));
    await tester.scrollUntilVisible(more, 300, scrollable: _pageScroll());
    expect(find.text('كمان 84 ميعاد'), findsOneWidget);
    await tester.tap(more);
    await tester.pumpAndSettle();
    expect(find.byType(DueRow, skipOffstage: false), findsNWidgets(36));
  });

  group('editing sends a commitment as it is stored', () {
    Map<String, Object?> detail(
      String kind,
      String shape,
      Map<String, Object?> extra, [
      List<Object?> dates = const [],
    ]) => {
      'today': '2026-11-09',
      'commitment': {
        'id': 5,
        'kind': kind,
        'shape': shape,
        'direction': 'out',
        'title': 'جمعية الشغل',
        'amount': 1000,
        'amountVaries': false,
        'estimatedAmount': null,
        'recurrence': 'monthly',
        'intervalCount': 1,
        'startDay': '2026-08-05',
        'endDay': null,
        'occurrenceCount': 10,
        'totalAmount': null,
        'provider': null,
        'contactName': null,
        'beneficiaryName': null,
        'paymentMethod': null,
        'gam3eyaTurn': 8,
        'status': 'active',
        'remindDaysBefore': null,
        'remindHour': null,
        'remindersEnabled': true,
        'catalog': null,
        'sayHint': null,
        'items': const <Object?>[],
        'progress': {
          'paidCount': 4,
          'totalCount': 10,
          'remainingAmount': 6000,
          'paidAmount': 4000,
          'next': null,
          'lastDay': null,
          'overdue': 0,
        },
        'filing': {'category': 'تحويل', 'subCategory': 'جمعية'},
        ...extra,
      },
      'dates': dates,
    };

    Future<Map<String, Object?>> save(
      WidgetTester tester,
      FakeApi api, {
      String? title,
    }) async {
      await tester.tap(find.byKey(const ValueKey('commitment-edit')));
      await tester.pumpAndSettle();
      if (title != null) {
        await tester.enterText(
          find.byKey(const ValueKey('field-title')),
          title,
        );
      }
      final button = find.byKey(const ValueKey('commitment-save'));
      await tester.ensureVisible(button);
      await tester.tap(button);
      await tester.pumpAndSettle();
      return api.lastInput('commitments.update')! as Map<String, Object?>;
    }

    testWidgets('a renamed gam3eya keeps its ten months', (tester) async {
      final api = await _open(
        tester,
        path: CommitmentDetailScreen.pathOf(5),
        configure: (api) => api.answer(
          'commitments.detail',
          (_) => detail('gam3eya', 'gam3eya', {}),
        ),
      );
      expect(await save(tester, api, title: 'جمعية المكتب'), {
        'id': 5,
        'title': 'جمعية المكتب',
        'amount': 1000,
        'occurrenceCount': 10,
        'startDay': '2026-08-05',
      });
    });

    testWidgets('a debt keeps its installments, and an installment plan its '
        'total', (tester) async {
      var shown = detail('debt', 'balance', {
        'title': 'سلفة من أحمد',
        'totalAmount': 10000,
      });
      final api = await _open(
        tester,
        path: CommitmentDetailScreen.pathOf(5),
        configure: (api) => api.answer('commitments.detail', (_) => shown),
      );
      expect(
        await save(tester, api),
        allOf(
          containsPair('title', 'سلفة من أحمد'),
          containsPair('occurrenceCount', 10),
          containsPair('totalAmount', 10000),
          containsPair('amount', 1000),
        ),
      );

      shown = detail('installment', 'fixed', {'title': 'التلاجة'});
      await tester.fling(
        find.byType(ListView).last,
        const Offset(0, 600),
        1000,
      );
      await tester.pumpAndSettle();
      expect(
        await save(tester, api),
        allOf(
          containsPair('title', 'التلاجة'),
          containsPair('occurrenceCount', 10),
        ),
      );
    });

    Map<String, Object?> school() => detail(
      'school',
      'schedule',
      {
        'title': 'مصاريف محمد · مدرسة النيل',
        'amount': null,
        'startDay': null,
        'occurrenceCount': null,
        'provider': 'مدرسة النيل',
        'beneficiaryName': 'محمد',
        'items': [
          {'dueDay': '2026-09-15', 'amount': '10000.00', 'label': 'الأول'},
          {'dueDay': '2027-01-15', 'amount': '10000.00', 'label': null},
        ],
      },
      [
        // Paid with a late fee: the date came to more, the school's own amount did not change.
        {
          'cashflowId': 5,
          'dueDay': '2026-09-15',
          'title': 'مدرسة',
          'kind': 'school',
          'direction': 'out',
          'status': 'paid',
          'amount': 10200,
          'paid': 10200,
          'remaining': 0,
        },
        {
          'cashflowId': 5,
          'dueDay': '2027-01-15',
          'title': 'مدرسة',
          'kind': 'school',
          'direction': 'out',
          'status': 'due',
          'amount': 10000,
          'paid': 0,
          'remaining': 10000,
        },
      ],
    );

    testWidgets('a school keeps its name and every date, the paid one as it '
        'was entered and not open to change', (tester) async {
      final api = await _open(
        tester,
        path: CommitmentDetailScreen.pathOf(5),
        configure: (api) => api.answer('commitments.detail', (_) => school()),
      );
      expect(await save(tester, api), {
        'id': 5,
        'title': 'مصاريف محمد · مدرسة النيل',
      });
      // Nothing about its dates changed, so none is sent.
      expect(
        api.calls.map((call) => call.path),
        isNot(contains('commitments.replaceItems')),
      );
    });

    testWidgets(
      'a date given another amount or day opens as the page shows it, '
      'and what is typed over it is sent',
      (tester) async {
        final api = await _open(
          tester,
          path: CommitmentDetailScreen.pathOf(5),
          configure: (api) => api.answer('commitments.detail', (_) {
            final data = school();
            final [_, next as Map<String, Object?>] =
                data['dates']! as List<Object?>;
            next['effectiveDay'] = '2027-01-20';
            next['amount'] = 9000;
            return data;
          }),
        );
        await tester.tap(find.byKey(const ValueKey('commitment-edit')));
        await tester.pumpAndSettle();
        final amount = find.byKey(const ValueKey('item-amount-1'));
        expect(
          tester
              .widget<EditableText>(
                find.descendant(
                  of: amount,
                  matching: find.byType(EditableText),
                ),
              )
              .controller
              .text,
          '9000',
        );
        await tester.enterText(amount, '12000');
        final button = find.byKey(const ValueKey('commitment-save'));
        await tester.ensureVisible(button);
        await tester.tap(button);
        await tester.pumpAndSettle();
        expect(api.lastInput('commitments.replaceItems'), {
          'id': 5,
          'items': [
            {'dueDay': '2026-09-15', 'amount': 10000, 'label': 'الأول'},
            {'dueDay': '2027-01-20', 'amount': 12000, 'label': null},
          ],
        });
      },
    );

    testWidgets('a date left without its amount is asked about, not dropped', (
      tester,
    ) async {
      final api = await _open(
        tester,
        path: CommitmentDetailScreen.pathOf(5),
        configure: (api) => api.answer('commitments.detail', (_) => school()),
      );
      await tester.tap(find.byKey(const ValueKey('commitment-edit')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('item-paid-0')), findsOneWidget);
      expect(find.byKey(const ValueKey('item-amount-0')), findsNothing);
      expect(find.byKey(const ValueKey('edit-stays')), findsOneWidget);
      await tester.enterText(find.byKey(const ValueKey('item-amount-1')), '');
      final button = find.byKey(const ValueKey('commitment-save'));
      await tester.ensureVisible(button);
      await tester.tap(button);
      await tester.pumpAndSettle();
      expect(find.text('كل دفعة محتاجة ميعاد ومبلغ.'), findsOneWidget);
      expect(
        api.calls.map((call) => call.path),
        isNot(contains('commitments.replaceItems')),
      );
      expect(
        api.calls.map((call) => call.path),
        isNot(contains('commitments.update')),
      );
    });
  });

  testWidgets('resuming a plan asks which of its passed dates were paid', (
    tester,
  ) async {
    final detail = sampleFridgeDetail();
    final api = await _open(
      tester,
      path: CommitmentDetailScreen.pathOf(1),
      configure: (api) => api
        ..answer(
          'commitments.detail',
          (_) => {
            ...detail,
            'commitment': {
              ...(detail['commitment']! as Map<String, Object?>),
              'status': 'paused',
            },
          },
        )
        ..answer(
          'commitments.setStatus',
          (_) => {
            'success': true,
            'past': [
              for (final day in ['2026-09-10', '2026-10-10'])
                {
                  'cashflowId': 1,
                  'dueDay': day,
                  'title': 'التلاجة',
                  'kind': 'installment',
                  'direction': 'out',
                  'status': 'overdue',
                  'amount': 2000,
                  'paid': 0,
                  'remaining': 2000,
                },
            ],
          },
        )
        ..answer('commitments.settlePast', (_) => {'success': true}),
    );
    await tester.tap(find.byKey(const ValueKey('commitment-resume')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('past-1-2026-09-10')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('past-save')));
    await tester.pumpAndSettle();
    expect(api.lastInput('commitments.settlePast'), {
      'id': 1,
      'paid': [
        {'cashflowId': 1, 'dueDay': '2026-09-10'},
      ],
    });
  });

  testWidgets(
    'without the commitments in the plan the app opens with nothing asked',
    (tester) async {
      tester.view.devicePixelRatio = 1.0;
      tester.view.physicalSize = const Size(800, 1600);
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });
      final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(api);
      api.answer(
        'commitments.questions',
        (_) => throw const TrpcFailure('FORBIDDEN', 403, 'مش في باقتك'),
      );
      await TestApp(token: 'stored-token', api: api).pump(tester);

      expect(find.byType(DueChecksSheet), findsNothing);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'editing a subscription price updates it, keeps its payment method, and refreshes calendar overview',
    (tester) async {
      tester.view.devicePixelRatio = 1.0;
      tester.view.physicalSize = const Size(800, 1600);
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });
      var price = 1100;
      var coachFetches = 0;
      Map<String, Object?> claudeNext() => {
        'cashflowId': 42,
        'dueDay': '2026-11-09',
        'day': '2026-11-09',
        'title': 'Claude',
        'kind': 'subscription',
        'direction': 'out',
        'status': 'due',
        'amount': price,
        'paid': 0,
        'remaining': price,
      };
      Map<String, Object?> claudeRow() => {
        'id': 42,
        'kind': 'subscription',
        'shape': 'recurring',
        'direction': 'out',
        'title': 'Claude',
        'amount': price,
        'amountVaries': false,
        'estimatedAmount': null,
        'recurrence': 'monthly',
        'intervalCount': 1,
        'startDay': '2026-11-09',
        'endDay': null,
        'occurrenceCount': null,
        'totalAmount': null,
        'provider': null,
        'contactName': null,
        'beneficiaryName': null,
        'paymentMethod': 'card',
        'gam3eyaTurn': null,
        'status': 'active',
        'remindDaysBefore': 1,
        'remindHour': null,
        'remindersEnabled': true,
        'catalog': {
          'slug': 'claude',
          'name': 'Claude',
          'nameAr': 'كلود',
          'brandColor': '#D97757',
          'logoUrl': null,
        },
        'sayHint': null,
        'items': const <Object?>[],
        'progress': {
          'paidCount': null,
          'totalCount': null,
          'remainingAmount': null,
          'paidAmount': 0,
          'overdue': 0,
          'next': claudeNext(),
          'lastDay': null,
        },
      };
      final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(api);
      answerSampleCommitments(api);
      api
        ..answer('appConfig.get', (_) => {'today': '2026-11-09'})
        ..answer('coach.overview', (_) {
          coachFetches += 1;
          return {
            'today': '2026-11-09',
            'position': {
              'untilIsPayday': false,
              'until': '2026-12-01',
              'days': 22,
              'wallets': {'total': 5000, 'count': 1, 'unknownAge': 0},
              'duesKnown': price,
              'freeBeforeIncome': 5000 - price,
              'incomeConfirmed': 0,
              'incomeEstimated': 0,
            },
            'due': [
              {
                'cashflowId': 42,
                'dueDay': '2026-11-09',
                'kind': 'subscription',
                'title': 'Claude',
                'amount': price,
                'paid': 0,
                'remaining': price,
                'direction': 'out',
                'status': 'due',
              },
            ],
            'settlements': <Object?>[],
            'plan': null,
          };
        })
        ..answer(
          'commitments.overview',
          (_) => {
            'today': '2026-11-09',
            'items': [claudeRow()],
            'due': [claudeNext()],
            'summary': {
              'dueThisMonth': price,
              'paidThisMonth': 0,
              'leftThisMonth': price,
              'overdue': 0,
              'installmentsLeft': 0,
            },
          },
        )
        ..answer(
          'commitments.detail',
          (_) => {
            'today': '2026-11-09',
            'commitment': {
              ...claudeRow(),
              'filing': {
                'category': 'اشتراكات',
                'subCategory': 'أدوات ذكاء اصطناعي',
              },
            },
            'dates': [claudeNext()],
          },
        )
        ..answer('commitments.update', (input) {
          final map = input! as Map<String, Object?>;
          price = (map['amount']! as num).toInt();
          return {'success': true};
        });
      await TestApp(token: 'stored-token', api: api).pump(tester);

      // Open the Calendar tab so coach.overview is cached at 1,100.
      await tester.tap(find.text('تقويم').last);
      await tester.pumpAndSettle();
      expect(coachFetches, 1);
      expect(find.textContaining('1,100'), findsWidgets);

      // Open commitment detail, edit price 1100 -> 700, save.
      unawaited(
        GoRouter.of(tester.element(find.byType(NavigationBar)))
            .push(CommitmentDetailScreen.pathOf(42)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('commitment-edit')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const ValueKey('field-amount')), '700');
      await tester.ensureVisible(find.byKey(const ValueKey('commitment-save')));
      await tester.tap(find.byKey(const ValueKey('commitment-save')));
      await tester.pumpAndSettle();

      final update =
          api.lastInput('commitments.update')! as Map<String, Object?>;
      expect(update['id'], 42);
      expect(update['amount'], 700);
      // Unchanged, so it is not sent and stays as it was.
      expect(update, isNot(contains('paymentMethod')));
      expect(find.textContaining('700'), findsWidgets);

      // Returning to Calendar sees the refreshed coach.overview with 700 (not cached 1,100).
      GoRouter.of(tester.element(find.byType(CommitmentDetailScreen))).pop();
      await tester.pumpAndSettle();
      expect(coachFetches, greaterThanOrEqualTo(2));
      expect(find.textContaining('700'), findsWidgets);
      expect(find.textContaining('1,100'), findsNothing);
    },
  );

  testWidgets(
    'ended commitments are reachable from the ended filter and can be reopened from their page',
    (tester) async {
      final overview = sampleCommitmentsOverview();
      final items = [
        for (final raw in overview['items']! as List<Object?>)
          if ((raw! as Map)['id'] == 1)
            {...(raw as Map<String, Object?>), 'status': 'ended'}
          else
            raw,
      ];
      final detail = sampleFridgeDetail();
      final api = await _open(
        tester,
        configure: (api) {
          api
            ..answer(
              'commitments.overview',
              (_) => {...overview, 'items': items},
            )
            ..answer(
              'commitments.detail',
              (_) => {
                ...detail,
                'commitment': {
                  ...(detail['commitment']! as Map<String, Object?>),
                  'status': 'ended',
                },
              },
            );
        },
      );

      // Ended commitment is hidden from the default active list and shown under «منتهية».
      expect(find.byKey(const ValueKey('commitment-1')), findsNothing);
      final endedChip = find.byKey(const ValueKey('filter-ended'));
      expect(endedChip, findsOneWidget);
      await tester.ensureVisible(endedChip);
      await tester.tap(endedChip);
      await tester.pumpAndSettle();

      final endedCard = find.byKey(const ValueKey('commitment-1'));
      expect(endedCard, findsOneWidget);
      await tester.tap(endedCard);
      await tester.pumpAndSettle();

      // Payment history and reopen button are available, while active-only pay/reminder/hint controls stay hidden.
      expect(find.textContaining('اتحسب لوحده'), findsOneWidget);
      expect(find.text('دفعته'), findsNothing);
      expect(find.text('التذكير'), findsNothing);
      expect(find.textContaining('لما تدفعه قول'), findsNothing);

      // Tapping an open date on an ended commitment does not open mutation actions.
      final openDate = find.byKey(const ValueKey('date-2026-11-05'));
      if (openDate.evaluate().isNotEmpty) {
        await tester.ensureVisible(openDate);
        await tester.tap(openDate);
        await tester.pumpAndSettle();
        expect(find.byType(DateActionsSheet), findsNothing);
      }

      final reopen = find.byKey(const ValueKey('commitment-resume'));
      expect(reopen, findsOneWidget);
      await tester.ensureVisible(reopen);
      await tester.tap(reopen);
      await tester.pumpAndSettle();
      expect(api.lastInput('commitments.setStatus'), {
        'id': 1,
        'status': 'active',
      });
    },
  );

  testWidgets(
    'month count and gam3eya turn fields accept Arabic-Indic digits',
    (tester) async {
      final api = await _open(tester, path: '/commitments/add');

      final gam3eya = find.byKey(const ValueKey('type-gam3eya'));
      await reveal(tester, gam3eya);
      await tester.tap(gam3eya);
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const ValueKey('field-amount')),
        '١٠٠٠',
      );
      await tester.enterText(find.byKey(const ValueKey('field-count')), '١٠');
      await tester.enterText(find.byKey(const ValueKey('field-turn')), '٣');
      await tester.tap(find.byKey(const ValueKey('field-day')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('12'));
      await tester.tap(
        find.text(
          MaterialLocalizations.of(
            tester.element(find.byType(DatePickerDialog)),
          ).okButtonLabel,
        ),
      );
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const ValueKey('commitment-save')));
      await tester.tap(find.byKey(const ValueKey('commitment-save')));
      await tester.pumpAndSettle();

      final saved =
          api.lastInput('commitments.create')! as Map<String, Object?>;
      expect(saved['shape'], 'gam3eya');
      expect(saved['amount'], 1000);
      expect(saved['occurrenceCount'], 10);
      expect(saved['gam3eyaTurn'], 3);
    },
  );
}
