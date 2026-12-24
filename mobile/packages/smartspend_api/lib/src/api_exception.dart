/// The server answered, but with an error instead of data.
///
/// [message] is written for the user in the interface language, by the server or, when the answer carried none, by
/// [friendlyHttpMessage]; it is safe to show as it is.
final class ApiException implements Exception {
  const ApiException({
    required this.code,
    required this.httpStatus,
    required this.message,
    this.path,
    this.retryAfter,
    this.limitKind,
  });

  /// The tRPC error code (`UNAUTHORIZED`, `BAD_REQUEST`, `TOO_MANY_REQUESTS`, ...), or `HTTP_<status>` when the
  /// answer was not a tRPC error, for example a proxy's error page.
  final String code;

  final int httpStatus;

  final String message;

  /// The procedure the server names in the error.
  final String? path;

  /// How long the server asks the client to wait, on rate limits.
  final Duration? retryAfter;

  /// Which plan or usage limit the server refused on (`voice_seconds`, `daily_recordings`, `monthly_recordings`,
  /// `recording_tokens`, `ai_tokens`, `feature_receipts`, ...), when present.
  final String? limitKind;

  /// The session is missing, expired or revoked: the user has to sign in again.
  bool get isUnauthorized => code == 'UNAUTHORIZED' || httpStatus == 401;

  @override
  String toString() => 'ApiException($code, $httpStatus, ${path ?? '-'})';
}

/// The request never got an answer: no network, a timeout, or a connection the server closed.
final class ApiNetworkException implements Exception {
  const ApiNetworkException(this.cause, {this.language = 'ar'});

  final Object cause;

  /// The interface language the call was made in: `ar` or `en`.
  final String language;

  /// What the user reads (docs/guides/writing-app-messages.md).
  String get message => language == 'en'
      ? "We can't reach the server. Check your internet connection and try again."
      : 'مش قادرين نوصل للسيرفر. اتأكد من النت وجرّب تاني.';

  @override
  String toString() => 'ApiNetworkException($cause)';
}

/// What the user reads for an HTTP status whose answer carried no message of its own, in the voice of
/// docs/guides/writing-app-messages.md and in the interface [language] (`ar` or `en`).
String friendlyHttpMessage(int status, {String language = 'ar'}) {
  if (language == 'en') {
    if (status == 401) return 'Your session has ended. Sign in again.';
    if (status == 403) return "You're not allowed to do this.";
    if (status == 429) {
      return 'Too many requests in a short time. Wait a moment and try again.';
    }
    if (status >= 500) return 'Something went wrong on our side. Try again.';
    return "We couldn't complete the request. Try again.";
  }
  if (status == 401) return 'الجلسة خلصت. سجّل دخولك تاني.';
  if (status == 403) return 'مش مسموحلك تعمل العملية دي.';
  if (status == 429) return 'طلبات كتير في وقت قصير. استنى لحظة وجرّب تاني.';
  if (status >= 500) return 'حصلت مشكلة عندنا. جرّب تاني.';
  return 'ماقدرناش نكمّل الطلب. جرّب تاني.';
}
