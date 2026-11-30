import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/features/ledger/record_screen.dart';
import 'package:smartspend_app/src/features/lock/lock_store.dart';
import 'package:smartspend_app/src/features/more/more_screen.dart';
import 'package:smartspend_app/src/features/notifications/notification_settings_screen.dart';
import 'package:smartspend_app/src/features/notifications/push_notification_service.dart';
import 'package:smartspend_app/src/routing/app_router.dart';

import 'support/test_app.dart';

FakeApi _api() => FakeApi()
  ..answer('localAuth.me', (_) => phoneUser())
  ..answer(
    'profile.getMyProfile',
    (_) => {'userId': 42, 'preferences': <String, Object?>{}},
  )
  ..answer('profile.getInAppNotifications', (_) => <Object?>[]);

const _push = ForegroundPush(
  title: 'ميزانية أكل قربت تخلص',
  body: 'صرفت 850 من 1,000 جنيه.',
  route: '/budgets',
);

Future<void> _openSettings(TestApp app, WidgetTester tester) async {
  app.container.read(routerProvider).go(NotificationSettingsScreen.path);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('a signed-in phone starts push for the account', (tester) async {
    final app = TestApp(token: 'session-token', api: _api());
    await app.pump(tester);
    expect(app.push.initializations, 1);
  });

  testWidgets('a push that arrives while the app is open shows as a notice', (
    tester,
  ) async {
    final app = TestApp(token: 'session-token', api: _api());
    await app.pump(tester);

    app.push.receive(_push);
    await tester.pumpAndSettle();

    expect(find.text('${_push.title}\n${_push.body}'), findsOneWidget);
  });

  testWidgets('on the record tab the notice shows in the tab notice area', (
    tester,
  ) async {
    final app = TestApp(token: 'session-token', api: _api());
    await app.pump(tester);
    app.container.read(routerProvider).go(RecordScreen.path);
    await tester.pumpAndSettle();

    app.push.receive(_push);
    await tester.pumpAndSettle();

    expect(
      find.descendant(
        of: find.byKey(recordScaffoldMessengerKey),
        matching: find.text('${_push.title}\n${_push.body}'),
      ),
      findsOneWidget,
    );
  });

  testWidgets('on another tab the notice shows on the shell', (tester) async {
    final app = TestApp(token: 'session-token', api: _api());
    await app.pump(tester);
    app.container.read(routerProvider).go(MoreScreen.path);
    await tester.pumpAndSettle();

    app.push.receive(_push);
    await tester.pumpAndSettle();

    final notice = find.text('${_push.title}\n${_push.body}');
    expect(notice, findsOneWidget);
    expect(
      find.descendant(
        of: find.byKey(recordScaffoldMessengerKey),
        matching: notice,
      ),
      findsNothing,
    );
  });

  testWidgets('only the title shows while amounts are hidden', (tester) async {
    final app = TestApp(token: 'session-token', api: _api());
    app.lockStore.record = const LockRecord(
      accountKey: 'phone:42',
      hideAmounts: true,
    );
    await app.pump(tester);

    app.push.receive(_push);
    await tester.pumpAndSettle();

    expect(find.text(_push.title), findsOneWidget);
    expect(find.textContaining('850'), findsNothing);
  });

  group('notification settings', () {
    testWidgets(
      'asks the phone when the switch reads on but the phone has not allowed them',
      (tester) async {
        final app = TestApp(token: 'session-token', api: _api());
        app.push.permissionNow = PushPermission.notGranted;
        await app.pump(tester);
        await _openSettings(app, tester);

        expect(
          find.textContaining('الإشعارات مقفولة على الموبايل ده'),
          findsOneWidget,
        );
        await tester.tap(find.text('متابعة'));
        await tester.pumpAndSettle();

        expect(app.push.requests, 1);
        expect(
          find.textContaining('الإشعارات مقفولة على الموبايل ده'),
          findsNothing,
        );
      },
    );

    testWidgets('says how to turn them on when the phone says no', (
      tester,
    ) async {
      final app = TestApp(token: 'session-token', api: _api());
      app.push
        ..permissionNow = PushPermission.notGranted
        ..grantOnRequest = false;
      await app.pump(tester);
      await _openSettings(app, tester);

      await tester.tap(find.text('متابعة'));
      await tester.pumpAndSettle();

      expect(
        find.text(
          'الإشعارات لسه مقفولة. فعّلها لـ SmartSpend من إعدادات الموبايل.',
        ),
        findsOneWidget,
      );
      expect(
        find.textContaining('الإشعارات مقفولة على الموبايل ده'),
        findsOneWidget,
      );
    });

    testWidgets('shows no request when the phone already allows them', (
      tester,
    ) async {
      final app = TestApp(token: 'session-token', api: _api());
      await app.pump(tester);
      await _openSettings(app, tester);

      expect(find.text('متابعة'), findsNothing);
      expect(app.push.requests, 0);
    });

    testWidgets('shows no request on a build without push', (tester) async {
      final app = TestApp(token: 'session-token', api: _api());
      app.push.permissionNow = PushPermission.unavailable;
      await app.pump(tester);
      await _openSettings(app, tester);

      expect(find.text('متابعة'), findsNothing);
    });
  });
}
