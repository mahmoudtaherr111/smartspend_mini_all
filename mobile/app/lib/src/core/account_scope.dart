import 'dart:math';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:smartspend_api/smartspend_api.dart';

import '../features/auth/session_controller.dart';
import '../features/business/business_providers.dart';
import '../features/calendar/payday_tip.dart';
import '../features/ledger/voice/voice_providers.dart';
import 'preferences.dart';
import 'providers.dart';

final _retryRandom = Random();

/// Root retry rule for every Riverpod provider in the app.
///
/// Server answers ([ApiException] — including 4xx refusals, 429 cooldowns and 5xx errors) are never retried by
/// Riverpod; only a lost connection ([ApiNetworkException]) is retried, at most twice with a random wait so devices
/// do not reconnect in lockstep.
Duration? appProviderRetry(int retryCount, Object error) =>
    providerRetryDelay(retryCount, error);

/// Computes the retry delay for [appProviderRetry]; takes [random] so tests can check jitter deterministically.
Duration? providerRetryDelay(int retryCount, Object error, {Random? random}) {
  if (error is ApiException) return null;
  if (error is! ApiNetworkException) return null;
  if (retryCount >= 2) return null;
  final rng = random ?? _retryRandom;
  final baseMs = retryCount == 0 ? 400 : 1200;
  final jitterMs = retryCount == 0 ? 500 : 1000;
  return Duration(milliseconds: baseMs + rng.nextInt(jitterMs));
}

/// Holds every provider of the app for one account at a time.
///
/// The [ProviderScope] inside is keyed: when the session of an account ends, or another account takes its place, the
/// whole scope is thrown away and a new one starts, so no answer, list, search, chat, draft or timer kept for one
/// person can reach the next one on the same phone. Nothing has to be cleared provider by provider. What belongs to
/// the phone crosses over: how the session ended, and the phone's own choices ([DevicePreferences]).
class AccountScope extends StatefulWidget {
  const AccountScope({
    super.key,
    required this.preferences,
    this.overrides = const <Override>[],
    required this.child,
  });

  /// The phone's preferences as read before the first frame.
  final DevicePreferences preferences;
  final List<Override> overrides;
  final Widget child;

  @override
  State<AccountScope> createState() => _AccountScopeState();
}

class _AccountScopeState extends State<AccountScope> {
  int _generation = 0;
  late DevicePreferences _preferences = widget.preferences;
  SessionState _session = const SessionRestoring();

  void _startOver(SessionState session, DevicePreferences preferences) =>
      setState(() {
        _generation++;
        _session = session;
        _preferences = preferences;
      });

  @override
  Widget build(BuildContext context) => ProviderScope(
    key: ValueKey(_generation),
    retry: appProviderRetry,
    overrides: [
      initialPreferencesProvider.overrideWithValue(_preferences),
      initialSessionProvider.overrideWithValue(_session),
      ...widget.overrides,
    ],
    child: _SessionWatcher(onAccountLeft: _startOver, child: widget.child),
  );
}

/// Tells [AccountScope] when the account its providers were loaded for is no longer the one signed in.
class _SessionWatcher extends ConsumerStatefulWidget {
  const _SessionWatcher({required this.onAccountLeft, required this.child});

  final void Function(SessionState session, DevicePreferences preferences)
  onAccountLeft;
  final Widget child;

  @override
  ConsumerState<_SessionWatcher> createState() => _SessionWatcherState();
}

class _SessionWatcherState extends ConsumerState<_SessionWatcher> {
  /// Set once this scope is on its way out: a change before the next frame still reaches the scope that follows.
  bool _left = false;

  static bool _accountLeft(SessionState? previous, SessionState next) =>
      switch ((previous, next)) {
        (SignedIn(user: final before), SignedIn(user: final after)) =>
          before != null &&
              after != null &&
              accountKeyOf(before) != accountKeyOf(after),
        (SignedIn(), _) => true,
        _ => false,
      };

  @override
  Widget build(BuildContext context) {
    ref.listen(sessionProvider, (previous, next) {
      if (!_left && !_accountLeft(previous, next)) return;
      _left = true;
      widget.onAccountLeft(
        next,
        ref
            .read(initialPreferencesProvider)
            .copyWith(
              language: ref.read(languageProvider),
              themeChoice: ref.read(themeModeProvider),
              captureInstallationId: ref.read(installationIdProvider),
              holdToRecord: !ref.read(tapToRecordModeProvider),
              paydayTip: ref.read(paydayTipProvider),
            )
            // Kept for the same person coming back after their session ended, never through a sign-out.
            .withWorkMode(switch (next) {
              SignedOut(expired: false) => null,
              _ =>
                ref.read(isBusinessModeActiveProvider)
                    ? ref.read(isBusinessModeActiveProvider.notifier).kept
                    : null,
            }),
      );
    });
    return widget.child;
  }
}
