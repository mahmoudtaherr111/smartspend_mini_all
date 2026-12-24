import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;

import 'api_exception.dart';
import 'procedure.dart';
import 'server_events.dart';

/// Reads the session token to send, or null when nobody is signed in.
typedef SessionTokenReader = FutureOr<String?> Function();

/// Reads this phone's stable installation id, sent as `x-installation-id` so session revocation ends pushes and capture on the same phone.
typedef InstallationIdReader = FutureOr<String?> Function();

/// Reads the interface language: `ar` or `en`.
typedef LanguageReader = String Function();

/// Told when the server refused the session token a call carried: it expired, was revoked, or its account is gone.
typedef SessionRejectedListener = void Function(ApiException error);

/// Told what a refused call ran into, when the server named it: a plan's limit, or a consent it needs.
typedef LimitListener = void Function(String limitKind);

/// Calls the SmartSpend tRPC API (`/api/trpc/*` in `api/boot.ts`) over plain HTTP and JSON.
///
/// The server has no transformer, so inputs and answers are ordinary JSON: a query without input is
/// `GET /api/trpc/<path>`, a query with input and any mutation are `POST /api/trpc/<path>` with the input as a JSON
/// body (via tRPC `allowMethodOverride`, keeping user-typed text out of URLs on proxies), and an answer is
/// `{"result": {"data": ...}}` or `{"error": {...}}`. The session token goes in `Authorization: Bearer`, which
/// `createContext` in `api/context.ts` reads before any cookie.
///
/// The client returns the decoded `data` as it is; each feature turns it into its own Dart types.
final class TrpcClient {
  TrpcClient({
    required this._baseUri,
    http.Client? httpClient,
    this._readSessionToken,
    this._readInstallationId,
    this._readLanguage,
    this._userAgent,
    this._onSessionRejected,
    this._onLimit,
    this.timeout = const Duration(seconds: 30),
  }) : _http = httpClient ?? http.Client();

  final Uri _baseUri;
  final http.Client _http;
  final SessionTokenReader? _readSessionToken;
  final InstallationIdReader? _readInstallationId;
  final LanguageReader? _readLanguage;
  final String? _userAgent;

  /// The interface language now, sent with every call as `x-app-language` so the server's messages, cards and answers
  /// come back in it (`contracts/app-language.ts`, decision 0088).
  String get language => _readLanguage?.call() ?? 'ar';

  /// Called before the error is thrown, only for a call that sent a token: a sign-in that fails with
  /// `UNAUTHORIZED` (a wrong password) sends none and ends no session.
  final SessionRejectedListener? _onSessionRejected;

  /// Called before a refusal that names what it ran into ([ApiException.limitKind]) is thrown.
  final LimitListener? _onLimit;

  /// How long a call may take before it fails with [ApiNetworkException].
  final Duration timeout;

  /// Runs a query and returns its data. Queries with input travel as POST with a JSON body so search terms and typed
  /// text never appear in proxy or server access logs.
  Future<Object?> query(ApiQuery procedure, {Object? input}) async {
    if (input == null) {
      return _send(procedure, http.Request('GET', _uriFor(procedure)));
    }
    final request = http.Request('POST', _uriFor(procedure));
    request.headers['content-type'] = 'application/json';
    request.body = jsonEncode(input);
    return _send(procedure, request);
  }

  /// Runs a mutation and returns its data. [timeout] is for one that takes the server longer than most.
  Future<Object?> mutate(
    ApiMutation procedure, {
    Object? input,
    Duration? timeout,
  }) async {
    final request = http.Request('POST', _uriFor(procedure));
    request.headers['content-type'] = 'application/json';
    if (input != null) request.body = jsonEncode(input);
    return _send(procedure, request, timeout: timeout);
  }

  /// Posts to one of the API's streamed routes (server-sent events), such as [ServerRoutes.chatStream], and yields
  /// each event as it arrives. Signed in like a procedure; an answer that is not a stream throws [ApiException],
  /// and a connection that drops throws [ApiNetworkException]. Only [firstByteTimeout] is waited for the answer to
  /// start: a long answer may stream for as long as the server writes it.
  Stream<ServerEvent> stream(
    String path, {
    Object? input,
    Duration firstByteTimeout = const Duration(seconds: 30),
  }) async* {
    final basePath = _baseUri.path.endsWith('/')
        ? _baseUri.path.substring(0, _baseUri.path.length - 1)
        : _baseUri.path;
    final request = http.Request(
      'POST',
      _baseUri.replace(path: '$basePath$path'),
    );
    request.headers['content-type'] = 'application/json';
    request.headers['accept'] = 'text/event-stream';
    final userAgent = _userAgent;
    if (userAgent != null) request.headers['user-agent'] = userAgent;
    final language = this.language;
    if (_readLanguage != null) request.headers['x-app-language'] = language;
    final rawInstallationId = _readInstallationId?.call();
    final installationId = rawInstallationId is Future<String?>
        ? await rawInstallationId
        : rawInstallationId;
    if (installationId != null && installationId.isNotEmpty) {
      request.headers['x-installation-id'] = installationId;
    }
    final token = await _readSessionToken?.call();
    if (token != null && token.isNotEmpty) {
      request.headers['authorization'] = 'Bearer $token';
    }
    if (input != null) request.body = jsonEncode(input);

    final http.StreamedResponse response;
    try {
      response = await _http.send(request).timeout(firstByteTimeout);
    } on Exception catch (error) {
      if (!_neverAnswered(error)) rethrow;
      throw ApiNetworkException(error, language: language);
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final body = _decode(await http.Response.fromStream(response));
      final error = _streamError(path, response.statusCode, body, language);
      if (error.isUnauthorized && token != null && token.isNotEmpty) {
        _onSessionRejected?.call(error);
      }
      if (error.limitKind case final kind?) _onLimit?.call(kind);
      throw error;
    }
    try {
      yield* parseServerEvents(response.stream);
    } on http.ClientException catch (error) {
      throw ApiNetworkException(error, language: language);
    }
  }

