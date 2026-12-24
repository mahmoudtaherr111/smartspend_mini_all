// A chat message belongs to its conversation and reaches its answer: whatever the person opens meanwhile, and whether
// the connection drops, goes quiet, or the app is closed before the answer came.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/src/internals.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_app/src/core/install_marker.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/core/providers.dart';
import 'package:smartspend_app/src/features/ai/agent_blocks.dart';
import 'package:smartspend_app/src/features/ai/ai_api.dart';
import 'package:smartspend_app/src/features/ai/ai_chat_view.dart';
import 'package:smartspend_app/src/features/ai/ai_models.dart';
import 'package:smartspend_app/src/features/ai/ai_providers.dart';
import 'package:smartspend_app/src/features/ai/chat_turns.dart';
import 'package:smartspend_app/src/features/privacy/ai_consent.dart';
import 'package:smartspend_app/src/l10n/app_localizations.dart';

import 'support/test_app.dart';

final class MemoryOpenTurnStore implements OpenTurnStore {
  MemoryOpenTurnStore([this.turn]);
  OpenTurn? turn;

  @override
  Future<OpenTurn?> read() async => turn;
  @override
  Future<void> write(OpenTurn? turn) async => this.turn = turn;
}

const _receipt = {
  'block': {
    'kind': 'receipt',
    'title': 'اتسجل',
    'items': [
      {'label': 'قهوة', 'amount': 45},
    ],
    'expenseIds': [1],
    'undoUntil': '2099-01-01T00:00:00Z',
  },
};
const _answer = {
  'conversationId': 5,
  'messageId': 7,
  'response': 'اتسجل: 45 جنيه قهوة.',
  'ledgerChanged': true,
  'recordedExpenseIds': [1],
  'agent': {
    'version': 1,
    'blocks': [
      {
        'kind': 'receipt',
        'title': 'اتسجل',
        'items': [
          {'label': 'قهوة', 'amount': 45},
        ],
        'expenseIds': [1],
      },
    ],
  },
};

/// The server: every sent message opens a stream the test writes to, and `chat.turnStatus` answers [status].
final class Server {
  final sent = <Map<String, Object?>>[];
  final streams = <StreamController<List<int>>>[];
  final loaded = <int>[];
  int asked = 0;
  Map<String, Object?> status = {'state': 'none'};
  bool down = false;

  /// What `chat.getConversation` answers in place of the two plain messages, and what `chat.undoReceipt` was sent.
  List<Object?>? messages;
  final undone = <Map<String, Object?>>[];

  /// The network is lost from the next question on.
  bool lost = false;

  void say(String event, Object data) => streams.last.add(
    utf8.encode('event: $event\ndata: ${jsonEncode(data)}\n\n'),
  );

  static http.StreamedResponse _json(Object? data) => http.StreamedResponse(
    Stream.value(
      utf8.encode(
        jsonEncode({
          'result': {'data': data},
        }),
      ),
    ),
    200,
    headers: {'content-type': 'application/json; charset=utf-8'},
  );

  late final client = MockClient.streaming((request, body) async {
    if (request.url.path.endsWith('privacy.aiConsent')) {
      return _json({'granted': true, 'textVersion': aiConsentTextVersion});
    }
    final text = utf8.decode(await body.toBytes());
    final path = request.url.path;
    if (down) throw http.ClientException('No internet', request.url);
    if (path.endsWith('/api/chat/stream')) {
      sent.add(jsonDecode(text) as Map<String, Object?>);
      if (lost) throw http.ClientException('Connection reset', request.url);
      streams.add(StreamController<List<int>>());
      return http.StreamedResponse(
        streams.last.stream,
        200,
        headers: {'content-type': 'text/event-stream'},
      );
    }
    if (path.endsWith('chat.turnStatus')) {
      if (lost) throw http.ClientException('No internet', request.url);
      asked += 1;
      return _json(status);
    }
    if (path.endsWith('chat.getConversation')) {
      final rawInput = request.method == 'GET'
          ? request.url.queryParameters['input']!
          : text;
      final input = jsonDecode(rawInput) as Map<String, Object?>;
      final id = input['conversationId'] as int;
      loaded.add(id);
      return _json({
        'messages':
            messages ??
            [
              {'id': id * 100, 'role': 'user', 'content': 'question of $id'},
              {
                'id': id * 100 + 1,
                'role': 'assistant',
                'content': 'answer of $id',
              },
            ],
      });
    }
    if (path.endsWith('chat.undoReceipt')) {
      undone.add(jsonDecode(text) as Map<String, Object?>);
      return _json({'ok': true, 'message': 'ok'});
    }
    if (path.endsWith('chat.getConversations')) return _json(const <Object?>[]);
    return _json(null);
  });
}

