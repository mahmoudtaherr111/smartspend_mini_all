import 'dart:async';
import 'dart:convert';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_app/src/features/account/money_preferences_screen.dart';
import 'package:smartspend_app/src/features/account/payday_prompt_card.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/lock/app_lock.dart';
import 'package:smartspend_app/src/features/lock/lock_store.dart';
import 'package:smartspend_app/src/features/support/help_center_screen.dart';
import 'package:smartspend_app/src/routing/app_router.dart';

import 'support/sample_month.dart';
import 'support/test_app.dart';

const _pin = '482915';

Future<LockRecord> _makeLock(
  FakeDeviceLock device, {
  int failures = 0,
  DateTime? lastFailureAt,
  Duration relockAfter = const Duration(minutes: 1),
}) async {
  final salt = Uint8List.fromList(List.filled(16, 3));
  final tag = await device.pinTag(
    Uint8List.fromList([...salt, ...utf8.encode(_pin)]),
    create: true,
  );
  return LockRecord(
    accountKey: 'phone:42',
    pinSalt: salt,
    pinTag: tag,
    failures: failures,
    lastFailureAt: lastFailureAt,
    relockAfter: relockAfter,
  );
}

Future<void> _tapPin(WidgetTester tester, String digits) async {
  for (final digit in digits.split('')) {
    await tester.tap(find.text(digit).last);
    await tester.pump();
  }
  await tester.pumpAndSettle();
}

