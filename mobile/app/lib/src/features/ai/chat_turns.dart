import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../ledger/ledger_providers.dart';
import '../ledger/offline/outbox.dart';
import '../limits/limits_api.dart';
import '../privacy/ai_consent.dart';
import 'agent_blocks.dart';
import 'ai_api.dart';
import 'ai_models.dart';
import 'ai_providers.dart';
import 'assistant/assistant_providers.dart';

/// Why a chat message got no answer (AI-01). The text goes back into the composer in every case.
final class ChatSendFailure {
  const ChatSendFailure.empty()
    : kind = ChatSendFailureKind.empty,
      message = null;
  const ChatSendFailure.offline()
    : kind = ChatSendFailureKind.offline,
      message = null;
  const ChatSendFailure.dailyLimit()
    : kind = ChatSendFailureKind.dailyLimit,
      message = null;

  /// The server needs the person's yes to AI reading first.
  const ChatSendFailure.consent()
    : kind = ChatSendFailureKind.consent,
      message = null;

  /// The message before it is still being answered.
  const ChatSendFailure.busy()
    : kind = ChatSendFailureKind.busy,
      message = null;

  /// The message before it had reached the server after all, and its answer now shows: this one was not sent, because
  /// it may be the same thing in other words.
  const ChatSendFailure.earlierArrived()
    : kind = ChatSendFailureKind.earlierArrived,
      message = null;

  /// The server refused or failed; [message] is its text in the interface language, safe to show, when it gave one.
  const ChatSendFailure.server(this.message)
    : kind = ChatSendFailureKind.server;

  final ChatSendFailureKind kind;
  final String? message;
}

enum ChatSendFailureKind {
  empty,
  offline,
  dailyLimit,
  consent,
  busy,
  earlierArrived,
  server,
}

/// How long the app keeps asking for an answer whose connection dropped: the wait before each question.
final chatRecoveryWaitsProvider = Provider<List<Duration>>(
  (ref) => const [
    Duration(seconds: 1),
    Duration(seconds: 2),
    Duration(seconds: 4),
    Duration(seconds: 8),
    Duration(seconds: 15),
    Duration(seconds: 15),
    Duration(seconds: 15),
    Duration(seconds: 30),
    Duration(seconds: 30),
  ],
);

/// The key of a message with no answer yet, kept on the phone so that closing the app does not lose track of it. A key
/// and a conversation's number, never words.
typedef OpenTurn = ({String id, int? conversationId});

abstract interface class OpenTurnStore {
  Future<OpenTurn?> read();
  Future<void> write(OpenTurn? turn);
}

/// `chat_turn.json` in the app's private folder.
final class FileOpenTurnStore implements OpenTurnStore {
  Future<File> _file() async => File(
    '${(await getApplicationSupportDirectory()).path}'
    '${Platform.pathSeparator}chat_turn.json',
  );

  @override
  Future<OpenTurn?> read() async {
    try {
      final data = jsonDecode(await (await _file()).readAsString());
      if (data case {'id': final String id}) {
        return (
          id: id,
          conversationId: (data['conversationId'] as num?)?.toInt(),
        );
      }
    } on Object {
      // Nothing kept, or nowhere to keep it.
    }
    return null;
  }

  @override
  Future<void> write(OpenTurn? turn) async {
    try {
      final file = await _file();
      if (turn == null) {
        if (await file.exists()) await file.delete();
      } else {
        await file.writeAsString(
          jsonEncode({'id': turn.id, 'conversationId': turn.conversationId}),
        );
      }
    } on Object {
      // The answer is still found while the app stays open.
    }
  }
}

final openTurnStoreProvider = Provider<OpenTurnStore>(
  (ref) => FileOpenTurnStore(),
);

/// One message on its way to its answer. It belongs to the conversation it was sent in, wherever the person goes
/// meanwhile, and it is drawn only while that conversation is the open one.
final class ChatTurn {
  ChatTurn({
    required this.id,
    required this.text,
    required this.earlier,
    required this.question,
    required this.conversationId,
    required this.thread,
  });

  /// The message's key: the server answers it once, however often it is asked with this key.
  final String id;
  final String text;

  /// The thread as it was when the message was sent.
  final List<ChatMessage> earlier;
  final ChatMessage question;

