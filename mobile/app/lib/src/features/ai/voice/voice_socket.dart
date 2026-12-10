import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

/// The parts of a WebSocket the call uses. The call talks to this interface, so its tests answer it in Dart
/// (`test/support/fake_voice_socket.dart`) and production gives it a `dart:io` socket.
abstract interface class VoiceSocket {
  /// What the server sends: a `String` for a text frame, bytes for a binary one. Ends when the socket closes; an
  /// error means it broke.
  Stream<Object?> get incoming;

  void sendText(String message);

  void sendBinary(Uint8List bytes);

  /// True while frames can still be sent.
  bool get isOpen;

  Future<void> close([int code = 1000]);
}

/// Opens a socket to [uri]. Throws when it cannot connect.
typedef VoiceSocketFactory = Future<VoiceSocket> Function(Uri uri);

/// The real thing: a `dart:io` WebSocket.
class IoVoiceSocket implements VoiceSocket {
  IoVoiceSocket._(this._socket);

  final WebSocket _socket;

  static Future<VoiceSocket> connect(Uri uri) async {
    final socket = await WebSocket.connect(uri.toString())
        .timeout(const Duration(seconds: 15));
    return IoVoiceSocket._(socket);
  }

  @override
  Stream<Object?> get incoming => _socket.cast<Object?>();

  @override
  bool get isOpen => _socket.readyState == WebSocket.open;

  @override
  void sendText(String message) {
    if (isOpen) _socket.add(message);
  }

  @override
  void sendBinary(Uint8List bytes) {
    if (isOpen) _socket.add(bytes);
  }

  @override
  Future<void> close([int code = 1000]) async {
    try {
      await _socket.close(code);
    } on Object {
      // Already closed or broken: nothing left to close.
    }
  }
}
