import 'package:bank_capture/bank_capture.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/features/capture/capture_review_screen.dart';
import 'package:smartspend_app/src/features/capture/capture_settings_screen.dart';
import 'package:smartspend_app/src/routing/app_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/test_app.dart';

/// What `capture.pending` answers for one captured purchase (decision 0028).
Map<String, Object?> _pending(
  int eventId, {
  num amount = 450,
  String currency = 'EGP',
  num? amountEgp = 450,
  String confidence = 'certain',
  String? direction = 'out',
}) => {
  'eventId': eventId,
  'createdAt': '2026-10-27T10:00:00.000Z',
  'possibleDuplicate': false,
  'reading': {
    'kind': 'card_purchase',
    'confidence': confidence,
    'direction': direction,
    'amount': {'value': amount, 'currency': currency},
    'cardSuffix': null,
    'accountSuffix': null,
    'counterparty': {
      'type': 'merchant',
      'name': 'CARREFOUR MAADI',
      'phoneTail': null,
    },
    'sourceSlug': 'cib',
    'sourceName': {'ar': 'البنك التجاري الدولي', 'en': 'CIB'},
  },
  'suggestion': {
    'type': 'expense',
    'direction': null,
    'categoryId': 'miscellaneous',
    'subCategoryId': 'general',
    'from': 'default',
    'category': 'متنوعات',
    'subCategory': 'عام',
    'amountEgp': amountEgp,
  },
};

/// Capture running, as the server says it, with these payments waiting for the person.
FakeApi _waiting(FakeApi api, List<Map<String, Object?>> Function() pending) =>
    api
      ..answer(
        'capture.status',
        (_) => {
          'enabled': true,
          'mode': 'automatic',
          'consent': {'capture': true, 'aiReading': true},
          'consentTextVersion': '2026-10-27',
        },
      )
      ..answer('capture.pending', (_) => pending())
      ..answer(
        'capture.activity',
        (_) => [
          for (final item in pending())
            {
              'key': 'event:${item['eventId']}',
              'state': 'review',
              'eventId': item['eventId'],
              'expenseId': null,
              'title': null,
              'amountEgp': (item['suggestion']! as Map)['amountEgp'],
              'at': '2026-10-27T10:00:00.000Z',
            },
        ],
      );

FakeApi _api({bool enabled = true}) => FakeApi()
  ..answer('localAuth.me', (_) => phoneUser())
  ..answer(
    'capture.status',
    (_) => {
      'enabled': enabled,
      'consent': {'capture': false, 'aiReading': false},
      'consentTextVersion': '2026-10-27',
    },
  )
  ..answer('capture.setConsent', (_) => {'capture': true, 'aiReading': false})
  ..answer(
    'capture.registerDevice',
    (_) => {'deviceId': 3, 'token': 'cap_device-token'},
  )
  ..answer('capture.pending', (_) => <Object?>[]);

Future<void> _openMore(WidgetTester tester) async {
  await tester.tap(find.text('المزيد').last);
  await tester.pumpAndSettle();
}

Future<void> _turnOn(WidgetTester tester) async {
  await tester.ensureVisible(find.text('شغّل تسجيل رسايل البنك'));
  await tester.tap(find.text('شغّل تسجيل رسايل البنك'));
  await tester.pumpAndSettle();
  await tester.tap(find.text('موافق، كمّل'));
  await tester.pumpAndSettle();
}

/// A tall phone, so the More screen's capture card is not hidden behind the navigation bar.
/// A tall phone, so the whole More tab, with the capture card at its end, is built without scrolling.
void _phoneScreen(WidgetTester tester) {
  tester.view
    ..physicalSize = const Size(1080, 3900)
    ..devicePixelRatio = 3;
  addTearDown(tester.view.reset);
}