void main() {
  group('money preferences', () {
    testWidgets(
      'shows retry and never saves defaults when profile load fails',
      (tester) async {
        final api = FakeApi()
          ..answer('localAuth.me', (_) => phoneUser())
          ..answer(
            'profile.getSmartProfile',
            (_) => throw ApiException(
              code: 'INTERNAL_SERVER_ERROR',
              httpStatus: 500,
              message: 'تعذّر التحميل',
              path: 'profile.getSmartProfile',
            ),
          );
        answerSampleMonth(api);
        final app = TestApp(token: 'session-token', api: api);
        await app.pump(tester);
        app.container.read(routerProvider).go(MoneyPreferencesScreen.path);
        await tester.pumpAndSettle();

        expect(find.text('جرّب تاني'), findsOneWidget);
        expect(find.text('عندك يوم قبض ثابت'), findsNothing);
        expect(api.paths, isNot(contains('profile.updateSmartProfile')));

        // Tapping Retry shows a spinner while the reload is in flight instead of keeping ErrorState.
        final hold = api.hold('profile.getSmartProfile');
        await tester.tap(find.text('جرّب تاني'));
        await tester.pump();
        expect(find.byType(CircularProgressIndicator), findsOneWidget);
        expect(find.text('جرّب تاني'), findsNothing);
        hold.complete();
        await tester.pumpAndSettle();
      },
    );

    testWidgets('refuses unreadable income values instead of clearing income', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'profile.getSmartProfile',
          (_) => {
            ...sampleSmartProfile(
              financialInfo: {
                'hasFixedSalary': true,
                'salaryDay': 25,
                'averageMonthlyIncome': 15000,
              },
            ),
            'preferences': {'salaryDay': 25, 'currency': 'EGP'},
          },
        );
      answerSampleMonth(api);
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(MoneyPreferencesScreen.path);
      await tester.pumpAndSettle();

      final field = find.byType(TextField);
      await tester.enterText(field, '15.000');
      await tester.ensureVisible(find.text('احفظ'));
      await tester.tap(find.text('احفظ'));
      await tester.pumpAndSettle();

      expect(find.text('اكتب المبلغ بالأرقام بس، زي 15000.'), findsOneWidget);
      expect(api.paths, isNot(contains('profile.updateSmartProfile')));

      await tester.enterText(field, '15 ألف');
      await tester.ensureVisible(find.text('احفظ'));
      await tester.tap(find.text('احفظ'));
      await tester.pumpAndSettle();

      expect(find.text('اكتب المبلغ بالأرقام بس، زي 15000.'), findsOneWidget);
      expect(api.paths, isNot(contains('profile.updateSmartProfile')));
    });
  });

  group('payday prompt card on home', () {
    testWidgets('shows quick choices after first entry and submits selection', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'profile.getSmartProfile',
          (_) => {
            ...sampleSmartProfile(),
            'onboardingAnswers': <String, Object?>{},
          },
        )
        ..answer('profile.submitOnboardingAnswer', (_) => {'success': true});
      answerSampleMonth(api);
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      await tester.pumpAndSettle();

      expect(find.byType(PaydayPromptCard), findsOneWidget);
      expect(find.text('بتقبض يوم كام في الشهر؟'), findsOneWidget);

      await tester.tap(find.text('يوم 25'));
      await tester.pumpAndSettle();

      expect(api.lastInput('profile.submitOnboardingAnswer'), {
        'key': 'salary_day',
        'value': 25,
      });
    });

    testWidgets('hides when the account has no saved entries yet', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'profile.getSmartProfile',
          (_) => {
            ...sampleSmartProfile(),
            'onboardingAnswers': <String, Object?>{},
          },
        );
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      await tester.pumpAndSettle();

      expect(find.text('بتقبض يوم كام في الشهر؟'), findsNothing);
    });
  });

  group('help center validation and ticket follow-ups', () {
    testWidgets('explains minimum length instead of sending short tickets', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer('support.listMine', (_) => []);
      answerSampleMonth(api);
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(HelpCenterScreen.path);
      await tester.pumpAndSettle();

      final fields = find.byType(TextField);
      await tester.enterText(fields.at(0), 'لا');
      await tester.enterText(fields.at(1), 'مش شغال');
      await tester.ensureVisible(find.text('ابعت'));
      await tester.tap(find.text('ابعت'));
      await tester.pumpAndSettle();

      expect(
        find.text('الموضوع قصير أوي. اكتب 3 حروف على الأقل.'),
        findsOneWidget,
      );
      expect(
        find.text('التفاصيل قصيرة أوي. اكتب 10 حروف على الأقل.'),
        findsOneWidget,
      );
      expect(api.paths, isNot(contains('support.create')));
    });

    testWidgets(
      'shows both subject and message errors when subject is 1-2 chars and message is empty',
      (tester) async {
        final api = FakeApi()
          ..answer('localAuth.me', (_) => phoneUser())
          ..answer('support.listMine', (_) => []);
        answerSampleMonth(api);
        final app = TestApp(token: 'session-token', api: api);
        await app.pump(tester);
        app.container.read(routerProvider).go(HelpCenterScreen.path);
        await tester.pumpAndSettle();

        final fields = find.byType(TextField);
        await tester.enterText(fields.at(0), 'لا');
        await tester.enterText(fields.at(1), '');
        await tester.ensureVisible(find.text('ابعت'));
        await tester.tap(find.text('ابعت'));
        await tester.pumpAndSettle();

        expect(
          find.text('الموضوع قصير أوي. اكتب 3 حروف على الأقل.'),
          findsOneWidget,
        );
        expect(
          find.text('التفاصيل قصيرة أوي. اكتب 10 حروف على الأقل.'),
          findsOneWidget,
        );
        expect(api.paths, isNot(contains('support.create')));
      },
    );

    testWidgets(
      'labels closed tickets separately, hides reply on closed tickets, and allows following up resolved tickets',
      (tester) async {
        final api = FakeApi()
          ..answer('localAuth.me', (_) => phoneUser())
          ..answer('support.followUp', (_) => {'success': true})
          ..answer(
            'support.listMine',
            (_) => [
              {
                'id': 7,
                'subject': 'مشكلة في التقرير',
                'message': 'التقرير مش بيفتح معايا',
                'status': 'resolved',
                'response': 'تم الإصلاح في التحديث الأخير',
                'createdAt': '2026-12-01T10:00:00.000Z',
              },
              {
                'id': 8,
                'subject': 'طلب مقفول',
                'message': 'عايز أقفل الطلب القديم ده',
                'status': 'closed',
                'response': 'تم الحل قبل الإغلاق',
                'createdAt': '2026-11-30T10:00:00.000Z',
              },
            ],
          );
        answerSampleMonth(api);
        final app = TestApp(token: 'session-token', api: api);
        await app.pump(tester);
        app.container.read(routerProvider).go(HelpCenterScreen.path);
        await tester.pumpAndSettle();

        expect(find.textContaining('اترد عليها'), findsOneWidget);
        expect(find.textContaining('مقفولة'), findsOneWidget);

        // Expanding the closed ticket must not show a Reply button even when it has a prior reply.
        await tester.ensureVisible(find.text('طلب مقفول'));
        await tester.tap(find.text('طلب مقفول'));
        await tester.pumpAndSettle();
        expect(find.text('رد'), findsOneWidget);

        await tester.ensureVisible(find.text('رد'));
        await tester.tap(find.text('رد'));
        await tester.pumpAndSettle();

        await tester.enterText(
          find.byType(TextField).last,
          'المشكلة لسه موجودة عندي بعد التحديث',
        );
        await tester.tap(find.text('ابعت').last);
        await tester.pumpAndSettle();

        expect(api.lastInput('support.followUp'), {
          'id': 7,
          'message': 'المشكلة لسه موجودة عندي بعد التحديث',
        });
      },
    );
  });

  group('app lock clock and unsent entry warning', () {
    testWidgets('locks when wall clock jumps backward while away', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);

      var mono = 100_000;
      var wall = DateTime(2026, 12, 10, 12, 0);
      final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(api);
      final app = TestApp(token: 'session-token', api: api);
      app.deviceLock.elapsedMs = () => mono;
      app.lockStore.record = await _makeLock(app.deviceLock);

      await withClock(Clock(() => wall), () async {
        await app.pump(tester);
        await _tapPin(tester, _pin);
        expect(app.container.read(appLockProvider).locked, isFalse);

        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.inactive,
        );
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
        await tester.pump();

        // Advance monotonic clock by 10 minutes, move wall clock backward by 1 hour.
        mono += 10 * 60 * 1000;
        wall = wall.subtract(const Duration(hours: 1));
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.inactive,
        );
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.resumed,
        );
        await tester.pumpAndSettle();

        expect(app.container.read(appLockProvider).locked, isTrue);
      });
    });

    testWidgets('keeps wrong-PIN wait when wall clock jumps forward', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);

      var mono = 100_000;
      var wall = DateTime(2026, 12, 10, 12, 0);
      final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(api);
      final app = TestApp(token: 'session-token', api: api);
      app.deviceLock.elapsedMs = () => mono;
      app.lockStore.record = await _makeLock(app.deviceLock, failures: 4);

      await withClock(Clock(() => wall), () async {
        await app.pump(tester);
        final fifth = await app.container
            .read(appLockProvider.notifier)
            .checkPin('000000');
        expect(fifth, isA<PinRejected>());

        // Move wall clock forward 2 hours, monotonic clock only 5 seconds.
        wall = wall.add(const Duration(hours: 2));
        mono += 5_000;

        final again = await app.container
            .read(appLockProvider.notifier)
            .checkPin(_pin);
        expect(again, isA<PinWait>());
      });
    });

    testWidgets('warns about unsent offline entries before final PIN lockout', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);

      final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(api);
      final app = TestApp(token: 'session-token', api: api);
      await app.ledgerStore.write(
        StoredLedger(
          accountKey: 'phone:42',
          outbox: [
            OutboxItem(
              id: 'out-1',
              text: 'قهوة 50',
              state: OutboxState.queued,
              createdAt: DateTime(2026, 12, 10, 10),
            ),
            OutboxItem(
              id: 'out-2',
              text: 'مواصلات 30',
              state: OutboxState.queued,
              createdAt: DateTime(2026, 12, 10, 11),
            ),
          ],
        ),
      );
      app.lockStore.record = await _makeLock(app.deviceLock, failures: 6);
      await app.pump(tester);

      await _tapPin(tester, '111222');

      expect(find.textContaining('فاضل 3 محاولات'), findsOneWidget);
      expect(
        find.textContaining('فيه عمليتين على الموبايل لسه ماتبعتتش'),
        findsOneWidget,
      );
      expect(tester.takeException(), isNull);
    });

    testWidgets(
      'persists monotonic failure time so killing app and setting clock forward cannot bypass wait',
      (tester) async {
        tester.view.physicalSize = const Size(1080, 2400);
        tester.view.devicePixelRatio = 3;
        addTearDown(tester.view.reset);

        var mono = 500_000;
        var wall = DateTime(2026, 12, 10, 12, 0);
        final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
        answerSampleMonth(api);
        final app = TestApp(token: 'session-token', api: api);
        app.deviceLock.elapsedMs = () => mono;
        app.lockStore.record = await _makeLock(app.deviceLock, failures: 4);

        await withClock(Clock(() => wall), () async {
          await app.pump(tester);
          final fifth = await app.container
              .read(appLockProvider.notifier)
              .checkPin('000000');
          expect(fifth, isA<PinRejected>());
          expect(app.lockStore.record.lastFailureElapsedMs, 500_000);

          // Simulate app kill + setting wall clock forward 2 hours while only 5s elapsed monotonically.
          wall = wall.add(const Duration(hours: 2));
          mono += 5_000;

          await tester.pumpWidget(const SizedBox.shrink());
          await tester.pump();

          final restarted = TestApp(token: 'session-token', api: api);
          restarted.deviceLock.elapsedMs = () => mono;
          await restarted.deviceLock.pinTag(Uint8List(0), create: true);
          restarted.lockStore.record = app.lockStore.record;
          await restarted.pump(tester);

          final blocked = await restarted.container
              .read(appLockProvider.notifier)
              .checkPin(_pin);
          expect(blocked, isA<PinWait>());
        });
      },
    );

    testWidgets(
      're-anchors monotonic start after reboot so wrong-PIN wait counts down cleanly',
      (tester) async {
        tester.view.physicalSize = const Size(1080, 2400);
        tester.view.devicePixelRatio = 3;
        addTearDown(tester.view.reset);

        var mono = 500_000;
        var wall = DateTime(2026, 12, 10, 12, 0);
        final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
        answerSampleMonth(api);
        final app = TestApp(token: 'session-token', api: api);
        app.deviceLock.elapsedMs = () => mono;
        app.lockStore.record = await _makeLock(app.deviceLock, failures: 4);

        await withClock(Clock(() => wall), () async {
          await app.pump(tester);
          final fifth = await app.container
              .read(appLockProvider.notifier)
              .checkPin('000000');
          expect(fifth, isA<PinRejected>());

          // Reboot resets uptime to 10s (< 500s) and wall clock jumps forward.
          mono = 10_000;
          wall = wall.add(const Duration(hours: 2));

          await tester.pumpWidget(const SizedBox.shrink());
          await tester.pump();

          final restarted = TestApp(token: 'session-token', api: api);
          restarted.deviceLock.elapsedMs = () => mono;
          await restarted.deviceLock.pinTag(Uint8List(0), create: true);
          restarted.lockStore.record = app.lockStore.record;
          await restarted.pump(tester);

          // Re-anchored to 10_000 in persisted LockRecord.
          expect(restarted.lockStore.record.lastFailureElapsedMs, 10_000);

          // 5s after reboot: still waiting.
          mono = 15_000;
          expect(
            await restarted.container
                .read(appLockProvider.notifier)
                .checkPin(_pin),
            isA<PinWait>(),
          );

          // 31s after reboot (still far below old 500s uptime): wait finishes cleanly.
          mono = 41_000;
          expect(
            await restarted.container
                .read(appLockProvider.notifier)
                .checkPin(_pin),
            isA<PinAccepted>(),
          );
        });
      },
    );

    testWidgets(
      'awaits in-flight background start time and fails closed if monotonic clock is unavailable',
      (tester) async {
        tester.view.physicalSize = const Size(1080, 2400);
        tester.view.devicePixelRatio = 3;
        addTearDown(tester.view.reset);

        final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
        answerSampleMonth(api);
        final app = TestApp(token: 'session-token', api: api);
        var mono = 100_000;
        Completer<int>? slowStart;
        var failClock = false;
        app.deviceLock.elapsedMsAsync = () {
          if (failClock) return Future<int>.error(StateError('clock error'));
          if (slowStart != null) {
            final pending = slowStart!;
            slowStart = null;
            return pending.future;
          }
          return Future<int>.value(mono);
        };
        app.lockStore.record = await _makeLock(app.deviceLock);

        await app.pump(tester);
        await _tapPin(tester, _pin);
        expect(app.container.read(appLockProvider).locked, isFalse);

        // Hide while start reading is still in flight, then resume immediately with +2m monotonic time.
        slowStart = Completer<int>();
        final pendingStart = slowStart!;
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.inactive,
        );
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
        mono += 2 * 60 * 1000;
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.inactive,
        );
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.resumed,
        );
        pendingStart.complete(100_000);
        await tester.pumpAndSettle();
        expect(app.container.read(appLockProvider).locked, isTrue);

        // Unlock, then fail monotonic clock on hide -> must fail closed and lock on resume.
        await _tapPin(tester, _pin);
        expect(app.container.read(appLockProvider).locked, isFalse);
        failClock = true;
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.inactive,
        );
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
        await tester.pump();
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.inactive,
        );
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.resumed,
        );
        await tester.pumpAndSettle();
        expect(app.container.read(appLockProvider).locked, isTrue);
      },
    );

    testWidgets(
      'refreshes wait countdown on resume and does not overflow at 320x568 with 2x text',
      (tester) async {
        tester.view.physicalSize = const Size(320, 568);
        tester.view.devicePixelRatio = 1;
        tester.platformDispatcher.textScaleFactorTestValue = 2.0;
        addTearDown(() {
          tester.platformDispatcher.clearTextScaleFactorTestValue();
          tester.view.reset();
        });

        var mono = 100_000;
        var wall = DateTime(2026, 12, 10, 12, 0);
        final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
        answerSampleMonth(api);
        final app = TestApp(token: 'session-token', api: api);
        app.deviceLock.elapsedMs = () => mono;
        await app.ledgerStore.write(
          StoredLedger(
            accountKey: 'phone:42',
            outbox: [
              OutboxItem(
                id: 'out-1',
                text: 'قهوة 50',
                state: OutboxState.queued,
                createdAt: DateTime(2026, 12, 10, 10),
              ),
            ],
          ),
        );
        app.lockStore.record = await _makeLock(app.deviceLock, failures: 6);

        await withClock(Clock(() => wall), () async {
          await app.pump(tester);
          // 7th failure triggers 5-minute wait and unsent warning.
          await _tapPin(tester, '111222');

          expect(find.textContaining('فاضل 3 محاولات'), findsOneWidget);
          expect(
            find.textContaining('فيه عملية واحدة على الموبايل لسه ماتبعتتش'),
            findsOneWidget,
          );
          expect(find.textContaining('5:00'), findsOneWidget);
          expect(tester.takeException(), isNull);

          // Advance 2 minutes while backgrounded and resume: countdown refreshes immediately.
          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.inactive,
          );
          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.hidden,
          );
          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.paused,
          );
          mono += 120_000;
          wall = wall.add(const Duration(minutes: 2));
          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.hidden,
          );
          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.inactive,
          );
          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.resumed,
          );
          await tester.pump();
          await tester.pump();

          expect(find.textContaining('3:00'), findsOneWidget);
          expect(tester.takeException(), isNull);
        });
      },
    );
  });
}