  /// Null until the server opened a conversation for a first message.
  int? conversationId;

  /// Which opening of a thread it is drawn in ([ChatTurns.openThread]).
  int thread;

  /// The server has the message: from here on its answer exists or will, whatever happens to the connection.
  bool accepted = false;
  late ChatMessage answer = ChatMessage(
    id: question.id + 1,
    role: 'assistant',
    content: '',
    createdAt: question.createdAt,
    isPending: true,
    status: 'thinking',
  );

  List<ChatMessage> get messages => [...earlier, question, answer];
}

/// Sends the chat's messages, one at a time, and follows each to its answer.
///
/// A connection that drops or goes quiet does not end a message. What arrived stays on the screen while the server is
/// asked what became of it (`chat.turnStatus`): its answer takes the place of the unfinished one. Only when the server
/// says nothing was done do the words go back into the composer. The same words sent again carry the same key; other
/// words are not sent before the first message is settled, so an entry is never recorded a second time in other words.
class ChatTurns {
  ChatTurns(this._ref) {
    _ref.listen(connectivityProvider, (_, next) {
      if (next.asData?.value ?? false) unawaited(_resume());
    });
    unawaited(_pickUp());
  }

  final Ref _ref;

  /// The message being answered now.
  ChatTurn? running;

  /// A message with no known outcome: it was sent, and the server could not be asked since.
  ChatTurn? _unsettled;

  Future<void> _stored = Future.value();

  /// Counts the threads opened: an answer is drawn only in the opening it was asked in.
  int openThread = 0;

  AiApi get _api => _ref.read(aiApiProvider);

  bool _onScreen(ChatTurn turn) => turn.thread == openThread;

  /// Null when the message has its answer, or keeps waiting for it on the screen; otherwise why it was not sent or
  /// not answered, with its words back in the composer.
  Future<ChatSendFailure?> send(String text) async {
    final words = text.trim();
    if (words.isEmpty) return const ChatSendFailure.empty();
    if (running != null) return _keep(words, const ChatSendFailure.busy());
    if (!(_ref.read(connectivityProvider).asData?.value ?? true)) {
      return _keep(words, const ChatSendFailure.offline());
    }

    final conversationId = _ref.read(activeConversationIdProvider);
    final loose = _unsettled;
    // Never heard of by the server as far as anyone knows: the same words go out again under the same key.
    final again =
        loose != null &&
        !loose.accepted &&
        loose.text == words &&
        loose.conversationId == conversationId;
    if (loose != null && !again) {
      final blocked = await _settle(loose, conversationId);
      if (!_ref.mounted) return null;
      if (blocked != null) return _keep(words, blocked);
    }

    final now = DateTime.now();
    final turn = ChatTurn(
      id: again ? loose.id : _ref.read(ledgerApiProvider).newRequestId(),
      text: words,
      earlier: _ref.read(chatMessagesProvider).value ?? const [],
      question: ChatMessage(
        id: now.millisecondsSinceEpoch,
        role: 'user',
        content: words,
        createdAt: now,
      ),
      conversationId: conversationId,
      thread: openThread,
    );
    _ref.read(dailyLimitErrorProvider.notifier).clear();
    _ref.read(chatDraftProvider.notifier).clear();
    return _follow(turn, () => _ask(turn));
  }

  /// Runs [work] as the one message being answered.
  Future<ChatSendFailure?> _follow(
    ChatTurn turn,
    Future<ChatSendFailure?> Function() work,
  ) async {
    running = turn;
    _unsettled = turn;
    _draw(turn);
    _remember(turn);
    try {
      return await work();
    } finally {
      if (identical(running, turn)) running = null;
    }
  }

  Future<ChatSendFailure?> _ask(ChatTurn turn) async {
    try {
      if (await _answered(turn)) return null;
      if (!_ref.mounted) return null;
      // It ended, or went quiet, without the answer's end.
      return await _recover(turn);
    } on ApiException catch (error) {
      if (!_ref.mounted) return null;
      // «Still answering this message»: an earlier send of it got through. After the server took it, or failed on it,
      // only the server knows what it did.
      if (turn.accepted ||
          error.code == 'CONFLICT' ||
          error.httpStatus >= 500) {
        return _recover(turn, refusal: error);
      }
      _settled(turn);
      return _giveBack(turn, _failureOf(error));
    } on ApiNetworkException {
      return _ref.mounted ? await _recover(turn) : null;
    } on Object {
      if (!_ref.mounted) return null;
      return turn.accepted
          ? await _recover(turn)
          : _giveBack(turn, const ChatSendFailure.server(null));
    }
  }

