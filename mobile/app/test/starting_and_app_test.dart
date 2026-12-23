import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_app/src/core/account_scope.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/features/auth/session_controller.dart';
import 'package:smartspend_app/src/features/auth/starting_screen.dart';
import 'package:smartspend_app/src/routing/app_router.dart';

import 'support/test_app.dart';

void main() {
  testWidgets('StartingScreen uses dark #090D16 splash background', (
    tester,
  ) async {
    await tester.pumpWidget(const MaterialApp(home: StartingScreen()));
    final scaffold = tester.widget<Scaffold>(find.byType(Scaffold));
    expect(scaffold.backgroundColor, const Color(0xFF090D16));
  });

  testWidgets('SmartSpendApp rebuilds on theme/locale change without errors', (
    tester,
  ) async {
    final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
    final app = TestApp(token: 'session-token', api: api);
    await app.pump(tester);

    expect(app.session, isA<SignedIn>());

    await app.container
        .read(languageProvider.notifier)
        .choose(AppLanguage.english);
    await tester.pumpAndSettle();

    expect(find.text('More'), findsWidgets);
  });

  testWidgets('router redirects /more/commitments to /commitments', (
    tester,
  ) async {
    final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
    final app = TestApp(token: 'session-token', api: api);
    await app.pump(tester);

    final router = app.container.read(routerProvider);
    router.go('/more/commitments');
    await tester.pumpAndSettle();

    expect(router.routerDelegate.currentConfiguration.uri.path, '/commitments');
  });

  test(
    'root provider retry policy stops on server answers and caps network retries at two',
    () {
      for (final error in const [
        ApiException(
          code: 'INTERNAL_SERVER_ERROR',
          httpStatus: 500,
          message: 'حصلت مشكلة عندنا.',
        ),
        ApiException(
          code: 'TOO_MANY_REQUESTS',
          httpStatus: 429,
          message: 'طلبات كتير.',
          retryAfter: Duration(seconds: 60),
        ),
        ApiException(code: 'NOT_FOUND', httpStatus: 404, message: 'مش موجود.'),
        ApiException(code: 'FORBIDDEN', httpStatus: 403, message: 'مش مسموح.'),
      ]) {
        expect(providerRetryDelay(0, error), isNull);
      }

      expect(providerRetryDelay(0, StateError('boom')), isNull);

      const net = ApiNetworkException('offline');
      final first = providerRetryDelay(0, net, random: Random(7));
      final second = providerRetryDelay(1, net, random: Random(7));
      expect(first, isNotNull);
      expect(first!.inMilliseconds, inInclusiveRange(400, 899));
      expect(second, isNotNull);
      expect(second!.inMilliseconds, inInclusiveRange(1200, 2199));
      expect(providerRetryDelay(2, net, random: Random(7)), isNull);
    },
  );

  testWidgets('start-up providers do not storm the server on 500 or 429', (
    tester,
  ) async {
    for (final failure in const [
      TrpcFailure('INTERNAL_SERVER_ERROR', 500, 'حصلت مشكلة عندنا.'),
      TrpcFailure(
        'TOO_MANY_REQUESTS',
        429,
        'طلبات كتير.',
        retryAfterSeconds: 60,
      ),
    ]) {
      final api = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer('expense.list', (_) => throw failure)
        ..answer('expense.getMonthSummary', (_) => throw failure)
        ..answer('expense.getPendingClarifications', (_) => throw failure);
      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester, settle: false);
      for (var i = 0; i < 65; i++) {
        await tester.pump(const Duration(seconds: 1));
      }

      for (final path in const [
        'expense.list',
        'expense.getMonthSummary',
        'expense.getPendingClarifications',
      ]) {
        final count = api.paths.where((p) => p == path).length;
        expect(count, lessThanOrEqualTo(1), reason: '$path called $count times');
      }
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    }
  });
}