void main() {
  late Server server;
  late MemoryOpenTurnStore store;
  setUp(() {
    server = Server();
    store = MemoryOpenTurnStore();
  });

  List<Override> overrides() {
    final trpc = TrpcClient(
      baseUri: Uri.parse('http://localhost'),
      httpClient: server.client,
    );
    return [
      trpcClientProvider.overrideWithValue(trpc),
      aiApiProvider.overrideWithValue(AiApi(trpc)),
      preferencesStoreProvider.overrideWithValue(MemoryPreferencesStore()),
      installMarkerProvider.overrideWithValue(MemoryInstallMarker()),
      bankCaptureProvider.overrideWithValue(FakeBankCapture()),
      sessionStoreProvider.overrideWithValue(MemorySessionStore('test-token')),
      chatUsesAgentProvider.overrideWith((ref) async => true),
      openTurnStoreProvider.overrideWithValue(store),
      chatRecoveryWaitsProvider.overrideWithValue(
        List.filled(4, const Duration(milliseconds: 10)),
      ),
    ];
  }

  ProviderContainer app() {
    final container = ProviderContainer(overrides: overrides());
    addTearDown(container.dispose);
    container.listen(chatMessagesProvider, (_, _) {});
    return container;
  }

  Future<void> tick([int ms = 30]) =>
      Future<void>.delayed(Duration(milliseconds: ms));
  List<String> thread(ProviderContainer c) => [
    for (final message
        in c.read(chatMessagesProvider).value ?? const <ChatMessage>[])
      message.content,
  ];
  int receipts(ProviderContainer c) =>
      c.read(chatMessagesProvider).value?.last.agent?.receipts.length ?? 0;

  test(
    'an answer stays in its own conversation while another is open',
    () async {
      final c = app();
      c.read(activeConversationIdProvider.notifier).select(5);
      await tick();
      final sending = c
          .read(chatMessagesProvider.notifier)
          .sendMessage('my rent?');
      await tick();
      server.say('accepted', {'conversationId': 5});
      c.read(activeConversationIdProvider.notifier).select(9);
      await tick();
      final nine = ['question of 9', 'answer of 9'];
      expect(thread(c), nine);
      server.say('delta', {'text': 'You paid rent.'});
      await tick();
      expect(thread(c), nine);

      // Back to it while the answer is being written: it is all there, and goes on.
      c.read(activeConversationIdProvider.notifier).select(5);
      await tick();
      expect(thread(c), [
        'question of 5',
        'answer of 5',
        'my rent?',
        'You paid rent.',
      ]);
      c.read(activeConversationIdProvider.notifier).select(9);
      await tick();
      server.say('done', {
        'conversationId': 5,
        'messageId': 7,
        'response': 'You paid rent.',
      });
      await server.streams.last.close();
      expect(await sending, isNull);
      await tick();
      expect(c.read(activeConversationIdProvider), 9);
      expect(thread(c), nine);
    },
  );

  test('a new chat stays empty while the last one is answered', () async {
    final c = app();
    final sending = c
        .read(chatMessagesProvider.notifier)
        .sendMessage('my rent?');
    await tick();
    c.read(chatMessagesProvider.notifier).clearLocal();
    server.say('accepted', {'conversationId': 5});
    server.say('delta', {'text': 'You paid rent.'});
    await tick();
    expect(thread(c), isEmpty);
    server.say('done', {'conversationId': 5, 'response': 'You paid rent.'});
    await server.streams.last.close();
    await sending;
    expect(thread(c), isEmpty);
    expect(c.read(activeConversationIdProvider), isNull);
  });

  test('a dropped connection keeps the receipt and brings the rest', () async {
    final c = app();
    final sending = c
        .read(chatMessagesProvider.notifier)
        .sendMessage('دفعت 45 قهوة');
    await tick();
    server.say('accepted', {'conversationId': 5});
    server.say('block', _receipt);
    await tick();
    expect(receipts(c), 1);
    server.status = {'state': 'running'};
    await server.streams.last.close();
    await tick(15);
    expect(receipts(c), 1);
    expect(c.read(chatMessagesProvider).value!.last.status, 'checking');
    server.status = {'state': 'done', 'answer': _answer};
    expect(await sending, isNull);
    expect(thread(c), ['دفعت 45 قهوة', 'اتسجل: 45 جنيه قهوة.']);
    expect(receipts(c), 1);
    expect(c.read(chatDraftProvider), isEmpty);
    expect(c.read(activeConversationIdProvider), 5);
    expect(server.sent, hasLength(1));
    await tick();
    expect(store.turn, isNull);
  });

  test(
    'a message left unfinished is finished when its chat is opened',
    () async {
      final c = app();
      final sending = c
          .read(chatMessagesProvider.notifier)
          .sendMessage('دفعت 45 قهوة');
      await tick();
      server.say('accepted', {'conversationId': 5});
      server.say('block', _receipt);
      await tick();
      server.lost = true;
      await server.streams.last.close();
      expect(await sending, isNull);
      // The message got there, so it stays, its receipt with it, and nothing goes back into the composer.
      expect(receipts(c), 1);
      expect(c.read(chatMessagesProvider).value!.last.status, 'unfinished');
      expect(c.read(chatDraftProvider), isEmpty);
      expect(store.turn?.conversationId, 5);

      server.lost = false;
      server.status = {'state': 'done', 'answer': _answer};
      c.read(activeConversationIdProvider.notifier).select(9);
      await tick();
      c.read(activeConversationIdProvider.notifier).select(5);
      await tick(80);
      expect(thread(c), ['دفعت 45 قهوة', 'اتسجل: 45 جنيه قهوة.']);
      expect(server.sent, hasLength(1));
    },
  );

  test('other words are not sent before the lost message is settled', () async {
    final c = app();
    server.lost = true;
    final notifier = c.read(chatMessagesProvider.notifier);
    final failure = await notifier.sendMessage('I paid 45 for coffee');
    expect(failure?.kind, ChatSendFailureKind.offline);
    expect(thread(c), isEmpty);
    expect(c.read(chatDraftProvider), 'I paid 45 for coffee');

    // It had reached the server: its answer shows, and the edited words wait in the composer.
    server.lost = false;
    server.status = {'state': 'done', 'answer': _answer};
    final edited = await notifier.sendMessage('I paid 45 on coffee');
    expect(edited?.kind, ChatSendFailureKind.earlierArrived);
    expect(c.read(chatDraftProvider), 'I paid 45 on coffee');
    await tick();
    expect(thread(c), ['I paid 45 for coffee', 'اتسجل: 45 جنيه قهوة.']);
    expect(server.sent, hasLength(1));
  });

  test(
    'a lost message the server never had goes out again, words changed or not',
    () async {
      final c = app();
      final notifier = c.read(chatMessagesProvider.notifier);
      server.lost = true;
      await notifier.sendMessage('first words');
      await notifier.sendMessage('first words');
      expect(server.sent[1]['clientTurnId'], server.sent[0]['clientTurnId']);
      server.lost = false;
      final sending = notifier.sendMessage('second words');
      await tick();
      expect(server.sent, hasLength(3));
      expect(
        server.sent[2]['clientTurnId'],
        isNot(server.sent[0]['clientTurnId']),
      );
      server.say('done', _answer);
      await server.streams.last.close();
      expect(await sending, isNull);
    },
  );

  test(
    'a message whose server stopped is finished under the same key',
    () async {
      final c = app();
      final sending = c
          .read(chatMessagesProvider.notifier)
          .sendMessage('دفعت 45 قهوة');
      await tick();
      server.say('accepted', {'conversationId': 5});
      server.say('block', _receipt);
      await tick();
      server.status = {'state': 'stopped'};
      await server.streams.last.close();
      await tick();
      expect(server.sent, hasLength(2));
      expect(server.sent[1], server.sent[0]..['conversationId'] = 5);
      server.say('block', _receipt);
      server.say('done', _answer);
      await server.streams.last.close();
      expect(await sending, isNull);
      expect(receipts(c), 1);
    },
  );

  group('a card and its own undo', () {
    final recorded = _receipt['block']!;
    final deletion = {...recorded, 'title': 'اتمسح', 'deleted': true};
    final emptied = {
      ...recorded,
      'items': const <Object?>[],
      'expenseIds': const <Object?>[],
      'undone': true,
    };
    Map<String, Object?> message(int id, List<Object?> blocks) => {
      'id': id,
      'role': 'assistant',
      'content': 'answer $id',
      'agent': {'version': 1, 'blocks': blocks},
    };
    List<AgentReceipt> cards(ProviderContainer c) => [
      for (final message
          in c.read(chatMessagesProvider).value ?? const <ChatMessage>[])
        ...?message.agent?.receipts,
    ];

    Future<ProviderContainer> afterDeletion() async {
      final c = app();
      server.messages = [
        message(1, [recorded]),
      ];
      c.read(activeConversationIdProvider.notifier).select(5);
      await tick();
      expect(cards(c).single.canUndo(DateTime.now()), isTrue);
      final sending = c
          .read(chatMessagesProvider.notifier)
          .sendMessage('امسح القهوة');
      await tick();
      server.messages = [
        message(1, [emptied]),
        message(7, [deletion]),
      ];
      server.say('done', {
        'conversationId': 5,
        'messageId': 7,
        'response': 'اتمسحت.',
        'receiptsChanged': true,
        'agent': {
          'version': 1,
          'blocks': [deletion],
        },
      });
      await server.streams.last.close();
      await sending;
      await tick();
      return c;
    }

    test('a deletion updates the receipt above it', () async {
      final c = await afterDeletion();
      expect(cards(c).map((card) => (card.deleted, card.undone)), [
        (false, true),
        (true, false),
      ]);
      expect(cards(c).first.canUndo(DateTime.now()), isFalse);
    });

    test('undoing it asks for the entry back, and shows its line', () async {
      final c = await afterDeletion();
      server.messages = [
        message(1, [
          {
            ...recorded,
            'expenseIds': [2],
          },
        ]),
        message(7, [
          {...deletion, 'undone': true},
        ]),
      ];
      final notifier = c.read(chatMessagesProvider.notifier);
      await notifier.undoReceipt(cards(c).last);
      expect(server.undone.last, {
        'conversationId': 5,
        'expenseIds': [1],
        'deleted': true,
      });
      await tick();
      expect(cards(c).map((card) => (card.expenseIds.single, card.undone)), [
        (2, false),
        (1, true),
      ]);

      await notifier.undoReceipt(cards(c).first);
      expect(server.undone.last, {
        'conversationId': 5,
        'expenseIds': [2],
        'deleted': false,
      });
      expect(cards(c).map((card) => card.undone), [true, true]);
    });

    test('a thread that cannot be read again stays as it is', () async {
      final c = await afterDeletion();
      server.down = true;
      await c
          .read(chatMessagesProvider.notifier)
          .loadConversation(5, inPlace: true);
      expect(cards(c), hasLength(2));
    });
  });

  test('a refusal gives the words back and says why', () async {
    final c = app();
    final sending = c.read(chatMessagesProvider.notifier).sendMessage('hello');
    await tick();
    server.say('error', {'code': 'TOO_MANY_REQUESTS', 'message': 'enough'});
    expect((await sending)?.kind, ChatSendFailureKind.dailyLimit);
    expect(c.read(dailyLimitErrorProvider), 'enough');
    expect(thread(c), isEmpty);
    expect(c.read(chatDraftProvider), 'hello');
    expect(server.asked, 0);
  });

  test('the app closed before the answer opens on its conversation', () async {
    store.turn = (id: 'turn_closed_app_1', conversationId: null);
    server.status = {'state': 'done', 'answer': _answer};
    final c = app();
    c.read(chatMessagesProvider);
    await tick(80);
    expect(c.read(activeConversationIdProvider), 5);
    expect(thread(c), ['question of 5', 'answer of 5']);
    expect(store.turn, isNull);
    expect(server.sent, isEmpty);
  });

  group('on the screen', () {
    Widget screen() => ProviderScope(
      overrides: overrides(),
      child: MaterialApp(
        locale: const Locale('en'),
        supportedLocales: AppLocalizations.supportedLocales,
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        home: const Scaffold(body: AiChatView()),
      ),
    );

    testWidgets('the keyboard does not send while an answer is written', (
      tester,
    ) async {
      await tester.pumpWidget(screen());
      await tester.pump(const Duration(seconds: 1));
      Future<void> enter(String words) async {
        await tester.enterText(find.byType(TextField), words);
        await tester.testTextInput.receiveAction(TextInputAction.send);
        await tester.pump(const Duration(milliseconds: 50));
      }

      await enter('first question');
      server.say('delta', {'text': 'ANSWER ONE '});
      await tester.pump(const Duration(milliseconds: 50));
      await enter('second question');
      expect(server.sent, hasLength(1));
      expect(find.textContaining('ANSWER ONE'), findsOneWidget);
      expect(find.widgetWithText(TextField, 'second question'), findsOneWidget);
      expect(find.textContaining('still answering'), findsOneWidget);
      server.say('done', {'conversationId': 5, 'response': 'ANSWER ONE.'});
      await tester.pump(const Duration(milliseconds: 50));
      expect(find.textContaining('ANSWER ONE.'), findsOneWidget);
      await tester.pump(const Duration(seconds: 10));
    });

    testWidgets('a connection gone quiet is given up and the answer fetched', (
      tester,
    ) async {
      await tester.pumpWidget(screen());
      await tester.pump(const Duration(seconds: 1));
      await tester.enterText(find.byType(TextField), 'دفعت 45 قهوة');
      await tester.tap(find.byIcon(Icons.arrow_upward_rounded));
      await tester.pump(const Duration(milliseconds: 50));
      server.say('accepted', {'conversationId': 5});
      await tester.pump(const Duration(milliseconds: 50));
      server.status = {'state': 'done', 'answer': _answer};
      // The server's pings keep a slow answer alive.
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(seconds: 15));
        server.say('ping', const <String, Object?>{});
      }
      await tester.pump(const Duration(milliseconds: 50));
      expect(server.asked, 0);
      await tester.pump(const Duration(seconds: 46));
      for (var i = 0; i < 5; i++) {
        await tester.pump(const Duration(milliseconds: 50));
      }
      expect(server.asked, 1);
      expect(find.textContaining('اتسجل: 45'), findsOneWidget);
      expect(server.sent, hasLength(1));
      await tester.pump(const Duration(seconds: 10));
    });
  });
}
