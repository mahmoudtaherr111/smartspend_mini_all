import 'package:bank_capture/bank_capture.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/features/ledger/record_screen.dart';
import 'package:smartspend_app/src/features/lock/lock_store.dart';
import 'package:smartspend_app/src/features/more/more_screen.dart';
import 'package:smartspend_app/src/features/notifications/notification_settings_screen.dart';
import 'package:smartspend_app/src/features/notifications/push_notification_service.dart';
import 'package:smartspend_app/src/features/notifications/push_permission_offer.dart';
import 'package:smartspend_app/src/routing/app_router.dart';

import 'support/test_app.dart';

FakeApi _api() => FakeApi()
  ..answer('localAuth.me', (_) => phoneUser())
  ..answer('profile.getSmartProfile', (_) => sampleSmartProfile())
  ..answer('profile.getMyProfile', (_) => sampleSmartProfile())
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
        of: find.byKey(app.container.read(recordMessengerKeyProvider)),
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
        of: find.byKey(app.container.read(recordMessengerKeyProvider)),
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
        findsAtLeastNWidgets(1),
      );
      expect(find.text('افتح إعدادات الإشعارات'), findsAtLeastNWidgets(1));
      await tester.tap(find.text('افتح إعدادات الإشعارات').first);
      await tester.pumpAndSettle();
      expect(app.push.settingsOpened, 1);

      // Reopening Settings › Notifications remembers the refusal and shows the settings link directly.
      app.container.read(routerProvider).go(MoreScreen.path);
      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
      await _openSettings(app, tester);
      expect(find.text('افتح إعدادات الإشعارات'), findsOneWidget);
      expect(find.text('متابعة'), findsNothing);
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

    testWidgets('each switch saves the preference the server reads', (
      tester,
    ) async {
      final preferences = <String, Object?>{};
      Map<String, Object?> profile(Object? _) => {
        ...sampleSmartProfile(),
        'preferences': preferences,
      };
      final api = _api()
        ..answer('profile.getSmartProfile', profile)
        ..answer('profile.getMyProfile', profile)
        ..answer('profile.updateSmartProfile', (input) {
          preferences.addAll(
            ((input! as Map)['preferences'] as Map).cast<String, Object?>(),
          );
          return {'success': true};
        });
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      await _openSettings(app, tester);

      SwitchListTile tile(String name) =>
          tester.widget<SwitchListTile>(find.byKey(ValueKey(name)));
      // Offers are off until the person chooses them; the rest are on.
      expect(tile('notifyBudgets').value, isTrue);
      expect(tile('notifyPayments').value, isTrue);
      expect(tile('notifyDaily').value, isTrue);
      expect(tile('notifyOffers').value, isFalse);

      await tester.ensureVisible(find.byKey(const ValueKey('notifyPayments')));
      await tester.tap(find.byKey(const ValueKey('notifyPayments')));
      await tester.pumpAndSettle();

      expect(api.lastInput('profile.updateSmartProfile'), {
        'preferences': {'notifyPayments': false},
      });
      expect(tile('notifyPayments').value, isFalse);
      expect(find.text('إعدادات الإشعارات اتحفظت'), findsOneWidget);
    });

    testWidgets('a refused change goes back and says so in words', (
      tester,
    ) async {
      final api = _api()
        ..answer(
          'profile.updateSmartProfile',
          (_) => throw const ApiException(
            code: 'BAD_REQUEST',
            httpStatus: 400,
            message: 'ماقدرناش نكمّل الطلب. جرّب تاني.',
          ),
        );
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      await _openSettings(app, tester);

      final tile = find.widgetWithText(SwitchListTile, 'تنبيهات الميزانية');
      await tester.tap(tile);
      await tester.pumpAndSettle();

      expect(tester.widget<SwitchListTile>(tile).value, isTrue);
      expect(find.text('ماقدرناش نكمّل الطلب. جرّب تاني.'), findsOneWidget);
    });
  });

  group('the offer after a save', () {
    FakeApi savingApi() => _api()
      ..answer(
        'ai.parseExpense',
        (_) => {
          'text': 'طلبات 185',
          'decision': 'auto_save',
          'items': [
            {
              'amount': 185,
              'type': 'expense',
              'category': 'أكل وشرب',
              'subCategory': 'عام',
              'description': 'طلبات',
              'currency': 'EGP',
            },
          ],
          'clarificationQuestion': null,
          'clarificationId': null,
          'classificationLogId': 901,
        },
      )
      ..answer('expense.create', (_) => {'id': 77});

    Future<void> saveOne(WidgetTester tester) async {
      await tester.enterText(find.byType(TextField), 'طلبات 185');
      await tester.tap(find.byTooltip('ابعت'));
      await tester.pumpAndSettle();
    }

    testWidgets(
      'a phone that does not allow notifications is told what they bring, then asked',
      (tester) async {
        final app = TestApp(token: 'session-token', api: savingApi());
        app.push.permissionNow = PushPermission.notGranted;
        await app.pump(tester);

        await saveOne(tester);
        expect(find.text('نفكّرك ونتابع ميزانيتك؟'), findsOneWidget);
        expect(app.push.requests, 0);

        await tester.tap(find.text('فعّل الإشعارات'));
        await tester.pumpAndSettle();
        expect(app.push.requests, 1);
        expect(app.preferences.preferences.pushOfferCount, 1);
      },
    );

    testWidgets('«مش دلوقتي» asks the phone nothing and waits a week', (
      tester,
    ) async {
      final app = TestApp(token: 'session-token', api: savingApi());
      app.push.permissionNow = PushPermission.notGranted;
      await app.pump(tester);

      await saveOne(tester);
      await tester.tap(find.text('مش دلوقتي'));
      await tester.pumpAndSettle();
      expect(app.push.requests, 0);

      await saveOne(tester);
      expect(find.text('نفكّرك ونتابع ميزانيتك؟'), findsNothing);
    });

    testWidgets('a phone that already allows them is never offered', (
      tester,
    ) async {
      final app = TestApp(token: 'session-token', api: savingApi());
      await app.pump(tester);

      await saveOne(tester);
      expect(find.text('نفكّرك ونتابع ميزانيتك؟'), findsNothing);
    });

    test('comes back after a week, three times at most', () {
      final now = DateTime.utc(2026, 12, 19, 12);
      expect(mayOfferPush(const DevicePreferences(), now), isTrue);
      expect(
        mayOfferPush(
          DevicePreferences(
            pushOfferCount: 1,
            pushOfferedAt: now.subtract(const Duration(days: 6)),
          ),
          now,
        ),
        isFalse,
      );
      expect(
        mayOfferPush(
          DevicePreferences(
            pushOfferCount: 2,
            pushOfferedAt: now.subtract(const Duration(days: 7)),
          ),
          now,
        ),
        isTrue,
      );
      expect(
        mayOfferPush(
          DevicePreferences(
            pushOfferCount: 3,
            pushOfferedAt: now.subtract(const Duration(days: 30)),
          ),
          now,
        ),
        isFalse,
      );
    });

    test('the phone keeps when it was offered', () {
      final at = DateTime.utc(2026, 12, 19, 12);
      final back = DevicePreferences.fromJson(
        DevicePreferences(
          pushOfferCount: 2,
          pushOfferedAt: at,
          pushPermissionDenied: true,
        ).toJson(),
      );
      expect(back.pushOfferCount, 2);
      expect(back.pushOfferedAt, at);
      expect(back.pushPermissionDenied, isTrue);
    });

    testWidgets(
      'returning from Android notification access settings with access granted offers push once',
      (tester) async {
        final api = _api()
          ..answer(
            'capture.status',
            (_) => {
              'consented': true,
              'aiReading': true,
              'automatic': true,
              'consentTextVersion': 'v1',
              'companies': <String>[],
              'limit': 0,
              'used': 0,
              'held': 0,
              'questions': false,
              'questionsEnabled': false,
              'samples': false,
              'samplesOffered': false,
            },
          )
          ..answer('capture.pending', (_) => <Object?>[]);
        final app = TestApp(token: 'session-token', api: api);
        app.push.permissionNow = PushPermission.notGranted;
        app.bankCapture
          ..method = CaptureMethod.notificationListener
          ..access = CaptureAccess.notGranted
          ..setup = CaptureSetup(
            baseUrl: 'http://localhost:3000',
            deviceToken: 'dev-token',
            ownerKey: 'local:42',
            language: 'ar',
          );
        await app.pump(tester);
        app.container.read(routerProvider).go(MoreScreen.path);
        await tester.pumpAndSettle();

        expect(find.text('نفكّرك ونتابع ميزانيتك؟'), findsNothing);

        // User grants Android notification listener access and returns to SmartSpend.
        app.bankCapture.access = CaptureAccess.granted;
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.resumed,
        );
        await tester.pumpAndSettle();

        expect(find.text('نفكّرك ونتابع ميزانيتك؟'), findsOneWidget);
        await tester.tap(find.text('مش دلوقتي'));
        await tester.pumpAndSettle();

        // A second resume does not offer again in the same session.
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.resumed,
        );
        await tester.pumpAndSettle();
        expect(find.text('نفكّرك ونتابع ميزانيتك؟'), findsNothing);
      },
    );
  });
}
