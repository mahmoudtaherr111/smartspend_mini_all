import 'dart:convert';

import 'package:smartspend_api/smartspend_api.dart';

/// Normalizes Eastern and Western Arabic-Indic digits (U+0660..U+0669, U+06F0..U+06F9) to ASCII 0-9.
String normalizeArabicDigits(String input) {
  final buffer = StringBuffer();
  for (var i = 0; i < input.length; i++) {
    final unit = input.codeUnitAt(i);
    if (unit >= 0x0660 && unit <= 0x0669) {
      buffer.writeCharCode(unit - 0x0660 + 0x30);
    } else if (unit >= 0x06F0 && unit <= 0x06F9) {
      buffer.writeCharCode(unit - 0x06F0 + 0x30);
    } else {
      buffer.writeCharCode(unit);
    }
  }
  return buffer.toString();
}

/// The number as the server keeps it (`cleanPhoneNumber` in `api/local-auth-utils.ts`): Arabic digits made Latin,
/// spaces removed and the country code dropped, so `+20 100 123 4567` becomes `01001234567`.
String normalizePhoneNumber(String input) {
  final latin = normalizeArabicDigits(input);
  return latin.replaceAll(RegExp(r'\s'), '').replaceFirst(RegExp(r'^\+?2'), '');
}

/// Which table the account lives in on the server: `users` for Google, `local_users` for phone numbers (golden
/// rule 1 in the root `AGENTS.md`).
enum AccountKind { google, phone }

/// The kind of account a session token opens, as the server wrote in it (`userType`); null when it does not say. Only a
/// hint for which question to ask: the server decides whose session it is.
AccountKind? accountKindOf(String? token) {
  final parts = token?.split('.');
  if (parts == null || parts.length != 3) return null;
  try {
    final claims = jsonDecode(
      utf8.decode(base64Url.decode(base64Url.normalize(parts[1]))),
    );
    return switch (claims) {
      {'userType': 'oauth'} => AccountKind.google,
      {'userType': 'local'} => AccountKind.phone,
      _ => null,
    };
  } on FormatException {
    return null;
  }
}

/// The signed-in person, as `auth.me`, `localAuth.me` or a sign-in answer describe them.
final class AppUser {
  const AppUser({
    required this.id,
    required this.kind,
    required this.name,
    this.email,
    this.phone,
    this.avatarUrl,
    this.role = 'user',
    this.plan = 'free',
  });

  /// Reads a user object of the API; [kind] says which table it came from.
  factory AppUser.fromJson(Map<String, Object?> json, AccountKind kind) {
    String? text(String key) => switch (json[key]) {
      final String value when value.isNotEmpty => value,
      _ => null,
    };
    final id = json['id'];
    if (id is! int) {
      throw const FormatException('A user answer without a numeric id');
    }
    return AppUser(
      id: id,
      kind: kind,
      name: text('name') ?? '',
      email: text('email'),
      // An account whose number moved to its owner holds a placeholder there until a new number is added.
      phone: switch (text('phone')) {
        final String number when number.startsWith('0') => number,
        _ => null,
      },
      avatarUrl: text('avatar'),
      role: text('role') ?? 'user',
      plan: text('plan') ?? 'free',
    );
  }

  final int id;
  final AccountKind kind;
  final String name;
  final String? email;
  final String? phone;
  final String? avatarUrl;

  String? get avatar => avatarUrl;

  /// Admin or moderator access; not the subscription (golden rule 2).
  final String role;

  /// `free` or `pro`.
  final String plan;
}

/// A session the server opened: the token to keep and who it belongs to.
final class SignedInAnswer {
  const SignedInAnswer({required this.token, required this.user});

  final String token;
  final AppUser user;
}

/// A WhatsApp phone challenge (`localAuth.generateVerificationCode`): the server sent a code to the number's
/// WhatsApp; the ticket, once `localAuth.confirmVerificationCode` accepted that code, proves the number to
/// `localAuth.register`. The code itself reaches the person only through WhatsApp.
final class PhoneChallenge {
  const PhoneChallenge({
    required this.ticket,
    required this.expiresIn,
    required this.resendIn,
  });

  final String ticket;
  final Duration expiresIn;

  /// How long before another code may be asked for the same number.
  final Duration resendIn;
}

/// The sign-in procedures of `api/local-auth-router.ts` and `api/auth-router.ts`, with their answers read into
/// Dart types. Each answer shape is pinned by a test against a recorded answer (`test/auth_api_test.dart`).
final class AuthApi {
  const AuthApi(this._client);

  final TrpcClient _client;

  Future<SignedInAnswer> signInWithPhone({
    required String phone,
    required String password,
    String? turnstileToken,
  }) async {
    final data = await _client.mutate(
      Procedures.localAuth.login,
      input: {
        'phone': phone,
        'password': password,
        'turnstileToken': ?turnstileToken,
      },
    );
    return _signedIn(data, AccountKind.phone);
  }

  /// Creates a phone account. With WhatsApp verification on, [verificationTicket] must be the ticket of a
  /// challenge whose code was confirmed for this very number. [startNew] says the person was told the number has an
  /// account and answered that it is not theirs; without it the server answers `PRECONDITION_FAILED` for such a number.
  Future<SignedInAnswer> register({
    required String name,
    required String phone,
    required String password,
    String? verificationTicket,
    String? turnstileToken,
    bool startNew = false,
  }) async {
    final data = await _client.mutate(
      Procedures.localAuth.register,
      input: {
        'name': name,
        'phone': phone,
        'password': password,
        'verificationTicket': ?verificationTicket,
        'turnstileToken': ?turnstileToken,
        if (startNew) 'startNew': true,
      },
    );
    return _signedIn(data, AccountKind.phone);
  }

