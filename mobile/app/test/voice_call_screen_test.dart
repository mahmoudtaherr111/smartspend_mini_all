import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/config/app_config.dart';
import 'package:smartspend_app/src/core/providers.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_bar.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_controller.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_screen.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_state.dart';
import 'package:smartspend_app/src/features/auth/session_controller.dart';
import 'package:smartspend_app/src/features/ledger/offline/outbox.dart';
import 'package:smartspend_app/src/l10n/app_localizations.dart';
import 'package:smartspend_call_audio/smartspend_call_audio.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/fake_call_audio.dart';
import 'support/fake_voice_socket.dart';

class _Session extends SessionController {
  @override
  SessionState build() => const SignedIn(null);
}

const _launch = VoiceCallLaunch(
  callId: 'vc_0123456789abcdef',
  ticket: 'tk_abcdefghijklmnopqrstuvwxyz',
  maxSeconds: 300,
  notification: CallNotificationTexts(
    title: 't',
    text: 't',
    channelName: 'c',
    endLabel: 'إنهاء',
  ),
);

class _Harness {
  _Harness(
    this.tester, {
    FakeCallAudio? audio,
    this.hideAmounts = false,
    this.dark = true,
  }) : audio = audio ?? FakeCallAudio() {
    container = ProviderContainer(
      overrides: [
        appConfigProvider.overrideWithValue(
          AppConfig(
            environment: 'test',
            apiBaseUri: Uri.parse('https://api.example.com'),
            userAgent: 'test',
          ),
        ),
        callAudioProvider.overrideWithValue(this.audio),
        voiceSocketFactoryProvider.overrideWithValue(sockets.call),
        sessionProvider.overrideWith(_Session.new),
        connectivityProvider.overrideWith((ref) => const Stream<bool>.empty()),
      ],
    );
    _containers.add(container);
  }

  final WidgetTester tester;
  final FakeCallAudio audio;
  final bool hideAmounts;
  final bool dark;
  final sockets = FakeVoiceSocketFactory();
  late final ProviderContainer container;

  VoiceCallController get controller =>
      container.read(voiceCallControllerProvider.notifier);
  VoiceCallState get state => container.read(voiceCallControllerProvider);

  Future<void> show({bool microphone = true, double textScale = 1}) async {
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: dark ? SmartSpendTheme.dark() : SmartSpendTheme.light(),
          locale: const Locale('ar'),
          supportedLocales: AppLocalizations.supportedLocales,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          builder: (context, child) => MoneyPrivacy(
            hidden: hideAmounts,
            child: MediaQuery(
              data: MediaQuery.of(context)
                  .copyWith(textScaler: TextScaler.linear(textScale)),
              child: child!,
            ),
          ),
          home: const VoiceCallScreen(),
        ),
      ),
    );
    unawaited(controller.start(_launch, microphoneAllowed: microphone));
    await settle();
  }

  /// Lets the messages and microtasks in flight arrive, and the screen redraw.
  Future<void> settle() async {
    await tester.pump(const Duration(milliseconds: 20));
    await tester.pump(const Duration(milliseconds: 20));
  }

  Future<void> live() async {
    sockets.last.receive(readyMessage());
    await settle();
  }

  Future<void> say(Map<String, Object?> message) async {
    sockets.last.receive(message);
    await settle();
  }
}

Map<String, Object?> _draft({
  String status = 'pending',
  bool requiresTap = false,
  String? message,
}) => {
  'type': 'card',
  'card': {
    'kind': 'draft',
    'draftId': 'draft_0123456789',
    'title': 'تسجيل مصروفين',
    'items': [
      {'label': 'مواصلات', 'amount': 50},
      {'label': 'فطار', 'amount': 70},
    ],
    'total': 120,
    'status': status,
    'requiresTap': requiresTap,
    'expiresAt': '2099-12-10T12:05:00.000Z',
    'message': ?message,
  },
};

