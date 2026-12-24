import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:test/test.dart';

Stream<List<int>> chunks(String text, int size) async* {
  final bytes = utf8.encode(text);
  for (var i = 0; i < bytes.length; i += size) {
    yield bytes.sublist(i, i + size > bytes.length ? bytes.length : i + size);
  }
}

void main() {
  test('reads events split anywhere, Arabic included', () async {
    const body =
        'event: status\ndata: {"type":"status","status":"looking_up"}\n\n'
        ': ping\n\n'
        'event: delta\ndata: {"type":"delta","text":"صرفت "}\n\n'
        'event: done\ndata: {"conversationId":5}\n\n';
    final events = await parseServerEvents(chunks(body, 3)).toList();
    expect(events.map((e) => e.event), ['status', 'delta', 'done']);
    expect((events[1].data as Map)['text'], 'صرفت ');
    expect((events[2].data as Map)['conversationId'], 5);
  });

  test('streams a route with the session token, and throws the server error of a refused one', () async {
    late http.BaseRequest seen;
    final limits = <String>[];
    final client = TrpcClient(
      baseUri: Uri.parse('https://api.example.com'),
      readSessionToken: () => 'tok',
      onLimit: limits.add,
      httpClient: MockClient.streaming((request, _) async {
        seen = request;
        if ((request as http.Request).body.contains('refuse')) {
          return http.StreamedResponse(
            Stream.value(
              utf8.encode(
                '{"error":{"code":"TOO_MANY_REQUESTS","message":"وصلت حد النهارده.","limitKind":"daily_messages"}}',
              ),
            ),
            429,
          );
        }
        return http.StreamedResponse(
          chunks('event: delta\ndata: {"text":"تمام"}\n\n', 4),
          200,
        );
      }),
    );
    final events = await client
        .stream(ServerRoutes.chatStream, input: {'message': 'ازيك'})
        .toList();
    expect(seen.url.path, '/api/chat/stream');
    expect(seen.headers['authorization'], 'Bearer tok');
    expect(events.single.event, 'delta');

    await expectLater(
      client
          .stream(ServerRoutes.chatStream, input: {'message': 'refuse'})
          .toList(),
      throwsA(
        isA<ApiException>()
            .having((e) => e.code, 'code', 'TOO_MANY_REQUESTS')
            .having((e) => e.message, 'message', 'وصلت حد النهارده.')
            .having((e) => e.limitKind, 'limitKind', 'daily_messages'),
      ),
    );
    expect(limits, ['daily_messages']);
  });

  test('a streamed route shows what the proxy says while the server is being worked on', () async {
    // The body nginx really sends, out of its own configuration.
    final template = File(
      '../../../docker/nginx/templates/default.conf.template',
    ).readAsStringSync();
    final body = RegExp(r"return 503 '([^']+)';")
        .firstMatch(template)!
        .group(1)!
        .replaceFirst(r'$maintenance_message', 'السيرفر في صيانة دلوقتي.');
    final client = TrpcClient(
      baseUri: Uri.parse('https://api.example.com'),
      httpClient: MockClient.streaming(
        (request, _) async =>
            http.StreamedResponse(Stream.value(utf8.encode(body)), 503),
      ),
    );

    await expectLater(
      client.stream(ServerRoutes.chatStream, input: {'message': 'x'}).toList(),
      throwsA(
        isA<ApiException>()
            .having((e) => e.code, 'code', 'SERVICE_UNAVAILABLE')
            .having((e) => e.message, 'message', 'السيرفر في صيانة دلوقتي.'),
      ),
    );
  });
}