  /// Sends the message and draws its answer as it arrives; true once the whole answer is here.
  Future<bool> _answered(ChatTurn turn) async {
    final streams =
        _ref.read(chatUsesAgentProvider).value ??
        await _ref.read(chatUsesAgentProvider.future).catchError((_) => false);
    if (!streams) {
      _finish(
        turn,
        await _api.sendMessage(
          message: turn.text,
          conversationId: turn.conversationId,
          clientTurnId: turn.id,
        ),
      );
      return true;
    }

    // A message asked again is written again from its first word.
    turn.answer = turn.answer.copyWith(
      content: '',
      agent: const AgentPayload(),
      isPending: true,
      status: 'thinking',
    );
    await for (final event in _api.streamMessage(
      message: turn.text,
      conversationId: turn.conversationId,
      clientTurnId: turn.id,
    )) {
      if (!_ref.mounted) return false;
      final data = event.data is Map
          ? event.data! as Map
          : const <String, Object?>{};
      switch (event.event) {
        case 'accepted':
          _accept(turn, (data['conversationId'] as num?)?.toInt());
        case 'status':
          final status = data['status'] as String?;
          if (status != null && status.isNotEmpty) {
            turn.accepted = true;
            turn.answer = turn.answer.copyWith(status: status);
            _draw(turn);
          }
        case 'delta':
          final delta = data['text'] as String? ?? '';
          if (delta.isNotEmpty) {
            turn.accepted = true;
            turn.answer = turn.answer.copyWith(
              content: '${turn.answer.content}$delta',
              clearStatus: true,
            );
            _draw(turn);
          }
        case 'block':
          turn.accepted = true;
          turn.answer = turn.answer.copyWith(
            agent: (turn.answer.agent ?? const AgentPayload()).withBlock(
              data['block'],
            ),
          );
          _draw(turn);
        case 'error':
          final code = (data['code'] as String?) ?? 'INTERNAL_SERVER_ERROR';
          throw ApiException(
            code: code,
            message: (data['message'] as String?) ?? '',
            httpStatus: code == 'TOO_MANY_REQUESTS' ? 429 : 500,
          );
        case 'done':
          _finish(turn, data);
          return true;
      }
    }
    return false;
  }

  /// The connection is gone: what arrived stays, and the server is asked for the rest until it answers.
  Future<ChatSendFailure?> _recover(
    ChatTurn turn, {
    ApiException? refusal,
  }) async {
    turn.answer = turn.answer.copyWith(isPending: true, status: 'checking');
    _draw(turn);
    // What a receipt already said is in the ledger, whatever comes next.
    if (turn.answer.agent?.receipts.isNotEmpty ?? false) {
      refreshLedgerViews(_ref);
    }
    var missing = 0;
    var asked = false;
    for (final wait in _ref.read(chatRecoveryWaitsProvider)) {
      await Future<void>.delayed(wait);
      if (!_ref.mounted) return null;
      final Map<Object?, Object?> found;
      try {
        found = await _api.turnStatus(
          clientTurnId: turn.id,
          conversationId: turn.conversationId,
        );
      } on ApiNetworkException {
        // Nothing ever came back and nothing can be asked: the words go back, and their key is kept for later.
        if (!turn.accepted) break;
        continue;
      } on ApiException {
        missing += 1;
        if (turn.accepted || missing < 2) continue;
        break;
      }
      if (!_ref.mounted) return null;
      switch (found['state']) {
        case 'done':
          _finish(turn, found['answer'] as Map? ?? const <String, Object?>{});
          return null;
        case 'running':
          turn.accepted = true;
        case 'stopped':
          turn.accepted = true;
          // Its server stopped in the middle. The same message with the same key is finished there from what was kept.
          if (asked) continue;
          asked = true;
          try {
            if (await _answered(turn)) return null;
          } on Object {
            // Asked about again below.
          }
          if (!_ref.mounted) return null;
          turn.answer = turn.answer.copyWith(
            isPending: true,
            status: 'checking',
          );
          _draw(turn);
        default:
          // Not there. A request still on its way may yet arrive, so it is believed the second time.
          missing += 1;
          if (missing < 2) continue;
          _settled(turn);
          return _giveBack(
            turn,
            refusal == null
                ? const ChatSendFailure.server(null)
                : _failureOf(refusal),
          );
      }
    }
    if (!turn.accepted) {
      return _giveBack(
        turn,
        refusal == null ? const ChatSendFailure.offline() : _failureOf(refusal),
      );
    }
    // Still out of reach. The message got there, so it stays, and is asked about again when the connection is back.
    turn.answer = turn.answer.copyWith(isPending: false, status: 'unfinished');
    _draw(turn);
    return null;
  }

