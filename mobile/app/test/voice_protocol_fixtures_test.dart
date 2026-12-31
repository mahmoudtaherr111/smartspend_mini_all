// The call's messages as Dart reads and writes them, against one example of each (test/fixtures) and against the
// contract's own source (contracts/voice-protocol.ts): a message, state, detail, reason, error code or card kind
// added there that this app does not know fails here, instead of failing on a phone.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_protocol.dart';

Map<String, Object?> _fixture() {
  final text = File('test/fixtures/voice_protocol_messages.json')
      .readAsStringSync();
  return (jsonDecode(text) as Map).cast<String, Object?>();
}

List<Map<String, Object?>> _examples(
  Map<String, Object?> section,
  String type,
) => [
  for (final item in section[type]! as List)
    (item as Map).cast<String, Object?>(),
];

/// The contract's source, found by walking up from the test's folder.
String _contract() {
  var dir = Directory.current.absolute;
  while (true) {
    final file = File('${dir.path}/contracts/voice-protocol.ts');
    if (file.existsSync()) return file.readAsStringSync();
    final parent = dir.parent;
    if (parent.path == dir.path) {
      throw StateError(
        'contracts/voice-protocol.ts not found above ${Directory.current}',
      );
    }
    dir = parent;
  }
}

/// The string literals of `export type <name> =\n | "a" | "b";`.
Set<String> _union(String source, String name) {
  final match = RegExp('export type $name =([^;]*);').firstMatch(source);
  if (match == null) throw StateError('$name not found in the contract');
  return {
    for (final m in RegExp(r'"([a-z_]+)"').allMatches(match.group(1)!))
      m.group(1)!,
  };
}

/// The `type: "x"` of the members of a union of message objects.
Set<String> _messageTypes(String source, String name) {
  final start = source.indexOf('export type $name =');
  final end = source.indexOf(RegExp(r'\n(export |// ───)'), start + 10);
  final block = source.substring(start, end);
  return {
    for (final m in RegExp(r'type: "([a-z_]+)"').allMatches(block)) m.group(1)!,
  };
}

