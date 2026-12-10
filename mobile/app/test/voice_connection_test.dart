import 'dart:typed_data';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_connection.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_protocol.dart';

import 'support/fake_voice_socket.dart';

class _Harness {
  _Harness() {
    connection = VoiceConnection(
      uri: Uri.parse('wss://api.example.com/api/voice/v2'),
      client: 'android',
      socketFactory: factory.call,
      events: VoiceConnectionEvents(
        onReady: ready.add,
        onMessage: messages.add,
        onAudio: audio.add,
        onReconnecting: () => reconnecting += 1,
        onClosed: closed.add,
        onRoundTrip: roundTrips.add,
      ),
    );
  }

  final factory = FakeVoiceSocketFactory();
  final ready = <VoiceReady>[];
  final messages = <VoiceServerMessage>[];
  final audio = <Uint8List>[];
  final closed = <VoiceConnectionClose>[];
  final roundTrips = <Duration>[];
  int reconnecting = 0;
  late final VoiceConnection connection;
}

void main() {
  test('opens with the ticket, goes live on ready and tells the app', () {
    fakeAsync((async) {
      final h = _Harness();
      h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
      async.flushMicrotasks();

      final hello = h.factory.last.sent.single;
      expect(hello['type'], 'hello');
      expect(hello['v'], 2);
      expect(hello['ticket'], 'tk_abcdefghijklmnopqrstuvwxyz');
      expect(hello['client'], 'android');
      expect(hello['codecs'], ['pcm16']);
      expect(hello.containsKey('resume'), isFalse);
      expect(h.connection.phase, VoiceConnectionPhase.connecting);

      h.factory.last.receive(readyMessage());
      async.flushMicrotasks();
      expect(h.connection.phase, VoiceConnectionPhase.live);
      expect(h.ready.single.callId, startsWith('vc_'));
      expect(h.connection.callId, h.ready.single.callId);
      h.connection.dispose();
    });
  });

  test(
    'audio only goes up while live, and server audio and messages come down',
    () {
      fakeAsync((async) {
        final h = _Harness();
        h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
        async.flushMicrotasks();
        expect(
          h.connection.sendAudio(Uint8List(640)),
          isFalse,
          reason: 'not live yet',
        );
        h.factory.last.receive(readyMessage());
        async.flushMicrotasks();

        expect(h.connection.sendAudio(Uint8List(640)), isTrue);
        expect(h.factory.last.sentBinary, hasLength(1));
        h.factory.last.receiveAudio(Uint8List.fromList([1, 2, 3, 4]));
        h.factory.last.receive({'type': 'state', 'state': 'speaking'});
        async.flushMicrotasks();
        expect(h.audio.single, [1, 2, 3, 4]);
        expect(h.messages.single, isA<VoiceStateMessage>());
        h.connection.dispose();
      });
    },
  );

  test('pings every 10 seconds and reads the round trip from the pong', () {
    fakeAsync((async) {
      final h = _Harness();
      h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
      async.flushMicrotasks();
      final socket = h.factory.last;
      socket.receive(readyMessage());
      async.flushMicrotasks();

      async.elapse(const Duration(seconds: 10));
      final ping = socket.sentOfType('ping').single;
      socket.receive({'type': 'pong', 't': ping['t']});
      async.flushMicrotasks();
      expect(h.roundTrips, hasLength(1));
      async.elapse(const Duration(seconds: 10));
      expect(socket.sentOfType('ping'), hasLength(2));
      h.connection.dispose();
    });
  });

  test('a dropped line is retried at once with the latest resume token', () {
    fakeAsync((async) {
      final h = _Harness();
      h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
      async.flushMicrotasks();
      h.factory.last.receive(readyMessage(token: 'tok_firstfirstfirst1'));
      async.flushMicrotasks();
      // A later `ready` (after an earlier resume) carries a newer token.
      h.factory.last.receive(
        readyMessage(token: 'tok_secondsecond222', resumed: true),
      );
      async.flushMicrotasks();

      h.factory.last.drop();
      async.flushMicrotasks();
      expect(h.reconnecting, 1);
      expect(h.connection.phase, VoiceConnectionPhase.reconnecting);

      async.elapse(Duration.zero);
      async.flushMicrotasks();
      expect(h.factory.sockets, hasLength(2));
      final hello = h.factory.last.sent.single;
      expect(
        hello.containsKey('ticket'),
        isFalse,
        reason: 'a ticket is single use',
      );
      expect(hello['resume'], {
        'callId': 'vc_0123456789abcdef',
        'token': 'tok_secondsecond222',
      });

      h.factory.last.receive(
        readyMessage(token: 'tok_thirdthird3333', resumed: true),
      );
      async.flushMicrotasks();
      expect(h.connection.phase, VoiceConnectionPhase.live);
      expect(h.ready, hasLength(3));
      h.connection.dispose();
    });
  });

  test('retries after 0, 1, 2, 3 and 5 seconds and gives up after 42', () {
    fakeAsync((async) {
      final h = _Harness();
      h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
      async.flushMicrotasks();
      h.factory.last.receive(readyMessage());
      async.flushMicrotasks();

      h.factory.failures = 1000;
      h.factory.last.drop();
      async.flushMicrotasks();

      var elapsed = Duration.zero;
      final attemptsAt = <int>[];
      var seen = h.factory.uris.length;
      while (h.closed.isEmpty && elapsed < const Duration(seconds: 60)) {
        async.elapse(const Duration(milliseconds: 250));
        elapsed += const Duration(milliseconds: 250);
        if (h.factory.uris.length != seen) {
          seen = h.factory.uris.length;
          attemptsAt.add(elapsed.inMilliseconds ~/ 1000);
        }
      }
      // The attempts after the first connection: 0 s, then 1, 2, 3, 5, 5, 5 ... seconds apart.
      expect(attemptsAt.take(5).toList(), [0, 1, 3, 6, 11]);
      expect(h.closed.single, isA<VoiceConnectionLost>());
      expect(elapsed.inSeconds, inInclusiveRange(41, 43));
      expect(h.connection.phase, VoiceConnectionPhase.closed);
    });
  });

  test('a line that says nothing for 25 seconds is dead, even if the socket looks open', () {
    fakeAsync((async) {
      final h = _Harness();
      h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
      async.flushMicrotasks();
      final first = h.factory.last;
      first.receive(readyMessage());
      async.flushMicrotasks();

      async.elapse(const Duration(seconds: 30));
      async.flushMicrotasks();
      expect(h.reconnecting, 1);
      expect(first.closedWith, 4000);
      expect(h.factory.sockets, hasLength(2));
      expect(h.factory.last.sent.single['resume'], isNotNull);
      h.connection.dispose();
    });
  });

  test('any message from the server keeps the line alive', () {
    fakeAsync((async) {
      final h = _Harness();
      h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
      async.flushMicrotasks();
      h.factory.last.receive(readyMessage());
      async.flushMicrotasks();
      for (var i = 0; i < 6; i++) {
        async.elapse(const Duration(seconds: 10));
        h.factory.last.receive({'type': 'pong', 't': 1});
        async.flushMicrotasks();
      }
      expect(h.reconnecting, 0);
      expect(h.factory.sockets, hasLength(1));
      h.connection.dispose();
    });
  });

  test(
    'retryNow reaches the call at once instead of waiting for the next retry',
    () {
      fakeAsync((async) {
        final h = _Harness();
        h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
        async.flushMicrotasks();
        h.factory.last.receive(readyMessage());
        async.flushMicrotasks();
        h.factory.failures = 2;
        h.factory.last.drop();
        async.flushMicrotasks();
        async.elapse(Duration.zero); // attempt 1 fails
        async.flushMicrotasks();
        expect(h.factory.uris, hasLength(2));
        // The next retry is 1 s away; the network coming back does not wait for it.
        h.connection.retryNow();
        async.flushMicrotasks();
        expect(h.factory.uris, hasLength(3));
        h.connection.dispose();
      });
    },
  );

  test('the server ending the call closes it with its summary', () {
    fakeAsync((async) {
      final h = _Harness();
      h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
      async.flushMicrotasks();
      h.factory.last.receive(readyMessage());
      async.flushMicrotasks();
      h.factory.last.receive({
        'type': 'ended',
        'reason': 'time_limit',
        'summary': {
          'done': ['a'],
          'notDone': <Object?>[],
          'billedSeconds': 12,
        },
      });
      async.flushMicrotasks();
      h.factory.last.drop();
      async.flushMicrotasks();

      final outcome = h.closed.single as VoiceConnectionEnded;
      expect(outcome.message!.reason, VoiceEndReason.timeLimit);
      expect(outcome.message!.summary!.billedSeconds, 12);
      expect(h.reconnecting, 0, reason: 'an ended call is not reconnected');
    });
  });

  test('an error from the server refuses the call and is not retried', () {
    fakeAsync((async) {
      final h = _Harness();
      h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
      async.flushMicrotasks();
      h.factory.last.receive({
        'type': 'error',
        'code': 'ticket',
        'message': 'التذكرة خلصت.',
      });
      h.factory.last.receive({
        'type': 'ended',
        'reason': 'server',
        'summary': null,
      });
      async.flushMicrotasks();
      h.factory.last.drop();
      async.flushMicrotasks();

      final outcome = h.closed.single as VoiceConnectionRefused;
      expect(outcome.error.code, VoiceErrorCode.ticket);
      expect(outcome.error.message, 'التذكرة خلصت.');
      expect(h.factory.sockets, hasLength(1));
    });
  });

  test('hanging up sends end, and the call closes when the server answers', () {
    fakeAsync((async) {
      final h = _Harness();
      h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
      async.flushMicrotasks();
      h.factory.last.receive(readyMessage());
      async.flushMicrotasks();

      h.connection.end();
      expect(h.factory.last.sentOfType('end'), hasLength(1));
      h.factory.last.receive({
        'type': 'ended',
        'reason': 'user',
        'summary': null,
      });
      async.flushMicrotasks();
      h.factory.last.drop();
      async.flushMicrotasks();
      expect(h.closed.single, isA<VoiceConnectionEnded>());
    });
  });

  test('hanging up on a server that never answers closes after 4 seconds', () {
    fakeAsync((async) {
      final h = _Harness();
      h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
      async.flushMicrotasks();
      h.factory.last.receive(readyMessage());
      async.flushMicrotasks();

      h.connection.end();
      async.elapse(const Duration(seconds: 5));
      async.flushMicrotasks();
      expect(h.closed.single, isA<VoiceConnectionEnded>());
      expect((h.closed.single as VoiceConnectionEnded).message, isNull);
      expect(h.reconnecting, 0);
    });
  });

  test(
    'hanging up while the call is still opening ends it the moment it is ready',
    () {
      fakeAsync((async) {
        final h = _Harness();
        h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
        async.flushMicrotasks();
        h.connection.end();
        expect(h.factory.last.sentOfType('end'), isEmpty);
        h.factory.last.receive(readyMessage());
        async.flushMicrotasks();
        expect(h.factory.last.sentOfType('end'), hasLength(1));
        expect(
          h.ready,
          isEmpty,
          reason: 'the app is not told about a call it hung up on',
        );
        h.connection.dispose();
      });
    },
  );

  test('a call that never reached the server is retried while its ticket is fresh, then lost', () {
    fakeAsync((async) {
      final h = _Harness();
      h.factory.failures = 1000;
      h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
      async.flushMicrotasks();
      async.elapse(const Duration(seconds: 60));
      async.flushMicrotasks();
      expect(h.factory.uris.length, greaterThan(3));
      expect(h.closed.single, isA<VoiceConnectionLost>());
      expect(h.ready, isEmpty);
    });
  });

  test(
    'frames the server sends that are not JSON or not known are skipped',
    () {
      fakeAsync((async) {
        final h = _Harness();
        h.connection.open('tk_abcdefghijklmnopqrstuvwxyz');
        async.flushMicrotasks();
        h.factory.last.receive(readyMessage());
        async.flushMicrotasks();
        h.factory.last.receive({'type': 'something_new'});
        h.factory.last.receive({
          'type': 'mode',
          'mode': 'ultra',
          'status': 'active',
        });
        async.flushMicrotasks();
        expect(h.messages.every((m) => m is VoiceIgnored), isTrue);
        expect(h.connection.phase, VoiceConnectionPhase.live);
        expect(h.messages, hasLength(2));
        h.connection.dispose();
      });
    },
  );
}