/// A widget test that ends by taking the screen down and the call with it, so no timer outlives the test.
void screenTest(String name, Future<void> Function(WidgetTester tester) body) {
  testWidgets(name, (tester) async {
    await body(tester);
    await tester.pumpWidget(const SizedBox());
    for (final container in _containers) {
      container.dispose();
    }
    _containers.clear();
  });
}

final _containers = <ProviderContainer>[];

void main() {
  screenTest('connecting: the orb says so, and the call can be ended', (
    tester,
  ) async {
    final h = _Harness(tester);
    await h.show();
    expect(find.text('بنوصّل المكالمة…'), findsWidgets);
    expect(find.text('إنهاء'), findsOneWidget);
    expect(find.text('مكالمة مباشرة'), findsOneWidget);
  });

  screenTest(
    'live: listening, then the user speaking, thinking with its detail, and speaking',
    (tester) async {
      final h = _Harness(tester);
      await h.show();
      await h.live();
      expect(find.text('سامعك. اتكلم.'), findsWidgets);

      await h.say({'type': 'state', 'state': 'thinking', 'detail': 'analysis'});
      expect(find.text('بيحلّل السؤال…'), findsWidgets);
      await h.say({'type': 'state', 'state': 'thinking', 'detail': 'market'});
      expect(find.text('بيشوف سعر السوق…'), findsWidgets);
      await h.say({'type': 'state', 'state': 'thinking', 'detail': 'search'});
      expect(find.text('بيدوّر…'), findsWidgets);
      await h.say({
        'type': 'state',
        'state': 'thinking',
        'detail': 'from_the_future',
      });
      expect(
        find.text('بيفكّر…'),
        findsWidgets,
        reason: 'an unknown detail reads as the generic text',
      );

      await h.say({'type': 'state', 'state': 'speaking'});
      expect(find.text('لوجي بتتكلم'), findsWidgets);
    },
  );

  screenTest('captions show what was said, and can be turned off', (
    tester,
  ) async {
    final h = _Harness(tester);
    await h.show();
    await h.live();
    await h.say({'type': 'caption', 'role': 'user', 'text': 'صرفت كام؟'});
    await h.say({
      'type': 'caption',
      'role': 'assistant',
      'text': 'صرفت ألف جنيه.',
    });
    expect(find.text('صرفت كام؟'), findsOneWidget);
    expect(find.text('صرفت ألف جنيه.'), findsOneWidget);

    await tester.tap(find.byTooltip('الكلام على الشاشة'));
    await tester.pump();
    expect(find.text('صرفت ألف جنيه.'), findsNothing);
  });

  screenTest(
    'a draft shows its lines and buttons; a tap on «تأكيد» confirms it once',
    (tester) async {
      final h = _Harness(tester);
      await h.show();
      await h.live();
      await h.say(_draft());

      expect(find.text('تسجيل مصروفين'), findsOneWidget);
      expect(find.text('مواصلات'), findsOneWidget);
      expect(find.text('الإجمالي'), findsOneWidget);
      expect(find.textContaining('120'), findsOneWidget);
      expect(find.text('تأكيد'), findsOneWidget);
      expect(find.text('إلغاء'), findsOneWidget);

      await tester.tap(find.text('تأكيد'));
      await tester.pump();
      expect(
        h.sockets.last.sentOfType('confirm').single['draftId'],
        'draft_0123456789',
      );
      expect(
        find.text('تأكيد'),
        findsNothing,
        reason: 'the buttons are gone once it is being carried out',
      );
      expect(find.text('بينفّذ…'), findsOneWidget);

      await h.say(_draft(status: 'executed', message: 'اتسجّلوا.'));
      expect(find.text('اتسجّلوا.'), findsOneWidget);
      expect(find.text('تأكيد'), findsNothing);
    },
  );

  screenTest(
    'a draft that is not pending has no buttons; «إلغاء» sends cancel',
    (tester) async {
      final h = _Harness(tester);
      await h.show();
      await h.live();
      await h.say(_draft(status: 'expired'));
      expect(find.text('تأكيد'), findsNothing);
      expect(find.text('المسودة انتهت'), findsOneWidget);

      await h.say(_draft(requiresTap: true));
      expect(find.text('التأكيد من هنا بالضغط بس'), findsOneWidget);
      await tester.tap(find.text('إلغاء'));
      await tester.pump();
      expect(h.sockets.last.sentOfType('cancel'), hasLength(1));
      expect(find.text('اتلغت'), findsOneWidget);
    },
  );

  screenTest('money on cards follows the privacy setting', (tester) async {
    final h = _Harness(tester, hideAmounts: true);
    await h.show();
    await h.live();
    await h.say(_draft());
    expect(find.textContaining('120'), findsNothing);
    expect(find.textContaining('••••'), findsWidgets);
  });

  screenTest(
    'a fact card shows its figures, its period and what it leaves out',
    (tester) async {
      final h = _Harness(tester);
      await h.show();
      await h.live();
      await h.say({
        'type': 'card',
        'card': {
          'kind': 'fact',
          'id': 'f1',
          'title': 'الأكل والشرب',
          'period': 'أكتوبر 2026',
          'items': [
            {'label': 'الإجمالي', 'value': 1250.5},
            {'label': 'من الدخل', 'value': 18, 'unit': '%'},
          ],
          'coverage': 'الكاش اللي ما اتسجلش مش محسوب.',
        },
      });
      expect(find.text('أكتوبر 2026'), findsOneWidget);
      expect(find.textContaining('1,250.5'), findsOneWidget);
      expect(find.text('18 %'), findsOneWidget);
      expect(find.text('الكاش اللي ما اتسجلش مش محسوب.'), findsOneWidget);
    },
  );

  screenTest(
    'a price card shows its source and time; a guide has a button only for a route that exists',
    (tester) async {
      final h = _Harness(tester);
      await h.show();
      await h.live();
      await h.say({
        'type': 'card',
        'card': {
          'kind': 'price',
          'title': 'جرام الدهب عيار 21',
          'value': 4310,
          'unit': 'ج.م للجرام',
          'source': 'البنك المركزي',
          'asOf': '2026-12-10T10:00:00.000Z',
        },
      });
      expect(find.text('4,310 ج.م للجرام'), findsOneWidget);
      expect(find.textContaining('المصدر: البنك المركزي'), findsOneWidget);

      await h.say({
        'type': 'card',
        'card': {
          'kind': 'guide',
          'title': 'إضافة محفظة',
          'steps': ['افتح المزيد', 'اختار المحافظ'],
          'route': '/more/wallets',
        },
      });
      expect(find.text('1. افتح المزيد'), findsOneWidget);
      // No router above this screen: no page to open, so no button.
      expect(find.text('افتح الصفحة'), findsNothing);
    },
  );

  screenTest('a card of a kind this build does not know is skipped', (
    tester,
  ) async {
    final h = _Harness(tester);
    await h.show();
    await h.live();
    await h.say({
      'type': 'card',
      'card': {'kind': 'chart', 'title': 'رسم جديد'},
    });
    expect(find.text('رسم جديد'), findsNothing);
    expect(h.state.cards, isEmpty);
  });

  screenTest('mute shows its state in words and tells the phone', (
    tester,
  ) async {
    final h = _Harness(tester);
    await h.show();
    await h.live();
    expect(find.text('الميكروفون'), findsOneWidget);
    await tester.tap(find.text('الميكروفون'));
    await tester.pump();
    expect(find.text('الميكروفون مقفول'), findsOneWidget);
    expect(h.audio.mutes, [true]);
  });

  screenTest(
    'a refused microphone: the call says so, shows the typing line and answers typed questions',
    (tester) async {
      final h = _Harness(tester);
      await h.show(microphone: false);
      await h.live();
      expect(find.textContaining('الميكروفون مش مسموح'), findsOneWidget);
      expect(
        find.text('الميكروفون'),
        findsNothing,
        reason: 'there is no microphone to mute',
      );
      expect(find.text('اكتب سؤالك تحت.'), findsWidgets);

      await tester.enterText(find.byType(TextField), 'رصيدي كام؟');
      await tester.tap(find.byTooltip('ابعت'));
      await tester.pump();
      expect(h.sockets.last.sentOfType('text').single['text'], 'رصيدي كام؟');
      expect(find.text('رصيدي كام؟'), findsOneWidget);
    },
  );

  screenTest('a server notice is shown in the server\'s words', (tester) async {
    final h = _Harness(tester);
    await h.show();
    await h.live();
    await h.say({
      'type': 'notice',
      'kind': 'time_warning',
      'secondsLeft': 60,
      'message': 'فاضل دقيقة على نهاية المكالمة.',
    });
    expect(find.text('فاضل دقيقة على نهاية المكالمة.'), findsOneWidget);
    await tester.pump(const Duration(seconds: 13));
    expect(find.text('فاضل دقيقة على نهاية المكالمة.'), findsNothing);
  });

  screenTest('reconnecting is shown and cleared', (tester) async {
    final h = _Harness(tester);
    await h.show();
    await h.live();
    h.sockets.last.drop();
    await h.settle();
    expect(find.text('الخط قطع. بنرجّعه…'), findsWidgets);
    // The first retry is at once, on a new socket.
    await h.settle();
    expect(h.sockets.sockets, hasLength(2));
    h.sockets.last.receive(
      readyMessage(resumed: true, token: 'tok_next0123456789'),
    );
    await h.settle();
    expect(find.text('الخط قطع. بنرجّعه…'), findsNothing);
    expect(find.text('سامعك. اتكلم.'), findsWidgets);
  });

  screenTest(
    'the end screen lists what was saved and what was not, and the reason',
    (tester) async {
      final h = _Harness(tester);
      await h.show();
      await h.live();
      await h.say({
        'type': 'ended',
        'reason': 'time_limit',
        'summary': {
          'done': ['اتسجّل مصروف مواصلات 50 ج.م'],
          'notDone': ['مسودة الفطار'],
          'billedSeconds': 95,
        },
      });
      h.sockets.last.drop();
      await tester.pump();
      await tester.pump();

      expect(find.text('المكالمة خلصت'), findsWidgets);
      expect(find.text('الوقت المسموح للمكالمة خلص.'), findsOneWidget);
      expect(find.text('اتسجّل مصروف مواصلات 50 ج.م'), findsOneWidget);
      expect(find.text('مسودة الفطار'), findsOneWidget);
      expect(find.text('المدة: 01:35'), findsOneWidget);
      await tester.tap(find.text('تمام'));
      await tester.pumpAndSettle();
      expect(h.state.status, VoiceCallStatus.idle);
    },
  );

  screenTest(
    'a call the server refuses shows its message and a way back to the chat',
    (tester) async {
      final h = _Harness(tester);
      await h.show();
      await h.say({
        'type': 'error',
        'code': 'provider_unavailable',
        'message': 'الخدمة مش متاحة دلوقتي.',
        'fallback': 'chat',
      });
      await h.say({'type': 'ended', 'reason': 'provider', 'summary': null});
      h.sockets.last.drop();
      await tester.pump();
      await tester.pump();
      expect(find.text('الخدمة مش متاحة دلوقتي.'), findsOneWidget);
      expect(find.text('كمّل في الشات'), findsOneWidget);
    },
  );

  screenTest('back minimises a live call instead of hanging up', (
    tester,
  ) async {
    final h = _Harness(tester);
    // The call screen on top of another route, as the app opens it.
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: h.container,
        child: MaterialApp(
          theme: SmartSpendTheme.dark(),
          locale: const Locale('ar'),
          supportedLocales: AppLocalizations.supportedLocales,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          home: Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                onPressed: () => openVoiceCallScreen(context),
                child: const Text('افتح'),
              ),
              bottomNavigationBar: const VoiceCallBar(),
            ),
          ),
        ),
      ),
    );
    unawaited(h.controller.start(_launch, microphoneAllowed: true));
    await tester.pump();
    await h.live();
    await tester.tap(find.text('افتح'));
    await tester.pumpAndSettle();
    expect(find.text('مكالمة مباشرة'), findsOneWidget);

    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(
      find.text('مكالمة مباشرة'),
      findsNothing,
      reason: 'the screen went away',
    );
    expect(h.state.isActive, isTrue, reason: 'the call did not');
    expect(h.state.minimized, isTrue);
    expect(h.sockets.last.sentOfType('end'), isEmpty);
    expect(
      find.text('سامعك. اتكلم.'),
      findsOneWidget,
      reason: 'the bar shows the call',
    );

    // The bar opens it again.
    await tester.tap(find.text('سامعك. اتكلم.'));
    await tester.pumpAndSettle();
    expect(find.text('مكالمة مباشرة'), findsOneWidget);
    expect(h.state.minimized, isFalse);

    // And the red button on the bar hangs up.
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('إنهاء'));
    await tester.pump();
    expect(h.sockets.last.sentOfType('end'), hasLength(1));
  });

  for (final dark in [true, false]) {
    screenTest(
      'meets the tap target, label and contrast guidelines (${dark ? 'dark' : 'light'}), with cards',
      (tester) async {
        final semantics = tester.ensureSemantics();
        final h = _Harness(tester, dark: dark);
        await h.show();
        await h.live();
        await h.say(_draft());
        await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
        await expectLater(tester, meetsGuideline(iOSTapTargetGuideline));
        await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
        await expectLater(tester, meetsGuideline(textContrastGuideline));
        semantics.dispose();
      },
    );
  }

  screenTest('twice the text size and a small phone still fit', (tester) async {
    tester.view.physicalSize = const Size(360 * 3, 640 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final h = _Harness(tester);
    await h.show(textScale: 2);
    await h.live();
    await h.say({
      'type': 'caption',
      'role': 'assistant',
      'text': 'صرفت ألف جنيه على الأكل الشهر ده وده أقل من الشهر اللي فات.',
    });
    await h.say(_draft());
    expect(tester.takeException(), isNull);
  });

  screenTest('a draft card shows non-today date and matched account', (
    tester,
  ) async {
    final h = _Harness(tester);
    await h.show();
    await h.live();
    await h.say({
      'type': 'card',
      'card': {
        'kind': 'draft',
        'draftId': 'draft_date_acct_01',
        'title': 'تسجيل مصروف',
        'items': [
          {
            'label': 'أكل وشرب',
            'amount': 300,
            'date': '2026-12-20',
            'account': 'فودافون كاش',
          },
        ],
        'status': 'pending',
        'expiresAt': '2099-12-10T12:05:00.000Z',
      },
    });
    expect(find.textContaining('20 ديسمبر'), findsOneWidget);
    expect(find.textContaining('فودافون كاش'), findsOneWidget);
  });

  screenTest('confirm and cancel buttons disable while reconnecting', (
    tester,
  ) async {
    final h = _Harness(tester);
    await h.show();
    await h.live();
    await h.say(_draft());

    // Drop the socket so the call enters reconnecting.
    h.sockets.last.drop();
    await h.settle();
    expect(h.state.status, VoiceCallStatus.reconnecting);

    await tester.tap(find.text('تأكيد'));
    await tester.tap(find.text('إلغاء'));
    await tester.pump();
    expect(h.sockets.last.sentOfType('confirm'), isEmpty);
    expect(h.sockets.last.sentOfType('cancel'), isEmpty);
    expect(find.text('تأكيد'), findsOneWidget);
  });

  screenTest('an audio interruption shows paused state and a resume button', (
    tester,
  ) async {
    final h = _Harness(tester);
    await h.show();
    await h.live();

    h.audio.emit(InterruptionEvent(began: true));
    await h.settle();

    expect(find.text('المكالمة متوقفة مؤقتاً'), findsWidgets);
    expect(find.text('سامعك. اتكلم.'), findsNothing);
    expect(find.text('كمّل'), findsOneWidget);

    await tester.tap(find.text('كمّل'));
    await h.settle();
    expect(h.audio.resumeCalls, 1);
    expect(h.sockets.last.sentOfType('resume'), hasLength(1));
  });
}
