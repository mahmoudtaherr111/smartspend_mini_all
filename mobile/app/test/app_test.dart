import 'package:bank_capture/bank_capture.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/app.dart';
import 'package:smartspend_app/src/config/app_config.dart';
import 'package:smartspend_app/src/core/install_marker.dart';
import 'package:smartspend_app/src/core/providers.dart';
import 'package:smartspend_app/src/features/lock/app_lock.dart';
import 'package:smartspend_app/src/features/lock/lock_store.dart';

import 'support/test_app.dart';

class _FakeBankCapture implements BankCapture {
  _FakeBankCapture(this.answer);

  CaptureStatus answer;
  int opened = 0;

  @override
  Future<void> decideSender(String name, {required bool send}) async {}

  @override
  Future<void> openBatterySettings() async {}

  @override
  Future<void> openAutostartSettings() async {}

  @override
  Future<CaptureStatus> status() async => answer;

  @override
  Future<void> openAccessSettings() async => opened++;

  @override
  Future<void> connect(CaptureSetup setup) async {}

  @override
  Future<void> disconnect() async {}

  @override
  Future<void> setLanguage(String language) async {}

  @override
  Future<void> updateBaseUrl(String baseUrl) async {}

  @override
  Future<void> sendNow() async {}

  @override
  Future<bool> requestNotificationPermission() async => true;

  @override
  Future<bool> requestSmsPermission() async => false;

  @override
  Future<int> importSmsInbox({int days = 30, int max = 500}) async => 0;
}

/// The app with a phone account already signed in.
Future<_FakeBankCapture> _pumpApp(
  WidgetTester tester, {
  CaptureMethod method = CaptureMethod.notificationListener,
  CaptureAccess access = CaptureAccess.notGranted,
  bool connected = false,
}) async {
  // A tall phone, so the whole More tab, with the capture card at its end, is built without scrolling.
  tester.view
    ..physicalSize = const Size(1080, 3900)
    ..devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final capture = _FakeBankCapture(
    CaptureStatus(
      method: method,
      access: access,
      connected: connected,
      notificationsAllowed: true,
      waiting: 0,
    ),
  );
  final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        appConfigProvider.overrideWithValue(
          AppConfig(
            environment: 'development',
            apiBaseUri: Uri.parse('http://localhost:3000'),
            userAgent: 'SmartSpend-Mobile (test)',
          ),
        ),
        installMarkerProvider.overrideWithValue(MemoryInstallMarker()),
        sessionStoreProvider.overrideWithValue(
          MemorySessionStore('session-token'),
        ),
        httpClientProvider.overrideWithValue(api.client),
        bankCaptureProvider.overrideWithValue(capture),
        lockStoreProvider.overrideWithValue(MemoryLockStore()),
        deviceLockProvider.overrideWithValue(FakeDeviceLock()),
      ],
      child: const SmartSpendApp(),
    ),
  );
  await tester.pumpAndSettle();
  return capture;
}

void main() {
  testWidgets('opens on the record tab, in Arabic, right to left', (
    tester,
  ) async {
    await _pumpApp(tester);

    for (final label in ['تسجيل', 'إحصائيات', 'مركز AI', 'تقويم', 'المزيد']) {
      expect(find.text(label), findsWidgets);
    }
    final context = tester.element(find.byType(NavigationBar));
    expect(Directionality.of(context), TextDirection.rtl);
    // The record tab: the month, an invitation to record, and the sentence box.
    expect(find.textContaining('صرفت في'), findsOneWidget);
    expect(find.text('لسه مفيش عمليات'), findsOneWidget);
    expect(find.byType(TextField), findsOneWidget);
  });

  testWidgets('system back on another tab returns to the record tab', (
    tester,
  ) async {
    await _pumpApp(tester);

    await tester.tap(find.text('المزيد').last);
    await tester.pumpAndSettle();
    expect(find.text('إشعارات البنك والمحفظة'), findsOneWidget);

    // Android's back: handled by the app (true), not by leaving it.
    final handled = await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();

    expect(handled, isTrue);
    expect(find.textContaining('صرفت في'), findsOneWidget);
  });

  testWidgets('the More tab offers to turn bank notifications on', (
    tester,
  ) async {
    await _pumpApp(tester);

    await tester.tap(find.text('المزيد').last);
    await tester.pumpAndSettle();

    expect(find.text('إشعارات البنك والمحفظة'), findsOneWidget);
    expect(find.text('مش شغّالة'), findsOneWidget);
    expect(find.text('شغّل تسجيل رسايل البنك'), findsOneWidget);
  });

  testWidgets('once connected, it asks for notification access', (
    tester,
  ) async {
    final capture = await _pumpApp(tester, connected: true);

    await tester.tap(find.text('المزيد').last);
    await tester.pumpAndSettle();

    expect(find.text('مش شغّالة'), findsOneWidget);

    await tester.ensureVisible(find.text('افتح الإعدادات'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('افتح الإعدادات'));
    await tester.pump();
    expect(capture.opened, 1);
  });

  testWidgets(
    'on an iPhone not connected yet it asks to connect first and claims no state',
    (tester) async {
      await _pumpApp(
        tester,
        method: CaptureMethod.shortcutsAutomation,
        access: CaptureAccess.unknown,
      );

      await tester.tap(find.text('المزيد').last);
      await tester.pumpAndSettle();

      // One card that starts the setup (decision 0069): no steps, no switches, no state claimed before it runs.
      expect(find.text('سجّل مصاريف البنك لوحدها'), findsOneWidget);
      expect(find.byKey(const ValueKey('ios-bank-start')), findsOneWidget);
      expect(find.text('افتح الاختصارات'), findsNothing);
      expect(find.text('شغّالة'), findsNothing);
      expect(find.text('مش شغّالة'), findsNothing);
    },
  );
}
