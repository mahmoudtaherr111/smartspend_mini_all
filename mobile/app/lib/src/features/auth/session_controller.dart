import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/install_marker.dart';
import '../../core/preferences.dart';
import '../../core/providers.dart';
import '../capture/capture_controller.dart';
import '../capture/shared_text_receiver.dart';
import '../ledger/ledger_providers.dart';
import '../ledger/offline/removals.dart';
import '../ledger/voice/voice_providers.dart';
import '../lock/app_lock.dart';
import '../notifications/push_notification_service.dart';
import 'auth_api.dart';
import 'google_identity.dart';

/// Whether someone is signed in on this phone. The router reads it to guard the tabs.
sealed class SessionState {
  const SessionState();
}

/// The app has just started and is reading the stored token.
final class SessionRestoring extends SessionState {
  const SessionRestoring();
}

final class SignedOut extends SessionState {
  const SignedOut({this.expired = false, this.accountDeleted = false});

  /// The server refused the stored token: the sign-in screen says the session ended.
  final bool expired;

  /// The person deleted the account: the sign-in screen says it is gone.
  final bool accountDeleted;
}

final class SignedIn extends SessionState {
  const SignedIn(this.user);

  /// Who is signed in; null until the server has answered, for example when the app opens without a network.
  final AppUser? user;
}

/// The account as the phone writes it beside what it keeps for one person ("phone:42"). Ids repeat between Google and
/// phone users, so the kind is part of it (golden rule 1).
String accountKeyOf(AppUser user) => '${user.kind.name}:${user.id}';

/// What the session is when this scope of providers starts: read from the phone at launch, or handed over by
/// `AccountScope` when the scope before it ended.
final initialSessionProvider = Provider<SessionState>(
  (ref) => const SessionRestoring(),
);

final authApiProvider = Provider<AuthApi>(
  (ref) => AuthApi(ref.watch(trpcClientProvider)),
);

final sessionProvider = NotifierProvider<SessionController, SessionState>(
  SessionController.new,
);

/// Keeps the session token in `SessionStore` and the signed-in user in memory.
///
/// The server is the judge of a token: the app opens on a stored token at once, even offline, and ends the
/// session only when the server resolves the token to nobody (`auth.me` and `localAuth.me` both answer null) or
/// refuses it on a call (`TrpcClient`'s `onSessionRejected`).
class SessionController extends Notifier<SessionState> {
  /// Signing out is under way: a call the server refuses meanwhile must not end the session half-way through
  /// forgetting what the account left on this phone.
  bool _signingOut = false;

  @override
  SessionState build() {
    final session = ref.read(initialSessionProvider);
    switch (session) {
      case SessionRestoring():
        unawaited(_restore());
      case SignedIn():
        unawaited(Future.microtask(refresh));
      case SignedOut():
    }
    return session;
  }

  Future<void> _restore() async {
    // iOS keeps the Keychain through deleting the app: a reinstalled app starts signed out, without the previous
    // session or the capture token. Signed out, `AppLock` removes its record and keys too. The mark is written after.
    final marker = ref.read(installMarkerProvider);
    if (await marker.isFirstStart()) {
      try {
        await ref.read(sessionStoreProvider).clear();
      } on Object {
        // Nothing stored, or nothing readable: either way there is no session to open.
      }
      try {
        await ref.read(bankCaptureProvider).disconnect();
      } on Object {
        // A phone without the native side has nothing to forget.
      }
      await marker.markStarted();
      state = const SignedOut();
      return;
    }
    await marker.markStarted();

    final String? token;
    try {
      token = await ref.read(sessionStoreProvider).readToken();
    } on Object {
      state = const SignedOut();
      return;
    }
    if (token == null || token.isEmpty) {
      state = const SignedOut();
      return;
    }
    state = const SignedIn(null);
    await refresh();
  }

  /// Asks the server who the stored token belongs to. Without an answer the session stays as it is.
  Future<void> refresh() async {
    if (!ref.mounted || state is! SignedIn) return;
    final AppUser? user;
    try {
      final token = await ref
          .read(sessionStoreProvider)
          .readToken()
          .onError((_, _) => null);
      if (!ref.mounted) return;
      user = await ref.read(authApiProvider).me(token: token);
    } on ApiNetworkException {
      return;
    } on ApiException {
      return;
    }
    if (!ref.mounted) return;
    final SignedIn session;
    switch (state) {
      case final SignedIn now:
        session = now;
      default:
        return;
    }
    if (user == null) return expire();
    // Not known until now when the app opened on a stored token.
    if (session.user == null) await _keepCaptureTo(user);
    if (!ref.mounted || state is! SignedIn) return;
    state = SignedIn(user);
  }

  /// Keeps the token of a session the server just opened.
  Future<void> signIn(SignedInAnswer answer) async {
    StaggeredReveal.resetSession();
    // Before the token is kept: the app opens on a stored token without knowing whose it is, and takes the work mode it
    // finds as theirs.
    await _forgetWorkMode(keepFor: accountKeyOf(answer.user));
    if (!ref.mounted) return;
    await ref.read(sessionStoreProvider).writeToken(answer.token);
    // An expired session leaves these on the phone for the same person coming back; nobody else gets them.
    await _keepCaptureTo(answer.user);
    if (!ref.mounted) return;
    await _forgetSupportDraft(keepFor: accountKeyOf(answer.user));
    if (!ref.mounted) return;
    state = SignedIn(answer.user);
    // A sign-in answer leaves out some fields (email, photo); `me` has them all.
    unawaited(refresh());
  }

