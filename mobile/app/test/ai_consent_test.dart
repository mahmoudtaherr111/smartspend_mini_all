import 'package:bank_capture/bank_capture.dart';
import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/features/privacy/ai_consent.dart';
import 'package:smartspend_app/src/features/privacy/legal_links.dart';

import 'support/sample_month.dart';
import 'support/test_app.dart';

/// A person who has not agreed to AI reading, on a server that keeps what they answer.
FakeApi _undecided() {
  var granted = false;
  final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
  answerSampleMonth(api);
  return api
    ..answer(
      'privacy.aiConsent',
      (_) => {
        'granted': granted,
        'textVersion': aiConsentTextVersion,
        'companies': ['Google (Gemini)', 'Invented AI'],
      },
    )
    ..answer('privacy.setAiConsent', (input) {
      granted = (input! as Map)['granted'] == true;
      return {'granted': granted};
    });
}

Future<void> _write(
  WidgetTester tester,
  String sentence, {
  IconData send = Icons.arrow_upward,
}) async {
  await tester.enterText(find.byType(TextField).first, sentence);
  await tester.pump();
  await tester.tap(find.byIcon(send));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'the first sentence leaves the phone only after the person agrees',
    (tester) async {
      final api = _undecided();
      final app = TestApp(token: 'stored-token', api: api);
      await app.pump(tester);

      await _write(tester, 'قهوة 40');
      expect(find.textContaining('Invented AI'), findsOneWidget);
      expect(api.paths, isNot(contains('ai.parseExpense')));

      // «Not now» sends nothing and leaves the sentence in the box.
      final sheetNotNow = find.descendant(
        of: find.byType(BottomSheet),
        matching: find.text('مش دلوقتي'),
      );
      await tester.ensureVisible(sheetNotNow);
      await tester.tap(sheetNotNow);
      await tester.pumpAndSettle();
      expect(find.text('قهوة 40'), findsOneWidget);
      expect(api.paths, isNot(contains('ai.parseExpense')));
      expect(api.paths, isNot(contains('privacy.setAiConsent')));

      await tester.tap(find.byIcon(Icons.arrow_upward));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('موافق، كمّل'));
      await tester.tap(find.text('موافق، كمّل'));
      await tester.pumpAndSettle();
      expect(api.lastInput('privacy.setAiConsent'), {
        'granted': true,
        'textVersion': aiConsentTextVersion,
        'companies': ['Google (Gemini)', 'Invented AI'],
      });
      expect(api.paths, contains('ai.parseExpense'));
      expect(
        app.preferences.preferences.aiConsent,
        contains(aiConsentTextVersion),
      );
    },
  );

  group('a yes already given', () {
    const note = 'phone:42@$aiConsentTextVersion';

    TestApp agreed(FakeApi api) {
      final app = TestApp(token: 'stored-token', api: api);
      app.preferences.preferences = const DevicePreferences(aiConsent: note);
      return app;
    }

    testWidgets('stays on the phone when it is answered before the name', (
      tester,
    ) async {
      final api = _undecided()
        ..answer(
          'privacy.aiConsent',
          (_) => {
            'granted': true,
            'textVersion': aiConsentTextVersion,
            'companies': ['Google (Gemini)'],
          },
        );
      final name = api.hold('localAuth.me');
      final app = agreed(api);
      await app.pump(tester);
      expect(api.paths, contains('privacy.aiConsent'));
      expect(app.preferences.preferences.aiConsent, note);
      name.complete();
      await tester.pumpAndSettle();
      expect(app.preferences.preferences.aiConsent, note);
    });

    testWidgets('is noted once the name comes, when the phone had no note', (
      tester,
    ) async {
      final api = _undecided()
        ..answer(
          'privacy.aiConsent',
          (_) => {'granted': true, 'textVersion': aiConsentTextVersion},
        );
      final name = api.hold('localAuth.me');
      final app = TestApp(token: 'stored-token', api: api);
      await app.pump(tester);
      expect(app.preferences.preferences.aiConsent, isNull);
      name.complete();
      await tester.pumpAndSettle();
      expect(app.preferences.preferences.aiConsent, note);
    });

    testWidgets('sends at once while the server is still asked about it', (
      tester,
    ) async {
      final api = _undecided();
      final held = api.hold('privacy.aiConsent');
      await agreed(api).pump(tester);
      await _write(tester, 'قهوة 40');
      expect(api.paths, contains('ai.parseExpense'));
      held.complete();
      await tester.pumpAndSettle();
    });

    testWidgets('goes when the server says it was taken back', (tester) async {
      final app = agreed(_undecided());
      await app.pump(tester);
      expect(app.preferences.preferences.aiConsent, isNull);
      await _write(tester, 'قهوة 40');
      expect(find.textContaining('Invented AI'), findsOneWidget);
    });

    testWidgets('taken back on another phone: the question, then the send', (
      tester,
    ) async {
      var granted = true;
      final api = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'privacy.aiConsent',
          (_) => {
            'granted': granted,
            'textVersion': aiConsentTextVersion,
            'companies': ['Invented AI'],
          },
        )
        ..answer('privacy.setAiConsent', (_) {
          granted = true;
          return {'granted': true};
        })
        ..answer('chat.sendMessage', (_) {
          if (!granted) {
            throw const TrpcFailure(
              'FORBIDDEN',
              403,
              'refused for want of the yes',
              limitKind: aiConsentLimitKind,
            );
          }
          return {'response': 'رد المساعد', 'conversationId': 5};
        });
      final app = agreed(api);
      await app.pump(tester);
      await tester.tap(find.text('مركز AI').last);
      await tester.pumpAndSettle();

      granted = false;
      await _write(tester, 'صرفت كام؟', send: Icons.arrow_upward_rounded);
      expect(find.text('refused for want of the yes'), findsNothing);
      expect(find.textContaining('Invented AI'), findsOneWidget);
      await tester.ensureVisible(find.text('موافق، كمّل'));
      await tester.tap(find.text('موافق، كمّل'));
      await tester.pumpAndSettle();
      expect(
        api.paths.where((path) => path == 'chat.sendMessage'),
        hasLength(2),
      );
      expect(find.textContaining('رد المساعد'), findsOneWidget);
    });
  });

  testWidgets('sign-in and sign-up link the policy and the terms', (
    tester,
  ) async {
    await TestApp().pump(tester);
    expect(find.text('سياسة الخصوصية'), findsOneWidget);
    await tester.ensureVisible(find.text('اعمل حساب جديد'));
    await tester.tap(find.text('اعمل حساب جديد'));
    await tester.pumpAndSettle();
    expect(find.text('سياسة الخصوصية'), findsOneWidget);
    expect(find.text('شروط الخدمة'), findsOneWidget);
  });

  test('the pages open on the server, in the app language', () {
    final api = Uri.parse('https://api.example.test');
    expect(
      '${LegalPage.privacy.address(api, AppLanguage.arabic)}',
      'https://api.example.test/privacy',
    );
    expect(
      '${LegalPage.deleteAccount.address(api, AppLanguage.english)}',
      'https://api.example.test/delete-account?lang=en',
    );
  });

  group('on an iPhone', () {
    FakeApi api() {
      var consented = false;
      return FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'capture.status',
          (_) => {
            'enabled': true,
            'mode': 'automatic',
            'consent': {'capture': consented, 'aiReading': consented},
            'consentTextVersion': '2026-12-24',
            'companies': ['Google (Gemini)'],
          },
        )
        ..answer('capture.setConsent', (_) {
          consented = true;
          return {'capture': true, 'aiReading': true};
        })
        ..answer(
          'capture.registerDevice',
          (_) => {'deviceId': 3, 'token': 'cap_device-token'},
        )
        ..answer('capture.pending', (_) => <Object?>[])
        ..answer('capture.iosShortcuts', (_) => {'shortcuts': <Object?>[]});
    }

    Future<void> open(WidgetTester tester, TestApp app) async {
      tester.view
        ..physicalSize = const Size(1080, 3900)
        ..devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      await app.pump(tester);
      await tester.tap(find.text('المزيد').last);
      await tester.pumpAndSettle();
      await tester.tap(find.text('ابدأ'));
      await tester.pumpAndSettle();
    }

    testWidgets(
      'before iOS 27 the person reads who reads, agrees, and is connected',
      (tester) async {
        final server = api();
        final app = TestApp(token: 'stored-token', api: server);
        app.bankCapture
          ..method = CaptureMethod.shortcutsAutomation
          ..access = CaptureAccess.unknown
          ..iosMajorVersion = 26;
        await open(tester, app);
        expect(find.textContaining('Google (Gemini)'), findsOneWidget);
        await tester.tap(find.text('موافق، يلا'));
        await tester.pumpAndSettle();
        expect(
          server.paths.where((path) => path == 'capture.registerDevice'),
          hasLength(1),
        );
        expect(app.bankCapture.setup, isNotNull);
        expect(find.textContaining('تشغيل فوري'), findsOneWidget);
      },
    );

    testWidgets('a system too old for automations says so', (tester) async {
      final server = api();
      final app = TestApp(token: 'stored-token', api: server);
      app.bankCapture
        ..method = CaptureMethod.shortcutsAutomation
        ..access = CaptureAccess.unknown
        ..iosMajorVersion = 16;
      await open(tester, app);
      expect(find.text('محتاج iOS 17 أو أحدث'), findsOneWidget);
      expect(server.paths, isNot(contains('capture.registerDevice')));
    });
  });

  testWidgets('on Android a stranger waits for a word, and sleep is said', (
    tester,
  ) async {
    tester.view
      ..physicalSize = const Size(1080, 4800)
      ..devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final api = FakeApi()
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer(
        'capture.status',
        (_) => {
          'enabled': true,
          'mode': 'automatic',
          'consent': {'capture': true, 'aiReading': true},
          'consentTextVersion': '2026-12-24',
        },
      )
      ..answer('capture.pending', (_) => <Object?>[]);
    final app = TestApp(token: 'stored-token', api: api);
    app.bankCapture
      ..access = CaptureAccess.granted
      ..setup = CaptureSetup(
        baseUrl: 'https://api.example.test',
        deviceToken: 'cap_x',
        ownerKey: 'local:42',
        language: 'ar',
      )
      ..listenerSeenAt = clock
          .now()
          .subtract(const Duration(days: 2))
          .millisecondsSinceEpoch
      ..batteryUnrestricted = false
      ..maker = 'xiaomi'
      ..autostartOpened = false
      ..newSenders = [
        CaptureSender(name: 'NewBank', messages: 2),
        CaptureSender(name: 'Ahmed', messages: 1),
      ];
    await app.pump(tester);
    await tester.tap(find.text('المزيد').last);
    await tester.pumpAndSettle();

    // Granted, yet the phone keeps the app asleep: it is not "on".
    expect(find.text('شغّالة'), findsNothing);
    expect(find.textContaining('الموبايل موقّف التطبيق'), findsOneWidget);
    await tester.tap(find.textContaining('غير مقيّد'));
    await tester.pumpAndSettle();
    expect(app.bankCapture.batteryOpened, 1);

    await tester.tap(find.text('بنك أو محفظة').first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('لأ'));
    await tester.pumpAndSettle();
    expect(app.bankCapture.pickedSenders, ['NewBank']);
    expect(app.bankCapture.refusedSenders, ['Ahmed']);
  });

  testWidgets('a phone that records says when a new sender waits for a word', (
    tester,
  ) async {
    final api = FakeApi()
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer(
        'capture.status',
        (_) => {
          'enabled': true,
          'mode': 'automatic',
          'consent': {'capture': true, 'aiReading': true},
          'consentTextVersion': '2026-12-24',
        },
      );
    final app = TestApp(token: 'stored-token', api: api);
    app.bankCapture
      ..access = CaptureAccess.granted
      ..setup = CaptureSetup(
        baseUrl: 'https://api.example.test',
        deviceToken: 'cap_x',
        ownerKey: 'local:42',
        language: 'ar',
      )
      ..newSenders = [CaptureSender(name: 'NewBank', messages: 2)];
    await app.pump(tester);
    await tester.tap(find.text('المزيد').last);
    await tester.pumpAndSettle();
    expect(find.text('مستنية ردك'), findsOneWidget);
    expect(find.text('شغّالة'), findsNothing);
  });

  testWidgets('an iPhone asks who a new sender is, and takes the answer', (
    tester,
  ) async {
    tester.view
      ..physicalSize = const Size(1080, 4800)
      ..devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final api = FakeApi()
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer(
        'capture.status',
        (_) => {
          'enabled': true,
          'mode': 'automatic',
          'consent': {'capture': true, 'aiReading': true},
          'consentTextVersion': '2026-12-25',
        },
      )
      ..answer('capture.pending', (_) => <Object?>[])
      ..answer('capture.activity', (_) => <Object?>[]);
    final app = TestApp(token: 'stored-token', api: api);
    app.bankCapture
      ..method = CaptureMethod.shortcutsAutomation
      ..access = CaptureAccess.unknown
      ..setup = CaptureSetup(
        baseUrl: 'https://api.example.test',
        deviceToken: 'cap_x',
        ownerKey: 'local:42',
        language: 'ar',
      )
      ..lastCaptureAt = clock.now().millisecondsSinceEpoch
      ..newSenders = [
        CaptureSender(name: 'NewBank', messages: 2),
        CaptureSender(name: 'Ahmed', messages: 1),
      ];
    await app.pump(tester);
    await tester.tap(find.text('المزيد').last);
    await tester.pumpAndSettle();

    await tester.tap(find.text('مرسلين جداد: بنك ولا لأ؟'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('بنك أو محفظة').first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('لأ'));
    await tester.pumpAndSettle();
    expect(app.bankCapture.pickedSenders, ['NewBank']);
    expect(app.bankCapture.refusedSenders, ['Ahmed']);
  });
}
