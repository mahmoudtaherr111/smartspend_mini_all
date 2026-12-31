import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/infrastructure/return_refresh.dart';
import 'package:smartspend_app/src/features/more/more_screen.dart';
import 'package:smartspend_app/src/features/notifications/notification_inbox_screen.dart';
import 'package:smartspend_app/src/routing/app_router.dart';

import 'support/sample_month.dart';
import 'support/test_app.dart';

Map<String, Object?> _bellItem({
  required int id,
  required String title,
  String body = 'تفاصيل',
  String actionUrl = '/budgets',
  bool isRead = false,
  String createdAt = '2026-12-21T22:29:00.000Z',
}) => {
  'id': id,
  'title': title,
  'body': body,
  'actionUrl': actionUrl,
  'isRead': isRead,
  'createdAt': createdAt,
};

void main() {
  testWidgets(
    'after midnight in Cairo, a new notification is grouped under Today with Cairo clock time',
    (tester) async {
      await withClock(
        Clock.fixed(DateTime.utc(2026, 12, 21, 22, 30)),
        () async {
          final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
          answerSampleMonth(api);
          api.answer(
            'profile.getInAppNotifications',
            (_) => [
              _bellItem(
                id: 1,
                title: 'إشعار بعد نص الليل',
                createdAt: '2026-12-21T22:29:00.000Z', // 00:29 Cairo
              ),
            ],
          );
          final app = TestApp(token: 'session-token', api: api);
          await app.pump(tester);
          app.container.read(routerProvider).go(MoreScreen.path);
          await tester.pumpAndSettle();
          unawaited(
            app.container
                .read(routerProvider)
                .push(NotificationInboxScreen.path),
          );
          await tester.pumpAndSettle();

          expect(find.text('اليوم'), findsOneWidget);
          expect(find.text('امبارح'), findsNothing);
          expect(find.textContaining('12:29'), findsOneWidget);
        },
      );
    },
  );

  testWidgets(
    'offline, tapping a notification still opens its page and mark-all shows an error notice',
    (tester) async {
      final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(api);
      api.answer(
        'profile.getInAppNotifications',
        (_) => [
          _bellItem(
            id: 7,
            title: 'تنبيه ميزانية',
            actionUrl: '/budgets',
            isRead: false,
          ),
        ],
      );
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);
      final router = app.container.read(routerProvider);
      router.go(MoreScreen.path);
      await tester.pumpAndSettle();
      unawaited(router.push(NotificationInboxScreen.path));
      await tester.pumpAndSettle();

      api.offline = true;
      await tester.tap(find.byTooltip('علّم الكل مقروء'));
      await tester.pumpAndSettle();
      expect(
        find.text('مش قادرين نوصل للسيرفر. اتأكد من النت وجرّب تاني.'),
        findsOneWidget,
      );

      await tester.tap(find.text('تنبيه ميزانية'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(
        router.routerDelegate.currentConfiguration.last.matchedLocation,
        '/more/budgets',
      );
    },
  );

  testWidgets(
    'the bell badge refreshes on resume via appConfig and when opening the More tab',
    (tester) async {
      var items = <Map<String, Object?>>[];
      var unread = 0;
      var fetches = 0;
      final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(api);
      api
        ..answer('profile.getInAppNotifications', (_) {
          fetches++;
          return items;
        })
        ..answer(
          'appConfig.get',
          (_) => {'today': '2026-12-30', 'unreadNotifications': unread},
        );
      var now = DateTime.utc(2026, 12, 30, 10, 0);
      await withClock(Clock(() => now), () async {
        final app = TestApp(token: 'session-token', api: api);
        await app.pump(tester);
        final router = app.container.read(routerProvider);
        router.go(MoreScreen.path);
        await tester.pumpAndSettle();
        expect(fetches, 1);

        // New notification arrives while app is backgrounded/open.
        items = [_bellItem(id: 99, title: 'رسالة جديدة', isRead: false)];
        unread = 1;
        app.container.read(returnRefreshProvider).left();
        now = now.add(const Duration(minutes: 30));
        await app.container.read(returnRefreshProvider).cameBack();
        await tester.pumpAndSettle();

        expect(fetches, greaterThanOrEqualTo(2));
        expect(find.text('1'), findsOneWidget);

        // Opening the More tab refreshes the bell too.
        final beforeTab = fetches;
        items = [
          _bellItem(id: 99, title: 'رسالة جديدة', isRead: false),
          _bellItem(id: 100, title: 'رسالة تانية', isRead: false),
        ];
        unread = 2;
        await tester.tap(find.text('تسجيل'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('المزيد'));
        await tester.pumpAndSettle();

        expect(fetches, greaterThan(beforeTab));
        expect(find.text('2'), findsOneWidget);
      });
    },
  );
}
