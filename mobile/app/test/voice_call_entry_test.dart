// How a person gets into the live call from the AI Center, and out of it back into the app: the server decides
// whether the call shows (voice.eligibility), one explanation with one button comes before the microphone prompt,
// the server's own words say why a call cannot start, and a minimised call sits on a bar above the tabs.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_controller.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_state.dart';
import 'package:smartspend_app/src/features/auth/session_controller.dart';
import 'package:smartspend_call_audio/smartspend_call_audio.dart';

import 'support/fake_call_audio.dart';
import 'support/fake_voice_socket.dart';
import 'support/test_app.dart';

const _hadi = {
  'id': 'ar-eg-csagent-2',
  'label': 'صوت ست هادي',
  'gender': 'female',
};
const _rayqa = {
  'id': 'ar-eg-csagent-1',
  'label': 'صوت ست رايقة',
  'gender': 'female',
};
const _karim = {
  'id': 'ar-eg-csagent-3',
  'label': 'صوت أستاذ كريم',
  'gender': 'male',
};

Map<String, Object?> _eligibility({
  bool available = true,
  List<Map<String, Object?>> voices = const [_hadi],
}) => {
  'available': available,
  'enabled': available,
  'blockedReason': null,
  'minutesLeft': 12,
  'maxCallSeconds': 300,
  'voices': voices,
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
    List<Map<String, Object?>> voices = const [_hadi],
    String? remembered,
  }) {
    audio = FakeCallAudio(permission: permission);
    api = FakeApi()
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer(
        'voice.eligibility',
        (_) => _eligibility(available: available, voices: voices),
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
    app.preferences.preferences = DevicePreferences(callVoice: remembered);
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
        // One voice offered: no choice, and it is the one asked for.
        expect(input, {'client': 'android', 'voice': 'ar-eg-csagent-2'});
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

  group('the choice of voice', () {
    const three = [_rayqa, _hadi, _karim];

    /// The label of the voice the sheet shows as chosen: the row with the filled check.
    String chosen(WidgetTester tester) {
      final row = find
          .ancestor(
            of: find.byIcon(Icons.check_circle_rounded),
            matching: find.byType(Row),
          )
          .first;
      final texts = tester
          .widgetList<Text>(
            find.descendant(of: row, matching: find.byType(Text)),
          )
          .map((text) => text.data)
          .toList();
      return texts.first!;
    }

    Future<void> tapCall(WidgetTester tester) async {
      await tester.tap(find.byTooltip('مكالمة مباشرة'));
      await tester.pumpAndSettle();
    }

    Future<void> startAfterPick(WidgetTester tester) async {
      await tester.tap(find.text('ابدأ المكالمة'));
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pump(const Duration(milliseconds: 50));
    }

    testWidgets(
      'several voices: the server default is chosen, a change reaches startCall and is remembered',
      (tester) async {
        final entry = _Entry(
          permission: MicrophonePermission.granted,
          voices: three,
        );
        Object? sent;
        entry.api.answer('voice.startCall', (input) {
          sent = input;
          return _started();
        });
        await entry.openAiCenter(tester);
        await tapCall(tester);

        expect(find.text('اختار صوت سمارت'), findsOneWidget);
        expect(find.text('صوت نسائي'), findsNWidgets(2));
        expect(find.text('صوت رجالي'), findsOneWidget);
        expect(chosen(tester), 'صوت ست هادي');
        // Nothing starts before the person says so.
        expect(
          entry.api.calls.where((c) => c.path == 'voice.startCall'),
          isEmpty,
        );

        await tester.tap(find.text('صوت أستاذ كريم'));
        await tester.pumpAndSettle();
        expect(chosen(tester), 'صوت أستاذ كريم');

        await startAfterPick(tester);
        expect(sent, {'client': 'android', 'voice': 'ar-eg-csagent-3'});
        expect(entry.app.preferences.preferences.callVoice, 'ar-eg-csagent-3');
        await tester.pumpWidget(const SizedBox());
      },
    );

    testWidgets('the next call opens on the voice chosen last', (tester) async {
      final entry = _Entry(
        permission: MicrophonePermission.granted,
        voices: three,
        remembered: 'ar-eg-csagent-3',
      );
      entry.api.answer('voice.startCall', (_) => _started());
      await entry.openAiCenter(tester);
      await tapCall(tester);
      expect(chosen(tester), 'صوت أستاذ كريم');
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets(
      'a remembered voice the admin no longer offers gives way to the default',
      (tester) async {
        final entry = _Entry(
          permission: MicrophonePermission.granted,
          voices: three,
          remembered: 'ar-eg-retired',
        );
        entry.api.answer('voice.startCall', (_) => _started());
        await entry.openAiCenter(tester);
        await tapCall(tester);
        expect(chosen(tester), 'صوت ست هادي');
        await tester.pumpWidget(const SizedBox());
      },
    );

    testWidgets('closing the sheet starts no call and remembers nothing', (
      tester,
    ) async {
      final entry = _Entry(
        permission: MicrophonePermission.granted,
        voices: three,
      );
      entry.api.answer('voice.startCall', (_) => _started());
      await entry.openAiCenter(tester);
      await tapCall(tester);
      await tester.tap(find.byTooltip('اقفل'));
      await tester.pumpAndSettle();

      expect(find.text('اختار صوت سمارت'), findsNothing);
      expect(
        entry.api.calls.where((c) => c.path == 'voice.startCall'),
        isEmpty,
      );
      expect(entry.sockets.sockets, isEmpty);
      expect(entry.app.preferences.preferences.callVoice, isNull);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('one voice offered: no sheet, the call starts with it', (
      tester,
    ) async {
      final entry = _Entry(permission: MicrophonePermission.granted);
      Object? sent;
      entry.api.answer('voice.startCall', (input) {
        sent = input;
        return _started();
      });
      await entry.openAiCenter(tester);
      await tester.tap(find.byTooltip('مكالمة مباشرة'));
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pump(const Duration(milliseconds: 50));
      expect(find.text('اختار صوت سمارت'), findsNothing);
      expect(sent, {'client': 'android', 'voice': 'ar-eg-csagent-2'});
      // No choice was made, so none is remembered.
      expect(entry.app.preferences.preferences.callVoice, isNull);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('no voice offered: the call starts and the server picks', (
      tester,
    ) async {
      final entry = _Entry(
        permission: MicrophonePermission.granted,
        voices: const [],
      );
      Object? sent;
      entry.api.answer('voice.startCall', (input) {
        sent = input;
        return _started();
      });
      await entry.openAiCenter(tester);
      await tester.tap(find.byTooltip('مكالمة مباشرة'));
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pump(const Duration(milliseconds: 50));
      expect(sent, {'client': 'android'});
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
