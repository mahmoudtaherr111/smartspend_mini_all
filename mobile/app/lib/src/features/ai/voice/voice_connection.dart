import 'dart:async';
import 'dart:typed_data';

import 'package:clock/clock.dart';

import 'voice_protocol.dart';
import 'voice_socket.dart';

/// How a connection ended for good.
sealed class VoiceConnectionClose {
  const VoiceConnectionClose();
}

/// The call ended: the server's `ended` when it arrived, null when the user hung up without it.
final class VoiceConnectionEnded extends VoiceConnectionClose {
  const VoiceConnectionEnded(this.message);

  final VoiceEnded? message;
}

/// The server refused the call, or refused to carry on with it.
final class VoiceConnectionRefused extends VoiceConnectionClose {
  const VoiceConnectionRefused(this.error);

  final VoiceError error;
}

/// The network dropped and the call could not be reached again in time.
final class VoiceConnectionLost extends VoiceConnectionClose {
  const VoiceConnectionLost();
}

enum VoiceConnectionPhase { idle, connecting, live, reconnecting, closed }

/// What a [VoiceConnection] tells the call.
class VoiceConnectionEvents {
  const VoiceConnectionEvents({
    required this.onReady,
    required this.onMessage,
    required this.onAudio,
    required this.onReconnecting,
    required this.onClosed,
    this.onRoundTrip,
  });

  final void Function(VoiceReady message) onReady;

  /// Every server message except `ready` and `pong`.
  final void Function(VoiceServerMessage message) onMessage;
  final void Function(Uint8List pcm) onAudio;

  /// The line dropped; the connection is trying to reach the call again.
  final void Function() onReconnecting;
  final void Function(VoiceConnectionClose outcome) onClosed;
  final void Function(Duration roundTrip)? onRoundTrip;
}

/// The app's end of the call's socket. It opens the call with the ticket from `voice.startCall`, keeps the line
/// checked with a ping, and when the network drops it comes back within the time the server holds the call, with the
/// resume token of the latest `ready`: at once, then after 1, 2, 3 and 5 seconds, for 42 seconds in all. Only an
/// `ended` or `error` from the server, or the user hanging up, closes the call for good. A port of the web app's
/// `src/lib/voice/call-connection.ts`.
class VoiceConnection {
  VoiceConnection({
    required this.uri,
    required this.client,
    required this.events,
    this.language,
    this.socketFactory = IoVoiceSocket.connect,
    this.grace = const Duration(milliseconds: 42000),
    this.pingEvery = const Duration(seconds: 10),
    this.silenceLimit = const Duration(seconds: 25),
    this.attemptTimeout = const Duration(seconds: 15),
    this.endTimeout = const Duration(seconds: 4),
  });

  final Uri uri;

  /// `android` or `ios`.
  final String client;

  /// The interface language the call's messages and cards are written in (`ar` or `en`); the voice stays Egyptian.
  final String? language;
  final VoiceConnectionEvents events;
  final VoiceSocketFactory socketFactory;

  /// How long after a drop the call can still be reached; a little under the server's 45 seconds.
  final Duration grace;
  final Duration pingEvery;

  /// A line that has said nothing for this long is dead, even if the system has not noticed.
  final Duration silenceLimit;
  final Duration attemptTimeout;
  final Duration endTimeout;

  static const backoff = [
    Duration.zero,
    Duration(seconds: 1),
    Duration(seconds: 2),
    Duration(seconds: 3),
    Duration(seconds: 5),
  ];

  VoiceSocket? _socket;
  StreamSubscription<Object?>? _subscription;
  VoiceConnectionPhase _phase = VoiceConnectionPhase.idle;
  String? _callId;
  String? _resumeToken;
  String? _ticket;
  DateTime _openedAt = DateTime.fromMillisecondsSinceEpoch(0);
  bool _helloSent = false;
  DateTime? _droppedAt;
  int _attempt = 0;
  VoiceConnectionClose? _final;
  bool _ending = false;
  DateTime _lastHeard = DateTime.fromMillisecondsSinceEpoch(0);
  Timer? _pingTimer;
  Timer? _retryTimer;
  Timer? _attemptTimer;
  Timer? _endTimer;
  int _generation = 0;

  VoiceConnectionPhase get phase => _phase;
  String? get callId => _callId;

