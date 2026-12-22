// How a person gets into the live call from the AI Center, and out of it back into the app: the server decides
// whether the call shows (voice.eligibility), the assistant is chosen once (decision 0085), one explanation with one
// button comes before the microphone prompt, the server's own words say why a call cannot start, and a minimised call
// sits on a bar above the tabs.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_controller.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_state.dart';
import 'package:smartspend_app/src/features/auth/session_controller.dart';
import 'package:smartspend_call_audio/smartspend_call_audio.dart';

import 'support/fake_call_audio.dart';
import 'support/fake_voice_socket.dart';
import 'support/test_app.dart';

const _loji = {
  'id': 'loji',
  'nameAr': 'لوجي',
  'nameEn': 'Loji',
  'gender': 'female',
  'taglineAr': 'دمها خفيف وبتهزر.',
  'taglineEn': 'Light-hearted.',
};
const _hazem = {
  'id': 'hazem',
  'nameAr': 'حازم',
  'nameEn': 'Hazem',
  'gender': 'male',
  'taglineAr': 'هادي وصريح.',
  'taglineEn': 'Calm and direct.',
};

Map<String, Object?> _eligibility({bool available = true}) => {
  'available': available,
  'enabled': available,
  'blockedReason': null,
  'minutesLeft': 12,
  'maxCallSeconds': 300,
  'personas': [_loji, _hazem],
};

Map<String, Object?> _started() => {
  'kind': 'ok',
  'callId': 'vc_0123456789abcdef',
  'ticket': 'tk_abcdefghijklmnopqrstuvwxyz',
  'maxSeconds': 300,
  'remainingSeconds': 720,
  'voice': 'ar-eg-csagent-2',
};

class _Entry {
  _Entry({
    bool available = true,
    MicrophonePermission permission = MicrophonePermission.notDetermined,
    String? chosen = 'loji',
  }) {
    audio = FakeCallAudio(permission: permission);
    api = FakeApi()
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer('voice.eligibility', (_) => _eligibility(available: available))
      ..answer(
        'assistant.get',
        (_) => {
          'personas': [_loji, _hazem],
          'chosen': chosen,
          'current': chosen ?? 'loji',
        },
      )
      ..answer(
        'assistant.set',
        (input) => {'chosen': (input! as Map)['persona']},
      )
      ..answer('voice.listCalls', (_) => {'calls': <Object?>[]});
    app = TestApp(
      token: 'session-token',
      api: api,
      overrides: [
        callAudioProvider.overrideWithValue(audio),
        voiceSocketFactoryProvider.overrideWithValue(sockets.call),
      ],
    );
  }

  late final FakeCallAudio audio;
  late final FakeApi api;
  late final TestApp app;
  final sockets = FakeVoiceSocketFactory();

  Future<void> openAiCenter(WidgetTester tester) async {
    await app.pump(tester);
    await tester.tap(find.text('مركز AI').last);
    await tester.pumpAndSettle();
  }
}

