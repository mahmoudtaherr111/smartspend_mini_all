import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_app/src/features/notifications/notification_inbox_screen.dart';
import 'package:smartspend_app/src/features/notifications/push_notification_service.dart';
import 'package:smartspend_app/src/routing/app_router.dart';

import 'support/test_app.dart';

/// Every page the server can send a notification to, read from the contract itself.
Set<String> _destinations() {
  final source = File('../../contracts/notification-types.ts')
      .readAsStringSync();
  final types = source.substring(
    source.indexOf('export const NOTIFICATION_TYPES'),
    source.indexOf('} as const satisfies'),
  );
  return {
    for (final match in RegExp('destination: "([^"]+)"').allMatches(types))
      match.group(1)!,
    '/dashboard?tab=stats#budget',
    '/dashboard?tab=stats',
    '/notifications',
    '/ai?conversation=3',
    '/more/help',
    '/more/budgets',
    '/commitments/5',
  };
}

Future<TestApp> _start(WidgetTester tester, {String? bellDestination}) async {
  final app = TestApp(
    token: 'session-token',
    api: FakeApi()
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer(
        'profile.getSmartProfile',
        (_) => {'userId': 42, 'preferences': <String, Object?>{}},
      )
      ..answer(
        'profile.getMyProfile',
        (_) => {'userId': 42, 'preferences': <String, Object?>{}},
      )
      ..answer('profile.markInAppNotificationRead', (_) => {'success': true})
      ..answer(
        'profile.getInAppNotifications',
        (_) => [
          if (bellDestination != null)
            {
              'id': 1,
              'title': 'إشعار تجربة',
              'body': 'نص',
              'actionUrl': bellDestination,
              'isRead': false,
              'createdAt': DateTime.now().toUtc().toIso8601String(),
            },
        ],
      ),
  );
  await app.pump(tester);
  return app;
}

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 12; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

String _shown(GoRouter router) =>
    router.routerDelegate.currentConfiguration.last.matchedLocation;

/// The destination shows, back leaves it, and every tab still opens.
Future<void> _check(
  WidgetTester tester,
  GoRouter router,
  String route,
  String reason,
) async {
  await _settle(tester);
  expect(tester.takeException(), isNull, reason: reason);
  expect(_shown(router), Uri.parse(route).path, reason: reason);
  if (router.canPop()) {
    router.pop();
    await _settle(tester);
    expect(tester.takeException(), isNull, reason: 'back, $reason');
  }
  for (final tab in appTabs) {
    router.go(tab.path);
    await _settle(tester);
    expect(tester.takeException(), isNull, reason: '${tab.path}, $reason');
    expect(find.byType(NavigationBar), findsOneWidget, reason: reason);
  }
}

void main() {
  final starts = [
    for (final tab in appTabs) tab.path,
    '/more/settings',
    '/commitments',
    NotificationInboxScreen.path,
  ];
  for (final destination in _destinations()) {
    final route = PushNotificationService.resolveTargetRoute({
      'url': destination,
    })!;

    testWidgets('a tapped push opens $destination from anywhere', (
      tester,
    ) async {
      final app = await _start(tester);
      final router = app.container.read(routerProvider);
      for (final start in starts) {
        router.go('/more');
        await _settle(tester);
        // A page of its own is opened over the tabs, as the app does.
        if (appTabs.any((tab) => start.startsWith(tab.path))) {
          router.go(start);
        } else {
          unawaited(router.push(start));
        }
        await _settle(tester);
        openAppRoute(router, route);
        await _check(tester, router, route, '$destination from $start');
      }
    });

    testWidgets('a tapped bell item opens $destination', (tester) async {
      final app = await _start(tester, bellDestination: destination);
      final router = app.container.read(routerProvider);
      router.go('/more');
      await _settle(tester);
      unawaited(router.push(NotificationInboxScreen.path));
      await _settle(tester);
      await tester.tap(find.text('إشعار تجربة'));
      await _check(tester, router, route, '$destination from the bell');
    });
  }
}