  /// Opens a new call with a ticket from `voice.startCall`.
  void open(String ticket) {
    if (_phase != VoiceConnectionPhase.idle) return;
    _ticket = ticket;
    _openedAt = clock.now();
    _phase = VoiceConnectionPhase.connecting;
    _connect();
  }

  String _hello() {
    final callId = _callId;
    final token = _resumeToken;
    if (callId != null && token != null) {
      return VoiceClientMessages.hello(
        client: client,
        language: language,
        resume: (callId: callId, token: token),
      );
    }
    return VoiceClientMessages.hello(
      client: client,
      language: language,
      ticket: _ticket,
    );
  }

  void _connect() {
    final generation = ++_generation;
    _helloSent = false;
    _armAttemptTimer(generation);
    socketFactory(uri).then(
      (socket) {
        if (generation != _generation ||
            _phase == VoiceConnectionPhase.closed) {
          unawaited(socket.close());
          return;
        }
        _socket = socket;
        _lastHeard = clock.now();
        _subscription = socket.incoming.listen(
          (data) => _onData(generation, data),
          onError: (Object _) => _onSocketDone(generation),
          onDone: () => _onSocketDone(generation),
          cancelOnError: true,
        );
        socket.sendText(_hello());
        _helloSent = true;
      },
      onError: (Object _) {
        if (generation == _generation) _onDrop();
      },
    );
  }

  /// A connection that makes no progress is abandoned; any message from the server counts as progress.
  void _armAttemptTimer(int generation) {
    _attemptTimer?.cancel();
    _attemptTimer = Timer(attemptTimeout, () {
      if (generation == _generation && _phase != VoiceConnectionPhase.live) {
        _abandon();
      }
    });
  }

  void _onSocketDone(int generation) {
    if (generation == _generation) _onDrop();
  }

  void _onData(int generation, Object? data) {
    if (generation != _generation) return;
    _lastHeard = clock.now();
    if (data is Uint8List) {
      if (_phase == VoiceConnectionPhase.live) events.onAudio(data);
      return;
    }
    if (data is List<int>) {
      if (_phase == VoiceConnectionPhase.live) {
        events.onAudio(Uint8List.fromList(data));
      }
      return;
    }
    if (data is! String) return;
    final message = parseVoiceServerMessage(data);
    if (message == null) return;
    if (_phase != VoiceConnectionPhase.live) _armAttemptTimer(generation);
    switch (message) {
      case VoiceReady():
        _attemptTimer?.cancel();
        _attemptTimer = null;
        _callId = message.callId;
        _resumeToken = message.resumeToken;
        _phase = VoiceConnectionPhase.live;
        _attempt = 0;
        _droppedAt = null;
        _startPing(generation);
        // Hung up while the server was still opening the call: end it now that it can hear us.
        if (_ending) {
          _sendEnd();
        } else {
          events.onReady(message);
        }
      case VoicePong():
        events.onRoundTrip?.call(
          Duration(
            milliseconds: clock.now().millisecondsSinceEpoch - message.t,
          ),
        );
      case VoiceEnded():
        // A call that failed to start says why in an `error` first; that stays the reason.
        if (_final is! VoiceConnectionRefused) {
          _final = VoiceConnectionEnded(message);
        }
        events.onMessage(message);
      case VoiceError():
        _final = VoiceConnectionRefused(message);
        events.onMessage(message);
      default:
        events.onMessage(message);
    }
  }

  void _startPing(int generation) {
    _pingTimer?.cancel();
    _pingTimer = Timer.periodic(pingEvery, (_) {
      if (generation != _generation) return;
      if (clock.now().difference(_lastHeard) > silenceLimit) {
        _abandon();
        return;
      }
      final socket = _socket;
      if (socket != null && socket.isOpen) {
        socket.sendText(
          VoiceClientMessages.ping(clock.now().millisecondsSinceEpoch),
        );
      }
    });
  }

  /// Drops a socket without waiting for the system to notice it is dead.
  void _abandon() {
    final socket = _socket;
    _generation += 1;
    _subscription?.cancel();
    _subscription = null;
    if (socket != null) unawaited(socket.close(4000));
    _onDrop();
  }

