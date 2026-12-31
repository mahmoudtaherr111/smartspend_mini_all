import 'dart:async';
import 'dart:ui';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/config/app_config.dart';
import 'package:smartspend_app/src/core/providers.dart';
import 'package:smartspend_app/src/features/ai/ai_providers.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_controller.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_state.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_protocol.dart';
import 'package:smartspend_app/src/features/auth/session_controller.dart';
import 'package:smartspend_app/src/features/ledger/ledger_models.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/features/ledger/offline/outbox.dart';
import 'package:smartspend_call_audio/smartspend_call_audio.dart';

import 'support/fake_call_audio.dart';
import 'support/fake_voice_socket.dart';

/// A session the test can end.
class _Session extends SessionController {
  @override
  SessionState build() => const SignedIn(null);

  void signOutNow() => state = const SignedOut();
}

const _notification = CallNotificationTexts(
  title: 'مكالمة مع لوجي',
  text: 'المكالمة شغالة',
  channelName: 'المكالمة',
  endLabel: 'إنهاء',
);

const _launch = VoiceCallLaunch(
  callId: 'vc_0123456789abcdef',
  ticket: 'tk_abcdefghijklmnopqrstuvwxyz',
  maxSeconds: 300,
  notification: _notification,
);

class _Call {
  _Call({FakeCallAudio? audio, List<Override> overrides = const []})
    : audio = audio ?? FakeCallAudio() {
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
        connectivityProvider.overrideWith((ref) => connectivity.stream),
        ...overrides,
      ],
    );
    // Keep the controller alive for the whole test, as the app's screens do.
    container.listen(voiceCallControllerProvider, (_, _) {});
  }

  final FakeCallAudio audio;
  final sockets = FakeVoiceSocketFactory();
  final connectivity = StreamController<bool>.broadcast();
  late final ProviderContainer container;

  VoiceCallController get controller =>
      container.read(voiceCallControllerProvider.notifier);
  VoiceCallState get state => container.read(voiceCallControllerProvider);
  FakeVoiceSocket get socket => sockets.last;

  /// Starts a call and gets it live.
  void goLive(FakeAsync async, {bool microphone = true, int maxSeconds = 300}) {
    unawaited(controller.start(_launch, microphoneAllowed: microphone));
    async.flushMicrotasks();
    socket.receive(readyMessage(maxSeconds: maxSeconds));
    async.flushMicrotasks();
  }

  void server(FakeAsync async, Map<String, Object?> message) {
    socket.receive(message);
    async.flushMicrotasks();
  }

  /// [count] frames of the microphone at [amplitude].
  void frames(FakeAsync async, int amplitude, int count) {
    for (var i = 0; i < count; i++) {
      audio.emitFrame(amplitude);
      async.flushMicrotasks();
    }
  }

  void dispose() {
    container.dispose();
    unawaited(connectivity.close());
  }
}

