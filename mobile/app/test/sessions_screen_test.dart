import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/features/account/sessions_screen.dart';
import 'package:smartspend_app/src/routing/app_router.dart';

import 'support/test_app.dart';

Map<String, Object?> _session(
  int id, {
  bool current = false,
  String userAgent = 'SmartSpend-Mobile (android; production; 1.0.0)',
}) => {
  'id': id,
  'userId': 42,
  'userType': 'local',
  'ipAddress': '197.32.10.$id',
  'userAgent': userAgent,
  'createdAt': '2026-11-20T09:00:00.000Z',
  'isCurrent': current,
};

Future<TestApp> _open(WidgetTester tester, List<Object?> sessions) async {
  final api = FakeApi()
    ..answer('localAuth.me', (_) => phoneUser())
    ..answer('session.listMine', (_) => sessions);
  final app = TestApp(token: 'session-token', api: api);
  await app.pump(tester);
  app.container.read(routerProvider).go(SessionsScreen.path);
  await tester.pumpAndSettle();
  return app;
}

void main() {
  testWidgets('marks only the session the server names as this phone', (
    tester,
  ) async {
    await _open(tester, [_session(1), _session(2, current: true)]);

    expect(find.text('الموبايل ده'), findsOneWidget);
  });

  testWidgets('guesses no device as this phone when the server names none', (
    tester,
  ) async {
    await _open(tester, [_session(1), _session(2)]);

    expect(find.text('الموبايل ده'), findsNothing);
  });

  testWidgets('asks about a new password someone wants, and refuses it', (
    tester,
  ) async {
    var waiting = true;
    final api = FakeApi()
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer('session.listMine', (_) => [_session(1, current: true)])
      ..answer(
        'localAuth.waitingPasswordReset',
        (_) => waiting ? {'requestedAt': '2026-12-24T09:00:00.000Z'} : null,
      )
      ..answer('localAuth.answerPasswordReset', (_) {
        waiting = false;
        return {'success': true};
      });
    final app = TestApp(token: 'session-token', api: api);
    await app.pump(tester);
    app.container.read(routerProvider).go(SessionsScreen.path);
    await tester.pumpAndSettle();

    expect(find.text('حد طلب باسورد جديد لحسابك'), findsOneWidget);
    await tester.tap(find.text('مش أنا، ارفض'));
    await tester.pumpAndSettle();

    expect(api.lastInput('localAuth.answerPasswordReset'), {'mine': false});
    expect(find.text('حد طلب باسورد جديد لحسابك'), findsNothing);
  });

  testWidgets('shows no network address', (tester) async {
    await _open(tester, [_session(1, current: true)]);

    expect(find.textContaining('IP'), findsNothing);
    expect(find.textContaining('197.32'), findsNothing);
    expect(find.text('داخل من الموبايل ده بس'), findsOneWidget);
    expect(find.text('اخرج من كل الأجهزة التانية'), findsNothing);
  });

  testWidgets(
    'shows count and lets user sign out all other devices in one tap',
    (tester) async {
      final api = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'session.listMine',
          (_) => [_session(1), _session(2, current: true)],
        )
        ..answer(
          'session.revokeOthers',
          (_) => {'success': true, 'revoked': 1},
        );
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      app.container.read(routerProvider).go(SessionsScreen.path);
      await tester.pumpAndSettle();

      expect(find.text('داخل من 2 أجهزة'), findsOneWidget);
      await tester.tap(find.text('اخرج من كل الأجهزة التانية'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('اخرج من كل الأجهزة التانية').last);
      await tester.pumpAndSettle();

      expect(api.paths, contains('session.revokeOthers'));
    },
  );

  testWidgets('distinguishes two Android phones by model suffix', (
    tester,
  ) async {
    await _open(tester, [
      _session(
        1,
        current: true,
        userAgent: 'SmartSpend-Mobile (android; production; 1.0.0) Pixel 8',
      ),
      _session(
        2,
        userAgent: 'SmartSpend-Mobile (android; production; 1.0.0) Samsung S24',
      ),
    ]);

    expect(find.text('أندرويد · \u2066Pixel 8\u2069'), findsOneWidget);
    expect(find.text('أندرويد · \u2066Samsung S24\u2069'), findsOneWidget);
  });

  for (final language in [AppLanguage.arabic, AppLanguage.english]) {
    testWidgets(
      'does not overflow at 320x568 with 2x text in ${language.code}',
      (tester) async {
        tester.view.physicalSize = const Size(320, 568);
        tester.view.devicePixelRatio = 1;
        tester.platformDispatcher.textScaleFactorTestValue = 2.0;
        addTearDown(() {
          tester.platformDispatcher.clearTextScaleFactorTestValue();
          tester.view.reset();
        });

        final api = FakeApi()
          ..answer('localAuth.me', (_) => phoneUser())
          ..answer(
            'session.listMine',
            (_) => [
              _session(
                1,
                current: true,
                userAgent: 'SmartSpend-Mobile (android; production; 1.0.0) Google Pixel 8',
              ),
              _session(
                2,
                userAgent: 'SmartSpend-Mobile (android; production; 1.0.0) Samsung SM-S928B',
              ),
            ],
          );
        final app = TestApp(token: 'session-token', api: api);
        app.preferences.preferences = DevicePreferences(language: language);
        await app.pump(tester);
        app.container.read(routerProvider).go(SessionsScreen.path);
        await tester.pumpAndSettle();

        expect(tester.takeException(), isNull);
      },
    );
  }
}
