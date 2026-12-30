import 'dart:io';
import 'dart:typed_data';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:smartspend_app/src/features/ledger/ledger_models.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/ledger/offline/outbox.dart';

import 'support/test_app.dart';

const _checkFirst = 'لازم نتأكد الأول إنها ماتسجّلتش';

Map<String, Object?> _item(num amount, String category) => {
  'amount': amount,
  'type': 'expense',
  'category': category,
  'subCategory': 'عام',
  'description': category,
};

Map<String, Object?> _parsed(
  String decision,
  List<Map<String, Object?>> items,
) => {
  'text': 'قهوة 50',
  'decision': decision,
  'items': items,
  'classificationLogId': 901,
};

Map<String, Object?> _row(int id, String key, {int? contactId}) =>
    sampleLedgerEntry(
      id: id,
      amount: 50,
      category: 'أكل وشرب',
      subCategory: 'عام',
      description: 'أكل وشرب',
      date: '2026-12-16T10:00:00.000Z',
      clientRequestId: key,
      contactId: contactId,
    );

OutboxItem _waiting(
  String id,
  String text, {
  ParseResult? parse,
  List<String> attempted = const [],
  OutboxState state = OutboxState.queued,
}) => OutboxItem(
  id: id,
  text: text,
  createdAt: clock.now().subtract(const Duration(minutes: 5)),
  state: state,
  parse: parse,
  attemptedRequestIds: attempted,
);

/// An entry read and sent once, whose answer never came.
OutboxItem _unanswered(String id, String text) => _waiting(
  id,
  text,
  attempted: [id],
  parse: ParseResult.fromJson(_parsed('auto_save', [_item(50, 'أكل وشرب')])),
);

OutboxItem _voiceNote({Duration age = const Duration(minutes: 5)}) =>
    OutboxItem(
      id: 'note',
      text: 'تسجيل صوتي',
      createdAt: clock.now().subtract(age),
      isVoice: true,
      voiceAudio: const VoiceAudioMeta(
        mimeType: 'audio/mp4',
        durationSeconds: 3,
      ),
    );

/// The app signed in with [items] waiting, no network until the test returns it.
Future<TestApp> _start(
  WidgetTester tester,
  FakeApi api,
  List<OutboxItem> items, {
  bool offline = false,
}) async {
  api.answer('localAuth.me', (_) => phoneUser());
  final app = TestApp(token: 'session-token', api: api);
  app.ledgerStore.ledger = StoredLedger(accountKey: 'phone:42', outbox: items);
  for (final item in items) {
    if (item.voiceAudio != null) {
      await app.voiceStore.write(item.id, Uint8List.fromList([1, 2, 3]));
    }
  }
  api.offline = offline;
  await app.pump(tester);
  return app;
}

Future<T> _run<T>(WidgetTester tester, Future<T> work) async {
  late T result;
  var done = false;
  work.then((value) {
    result = value;
    done = true;
  }).ignore();
  for (var i = 0; i < 20 && !done; i++) {
    await tester.pumpAndSettle();
  }
  expect(done, isTrue);
  return result;
}

Outbox _outbox(TestApp app) => app.container.read(outboxProvider.notifier);

Future<SubmitOutcome> _manual(
  WidgetTester tester,
  TestApp app, {
  int? walletId,
}) => _run(
  tester,
  _outbox(app).submitManual(
    amount: 30,
    type: 'expense',
    category: 'مواصلات',
    walletId: walletId,
  ),
);

