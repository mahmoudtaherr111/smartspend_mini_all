import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:smartspend_app/src/features/ai/voice/voice_socket.dart';

/// A call socket for tests: it records what the app sends and says what the test makes the server say.
class FakeVoiceSocket implements VoiceSocket {
  final _incoming = StreamController<Object?>();
  final sentText = <String>[];
  final sentBinary = <Uint8List>[];
  bool open = true;
  int? closedWith;

  @override
  Stream<Object?> get incoming => _incoming.stream;

  @override
  bool get isOpen => open;

  @override
  void sendText(String message) => sentText.add(message);

  @override
  void sendBinary(Uint8List bytes) => sentBinary.add(bytes);

  /// What the app sent, decoded.
  List<Map<String, Object?>> get sent => [
    for (final text in sentText)
      (jsonDecode(text) as Map).cast<String, Object?>(),
  ];

  List<Map<String, Object?>> sentOfType(String type) => [
    for (final message in sent)
      if (message['type'] == type) message,
  ];

  /// The server says [message].
  void receive(Map<String, Object?> message) {
    if (!_incoming.isClosed) _incoming.add(jsonEncode(message));
  }

  /// The server sends audio.
  void receiveAudio(Uint8List bytes) {
    if (!_incoming.isClosed) _incoming.add(bytes);
  }

  /// The line drops: the stream ends, as a closed socket's does.
  void drop() {
    open = false;
    if (!_incoming.isClosed) unawaited(_incoming.close());
  }

  @override
  Future<void> close([int code = 1000]) async {
    open = false;
    closedWith = code;
    if (!_incoming.isClosed) unawaited(_incoming.close());
  }
}

/// Opens [FakeVoiceSocket]s in order and remembers them. [failures] connects fail first.
class FakeVoiceSocketFactory {
  final sockets = <FakeVoiceSocket>[];
  final uris = <Uri>[];
  int failures = 0;

  FakeVoiceSocket get last => sockets.last;

  Future<VoiceSocket> call(Uri uri) async {
    uris.add(uri);
    if (failures > 0) {
      failures -= 1;
      throw const SocketException('no route to host');
    }
    final socket = FakeVoiceSocket();
    sockets.add(socket);
    return socket;
  }
}

/// The server's `ready`.
Map<String, Object?> readyMessage({
  String callId = 'vc_0123456789abcdef',
  String token = 'tok_0123456789abcdef',
  bool resumed = false,
  int maxSeconds = 300,
}) => {
  'type': 'ready',
  'callId': callId,
  'resumeToken': token,
  'codec': 'pcm16',
  'maxSeconds': maxSeconds,
  'resumed': resumed,
};