  /// Settles the message before this one. Null when nothing stands in the way of sending.
  Future<ChatSendFailure?> _settle(ChatTurn loose, int? open) async {
    final Map<Object?, Object?> found;
    try {
      found = await _api.turnStatus(
        clientTurnId: loose.id,
        conversationId: loose.conversationId,
      );
    } on ApiNetworkException {
      return const ChatSendFailure.offline();
    } on ApiException {
      return const ChatSendFailure.server(null);
    }
    if (!_ref.mounted) return null;
    if (found['state'] == 'none') {
      _settled(loose);
      return null;
    }
    final here = loose.conversationId == open;
    if (here) {
      loose.thread = openThread;
      loose.accepted = true;
    }
    unawaited(_follow(loose, () => _recover(loose)));
    return here
        ? const ChatSendFailure.earlierArrived()
        : const ChatSendFailure.busy();
  }

  /// The connection is back: a message left without its answer is asked about again.
  Future<void> _resume() async {
    final loose = _unsettled;
    if (loose == null || running != null || !loose.accepted) return;
    await _follow(loose, () => _recover(loose));
  }

  /// The app was closed with a message still unanswered: its conversation is opened once the answer is there.
  Future<void> _pickUp() async {
    final kept = await _ref.read(openTurnStoreProvider).read();
    if (kept == null || !_ref.mounted || _unsettled != null) return;
    try {
      var found = const <Object?, Object?>{'state': 'running'};
      for (final wait in [
        Duration.zero,
        ..._ref.read(chatRecoveryWaitsProvider),
      ]) {
        await Future<void>.delayed(wait);
        if (!_ref.mounted || _unsettled != null) return;
        found = await _api.turnStatus(
          clientTurnId: kept.id,
          conversationId: kept.conversationId,
        );
        if (!_ref.mounted || _unsettled != null) return;
        if (found['state'] != 'running') break;
      }
      final answer = found['answer'];
      final conversationId =
          ((answer is Map ? answer['conversationId'] : null) as num?)
              ?.toInt() ??
          kept.conversationId;
      if (found['state'] == 'running') return;
      _store(null);
      if (found['state'] == 'none') return;
      if (answer is Map && answer['ledgerChanged'] == true) {
        refreshLedgerViews(_ref);
      }
      // Only over an empty new chat: a conversation the person has opened since is theirs.
      final empty = _ref.read(chatMessagesProvider).value?.isEmpty ?? false;
      if (conversationId != null &&
          empty &&
          running == null &&
          _ref.read(activeConversationIdProvider) == null) {
        _ref.read(activeConversationIdProvider.notifier).select(conversationId);
      }
    } on Object {
      // Asked again the next time the app opens.
    }
  }

  void _accept(ChatTurn turn, int? conversationId) {
    turn.accepted = true;
    if (conversationId == null || conversationId == turn.conversationId) return;
    turn.conversationId = conversationId;
    _remember(turn);
    _ref.read(chatMessagesProvider);
    if (_onScreen(turn)) {
      // The new conversation is the one on the screen: opening it draws this turn again.
      _ref.read(activeConversationIdProvider.notifier).select(conversationId);
    }
    _ref.invalidate(chatConversationsProvider);
  }