  /// Whether a new phone account must prove its number over WhatsApp first (`whatsapp_otp_enabled`).
  Future<bool> phoneVerificationRequired() async {
    final data = await _client.query(
      Procedures.localAuth.getVerificationSettings,
    );
    return data is Map<String, Object?> && data['enabled'] == true;
  }

  Future<PhoneChallenge> startPhoneChallenge({
    required String phone,
    String? turnstileToken,
    String? purpose,
  }) async {
    final data = await _client.mutate(
      Procedures.localAuth.generateVerificationCode,
      input: {
        'phone': phone,
        'turnstileToken': ?turnstileToken,
        'purpose': ?purpose,
      },
    );
    if (data case {
      'ticket': final String ticket,
      'expiresInSeconds': final num seconds,
      'resendInSeconds': final num resend,
    }) {
      return PhoneChallenge(
        ticket: ticket,
        expiresIn: Duration(seconds: seconds.round()),
        resendIn: Duration(seconds: resend.round()),
      );
    }
    throw _malformed(Procedures.localAuth.generateVerificationCode);
  }

  /// The six digits the person received on WhatsApp. A wrong, expired or exhausted code arrives as an
  /// [ApiException] with the server's message.
  Future<void> confirmPhoneCode({
    required String ticket,
    required String code,
  }) async {
    await _client.mutate(
      Procedures.localAuth.confirmVerificationCode,
      input: {'verificationTicket': ticket, 'code': code},
    );
  }

  /// Resets a forgotten password with a verified WhatsApp challenge ticket (AUTH-04).
  Future<SignedInAnswer> resetPassword({
    required String verificationTicket,
    required String newPassword,
  }) async {
    final data = await _client.mutate(
      Procedures.localAuth.resetPassword,
      input: {
        'verificationTicket': verificationTicket,
        'newPassword': newPassword,
      },
    );
    return _signedIn(data, AccountKind.phone);
  }

  /// Changes the password of a signed-in phone account after verifying [currentPassword].
  Future<void> changePassword({
    required String currentPassword,
    required String newPassword,
  }) async {
    await _client.mutate(
      Procedures.localAuth.changePassword,
      input: {'currentPassword': currentPassword, 'newPassword': newPassword},
    );
  }

  /// Exchanges the phone's Google sign-in for a session (`auth.signInWithGoogle`). [nonce] is the value made for
  /// this sign-in, whose hash Google put in [idToken].
  ///
  /// Null when the Google account opens nothing here yet: nothing was made, and the same token is sent again with
  /// [createNew] once the person says a new account is what they meant.
  Future<SignedInAnswer?> signInWithGoogle({
    required String idToken,
    required String nonce,
    bool createNew = false,
  }) async {
    final data = await _client.mutate(
      Procedures.auth.signInWithGoogle,
      input: {
        'idToken': idToken,
        'nonce': nonce,
        if (createNew) 'createNew': true,
      },
    );
    if (data case {'newAccount': true}) return null;
    return _signedIn(data, switch (data) {
      // A Google account added to a phone account opens the phone account.
      {'accountType': 'local'} => AccountKind.phone,
      _ => AccountKind.google,
    });
  }

  /// Adds the phone's Google account as a second way into the signed-in phone account.
  Future<void> linkGoogle({
    required String idToken,
    required String nonce,
    required String password,
  }) async {
    await _client.mutate(
      Procedures.auth.linkGoogle,
      input: {'idToken': idToken, 'nonce': nonce, 'password': password},
    );
  }

  Future<void> unlinkGoogle({required String password}) async {
    await _client.mutate(
      Procedures.auth.unlinkGoogle,
      input: {'password': password},
    );
  }

  /// Whether a Google account opens the signed-in phone account too.
  Future<bool> googleLinked() async {
    final data = await _client.query(Procedures.localAuth.me);
    return data is Map<String, Object?> && data['googleLinked'] == true;
  }

  /// Who the stored token belongs to, or null when the server resolves it to nobody. Both kinds are asked, as the
  /// web app does: each answers null for the other kind's session.
  /// One question when [token] says which kind of account it opens, else both.
  Future<AppUser?> me({String? token}) async {
    final kind = accountKindOf(token);
    final answers = await Future.wait<Object?>([
      if (kind == AccountKind.phone)
        Future.value()
      else
        _client.query(Procedures.auth.me),
      if (kind == AccountKind.google)
        Future.value()
      else
        _client.query(Procedures.localAuth.me),
    ]);
    if (answers[0] case final Map<String, Object?> google) {
      return AppUser.fromJson(google, AccountKind.google);
    }
    if (answers[1] case final Map<String, Object?> phone) {
      return AppUser.fromJson(phone, AccountKind.phone);
    }
    return null;
  }

  /// Ends this phone's session on the server; the other devices of the account stay signed in.
  ///
  /// `localAuth.logout` revokes whichever session the Bearer token names, Google or phone, and is public, so a token
  /// the server already dropped does not fail the sign-out.
  Future<void> signOut() async {
    await _client.mutate(Procedures.localAuth.logout);
  }

  SignedInAnswer _signedIn(Object? data, AccountKind kind) {
    if (data
        case {
          'token': final String token,
          'user': final Map<String, Object?> user,
        }
        when token.isNotEmpty) {
      return SignedInAnswer(token: token, user: AppUser.fromJson(user, kind));
    }
    throw _malformed(
      kind == AccountKind.google
          ? Procedures.auth.signInWithGoogle
          : Procedures.localAuth.login,
    );
  }

  ApiException _malformed(ApiProcedure procedure) => ApiException(
    code: 'MALFORMED_RESPONSE',
    httpStatus: 200,
    message: friendlyHttpMessage(500, language: _client.language),
    path: procedure.path,
  );
}
