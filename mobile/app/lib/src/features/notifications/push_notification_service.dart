import 'dart:async';
import 'dart:io';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/deep_links.dart';
import '../../core/providers.dart';
import '../../routing/app_router.dart';

export '../../core/deep_links.dart' show resolveAppRoute;

/// Top-level background message handler required by FirebaseMessaging.
@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  if (kDebugMode) {
    print('Handling background notification: ${message.messageId}');
  }
}

/// Whether the phone lets this app show notifications.
enum PushPermission {
  granted,

  /// Not asked yet, or refused: iOS before the first question, Android 13 and newer until the person allows them.
  notGranted,

  /// This build has no Firebase configuration, so there is nothing to ask.
  unavailable,
}

/// A push that arrived while the app was open. Neither system shows it then, so the app shows it as a notice.
final class ForegroundPush {
  const ForegroundPush({required this.title, required this.body, this.route});

  final String title;
  final String body;

  /// Where a tap on the system notification would have opened, already mapped to an app route.
  final String? route;
}

class PushNotificationService {
  PushNotificationService(this._ref);

  final Ref _ref;
  bool _listening = false;
  String? _fcmToken;

  /// When the server last took this phone's token: every start registers again, and so does a return to the app
  /// after [reRegisterAfter], so the server can tell a live device from a stale one (Firebase's own advice).
  DateTime? _registeredAt;
  int _registration = 0;
  final _foregroundMessageController =
      StreamController<ForegroundPush>.broadcast();
  final _subscriptions = <StreamSubscription<Object?>>[];

  /// Stops listening to Firebase: the account's providers are going, and the next account's service listens anew.
  void dispose() {
    _registration++;
    for (final subscription in _subscriptions) {
      unawaited(subscription.cancel());
    }
    unawaited(_foregroundMessageController.close());
  }

  /// How long to wait between tries for iOS's APNs token: FCM has no token for the phone before it.
  @visibleForTesting
  static List<Duration> apnsTokenRetryDelays = const [
    Duration(seconds: 1),
    Duration(seconds: 2),
    Duration(seconds: 4),
    Duration(seconds: 8),
  ];

  /// The waits before trying again when the server did not take the token (no network, the server restarting).
  @visibleForTesting
  static List<Duration> registrationRetryDelays = const [
    Duration(seconds: 5),
    Duration(seconds: 30),
    Duration(minutes: 2),
  ];

  static const reRegisterAfter = Duration(hours: 12);

  String? get fcmToken => _fcmToken;

  /// Pushes that arrive while the app is in the foreground; `PushNoticeListener` in `app.dart` shows each one.
  Stream<ForegroundPush> get onForegroundMessage =>
      _foregroundMessageController.stream;

  /// What the phone allows now, without asking.
  Future<PushPermission> permission() async {
    try {
      await Firebase.initializeApp();
      final settings = await FirebaseMessaging.instance
          .getNotificationSettings();
      return _allowed(settings)
          ? PushPermission.granted
          : PushPermission.notGranted;
    } catch (e) {
      if (kDebugMode) {
        print('PushNotificationService permission note: $e');
      }
      return PushPermission.unavailable;
    }
  }

  /// Requests OS push notification permission and initializes FCM if granted.
  Future<bool> requestPermission() async {
    try {
      await Firebase.initializeApp();
      final settings = await FirebaseMessaging.instance.requestPermission();
      final granted = _allowed(settings);
      if (granted) {
        await initialize(askPermission: false);
      }
      return granted;
    } catch (e) {
      if (kDebugMode) {
        print('PushNotificationService requestPermission note: $e');
      }
      return false;
    }
  }

  static const _notificationsChannel = MethodChannel(
    'com.smartspend.app/notifications',
  );

  /// Opens the phone's notification settings screen for this app.
  Future<bool> openNotificationSettings() async {
    try {
      final opened = await _notificationsChannel.invokeMethod<bool>(
        'openNotificationSettings',
      );
      return opened ?? false;
    } on Object {
      return false;
    }
  }

