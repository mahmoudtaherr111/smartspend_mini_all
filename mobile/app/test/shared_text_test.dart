import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/auth/session_controller.dart';
import 'package:smartspend_app/src/features/capture/shared_text_receiver.dart';

import 'support/test_app.dart';

void main() {
  group('Shared text into app (CAP-05)', () {
    testWidgets('enqueues shared text into outbox when present', (
      tester,
    ) async {
      String? returnedText = 'دفعت 150 جنيه بنزين كاش';

      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(
            const MethodChannel('com.smartspend.app/share'),
            (call) async {
              if (call.method == 'getSharedText') {
                final t = returnedText;
                returnedText = null;
                return t;
              }
              return null;
            },
          );

      final api = FakeApi();
      api.answer('localAuth.me', (_) => phoneUser());
      api.answer(
        'ai.parseExpense',
        (input) => {
          'decision': 'review',
          'items': [
            {
              'amount': 150,
              'type': 'expense',
              'category': 'سيارات',
              'subCategory': 'بنزين',
              'description': 'بنزين كاش',
            },
          ],
          'classificationLogId': 789,
        },
      );

      final app = TestApp(token: 'session-token', api: api);
      await app.pump(tester);

      // RecordScreen already consumed the shared text on start
      expect(api.lastInput('ai.parseExpense'), {
        'text': 'دفعت 150 جنيه بنزين كاش',
        'inputChannel': 'text',
        'partialBooking': true,
        'skipRestatementClarification': true,
        'clientRequestId': isA<String>().having(
          (id) => id.isNotEmpty,
          'isNotEmpty',
          true,
        ),
        'recordedAt': isA<String>().having(
          (ts) => DateTime.tryParse(ts),
          'ISO timestamp',
          isNotNull,
        ),
      });
      final receiver = app.container.read(sharedTextReceiverProvider);

      // Second check returns null
      final second = await receiver.checkAndSubmitSharedText();
      expect(second, isNull);
    });

    testWidgets(
      'signing out forgets shared text nothing recorded, so the next account never gets it',
      (tester) async {
        String? waiting;
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(
              const MethodChannel('com.smartspend.app/share'),
              (call) async {
                if (call.method == 'getSharedText') {
                  final t = waiting;
                  waiting = null;
                  return t;
                }
                return null;
              },
            );
        addTearDown(
          () => TestDefaultBinaryMessengerBinding
              .instance
              .defaultBinaryMessenger
              .setMockMethodCallHandler(
                const MethodChannel('com.smartspend.app/share'),
                null,
              ),
        );

        final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
        final app = TestApp(token: 'session-token', api: api);
        await app.pump(tester);

        // The Shortcuts automation keeps a bank message while capture is not connected.
        waiting = 'تم خصم 450 جنيه من بطاقتك';
        await app.container.read(sessionProvider.notifier).signOut();
        await tester.pumpAndSettle();

        expect(waiting, isNull);
        expect(api.paths, isNot(contains('ai.parseExpense')));
        final next = await app.container
            .read(sharedTextReceiverProvider)
            .checkAndSubmitSharedText();
        expect(next, isNull);
      },
    );
  });
}
