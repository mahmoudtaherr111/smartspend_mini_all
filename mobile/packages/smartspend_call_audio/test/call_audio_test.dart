import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_call_audio/smartspend_call_audio.dart';
import 'package:smartspend_call_audio/src/call_audio_api.g.dart'
    show CallAudioHostApi, pigeonMethodCodec;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const prefix = 'dev.flutter.pigeon.smartspend_call_audio.CallAudioHostApi';
  const eventsChannelName =
      'dev.flutter.pigeon.smartspend_call_audio.CallAudioEventsApi.callEvents';
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  const codec = CallAudioHostApi.pigeonChannelCodec;

  final config = CallAudioConfig(
    captureMicrophone: true,
    startOnSpeaker: true,
    allowBluetooth: true,
    playbackCushionMillis: 200,
    notificationTitle: 'مكالمة سمارت',
    notificationText: 'المكالمة شغالة',
    notificationChannelName: 'المكالمة',
    notificationEndLabel: 'إنهاء',
  );

  /// Answers [method] on the native side with [reply], and records what Dart sent it.
  List<Object?> answer(String method, Object? reply) {
    final sent = <Object?>[];
    messenger.setMockMessageHandler('$prefix.$method', (message) async {
      sent.add(codec.decodeMessage(message));
      return codec.encodeMessage(<Object?>[reply]);
    });
    addTearDown(() => messenger.setMockMessageHandler('$prefix.$method', null));
    return sent;
  }

  test('capabilities() reads what the phone can do', () async {
    answer(
      'capabilities',
      CallAudioCapabilities(
        echoCancellation: true,
        noiseSuppression: true,
        automaticGain: false,
        keepsRunningInBackground: true,
        canChooseRoute: true,
        bluetoothNeedsPermission: true,
        platformVersion: 34,
      ),
    );

    final capabilities = await CallAudio().capabilities();

    expect(capabilities.echoCancellation, isTrue);
    expect(capabilities.automaticGain, isFalse);
    expect(capabilities.bluetoothNeedsPermission, isTrue);
    expect(capabilities.platformVersion, 34);
  });

  test('the microphone permission comes back as the plugin answers', () async {
    answer('microphonePermission', MicrophonePermission.notDetermined);
    answer('requestMicrophonePermission', MicrophonePermission.denied);

    expect(
      await CallAudio().microphonePermission(),
      MicrophonePermission.notDetermined,
    );
    expect(
      await CallAudio().requestMicrophonePermission(),
      MicrophonePermission.denied,
    );
  });

  test('start() sends the config, including the notification texts', () async {
    final sent = answer('start', null);

    await CallAudio().start(config);

    final received = (sent.single! as List<Object?>).single! as CallAudioConfig;
    expect(received.playbackCushionMillis, 200);
    expect(received.notificationEndLabel, 'إنهاء');
    expect(received.startOnSpeaker, isTrue);
  });

  test('a refused microphone surfaces as a PlatformException', () async {
    messenger.setMockMessageHandler('$prefix.start', (message) async {
      return codec.encodeMessage(<Object?>[
        'microphone-denied',
        'no microphone',
        null,
      ]);
    });
    addTearDown(() => messenger.setMockMessageHandler('$prefix.start', null));

    await expectLater(
      CallAudio().start(config),
      throwsA(
        isA<PlatformException>().having(
          (e) => e.code,
          'code',
          'microphone-denied',
        ),
      ),
    );
  });

  test(
    'play() carries the PCM bytes and mute and route their values',
    () async {
      final played = answer('play', null);
      final muted = answer('setMuted', null);
      final routed = answer('setRoute', null);
      answer('flushPlayback', null);

      final audio = CallAudio();
      await audio.play(Uint8List.fromList([1, 2, 3, 4]));
      await audio.setMuted(true);
      await audio.setRoute(CallAudioRoute.earpiece);
      await audio.flushPlayback();

      final resumed = answer('resumeAudio', true);
      expect(await audio.resumeAudio(), isTrue);
      expect(resumed, hasLength(1));

      expect((played.single! as List<Object?>).single, [1, 2, 3, 4]);
      expect((muted.single! as List<Object?>).single, true);
      expect((routed.single! as List<Object?>).single, CallAudioRoute.earpiece);
    },
  );

  test('events arrive typed: frames, route changes, interruptions', () async {
    final eventChannel = EventChannel(eventsChannelName, pigeonMethodCodec);
    messenger.setMockStreamHandler(
      eventChannel,
      MockStreamHandler.inline(
        onListen: (arguments, sink) {
          sink.success(MicFrameEvent(pcm16: Uint8List(640)));
          sink.success(
            RouteChangedEvent(
              route: CallAudioRoute.bluetooth,
              available: [CallAudioRoute.speaker, CallAudioRoute.bluetooth],
            ),
          );
          sink.success(InterruptionEvent(began: true));
          sink.success(PlaybackDrainedEvent());
          sink.endOfStream();
        },
      ),
    );
    addTearDown(() => messenger.setMockStreamHandler(eventChannel, null));

    final events = await CallAudio().events.toList();

    expect(events, hasLength(4));
    expect((events[0] as MicFrameEvent).pcm16, hasLength(640));
    final route = events[1] as RouteChangedEvent;
    expect(route.route, CallAudioRoute.bluetooth);
    expect(route.available, contains(CallAudioRoute.speaker));
    expect((events[2] as InterruptionEvent).began, isTrue);
    expect(events[3], isA<PlaybackDrainedEvent>());
  });
}