  void _clearTimers() {
    _pingTimer?.cancel();
    _retryTimer?.cancel();
    _attemptTimer?.cancel();
    _endTimer?.cancel();
    _pingTimer = _retryTimer = _attemptTimer = _endTimer = null;
  }

  void _onDrop() {
    _socket = null;
    _subscription?.cancel();
    _subscription = null;
    _pingTimer?.cancel();
    _attemptTimer?.cancel();
    _pingTimer = _attemptTimer = null;
    if (_phase == VoiceConnectionPhase.closed) return;
    final outcome = _final;
    if (outcome != null) return _finish(outcome);
    if (_ending) return _finish(const VoiceConnectionEnded(null));

    final now = clock.now();
    if (_callId == null || _resumeToken == null) {
      // Never reached the call. The ticket is still unused if the hello never left, so try again while it is fresh.
      if (!_helloSent &&
          now.difference(_openedAt) < const Duration(seconds: 45)) {
        final delay = backoff[_attempt.clamp(0, backoff.length - 1)];
        _attempt += 1;
        _retryTimer = Timer(delay, () {
          _retryTimer = null;
          _connect();
        });
        return;
      }
      return _finish(const VoiceConnectionLost());
    }

    if (_droppedAt == null) {
      _droppedAt = now;
      _phase = VoiceConnectionPhase.reconnecting;
      events.onReconnecting();
    }
    final left = _droppedAt!.add(grace).difference(now);
    if (left <= Duration.zero) return _finish(const VoiceConnectionLost());
    final delay = backoff[_attempt.clamp(0, backoff.length - 1)];
    _attempt += 1;
    _retryTimer = Timer(delay < left ? delay : left, () {
      _retryTimer = null;
      _connect();
    });
  }

  void _finish(VoiceConnectionClose outcome) {
    if (_phase == VoiceConnectionPhase.closed) return;
    _phase = VoiceConnectionPhase.closed;
    _clearTimers();
    events.onClosed(outcome);
  }

  /// The network came back or the app came to the front: try the call again now instead of waiting.
  void retryNow() {
    if (_phase != VoiceConnectionPhase.reconnecting || _socket != null) return;
    final timer = _retryTimer;
    if (timer == null) return;
    timer.cancel();
    _retryTimer = null;
    _connect();
  }

  /// Sends a text frame; false when the line is not live.
  bool sendText(String message) {
    final socket = _socket;
    if (_phase != VoiceConnectionPhase.live ||
        socket == null ||
        !socket.isOpen) {
      return false;
    }
    socket.sendText(message);
    return true;
  }

  /// One burst of 16 kHz PCM16. Dropped while the line is down.
  bool sendAudio(Uint8List pcm) {
    final socket = _socket;
    if (_phase != VoiceConnectionPhase.live ||
        socket == null ||
        !socket.isOpen) {
      return false;
    }
    socket.sendBinary(pcm);
    return true;
  }

  bool _sendEnd() {
    if (!sendText(VoiceClientMessages.end())) return false;
    _armEndTimer();
    return true;
  }

  void _armEndTimer() {
    final generation = _generation;
    _endTimer?.cancel();
    _endTimer = Timer(endTimeout, () {
      if (_socket != null && generation == _generation) {
        _abandon();
      } else {
        _finish(const VoiceConnectionEnded(null));
      }
    });
  }

  /// Hangs up: the server ends the call and answers with its summary, or the call closes without it.
  void end() {
    if (_phase == VoiceConnectionPhase.closed || _ending) return;
    _ending = true;
    if (_phase == VoiceConnectionPhase.connecting &&
        _helloSent &&
        _socket != null) {
      // The server is opening the call; it is ended the moment it is ready.
      _armEndTimer();
      return;
    }
    if (_sendEnd()) return;
    final socket = _socket;
    _socket = null;
    _generation += 1;
    _subscription?.cancel();
    _subscription = null;
    if (socket != null) unawaited(socket.close());
    _finish(const VoiceConnectionEnded(null));
  }

  /// Forgets the call without telling anyone (the screen went away).
  void dispose() {
    _phase = VoiceConnectionPhase.closed;
    _clearTimers();
    _generation += 1;
    final socket = _socket;
    _socket = null;
    _subscription?.cancel();
    _subscription = null;
    if (socket != null) unawaited(socket.close());
  }
}
