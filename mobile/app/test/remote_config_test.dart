// The server can require a newer build and stop an AI feature; neither may ever lock a person out by accident.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/infrastructure/app_update_screen.dart';
import 'package:smartspend_app/src/features/infrastructure/remote_config.dart';

import 'support/sample_month.dart';
import 'support/test_app.dart';

void main() {
  test('versions compare part by part', () {
    expect(isOlderVersion('1.9.0', '1.10.0'), isTrue);
    expect(isOlderVersion('1.10.0', '1.9.0'), isFalse);
    expect(isOlderVersion('1.2', '1.2.0'), isFalse);
    expect(isOlderVersion('1.2.0', '1.2.1'), isTrue);
  });

  test('a missing or broken minimum requires nothing', () {
    expect(isOlderVersion('1.0.0', ''), isFalse);
    expect(isOlderVersion('1.0.0', 'latest'), isFalse);
  });

  test('reads the values of this platform', () {
    final config = RemoteConfig.fromJson({
      'minVersion': {'android': '2.0.0', 'ios': '3.0.0'},
      'storeUrl': {'android': 'https://play.example', 'ios': ''},
      'aiOff': ['speech'],
      'unreadNotifications': 3,
    }, 'android');
    expect(config.minVersion, '2.0.0');
    expect(config.storeUrl, 'https://play.example');
    expect(config.aiOff, {'speech'});
    expect(config.unreadNotifications, 3);
    expect(
      config ==
          const RemoteConfig(
            minVersion: '2.0.0',
            storeUrl: 'https://play.example',
            aiOff: {'speech'},
            unreadNotifications: 9,
          ),
      isTrue,
    );
  });

  testWidgets('a stopped feature leaves the record tab', (tester) async {
    final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(api);
    api.answer(
      'appConfig.get',
      (_) => {
        'aiOff': ['speech', 'image'],
      },
    );
    await TestApp(token: 'stored-token', api: api).pump(tester);
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.mic_rounded), findsNothing);
    expect(find.byIcon(Icons.camera_alt_outlined), findsNothing);
    expect(find.byType(AppUpdateScreen), findsNothing);
  });

  test('validates store URLs strictly', () {
    expect(hasValidStoreUrl(''), isFalse);
    expect(hasValidStoreUrl('not-a-url'), isFalse);
    expect(hasValidStoreUrl('javascript:alert(1)'), isFalse);
    expect(
      hasValidStoreUrl('http://play.google.com/store/apps/details?id=x'),
      isFalse,
    );
    expect(
      hasValidStoreUrl('https://play.google.com/store/apps/details?id=x'),
      isTrue,
    );
  });

  testWidgets(
    'update screen hides dead button without a store link and unblocks on resume',
    (tester) async {
      var minVersion = '9.0.0';
      final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(api);
      api.answer(
        'appConfig.get',
        (_) => {
          'minVersion': {'android': minVersion, 'ios': minVersion},
          'storeUrl': {'android': '', 'ios': ''},
        },
      );
      await TestApp(
        token: 'stored-token',
        api: api,
        overrides: [
          installedVersionProvider.overrideWith((_) async => '1.0.0'),
        ],
      ).pump(tester);
      await tester.pumpAndSettle();

      expect(find.byType(AppUpdateScreen), findsOneWidget);
      expect(find.text('حدّث التطبيق دلوقتي'), findsNothing);
      expect(
        find.text(
          'رابط المتجر مش متاح دلوقتي. افتح المتجر وحدّث التطبيق من هناك.',
        ),
        findsOneWidget,
      );

      minVersion = '';
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();

      expect(find.byType(AppUpdateScreen), findsNothing);
    },
  );

  testWidgets('update screen does not overflow at 320x568 with 2x text', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(320, 568);
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 2.0;
    addTearDown(() {
      tester.platformDispatcher.clearTextScaleFactorTestValue();
      tester.view.reset();
    });

    final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(api);
    api.answer(
      'appConfig.get',
      (_) => {
        'minVersion': {'android': '9.0.0', 'ios': '9.0.0'},
        'storeUrl': {'android': '', 'ios': ''},
      },
    );
    final app = TestApp(
      token: 'stored-token',
      api: api,
      overrides: [installedVersionProvider.overrideWith((_) async => '1.0.0')],
    );
    await app.pump(tester);
    app.connection.add(false);
    await tester.pumpAndSettle();

    expect(find.byType(AppUpdateScreen), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