  void _finish(ChatTurn turn, Map<Object?, Object?> data) {
    // One message fewer is left of the plan.
    _ref.invalidate(planAllowancesProvider);
    _accept(turn, (data['conversationId'] as num?)?.toInt());
    final payload =
        AgentPayload.fromJson(data['agent'] ?? data['payload']) ??
        turn.answer.agent;
    AiActionDraft? actionDraft;
    AiClarification? clarification;
    if (data['structured'] case final Map<String, Object?> structured) {
      final actionData = chatActionData(structured);
      if (actionData != null) actionDraft = AiActionDraft.fromJson(actionData);
      if (structured['clarification'] case final Map<String, Object?> asked) {
        clarification = AiClarification.fromJson(asked);
      }
    }
    turn.answer = turn.answer.copyWith(
      id: (data['messageId'] as num?)?.toInt(),
      content: (data['response'] as String?) ?? turn.answer.content,
      agent: payload,
      actionDraft: actionDraft,
      clarification: clarification,
      isPending: false,
      clearStatus: true,
    );
    _settled(turn);
    if (data['ledgerChanged'] == true ||
        ((data['recordedExpenseIds'] as List?)?.isNotEmpty ?? false) ||
        (payload?.ledgerChanged ?? false) ||
        (payload?.recordedExpenseIds.isNotEmpty ?? false)) {
      refreshLedgerViews(_ref);
    }
    if (data['persona'] case final String persona) {
      // «عايز أكلم حازم» switched the assistant on the server; the chat's header and the next call follow.
      _ref.read(assistantChoiceProvider.notifier).answeredBy(persona);
    }
    _draw(turn);
    final conversationId = turn.conversationId;
    if (data['receiptsChanged'] == true &&
        conversationId != null &&
        _onScreen(turn)) {
      // It corrected or deleted an entry that a receipt further up shows. Asked once this message is out of the way.
      unawaited(
        Future.microtask(
          () => _ref
              .read(chatMessagesProvider.notifier)
              .loadConversation(conversationId, inPlace: true),
        ),
      );
    }
  }

  /// Nothing was done with it: the thread is as it was, and the words are in the composer.
  ChatSendFailure _giveBack(ChatTurn turn, ChatSendFailure failure) {
    final thread = _ref.read(chatMessagesProvider.notifier);
    if (_onScreen(turn)) thread.show(turn.earlier);
    return _keep(turn.text, failure);
  }

  ChatSendFailure _keep(String words, ChatSendFailure failure) {
    _ref.read(chatDraftProvider.notifier).set(words);
    return failure;
  }

  ChatSendFailure _failureOf(ApiException error) {
    if (error.limitKind == aiConsentLimitKind) {
      return const ChatSendFailure.consent();
    }
    if (error.code != 'TOO_MANY_REQUESTS') {
      return ChatSendFailure.server(error.message);
    }
    // Daily limit reached: the server's message with the way past it.
    _ref.read(dailyLimitErrorProvider.notifier).set(error.message);
    return const ChatSendFailure.dailyLimit();
  }

  void _settled(ChatTurn turn) {
    if (!identical(_unsettled, turn)) return;
    _unsettled = null;
    _store(null);
  }

  /// One write after another, so the last thing said about a message is the one kept.
  void _store(OpenTurn? turn) {
    final store = _ref.read(openTurnStoreProvider);
    _stored = _stored.then((_) => store.write(turn));
  }

  void _remember(ChatTurn turn) =>
      _store((id: turn.id, conversationId: turn.conversationId));

  void _draw(ChatTurn turn) {
    // Read first: a thread the person has just opened takes its place now, before asking which one is open.
    final thread = _ref.read(chatMessagesProvider.notifier);
    if (_onScreen(turn)) thread.show(turn.messages);
  }

  /// A thread was opened, [conversationId] or a new chat: the messages of a turn that belongs to it, or null.
  List<ChatMessage>? opened(int? conversationId) {
    openThread += 1;
    final turn = running ?? _unsettled;
    if (turn == null ||
        conversationId == null ||
        turn.conversationId != conversationId ||
        !turn.accepted) {
      return null;
    }
    turn.thread = openThread;
    // Left unfinished by a server out of reach: opening its conversation asks again.
    if (running == null) unawaited(Future.microtask(_resume));
    return turn.messages;
  }
}

final chatTurnsProvider = Provider<ChatTurns>(ChatTurns.new);
