// Screenshots of the app on a real Android emulator and iOS simulator, for people who review the app without a
// phone or a Mac. .github/workflows/mobile-screenshots.yml runs it on GitHub's machines:
//   flutter drive --driver=test_driver/integration_test.dart --target=integration_test/screenshots_test.dart
// and test_driver/integration_test.dart saves each picture under build/screenshots/.
//
// The API is the widget tests' fake (test/support/test_app.dart), so no server is needed; the bank capture card
// talks to the real native code of the phone. A new screen belongs here, so its picture reaches the gallery.
import 'dart:convert';
import 'dart:io' show Platform;
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:integration_test/integration_test.dart';
import 'package:smartspend_app/src/app.dart';
import 'package:smartspend_app/src/config/app_config.dart';
import 'package:smartspend_app/src/core/install_marker.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/core/providers.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/ledger/offline/outbox.dart';
import 'package:smartspend_app/src/features/lock/app_lock.dart';
import 'package:smartspend_app/src/features/lock/lock_store.dart';
import 'package:smartspend_app/src/l10n/app_localizations.dart';
import 'package:smartspend_ui/gallery.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../test/support/sample_calendar.dart';
import '../test/support/sample_month.dart';
import '../test/support/test_app.dart';

/// The tabs in the order of the bottom bar, by their Arabic label and a file-name slug.
const _tabs = [
  ('تسجيل', 'record'),
  ('إحصائيات', 'stats'),
  ('مركز AI', 'ai'),
  ('تقويم', 'calendar'),
  ('المزيد', 'more'),
];

const _shotPin = '482915';

/// Opens a tab by its label. iOS draws its tab bar natively, so there its labels are not Flutter text and the tab is
/// reached through its route instead.
Future<void> _openTab(WidgetTester tester, String label, String slug) async {
  final tab = find.text(label);
  if (!Platform.isIOS && tab.evaluate().isNotEmpty) {
    await tester.tap(tab.last);
  } else {
    GoRouter.of(tester.element(find.byType(Scaffold).first)).go('/$slug');
  }
  await tester.pumpAndSettle();
}

Future<void> _type(WidgetTester tester, String digits) async {
  for (final digit in digits.split('')) {
    await tester.tap(find.text(digit).last);
    await tester.pump();
  }
  await tester.pumpAndSettle();
}

