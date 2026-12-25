import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'core/preferences.dart';
import 'features/auth/session_controller.dart';
import 'features/capture/capture_controller.dart';
import 'features/commitments/logo_cache.dart';
import 'features/infrastructure/app_update_screen.dart';
import 'features/infrastructure/remote_config.dart';
import 'features/infrastructure/return_refresh.dart';
import 'features/limits/limits_api.dart';
import 'features/lock/lock_screen.dart';
import 'features/notifications/push_notice_listener.dart';
import 'features/notifications/push_notification_service.dart';
import 'features/plans/plan_providers.dart';
import 'features/plans/store_purchases.dart';
import 'l10n/app_localizations.dart';
import 'routing/app_router.dart';

/// The root widget: theme, language, routes, and the app lock over them.
class SmartSpendApp extends ConsumerStatefulWidget {
  const SmartSpendApp({super.key});

  @override
  ConsumerState<SmartSpendApp> createState() => _SmartSpendAppState();
}

class _SmartSpendAppState extends ConsumerState<SmartSpendApp> {
  bool _pushInitScheduled = false;
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    final session = ref.read(sessionProvider);
    _schedulePushInitIfSignedIn(session);
    _followStore(session);
    _lifecycle = AppLifecycleListener(
      onHide: () => ref.read(returnRefreshProvider).left(),
      onResume: _onResume,
    );
    ref.read(returnRefreshProvider).started();
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  /// Bank messages the phone captured and could not send yet go out when the app starts or comes back: on iOS
  /// nothing else sends what the Shortcuts automation queued.
  void _sendCapturedMessages() {
    if (!mounted || ref.read(sessionProvider) is! SignedIn) return;
    unawaited(ref.read(captureConnectorProvider).sendWaiting());
  }

  void _onResume() {
    unawaited(ref.read(returnRefreshProvider).cameBack());
    _sendCapturedMessages();
    // Notifications turned on in the phone's settings start now; a token unheard of for half a day registers again.
    if (mounted && ref.read(sessionProvider) is SignedIn) {
      unawaited(ref.read(pushNotificationServiceProvider).refreshOnResume());
      // A payment that completed while the app was away.
      unawaited(ref.read(storePurchasesProvider).sendWaiting());
      // A day or a month may have begun, and calls and bank payments use the plan with no word to this screen.
      ref.invalidate(planAllowancesProvider);
    }
  }

  void _followStore(SessionState session) {
    final purchases = ref.read(storePurchasesProvider);
    if (session is! SignedIn) return purchases.stop();
    purchases.start(() {
      if (!mounted) return;
      ref.invalidate(userPlanProvider);
      ref.invalidate(userLimitsProvider);
    });
    unawaited(purchases.sendWaiting());
  }

  void _schedulePushInitIfSignedIn(SessionState session) {
    if (_pushInitScheduled || session is! SignedIn) return;
    _pushInitScheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(ref.read(pushNotificationServiceProvider).initialize());
      _sendCapturedMessages();
    });
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(sessionProvider, (previous, next) {
      if (previous is! SignedIn || next is! SignedIn) _followStore(next);
      if (next is SignedIn) {
        _schedulePushInitIfSignedIn(next);
      } else if (next is SignedOut) {
        _pushInitScheduled = false;
      }
    });

    return MaterialApp.router(
      onGenerateTitle: (context) => AppLocalizations.of(context).appTitle,
      debugShowCheckedModeBanner: false,
      // Light or dark follows the phone, as the web app does by default.
      theme: SmartSpendTheme.light(),
      darkTheme: SmartSpendTheme.dark(),
      themeMode: switch (ref.watch(themeModeProvider)) {
        ThemeChoice.light => ThemeMode.light,
        ThemeChoice.dark => ThemeMode.dark,
        ThemeChoice.system => ThemeMode.system,
      },
      // Arabic first, right to left; English, left to right, when the person chooses it (decision 0088). The
      // direction follows the language through Flutter's localizations.
      locale: ref.watch(languageProvider).locale,
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      routerConfig: ref.watch(routerProvider),
      // The app lock covers every route and sheet; it also hides amounts everywhere when asked.
      // A build the server no longer works with shows only the way to update.
      builder: (context, child) => Consumer(
        builder: (context, ref, _) {
          final config = ref.watch(updateRequiredProvider);
          return config == null
              ? PushNoticeListener(
                  child: LogoCacheScope(child: LockGate(child: child!)),
                )
              : AppUpdateScreen(
                  minimumVersion: config.minVersion,
                  storeUrl: config.storeUrl,
                );
        },
      ),
    );
  }
}
