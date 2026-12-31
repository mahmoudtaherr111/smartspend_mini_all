import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/cairo_time.dart';
import '../../core/providers.dart';
import '../account/smart_profile.dart';
import '../capture/capture_activity_providers.dart';
import '../capture/capture_controller.dart';
import '../ledger/ledger_providers.dart';
import '../ledger/offline/outbox.dart' show connectivityProvider;
import '../notifications/notification_providers.dart';
import '../plans/plan_providers.dart';
import 'remote_config.dart';

/// What is asked for when the person comes back to the app. The screens keep what they show, and one small request
/// (`appConfig.get`) says whether it still holds: the records are asked for again only when they changed meanwhile
/// (from WhatsApp, a bank message or another phone), and everything when a new day began or the last answers are old.
/// A glance at a notification asks nothing. A question that got no answer stays owed: it is asked again when the network
/// is back, and until then the screens say they are offline.
final returnRefreshProvider = Provider<ReturnRefresh>(ReturnRefresh.new);

class ReturnRefresh {
  ReturnRefresh(this._ref) {
    _ref
      ..listen(connectivityProvider, (_, connected) {
        if (connected.value == true) _askOwed();
      })
      ..listen(networkStatusProvider, (_, reached) {
        if (reached) _askOwed();
      })
      ..onDispose(() => _again?.cancel());
  }

  final Ref _ref;

  /// Away for less than this, a person was not away.
  static const glance = Duration(minutes: 1);

  /// How long the plan, the profile and the records are taken as they are without a change being heard of.
  static const keeps = Duration(hours: 1);

  DateTime? _left;
  late DateTime _checkedAt = clock.now();
  late DateTime _loadedAt = clock.now();

  /// Whether the last question got no answer, and when it is asked again if nothing says the network is back.
  bool _owed = false;
  Timer? _again;
  int _failures = 0;
  bool _asking = false;

  /// The app starts now: what follows is counted from here.
  void started() {
    _checkedAt = clock.now();
    _loadedAt = clock.now();
  }

  void left() {
    _left ??= clock.now();
    _again?.cancel();
  }

  Future<void> cameBack() async {
    final now = clock.now();
    final away = now.difference(_left ?? now);
    _left = null;
    final blocked = _ref.read(updateRequiredProvider) != null;
    // While an update wall blocks the app, every return checks immediately so a lowered minimum unblocks at once.
    // Otherwise, many glances in a row still ask now and then.
    if (!blocked &&
        !_owed &&
        away < glance &&
        now.difference(_checkedAt) < glance * 10) {
      return;
    }
    await _ask();
  }

  /// Checks `appConfig.get` immediately, bypassing the glance throttle.
  Future<void> checkNow() => _ask();

  void _askOwed() {
    if (_owed && _left == null) unawaited(_ask());
  }

  Future<void> _ask() async {
    if (_asking) return;
    _asking = true;
    _again?.cancel();
    final RemoteConfig config;
    try {
      config = await fetchRemoteConfig(_ref.read(trpcClientProvider));
    } on Object catch (error) {
      if (_ref.mounted) _notAnswered(error);
      return;
    } finally {
      _asking = false;
    }
    if (!_ref.mounted) return;
    _owed = false;
    _failures = 0;
    _ref.read(networkStatusProvider.notifier).reached();
    _compare(config);
  }

  void _notAnswered(Object error) {
    _owed = true;
    _failures++;
    if (error is ApiNetworkException) {
      _ref.read(networkStatusProvider.notifier).unreachable();
    }
    // A phone can be on a network that leads nowhere, and nothing says when it does again.
    if (_left == null) {
      _again = Timer(glance * _failures.clamp(1, 10), _askOwed);
    }
  }

  void _compare(RemoteConfig config) {
    final now = clock.now();
    _checkedAt = now;
    if (config != _ref.read(remoteConfigProvider).value) {
      _ref.invalidate(remoteConfigProvider);
    }
    if (now.difference(_loadedAt) >= keeps ||
        cairoNowDate(now) != cairoNowDate(_loadedAt)) {
      _loadedAt = now;
      _ref
        ..invalidate(smartProfileProvider)
        ..invalidate(userPlanProvider)
        ..invalidate(captureServerStatusProvider)
        ..invalidate(captureActivityProvider)
        ..invalidate(inAppNotificationsProvider);
      invalidateLedgerContainer(_ref.container);
      return;
    }
    if (config.unreadNotifications != null &&
        _ref.exists(inAppNotificationsProvider)) {
      final shownUnread = _ref
          .read(inAppNotificationsProvider)
          .value
          ?.where((item) => !item.isRead)
          .length;
      if (shownUnread != config.unreadNotifications) {
        _ref.invalidate(inAppNotificationsProvider);
      }
    }
    // Nobody signed in has no records.
    if (config.ledgerVersion == null) return;
    final shown = _ref.exists(monthSummaryProvider)
        ? _ref.read(monthSummaryProvider).value?.ledgerVersion
        : null;
    if (shown != config.ledgerVersion) {
      invalidateLedgerContainer(_ref.container);
    }
  }
}