const _voice = 1850; // about -25 dBFS
const _quiet = 10; // about -70 dBFS

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'starts the audio and the socket, sends the ticket, and goes live on ready',
    () {
      fakeAsync((async) {
        final call = _Call();
        unawaited(call.controller.start(_launch, microphoneAllowed: true));
        async.flushMicrotasks();

        expect(call.state.status, VoiceCallStatus.connecting);
        expect(call.audio.running, isTrue);
        final config = call.audio.configs.single;
        expect(config.captureMicrophone, isTrue);
        expect(config.notificationTitle, 'مكالمة مع لوجي');
        expect(config.notificationEndLabel, 'إنهاء');
        expect(
          call.sockets.uris.single.toString(),
          'wss://api.example.com/api/voice/v2',
        );
        final hello = call.socket.sent.single;
        expect(hello['ticket'], 'tk_abcdefghijklmnopqrstuvwxyz');
        expect(hello['client'], 'android');

        call.server(
          async,
          readyMessage(callId: 'vc_server0123456789', maxSeconds: 240),
        );
        expect(call.state.status, VoiceCallStatus.listening);
        expect(call.state.callId, 'vc_server0123456789');
        expect(call.state.maxSeconds, 240);

        async.elapse(const Duration(seconds: 3));
        expect(call.state.durationSeconds, 3);
        call.dispose();
      });
    },
  );

  test('silence stays on the phone; speech goes up with its pre-roll and ends with speech_end', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      call.frames(async, _quiet, 60);
      expect(
        call.socket.sentBinary,
        isEmpty,
        reason: 'nothing is sent while nobody speaks',
      );

      call.frames(async, _voice, 3);
      expect(call.state.userSpeaking, isTrue);
      // The 300 ms before the speech go with its first frames: 15 frames of 640 bytes.
      expect(call.socket.sentBinary.first, hasLength(15 * 640));

      call.frames(async, _voice, 20);
      call.frames(async, _quiet, 40);
      expect(call.socket.sentOfType('speech_end'), hasLength(1));
      expect(call.state.userSpeaking, isFalse);
      expect(call.state.status, VoiceCallStatus.thinking);
      expect(
        call.socket.sentBinary.every((bytes) => bytes.length % 640 == 0),
        isTrue,
      );
      call.dispose();
    });
  });

  test('a muted microphone sends nothing, and muting mid-sentence ends it', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      call.frames(async, _quiet, 40);
      call.frames(async, _voice, 10);
      expect(call.state.userSpeaking, isTrue);

      call.controller.setMuted(true);
      async.flushMicrotasks();
      expect(call.audio.mutes, [true]);
      expect(call.socket.sentOfType('speech_end'), hasLength(1));

      final sent = call.socket.sentBinary.length;
      call.frames(async, _voice, 20);
      expect(
        call.socket.sentBinary,
        hasLength(sent),
        reason: 'muted: no audio leaves the phone',
      );

      call.controller.toggleMute();
      expect(call.state.muted, isFalse);
      call.dispose();
    });
  });

  test('the assistant\'s voice plays, `interrupted` empties it, and "listening" waits for the end of the reply', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      call.server(async, {'type': 'state', 'state': 'speaking'});
      call.socket.receiveAudio(Uint8List.fromList(List.filled(960, 1)));
      async.flushMicrotasks();
      expect(call.audio.played, hasLength(1));
      expect(call.state.status, VoiceCallStatus.speaking);

      // The server is done sending, but the phone is still playing: the screen keeps showing it speaking.
      call.server(async, {'type': 'state', 'state': 'listening'});
      expect(call.state.status, VoiceCallStatus.speaking);
      call.audio.emit(PlaybackDrainedEvent());
      async.flushMicrotasks();
      expect(call.state.status, VoiceCallStatus.listening);

      call.socket.receiveAudio(Uint8List(960));
      async.flushMicrotasks();
      call.server(async, {'type': 'interrupted'});
      expect(call.audio.flushes, 1);
      call.dispose();
    });
  });

  test('the safety net shows "listening" even if the phone never reports the end of playback', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      call.server(async, {'type': 'state', 'state': 'speaking'});
      call.socket.receiveAudio(Uint8List(960));
      async.flushMicrotasks();
      call.server(async, {'type': 'state', 'state': 'listening'});
      expect(call.state.status, VoiceCallStatus.speaking);
      async.elapse(const Duration(seconds: 5));
      expect(call.state.status, VoiceCallStatus.listening);
      call.dispose();
    });
  });

  test(
    'captions join the pieces of one turn, and a new turn starts a new caption',
    () {
      fakeAsync((async) {
        final call = _Call()..goLive(async);
        call.server(async, {
          'type': 'caption',
          'role': 'user',
          'text': 'صرفت ',
        });
        call.server(async, {'type': 'caption', 'role': 'user', 'text': 'كام؟'});
        expect(call.state.userCaption, 'صرفت كام؟');

        call.server(async, {
          'type': 'state',
          'state': 'thinking',
          'detail': 'records',
        });
        call.server(async, {
          'type': 'caption',
          'role': 'assistant',
          'text': 'صرفت ',
        });
        call.server(async, {
          'type': 'caption',
          'role': 'assistant',
          'text': '1,250',
        });
        expect(call.state.assistantCaption, 'صرفت 1,250');
        expect(call.state.waitDetail, VoiceWaitDetail.records);

        call.server(async, {'type': 'state', 'state': 'thinking'});
        call.server(async, {
          'type': 'caption',
          'role': 'assistant',
          'text': 'تاني',
        });
        expect(call.state.assistantCaption, 'تاني');
        call.dispose();
      });
    },
  );

  test('a state the app does not know changes nothing, and an unknown detail is kept as unknown', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      call.server(async, {'type': 'state', 'state': 'dreaming'});
      expect(call.state.status, VoiceCallStatus.listening);
      call.server(async, {
        'type': 'state',
        'state': 'thinking',
        'detail': 'brand_new',
      });
      expect(call.state.status, VoiceCallStatus.thinking);
      expect(call.state.waitDetail, VoiceWaitDetail.unknown);
      call.dispose();
    });
  });

  test('cards: a newer version of a card replaces it, and unknown kinds are skipped', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      Map<String, Object?> draft(String status) => {
        'type': 'card',
        'card': {
          'kind': 'draft',
          'draftId': 'draft_0123456789',
          'title': 'مصروف',
          'items': [
            {'label': 'قهوة', 'amount': 50},
          ],
          'status': status,
          'expiresAt': '2026-12-10T12:05:00.000Z',
        },
      };
      call.server(async, draft('pending'));
      call.server(async, {
        'type': 'card',
        'card': {'kind': 'chart', 'title': 'جديد'},
      });
      expect(call.state.cards, hasLength(1));

      call.server(async, draft('executed'));
      expect(call.state.cards, hasLength(1));
      expect(
        (call.state.cards.single.card as VoiceDraftCard).status,
        VoiceDraftStatus.executed,
      );
      call.dispose();
    });
  });

  test('what the call saves is read again when its card is done and when the call ends', () {
    fakeAsync((async) {
      var entries = 0;
      var calls = 0;
      final call = _Call(
        overrides: [
          recentEntriesProvider.overrideWith((ref) async {
            entries++;
            return const LedgerPage(entries: []);
          }),
          pastVoiceCallsProvider.overrideWith((ref) async {
            calls++;
            return const [];
          }),
        ],
      );
      call.container
        ..listen(recentEntriesProvider, (_, _) {})
        ..listen(pastVoiceCallsProvider, (_, _) {});
      call.goLive(async);
      Map<String, Object?> draft(String status) => {
        'type': 'card',
        'card': {
          'kind': 'draft',
          'draftId': 'draft_0123456789',
          'title': 'مصروف',
          'items': <Object?>[],
          'status': status,
          'expiresAt': '2026-12-10T12:05:00.000Z',
        },
      };
      call.server(async, draft('pending'));
      expect((entries, calls), (1, 1));
      call.server(async, draft('executed'));
      async.elapse(const Duration(milliseconds: 10));
      expect((entries, calls), (2, 1));

      call.server(async, {'type': 'ended', 'reason': 'user'});
      call.socket.drop();
      async.flushMicrotasks();
      expect(call.state.status, VoiceCallStatus.ended);
      async.elapse(const Duration(milliseconds: 10));
      expect((entries, calls), (3, 2));
      call.dispose();
    });
  });

  test('confirm and cancel go to the server once, and the card changes at once so a second tap does nothing', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      call.server(async, {
        'type': 'card',
        'card': {
          'kind': 'draft',
          'draftId': 'draft_0123456789',
          'title': 'مصروف',
          'items': <Object?>[],
          'status': 'pending',
          'expiresAt': '2026-12-10T12:05:00.000Z',
        },
      });

      call.controller.confirmDraft('draft_0123456789');
      call.controller.confirmDraft('draft_0123456789');
      call.controller.cancelDraft('draft_0123456789');
      expect(call.socket.sentOfType('confirm'), hasLength(1));
      expect(
        call.socket.sentOfType('confirm').single['draftId'],
        'draft_0123456789',
      );
      expect(
        call.socket.sentOfType('cancel'),
        isEmpty,
        reason: 'it is already being carried out',
      );
      expect(
        (call.state.cards.single.card as VoiceDraftCard).status,
        VoiceDraftStatus.executing,
      );
      call.dispose();
    });
  });

  test(
    'typing sends the text, empties the playback and shows the question',
    () {
      fakeAsync((async) {
        final call = _Call()..goLive(async);
        expect(call.controller.sendText('   '), isFalse);
        expect(call.controller.sendText('رصيدي كام؟'), isTrue);
        expect(call.socket.sentOfType('text').single['text'], 'رصيدي كام؟');
        expect(call.audio.flushes, 1);
        expect(call.state.userCaption, 'رصيدي كام؟');
        expect(call.state.status, VoiceCallStatus.thinking);

        call.controller.sendText('ا' * 900);
        expect(
          (call.socket.sentOfType('text').last['text']! as String).length,
          500,
        );
        call.dispose();
      });
    },
  );

  test('a refused microphone keeps the call going by text, with the assistant\'s voice', () {
    fakeAsync((async) {
      final call = _Call();
      call.goLive(async, microphone: false);
      expect(call.audio.configs.single.captureMicrophone, isFalse);
      expect(call.state.micAvailable, isFalse);
      expect(call.state.notice?.local, CallLocalNotice.microphoneDenied);
      expect(call.state.status, VoiceCallStatus.listening);

      expect(call.controller.sendText('ازيك'), isTrue);
      call.socket.receiveAudio(Uint8List(960));
      async.flushMicrotasks();
      expect(call.audio.played, hasLength(1));
      call.dispose();
    });
  });

  test('audio that cannot start does not end the call either', () {
    fakeAsync((async) {
      final audio = FakeCallAudio()..startError = StateError('microphone-busy');
      final call = _Call(audio: audio);
      call.goLive(async);
      expect(call.state.micAvailable, isFalse);
      expect(call.state.notice?.local, CallLocalNotice.audioUnavailable);
      expect(call.state.status, VoiceCallStatus.listening);
      expect(call.controller.sendText('مرحبا'), isTrue);
      call.dispose();
    });
  });

  test(
    'tells the server what its audio did, ten seconds in and when it ends',
    () {
      fakeAsync((async) {
        final call = _Call()..goLive(async);
        call.frames(async, _quiet, 20);
        async.elapse(const Duration(seconds: 10));
        final early = call.socket.sentOfType('audio_stats');
        expect(early, hasLength(1));
        final stats = early.single['stats'] as Map;
        expect(stats['at'], 'early');
        expect(stats['engineRunning'], isTrue);
        expect(stats['micFrames'], 20);
        call.controller.end();
        expect(call.socket.sentOfType('audio_stats'), hasLength(2));
        call.dispose();
      });
    },
  );

  test(
    'a phone whose audio cannot start tells the server why, with the code only',
    () {
      fakeAsync((async) {
        final audio = FakeCallAudio()
          ..startError = PlatformException(
            code: 'audio-start-failed',
            message: 'engine-start:com.apple.coreaudio.avfaudio:-10875',
          );
        final call = _Call(audio: audio);
        call.goLive(async);
        final issues = call.socket.sentOfType('audio_issue');
        expect(issues, hasLength(1));
        expect(
          issues.single['code'],
          'audio-start-failed:engine-start:com.apple.coreaudio.avfaudio:-10875',
        );
        call.dispose();
      });
    },
  );

  test('a dropped line shows reconnecting and comes back to listening on the resumed ready', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      call.frames(async, _quiet, 40);
      call.frames(async, _voice, 6);
      call.socket.drop();
      async.flushMicrotasks();
      expect(call.state.status, VoiceCallStatus.reconnecting);
      expect(call.state.notice?.local, CallLocalNotice.reconnecting);
      expect(call.state.userSpeaking, isFalse);
      expect(call.audio.flushes, 1);

      async.elapse(Duration.zero);
      async.flushMicrotasks();
      expect(call.sockets.sockets, hasLength(2));
      expect(call.socket.sent.single['resume'], isNotNull);
      call.server(
        async,
        readyMessage(resumed: true, token: 'tok_next0123456789'),
      );
      expect(call.state.status, VoiceCallStatus.listening);
      expect(call.state.notice, isNull);
      call.dispose();
    });
  });

  test(
    'the network coming back retries a call that is waiting to reconnect',
    () {
      fakeAsync((async) {
        final call = _Call()..goLive(async);
        call.sockets.failures = 3;
        call.socket.drop();
        async.flushMicrotasks();
        async.elapse(Duration.zero);
        async.flushMicrotasks();
        final attempts = call.sockets.uris.length;
        call.connectivity.add(true);
        async.flushMicrotasks();
        expect(call.sockets.uris.length, attempts + 1);
        call.dispose();
      });
    },
  );

  test('a time warning from the server shows its own words', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      call.server(async, {
        'type': 'notice',
        'kind': 'time_warning',
        'secondsLeft': 60,
        'message': 'فاضل دقيقة.',
      });
      expect(call.state.notice?.serverText, 'فاضل دقيقة.');
      expect(call.state.notice?.isTimeWarning, isTrue);
      async.elapse(const Duration(seconds: 13));
      expect(call.state.notice, isNull);
      call.dispose();
    });
  });

  test('hanging up ends the call with the server\'s summary and gives the audio back', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      call.controller.end();
      expect(call.socket.sentOfType('end'), hasLength(1));
      call.server(async, {
        'type': 'ended',
        'reason': 'user',
        'summary': {
          'done': ['اتسجّل مصروف'],
          'notDone': <Object?>[],
          'billedSeconds': 42,
        },
      });
      call.socket.drop();
      async.flushMicrotasks();

      expect(call.state.status, VoiceCallStatus.ended);
      expect(call.state.ending?.summary?.done, ['اتسجّل مصروف']);
      expect(call.state.ending?.reason, VoiceEndReason.user);
      expect(call.audio.running, isFalse);

      // Closing the end screen leaves no call behind.
      call.controller.reset();
      expect(call.state.status, VoiceCallStatus.idle);
      call.dispose();
    });
  });

  test('a call that ran out of time says why', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      call.server(async, {
        'type': 'ended',
        'reason': 'time_limit',
        'summary': null,
      });
      call.socket.drop();
      async.flushMicrotasks();
      expect(call.state.ending?.reason, VoiceEndReason.timeLimit);
      expect(call.state.ending?.summary, isNull);
      call.dispose();
    });
  });

  test('a call lost for good while live ends as lost', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      call.sockets.failures = 1000;
      call.socket.drop();
      async.flushMicrotasks();
      async.elapse(const Duration(seconds: 60));
      async.flushMicrotasks();
      expect(call.state.status, VoiceCallStatus.ended);
      expect(call.state.ending?.lost, isTrue);
      call.dispose();
    });
  });

  test('a call the server refuses before it is live fails with the server\'s message', () {
    fakeAsync((async) {
      final call = _Call();
      unawaited(call.controller.start(_launch, microphoneAllowed: true));
      async.flushMicrotasks();
      call.server(async, {
        'type': 'error',
        'code': 'provider_unavailable',
        'message': 'الخدمة مش متاحة دلوقتي.',
        'fallback': 'chat',
      });
      call.server(async, {
        'type': 'ended',
        'reason': 'provider',
        'summary': null,
      });
      call.socket.drop();
      async.flushMicrotasks();

      expect(call.state.failure?.serverMessage, 'الخدمة مش متاحة دلوقتي.');
      expect(call.state.failure?.fallbackToChat, isTrue);
      expect(call.state.isActive, isFalse);
      expect(call.audio.running, isFalse);
      call.dispose();
    });
  });

  test('hanging up before the call connected leaves nothing behind', () {
    fakeAsync((async) {
      final call = _Call();
      unawaited(call.controller.start(_launch, microphoneAllowed: true));
      async.flushMicrotasks();
      call.controller.end();
      call.server(async, readyMessage());
      call.socket.drop();
      async.elapse(const Duration(seconds: 5));
      async.flushMicrotasks();
      expect(call.state.status, VoiceCallStatus.idle);
      expect(call.audio.running, isFalse);
      call.dispose();
    });
  });

  test(
    'every call starts clean: no cards, captions or time from the one before',
    () {
      fakeAsync((async) {
        final call = _Call()..goLive(async);
        call.server(async, {
          'type': 'caption',
          'role': 'assistant',
          'text': 'أهلاً',
        });
        call.server(async, {
          'type': 'card',
          'card': {
            'kind': 'guide',
            'title': 'خطوات',
            'steps': ['أ'],
          },
        });
        async.elapse(const Duration(seconds: 5));
        call.controller.end();
        call.server(async, {
          'type': 'ended',
          'reason': 'user',
          'summary': null,
        });
        call.socket.drop();
        async.flushMicrotasks();
        call.controller.reset();

        call.goLive(async);
        expect(call.state.cards, isEmpty);
        expect(call.state.assistantCaption, isEmpty);
        expect(call.state.durationSeconds, 0);
        expect(call.state.ending, isNull);
        expect(call.sockets.sockets, hasLength(2));
        call.dispose();
      });
    },
  );

  test('signing out ends the call on the spot', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      (call.container.read(sessionProvider.notifier) as _Session).signOutNow();
      async.flushMicrotasks();
      expect(call.state.status, VoiceCallStatus.idle);
      expect(call.audio.running, isFalse);
      expect(call.socket.closedWith, isNotNull);
      call.dispose();
    });
  });

  test(
    'routes from the phone and the notification\'s end button reach the call',
    () {
      fakeAsync((async) {
        final call = _Call()..goLive(async);
        call.audio.emit(
          RouteChangedEvent(
            route: CallAudioRoute.bluetooth,
            available: [CallAudioRoute.speaker, CallAudioRoute.bluetooth],
          ),
        );
        async.flushMicrotasks();
        expect(call.state.route, CallAudioRoute.bluetooth);
        expect(call.state.availableRoutes, hasLength(2));

        call.controller.setRoute(CallAudioRoute.speaker);
        expect(call.audio.routes, [CallAudioRoute.speaker]);

        call.audio.emit(EndRequestedEvent());
        async.flushMicrotasks();
        expect(call.socket.sentOfType('end'), hasLength(1));
        call.dispose();
      });
    },
  );

  test('an interruption pauses the call, stops the clock and frames, and resumes when audio focus returns', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      async.elapse(const Duration(seconds: 2));
      expect(call.state.durationSeconds, 2);

      call.audio.emit(InterruptionEvent(began: true));
      async.flushMicrotasks();
      expect(call.state.status, VoiceCallStatus.paused);
      expect(call.state.isLive, isFalse);
      expect(call.state.notice?.local, CallLocalNotice.audioInterrupted);
      expect(call.socket.sentOfType('pause'), hasLength(1));

      // The paused state and notice stay past 8 s, the call clock pauses, and mic frames are dropped.
      final binaryBefore = call.socket.sentBinary.length;
      async.elapse(const Duration(seconds: 12));
      call.frames(async, _voice, 10);
      expect(call.state.durationSeconds, 2);
      expect(call.state.status, VoiceCallStatus.paused);
      expect(call.state.notice?.local, CallLocalNotice.audioInterrupted);
      expect(call.socket.sentBinary, hasLength(binaryBefore));

      // Returning to the app reclaims audio focus (e.g. after permanent loss on Android) and sends resume.
      call.controller.didChangeAppLifecycleState(AppLifecycleState.resumed);
      async.flushMicrotasks();
      expect(call.audio.resumeCalls, 1);
      expect(call.socket.sentOfType('resume'), hasLength(1));
      expect(call.state.notice, isNull);

      call.server(async, {'type': 'state', 'state': 'listening'});
      expect(call.state.status, VoiceCallStatus.listening);
      async.elapse(const Duration(seconds: 3));
      expect(call.state.durationSeconds, 5);
      call.dispose();
    });
  });

  test('staying unable to reclaim audio focus keeps the call paused', () {
    fakeAsync((async) {
      final audio = FakeCallAudio()..resumeSucceeds = false;
      final call = _Call(audio: audio)..goLive(async);
      call.audio.emit(InterruptionEvent(began: true));
      async.flushMicrotasks();
      expect(call.state.status, VoiceCallStatus.paused);

      call.controller.didChangeAppLifecycleState(AppLifecycleState.resumed);
      async.flushMicrotasks();
      expect(call.audio.resumeCalls, 1);
      expect(call.socket.sentOfType('resume'), isEmpty);
      expect(call.state.status, VoiceCallStatus.paused);
      call.dispose();
    });
  });

  test('going back minimises the call; it keeps running', () {
    fakeAsync((async) {
      final call = _Call()..goLive(async);
      call.controller.setMinimized(true);
      expect(call.state.minimized, isTrue);
      expect(call.state.isActive, isTrue);
      async.elapse(const Duration(seconds: 2));
      expect(call.state.durationSeconds, 2);
      call.dispose();
    });
  });
}