void main() {
  iPhoneShortcutTests();

  testWidgets(
    'once capture runs, the More tab keeps one row that opens the messages and settings',
    (tester) async {
      _phoneScreen(tester);
      final api = _api()
        ..answer(
          'capture.status',
          (_) => {
            'enabled': true,
            'mode': 'automatic',
            'consent': {'capture': true, 'aiReading': true},
            'consentTextVersion': '2026-10-27',
          },
        )
        ..answer('capture.activity', (_) => <Object?>[]);
      final app = TestApp(token: 'session-token', api: api);
      app.bankCapture
        ..access = CaptureAccess.granted
        ..setup = CaptureSetup(
          baseUrl: 'https://api.example.test',
          deviceToken: 'cap_device-token',
          ownerKey: 'local:42',
          language: 'ar',
        );
      await app.pump(tester);
      await _openMore(tester);

      expect(
        find.text('بتتسجل لوحدها. اضغط تشوف الرسايل والإعدادات.'),
        findsOneWidget,
      );
      expect(find.text('شغّل تسجيل رسايل البنك'), findsNothing);
      await tester.tap(
        find.text('بتتسجل لوحدها. اضغط تشوف الرسايل والإعدادات.'),
      );
      await tester.pumpAndSettle();
      expect(
        app.container.read(routerProvider).state.uri.path,
        CaptureReviewScreen.path,
      );
    },
  );

  testWidgets(
    'turning capture on records consent, registers this phone and hands the token to the native side',
    (tester) async {
      _phoneScreen(tester);
      final api = _api();
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      await _openMore(tester);
      await _turnOn(tester);

      expect(api.lastInput('capture.setConsent'), {
        'scope': 'capture',
        'granted': true,
        'textVersion': '2026-10-27',
      });
      final register = api.lastInput('capture.registerDevice')! as Map;
      expect(register['platform'], 'android');
      final installationId = register['installationId'] as String;
      expect(installationId, hasLength(32));
      expect(app.preferences.preferences.captureInstallationId, installationId);

      final setup = app.bankCapture.setup!;
      expect(setup.deviceToken, 'cap_device-token');
      expect(setup.ownerKey, 'local:42');
      expect(setup.language, 'ar');
      expect(setup.baseUrl, 'http://localhost:3000');
      // Access to notifications is the next step, opened for the person.
      expect(app.bankCapture.settingsOpened, 1);
    },
  );

  testWidgets('says so and connects nothing while the admin keeps it off', (
    tester,
  ) async {
    _phoneScreen(tester);
    final api = _api(enabled: false);
    final app = TestApp(token: 'session-token', api: api);
    await app.pump(tester);
    await _openMore(tester);
    await _turnOn(tester);

    expect(
      find.text('تسجيل رسايل البنك لسه مش متاح. هنقولك أول ما يبقى جاهز.'),
      findsOneWidget,
    );
    expect(api.paths, isNot(contains('capture.registerDevice')));
    expect(app.bankCapture.setup, isNull);
  });

  testWidgets(
    'sends what the phone captured when the app starts, after connecting and on each return to the foreground',
    (tester) async {
      _phoneScreen(tester);
      final app = TestApp(token: 'session-token', api: _api());
      await app.pump(tester);
      // iOS sends a message the Shortcuts automation kept only when the app asks.
      expect(app.bankCapture.sends, 1);

      await _openMore(tester);
      await _turnOn(tester);
      expect(app.bankCapture.sends, 2);

      for (final state in [
        AppLifecycleState.inactive,
        AppLifecycleState.hidden,
        AppLifecycleState.paused,
        AppLifecycleState.hidden,
        AppLifecycleState.inactive,
        AppLifecycleState.resumed,
      ]) {
        tester.binding.handleAppLifecycleStateChanged(state);
      }
      await tester.pumpAndSettle();
      expect(app.bankCapture.sends, 3);
    },
  );

  testWidgets('asks nothing to be sent while nobody is signed in', (
    tester,
  ) async {
    final app = TestApp();
    await app.pump(tester);
    for (final state in [
      AppLifecycleState.inactive,
      AppLifecycleState.hidden,
      AppLifecycleState.paused,
      AppLifecycleState.hidden,
      AppLifecycleState.inactive,
      AppLifecycleState.resumed,
    ]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await tester.pumpAndSettle();
    expect(app.bankCapture.sends, 0);
  });

  testWidgets('signing out forgets the capture on this phone', (tester) async {
    _phoneScreen(tester);
    final app = TestApp(token: 'session-token', api: _api());
    await app.pump(tester);
    await _openMore(tester);
    await _turnOn(tester);
    expect(app.bankCapture.setup, isNotNull);

    await tester.ensureVisible(find.text('تسجيل الخروج'));
    await tester.tap(find.text('تسجيل الخروج'));
    await tester.pumpAndSettle();

    expect(app.bankCapture.disconnects, 1);
    expect(app.bankCapture.setup, isNull);
  });

  testWidgets(
    'automatic capture that is off says what turning it on does, not that it records',
    (tester) async {
      _phoneScreen(tester);
      final api = _api()
        ..answer(
          'capture.status',
          (_) => {
            'enabled': true,
            'mode': 'automatic',
            'consent': {'capture': false, 'aiReading': false},
            'consentTextVersion': '2026-10-27',
          },
        );
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      await _openMore(tester);

      expect(find.text('مش شغّالة'), findsOneWidget);
      expect(find.textContaining('عملياتك بتتسجل تلقائيًا'), findsNothing);
      expect(find.textContaining('لما تشغّلها'), findsOneWidget);
      // Never connected: nothing to renew, the button starts it.
      expect(find.textContaining('موافقة جديدة'), findsNothing);
      expect(find.text('شغّل تسجيل رسايل البنك'), findsOneWidget);
    },
  );

  testWidgets('shows the month against the free limit and what is held', (
    tester,
  ) async {
    _phoneScreen(tester);
    final api = _api()
      ..answer(
        'capture.status',
        (_) => {
          'enabled': true,
          'consent': {'capture': true, 'aiReading': false},
          'consentTextVersion': '2026-10-27',
          'usage': {'period': '2026-10', 'limit': 50, 'used': 50, 'held': 3},
        },
      );
    final app = TestApp(token: 'session-token', api: api);
    app.bankCapture
      ..access = CaptureAccess.granted
      ..setup = CaptureSetup(
        baseUrl: 'http://localhost:3000',
        deviceToken: 'cap_device-token',
        ownerKey: 'local:42',
        language: 'ar',
      );
    await app.pump(tester);
    await _openMore(tester);

    expect(find.text('اتسجل 50 من 50 الشهر ده.'), findsOneWidget);
    expect(
      find.text('3 عمليات محفوظة، بتتسجل لو اشتركت في Pro.'),
      findsOneWidget,
    );
  });

  testWidgets('lets the person allow the model to read their messages', (
    tester,
  ) async {
    _phoneScreen(tester);
    var aiReading = false;
    final api = _api()
      ..answer(
        'capture.status',
        (_) => {
          'enabled': true,
          'consent': {'capture': true, 'aiReading': aiReading},
          'consentTextVersion': '2026-10-27',
          'usage': {'period': '2026-10', 'limit': 50, 'used': 3, 'held': 0},
        },
      )
      ..answer('capture.setConsent', (_) {
        aiReading = true;
        return {'success': true};
      });
    final app = TestApp(token: 'session-token', api: api);
    app.bankCapture
      ..access = CaptureAccess.granted
      ..setup = CaptureSetup(
        baseUrl: 'http://localhost:3000',
        deviceToken: 'cap_device-token',
        ownerKey: 'local:42',
        language: 'ar',
      );
    await app.pump(tester);
    await _openMore(tester);

    final toggle = find.widgetWithText(
      SwitchListTile,
      'قراءة الرسايل بالذكاء الاصطناعي',
    );
    await tester.ensureVisible(toggle);
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(toggle).value, isFalse);
    await tester.tap(
      find.descendant(of: toggle, matching: find.byType(Switch)),
    );
    await tester.pumpAndSettle();
    expect(api.lastInput('capture.setConsent'), {
      'scope': 'ai_reading',
      'granted': true,
      'textVersion': '2026-10-27',
    });
    expect(tester.widget<SwitchListTile>(toggle).value, isTrue);
  });

  testWidgets('lets the person turn on the questions after saving', (
    tester,
  ) async {
    _phoneScreen(tester);
    var questions = false;
    final api = _api()
      ..answer(
        'capture.status',
        (_) => {
          'enabled': true,
          'mode': 'automatic',
          'questionsEnabled': true,
          'consent': {
            'capture': true,
            'aiReading': true,
            'questions': questions,
          },
          'consentTextVersion': '2026-11-05',
          'usage': {'period': '2026-11', 'limit': 50, 'used': 3, 'held': 0},
        },
      )
      ..answer('capture.setConsent', (_) {
        questions = true;
        return {'success': true};
      });
    final app = TestApp(token: 'session-token', api: api);
    app.bankCapture
      ..access = CaptureAccess.granted
      ..setup = CaptureSetup(
        baseUrl: 'http://localhost:3000',
        deviceToken: 'cap_device-token',
        ownerKey: 'local:42',
        language: 'ar',
      );
    await app.pump(tester);
    await _openMore(tester);
    // Capture runs, so More keeps one row; the switches live in the settings sheet on the bank messages page.
    await tester.tap(find.text('بتتسجل لوحدها. اضغط تشوف الرسايل والإعدادات.'));
    await tester.pumpAndSettle();
    await tester.tap(
      find.byKey(const ValueKey('capture-settings-sheet-button')),
    );
    await tester.pumpAndSettle();

    final toggle = find.widgetWithText(SwitchListTile, 'اسألني اتصرفت في إيه');
    await tester.ensureVisible(toggle);
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(toggle).value, isFalse);
    await tester.tap(
      find.descendant(of: toggle, matching: find.byType(Switch)),
    );
    await tester.pumpAndSettle();
    expect(api.lastInput('capture.setConsent'), {
      'scope': 'purpose_questions',
      'granted': true,
      'textVersion': '2026-11-05',
    });
    expect(tester.widget<SwitchListTile>(toggle).value, isTrue);
  });

  group('the transactions waiting for the person', () {
    Future<(TestApp, FakeApi)> openReview(
      WidgetTester tester,
      List<Map<String, Object?>> Function() pending,
    ) async {
      _phoneScreen(tester);
      final api = _waiting(_api(), pending)
        ..answer('capture.answer', (_) => {'result': 'recorded'});
      final app = TestApp(token: 'session-token', api: api);
      app.bankCapture
        ..access = CaptureAccess.granted
        ..setup = CaptureSetup(
          baseUrl: 'http://localhost:3000',
          deviceToken: 'cap_device-token',
          ownerKey: 'local:42',
          language: 'ar',
        );
      await app.pump(tester);
      app.container.read(routerProvider).go(CaptureReviewScreen.path);
      await tester.pumpAndSettle();
      return (app, api);
    }

    testWidgets('records one and dismisses another', (tester) async {
      var left = [_pending(11), _pending(12, amount: 80, amountEgp: 80)];
      final (_, api) = await openReview(tester, () => left);

      expect(find.textContaining('CARREFOUR MAADI'), findsNWidgets(2));
      expect(find.text('عمليتين مستنيين ردك'), findsOneWidget);

      await tester.tap(find.textContaining('CARREFOUR MAADI').first);
      await tester.pumpAndSettle();
      expect(find.text('متنوعات'), findsOneWidget);
      left = [left.last];
      await tester.tap(find.text('سجّل'));
      await tester.pumpAndSettle();
      expect(api.lastInput('capture.answer'), {
        'eventId': 11,
        'action': 'record',
      });

      // The sheet closed on the shorter list.
      expect(find.text('سجّل'), findsNothing);
      await tester.tap(find.textContaining('CARREFOUR MAADI'));
      await tester.pumpAndSettle();
      left = [];
      await tester.tap(find.text('مش مصروف'));
      await tester.pumpAndSettle();
      expect(api.lastInput('capture.answer'), {
        'eventId': 12,
        'action': 'dismiss',
      });
      expect(find.textContaining('CARREFOUR MAADI'), findsNothing);
    });

    testWidgets('asks which way a transfer went before recording it', (
      tester,
    ) async {
      var left = [_pending(51, direction: null)];
      final (_, api) = await openReview(tester, () => left);
      await tester.tap(find.textContaining('CARREFOUR MAADI'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('سجّل'));
      await tester.pumpAndSettle();
      expect(api.paths, isNot(contains('capture.answer')));

      await tester.tap(find.text('دخلت لي'));
      await tester.pumpAndSettle();
      left = [];
      await tester.tap(find.text('سجّل'));
      await tester.pumpAndSettle();
      expect(api.lastInput('capture.answer'), {
        'eventId': 51,
        'action': 'record',
        'direction': 'in',
      });
    });

    testWidgets('keeps the question open when the answer does not arrive', (
      tester,
    ) async {
      final (_, api) = await openReview(tester, () => [_pending(61)]);
      await tester.tap(find.textContaining('CARREFOUR MAADI'));
      await tester.pumpAndSettle();
      api.offline = true;
      await tester.tap(find.text('سجّل'));
      await tester.pumpAndSettle();
      expect(find.text('سجّل'), findsOneWidget);
      api.offline = false;
      await tester.tap(find.text('سجّل'));
      await tester.pumpAndSettle();
      expect(api.lastInput('capture.answer'), {
        'eventId': 61,
        'action': 'record',
      });
    });

    testWidgets('warns when it may be the same payment as the one before', (
      tester,
    ) async {
      await openReview(
        tester,
        () => [
          {..._pending(31), 'possibleDuplicate': true},
        ],
      );

      await tester.tap(find.textContaining('CARREFOUR MAADI'));
      await tester.pumpAndSettle();
      expect(find.textContaining('ممكن تكون نفس العملية'), findsOneWidget);
    });

    testWidgets('asks for the pounds of a foreign charge before recording it', (
      tester,
    ) async {
      var left = [_pending(21, amount: 20, currency: 'USD', amountEgp: null)];
      final (_, api) = await openReview(tester, () => left);

      // The row says what was paid and that it waits, before it is opened.
      expect(find.textContaining('USD 20'), findsOneWidget);
      expect(find.text('مستنية ردك'), findsOneWidget);
      await tester.tap(find.textContaining('CARREFOUR MAADI'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('سجّل'));
      await tester.pumpAndSettle();
      expect(api.paths, isNot(contains('capture.answer')));

      await tester.enterText(find.byType(TextField), '1010.5');
      left = [];
      await tester.tap(find.text('سجّل'));
      await tester.pumpAndSettle();
      expect(api.lastInput('capture.answer'), {
        'eventId': 21,
        'action': 'record',
        'amountEgp': 1010.5,
      });
    });
  });

  group('the person controls capture', () {
    Future<(TestApp, FakeApi)> open(
      WidgetTester tester,
      String path,
      FakeApi Function(FakeApi) setup,
    ) async {
      _phoneScreen(tester);
      final api = setup(_api());
      final app = TestApp(token: 'session-token', api: api);
      await app.preferences.write(
        const DevicePreferences(captureInstallationId: 'install-here-0001'),
      );
      app.bankCapture
        ..access = CaptureAccess.granted
        ..setup = CaptureSetup(
          baseUrl: 'http://localhost:3000',
          deviceToken: 'cap_device-token',
          ownerKey: 'local:42',
          language: 'ar',
        );
      await app.pump(tester);
      app.container.read(routerProvider).go(path);
      await tester.pumpAndSettle();
      return (app, api);
    }

    testWidgets('ignores the card of a waiting payment and dismisses it', (
      tester,
    ) async {
      var left = [
        {
          ..._pending(41),
          'reading': {
            ...(_pending(41)['reading']! as Map<String, Object?>),
            'cardSuffix': '1234',
            'sourceSlug': 'cib',
          },
        },
      ];
      final (_, api) = await open(
        tester,
        CaptureReviewScreen.path,
        (api) => _waiting(api, () => left)
          ..answer(
            'capture.ignoreTarget',
            (_) => {
              'walletId': null,
              'walletName': null,
              'sourceSlug': 'cib',
              'sender': null,
              'digits': ['1234'],
              'mark': null,
              'wholeSender': false,
              'past': {'count': 0, 'moneyOut': '0.00', 'moneyIn': '0.00'},
            },
          )
          ..answer(
            'capture.ignoreAccount',
            (_) => {'added': 1, 'removed': 0, 'walletRemoved': false},
          )
          ..answer('capture.answer', (_) {
            left = [];
            return {'result': 'dismissed'};
          }),
      );
      await tester.tap(find.textContaining('CARREFOUR MAADI'));
      await tester.pumpAndSettle();
      final ignore = find.text('تجاهل كارت آخره 1234');
      await tester.ensureVisible(ignore);
      await tester.pumpAndSettle();
      await tester.tap(ignore);
      await tester.pumpAndSettle();
      expect(api.lastInput('capture.ignoreTarget'), {
        'digits': '1234',
        'sourceSlug': 'cib',
      });
      // Nothing was recorded from it: one button, and the warning about a card the person pays for.
      expect(find.byKey(const ValueKey('not-mine-remove')), findsNothing);
      expect(find.textContaining('كارت إضافي'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('not-mine-confirm')));
      await tester.pumpAndSettle();
      expect(api.lastInput('capture.ignoreAccount'), {
        'digits': '1234',
        'sourceSlug': 'cib',
        'removePast': false,
      });
      expect(api.lastInput('capture.answer'), {
        'eventId': 41,
        'action': 'dismiss',
      });
      expect(find.text('اتجاهلناه. رسايله مش هتتسجل تاني.'), findsOneWidget);
    });

    testWidgets(
      'lists what each rule ignores and hid, and adds a phrase of one bank',
      (tester) async {
        var rules = <Object?>[
          {
            'id': 7,
            'kind': 'ignore_card',
            'value': '1234',
            'sourceSlug': 'cib',
            'sender': null,
            'wholeSender': false,
            'hits': 3,
            'lastHitAt': DateTime.now().toUtc().toIso8601String(),
          },
          {
            'id': 8,
            'kind': 'ignore_card',
            'value': '',
            'sourceSlug': null,
            'sender': 'qnbalahli',
            'wholeSender': true,
            'hits': 0,
            'lastHitAt': null,
          },
        ];
        final (_, api) = await open(
          tester,
          CaptureSettingsScreen.path,
          (api) => api
            ..answer('capture.devices', (_) => <Object?>[])
            ..answer('capture.ignored', (_) => rules)
            ..answer(
              'capture.sources',
              (_) => {
                'sources': [
                  {
                    'slug': 'cib',
                    'kind': 'bank',
                    'nameAr': 'البنك التجاري الدولي',
                    'nameEn': 'CIB',
                  },
                ],
              },
            )
            ..answer('capture.ignore', (_) => {'id': 9, 'value': 'platinum'})
            ..answer('capture.unignore', (_) => {'success': true}),
        );
        expect(
          find.text('كارت آخره ${ltrIsolate('1234')} · البنك التجاري الدولي'),
          findsOneWidget,
        );
        expect(find.textContaining('اتجاهلت 3 رسايل · آخرها'), findsOneWidget);
        expect(
          find.text('كل رسايل ${ltrIsolate('qnbalahli')}'),
          findsOneWidget,
        );
        expect(find.text('لسه ماجاتش رسالة ليه'), findsOneWidget);

        final phrase = find.byKey(const ValueKey('ignore-phrase'));
        await tester.ensureVisible(phrase);
        await tester.enterText(phrase, 'Platinum');
        final bank = find.text('البنك').last;
        await tester.ensureVisible(bank);
        await tester.pumpAndSettle();
        await tester.tap(bank);
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const ValueKey('source-cib')));
        await tester.pumpAndSettle();
        rules = [...rules];
        final add = find.byKey(const ValueKey('ignore-phrase-add'));
        await tester.ensureVisible(add);
        await tester.pumpAndSettle();
        await tester.tap(add);
        await tester.pumpAndSettle();
        expect(api.lastInput('capture.ignore'), {
          'kind': 'ignore_phrase',
          'value': 'Platinum',
          'sourceSlug': 'cib',
        });
        expect(
          find.text('اتجاهلناها. أي رسالة فيها الكلمة دي مش هتتسجل.'),
          findsOneWidget,
        );
      },
    );

    testWidgets('stops this phone, and deletes the data after asking once', (
      tester,
    ) async {
      final (app, api) = await open(
        tester,
        CaptureSettingsScreen.path,
        (api) => api
          ..answer(
            'capture.devices',
            (_) => [
              {
                'id': 3,
                'platform': 'android',
                'installationId': 'install-here-0001',
                'revokedAt': null,
              },
              {
                'id': 4,
                'platform': 'android',
                'installationId': 'install-other-001',
                'label': 'Old phone',
                'revokedAt': null,
              },
            ],
          )
          ..answer('capture.ignored', (_) => <Object?>[])
          ..answer('capture.revokeDevice', (_) => {'success': true})
          ..answer('capture.deleteMyData', (_) => {'signals': 3, 'waiting': 1}),
      );
      expect(find.text('الموبايل ده'), findsOneWidget);
      expect(find.text('Old phone'), findsOneWidget);

      await tester.tap(find.text('وقّف').first);
      await tester.pumpAndSettle();
      expect(api.lastInput('capture.revokeDevice'), {'deviceId': 3});
      expect(app.bankCapture.disconnects, 1);

      final delete = find.text('امسح بياناتي');
      await tester.scrollUntilVisible(
        delete,
        200,
        scrollable: find
            .descendant(
              of: find.byType(ListView),
              matching: find.byType(Scrollable),
            )
            .first,
      );
      await tester.pumpAndSettle();
      await tester.tap(delete);
      await tester.pumpAndSettle();
      await tester.tap(find.text('امسح'));
      await tester.pumpAndSettle();
      expect(
        api.paths.where((path) => path == 'capture.deleteMyData'),
        hasLength(1),
      );
      expect(app.bankCapture.disconnects, 2);
    });
  });
}

