import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/goals/goal_detail_sheet.dart';
import 'package:smartspend_app/src/features/goals/goal_form_sheet.dart';
import 'package:smartspend_app/src/features/goals/goals_screen.dart';
import 'package:smartspend_app/src/routing/app_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/test_app.dart';

void main() {
  group('Goals & Milestone Celebration (MON-04 / MON-05 / GAP-16)', () {
    testWidgets('GoalsScreen displays empty state when user has no goals', (
      tester,
    ) async {
      final api = FakeApi();
      api.answer('localAuth.me', (_) => phoneUser());
      api.answer(
        'goals.list',
        (_) => {'goals': <Map<String, Object?>>[], 'isPro': false},
      );

      final app = TestApp(token: 'test-token', api: api);
      await app.pump(tester);

      app.container.read(routerProvider).go(GoalsScreen.path);
      await tester.pumpAndSettle();

      expect(find.text('أهداف التوفير'), findsOneWidget);
      expect(find.text('لسه مفيش أهداف'), findsOneWidget);
      expect(find.text('اعمل هدف جديد'), findsOneWidget);
    });

    testWidgets(
      'Creating goal enforces required target amount without silent 50k default (GAP-16)',
      (tester) async {
        final api = FakeApi();
        api.answer('localAuth.me', (_) => phoneUser());
        api.answer(
          'goals.list',
          (_) => {'goals': <Map<String, Object?>>[], 'isPro': false},
        );

        Map<String, Object?>? createdArgs;
        api.answer('goals.create', (args) {
          createdArgs = args as Map<String, Object?>?;
          return {'id': 99, 'success': true};
        });

        final app = TestApp(token: 'test-token', api: api);
        await app.pump(tester);

        app.container.read(routerProvider).go(GoalsScreen.path);
        await tester.pumpAndSettle();

        await tester.tap(find.text('اعمل هدف جديد'));
        await tester.pumpAndSettle();

        expect(find.byType(GoalFormSheet), findsOneWidget);

        // Enter title only, leave amount empty
        await tester.enterText(find.byType(TextField).first, 'عمرة شعبان');
        await tester.pumpAndSettle();

        // Submit without amount -> Must show error and not call API!
        await tester.ensureVisible(
          find.widgetWithText(SmartSpendButton, 'اعمل الهدف'),
        );
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(SmartSpendButton, 'اعمل الهدف'));
        await tester.pumpAndSettle();

        expect(find.text('اكتب المبلغ المستهدف'), findsOneWidget);
        expect(createdArgs, isNull);

        // Now enter valid amount: 35000
        await tester.enterText(find.byType(TextField).at(1), '35000');
        await tester.pumpAndSettle();

        await tester.ensureVisible(
          find.widgetWithText(SmartSpendButton, 'اعمل الهدف'),
        );
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(SmartSpendButton, 'اعمل الهدف'));
        await tester.pumpAndSettle();

        expect(createdArgs, isNotNull);
        expect(createdArgs!['title'], 'عمرة شعبان');
        expect(createdArgs!['targetAmount'], 35000.0);
      },
    );

    testWidgets(
      'GoalDetailSheet displays saved AI analysis (MON-05 / GAP-16)',
      (tester) async {
        final api = FakeApi();
        api.answer('localAuth.me', (_) => phoneUser());
        api.answer(
          'goals.list',
          (_) => {
            'goals': [
              {
                'id': 101,
                'title': 'شراء لابتوب برمجة',
                'description': 'ماك بوك للعمل الحر',
                'targetAmount': 60000,
                'status': 'active',
                'savedAmount': 0,
                'lastAnalyzedAt': '2026-10-31T10:00:00Z',
                'aiPlan': {
                  'insight': 'تقدر توصل لهدفك خلال 4 شهور لو وفرت 15,000 ج.م شهرياً من مصاريف الترفيه.',
                  'plan': [
                    'تخصيص 500 ج.م أسبوعياً من مصاريف الأكل بالخارج',
                    'تحويل أرباح العمل الحر مباشرة لحساب التوفير',
                  ],
                  'weekly_actions': ['فرملة طلبات التوصيل لمرة واحدة أسبوعياً'],
                  'alerts': ['انتبه لعروض الجمعة البيضاء لتوفير 10% من السعر'],
                },
              },
            ],
            'isPro': true,
          },
        );

        final app = TestApp(token: 'test-token', api: api);
        await app.pump(tester);

        app.container.read(routerProvider).go(GoalsScreen.path);
        await tester.pumpAndSettle();

        expect(find.text('شراء لابتوب برمجة'), findsOneWidget);
        expect(find.text('خطة ذكية'), findsOneWidget);

        // Tap on goal card to open details
        await tester.tap(find.text('شراء لابتوب برمجة'));
        await tester.pumpAndSettle();

        expect(find.byType(GoalDetailSheet), findsOneWidget);
        expect(find.text('تحليل الهدف'), findsOneWidget);
        expect(
          find.textContaining('تقدر توصل لهدفك خلال 4 شهور'),
          findsOneWidget,
        );
        expect(find.textContaining('تخصيص 500 ج.م أسبوعياً'), findsOneWidget);
        expect(find.textContaining('فرملة طلبات التوصيل'), findsOneWidget);
      },
    );

    testWidgets(
      'Completing a goal invokes goals.setStatus and triggers MilestoneCelebration',
      (tester) async {
        final api = FakeApi();
        api.answer('localAuth.me', (_) => phoneUser());
        api.answer(
          'goals.list',
          (_) => {
            'goals': [
              {
                'id': 102,
                'title': 'صندوق الطوارئ',
                'targetAmount': 20000,
                'status': 'active',
                'savedAmount': 0,
              },
            ],
            'isPro': false,
          },
        );

        Map<String, Object?>? statusArgs;
        api.answer('goals.setStatus', (args) {
          statusArgs = args as Map<String, Object?>?;
          return {'success': true};
        });

        final app = TestApp(token: 'test-token', api: api);
        await app.pump(tester);

        app.container.read(routerProvider).go(GoalsScreen.path);
        await tester.pumpAndSettle();

        await tester.tap(find.text('صندوق الطوارئ'));
        await tester.pumpAndSettle();

        // Tap complete goal button
        await tester.tap(find.text('الهدف اتحقق!'));
        await tester.pumpAndSettle();

        expect(statusArgs, isNotNull);
        expect(statusArgs!['goalId'], 102);
        expect(statusArgs!['status'], 'completed');

        // MilestoneCelebration should be displayed!
        expect(find.byType(MilestoneCelebration), findsOneWidget);
        expect(find.text('ألف مبروك!'), findsOneWidget);
      },
    );

    testWidgets('editing a goal changes it, and its sheet shows the new one', (
      tester,
    ) async {
      final long = 'ن' * 139;
      final goals = <Map<String, Object?>>[
        {
          'id': 1,
          'title': 'عمرة',
          'description': long,
          'targetAmount': '40000',
          'status': 'active',
          'savedAmount': 0,
        },
        {
          'id': 2,
          'title': 'لابتوب',
          'targetAmount': '10000',
          'status': 'active',
          'savedAmount': 0,
        },
      ];
      Map<Object?, Object?>? change;
      final api = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'goals.list',
          (_) => {
            'goals': [...goals],
            'isPro': false,
          },
        )
        ..answer('goals.update', (input) {
          change = input! as Map<Object?, Object?>;
          goals[0] = {
            ...goals[0],
            'title': change!['title'],
            'targetAmount': '${change!['targetAmount']}',
          };
          return {'success': true, 'goal': goals[0]};
        })
        ..answer('goals.setStatus', (_) => {'success': true});
      final app = TestApp(token: 'test-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(GoalsScreen.path);
      await tester.pumpAndSettle();
      await tester.tap(find.text('عمرة'));
      await tester.pumpAndSettle();

      await tester.tap(find.byIcon(Icons.edit_outlined));
      await tester.pumpAndSettle();
      Finder formField() => find.descendant(
        of: find.byType(GoalFormSheet),
        matching: find.byType(TextField),
      );
      await tester.enterText(formField().first, 'عمرة رمضان');
      await tester.enterText(formField().at(1), '45000');
      await tester.pumpAndSettle();
      final save = find.text('احفظ التعديلات').last;
      await tester.ensureVisible(save);
      await tester.pumpAndSettle();
      // The list answers late: the sheet does not wait for it to show what was saved.
      final list = api.hold('goals.list');
      await tester.tap(save);
      await tester.pumpAndSettle();

      final sheet = find.byType(GoalDetailSheet);
      Finder inSheet(Pattern text) =>
          find.descendant(of: sheet, matching: find.textContaining(text));
      expect(inSheet('عمرة رمضان'), findsOneWidget);
      // The header and what is saved toward it.
      expect(inSheet('45,000'), findsNWidgets(2));
      expect(change, containsPair('goalId', 1));
      // The assistant's long note is kept whole.
      expect(change, containsPair('description', long));
      expect(api.paths, isNot(contains('goals.delete')));
      expect(api.paths, isNot(contains('goals.create')));
      list.complete();
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.text('الهدف اتحقق!'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('الهدف اتحقق!'));
      await tester.pumpAndSettle();
      expect(api.lastInput('goals.setStatus'), containsPair('goalId', 1));
    });

    testWidgets('goals that cannot be read again stay, and say they are old', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'goals.list',
          (_) => {
            'goals': [
              for (final (id, title) in [(1, 'عمرة'), (2, 'لابتوب')])
                {
                  'id': id,
                  'title': title,
                  'targetAmount': '40000',
                  'status': 'active',
                  'savedAmount': 0,
                },
            ],
            'isPro': false,
          },
        )
        ..answer('goals.setStatus', (_) => {'success': true})
        ..answer('goals.delete', (_) => {'success': true});
      final app = TestApp(token: 'test-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(GoalsScreen.path);
      await tester.pumpAndSettle();
      api.offline = true;
      await tester.fling(find.text('عمرة'), const Offset(0, 500), 1500);
      await tester.pumpAndSettle();
      expect(find.text('عمرة'), findsOneWidget);
      expect(
        find.textContaining('ماقدرناش نحدّث البيانات دلوقتي'),
        findsOneWidget,
      );
      api.offline = false;

      // What the server did shows even when the list after it never arrives.
      api.answer(
        'goals.list',
        (_) => throw const TrpcFailure('INTERNAL_SERVER_ERROR', 500, 'failed'),
      );
      await tester.tap(find.text('لابتوب'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('وقّف مؤقتًا'));
      await tester.pumpAndSettle();
      expect(find.text('أهداف متوقفة'), findsOneWidget);

      await tester.tap(find.text('عمرة'));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.delete_outline_rounded));
      await tester.pumpAndSettle();
      await tester.tap(find.text('أكد المسح'));
      await tester.pumpAndSettle();
      expect(find.text('عمرة'), findsNothing);
      expect(find.text('لابتوب'), findsOneWidget);
    });

    testWidgets('an action on a goal deleted elsewhere is not celebrated', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'goals.list',
          (_) => {
            'goals': [
              {
                'id': 1,
                'title': 'عمرة',
                'targetAmount': '40000',
                'status': 'active',
                'savedAmount': 0,
              },
            ],
            'isPro': false,
          },
        )
        ..answer(
          'goals.setStatus',
          (_) => throw const TrpcFailure('NOT_FOUND', 404, 'الهدف غير موجود'),
        );
      final app = TestApp(token: 'test-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(GoalsScreen.path);
      await tester.pumpAndSettle();
      await tester.tap(find.text('عمرة'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('الهدف اتحقق!'));
      await tester.pumpAndSettle();
      expect(find.byType(MilestoneCelebration), findsNothing);
      expect(find.byType(SnackBar), findsOneWidget);
    });

    testWidgets(
      'Free plan with 3 active goals opens UpgradePromptSheet on add',
      (tester) async {
        final api = FakeApi();
        api.answer('localAuth.me', (_) => phoneUser());
        api.answer(
          'goals.list',
          (_) => {
            'goals': [
              {
                'id': 1,
                'title': 'هدف 1',
                'targetAmount': 5000,
                'status': 'active',
                'savedAmount': 0,
              },
              {
                'id': 2,
                'title': 'هدف 2',
                'targetAmount': 10000,
                'status': 'active',
                'savedAmount': 0,
              },
              {
                'id': 3,
                'title': 'هدف 3',
                'targetAmount': 15000,
                'status': 'active',
                'savedAmount': 0,
              },
            ],
            'isPro': false,
          },
        );

        final app = TestApp(token: 'test-token', api: api);
        await app.pump(tester);

        app.container.read(routerProvider).go(GoalsScreen.path);
        await tester.pumpAndSettle();

        // Tap add icon in AppBar
        await tester.tap(find.byIcon(Icons.add_rounded));
        await tester.pumpAndSettle();

        // UpgradePromptSheet should appear because active goals limit is 3 on Free plan
        expect(find.byType(UpgradePromptSheet), findsOneWidget);
      },
    );
  });

  testWidgets('money put aside is added from the goal and counted', (
    tester,
  ) async {
    final api = FakeApi();
    var saved = 0;
    api
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer(
        'goals.list',
        (_) => {
          'goals': [
            {
              'id': 5,
              'title': 'عمرة',
              'targetAmount': '40000.00',
              'status': 'active',
              'savedAmount': saved,
              'remainingAmount': 40000 - saved,
              'monthlyNeeded': 3800,
            },
          ],
          'isPro': false,
        },
      )
      ..answer('goals.contributions', (_) => <Object?>[])
      ..answer('goals.addContribution', (_) {
        saved = 2000;
        return {'success': true};
      });
    final app = TestApp(token: 'test-token', api: api);
    await app.pump(tester);
    app.container.read(routerProvider).go(GoalsScreen.path);
    await tester.pumpAndSettle();
    await tester.tap(find.text('عمرة'));
    await tester.pumpAndSettle();

    final sheet = find.byType(GoalDetailSheet);
    await tester.enterText(
      find.descendant(of: sheet, matching: find.byType(TextField)),
      '٢٠٠٠',
    );
    final add = find.text('ضيف للهدف');
    await tester.ensureVisible(add);
    await tester.tap(add);
    await tester.pumpAndSettle();

    final sent =
        api.lastInput('goals.addContribution')! as Map<String, Object?>;
    expect(sent['amount'], 2000);
    expect(sent['clientRequestId'], isNotEmpty);
    expect(
      find.descendant(of: sheet, matching: find.textContaining('2,000')),
      findsOneWidget,
    );
  });
}