void main() {
  final fixture = _fixture();
  final server = (fixture['server']! as Map).cast<String, Object?>();
  final client = (fixture['client']! as Map).cast<String, Object?>();
  final contract = _contract();

  group('server messages', () {
    test(
      'every message the contract defines has a fixture and a Dart type',
      () {
        final types = _messageTypes(contract, 'VoiceServerMessage');
        // The server is dropping the call modes; the app ignores them if they still arrive.
        types.remove('mode');
        expect(
          server.keys.toSet(),
          types,
          reason: 'fixtures and contract list different server message types',
        );
      },
    );

    test('ready, with and without a resume', () {
      final [first, second] = _examples(server, 'ready');
      final a = parseVoiceServerMessage(jsonEncode(first)) as VoiceReady;
      expect(a.callId, startsWith('vc_'));
      expect(a.resumeToken, 'rt_abcdefghijklmnopqrstuvwxyz012345');
      expect(a.maxSeconds, 300);
      expect(a.resumed, isFalse);
      final b = parseVoiceServerMessage(jsonEncode(second)) as VoiceReady;
      expect(b.resumed, isTrue);
      expect(b.maxSeconds, 120);
    });

    test('state, with every wait detail the server may send', () {
      final states = [
        for (final example in _examples(server, 'state'))
          parseVoiceServerMessage(jsonEncode(example))! as VoiceStateMessage,
      ];
      expect(states.map((s) => s.state).toSet(), {
        VoiceServerState.connecting,
        VoiceServerState.listening,
        VoiceServerState.thinking,
        VoiceServerState.speaking,
        VoiceServerState.awaitingConfirmation,
        VoiceServerState.paused,
        VoiceServerState.reconnecting,
      });
      expect(states.map((s) => s.detail).whereType<VoiceWaitDetail>(), [
        VoiceWaitDetail.records,
        VoiceWaitDetail.analysis,
        VoiceWaitDetail.market,
        VoiceWaitDetail.search,
      ]);
    });

    test('captions come from the user or the assistant, and are `caption` not `transcript`', () {
      final [user, assistant] = [
        for (final example in _examples(server, 'caption'))
          parseVoiceServerMessage(jsonEncode(example))! as VoiceCaption,
      ];
      expect(user.fromUser, isTrue);
      expect(assistant.fromUser, isFalse);
      expect(assistant.text, contains('1,250'));
      expect(
        parseVoiceServerMessage('{"type":"transcript","text":"x"}'),
        isA<VoiceIgnored>(),
      );
    });

    test('cards: fact, draft (pending and settled), guide and price', () {
      final cards = [
        for (final example in _examples(server, 'card'))
          (parseVoiceServerMessage(jsonEncode(example))! as VoiceCardMessage)
              .card,
      ];
      final fact = cards[0] as VoiceFactCard;
      expect(fact.items.first.value, 1250.5);
      expect(fact.items.last.unit, '%');
      expect(fact.coverage, isNotNull);

      final pending = cards[1] as VoiceDraftCard;
      expect(pending.draftId, 'draft_0123456789');
      expect(pending.status, VoiceDraftStatus.pending);
      expect(pending.total, 120);
      expect(pending.items.last.detail, 'محل الفول');
      expect(pending.items.last.date, '2026-12-09');
      expect(pending.items.last.account, 'فودافون كاش');
      expect(pending.expiresAt, DateTime.utc(2026, 12, 10, 12, 5));

      final done = cards[2] as VoiceDraftCard;
      expect(done.status, VoiceDraftStatus.executed);
      expect(done.message, 'اتسجّلوا.');

      final guide = cards[3] as VoiceGuideCard;
      expect(guide.steps, hasLength(3));
      expect(guide.route, '/more/wallets');

      final price = cards[4] as VoicePriceCard;
      expect(price.value, 4310);
      expect(price.url, startsWith('https://'));
      expect(price.asOfTime, DateTime.utc(2026, 12, 10, 10));
    });

    test('every card kind of the contract is one Dart reads', () {
      final kinds = {
        for (final m in RegExp(
          r'export interface Voice\w+Card \{\s*kind: "(\w+)"',
        ).allMatches(contract))
          m.group(1)!,
      };
      final read = {
        for (final example in _examples(server, 'card'))
          ((example['card']! as Map)['kind']! as String),
      };
      expect(read, kinds);
    });

    test('interrupted, notice, ended, error and pong', () {
      expect(
        parseVoiceServerMessage(
          jsonEncode(_examples(server, 'interrupted').single),
        ),
        isA<VoiceInterrupted>(),
      );

      final notices = [
        for (final example in _examples(server, 'notice'))
          parseVoiceServerMessage(jsonEncode(example))! as VoiceNotice,
      ];
      expect(notices.map((n) => n.kind), [
        VoiceNoticeKind.timeWarning,
        VoiceNoticeKind.reconnecting,
        VoiceNoticeKind.degraded,
      ]);
      expect(notices.first.secondsLeft, 60);

      final [withSummary, withoutSummary] = [
        for (final example in _examples(server, 'ended'))
          parseVoiceServerMessage(jsonEncode(example))! as VoiceEnded,
      ];
      expect(withSummary.reason, VoiceEndReason.user);
      expect(withSummary.summary!.done, hasLength(1));
      expect(withSummary.summary!.billedSeconds, 95);
      expect(withoutSummary.reason, VoiceEndReason.network);
      expect(withoutSummary.summary, isNull);

      final [chat, ticket] = [
        for (final example in _examples(server, 'error'))
          parseVoiceServerMessage(jsonEncode(example))! as VoiceError,
      ];
      expect(chat.code, VoiceErrorCode.providerUnavailable);
      expect(chat.fallbackToChat, isTrue);
      expect(ticket.fallbackToChat, isFalse);

      expect(
        (parseVoiceServerMessage(jsonEncode(_examples(server, 'pong').single))!
                as VoicePong)
            .t,
        1765360000000,
      );
    });
  });

  group('what the contract may add later', () {
    test('every value of the contract unions is one the Dart enums know', () {
      void expectKnown(String name, Iterable<String> dart) {
        expect(
          dart.toSet().containsAll(_union(contract, name)),
          isTrue,
          reason: '$name has values the app does not know',
        );
      }

      expectKnown('VoiceCallState', VoiceServerState.values.map((v) => v.wire));
      expectKnown('VoiceWaitDetail', VoiceWaitDetail.values.map((v) => v.wire));
      expectKnown('VoiceEndReason', VoiceEndReason.values.map((v) => v.wire));
      expectKnown('VoiceErrorCode', VoiceErrorCode.values.map((v) => v.wire));
      final draftStatuses = RegExp(r'status:\s*((?:\s*\|?\s*"\w+")+)')
          .firstMatch(contract)!
          .group(1)!;
      for (final m in RegExp(r'"(\w+)"').allMatches(draftStatuses)) {
        expect(
          VoiceDraftStatus.parse(m.group(1)),
          isNot(VoiceDraftStatus.unknown),
          reason: m.group(1),
        );
      }
    });

    test('the wait details the server is adding are known', () {
      for (final code in ['analysis', 'market', 'search']) {
        expect(
          VoiceWaitDetail.parse(code),
          isNot(VoiceWaitDetail.unknown),
          reason: code,
        );
      }
    });

    test('unknown messages, states, details and card kinds degrade instead of failing', () {
      final examples = [
        for (final example in fixture['unknown']! as List)
          (example as Map).cast<String, Object?>(),
      ];
      expect(
        parseVoiceServerMessage(jsonEncode(examples[0])),
        isA<VoiceIgnored>(),
      );
      expect(
        parseVoiceServerMessage(jsonEncode(examples[1])),
        isA<VoiceIgnored>(),
      );
      expect(
        (parseVoiceServerMessage(jsonEncode(examples[2]))! as VoiceStateMessage)
            .state,
        VoiceServerState.unknown,
      );
      expect(VoiceWaitDetail.parse('brand_new'), VoiceWaitDetail.unknown);
      expect(VoiceWaitDetail.parse(null), isNull);
    });

    test('the removed mode messages are ignored', () {
      final removed = (fixture['removed']! as List)
          .cast<Map<String, Object?>>()
          .single;
      expect(parseVoiceServerMessage(jsonEncode(removed)), isA<VoiceIgnored>());
    });

    test('garbage is not a message', () {
      expect(parseVoiceServerMessage('not json'), isNull);
      expect(parseVoiceServerMessage('[1,2]'), isNull);
      expect(parseVoiceServerMessage('{"no":"type"}'), isNull);
    });
  });

  group('app messages', () {
    test('every message the contract lets the app send has a fixture', () {
      final types = _messageTypes(contract, 'VoiceClientMessage')
        ..remove('mode');
      expect(client.keys.toSet(), types);
    });

    test('what Dart writes is what the fixtures say', () {
      Map<String, Object?> decode(String text) =>
          (jsonDecode(text) as Map).cast<String, Object?>();
      final [ticketHello, resumeHello] = _examples(client, 'hello');
      expect(
        decode(
          VoiceClientMessages.hello(
            client: 'android',
            ticket: 'tk_abcdefghijklmnopqrstuvwxyz',
          ),
        ),
        ticketHello,
      );
      expect(
        decode(
          VoiceClientMessages.hello(
            client: 'ios',
            resume: (
              callId: 'vc_0123456789abcdef0123456789abcdef',
              token: 'rt_abcdefghijklmnopqrstuvwxyz012345',
            ),
          ),
        ),
        resumeHello,
      );
      expect(
        decode(VoiceClientMessages.speechEnd()),
        _examples(client, 'speech_end').single,
      );
      expect(
        decode(VoiceClientMessages.text('عايز أسجل مصروف')),
        _examples(client, 'text').single,
      );
      expect(
        decode(VoiceClientMessages.confirm('draft_0123456789')),
        _examples(client, 'confirm').single,
      );
      expect(
        decode(VoiceClientMessages.cancel('draft_0123456789')),
        _examples(client, 'cancel').single,
      );
      expect(
        decode(VoiceClientMessages.pause()),
        _examples(client, 'pause').single,
      );
      expect(
        decode(VoiceClientMessages.resume()),
        _examples(client, 'resume').single,
      );
      expect(
        decode(VoiceClientMessages.end()),
        _examples(client, 'end').single,
      );
      expect(
        decode(VoiceClientMessages.ping(1765360000000)),
        _examples(client, 'ping').single,
      );
      expect(
        decode(
          VoiceClientMessages.audioIssue(
            'audio-start-failed:engine-start:com.apple.coreaudio.avfaudio:-10875',
          ),
        ),
        _examples(client, 'audio_issue').single,
      );
      expect(
        decode(
          VoiceClientMessages.audioStats({
            'at': 'early',
            'engineRunning': true,
            'micFrames': 500,
            'played': 12,
            'route': 'speaker',
          }),
        ),
        _examples(client, 'audio_stats').single,
      );
    });

    test('the protocol version and the text limit match the contract', () {
      expect(
        contract,
        contains('VOICE_PROTOCOL_VERSION = $voiceProtocolVersion'),
      );
      expect(contract, contains('VOICE_TEXT_MAX_LENGTH = $voiceTextMaxLength'));
      expect(contract, contains('VOICE_SOCKET_PATH = "$voiceSocketPath"'));
      expect(
        contract,
        contains(
          'VOICE_RESUME_GRACE_MS = ${voiceResumeGrace.inMilliseconds.toString().replaceAllMapped(RegExp(r'(\d)(?=(\d{3})+$)'), (m) => '${m[1]}_')}',
        ),
      );
    });
  });
}
