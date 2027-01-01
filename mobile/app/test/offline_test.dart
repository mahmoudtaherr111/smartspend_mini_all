import 'dart:io';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:smartspend_app/src/features/ledger/ledger_models.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/ledger/offline/offline_rules.dart';
import 'package:smartspend_app/src/features/ledger/offline/outbox.dart';

import 'support/test_app.dart';

Map<String, Object?> _parsed(
  String decision,
  List<Map<String, Object?>> items,
) => {
  'text': 'قهوة 50',
  'decision': decision,
  'items': items,
  'classificationLogId': 901,
};

Map<String, Object?> _item(num amount, String category) => {
  'amount': amount,
  'type': 'expense',
  'category': category,
  'subCategory': 'عام',
  'description': category,
};

Future<TestApp> _signedIn(WidgetTester tester, FakeApi api) async {
  api.answer('localAuth.me', (_) => phoneUser());
  final app = TestApp(token: 'session-token', api: api);
  await app.pump(tester);
  return app;
}

Future<void> _send(WidgetTester tester, String sentence) async {
  await tester.enterText(find.byType(TextField), sentence);
  await tester.tap(find.byTooltip('ابعت'));
  await tester.pumpAndSettle();
}

void main() {
  group('what may wait offline (the web\'s rules)', () {
    test('a sentence with an amount', () {
      expect(checkOfflineSentence('قهوة 50'), isNull);
      expect(checkOfflineSentence('دفعت خمسين مواصلات'), isNull);
      expect(checkOfflineSentence('دفعت الفاتورة'), isNull);
    });

    test('not a short, unreadable or amountless one', () {
      expect(checkOfflineSentence('اكل'), OfflineRefusal.tooShort);
      expect(checkOfflineSentence('ههههههه aaaaaa'), OfflineRefusal.unreadable);
      expect(
        checkOfflineSentence('روحت السوبر ماركت'),
        OfflineRefusal.noAmount,
      );
    });
  });

  group('the store on disk', () {
    late Directory folder;

    setUp(() async => folder = await Directory.systemTemp.createTemp('ledger'));
    tearDown(() async => folder.delete(recursive: true));

    test(
      'keeps the outbox across restarts, in the order it was written',
      () async {
        final store = FileLedgerStore(() async => folder);
        await store.write(
          StoredLedger(
            accountKey: 'phone:42',
            outbox: [
              OutboxItem(
                id: 'a',
                text: 'قهوة 50',
                createdAt: DateTime(2026, 10, 19, 9),
              ),
              OutboxItem(
                id: 'b',
                text: 'أوبر 120',
                createdAt: DateTime(2026, 10, 19, 10),
                // Caught mid-send when the app closed: sent again.
                state: OutboxState.sending,
              ),
            ],
          ),
        );

        final read = await FileLedgerStore(() async => folder).read();
        expect(read.accountKey, 'phone:42');
        expect([for (final item in read.outbox) item.id], ['a', 'b']);
        expect(read.outbox.last.state, OutboxState.queued);
      },
    );

    test('an unreadable file counts as empty', () async {
      await File('${folder.path}${Platform.pathSeparator}ledger.json')
          .writeAsString('{not json');
      expect(
        (await FileLedgerStore(() async => folder).read()).outbox,
        isEmpty,
      );
    });

    test('stale cached read-models are dropped without wiping pending outbox or removals', () async {
      await File('${folder.path}${Platform.pathSeparator}ledger.json')
          .writeAsString(
            '{"version":1,"accountKey":"phone:42",'
            '"outbox":[{"id":"keep-1","text":"قهوة 50","createdAt":"2026-10-19T09:00:00.000Z","state":"queued"}],'
            '"removals":[{"kind":"entry","id":99}],'
            '"recent":{"items":[{"id":1,"category":"أكل"}],"nextCursor":null},'
            '"summaryMonth":"2026-10",'
            '"summary":{"totalIncome":100},'
            '"statsByMonth":{"2026-10":{"totalIncome":100}},'
            '"wallets":[{"id":1,"name":"كارت"}]}',
          );

      final read = await FileLedgerStore(() async => folder).read();
      expect(read.accountKey, 'phone:42');
      expect(read.outbox.map((item) => item.id), ['keep-1']);
      expect(read.removals, [(kind: RemovalKind.entry, id: 99)]);
      expect(read.recent, isNull);
      expect(read.summary, isNull);
      expect(read.statsByMonth, isEmpty);
      expect(read.wallets, isNull);
    });
  });

  group('recording without internet', () {
    testWidgets(
      'keeps a sentence queued when a provider is unavailable and flushes it on recovery',
      (tester) async {
        var unavailable = true;
        final api = FakeApi()
          ..answer('ai.parseExpense', (_) {
            if (unavailable) {
              throw const TrpcFailure('SERVICE_UNAVAILABLE', 503, 'جرّب تاني');
            }
            return _parsed('auto_save', [_item(50, 'أكل وشرب')]);
          })
          ..answer('expense.create', (_) => {'id': 77});
        final app = await _signedIn(tester, api);
        await _send(tester, 'قهوة 50');

        final waiting = app.ledgerStore.ledger.outbox.single;
        expect(waiting.text, 'قهوة 50');
        expect(waiting.state, OutboxState.queued);
        expect(waiting.message, 'جرّب تاني');
        expect(
          find.byType(TextField).evaluate().single.widget,
          isA<TextField>().having(
            (field) => field.controller?.text,
            'text',
            isEmpty,
          ),
        );
        expect(api.paths, isNot(contains('expense.create')));

        unavailable = false;
        app.connection.add(true);
        await tester.pumpAndSettle();
        expect(
          api.lastInput('expense.create'),
          containsPair('clientRequestId', waiting.id),
        );
        expect(app.ledgerStore.ledger.outbox, isEmpty);
      },
    );

    testWidgets(
      'transient server errors stop draining, keep every waiting entry queued, and flush them automatically on recovery',
      (tester) async {
        for (final failure in const [
          TrpcFailure('SERVICE_UNAVAILABLE', 503, 'جرّب تاني'),
          TrpcFailure(
            'TOO_MANY_REQUESTS',
            429,
            'طلبات كتير.',
            retryAfterSeconds: 30,
          ),
          TrpcFailure(
            'FORBIDDEN',
            403,
            'وصلت لحد التسجيلات النهارده.',
            limitKind: 'daily_recordings',
          ),
          TrpcFailure('MALFORMED_RESPONSE', 200, 'صفحة دخول'),
        ]) {
          var failing = true;
          final saved = <String>[];
          final api = FakeApi()
            ..answer('ai.parseExpense', (input) {
              if (failing) throw failure;
              final text = (input! as Map)['text'] as String;
              return _parsed('auto_save', [_item(50, text)]);
            })
            ..answer('expense.create', (input) {
              saved.add((input! as Map)['rawText'] as String);
              return {'id': saved.length};
            });
          final app = await _signedIn(tester, api);

          api.offline = true;
          await _send(tester, 'قهوة 50');
          await _send(tester, 'أوبر 120');
          await _send(tester, 'عيش 10');
          expect(app.ledgerStore.ledger.outbox, hasLength(3));

          api.offline = false;
          app.connection.add(true);
          await tester.pumpAndSettle();

          // Stopped at the first transient failure instead of spending all three entries.
          expect(
            api.paths.where((p) => p == 'ai.parseExpense'),
            hasLength(1),
            reason: 'should stop drain on ${failure.code}',
          );
          expect(
            app.ledgerStore.ledger.outbox.every(
              (item) => item.state == OutboxState.queued,
            ),
            isTrue,
            reason: 'all items stay queued on ${failure.code}',
          );

          // Once healthy, reconnect flushes all three with no tap.
          failing = false;
          app.connection.add(false);
          await tester.pump();
          app.connection.add(true);
          await tester.pumpAndSettle();

          expect(app.ledgerStore.ledger.outbox, isEmpty);
          expect(saved, ['قهوة 50', 'أوبر 120', 'عيش 10']);

          await tester.pumpWidget(const SizedBox.shrink());
          await tester.pump();
        }
      },
    );

    testWidgets(
      'a 400 content refusal marks only that waiting entry failed and continues draining the rest',
      (tester) async {
        final saved = <String>[];
        final api = FakeApi()
          ..answer('ai.parseExpense', (input) {
            final text = (input! as Map)['text'] as String;
            if (text == 'جملة غلط 50') {
              throw const TrpcFailure('BAD_REQUEST', 400, 'الجملة مش مفهومة.');
            }
            return _parsed('auto_save', [_item(120, 'مواصلات')]);
          })
          ..answer('expense.create', (input) {
            saved.add((input! as Map)['rawText'] as String);
            return {'id': saved.length};
          });
        final app = await _signedIn(tester, api);

        api.offline = true;
        await _send(tester, 'جملة غلط 50');
        await _send(tester, 'أوبر 120');

        api.offline = false;
        app.connection.add(true);
        await tester.pumpAndSettle();

        expect(saved, ['أوبر 120']);
        expect(app.ledgerStore.ledger.outbox, hasLength(1));
        expect(app.ledgerStore.ledger.outbox.single.state, OutboxState.failed);
        expect(
          app.ledgerStore.ledger.outbox.single.message,
          'الجملة مش مفهومة.',
        );
      },
    );

    testWidgets(
      'a 401 session expiry stops draining and leaves every waiting entry queued',
      (tester) async {
        final api = FakeApi()
          ..answer(
            'ai.parseExpense',
            (_) => throw const TrpcFailure(
              'UNAUTHORIZED',
              401,
              'الجلسة خلصت. سجّل دخولك تاني.',
            ),
          );
        final app = await _signedIn(tester, api);

        api.offline = true;
        await _send(tester, 'قهوة 50');
        await _send(tester, 'أوبر 120');
        expect(app.ledgerStore.ledger.outbox, hasLength(2));

        api.offline = false;
        app.connection.add(true);
        await tester.pumpAndSettle();

        expect(api.paths.where((p) => p == 'ai.parseExpense'), hasLength(1));
        expect(app.ledgerStore.ledger.outbox, hasLength(2));
        expect(
          app.ledgerStore.ledger.outbox.every(
            (item) => item.state == OutboxState.queued,
          ),
          isTrue,
        );
      },
    );

    testWidgets(
      'reconciles lost review save when an item is removed: deletes removed row and keeps the other without duplicating',
      (tester) async {
        final serverRows = <int, Map<String, Object?>>{};
        var nextId = 1;
        var batchCalls = 0;
        final api = FakeApi()
          ..answer(
            'ai.parseExpense',
            (_) => _parsed('review', [_item(10, 'قهوة'), _item(20, 'عيش')]),
          )
          ..answer('expense.batchCreate', (input) {
            final ids = <int>[];
            for (final raw in input! as List) {
              final row = Map<String, Object?>.from(raw as Map);
              final id = nextId++;
              serverRows[id] = sampleLedgerEntry(
                id: id,
                amount: row['amount']!,
                type: row['type']! as String,
                category: row['category']! as String,
                subCategory: row['subCategory'] as String?,
                description: row['description'] as String?,
                date: '2026-12-16T10:00:00.000Z',
                clientRequestId: row['clientRequestId'] as String?,
              );
              ids.add(id);
            }
            if (++batchCalls == 1) throw http.ClientException('Lost reply');
            return {'ids': ids};
          })
          ..answer('expense.byClientRequestIds', (input) {
            final keys = ((input! as Map)['clientRequestIds'] as List)
                .cast<String>()
                .toSet();
            return [
              for (final row in serverRows.values)
                if (keys.contains(row['clientRequestId'])) row,
            ];
          })
          ..answer('expense.delete', (input) {
            serverRows.remove((input! as Map)['id']);
            return {'success': true};
          });

        final app = await _signedIn(tester, api);
        await _send(tester, 'قهوة 10 وعيش 20');
        // First Save: server stores both [10, 20], then reply is lost.
        await tester.tap(find.text('احفظ'));
        await tester.pumpAndSettle();
        expect(serverRows.values.map((r) => r['amount']), [10, 20]);
        expect(app.ledgerStore.ledger.outbox, hasLength(1));
        expect(
          app.ledgerStore.ledger.outbox.single.state,
          OutboxState.needsYou,
        );

        // Reopen review, remove coffee (first item), tap Save -> deletes coffee, keeps bread.
        await tester.tap(find.text('قهوة 10 وعيش 20'));
        await tester.pumpAndSettle();
        await tester.tap(find.byTooltip('شيل العملية دي').first);
        await tester.pumpAndSettle();
        await tester.tap(find.text('احفظ'));
        await tester.pumpAndSettle();

        expect(app.ledgerStore.ledger.outbox, isEmpty);
        expect(serverRows.values.map((r) => r['amount']).toList(), [20]);
        expect(api.paths, isNot(contains('expense.create')));
      },
    );

    testWidgets(
      'an entry of today after midnight in Cairo, saved before its answer was lost, is not edited again',
      (tester) async {
        const at = '2026-12-23T22:30:00.000Z';
        final api = FakeApi()
          ..answer(
            'expense.byClientRequestIds',
            (_) => [
              sampleLedgerEntry(
                id: 5,
                amount: 40,
                category: 'أكل وشرب',
                subCategory: 'عام',
                description: 'قهوة',
                date: at,
                clientRequestId: 'a',
              ),
            ],
          )
          ..answer('expense.update', (_) => {'success': true});
        final app = await _signedIn(tester, api);
        await app.container.read(outboxProvider.future);
        final saved = await app.container
            .read(outboxProvider.notifier)
            .confirm(
              OutboxItem(
                id: 'a',
                text: 'قهوة 40',
                createdAt: DateTime.parse(at),
                state: OutboxState.needsYou,
                attemptedRequestIds: const ['a'],
                parse: ParseResult(
                  decision: ParseDecision.review,
                  items: [
                    const ParsedItem(
                      amount: 40,
                      type: 'expense',
                      category: 'أكل وشرب',
                      subCategory: 'عام',
                      description: 'قهوة',
                      date: at,
                    ).withClientRequestId('a').withBusinessId(42),
                  ],
                ),
              ),
            );
        expect(saved.ids, [5]);
        expect(api.paths, isNot(contains('expense.update')));
        expect(api.paths, isNot(contains('expense.create')));
      },
    );

    test('an item keeps its request id and its business through each copy', () {
      const item = ParsedItem(amount: 1, type: 'expense', category: 'عام');
      for (final copy in [
        item.withClientRequestId('a').withBusinessId(42),
        item.withBusinessId(42).withClientRequestId('a'),
      ]) {
        final kept = ParsedItem.fromJson(copy.corrected(amount: 2).toJson());
        expect((kept.clientRequestId, kept.businessId), ('a', 42));
      }
    });

    testWidgets(
      'reconciles lost review save when the amount is corrected: updates the saved row instead of keeping the old amount',
      (tester) async {
        final serverRows = <int, Map<String, Object?>>{};
        var createCalls = 0;
        final api = FakeApi()
          ..answer(
            'ai.parseExpense',
            (_) => _parsed('review', [_item(100, 'أكل وشرب')]),
          )
          ..answer('expense.create', (input) {
            final row = Map<String, Object?>.from(input! as Map);
            serverRows[1] = sampleLedgerEntry(
              id: 1,
              amount: row['amount']!,
              type: row['type']! as String,
              category: row['category']! as String,
              subCategory: row['subCategory'] as String?,
              description: row['description'] as String?,
              date: '2026-12-16T10:00:00.000Z',
              clientRequestId: row['clientRequestId'] as String?,
            );
            if (++createCalls == 1) throw http.ClientException('Lost reply');
            return {'id': 1};
          })
          ..answer('expense.byClientRequestIds', (input) {
            final keys = ((input! as Map)['clientRequestIds'] as List)
                .cast<String>()
                .toSet();
            return [
              for (final row in serverRows.values)
                if (keys.contains(row['clientRequestId'])) row,
            ];
          })
          ..answer('expense.update', (input) {
            final map = input! as Map;
            final existing = serverRows[map['id']];
            if (existing != null && map['amount'] != null) {
              existing['amount'] = map['amount'];
            }
            return {'success': true};
          });

        final app = await _signedIn(tester, api);
        await _send(tester, 'غدا 100');
        await tester.tap(find.text('احفظ'));
        await tester.pumpAndSettle();
        expect(serverRows[1]!['amount'], 100);

        // Reopen, edit 100 -> 150, save -> server row becomes 150.
        await tester.tap(find.text('غدا 100'));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const ValueKey('review-item-0')));
        await tester.pumpAndSettle();
        await tester.enterText(
          find.byKey(const ValueKey('review-fix-amount')),
          '150',
        );
        await tester.tap(find.text('تمام'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('احفظ'));
        await tester.pumpAndSettle();

        expect(app.ledgerStore.ledger.outbox, isEmpty);
        expect(serverRows.values.map((r) => r['amount']).toList(), [150]);
        expect(find.textContaining('150'), findsWidgets);
      },
    );

    testWidgets(
      'reconciles lost auto-save before editing from the outbox so the entry is never saved twice',
      (tester) async {
        final serverRows = <int, Map<String, Object?>>{};
        final api = FakeApi()
          ..answer(
            'ai.parseExpense',
            (_) => _parsed('auto_save', [_item(50, 'أكل وشرب')]),
          )
          ..answer('expense.create', (input) {
            final row = Map<String, Object?>.from(input! as Map);
            serverRows[1] = sampleLedgerEntry(
              id: 1,
              amount: row['amount']!,
              type: row['type']! as String,
              category: row['category']! as String,
              subCategory: row['subCategory'] as String?,
              description: row['description'] as String?,
              date: '2026-12-16T10:00:00.000Z',
              clientRequestId: row['clientRequestId'] as String?,
            );
            throw http.ClientException('Lost reply');
          })
          ..answer('expense.byClientRequestIds', (input) {
            final keys = ((input! as Map)['clientRequestIds'] as List)
                .cast<String>()
                .toSet();
            return [
              for (final row in serverRows.values)
                if (keys.contains(row['clientRequestId'])) row,
            ];
          });

        final app = await _signedIn(tester, api);
        await _send(tester, 'قهوة 50');
        expect(serverRows.values.map((r) => r['amount']).toList(), [50]);
        expect(app.ledgerStore.ledger.outbox, hasLength(1));

        // Open the waiting item and tap "عدّل الجملة": server check sees it is already saved.
        await tester.tap(find.text('قهوة 50'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('عدّل الجملة'));
        await tester.pumpAndSettle();

        expect(app.ledgerStore.ledger.outbox, isEmpty);
        expect(
          tester.widget<TextField>(find.byType(TextField)).controller?.text,
          isEmpty,
        );
        expect(serverRows.values.map((r) => r['amount']).toList(), [50]);
      },
    );

    testWidgets(
      'sends the original writing time (recordedAt) to parse and save when an offline entry flushes the next day',
      (tester) async {
        final writtenAt = DateTime.utc(2026, 11, 30, 21, 50); // 23:50 Cairo
        final flushedAt = DateTime.utc(2026, 12, 1, 7, 0); // 09:00 Cairo
        final api = FakeApi()
          ..answer(
            'ai.parseExpense',
            (_) => _parsed('auto_save', [_item(60, 'مواصلات')]),
          )
          ..answer('expense.create', (_) => {'id': 88});
        final app = await _signedIn(tester, api);

        api.offline = true;
        await withClock(Clock.fixed(writtenAt), () async {
          await _send(tester, 'تاكسي 60');
        });
        expect(app.ledgerStore.ledger.outbox, hasLength(1));

        api.offline = false;
        await withClock(Clock.fixed(flushedAt), () async {
          app.connection.add(true);
          await tester.pumpAndSettle();
        });

        expect(app.ledgerStore.ledger.outbox, isEmpty);
        expect(
          api.lastInput('ai.parseExpense'),
          containsPair('recordedAt', writtenAt.toIso8601String()),
        );
        expect(
          api.lastInput('expense.create'),
          containsPair('recordedAt', writtenAt.toIso8601String()),
        );
      },
    );

    testWidgets(
      'keeps the same reading and request ids after a lost save reply',
      (tester) async {
        final api = FakeApi();
        var writeCount = 0;
        api.answer(
          'ai.parseExpense',
          (_) => _parsed('auto_save', [
            _item(50, 'أكل وشرب'),
            _item(20, 'مواصلات'),
          ]),
        );
        api.answer('expense.batchCreate', (_) {
          if (++writeCount == 1) throw http.ClientException('Lost reply');
          return {
            'ids': [77, 78],
          };
        });
        final app = await _signedIn(tester, api);
        await _send(tester, 'قهوة 50 ومواصلات 20');

        final waiting = app.ledgerStore.ledger.outbox.single;
        expect(waiting.state, OutboxState.queued);
        expect(waiting.parse?.classificationLogId, 901);

        app.connection.add(true);
        await tester.pumpAndSettle();
        expect(app.ledgerStore.ledger.outbox, isEmpty);
        expect(
          api.paths.where((path) => path == 'ai.parseExpense'),
          hasLength(1),
        );
        final writes = api.calls
            .where((call) => call.path == 'expense.batchCreate')
            .map((call) => call.input)
            .toList();
        expect(writes, hasLength(2));
        expect(writes.first, writes.last);
        final inputs = writes.first! as List;
        expect(inputs.map((input) => (input as Map)['clientRequestId']), [
          '${waiting.id}:0',
          '${waiting.id}:1',
        ]);
      },
    );

    testWidgets('books a complete item and opens the first server question', (
      tester,
    ) async {
      var booked = false;
      final questions = [
        {'id': 91, 'question': 'الدواء كان بكام؟'},
        {'id': 92, 'question': 'المياه كانت بكام؟'},
      ];
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => {
            ..._parsed('review', [_item(300, 'إنترنت')]),
            'partialReady': true,
          },
        )
        ..answer('expense.commitPartialReading', (_) {
          booked = true;
          return {
            'savedIds': [77],
            'questions': questions,
          };
        })
        ..answer(
          'expense.getPendingClarifications',
          (_) => booked ? questions : [],
        )
        ..answer('expense.delete', (_) => {'success': true});
      final app = await _signedIn(tester, api);
      await _send(tester, 'دفعت 300 نت واشتريت دوا ودفعت الميه');

      expect(
        api.lastInput('ai.parseExpense'),
        containsPair('partialBooking', true),
      );
      expect(api.lastInput('expense.commitPartialReading'), {
        'classificationLogId': 901,
      });
      expect(api.paths, isNot(contains('expense.create')));
      expect(api.paths, isNot(contains('expense.batchCreate')));
      expect(app.ledgerStore.ledger.outbox, isEmpty);
      expect(find.text('الدواء كان بكام؟'), findsWidgets);
      await tester.tap(find.text('بعدين'));
      await tester.pumpAndSettle();
      // 2 waiting questions collapse to one summary card on Home; tapping reveals both.
      expect(
        find.byKey(const ValueKey('pending-tray-summary')),
        findsOneWidget,
      );
      expect(find.textContaining('إنترنت'), findsWidgets);
      await tester.tap(find.text('تراجع'));
      await tester.pumpAndSettle();
      expect(api.lastInput('expense.delete'), {'id': 77});

      await tester.tap(find.byKey(const ValueKey('pending-tray-summary')));
      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('pending-clarification-91')),
        findsOneWidget,
      );
      expect(
        find.byKey(const ValueKey('pending-clarification-92')),
        findsOneWidget,
      );
    });

    testWidgets('retries a lost partial booking reply with the persisted log', (
      tester,
    ) async {
      var attempts = 0;
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => {
            ..._parsed('review', [_item(300, 'إنترنت')]),
            'partialReady': true,
          },
        )
        ..answer('expense.commitPartialReading', (_) {
          if (++attempts == 1) throw http.ClientException('Lost reply');
          return {
            'savedIds': [77],
            'questions': <Object?>[],
          };
        });
      final app = await _signedIn(tester, api);
      await _send(tester, 'دفعت 300 نت واشتريت دوا');
      final waiting = OutboxItem.fromJson(
        app.ledgerStore.ledger.outbox.single.toJson(),
      );
      expect(waiting.state, OutboxState.queued);
      expect(waiting.parse?.partialReady, true);
      expect(waiting.parse?.classificationLogId, 901);

      app.connection.add(true);
      await tester.pumpAndSettle();
      expect(app.ledgerStore.ledger.outbox, isEmpty);
      expect(
        api.paths.where((path) => path == 'ai.parseExpense'),
        hasLength(1),
      );
      final writes = api.calls
          .where((call) => call.path == 'expense.commitPartialReading')
          .map((call) => call.input)
          .toList();
      expect(writes, [
        {'classificationLogId': 901},
        {'classificationLogId': 901},
      ]);
      expect(find.textContaining('إنترنت'), findsWidgets);
    });

    testWidgets(
      'a sentence is kept, shown at once, and saved when the internet returns',
      (tester) async {
        final api = FakeApi()
          ..answer(
            'ai.parseExpense',
            (_) => _parsed('auto_save', [_item(50, 'أكل وشرب')]),
          )
          ..answer('expense.create', (_) => {'id': 77});
        final app = await _signedIn(tester, api);

        api.offline = true;
        await _send(tester, 'قهوة 50');

        expect(
          find.text('النت فاصل. حفظناها هنا وهنبعتها أول ما يرجع.'),
          findsOneWidget,
        );
        expect(find.text('قهوة 50'), findsOneWidget);
        expect(find.text('مستنية النت'), findsOneWidget);
        expect(
          find.text('النت فاصل. اللي بتسجّله بيتحفظ هنا وهيتبعت لما يرجع.'),
          findsOneWidget,
        );
        expect(app.ledgerStore.ledger.outbox, hasLength(1));
        final requestId = app.ledgerStore.ledger.outbox.single.id;

        api.offline = false;
        app.connection.add(true);
        await tester.pumpAndSettle();

        expect(app.ledgerStore.ledger.outbox, isEmpty);
        expect(find.text('مستنية النت'), findsNothing);
        final saved = api.lastInput('expense.create')! as Map<String, Object?>;
        // The save carries the sentence's own id, so a retry after a lost answer is stored once.
        expect(saved['clientRequestId'], requestId);
        expect(
          find.text('النت فاصل. اللي بتسجّله بيتحفظ هنا وهيتبعت لما يرجع.'),
          findsNothing,
        );
      },
    );

    testWidgets('sentences are sent in the order they were written', (
      tester,
    ) async {
      final read = <String>[];
      final api = FakeApi()
        ..answer('ai.parseExpense', (input) {
          read.add((input! as Map)['text'] as String);
          return _parsed('auto_save', [_item(10, 'أكل وشرب')]);
        })
        ..answer('expense.create', (_) => {'id': read.length});
      final app = await _signedIn(tester, api);

      api.offline = true;
      await _send(tester, 'قهوة 50');
      await _send(tester, 'أوبر 120');
      api.offline = false;
      app.connection.add(true);
      await tester.pumpAndSettle();

      expect(read, ['قهوة 50', 'أوبر 120']);
    });

    testWidgets(
      'a sentence sent while older ones are still going out waits its turn, and is read once, for its writer',
      (tester) async {
        final api = FakeApi()
          ..answer(
            'ai.parseExpense',
            (input) => (input! as Map)['text'] == 'أوبر 120'
                ? _parsed('auto_save', [_item(120, 'مواصلات')])
                : _parsed('review', [_item(50, 'أكل وشرب')]),
          )
          ..answer('expense.create', (_) => {'id': 5})
          ..answer('localAuth.me', (_) => phoneUser())
          ..offline = true;
        final app = TestApp(token: 'session-token', api: api);
        app.ledgerStore.ledger = StoredLedger(
          accountKey: 'phone:42',
          outbox: [
            OutboxItem(
              id: 'older',
              text: 'أوبر 120',
              createdAt: DateTime(2026, 10, 19, 9),
            ),
          ],
        );
        await app.pump(tester);

        // The network returns, and the older sentence starts going out on a slow line.
        api.offline = false;
        final slow = api.hold('ai.parseExpense');
        app.connection.add(true);
        await tester.pump();
        // Sent while that one is held; no settling, which would let the slow call time out.
        await tester.enterText(find.byType(TextField), 'قهوة 50');
        await tester.tap(find.byTooltip('ابعت'));
        await tester.pump();
        slow.complete();
        await tester.pumpAndSettle();

        final reads = [
          for (final call in api.calls)
            if (call.path == 'ai.parseExpense') (call.input! as Map)['text'],
        ];
        expect(reads, ['أوبر 120', 'قهوة 50']);
        // Read after the older sentence was saved, not alongside it.
        expect(
          api.paths.indexOf('expense.create'),
          lessThan(api.paths.lastIndexOf('ai.parseExpense')),
        );
        // The person who wrote it reviews it now, instead of finding it in the waiting list later.
        expect(find.text('احفظ'), findsOneWidget);
      },
    );

    testWidgets('a sentence without an amount is not kept offline', (
      tester,
    ) async {
      final api = FakeApi();
      final app = await _signedIn(tester, api);

      api.offline = true;
      await _send(tester, 'روحت السوبر ماركت');

      expect(find.textContaining('مش لاقيين مبلغ في الجملة'), findsOneWidget);
      expect(app.ledgerStore.ledger.outbox, isEmpty);
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller?.text,
        'روحت السوبر ماركت',
      );
    });

    testWidgets('the outbox holds no more than the plan allows', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'ai.getUserLimits',
          (_) => {
            'offline': {'limit': 2},
          },
        );
      final app = await _signedIn(tester, api);

      api.offline = true;
      await _send(tester, 'قهوة 50');
      await _send(tester, 'أوبر 120');
      await _send(tester, 'عيش 10 جنيه');

      expect(app.ledgerStore.ledger.outbox, hasLength(2));
      expect(
        find.textContaining('قايمة الأوفلاين مليانة (عمليتين في باقتك)'),
        findsOneWidget,
      );
    });

    testWidgets('a sentence read later for review waits for the person', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'ai.parseExpense',
          (_) => _parsed('review', [_item(50, 'أكل وشرب')]),
        )
        ..answer('expense.create', (_) => {'id': 9});
      final app = await _signedIn(tester, api);

      api.offline = true;
      await _send(tester, 'قهوة 50');
      api.offline = false;
      app.connection.add(true);
      await tester.pumpAndSettle();

      expect(find.text('محتاجة مراجعة منك'), findsOneWidget);
      expect(api.paths, isNot(contains('expense.create')));

      await tester.tap(find.text('قهوة 50'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('احفظ'));
      await tester.pumpAndSettle();

      expect(api.paths, contains('expense.create'));
      expect(app.ledgerStore.ledger.outbox, isEmpty);
      expect(find.text('اتحفظت: 50 ج.م · أكل وشرب'), findsOneWidget);
    });

    testWidgets('the last month and transactions seen stay on screen offline', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'expense.getMonthSummary',
          (_) => {'totalIncome': 0, 'totalExpense': '4250.50', 'count': 12},
        );
      final app = await _signedIn(tester, api);
      expect(find.text('\u20664,250.5\u2069 ج.م'), findsOneWidget);

      api.offline = true;
      app.container.invalidate(outboxProvider);
      await tester.drag(find.byType(ListView).first, const Offset(0, 400));
      await tester.pumpAndSettle();

      expect(find.text('\u20664,250.5\u2069 ج.م'), findsOneWidget);
      expect(
        find.text('النت فاصل. اللي بتسجّله بيتحفظ هنا وهيتبعت لما يرجع.'),
        findsOneWidget,
      );
    });
  });

  group('whose outbox it is', () {
    testWidgets('signing out empties it', (tester) async {
      final api = FakeApi();
      final app = await _signedIn(tester, api);
      api.offline = true;
      await _send(tester, 'قهوة 50');
      expect(app.ledgerStore.ledger.outbox, hasLength(1));

      api.offline = false;
      await tester.tap(find.text('المزيد').last);
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('تسجيل الخروج'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('تسجيل الخروج'));
      await tester.pumpAndSettle();
      expect(find.text('اخرج على أي حال'), findsOneWidget);
      await tester.tap(find.text('اخرج على أي حال'));
      await tester.pumpAndSettle();

      expect(app.ledgerStore.ledger.outbox, isEmpty);
    });

    testWidgets('another account never sends the previous one\'s sentences', (
      tester,
    ) async {
      final api = FakeApi()..answer('expense.create', (_) => {'id': 1});
      final app = TestApp(token: 'session-token', api: api);
      api.answer('localAuth.me', (_) => phoneUser());
      app.ledgerStore.ledger = StoredLedger(
        accountKey: 'phone:7',
        outbox: [
          OutboxItem(
            id: 'x',
            text: 'قهوة 50',
            createdAt: DateTime(2026, 10, 19),
          ),
        ],
      );
      await app.pump(tester);
      await tester.pumpAndSettle();

      expect(app.ledgerStore.ledger.outbox, isEmpty);
      expect(app.ledgerStore.ledger.accountKey, 'phone:42');
      expect(api.paths, isNot(contains('ai.parseExpense')));
      expect(
        find.text(
          'شِلنا عملية واحدة كانت مستنية تتبعت على الحساب اللي قبله عشان ماتتسجلش هنا.',
        ),
        findsOneWidget,
      );
    });
  });
}