  /// Bank message capture outlives a session that expired, for the same person coming back (decision 0028). When
  /// someone else signs in, it stops: the phone forgets the first account's device token and what waits to be sent,
  /// and the new account is offered capture as on a new phone.
  Future<void> _keepCaptureTo(AppUser user) async {
    final bankCapture = ref.read(bankCaptureProvider);
    try {
      final owner = (await bankCapture.status()).ownerKey;
      if (owner == null || owner == CaptureConnector.ownerKey(user)) return;
      await bankCapture.disconnect();
      if (ref.mounted) ref.invalidate(captureStatusProvider);
    } on Object {
      // A phone without the native side has no capture to stop.
    }
  }

  /// The server no longer accepts the stored token: forget it and show sign-in.
  Future<void> expire() async {
    if (!ref.mounted || _signingOut || state is! SignedIn) return;
    // Read before the state changes: these providers go with the account's scope (`AccountScope`).
    final sessions = ref.read(sessionStoreProvider);
    // The session may have been ended from another device, a lost phone's for example: its pushes stop too.
    unawaited(_forgetPush());
    StaggeredReveal.resetSession();
    state = const SignedOut(expired: true);
    await sessions.clear();
  }

  /// Ends the session on the server, then on this phone. The token is forgotten even when the server cannot be
  /// reached; it then expires on its own within seven days.
  Future<void> signOut({bool accountDeleted = false}) async {
    _signingOut = true;
    // What the person deleted a moment ago is deleted before the session that may delete it ends.
    // Read from the container: these two follow the session themselves, which `ref.read` takes for a circle.
    final providers = ref.container;
    try {
      await providers
          .read(removalQueueProvider.notifier)
          .sendNow()
          .timeout(const Duration(seconds: 5));
    } on Object {
      // Signing out does not wait for the network; a deletion never sent leaves the entry in the ledger.
    }
    try {
      await ref
          .read(authApiProvider)
          .signOut()
          .timeout(const Duration(seconds: 8));
    } on Object {
      // Signing out on this phone does not wait for the network.
    }
    await ref.read(sessionStoreProvider).clear();
    // The account's notifications stop reaching this phone.
    unawaited(_forgetPush());
    // Bank message capture stops with the account: its token, waiting messages and what it saw are forgotten, so
    // another account on this phone never sends them (decision 0028). An expired session does not do this.
    try {
      await ref.read(bankCaptureProvider).disconnect();
    } on Object {
      // A phone without the native side (tests, other platforms) has nothing to forget.
    }
    // Text shared into the app and not recorded yet belongs to this account too. Not awaited: a phone without
    // the share channel never answers.
    unawaited(ref.read(sharedTextReceiverProvider).discardPending());
    try {
      await ref.read(localLedgerProvider).wipe();
    } on Object {
      // Best-effort local wipe.
    }
    // Voice notes still waiting to be sent, whether or not the outbox was opened in this session.
    await ref.read(pendingVoiceStoreProvider).clearAll();
    // What was typed for the support team and never sent is the account's too.
    await _forgetSupportDraft();
    await _forgetAccountMarks();
    try {
      await providers.read(appLockProvider.notifier).wipe();
    } on Object {
      // Best-effort lock wipe.
    }
    StaggeredReveal.resetSession();
    unawaited(ref.read(googleIdentityProvider).signOut());
    state = SignedOut(accountDeleted: accountDeleted);
  }

  /// Removes the message to the support team typed and not sent, unless it is [keepFor]'s.
  Future<void> _forgetSupportDraft({String? keepFor}) async {
    final store = ref.read(preferencesStoreProvider);
    try {
      final stored = await store.read();
      final draft = stored.supportDraft;
      if (draft.isEmpty) return;
      if (keepFor != null && draft.accountKey == keepFor) return;
      await store.write(stored.copyWith(supportDraft: const SupportDraft()));
    } on Object {
      // The draft names its account, and the help screen shows it to no other one.
    }
  }

  /// Work mode left on by an account whose session expired, unless it is [keepFor]'s.
  Future<void> _forgetWorkMode({required String keepFor}) async {
    final store = ref.read(preferencesStoreProvider);
    try {
      final stored = await store.read();
      if (stored.workMode == null || stored.workMode!.accountKey == keepFor) {
        return;
      }
      await store.write(stored.withWorkMode(null));
    } on Object {
      // Once the server names the person, another account's mode is off.
    }
  }

  /// The phone's notes about the account: the person's yes to AI reading (the yes itself stays on the server) and work
  /// mode.
  Future<void> _forgetAccountMarks() async {
    final store = ref.read(preferencesStoreProvider);
    try {
      final stored = await store.read();
      if (stored.aiConsent != null || stored.workMode != null) {
        await store.write(stored.withAiConsent(null).withWorkMode(null));
      }
    } on Object {
      // Both name their account, and no other one takes them.
    }
  }

  Future<void> _forgetPush() async {
    try {
      await ref.read(pushNotificationServiceProvider).forget();
    } on Object {
      // A phone without push has nothing to forget.
    }
  }
}