void main() {
  group('one entry the server does not take', () {
    for (final (name, failure) in const [
      (
        'a monthly limit',
        TrpcFailure('FORBIDDEN', 403, 'الشهر', limitKind: 'monthly_recordings'),
      ),
      (
        'a daily limit',
        TrpcFailure('FORBIDDEN', 403, 'بكرة', limitKind: 'daily_recordings'),
      ),
      ('a server failure', TrpcFailure('INTERNAL_SERVER_ERROR', 500, 'عندنا')),
      ('a lasting conflict', TrpcFailure('CONFLICT', 409, 'اتغيّر')),
      ('a busy provider', TrpcFailure('SERVICE_UNAVAILABLE', 503, 'مشغول')),
    ]) {
      testWidgets('$name on a sentence never holds a manual entry', (
        tester,
      ) async {
        final api = FakeApi()
          ..answer('ai.parseExpense', (_) => throw failure)
          ..answer('expense.create', (_) => {'id': 5});
        final app = await _start(tester, api, [_waiting('a', 'قهوة 50')]);

        expect(await _manual(tester, app), isA<SubmitSaved>());
        expect(app.ledgerStore.ledger.outbox.single.id, 'a');
      });
    }

    testWidgets('a deleted wallet stops only the entry that names it', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer('expense.create', (input) {
          if ((input! as Map)['walletId'] == 9) {
            throw const TrpcFailure('FORBIDDEN', 403, 'الحساب مش موجود');
          }
          return {'id': 5};
        });
      final app = await _start(tester, api, const []);
      api.offline = true;
      expect(await _manual(tester, app, walletId: 9), isA<SubmitQueued>());
      api.offline = false;

      expect(await _manual(tester, app), isA<SubmitSaved>());
      final left = app.ledgerStore.ledger.outbox.single;
      expect(left.state, OutboxState.failed);
      expect(left.message, 'الحساب مش موجود');
    });

    testWidgets('a save that conflicts because it was stored is done', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'expense.create',
          (_) => throw const TrpcFailure('CONFLICT', 409, 'اتحفظت'),
        )
        ..answer('expense.byClientRequestIds', (_) => [_row(7, 'a')]);
      final app = await _start(tester, api, [_unanswered('a', 'قهوة 50')]);

      expect(app.ledgerStore.ledger.outbox, isEmpty);
      expect(api.paths.where((p) => p == 'expense.create'), hasLength(1));
    });

    testWidgets('one the server keeps failing on goes last, then stops', (
      tester,
    ) async {
      final read = <String>[];
      final api = FakeApi()
        ..answer('ai.parseExpense', (input) {
          final text = (input! as Map)['text'] as String;
          read.add(text);
          if (text == 'قهوة 50') {
            throw const TrpcFailure('INTERNAL_SERVER_ERROR', 500, 'عندنا');
          }
          return _parsed('auto_save', [_item(120, 'مواصلات')]);
        })
        ..answer('expense.create', (_) => {'id': 5});
      final app = await _start(tester, api, [_waiting('a', 'قهوة 50')]);
      api.offline = true;
      await _run(tester, _outbox(app).submit('أوبر 120'));
      api.offline = false;
      read.clear();
      await _run(tester, _outbox(app).flush());
      expect(read, ['أوبر 120', 'قهوة 50']);

      for (var i = 0; i < 12; i++) {
        await _run(tester, _outbox(app).flush());
      }
      expect(read.where((text) => text == 'قهوة 50'), hasLength(7));
      expect(app.ledgerStore.ledger.outbox.single.state, OutboxState.failed);
    });

    testWidgets('sentences typed past the daily limit say why they wait', (
      tester,
    ) async {
      const reason = 'وصلت لحد التسجيلات الذكية بتاعة النهارده (10).';
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => throw const TrpcFailure(
            'FORBIDDEN',
            403,
            reason,
            limitKind: 'daily_recordings',
          ),
        );
      final app = await _start(tester, api, const []);
      for (final text in ['قهوة 50', 'أوبر 120', 'عيش 10']) {
        final outcome = await _run(tester, _outbox(app).submit(text));
        expect(
          outcome,
          isA<SubmitQueued>().having((o) => o.message, 'message', reason),
        );
      }
      // No room left: the sentence stays with the person, with the real reason.
      expect(
        await _run(tester, _outbox(app).submit('جبنة 40')),
        isA<SubmitFailed>()
            .having((o) => o.message, 'message', reason)
            .having((o) => o.kept, 'kept', isFalse),
      );
      expect(app.ledgerStore.ledger.outbox, hasLength(3));
    });

    testWidgets('a refused certificate leaves the entry waiting, not sending', (
      tester,
    ) async {
      var intercepted = true;
      final api = FakeApi()
        ..answer('expense.create', (_) {
          if (intercepted) throw const HandshakeException('login page');
          return {'id': 5};
        });
      final app = await _start(tester, api, const []);
      final outcome = await _run(
        tester,
        _outbox(app).confirmReceipt('فاتورة', [
          const ParsedItem(amount: 80, type: 'expense', category: 'بقالة'),
        ]),
      );
      expect(outcome, isA<SubmitQueued>());
      expect(app.ledgerStore.ledger.outbox.single.state, OutboxState.queued);

      intercepted = false;
      await _run(tester, _outbox(app).flush());
      expect(app.ledgerStore.ledger.outbox, isEmpty);
    });

    testWidgets('an answer the app cannot read does not leave it sending', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer('ai.parseExpense', (_) => {'decision': 5, 'items': 'x'});
      final app = await _start(tester, api, const []);
      await _run(tester, _outbox(app).submit('قهوة 50'));
      expect(
        app.ledgerStore.ledger.outbox.map((item) => item.state),
        everyElement(isNot(OutboxState.sending)),
      );
    });
  });

  group('an entry whose save was never answered', () {
    Future<TestApp> opened(
      WidgetTester tester,
      FakeApi api, {
      OutboxItem? item,
    }) async {
      final app = await _start(tester, api, [
        item ?? _unanswered('a', 'قهوة 50'),
      ], offline: true);
      await tester.tap(find.text('قهوة 50'));
      await tester.pumpAndSettle();
      return app;
    }

    testWidgets('editing it keeps the sentence through a slow check', (
      tester,
    ) async {
      final api = FakeApi();
      final app = await opened(tester, api);
      api.offline = false;
      final check = api.hold('expense.byClientRequestIds');
      await tester.tap(find.text('عدّل الجملة'));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(seconds: 2));
      check.complete();
      await tester.pumpAndSettle();

      expect(app.ledgerStore.ledger.outbox, isEmpty);
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller?.text,
        'قهوة 50',
      );
    });

    testWidgets('the undo works when the check finds it saved', (tester) async {
      final api = FakeApi()
        ..answer('expense.byClientRequestIds', (_) => [_row(7, 'a')])
        ..answer('expense.delete', (_) => {'success': true});
      await opened(tester, api);
      api.offline = false;
      final check = api.hold('expense.byClientRequestIds');
      await tester.tap(find.text('امسحها'));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(seconds: 2));
      check.complete();
      await tester.pumpAndSettle();
      await tester.tap(find.text('تراجع'));
      await tester.pumpAndSettle();

      expect(api.lastInput('expense.delete'), {'id': 7});
    });

    testWidgets('without a network it stays and says it must be checked', (
      tester,
    ) async {
      final api = FakeApi();
      final app = await opened(tester, api);
      await tester.tap(find.text('امسحها'));
      await tester.pumpAndSettle();

      expect(find.textContaining(_checkFirst), findsOneWidget);
      expect(app.ledgerStore.ledger.outbox, hasLength(1));
    });

    testWidgets('a partly booked sentence is looked up by its reading', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => {
            ..._parsed('review', [_item(50, 'أكل وشرب')]),
            'partialReady': true,
          },
        )
        ..answer(
          'expense.commitPartialReading',
          (_) => throw http.ClientException('Lost reply'),
        )
        ..answer('expense.byClientRequestIds', (_) => [_row(7, '')]);
      final app = await _start(tester, api, const []);
      await _run(tester, _outbox(app).submit('قهوة 50 واشتريت دوا'));

      await tester.tap(find.text('قهوة 50 واشتريت دوا'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('عدّل الجملة'));
      await tester.pumpAndSettle();

      expect(
        api.lastInput('expense.byClientRequestIds'),
        containsPair('partialLogId', 901),
      );
      expect(app.ledgerStore.ledger.outbox, isEmpty);
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller?.text,
        isEmpty,
      );
    });

    testWidgets('clearing the list checks it, and keeps it when it cannot', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer('expense.byClientRequestIds', (_) => [_row(7, 'a')]);
      final app = await _start(tester, api, [
        _unanswered('a', 'قهوة 50'),
        _waiting('b', 'أوبر 120'),
      ], offline: true);
      Future<void> clearAll() async {
        await tester.tap(find.byKey(const ValueKey('pending-tray-summary')));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const ValueKey('pending-clear-all')));
        await tester.pumpAndSettle();
        await tester.tap(
          find.byKey(const ValueKey('pending-clear-all-confirm')),
        );
        await tester.pumpAndSettle();
      }

      await clearAll();
      expect(app.ledgerStore.ledger.outbox.single.id, 'a');
      expect(find.textContaining(_checkFirst), findsOneWidget);

      await _run(tester, _outbox(app).submit('عيش 10'));
      api.offline = false;
      await clearAll();
      expect(app.ledgerStore.ledger.outbox, isEmpty);
      // It was in the ledger all along: the person hears so, with an undo.
      expect(find.text('تراجع'), findsOneWidget);
    });

    testWidgets('saving again without its person unlinks them', (tester) async {
      final api = FakeApi()
        ..answer(
          'expense.byClientRequestIds',
          (_) => [_row(7, 'a', contactId: 3)],
        )
        ..answer('expense.update', (_) => {'success': true});
      final item = _waiting(
        'a',
        'قهوة 50',
        attempted: ['a'],
        state: OutboxState.needsYou,
        parse: ParseResult.fromJson(_parsed('review', [_item(50, 'أكل وشرب')])),
      );
      final app = await _start(tester, api, [item]);
      expect((await _run(tester, _outbox(app).confirm(item))).ids, [7]);
      expect(
        api.lastInput('expense.update'),
        allOf(
          containsPair('relinkPerson', true),
          isNot(contains('personName')),
          isNot(contains('contactId')),
        ),
      );
    });
  });

  group('a voice note', () {
    testWidgets('refused for the month stays with its audio for its day', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'ai.parseVoiceExpense',
          (_) => throw const TrpcFailure(
            'FORBIDDEN',
            403,
            'الحد بيتجدد أول الشهر الجاي.',
            limitKind: 'monthly_recordings',
          ),
        );
      final app = await _start(tester, api, [_voiceNote()]);
      expect(app.ledgerStore.ledger.outbox.single.state, OutboxState.failed);
      expect(find.text('الحد بيتجدد أول الشهر الجاي.'), findsOneWidget);
      expect(app.voiceStore.contains('note'), isTrue);

      // A day later the audio is deleted, and the list says so.
      await tester.pumpWidget(const SizedBox.shrink());
      await withClock(
        Clock.fixed(clock.now().add(const Duration(hours: 25))),
        () async {
          final later = TestApp(
            token: 'session-token',
            api: api,
            ledgerStore: app.ledgerStore,
            voiceStore: app.voiceStore,
          );
          await later.pump(tester);
        },
      );
      expect(app.voiceStore.count, 0);
      expect(find.textContaining('عدّى عليه يوم'), findsOneWidget);
    });

    testWidgets('refused for good is never sent as its label', (tester) async {
      final api = FakeApi()
        ..answer(
          'ai.parseVoiceExpense',
          (_) => throw const TrpcFailure('BAD_REQUEST', 400, 'مش سامعين حاجة'),
        );
      final app = await _start(tester, api, [_voiceNote()]);
      expect(app.voiceStore.count, 0);
      await tester.tap(find.text('تسجيل صوتي'));
      await tester.pumpAndSettle();
      expect(find.text('ابعتها دلوقتي'), findsNothing);
      expect(find.text('امسحها'), findsOneWidget);

      await _run(
        tester,
        _outbox(app).retry(app.ledgerStore.ledger.outbox.single),
      );
      expect(api.paths, isNot(contains('ai.parseExpense')));
    });

    testWidgets('dismissed comes back whole on undo, else its audio goes', (
      tester,
    ) async {
      final app = await _start(tester, FakeApi(), [
        _voiceNote(),
      ], offline: true);
      final dismiss = find.byKey(const ValueKey('pending-dismiss-outbox-note'));
      await tester.tap(dismiss);
      await tester.pumpAndSettle();
      await tester.tap(find.text('تراجع'));
      await tester.pumpAndSettle();
      expect(app.ledgerStore.ledger.outbox.single.voiceAudio, isNotNull);
      expect(app.voiceStore.contains('note'), isTrue);

      await tester.tap(dismiss);
      await tester.pumpAndSettle();
      await tester.pump(const Duration(seconds: 30));
      await tester.pumpAndSettle();
      expect(app.voiceStore.count, 0);
    });

    testWidgets('the mic asks again before believing an old limit', (
      tester,
    ) async {
      var used = 10;
      final api = FakeApi()
        ..answer(
          'ai.getUserLimits',
          (_) => {
            'recording': {
              'daily': used,
              'limits': {'daily': 10},
            },
            'offline': {'limit': 3},
          },
        );
      final app = await _start(tester, api, const []);
      final mic = find.byKey(const Key('voice-mic-button'));
      await tester.tap(mic);
      await tester.pumpAndSettle();
      expect(app.recorder.isRecording, isFalse);

      // The next day.
      used = 0;
      await tester.tap(mic);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(app.recorder.isRecording, isTrue);
    });
  });
}