void main() {
  testWidgets('the call shows only when the server says it is available', (
    tester,
  ) async {
    final off = _Entry(available: false);
    await off.openAiCenter(tester);
    expect(find.byTooltip('مكالمة مباشرة'), findsNothing);
    expect(find.text('المكالمات'), findsNothing);
  });

  testWidgets('available: the phone button and the calls tab show', (
    tester,
  ) async {
    final on = _Entry();
    await on.openAiCenter(tester);
    expect(find.byTooltip('مكالمة مباشرة'), findsOneWidget);
    expect(find.text('المكالمات'), findsOneWidget);
  });

  testWidgets(
    'one button explains the microphone, then the call opens and says hello with the ticket',
    (tester) async {
      final entry = _Entry();
      entry.api.answer('voice.startCall', (input) {
        // The assistant chosen before: no sheet, and it is the one asked for.
        expect(input, {'client': 'android', 'persona': 'loji'});
        return _started();
      });
      await entry.openAiCenter(tester);

      await tester.tap(find.byTooltip('مكالمة مباشرة'));
      await tester.pumpAndSettle();
      // The explanation has one button and never says "allow".
      expect(find.text('كلّم لوجي بصوتك'), findsOneWidget);
      expect(find.text('متابعة'), findsOneWidget);
      expect(find.textContaining('اسمح'), findsNothing);
      expect(
        entry.api.calls.where((c) => c.path == 'voice.startCall'),
        isEmpty,
      );

      entry.audio.permission = MicrophonePermission.granted;
      await tester.tap(find.text('متابعة'));
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('مكالمة مباشرة'), findsWidgets);
      expect(
        entry.sockets.last.sent.single['ticket'],
        'tk_abcdefghijklmnopqrstuvwxyz',
      );
      expect(entry.audio.configs.single.captureMicrophone, isTrue);

      entry.sockets.last.receive(readyMessage());
      await tester.pump(const Duration(milliseconds: 50));
      expect(find.text('سامعك. اتكلم.'), findsWidgets);

      // Back: the call goes to a bar above the tabs, still on.
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(find.text('سامعك. اتكلم.'), findsOneWidget);
      expect(entry.sockets.last.sentOfType('end'), isEmpty);

      // Ending it from the bar ends it; the server's `ended` closes it.
      await tester.tap(find.byTooltip('إنهاء'));
      await tester.pump();
      expect(entry.sockets.last.sentOfType('end'), hasLength(1));

      // Take everything down: no timer outlives the test.
      await tester.pumpWidget(const SizedBox());
    },
  );

  group('the choice of assistant (decision 0085)', () {
    Future<void> tapCall(WidgetTester tester) async {
      await tester.tap(find.byTooltip('مكالمة مباشرة'));
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pump(const Duration(milliseconds: 50));
    }

    testWidgets(
      'asked once on opening the AI Center: the pick is saved, and the call starts with it without asking again',
      (tester) async {
        final entry = _Entry(
          permission: MicrophonePermission.granted,
          chosen: null,
        );
        Object? sent;
        entry.api.answer('voice.startCall', (input) {
          sent = input;
          return _started();
        });
        await entry.openAiCenter(tester);

        expect(find.text('تحب تكلّم مين؟'), findsOneWidget);
        expect(find.text('لوجي'), findsWidgets);
        expect(find.text('حازم'), findsOneWidget);
        await tester.tap(find.text('حازم'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('يلا مع حازم'));
        await tester.pumpAndSettle();
        expect(
          entry.api.calls.where((c) => c.path == 'assistant.set').single.input,
          {'persona': 'hazem'},
        );
        expect(find.text('بتكلّم حازم'), findsOneWidget);

        await tapCall(tester);
        expect(find.text('تحب تكلّم مين؟'), findsNothing);
        expect(sent, {'client': 'android', 'persona': 'hazem'});
        await tester.pumpWidget(const SizedBox());
      },
    );

    testWidgets('closing the sheet starts no call and saves nothing', (
      tester,
    ) async {
      final entry = _Entry(
        permission: MicrophonePermission.granted,
        chosen: null,
      );
      entry.api.answer('voice.startCall', (_) => _started());
      await entry.openAiCenter(tester);
      await tester.tap(find.byTooltip('اقفل'));
      await tester.pumpAndSettle();

      // The call asks again, and closing it again starts nothing.
      await tapCall(tester);
      await tester.pumpAndSettle();
      expect(find.text('تحب تكلّم مين؟'), findsOneWidget);
      await tester.tap(find.byTooltip('اقفل'));
      await tester.pumpAndSettle();
      expect(
        entry.api.calls.where((c) => c.path == 'voice.startCall'),
        isEmpty,
      );
      expect(entry.api.calls.where((c) => c.path == 'assistant.set'), isEmpty);
      expect(entry.sockets.sockets, isEmpty);
      await tester.pumpWidget(const SizedBox());
    });
  });

  testWidgets('the microphone already allowed skips the explanation', (
    tester,
  ) async {
    final entry = _Entry(permission: MicrophonePermission.granted);
    entry.api.answer('voice.startCall', (_) => _started());
    await entry.openAiCenter(tester);
    await tester.tap(find.byTooltip('مكالمة مباشرة'));
    await tester.pump(const Duration(milliseconds: 50));
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('كلّم لوجي بصوتك'), findsNothing);
    expect(entry.sockets.sockets, hasLength(1));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a refused microphone still starts the call, by text', (
    tester,
  ) async {
    final entry = _Entry(permission: MicrophonePermission.denied);
    entry.api.answer('voice.startCall', (_) => _started());
    await entry.openAiCenter(tester);
    await tester.tap(find.byTooltip('مكالمة مباشرة'));
    await tester.pump(const Duration(milliseconds: 50));
    await tester.pump(const Duration(milliseconds: 50));
    expect(entry.audio.configs.single.captureMicrophone, isFalse);
    expect(find.textContaining('الميكروفون مش مسموح'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'when the server says no, its own words are shown and no call starts',
    (tester) async {
      final entry = _Entry(permission: MicrophonePermission.granted);
      entry.api.answer(
        'voice.startCall',
        (_) => {
          'kind': 'blocked',
          'reason': 'month_used',
          'message': 'خلصت دقايق المكالمات بتاعة الشهر ده.',
        },
      );
      await entry.openAiCenter(tester);
      await tester.tap(find.byTooltip('مكالمة مباشرة'));
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('خلصت دقايق المكالمات بتاعة الشهر ده.'), findsOneWidget);
      expect(entry.sockets.sockets, isEmpty);
      expect(entry.audio.configs, isEmpty);
      final state = entry.app.container.read(voiceCallControllerProvider);
      expect(state.status, VoiceCallStatus.idle);
      await tester.pumpWidget(const SizedBox());
    },
  );

  /// Lets the taps, the sheets and the server's answers through without waiting for the call's own animations.
  Future<void> settle(WidgetTester tester) async {
    for (var i = 0; i < 12; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
  }

  int started(_Entry entry) =>
      entry.api.calls.where((c) => c.path == 'voice.startCall').length;

  testWidgets(
    'a trial call says what Google may do, asks once, and then starts and is marked',
    (tester) async {
      final entry = _Entry(permission: MicrophonePermission.granted);
      var agreed = false;
      entry.api
        ..answer(
          'voice.startCall',
          (_) => agreed
              ? {..._started(), 'trial': true}
              : {'kind': 'blocked', 'reason': 'trial_consent', 'message': 'x'},
        )
        ..answer('voice.answerTrial', (input) {
          agreed = (input! as Map)['agreed'] == true;
          return {'agreed': agreed};
        });
      await entry.openAiCenter(tester);

      await tester.tap(find.byTooltip('مكالمة مباشرة'));
      await settle(tester);
      expect(find.text('المكالمات لسه في مرحلة تجريبية'), findsOneWidget);
      expect(find.textContaining('Google تقدر تستخدم'), findsOneWidget);
      // "Not now" is a no: nothing is recorded and nothing starts.
      await tester.tap(find.text('مش دلوقتي'));
      await settle(tester);
      expect(agreed, isFalse);
      expect(started(entry), 1);
      expect(entry.sockets.sockets, isEmpty);

      await tester.tap(find.byTooltip('مكالمة مباشرة'));
      await settle(tester);
      await tester.tap(find.text('موافق، ابدأ المكالمة'));
      await settle(tester);
      expect(agreed, isTrue);
      expect(started(entry), 3);
      entry.sockets.last.receive(readyMessage());
      await tester.pump(const Duration(milliseconds: 50));
      expect(find.text('مكالمة تجريبية'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'when every line is busy: the wait, one notification if wanted, or the chat',
    (tester) async {
      final entry = _Entry(permission: MicrophonePermission.granted);
      entry.api
        ..answer(
          'voice.startCall',
          (_) => {
            'kind': 'blocked',
            'reason': 'pool_full',
            'message': 'غالبًا هيفضى خط خلال دقيقة تقريبًا.',
            'retryAfterSeconds': 60,
            'canNotify': true,
          },
        )
        ..answer('voice.notifyWhenFree', (_) => {'waiting': true});
      int asked() =>
          entry.api.calls.where((c) => c.path == 'voice.notifyWhenFree').length;
      await entry.openAiCenter(tester);

      await tester.tap(find.byTooltip('مكالمة مباشرة'));
      await settle(tester);
      expect(find.textContaining('دقيقة تقريبًا'), findsOneWidget);
      await tester.tap(find.text('كمّل بالكتابة في الشات'));
      await settle(tester);
      expect(find.text('تحب نبلّغك لما خط يفضى؟'), findsNothing);
      expect(asked(), 0);

      await tester.tap(find.byTooltip('مكالمة مباشرة'));
      await settle(tester);
      await tester.tap(find.text('ابعتلي إشعار لما خط يفضى'));
      await settle(tester);
      expect(entry.app.push.requests, 1);
      expect(asked(), 1);

      // A phone that refuses notifications is told so, and the server is not asked for one that cannot arrive.
      entry.app.push.grantOnRequest = false;
      await tester.tap(find.byTooltip('مكالمة مباشرة'));
      await settle(tester);
      await tester.tap(find.text('ابعتلي إشعار لما خط يفضى'));
      await settle(tester);
      expect(asked(), 1);
      expect(find.textContaining('الإشعارات مقفولة'), findsOneWidget);
      expect(entry.sockets.sockets, isEmpty);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('who agreed to trial calls can take it back from the calls tab', (
    tester,
  ) async {
    final entry = _Entry();
    var agreed = true;
    entry.api
      ..answer(
        'voice.eligibility',
        (_) => {
          ..._eligibility(),
          'trial': {'on': true, 'agreed': agreed},
        },
      )
      ..answer('voice.answerTrial', (input) {
        agreed = (input! as Map)['agreed'] == true;
        return {'agreed': agreed};
      });
    await entry.openAiCenter(tester);
    await tester.tap(find.text('المكالمات'));
    await tester.pumpAndSettle();
    expect(
      find.textContaining('وافقت على المكالمات التجريبية'),
      findsOneWidget,
    );
    await tester.tap(find.text('وقّف موافقتي على المكالمات التجريبية'));
    await tester.pumpAndSettle();
    expect(agreed, isFalse);
    expect(find.text('وقّف موافقتي على المكالمات التجريبية'), findsNothing);
    expect(find.textContaining('مش بيتحفظوا'), findsOneWidget);
  });

  testWidgets('signing out ends a call that is on', (tester) async {
    final entry = _Entry(permission: MicrophonePermission.granted);
    entry.api.answer('voice.startCall', (_) => _started());
    await entry.openAiCenter(tester);
    await tester.tap(find.byTooltip('مكالمة مباشرة'));
    await tester.pump(const Duration(milliseconds: 50));
    await tester.pump(const Duration(milliseconds: 50));
    entry.sockets.last.receive(readyMessage());
    await tester.pump(const Duration(milliseconds: 50));
    expect(
      entry.app.container.read(voiceCallControllerProvider).isActive,
      isTrue,
    );

    await entry.app.container.read(sessionProvider.notifier).signOut();
    await tester.pump(const Duration(milliseconds: 50));
    expect(
      entry.app.container.read(voiceCallControllerProvider).status,
      VoiceCallStatus.idle,
    );
    expect(entry.audio.running, isFalse);
    await tester.pumpWidget(const SizedBox());
  });
}