  /// Whether [error] means no answer arrived. A certificate the phone refuses (a cafe's login page, a wrong clock) comes
  /// as the platform's own [IOException], which the HTTP client does not wrap.
  static bool _neverAnswered(Exception error) =>
      error is TimeoutException ||
      error is http.ClientException ||
      error is IOException;

  static ApiException _streamError(
    String path,
    int status,
    Object? body,
    String language,
  ) {
    if (body case {'error': final Map<String, Object?> error}) {
      // The chat route names the code; the proxy's maintenance answer has tRPC's shape, a number with the name in data.
      final code = switch (error) {
        {'data': {'code': final String name}} => name,
        {'code': final String name} => name,
        _ => 'HTTP_$status',
      };
      return ApiException(
        code: code,
        httpStatus: status,
        message:
            _readable(error['message']) ??
            friendlyHttpMessage(status, language: language),
        path: path,
        limitKind: switch (error) {
          {'limitKind': final String kind} => kind,
          {'data': {'limitKind': final String kind}} => kind,
          _ => null,
        },
      );
    }
    return ApiException(
      code: 'HTTP_$status',
      httpStatus: status,
      message: friendlyHttpMessage(status, language: language),
      path: path,
    );
  }

  /// Closes the underlying HTTP client. The client cannot be used afterwards.
  void close() => _http.close();

  Uri _uriFor(ApiProcedure procedure, {Map<String, String>? queryParameters}) {
    final basePath = _baseUri.path.endsWith('/')
        ? _baseUri.path.substring(0, _baseUri.path.length - 1)
        : _baseUri.path;
    return _baseUri.replace(
      path: '$basePath/api/trpc/${procedure.path}',
      queryParameters: queryParameters,
    );
  }

  Future<Object?> _send(
    ApiProcedure procedure,
    http.Request request, {
    Duration? timeout,
  }) async {
    final wait = timeout ?? this.timeout;
    request.headers['accept'] = 'application/json';
    final userAgent = _userAgent;
    if (userAgent != null) request.headers['user-agent'] = userAgent;
    final language = this.language;
    if (_readLanguage != null) request.headers['x-app-language'] = language;
    final rawInstallationId = _readInstallationId?.call();
    final installationId = rawInstallationId is Future<String?>
        ? await rawInstallationId
        : rawInstallationId;
    if (installationId != null && installationId.isNotEmpty) {
      request.headers['x-installation-id'] = installationId;
    }
    final token = await _readSessionToken?.call();
    if (token != null && token.isNotEmpty) {
      request.headers['authorization'] = 'Bearer $token';
    }

    final http.Response response;
    try {
      final streamed = await _http.send(request).timeout(wait);
      response = await http.Response.fromStream(streamed).timeout(wait);
    } on Exception catch (error) {
      if (!_neverAnswered(error)) rethrow;
      throw ApiNetworkException(error, language: language);
    }

    final body = _decode(response);
    if (response.statusCode >= 200 && response.statusCode < 300) {
      if (body case {'result': final Map<String, Object?> result}) {
        return result['data'];
      }
      throw ApiException(
        code: 'MALFORMED_RESPONSE',
        httpStatus: response.statusCode,
        message: friendlyHttpMessage(500, language: language),
        path: procedure.path,
      );
    }
    final error = _errorFrom(procedure, response.statusCode, body, language);
    if (error.isUnauthorized && token != null && token.isNotEmpty) {
      _onSessionRejected?.call(error);
    }
    if (error.limitKind case final kind?) _onLimit?.call(kind);
    throw error;
  }

  static Object? _decode(http.Response response) {
    if (response.body.isEmpty) return null;
    try {
      return jsonDecode(utf8.decode(response.bodyBytes));
    } on FormatException {
      return null;
    }
  }

  /// The server's message when a person can read it. Input the server's validation refuses comes back as its list of
  /// issues in JSON, which must never reach the screen.
  static String? _readable(Object? message) {
    if (message is! String) return null;
    final text = message.trim();
    if (text.isEmpty || text.startsWith('[') || text.startsWith('{')) {
      return null;
    }
    return message;
  }

  static ApiException _errorFrom(
    ApiProcedure procedure,
    int status,
    Object? body,
    String language,
  ) {
    if (body case {'error': final Map<String, Object?> error}) {
      final data = error['data'];
      final details = data is Map<String, Object?>
          ? data
          : const <String, Object?>{};
      final message = error['message'];
      final retryAfterSeconds = details['retryAfterSeconds'];
      return ApiException(
        code: details['code'] as String? ?? 'HTTP_$status',
        httpStatus: details['httpStatus'] as int? ?? status,
        message:
            _readable(message) ??
            friendlyHttpMessage(status, language: language),
        path: details['path'] as String? ?? procedure.path,
        retryAfter: retryAfterSeconds is num
            ? Duration(milliseconds: (retryAfterSeconds * 1000).round())
            : null,
        limitKind: details['limitKind'] as String?,
      );
    }
    return ApiException(
      code: 'HTTP_$status',
      httpStatus: status,
      message: friendlyHttpMessage(status, language: language),
      path: procedure.path,
    );
  }
}