  /// Initializes Firebase and the push handlers, then registers this phone's token for the signed-in account.
  ///
  /// The handlers are attached before the token is asked for, so a tap, a foreground message or a new token is
  /// never missed when the token is late or fails. Called again after another sign-in, it moves the token to the
  /// account now signed in.
  Future<void> initialize({bool askPermission = false}) async {
    if (_listening) {
      final token = _fcmToken;
      if (token != null && token.isNotEmpty) {
        await _registerTokenWithBackend(token);
      } else {
        // The token was deleted when the last account left ([forget]): FCM makes a new one.
        await _fetchToken();
      }
      return;
    }

    try {
      await Firebase.initializeApp();
      FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);

      // Asked when the person turns notifications on, never on launch (design rule: ask after explaining).
      final settings = askPermission
          ? await FirebaseMessaging.instance.requestPermission()
          : await FirebaseMessaging.instance.getNotificationSettings();
      if (!_allowed(settings)) return;

      await _listen();
    } catch (e) {
      if (kDebugMode) {
        print('PushNotificationService initialization note: $e');
      }
      return;
    }

    await _fetchToken();
  }

  /// Stops this phone receiving the account's pushes when the account leaves it (signing out, or the server ending
  /// the session, for example from another device). The server keeps the subscription row, and nothing removes it
  /// by id, so the FCM token itself is deleted: the server's next push finds it unregistered and drops the row
  /// (`api/notification-engine.ts`). Without this the phone kept showing the account's notifications, amounts
  /// included, on its lock screen. The next sign-in registers a new token.
  /// Back in the foreground: notifications the person turned on in the phone's settings start now, and a token the
  /// server has not heard about for [reRegisterAfter] is registered again. Never asks the phone anything.
  Future<void> refreshOnResume() async {
    if (!_listening) {
      await initialize();
      return;
    }
    final token = _fcmToken;
    final last = _registeredAt;
    if (token == null || token.isEmpty) return;
    if (last != null && DateTime.now().difference(last) < reRegisterAfter) {
      return;
    }
    await _registerTokenWithBackend(token);
  }

  Future<void> forget() async {
    _fcmToken = null;
    _registeredAt = null;
    _registration++;
    try {
      if (Firebase.apps.isEmpty) return;
      await FirebaseMessaging.instance.deleteToken();
    } catch (e) {
      if (kDebugMode) {
        print('PushNotificationService forget note: $e');
      }
    }
  }

  Future<void> _listen() async {
    _listening = true;
    final messaging = FirebaseMessaging.instance;

    // ignore: deprecated_member_use
    final refreshed = messaging.onTokenRefresh.listen((newToken) async {
      _fcmToken = newToken;
      await _registerTokenWithBackend(newToken);
    });
    _subscriptions.add(refreshed);

    // In the foreground neither system shows the notification, on Android and on iOS alike (no foreground
    // presentation options are set), so the app shows it as a notice instead.
    final arrived = FirebaseMessaging.onMessage.listen((RemoteMessage message) {
      final notification = message.notification;
      final title = notification?.title?.trim() ?? '';
      final body = notification?.body?.trim() ?? '';
      if (title.isEmpty && body.isEmpty) return;
      _foregroundMessageController.add(
        ForegroundPush(
          title: title,
          body: body,
          route: resolveTargetRoute(message.data),
        ),
      );
    });
    _subscriptions.add(arrived);

    // A tap on a notification while the app was in the background.
    _subscriptions.add(
      FirebaseMessaging.onMessageOpenedApp.listen((RemoteMessage message) {
        _handleNotificationNavigation(message.data);
      }),
    );

    // A tap that launched the app from closed.
    final initialMessage = await messaging.getInitialMessage();
    if (initialMessage != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _handleNotificationNavigation(initialMessage.data);
      });
    }
  }

  /// Asks for the FCM token. On iOS FCM has none before APNs gives the phone its token, and asking earlier throws,
  /// so it waits for that token a few times; if it is still missing, [FirebaseMessaging.onTokenRefresh] brings the
  /// FCM token once APNs answers.
  Future<void> _fetchToken() async {
    final messaging = FirebaseMessaging.instance;
    if (!kIsWeb && Platform.isIOS) {
      var apnsToken = await _apnsToken(messaging);
      for (final delay in apnsTokenRetryDelays) {
        if (apnsToken != null) break;
        await Future<void>.delayed(delay);
        apnsToken = await _apnsToken(messaging);
      }
      if (apnsToken == null) return;
    }
    try {
      // ignore: deprecated_member_use
      final token = await messaging.getToken();
      if (token != null && token.isNotEmpty) {
        _fcmToken = token;
        await _registerTokenWithBackend(token);
      }
    } catch (e) {
      if (kDebugMode) {
        print('PushNotificationService token note: $e');
      }
    }
  }

  static Future<String?> _apnsToken(FirebaseMessaging messaging) async {
    try {
      final token = await messaging.getAPNSToken();
      return token == null || token.isEmpty ? null : token;
    } catch (_) {
      return null;
    }
  }

  static bool _allowed(NotificationSettings settings) =>
      settings.authorizationStatus == AuthorizationStatus.authorized ||
      settings.authorizationStatus == AuthorizationStatus.provisional;

  void _handleNotificationNavigation(Map<String, dynamic> data) {
    final route = resolveTargetRoute(data);
    if (route != null && route.isNotEmpty) {
      openAppRoute(_ref.read(routerProvider), route);
    }
  }

  /// Maps backend URLs and event types to native Flutter routes cleanly.
  static String? resolveTargetRoute(Map<String, dynamic> data) {
    final rawUrl = data['url'] as String? ?? data['route'] as String?;
    if (rawUrl != null && rawUrl.trim().isNotEmpty) {
      return resolveAppRoute(rawUrl);
    }

    final type = data['type'] as String?;
    if (type != null && type.isNotEmpty) {
      if (type.contains('budget')) return resolveAppRoute('/budgets');
      if (type.contains('subscription') || type.contains('pro')) {
        return resolveAppRoute('/pro');
      }
      if (type.contains('security') ||
          type.contains('biometric') ||
          type.contains('passkey')) {
        return resolveAppRoute('/settings/security');
      }
      if (type.contains('commitment')) return resolveAppRoute('/commitments');
      if (type.contains('reminder')) return resolveAppRoute('/record');
      if (type.startsWith('expense_receipt')) return resolveAppRoute('/ai');
      return '/notifications';
    }

    return null;
  }

  /// Sends the token to the server. If the server cannot be reached it tries again a few times in the background, so
  /// nothing that waits for this (the settings screen asking the phone) waits for the retries. A newer registration
  /// (another token, another account, or signing out) ends the older one's retries.
  Future<void> _registerTokenWithBackend(String token) async {
    final registration = ++_registration;
    if (await _sendToken(token)) return;
    unawaited(_retryRegistration(token, registration));
  }

  Future<void> _retryRegistration(String token, int registration) async {
    for (final wait in registrationRetryDelays) {
      await Future<void>.delayed(wait);
      if (registration != _registration || _fcmToken != token) return;
      if (await _sendToken(token)) return;
    }
  }

  Future<bool> _sendToken(String token) async {
    try {
      final deviceType = !kIsWeb && Platform.isIOS ? 'ios' : 'android';
      // The server reads the app's version from the user agent of this request.
      final client = _ref.read(trpcClientProvider);
      await client.mutate(
        Procedures.profile.savePushSubscription,
        input: {'fcmToken': token, 'deviceType': deviceType},
      );
      _registeredAt = DateTime.now();
      if (kDebugMode) {
        print('FCM token registered with the server ($deviceType).');
      }
      return true;
    } catch (e) {
      if (kDebugMode) {
        print('FCM token registration failed: $e');
      }
      return false;
    }
  }
}

final pushNotificationServiceProvider = Provider<PushNotificationService>((
  ref,
) {
  final service = PushNotificationService(ref);
  ref.onDispose(service.dispose);
  return service;
});
