import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/routing/app_router.dart';

import 'support/test_app.dart';

Finder _field(String label) => find.widgetWithText(TextField, label);

Future<void> _openProfile(WidgetTester tester, FakeApi api) async {
  final app = TestApp(token: 'session-token', api: api);
  await app.pump(tester);
  app.container.read(routerProvider).go('/more/profile');
  await tester.pumpAndSettle();
}

Future<void> _tap(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.tap(finder);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('the profile changes the password, the current one first', (
    tester,
  ) async {
    final api = FakeApi()
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer('localAuth.changePassword', (_) => {'success': true});
    await _openProfile(tester, api);

    await _tap(tester, find.text('غيّر الباسورد'));
    await tester.enterText(_field('الباسورد الحالي'), 'old-secret');
    await tester.enterText(_field('الباسورد الجديد'), '123');
    await _tap(tester, find.widgetWithText(FilledButton, 'غيّر الباسورد'));
    expect(find.text('الباسورد لازم يكون 6 حروف على الأقل.'), findsOneWidget);
    expect(api.paths, isNot(contains('localAuth.changePassword')));

    await tester.enterText(_field('الباسورد الجديد'), 'new-secret');
    await _tap(tester, find.widgetWithText(FilledButton, 'غيّر الباسورد'));
    expect(api.lastInput('localAuth.changePassword'), {
      'currentPassword': 'old-secret',
      'newPassword': 'new-secret',
    });
    expect(_field('الباسورد الحالي'), findsNothing);
  });

  testWidgets(
    'a number on another account moves only when the person says so',
    (tester) async {
      final api = FakeApi()
        // Its own number went to its owner: the profile shows none and still offers to add one.
        ..answer('localAuth.me', (_) => {...phoneUser(), 'phone': 'u_42'})
        ..answer(
          'profile.requestPhoneChange',
          (_) => {
            'ticket': '9.ticket',
            'expiresInSeconds': 600,
            'resendInSeconds': 1,
          },
        )
        ..answer(
          'profile.confirmPhoneChange',
          (input) => (input! as Map<String, Object?>)['takeNumber'] == true
              ? {'success': true, 'phone': '01112345678'}
              : throw const TrpcFailure(
                  'PRECONDITION_FAILED',
                  412,
                  'على حساب تاني',
                ),
        );
      await _openProfile(tester, api);
      expect(find.text('u_42'), findsNothing);

      await _tap(tester, find.text('تغيير الرقم'));
      await tester.enterText(_field('الرقم الجديد'), '01112345678');
      await _tap(tester, find.text('ابعت الكود'));
      await tester.enterText(_field('اكتب الكود اللي وصلك'), '482913');
      await _tap(tester, find.widgetWithText(FilledButton, 'احفظ').last);

      expect(find.text('الرقم ده على حساب تاني'), findsOneWidget);
      expect(
        api.lastInput('profile.confirmPhoneChange'),
        isNot(contains('takeNumber')),
      );
      await _tap(tester, find.text('انقل الرقم لحسابي ده'));
      expect(
        api.lastInput('profile.confirmPhoneChange'),
        containsPair('takeNumber', true),
      );
    },
  );
}
