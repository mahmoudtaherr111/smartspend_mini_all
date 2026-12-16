import 'dart:convert';

/// The API's routes outside tRPC that the app calls (streamed answers). Their paths live here, never in a screen.
abstract final class ServerRoutes {
  /// The chat's answer as it is written: events `status`, `delta`, `block`, `notice`, then `done` or `error`
  /// (`api/services/agent/channels/chat-stream.ts`).
  static const chatStream = '/api/chat/stream';
}

/// One server-sent event: its name and its JSON data.
final class ServerEvent {
  const ServerEvent(this.event, this.data);

  final String event;
  final Object? data;

  @override
  String toString() => 'ServerEvent($event)';
}

/// Reads a `text/event-stream` body into events: lines of `event:` and `data:` up to a blank line. Data that is not
/// JSON arrives as text; comment lines and events with no data are skipped.
Stream<ServerEvent> parseServerEvents(Stream<List<int>> bytes) async* {
  var event = 'message';
  final data = StringBuffer();
  await for (final line
      in bytes.transform(utf8.decoder).transform(const LineSplitter())) {
    if (line.isEmpty) {
      if (data.isNotEmpty) {
        final text = data.toString();
        Object? decoded;
        try {
          decoded = jsonDecode(text);
        } on FormatException {
          decoded = text;
        }
        yield ServerEvent(event, decoded);
      }
      event = 'message';
      data.clear();
      continue;
    }
    if (line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      event = line.substring(6).trim();
    } else if (line.startsWith('data:')) {
      if (data.isNotEmpty) data.write('\n');
      data.write(line.substring(5).trimLeft());
    }
  }
  if (data.isNotEmpty) {
    Object? decoded;
    try {
      decoded = jsonDecode(data.toString());
    } on FormatException {
      decoded = data.toString();
    }
    yield ServerEvent(event, decoded);
  }
}