void main() {
  final binding = IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  /// The app as it opens on a phone, signed in when [token] is given, with the fake API behind it.
  Future<FakeApi> openApp(
    WidgetTester tester, {
    String? token,
    LockStore? lockStore,
    FakeDeviceLock? device,
    AppLanguage language = AppLanguage.arabic,
  }) async {
    final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(api);
    answerSampleCalendar(api);
    await tester.pumpWidget(
      ProviderScope(
        key: UniqueKey(),
        overrides: [
          appConfigProvider.overrideWithValue(AppConfig.fromEnvironment()),
          installMarkerProvider.overrideWithValue(MemoryInstallMarker()),
          sessionStoreProvider.overrideWithValue(MemorySessionStore(token)),
          httpClientProvider.overrideWithValue(api.client),
          // A fresh outbox for every opening, and no retry timers left behind.
          ledgerStoreProvider.overrideWithValue(MemoryLedgerStore()),
          outboxRetryDelaysProvider.overrideWithValue(const []),
          lockStoreProvider.overrideWithValue(lockStore ?? MemoryLockStore()),
          deviceLockProvider.overrideWithValue(device ?? FakeDeviceLock()),
          preferencesStoreProvider.overrideWithValue(MemoryPreferencesStore()),
          initialPreferencesProvider.overrideWithValue(
            DevicePreferences(language: language),
          ),
        ],
        child: const SmartSpendApp(),
      ),
    );
    await tester.pumpAndSettle();
    return api;
  }

  testWidgets('sign-in, sign-up and every tab, dark and light', (tester) async {
    var shot = 0;
    Future<void> photograph(String theme, String slug) async {
      shot++;
      // Two digits keep the gallery in order past the ninth picture.
      final number = shot.toString().padLeft(2, '0');
      await binding.takeScreenshot(
        '${Platform.operatingSystem}-$theme-$number-$slug',
      );
    }

    await openApp(tester);
    // Android draws Flutter on a surface the screenshot cannot read until it becomes an image.
    if (Platform.isAndroid) await binding.convertFlutterSurfaceToImage();

    for (final (theme, brightness) in [
      ('dark', Brightness.dark),
      ('light', Brightness.light),
    ]) {
      shot = 0;
      tester.platformDispatcher.platformBrightnessTestValue = brightness;

      await openApp(tester);
      await photograph(theme, 'sign-in');
      await tester.tap(find.text('اعمل حساب جديد'));
      await tester.pumpAndSettle();
      await photograph(theme, 'register');

      await openApp(tester, token: 'screenshot-session');
      for (final (label, slug) in _tabs) {
        await _openTab(tester, label, slug);
        await photograph(theme, slug);
        if (slug == 'stats') {
          final categoryRow = find.text('أكل وشرب');
          await tester.ensureVisible(categoryRow);
          await tester.pumpAndSettle();
          await tester.tap(categoryRow);
          await tester.pumpAndSettle();
          await photograph(theme, 'category');
        }
      }

      // Wallets and one wallet, reached from the More tab where the loop ended.
      final walletsRow = find.text('المحافظ والكروت');
      await tester.ensureVisible(walletsRow);
      await tester.pumpAndSettle();
      await tester.tap(walletsRow);
      await tester.pumpAndSettle();
      await photograph(theme, 'wallets');
      await tester.tap(find.text('كارت CIB'));
      await tester.pumpAndSettle();
      await photograph(theme, 'wallet');

      // A sentence to review, then every transaction.
      await _openTab(tester, 'تسجيل', 'record');
      await tester.enterText(find.byType(TextField), 'قهوة 50 وأوبر 120');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pumpAndSettle();
      await photograph(theme, 'review');
      await tester.tap(find.text('عدّل الجملة'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('الكل'));
      await tester.pumpAndSettle();
      await photograph(theme, 'transactions');
      await tester.tap(find.text(inlineName('Talabat')).last);
      await tester.pumpAndSettle();
      await photograph(theme, 'transaction');

      // Without internet: the banner, and the sentence waiting at the top of the record tab. A fresh app, so no
      // draft from the review above is left in the box.
      final api = await openApp(tester, token: 'screenshot-session');
      api.offline = true;
      await tester.enterText(find.byType(TextField), 'عيش وفول 35 جنيه');
      await tester.tap(find.byTooltip('ابعت'));
      await tester.pumpAndSettle();
      // On a phone the picture is the last frame drawn: wait in real time for the notice and banner to be drawn.
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 600)),
      );
      await tester.pumpAndSettle();
      expect(find.text('مستنية النت'), findsOneWidget);
      await photograph(theme, 'offline');

      // The app lock: the lock screen as a cold start opens it, then the security settings behind their PIN.
      final device = FakeDeviceLock();
      final salt = Uint8List.fromList(List.filled(16, 3));
      final tag = await device.pinTag(
        Uint8List.fromList([...salt, ...utf8.encode(_shotPin)]),
        create: true,
      );
      await openApp(
        tester,
        token: 'screenshot-session',
        device: device,
        lockStore: MemoryLockStore(
          LockRecord(accountKey: 'phone:42', pinSalt: salt, pinTag: tag),
        ),
      );
      await _type(tester, '48');
      await photograph(theme, 'lock');
      await _type(tester, _shotPin.substring(2));
      await _openTab(tester, 'المزيد', 'more');
      final settingsRow = find.text('الإعدادات');
      await tester.ensureVisible(settingsRow);
      await tester.pumpAndSettle();
      await tester.tap(settingsRow);
      await tester.pumpAndSettle();
      final securityRow = find.text('الأمان والخصوصية');
      await tester.ensureVisible(securityRow);
      await tester.pumpAndSettle();
      await tester.tap(securityRow);
      await tester.pumpAndSettle();
      await _type(tester, _shotPin);
      await photograph(theme, 'security');

      // The interface in English: the recorded categories stay Arabic.
      await openApp(
        tester,
        token: 'screenshot-session',
        language: AppLanguage.english,
      );
      await photograph(theme, 'english');

      // The design system's components, page by page. Skeletons keep moving, so the page is drawn, not settled.
      await tester.pumpWidget(
        MaterialApp(
          key: UniqueKey(),
          debugShowCheckedModeBanner: false,
          theme: SmartSpendTheme.light(),
          darkTheme: SmartSpendTheme.dark(),
          locale: const Locale('ar'),
          supportedLocales: AppLocalizations.supportedLocales,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          home: const ComponentGallery(),
        ),
      );
      await tester.pump(const Duration(milliseconds: 500));
      for (final page in ['gallery1', 'gallery2', 'gallery3']) {
        await photograph(theme, page);
        await tester.drag(find.byType(Scrollable).first, const Offset(0, -650));
        await tester.pump(const Duration(milliseconds: 600));
      }
    }
    tester.platformDispatcher.clearPlatformBrightnessTestValue();
  });
}