void _iPhone(TestApp app, {int ios = 27, Map<String, int>? runs}) {
  app.bankCapture
    ..method = CaptureMethod.shortcutsAutomation
    ..access = CaptureAccess.unknown
    ..iosMajorVersion = ios
    ..shortcutRuns = runs
    ..setup = CaptureSetup(
      baseUrl: 'http://localhost:3000',
      deviceToken: 'cap_device-token',
      ownerKey: 'local:42',
      language: 'ar',
    );
}

FakeApi _iPhoneApi() => _api()
  ..answer(
    'capture.iosShortcuts',
    (_) => {
      'published': true,
      'shortcuts': [
        {
          'word': 'جم',
          'url': 'https://www.icloud.com/shortcuts/0123456789abcdef0123456789abcdef',
          'version': 1,
          'common': true,
          'suggested': true,
        },
        {
          'word': 'ج.م',
          'url': null,
          'version': 1,
          'common': false,
          'suggested': false,
        },
      ],
    },
  );

void iPhoneShortcutTests() {
  group('the iPhone setup, one step at a time (decision 0069)', () {
    testWidgets(
      'More offers one card; the setup shows the shapes and walks a word',
      (tester) async {
        _phoneScreen(tester);
        final app = TestApp(token: 'session-token', api: _iPhoneApi());
        _iPhone(app);
        await app.pump(tester);
        await _openMore(tester);

        // One card, one button: no steps, no switches in More.
        expect(find.text('سجّل مصاريف البنك لوحدها'), findsOneWidget);
        expect(find.text('افتح الاختصارات'), findsNothing);
        await tester.tap(find.byKey(const ValueKey('ios-bank-start')));
        await tester.pumpAndSettle();

        // Connected already: straight to the shapes, with a real example per published word.
        expect(find.text('رسايلك مكتوب فيها أنهي كلمة؟'), findsOneWidget);
        expect(find.text('رسايل فيها «جم»'), findsOneWidget);
        // A word with no published link is not offered as a broken step.
        expect(find.byKey(const ValueKey('shape-ج.م')), findsNothing);
        expect(find.text('اختار كلمة واحدة على الأقل'), findsOneWidget);

        await tester.tap(find.byKey(const ValueKey('shape-جم')));
        await tester.pumpAndSettle();
        await tester.tap(find.text('كمّل · اختصار واحد'));
        await tester.pumpAndSettle();
        expect(find.text('ضيف اختصار «جم»'), findsOneWidget);

        await tester.tap(find.text('ضفته خلاص'));
        await tester.pumpAndSettle();
        expect(find.text('شغّل اختصار «جم»'), findsOneWidget);
        await tester.tap(find.text('شغّلته خلاص'));
        await tester.pumpAndSettle();
        expect(find.text('عندك شكله كده؟'), findsOneWidget);
        await tester.tap(find.text('أيوه، كده'));
        await tester.pumpAndSettle();

        // Done: the word waits for its first message; it is never shown as working on the person's word alone.
        expect(find.text('خلاص، جاهزة'), findsOneWidget);
        expect(find.text('مستني أول رسالة'), findsOneWidget);
        expect(find.text('كروتك ومحافظك'), findsOneWidget);
      },
    );

    testWidgets('More shows one row once a shortcut ran', (tester) async {
      _phoneScreen(tester);
      final app = TestApp(token: 'session-token', api: _iPhoneApi());
      _iPhone(app, runs: {'جم': DateTime.now().millisecondsSinceEpoch});
      await app.pump(tester);
      await _openMore(tester);

      expect(find.text('رسايل البنك شغّالة'), findsOneWidget);
      expect(find.text('سجّل مصاريف البنك لوحدها'), findsNothing);
      expect(find.text('رسايلك مكتوب فيها أنهي كلمة؟'), findsNothing);
    });

    testWidgets('keeps the manual steps before iOS 27', (tester) async {
      _phoneScreen(tester);
      final app = TestApp(token: 'session-token', api: _iPhoneApi());
      _iPhone(app, ios: 26);
      await app.pump(tester);
      await _openMore(tester);
      await tester.tap(find.byKey(const ValueKey('ios-bank-start')));
      await tester.pumpAndSettle();

      expect(find.text('إعداد اختصارات آيفون'), findsOneWidget);
      expect(find.text('رسايلك مكتوب فيها أنهي كلمة؟'), findsNothing);
    });

    testWidgets(
      'shows the server reason and opens capture devices when the device limit blocks connecting',
      (tester) async {
        _phoneScreen(tester);
        const limitMessage =
            'وصلت لأقصى عدد أجهزة في باقتك (2). شيل جهاز قديم الأول.';
        final api = _iPhoneApi()
          ..answer(
            'capture.registerDevice',
            (_) => throw const TrpcFailure('FORBIDDEN', 403, limitMessage),
          )
          ..answer('capture.devices', (_) => <Object?>[])
          ..answer('capture.ignored', (_) => <Object?>[]);
        final app = TestApp(token: 'session-token', api: api);
        _iPhone(app);
        app.bankCapture.setup = null;
        await app.pump(tester);
        await _openMore(tester);
        await tester.tap(find.byKey(const ValueKey('ios-bank-start')));
        await tester.pumpAndSettle();

        await tester.tap(find.text('موافق، يلا'));
        await tester.pumpAndSettle();

        expect(find.text(limitMessage), findsOneWidget);
        expect(
          find.text('ماقدرناش نشغّله دلوقتي. اتأكد من النت وجرّب تاني.'),
          findsNothing,
        );
        await tester.tap(find.text('افتح'));
        await tester.pumpAndSettle();
        expect(
          app.container.read(routerProvider).state.uri.path,
          CaptureSettingsScreen.path,
        );
      },
    );

    testWidgets(
      'reconnecting when shortcuts are already turned on lands on done instead of picking again',
      (tester) async {
        _phoneScreen(tester);
        final app = TestApp(token: 'session-token', api: _iPhoneApi());
        _iPhone(app);
        app.bankCapture.setup = null;
        app.preferences.preferences = const DevicePreferences(
          iosShortcutsTurnedOn: ['جم'],
        );
        await app.pump(tester);
        await _openMore(tester);
        await tester.tap(find.byKey(const ValueKey('ios-bank-start')));
        await tester.pumpAndSettle();

        await tester.tap(find.text('موافق، يلا'));
        await tester.pumpAndSettle();

        expect(find.text('خلاص، جاهزة'), findsOneWidget);
        expect(find.text('رسايلك مكتوب فيها أنهي كلمة؟'), findsNothing);
      },
    );

    testWidgets(
      'reuses the Keychain installation id after reinstalling the app wipes preferences',
      (tester) async {
        _phoneScreen(tester);
        final api = _iPhoneApi();
        final app = TestApp(token: 'session-token', api: api);
        _iPhone(app);
        app.bankCapture.setup = null;
        // Simulates deleting and reinstalling the IPA: preferences.json is empty, Keychain kept the installation id.
        app.captureInstallationIds.installationId =
            'persisted-iphone-install-001';
        await app.pump(tester);
        await _openMore(tester);
        await tester.tap(find.byKey(const ValueKey('ios-bank-start')));
        await tester.pumpAndSettle();

        await tester.tap(find.text('موافق، يلا'));
        await tester.pumpAndSettle();

        final register = api.lastInput('capture.registerDevice')! as Map;
        expect(register['installationId'], 'persisted-iphone-install-001');
        expect(
          app.preferences.preferences.captureInstallationId,
          'persisted-iphone-install-001',
        );
      },
    );
  });
}
