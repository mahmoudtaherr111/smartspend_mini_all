// How a person gets into the live call from the AI Center, and out of it back into the app: the server decides
// whether the call shows (voice.eligibility), one explanation with one button comes before the microphone prompt,
// the server's own words say why a call cannot start, and a minimised call sits on a bar above the tabs.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_controller.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_state.dart';
import 'package:smartspend_app/src/features/auth/session_controller.dart';
import 'package:smartspend_call_audio/smartspend_call_audio.dart';

import 'support/fake_call_audio.dart';
import 'support/fake_voice_socket.dart';
import 'support/test_app.dart';

Map<String, Object?> _eligibility({bool available = true}) => {
  'available': available,
  'enabled': available,
  'blockedReason': null,
  'minutesLeft': 12,
  'maxCallSeconds': 300,
  'voices': [
    {'id': 'ar-eg-csagent-2', 'label': 'صوت ست هادي', 'gender': 'female'},
  ],
  'defaultVoice': 'ar-eg-csagent-2',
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
  }) {
    audio = FakeCallAudio(permission: permission);
    api = FakeApi()
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer('voice.eligibility', (_) => _eligibility(available: available))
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
        expect(input, {'client': 'android'});
        return _started();
      });
      await entry.openAiCenter(tester);

      await tester.tap(find.byTooltip('مكالمة مباشرة'));
      await tester.pumpAndSettle();
      // The explanation has one button and never says "allow".
      expect(find.text('كلّم سمارت بصوتك'), findsOneWidget);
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

  testWidgets('the microphone already allowed skips the explanation', (
    tester,
  ) async {
    final entry = _Entry(permission: MicrophonePermission.granted);
    entry.api.answer('voice.startCall', (_) => _started());
    await entry.openAiCenter(tester);
    await tester.tap(find.byTooltip('مكالمة مباشرة'));
    await tester.pump(const Duration(milliseconds: 50));
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('كلّم سمارت بصوتك'), findsNothing);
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
