import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/ledger/record_composer.dart';
import 'package:smartspend_app/src/features/limits/limits_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/device_fakes.dart';
import 'support/sample_month.dart';
import 'support/test_app.dart';

void main() {
  testWidgets('shows mic and send buttons in composer', (tester) async {
    final fakeApi = FakeApi();
    fakeApi.answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(fakeApi);
    final app = TestApp(token: 'stored-token', api: fakeApi);
    await app.pump(tester);

    expect(find.byType(RecordComposer), findsOneWidget);
    expect(find.byKey(const Key('voice-mic-button')), findsOneWidget);
    expect(find.byIcon(Icons.mic_rounded), findsOneWidget);
    expect(find.byIcon(Icons.arrow_upward), findsOneWidget);
  });

  testWidgets(
    'in hold mode a long press records and the cancel button discards',
    (tester) async {
      final fakeApi = FakeApi();
      fakeApi.answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(fakeApi);
      final app = TestApp(token: 'stored-token', api: fakeApi);
      await app.pump(tester);
      await _useHoldMode(tester);

      // Long press starts recording (> 500ms for kLongPressTimeout)
      final gesture = await tester.startGesture(
        tester.getCenter(find.byKey(const Key('voice-mic-button'))),
      );
      await tester.pump(const Duration(milliseconds: 600));
      await tester.pump(const Duration(seconds: 1));

      // Shows recording bar
      expect(find.byType(VoiceLevelMeter), findsOneWidget);
      expect(find.text('اسحب للإلغاء'), findsOneWidget);
      expect(find.byKey(const Key('voice-cancel-button')), findsOneWidget);

      // Tap cancel button
      await tester.tap(find.byKey(const Key('voice-cancel-button')));
      await gesture.up();
      await tester.pumpAndSettle();

      // Restores normal composer
      expect(find.byType(VoiceLevelMeter), findsNothing);
      expect(find.byKey(const Key('voice-mic-button')), findsOneWidget);
    },
  );

  testWidgets(
    'recording voice parses and auto-saves transaction with undo toast',
    (tester) async {
      final fakeApi = FakeApi();
      fakeApi.answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(fakeApi);

      fakeApi.answer('ai.parseVoiceExpense', (input) {
        return {
          'text': 'دفعت 150 سوبرماركت',
          'decision': 'auto_save',
          'overallConfidence': 0.95,
          'classificationLogId': 789,
          'items': [
            {
              'amount': 150,
              'type': 'expense',
              'category': 'أكل وشرب',
              'subCategory': 'سوبرماركت',
              'description': 'سوبرماركت',
              'currency': 'EGP',
            },
          ],
        };
      });

      fakeApi.answer('expense.create', (input) {
        return {'id': 101};
      });

      final app = TestApp(token: 'stored-token', api: fakeApi);
      await app.pump(tester);

      // One tap starts, a second tap on the stop button sends.
      await _recordVoice(tester);

      // Verifies parseVoiceExpense was called
      expect(fakeApi.paths, contains('ai.parseVoiceExpense'));
      expect(fakeApi.paths, contains('expense.create'));
      expect(
        fakeApi.lastInput('expense.create'),
        containsPair('source', 'voice'),
      );

      // Verifies undo toast was announced
      expect(find.textContaining('150'), findsOneWidget);
      expect(find.text('تراجع'), findsOneWidget);
    },
  );

  testWidgets('a voice question with no items can be answered after restart', (
    tester,
  ) async {
    final fakeApi = FakeApi()
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer(
        'ai.parseVoiceExpense',
        (_) => {
          'text': 'دفعت الكهربا',
          'decision': 'clarify',
          'items': <Object?>[],
          'clarificationQuestion': 'دفعت كام؟',
          'clarificationId': 32,
        },
      )
      ..answer(
        'expense.answerClarification',
        (_) => {
          'success': true,
          'saved': [
            {'id': 88, 'amount': 500, 'category': 'فواتير', 'type': 'expense'},
          ],
        },
      );
    answerSampleMonth(fakeApi);
    final app = TestApp(token: 'stored-token', api: fakeApi);
    await app.pump(tester);
    await _recordVoice(tester);

    expect(find.text('دفعت كام؟'), findsWidgets);
    await tester.tap(find.text('بعدين'));
    await tester.pumpAndSettle();
    final saved = app.ledgerStore.ledger.toJson();
    expect(saved.toString(), isNot(contains('دفعت الكهربا')));
    expect(app.ledgerStore.ledger.outbox.single.state, OutboxState.needsYou);

    await tester.pumpWidget(const SizedBox.shrink());
    final restarted = TestApp(token: 'stored-token', api: fakeApi);
    restarted.ledgerStore.ledger = StoredLedger.fromJson(saved);
    await restarted.pump(tester);
    // Persisted voice question shows the actual question instead of a vague label.
    expect(find.text('دفعت كام؟'), findsOneWidget);
    await tester.tap(find.text('دفعت كام؟'));
    await tester.pumpAndSettle();
    expect(find.text('دفعت كام؟'), findsWidgets);
    await tester.enterText(find.byType(TextField).last, '500');
    await tester.tap(find.text('ابعت الرد'));
    await tester.pumpAndSettle();

    expect(fakeApi.lastInput('expense.answerClarification'), {
      'clarificationId': 32,
      'answer': '500',
    });
    expect(restarted.ledgerStore.ledger.outbox, isEmpty);
  });

  testWidgets('voice partial booking survives a lost reply and restart', (
    tester,
  ) async {
    var attempts = 0;
    final fakeApi = FakeApi()..answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(fakeApi);
    fakeApi
      ..answer(
        'ai.parseVoiceExpense',
        (_) => {
          'text': 'دفعت 150 سوبرماركت ودفعت الكهربا',
          'decision': 'review',
          'classificationLogId': 789,
          'partialReady': true,
          'items': [
            {'amount': 150, 'type': 'expense', 'category': 'أكل وشرب'},
          ],
        },
      )
      ..answer('expense.commitPartialReading', (_) {
        if (++attempts == 1) throw http.ClientException('Lost reply');
        return {
          'savedIds': [101],
          'questions': [
            {'id': 32, 'question': 'الكهربا كانت بكام؟'},
          ],
        };
      })
      ..answer('expense.getPendingClarifications', (_) {
        if (attempts < 2) return <Object?>[];
        return [
          {'id': 32, 'question': 'الكهربا كانت بكام؟'},
        ];
      });
    final app = TestApp(token: 'stored-token', api: fakeApi);
    await app.pump(tester);
    await _recordVoice(tester);

    expect(
      fakeApi.lastInput('ai.parseVoiceExpense'),
      containsPair('partialBooking', true),
    );
    final stored = app.ledgerStore.ledger.toJson();
    expect(
      stored.toString(),
      isNot(contains('دفعت 150 سوبرماركت ودفعت الكهربا')),
    );
    expect(
      app.ledgerStore.ledger.outbox.single.parse?.classificationLogId,
      789,
    );
    expect(app.ledgerStore.ledger.outbox.single.state, OutboxState.queued);

    await tester.pumpWidget(const SizedBox.shrink());
    final restarted = TestApp(token: 'stored-token', api: fakeApi);
    restarted.ledgerStore.ledger = StoredLedger.fromJson(stored);
    await restarted.pump(tester);

    expect(restarted.ledgerStore.ledger.outbox, isEmpty);
    expect(
      fakeApi.paths.where((path) => path == 'ai.parseVoiceExpense'),
      hasLength(1),
    );
    expect(
      fakeApi.calls
          .where((call) => call.path == 'expense.commitPartialReading')
          .map((call) => call.input),
      [
        {'classificationLogId': 789},
        {'classificationLogId': 789},
      ],
    );
    expect(
      find.byKey(const ValueKey('pending-clarification-32')),
      findsOneWidget,
    );
  });

  testWidgets('voice review survives a failed save with the same request id', (
    tester,
  ) async {
    var unavailable = true;
    final fakeApi = FakeApi()
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer(
        'ai.parseVoiceExpense',
        (_) => {
          'text': 'دفعت 150 سوبرماركت',
          'decision': 'review',
          'classificationLogId': 789,
          'items': [
            {'amount': 150, 'type': 'expense', 'category': 'أكل وشرب'},
          ],
        },
      )
      ..answer('expense.create', (_) {
        if (unavailable) {
          throw const TrpcFailure('SERVICE_UNAVAILABLE', 503, 'جرّب تاني');
        }
        return {'id': 101};
      });
    answerSampleMonth(fakeApi);
    final app = TestApp(token: 'stored-token', api: fakeApi);
    await app.pump(tester);
    await _recordVoice(tester);
    await tester.tap(find.text('احفظ'));
    await tester.pumpAndSettle();

    final pending = app.ledgerStore.ledger.outbox.single;
    expect(pending.state, OutboxState.needsYou);
    expect(
      fakeApi.lastInput('expense.create'),
      containsPair('clientRequestId', pending.id),
    );
    expect(find.text('جرّب تاني'), findsOneWidget);

    unavailable = false;
    await tester.tap(find.text('محتاجة مراجعة منك'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('احفظ'));
    await tester.pumpAndSettle();

    expect(
      fakeApi.lastInput('expense.create'),
      containsPair('clientRequestId', pending.id),
    );
    expect(
      fakeApi.paths.where((path) => path == 'ai.parseVoiceExpense'),
      hasLength(1),
    );
    expect(app.ledgerStore.ledger.outbox, isEmpty);
  });

  testWidgets(
    'one tap starts recording by default, and the switch turns hold mode on (Rule 12.2)',
    (tester) async {
      final fakeApi = FakeApi();
      fakeApi.answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(fakeApi);
      final app = TestApp(token: 'stored-token', api: fakeApi);
      await app.pump(tester);

      // Tap mode from the start: no toggling needed.
      expect(find.byIcon(Icons.touch_app_rounded), findsOneWidget);

      // Single tap on mic starts recording
      await tester.tap(find.byKey(const Key('voice-mic-button')));
      await tester.pump(const Duration(milliseconds: 300));

      expect(find.byType(VoiceLevelMeter), findsOneWidget);
      expect(find.byKey(const Key('voice-stop-button')), findsOneWidget);

      // Tap cancel button stops it
      await tester.tap(find.byKey(const Key('voice-cancel-button')));
      await tester.pumpAndSettle();
      expect(find.byType(VoiceLevelMeter), findsNothing);

      // The switch brings hold mode back: a plain tap then only explains, and records nothing.
      await _useHoldMode(tester);
      await tester.tap(find.byKey(const Key('voice-mic-button')));
      await tester.pumpAndSettle();
      expect(app.recorder.isRecording, isFalse);
      expect(find.text('دوس مطوّل على المايك علشان تسجل'), findsOneWidget);
      // The phone keeps the choice.
      expect(app.preferences.preferences.holdToRecord, isTrue);
    },
  );

  testWidgets('a hold mode chosen before opens the app in hold mode', (
    tester,
  ) async {
    final fakeApi = FakeApi();
    fakeApi.answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(fakeApi);
    final app = TestApp(token: 'stored-token', api: fakeApi);
    app.preferences.preferences = const DevicePreferences(holdToRecord: true);
    await app.pump(tester);

    expect(find.byIcon(Icons.gesture_rounded), findsOneWidget);
    await tester.tap(find.byIcon(Icons.gesture_rounded));
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.touch_app_rounded), findsOneWidget);
    expect(app.preferences.preferences.holdToRecord, isFalse);
  });

  testWidgets(
    'a hold released while the microphone is asked for leaves it off',
    (tester) async {
      final fakeApi = FakeApi();
      fakeApi.answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(fakeApi);
      final app = TestApp(
        token: 'stored-token',
        api: fakeApi,
        recorder: FakeAudioRecorderService(hasPermissionByDefault: false),
      );
      await app.pump(tester);
      await _useHoldMode(tester);

      // The first hold opens the explanation; the finger leaves the mic while it is read.
      final gesture = await tester.startGesture(
        tester.getCenter(find.byKey(const Key('voice-mic-button'))),
      );
      await tester.pump(const Duration(milliseconds: 600));
      await tester.pumpAndSettle();
      await gesture.up();
      await tester.pumpAndSettle();
      await tester.tap(find.text('متابعة'));
      await tester.pumpAndSettle();

      expect(app.recorder.isRecording, isFalse);
      expect(find.byType(VoiceLevelMeter), findsNothing);
      expect(find.text('دوس مطوّل على المايك علشان تسجل'), findsOneWidget);
      expect(fakeApi.paths, isNot(contains('ai.parseVoiceExpense')));
    },
  );

  testWidgets('a held recording under a second is not sent', (tester) async {
    final fakeApi = FakeApi();
    fakeApi.answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(fakeApi);
    final app = TestApp(token: 'stored-token', api: fakeApi);
    await app.pump(tester);
    await _useHoldMode(tester);

    final gesture = await tester.startGesture(
      tester.getCenter(find.byKey(const Key('voice-mic-button'))),
    );
    await tester.pump(const Duration(milliseconds: 600));
    await tester.pump(const Duration(milliseconds: 300));
    await gesture.up();
    await tester.pumpAndSettle();

    expect(fakeApi.paths, isNot(contains('ai.parseVoiceExpense')));
    expect(find.byType(UpgradePromptSheet), findsNothing);
    expect(find.textContaining('التسجيل كان قصير قوي'), findsOneWidget);
    expect(app.recorder.isRecording, isFalse);
  });

  testWidgets('two quick taps send nothing and explain the tap', (
    tester,
  ) async {
    final fakeApi = FakeApi();
    fakeApi.answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(fakeApi);
    final app = TestApp(token: 'stored-token', api: fakeApi);
    await app.pump(tester);

    await tester.tap(find.byKey(const Key('voice-mic-button')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.tap(find.byKey(const Key('voice-stop-button')));
    await tester.pumpAndSettle();

    expect(fakeApi.paths, isNot(contains('ai.parseVoiceExpense')));
    expect(find.textContaining('ودوس عليه تاني لما تخلص'), findsOneWidget);
    expect(app.recorder.isRecording, isFalse);
  });

  testWidgets('leaving the app while recording cancels without sending', (
    tester,
  ) async {
    final fakeApi = FakeApi();
    fakeApi.answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(fakeApi);
    final app = TestApp(token: 'stored-token', api: fakeApi);
    await app.pump(tester);

    await tester.tap(find.byKey(const Key('voice-mic-button')));
    await tester.pump();
    await tester.pump(const Duration(seconds: 2));
    expect(app.recorder.isRecording, isTrue);

    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    await tester.pumpAndSettle();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();

    expect(app.recorder.isRecording, isFalse);
    expect(find.byType(VoiceLevelMeter), findsNothing);
    expect(fakeApi.paths, isNot(contains('ai.parseVoiceExpense')));
  });

  testWidgets('moving to another tab while recording cancels it', (
    tester,
  ) async {
    final fakeApi = FakeApi();
    fakeApi.answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(fakeApi);
    final app = TestApp(token: 'stored-token', api: fakeApi);
    await app.pump(tester);

    await tester.tap(find.byKey(const Key('voice-mic-button')));
    await tester.pump();
    await tester.pump(const Duration(seconds: 2));
    expect(app.recorder.isRecording, isTrue);

    await tester.tap(find.text('المزيد').last);
    await tester.pumpAndSettle();

    expect(app.recorder.isRecording, isFalse);
    expect(fakeApi.paths, isNot(contains('ai.parseVoiceExpense')));
  });

  testWidgets('a used-up voice month says so before anything is recorded', (
    tester,
  ) async {
    final fakeApi = FakeApi();
    fakeApi.answer('localAuth.me', (_) => phoneUser());
    fakeApi.answer('pro.myPlan', (_) => {'plan': 'free', 'role': 'user'});
    answerSampleMonth(fakeApi);
    fakeApi.answer(
      'ai.getUserLimits',
      (_) => {
        'voice': {
          'limit': 300,
          'used': 300,
          'remaining': 0,
          'maxPerRequest': 60,
        },
        'offline': {'limit': 3},
      },
    );
    final app = TestApp(token: 'stored-token', api: fakeApi);
    await app.pump(tester);
    await app.container.read(userLimitsProvider.future);

    await tester.tap(find.byKey(const Key('voice-mic-button')));
    await tester.pumpAndSettle();

    expect(find.byType(UpgradePromptSheet), findsOneWidget);
    expect(app.recorder.isRecording, isFalse);
    expect(fakeApi.paths, isNot(contains('ai.parseVoiceExpense')));
  });

  testWidgets(
    'a recording reaching the longest the plan allows is sent, not lost',
    (tester) async {
      final fakeApi = FakeApi();
      fakeApi.answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(fakeApi);
      fakeApi.answer(
        'ai.getUserLimits',
        (_) => {
          'voice': {
            'limit': 300,
            'used': 0,
            'remaining': 300,
            'maxPerRequest': 3,
          },
          'offline': {'limit': 3},
        },
      );
      fakeApi.answer(
        'ai.parseVoiceExpense',
        (_) => {'decision': 'auto_save', 'items': <Object?>[]},
      );
      final app = TestApp(token: 'stored-token', api: fakeApi);
      await app.pump(tester);
      await app.container.read(userLimitsProvider.future);

      await tester.tap(find.byKey(const Key('voice-mic-button')));
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      expect(find.text('00:01'), findsOneWidget);
      await tester.pump(const Duration(seconds: 3));
      await tester.pumpAndSettle();

      final sent = fakeApi.lastInput('ai.parseVoiceExpense')! as Map;
      expect(sent['durationSeconds'], 3);
      expect(app.recorder.isRecording, isFalse);
      expect(find.byKey(const Key('voice-mic-button')), findsOneWidget);
      expect(
        fakeApi.paths.where((path) => path == 'ai.parseVoiceExpense'),
        hasLength(1),
      );
    },
  );

  testWidgets('voice quota limit trigger displays UpgradePromptSheet', (
    tester,
  ) async {
    final fakeApi = FakeApi();
    fakeApi.answer('localAuth.me', (_) => phoneUser());
    fakeApi.answer('pro.myPlan', (_) => {'plan': 'free', 'role': 'user'});
    answerSampleMonth(fakeApi);

    // Backend refuses with quota limit
    fakeApi.answer('ai.parseVoiceExpense', (input) {
      throw const TrpcFailure(
        'FORBIDDEN',
        403,
        'خلّصت وقت التسجيل بالصوت لهذا الشهر',
        limitKind: 'voice_seconds',
      );
    });

    final app = TestApp(token: 'stored-token', api: fakeApi);
    await app.pump(tester);

    // Start and complete recording
    await _recordVoice(tester);

    // Verify upgrade prompt sheet opened
    expect(find.byType(UpgradePromptSheet), findsOneWidget);
    expect(find.text('وقت أطول للتسجيل بالصوت مع برو'), findsOneWidget);
    expect(find.textContaining('خلّصت وقت التسجيل بالصوت'), findsOneWidget);
  });

  testWidgets(
    'daily recording limit FORBIDDEN shows the server message with no voice-seconds Pro offer',
    (tester) async {
      final fakeApi = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'ai.parseVoiceExpense',
          (_) => throw const TrpcFailure(
            'FORBIDDEN',
            403,
            'وصلت لحد التسجيلات الذكية بتاعة النهارده (10). الحد بيتجدد بكرة.',
            limitKind: 'daily_recordings',
          ),
        );
      answerSampleMonth(fakeApi);
      final app = TestApp(token: 'stored-token', api: fakeApi);
      await app.pump(tester);

      await _recordVoice(tester);

      expect(find.byType(UpgradePromptSheet), findsNothing);
      expect(find.textContaining('الحد بيتجدد بكرة'), findsWidgets);
    },
  );

  testWidgets(
    'exhausted daily recordings in userLimits stops the mic before recording starts',
    (tester) async {
      final fakeApi = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'ai.getUserLimits',
          (_) => {
            'voice': {
              'limit': 300,
              'used': 20,
              'remaining': 280,
              'maxPerRequest': 60,
            },
            'recording': {
              'daily': 10,
              'requests': 10,
              'chargedTokens': 5000,
              'reservedTokens': 0,
              'limits': {'daily': 10, 'monthly': 300, 'tokens': 50000},
            },
            'offline': {'limit': 3},
          },
        );
      answerSampleMonth(fakeApi);
      final app = TestApp(token: 'stored-token', api: fakeApi);
      await app.pump(tester);

      await tester.tap(find.byKey(const Key('voice-mic-button')));
      await tester.pumpAndSettle();

      expect(app.recorder.isRecording, isFalse);
      expect(find.byType(UpgradePromptSheet), findsNothing);
      expect(find.textContaining('الحد بيتجدد بكرة'), findsOneWidget);
      expect(fakeApi.paths, isNot(contains('ai.parseVoiceExpense')));
    },
  );

  testWidgets(
    'voice note survives a network blink and 409 conflict using the same requestId and deletes audio once answered',
    (tester) async {
      var voiceCalls = 0;
      final requestIds = <String>[];
      final fakeApi = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer('ai.parseVoiceExpense', (input) {
          final map = input! as Map;
          requestIds.add(map['clientRequestId']! as String);
          voiceCalls++;
          if (voiceCalls == 1) throw http.ClientException('Network blink');
          if (voiceCalls == 2) {
            throw const TrpcFailure(
              'CONFLICT',
              409,
              'لسه بنقرا التسجيل. جرّب كمان شوية.',
              retryAfterSeconds: 15,
            );
          }
          return {
            'text': 'قهوة 50 ومواصلات 20',
            'decision': 'auto_save',
            'classificationLogId': 801,
            'items': [
              {'amount': 50, 'type': 'expense', 'category': 'أكل وشرب'},
              {'amount': 20, 'type': 'expense', 'category': 'مواصلات'},
            ],
          };
        })
        ..answer(
          'expense.batchCreate',
          (_) => {
            'ids': [501, 502],
          },
        );
      answerSampleMonth(fakeApi);
      final app = TestApp(token: 'stored-token', api: fakeApi);
      await app.pump(tester);

      // Recording hits a network blink: kept in outbox with audio in pending store (not in ledger.json).
      await _recordVoice(tester);
      expect(voiceCalls, 1);
      expect(app.ledgerStore.ledger.outbox, hasLength(1));
      final waiting = app.ledgerStore.ledger.outbox.single;
      expect(waiting.state, OutboxState.queued);
      expect(app.voiceStore.contains(waiting.id), isTrue);
      expect(
        app.ledgerStore.ledger.toJson().toString(),
        isNot(contains('AAAA')),
      );

      // First retry hits 409 "still reading": stays queued with the same requestId and audio still kept.
      app.connection.add(true);
      await tester.pumpAndSettle();
      expect(voiceCalls, 2);
      expect(app.ledgerStore.ledger.outbox.single.state, OutboxState.queued);
      expect(app.voiceStore.contains(waiting.id), isTrue);

      // Next retry after app kill/restart finishes with the same requestId, saves, and deletes the audio file.
      final persisted = app.ledgerStore.ledger.toJson();
      await tester.pumpWidget(const SizedBox.shrink());
      final restarted = TestApp(
        token: 'stored-token',
        api: fakeApi,
        voiceStore: app.voiceStore,
      );
      restarted.ledgerStore.ledger = StoredLedger.fromJson(persisted);
      await restarted.pump(tester);

      expect(voiceCalls, 3);
      expect(requestIds.toSet(), {waiting.id});
      expect(restarted.ledgerStore.ledger.outbox, isEmpty);
      expect(restarted.voiceStore.contains(waiting.id), isFalse);
      expect(fakeApi.paths, contains('expense.batchCreate'));
    },
  );

  testWidgets(
    'an unsent voice recording older than 24 hours loses its audio on startup and the person is told',
    (tester) async {
      final fakeApi = FakeApi()..answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(fakeApi);
      final app = TestApp(token: 'stored-token', api: fakeApi);
      await app.voiceStore.write(
        'expired-voice',
        Uint8List.fromList([1, 2, 3]),
      );
      app.ledgerStore.ledger = StoredLedger(
        accountKey: 'phone:42',
        outbox: [
          OutboxItem(
            id: 'expired-voice',
            text: 'تسجيل صوتي',
            createdAt: DateTime.now().subtract(const Duration(hours: 25)),
            state: OutboxState.queued,
            isVoice: true,
            voiceAudio: const VoiceAudioMeta(
              mimeType: 'audio/mp4',
              durationSeconds: 3,
            ),
          ),
        ],
      );
      await app.pump(tester);

      final left = app.ledgerStore.ledger.outbox.single;
      expect(left.state, OutboxState.failed);
      expect(left.lostAudio, isTrue);
      expect(find.textContaining('عدّى عليه يوم'), findsOneWidget);
      expect(app.voiceStore.contains('expired-voice'), isFalse);
      expect(fakeApi.paths, isNot(contains('ai.parseVoiceExpense')));
    },
  );

  testWidgets(
    'unclear voice restatement shows immediate recovery sheet and leaves nothing in outbox',
    (tester) async {
      final fakeApi = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'ai.parseVoiceExpense',
          (_) => {
            'text': 'دفعت قهوة خمسين أو خمسمية',
            'decision': 'clarify',
            'restateSentence': true,
            'askAbout': 'amount',
            'items': <Object?>[],
            'clarificationQuestion': 'مبلغ العملية مش واضح. اكتب العملية كاملة بالمبلغ اللي اتدفع فعلاً.',
          },
        );
      answerSampleMonth(fakeApi);
      final app = TestApp(token: 'stored-token', api: fakeApi);
      await app.pump(tester);
      await _recordVoice(tester);

      // Opt-in flag sent to server; nothing kept in outbox or persisted to ledger.json.
      expect(
        fakeApi.lastInput('ai.parseVoiceExpense'),
        containsPair('skipRestatementClarification', true),
      );
      expect(app.ledgerStore.ledger.outbox, isEmpty);
      expect(
        app.ledgerStore.ledger.toJson().toString(),
        isNot(contains('خمسين أو خمسمية')),
      );

      // Immediate recovery sheet shows heard transcript in memory + 3 clear actions.
      expect(find.text('التسجيل ده ماتسجّلش'), findsOneWidget);
      expect(find.textContaining('دفعت قهوة خمسين أو خمسمية'), findsOneWidget);
      expect(find.text('سجّلها تاني بالصوت'), findsOneWidget);
      expect(find.text('عدّل الكلام'), findsOneWidget);
      expect(find.text('تجاهل'), findsOneWidget);

      // Choosing "Edit the words" prefills the composer so the user fixes just one number.
      await tester.tap(find.byKey(const ValueKey('voice-restate-edit-words')));
      await tester.pumpAndSettle();
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller?.text,
        'دفعت قهوة خمسين أو خمسمية',
      );
      expect(app.ledgerStore.ledger.outbox, isEmpty);
    },
  );

  testWidgets(
    'record again from voice recovery sheet starts one-shot tap recording even in hold mode',
    (tester) async {
      final fakeApi = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'ai.parseVoiceExpense',
          (_) => {
            'text': 'قهوة خمسين أو خمسمية',
            'decision': 'clarify',
            'restateSentence': true,
            'items': <Object?>[],
            'clarificationQuestion': 'مبلغ العملية مش واضح.',
          },
        );
      answerSampleMonth(fakeApi);
      final app = TestApp(token: 'stored-token', api: fakeApi);
      await app.pump(tester);
      await _useHoldMode(tester);
      await _recordVoice(tester, hold: true);

      await tester.tap(
        find.byKey(const ValueKey('voice-restate-record-again')),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pump();

      expect(app.recorder.isRecording, isTrue);
      expect(find.byKey(const Key('voice-stop-button')), findsOneWidget);

      await tester.tap(find.byKey(const Key('voice-cancel-button')));
      await tester.pumpAndSettle();
      expect(app.recorder.isRecording, isFalse);
    },
  );

  testWidgets(
    'clarify sheet dismiss removes outbox item and dismisses server clarification after undo window',
    (tester) async {
      final dismissed = <int>[];
      final fakeApi = FakeApi()
        ..answer('localAuth.me', (_) => phoneUser())
        ..answer(
          'ai.parseVoiceExpense',
          (_) => {
            'text': 'دفعت الكهربا',
            'decision': 'clarify',
            'askAbout': 'amount',
            'items': <Object?>[],
            'clarificationQuestion': '«الكهربا» كان بكام؟',
            'clarificationId': 44,
          },
        )
        ..answer('expense.dismissClarification', (input) {
          if (input is Map && input['clarificationId'] is int) {
            dismissed.add(input['clarificationId'] as int);
          }
          return {'success': true};
        });
      answerSampleMonth(fakeApi);
      final app = TestApp(token: 'stored-token', api: fakeApi);
      await app.pump(tester);
      await _recordVoice(tester);

      // Shows heard context in RAM + numeric keyboard for amount + Remove button.
      expect(find.textContaining('دفعت الكهربا'), findsOneWidget);
      expect(find.text('«الكهربا» كان بكام؟'), findsWidgets);
      final field = tester.widget<TextField>(find.byType(TextField).last);
      expect(
        field.keyboardType,
        const TextInputType.numberWithOptions(decimal: true),
      );

      // Tap Remove in clarify sheet -> hidden with Undo notice.
      await tester.tap(find.byKey(const ValueKey('clarify-dismiss')));
      await tester.pumpAndSettle();
      expect(find.text('اتشال السؤال.'), findsOneWidget);
      expect(find.text('«الكهربا» كان بكام؟'), findsNothing);

      // Undo restores it back to the single compact card without dismissing on server.
      await tester.tap(find.text('تراجع'));
      await tester.pumpAndSettle();
      expect(find.text('«الكهربا» كان بكام؟'), findsOneWidget);
      expect(dismissed, isEmpty);
    },
  );

  testWidgets(
    'typed text restatement keeps text in composer and adds nothing to outbox',
    (tester) async {
      final fakeApi = FakeApi()..answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(fakeApi);
      fakeApi.answer(
        'ai.parseExpense',
        (_) => {
          'text': 'قهوة 50 أو 500',
          'decision': 'clarify',
          'restateSentence': true,
          'items': <Object?>[],
          'clarificationQuestion': 'مبلغ العملية مش واضح. اكتب العملية كاملة بالمبلغ اللي اتدفع فعلاً.',
        },
      );
      final app = TestApp(token: 'stored-token', api: fakeApi);
      await app.pump(tester);

      await tester.enterText(find.byType(TextField), 'قهوة 50 أو 500');
      await tester.tap(find.byTooltip('ابعت'));
      await tester.pumpAndSettle();

      expect(app.ledgerStore.ledger.outbox, isEmpty);
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller?.text,
        'قهوة 50 أو 500',
      );
      expect(find.textContaining('مبلغ العملية مش واضح'), findsOneWidget);
    },
  );
}

/// Records two seconds the way the current mode does: a tap to start and a tap to send, or a hold released.
Future<void> _recordVoice(WidgetTester tester, {bool hold = false}) async {
  if (hold) {
    final gesture = await tester.startGesture(
      tester.getCenter(find.byKey(const Key('voice-mic-button'))),
    );
    await tester.pump(const Duration(milliseconds: 600));
    await tester.pump(const Duration(seconds: 2));
    await gesture.up();
  } else {
    await tester.tap(find.byKey(const Key('voice-mic-button')));
    await tester.pump();
    await tester.pump(const Duration(seconds: 2));
    await tester.tap(find.byKey(const Key('voice-stop-button')));
  }
  await tester.pump();
  await tester.pumpAndSettle();
}

/// Turns the composer's switch from the default tap mode to hold mode.
Future<void> _useHoldMode(WidgetTester tester) async {
  await tester.tap(find.byIcon(Icons.touch_app_rounded));
  await tester.pumpAndSettle();
  expect(find.byIcon(Icons.gesture_rounded), findsOneWidget);
}
