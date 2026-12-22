import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/src/internals.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_app/src/core/install_marker.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/core/providers.dart';
import 'package:smartspend_app/src/features/ai/ai_action_card.dart';
import 'package:smartspend_app/src/features/ai/ai_api.dart';
import 'package:smartspend_app/src/features/ai/ai_chat_view.dart';
import 'package:smartspend_app/src/features/ai/ai_conversations_sheet.dart';
import 'package:smartspend_app/src/features/ai/ai_memories_sheet.dart';
import 'package:smartspend_app/src/features/ai/ai_models.dart';
import 'package:smartspend_app/src/features/ai/ai_providers.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/l10n/app_localizations.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/sample_money.dart';
import 'support/test_app.dart';

class _TestChatMessagesNotifier extends ChatMessagesNotifier {
  @override
  AsyncValue<List<ChatMessage>> build() {
    return AsyncValue.data([
      ChatMessage(
        id: 1,
        role: 'user',
        content: 'صرفت كام على الأكل؟',
        createdAt: DateTime.now(),
      ),
      ChatMessage(
        id: 2,
        role: 'assistant',
        content: 'إجمالي مصاريف الأكل هذا الشهر هو 1200 جنيه.',
        createdAt: DateTime.now(),
      ),
    ]);
  }
}

List<Override> _testOverrides(
  FakeApi fakeApi, [
  List<Override> extra = const [],
]) {
  final trpc = TrpcClient(
    baseUri: Uri.parse('http://localhost'),
    httpClient: fakeApi.client,
  );
  return [
    trpcClientProvider.overrideWithValue(trpc),
    aiApiProvider.overrideWithValue(AiApi(trpc)),
    installMarkerProvider.overrideWithValue(MemoryInstallMarker()),
    preferencesStoreProvider.overrideWithValue(MemoryPreferencesStore()),
    bankCaptureProvider.overrideWithValue(FakeBankCapture()),
    sessionStoreProvider.overrideWithValue(MemorySessionStore('test-token')),
    ...extra,
  ];
}

void main() {
  group('AiChatView & Action Cards Tests (AI-01, AI-02, AI-04)', () {
    testWidgets('renders user and assistant chat bubbles with markdown', (
      tester,
    ) async {
      final fakeApi = FakeApi();

      await tester.pumpWidget(
        ProviderScope(
          overrides: _testOverrides(fakeApi, [
            chatMessagesProvider.overrideWith(_TestChatMessagesNotifier.new),
          ]),
          child: MaterialApp(
            locale: const Locale('ar'),
            supportedLocales: AppLocalizations.supportedLocales,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            home: Scaffold(body: AiChatView()),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('صرفت كام على الأكل؟'), findsOneWidget);
      expect(find.textContaining('1200 جنيه'), findsOneWidget);
    });

    testWidgets('renders action card and handles confirm with debounce', (
      tester,
    ) async {
      final fakeApi = FakeApi();

      int confirmCalls = 0;
      fakeApi.answer('chat.confirmAction', (input) {
        confirmCalls++;
        return {'ok': true, 'message': 'تم تسجيل المصروف'};
      });

      final draft = AiActionDraft(
        id: 'draft_10',
        actionId: 10,
        actionName: 'expense.create',
        summary: 'تسجيل مصروف غداء',
        amounts: const [60.0],
        status: 'pending',
        expiresAt: DateTime.now().add(const Duration(minutes: 5)),
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: _testOverrides(fakeApi),
          child: MaterialApp(
            locale: const Locale('ar'),
            supportedLocales: AppLocalizations.supportedLocales,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            home: Scaffold(
              body: Center(child: AiActionCard(draft: draft)),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('تسجيل مصروف غداء'), findsOneWidget);
      expect(find.byType(AmountText), findsOneWidget);

      // Tap confirm button
      final confirmBtn = find.text('أكد');
      expect(confirmBtn, findsOneWidget);
      await tester.tap(confirmBtn);
      // Immediate second tap should be debounced
      await tester.tap(confirmBtn);
      await tester.pumpAndSettle();

      expect(confirmCalls, 1);
    });

    testWidgets('renders expired action card with disabled actions', (
      tester,
    ) async {
      final fakeApi = FakeApi();

      final expiredDraft = AiActionDraft(
        id: 'draft_expired',
        actionId: 99,
        actionName: 'expense.create',
        summary: 'إضافة بقالة',
        amounts: const [200.0],
        status: 'expired',
        expiresAt: DateTime.now().subtract(const Duration(minutes: 10)),
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: _testOverrides(fakeApi),
          child: MaterialApp(
            locale: const Locale('ar'),
            supportedLocales: AppLocalizations.supportedLocales,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            home: Scaffold(
              body: Center(child: AiActionCard(draft: expiredDraft)),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.textContaining('المدة انتهت'), findsOneWidget);
      expect(find.text('أكد'), findsNothing);
    });

    testWidgets('requires exact phrase confirmation for high-risk action', (
      tester,
    ) async {
      final fakeApi = FakeApi();

      bool confirmedCalled = false;
      fakeApi.answer('chat.confirmAction', (input) {
        confirmedCalled = true;
        return {'ok': true};
      });

      final highRiskDraft = AiActionDraft(
        id: 'draft_wipe',
        actionId: 77,
        actionName: 'action.undo',
        summary: 'مسح جميع المعاملات',
        isHighRisk: true,
        confirmationPhrase: 'أكد مسح كل المعاملات',
        status: 'pending',
        expiresAt: DateTime.now().add(const Duration(minutes: 10)),
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: _testOverrides(fakeApi),
          child: MaterialApp(
            locale: const Locale('ar'),
            supportedLocales: AppLocalizations.supportedLocales,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            home: Scaffold(
              body: Center(child: AiActionCard(draft: highRiskDraft)),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('حساسة'), findsOneWidget);

      // Tap confirm button -> opens phrase dialog
      await tester.tap(find.text('كمّل التأكيد'));
      await tester.pumpAndSettle();

      expect(find.textContaining('علشان تأكد، اكتب'), findsOneWidget);

      // Typing wrong phrase keeps confirm disabled
      final inputField = find.byType(TextField);
      await tester.enterText(inputField, 'عبارة غير صحيحة');
      await tester.pumpAndSettle();

      // Submit button should be disabled
      final dialogConfirm = find.widgetWithText(FilledButton, 'أكد');
      expect(tester.widget<FilledButton>(dialogConfirm).onPressed, isNull);

      // Typing the exact phrase enables button
      await tester.enterText(inputField, 'أكد مسح كل المعاملات');
      await tester.pumpAndSettle();

      expect(tester.widget<FilledButton>(dialogConfirm).onPressed, isNotNull);
      await tester.tap(dialogConfirm);
      await tester.pumpAndSettle();

      expect(confirmedCalled, isTrue);
    });

    testWidgets(
      'shows daily limit error banner with upgrade button on TOO_MANY_REQUESTS',
      (tester) async {
        final fakeApi = FakeApi();
        fakeApi.answer('chat.sendMessage', (_) {
          throw const TrpcFailure(
            'TOO_MANY_REQUESTS',
            429,
            'وصلت للحد الأقصى لرسائل الذكاء الاصطناعي اليومية في باقتك.',
          );
        });

        await tester.pumpWidget(
          ProviderScope(
            overrides: _testOverrides(fakeApi),
            child: MaterialApp(
              locale: const Locale('ar'),
              supportedLocales: AppLocalizations.supportedLocales,
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              home: Scaffold(body: AiChatView()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        // Type message and hit send
        await tester.enterText(find.byType(TextField), 'سؤال جديد');
        await tester.tap(find.byIcon(Icons.arrow_upward_rounded));
        await tester.pumpAndSettle();

        // Daily limit banner is displayed
        expect(
          find.textContaining('وصلت للحد الأقصى لرسائل الذكاء الاصطناعي'),
          findsOneWidget,
        );
        expect(find.text('اشترك في Pro'), findsOneWidget);
        // Composer retains draft text
        expect(find.widgetWithText(TextField, 'سؤال جديد'), findsOneWidget);
      },
    );
  });

  group('Chat review fixes (2026-11-30)', () {
    Widget chat(FakeApi api, {Locale locale = const Locale('ar')}) =>
        ProviderScope(
          overrides: _testOverrides(api),
          child: MaterialApp(
            locale: locale,
            supportedLocales: AppLocalizations.supportedLocales,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            home: Scaffold(body: AiChatView()),
          ),
        );

    testWidgets('a refused message says why and goes back to the composer', (
      tester,
    ) async {
      final api = FakeApi();
      api.answer('chat.sendMessage', (_) {
        throw const TrpcFailure(
          'INTERNAL_SERVER_ERROR',
          500,
          'حصلت مشكلة عندنا. جرّب تاني.',
        );
      });
      await tester.pumpWidget(chat(api));
      await tester.pumpAndSettle();

      await tester.enterText(find.byType(TextField), 'صرفت كام؟');
      await tester.tap(find.byIcon(Icons.arrow_upward_rounded));
      await tester.pumpAndSettle();

      expect(find.text('حصلت مشكلة عندنا. جرّب تاني.'), findsOneWidget);
      expect(find.widgetWithText(TextField, 'صرفت كام؟'), findsOneWidget);
    });

    test(
      'Latin words stay in one run and a Latin line reads left to right',
      () {
        // Word-by-word isolation drew "how much did I spend" as "spend I did much how" in a right-to-left bubble.
        final isolated = AiMarkdownBody.isolateLatin('دفعت Uber Eats 250 جنيه');
        expect(isolated, contains(inlineName('Uber Eats')));
        expect(
          AiMarkdownBody.lineDirection(
            'how much did I spend',
            TextDirection.rtl,
          ),
          TextDirection.ltr,
        );
        expect(
          AiMarkdownBody.lineDirection('دفعت Uber 250', TextDirection.ltr),
          TextDirection.rtl,
        );
      },
    );

    testWidgets('a cancel that did not reach the server says so', (
      tester,
    ) async {
      final api = FakeApi();
      api.answer('chat.cancelAction', (_) {
        throw const TrpcFailure('NOT_FOUND', 404, 'الإجراء ده مش موجود.');
      });
      final draft = AiActionDraft(
        id: 'draft_11',
        actionId: 11,
        actionName: 'expense.create',
        summary: 'تسجيل مصروف قهوة',
        expiresAt: DateTime.now().add(const Duration(minutes: 5)),
      );
      await tester.pumpWidget(
        ProviderScope(
          overrides: _testOverrides(api),
          child: MaterialApp(
            locale: const Locale('ar'),
            supportedLocales: AppLocalizations.supportedLocales,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            home: Scaffold(body: AiActionCard(draft: draft)),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('إلغاء'));
      await tester.pumpAndSettle();

      expect(find.text('الإجراء ده مش موجود.'), findsOneWidget);
    });
  });

  group('The chat opening', () {
    Widget chat(
      FakeApi api, {
      Locale locale = const Locale('ar'),
      List<Override> extra = const [],
    }) => ProviderScope(
      overrides: _testOverrides(api, extra),
      child: MaterialApp(
        locale: locale,
        supportedLocales: AppLocalizations.supportedLocales,
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        home: const Scaffold(body: AiChatView()),
      ),
    );

    FakeApi starters({bool arabic = true}) => FakeApi()
      ..answer('chat.getQuickActions', (_) => sampleStarters(arabic: arabic));

    int asked(FakeApi api) =>
        api.paths.where((path) => path == 'chat.getQuickActions').length;

    ProviderContainer containerOf(WidgetTester tester) =>
        ProviderScope.containerOf(tester.element(find.byType(AiChatView)));

    for (final (language, arabic, heading) in const [
      ('ar', true, 'جرّب تسأل'),
      ('en', false, 'Try asking'),
    ]) {
      testWidgets('shows the four questions with their marks in $language', (
        tester,
      ) async {
        final api = starters(arabic: arabic);
        await tester.pumpWidget(chat(api, locale: Locale(language)));
        await tester.pumpAndSettle();

        expect(find.text(heading), findsOneWidget);
        final rows = tester.widgetList<GroupedRow>(find.byType(GroupedRow));
        expect(
          [for (final row in rows) row.title],
          [for (final s in sampleStarters(arabic: arabic)) s['label']],
        );
        expect(
          [for (final row in rows) row.icon],
          [
            Icons.monitor_heart_outlined,
            Icons.pie_chart_outline_rounded,
            Icons.content_cut_rounded,
            Icons.savings_outlined,
          ],
        );
        for (final row in find.byType(GroupedRow).evaluate()) {
          expect(row.size!.height, greaterThanOrEqualTo(48));
        }
      });
    }

    testWidgets('a tap asks the question itself', (tester) async {
      final api = starters()
        ..answer(
          'chat.sendMessage',
          (_) => {'conversationId': 7, 'response': 'صرفت 1,170 ج.م.'},
        );
      await tester.pumpWidget(chat(api));
      await tester.pumpAndSettle();

      await tester.tap(find.text('فلوسي بتروح فين؟'));
      await tester.pumpAndSettle();

      expect(
        (api.lastInput('chat.sendMessage')! as Map)['message'],
        'فلوسي بتروح فين؟',
      );
    });

    testWidgets('a mark this build does not know is drawn with the default', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer(
          'chat.getQuickActions',
          (_) => [
            {'id': 'x', 'label': 'سؤال', 'prompt': 'سؤال', 'icon': 'new_mark'},
          ],
        );
      await tester.pumpWidget(chat(api));
      await tester.pumpAndSettle();

      expect(
        tester.widget<GroupedRow>(find.byType(GroupedRow)).icon,
        Icons.auto_awesome,
      );
    });

    testWidgets('keeps the rows\' place while they load', (tester) async {
      final api = starters();
      final held = api.hold('chat.getQuickActions');
      await tester.pumpWidget(chat(api));
      // The placeholders pulse for as long as they show, so there is nothing to settle.
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));

      expect(find.byType(Skeleton), findsNWidgets(8));
      final loading = tester.getSize(find.byType(GroupedSection));

      held.complete();
      await tester.pumpAndSettle();

      expect(find.byType(Skeleton), findsNothing);
      expect(tester.getSize(find.byType(GroupedSection)), loading);
    });

    testWidgets('a failure leaves the greeting and the line alone', (
      tester,
    ) async {
      final api = FakeApi()
        ..answer('chat.getQuickActions', (_) {
          throw const TrpcFailure('INTERNAL_SERVER_ERROR', 500, 'حصلت مشكلة.');
        });
      await tester.pumpWidget(chat(api));
      await tester.pumpAndSettle();

      expect(find.text('أهلًا بيك'), findsOneWidget);
      expect(find.textContaining('اسألني عن مصاريفك'), findsOneWidget);
      expect(find.text('جرّب تسأل'), findsNothing);
      expect(find.byType(GroupedRow), findsNothing);
      expect(asked(api), 1);
    });

    for (final (language, name, greeting) in [
      ('ar', ' منى  أحمد ', 'أهلًا يا منى'),
      ('en', 'Sara Ali', 'Hi ${inlineName('Sara')}'),
    ]) {
      testWidgets('greets the person by their first name in $language', (
        tester,
      ) async {
        final api = starters()
          ..answer('localAuth.me', (_) => phoneUser(name: name));
        await tester.pumpWidget(chat(api, locale: Locale(language)));
        await tester.pumpAndSettle();

        expect(find.text(greeting), findsOneWidget);
      });
    }

    for (final (language, text) in const [('ar', 'تمام؟'), ('en', 'ok?')]) {
      testWidgets('a short message makes a short bubble in $language', (
        tester,
      ) async {
        tester.view
          ..physicalSize = const Size(390, 800)
          ..devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        final long = '$text ' * 30;
        final api = starters()
          ..answer(
            'chat.sendMessage',
            (_) => {'conversationId': 7, 'response': long},
          );
        await tester.pumpWidget(chat(api, locale: Locale(language)));
        await tester.pumpAndSettle();
        await tester.enterText(find.byType(TextField), text);
        await tester.tap(find.byIcon(Icons.arrow_upward_rounded));
        await tester.pumpAndSettle();

        final mine = tester.getRect(find.byType(SelectionArea).first);
        expect(mine.width, lessThan(100));
        // On the person's side: the end of the line.
        expect(language == 'ar' ? mine.left : 390 - mine.right, lessThan(40));
        // A long answer still wraps inside the screen.
        final answer = tester.getRect(find.byType(SelectionArea).at(1));
        expect(answer.left, greaterThanOrEqualTo(0));
        expect(answer.right, lessThanOrEqualTo(390));
        expect(answer.height, greaterThan(mine.height * 2));
      });
    }

    for (final (language, figures) in const [
      (
        'ar',
        ['250 ج.م في اليوم', '1,500 ج.م في الشهر', '5 شهور', 'مرتين', '14 مرة'],
      ),
      (
        'en',
        ['250 EGP a day', '1,500 EGP a month', '5 months', 'twice', '14 times'],
      ),
    ]) {
      testWidgets('a card says what each figure counts in $language', (
        tester,
      ) async {
        final api = starters()
          ..answer(
            'chat.sendMessage',
            (_) => {
              'conversationId': 7,
              'response': 'ok',
              'agent': {
                'version': 1,
                'blocks': [
                  {
                    'kind': 'fact',
                    'id': 'f',
                    'title': 't',
                    'items': [
                      {'label': 'a', 'value': 250, 'unit': 'EGP/day'},
                      {'label': 'b', 'value': 1500, 'unit': 'EGP/month'},
                      {'label': 'c', 'value': 5, 'unit': 'months'},
                      {'label': 'd', 'value': 2, 'unit': 'times'},
                      {'label': 'e', 'value': 14, 'unit': 'times'},
                    ],
                  },
                ],
              },
            },
          );
        await tester.pumpWidget(chat(api, locale: Locale(language)));
        await tester.pumpAndSettle();
        await tester.tap(find.byType(GroupedRow).first);
        await tester.pumpAndSettle();

        for (final figure in figures) {
          expect(find.text(figure), findsOneWidget);
        }
      });
    }

    testWidgets('reply chips are readable in both themes', (tester) async {
      for (final theme in [SmartSpendTheme.light(), SmartSpendTheme.dark()]) {
        await tester.pumpWidget(
          MaterialApp(
            theme: theme,
            home: Scaffold(
              body: Center(child: AiReplyChip('آه، يلا', onPressed: () {})),
            ),
          ),
        );
        await tester.pumpAndSettle();

        await expectLater(tester, meetsGuideline(textContrastGuideline));
      }
    });

    testWidgets('asks again for a new conversation and after a change', (
      tester,
    ) async {
      final api = starters();
      await tester.pumpWidget(chat(api));
      await tester.pumpAndSettle();
      final container = containerOf(tester);
      expect(asked(api), 1);

      // The «new conversation» button, on an opening that already shows.
      container.read(chatMessagesProvider.notifier).clearLocal();
      await tester.pumpAndSettle();
      expect(asked(api), 2);

      // Back from a thread to a new conversation.
      api.answer(
        'chat.getConversation',
        (_) => {
          'messages': [
            {'id': 1, 'role': 'user', 'content': 'سؤال قديم'},
          ],
        },
      );
      api.answer('chat.getQuickActions', (_) => <Object?>[]);
      container.read(activeConversationIdProvider.notifier).select(7);
      await tester.pump();
      await tester.pumpAndSettle();
      final before = asked(api);
      container.read(activeConversationIdProvider.notifier).select(null);
      await tester.pumpAndSettle();
      expect(asked(api), before + 1);

      invalidateLedgerContainer(container);
      await tester.pumpAndSettle();
      expect(asked(api), before + 2);
    });

    testWidgets('asks again in the other language, without the old words', (
      tester,
    ) async {
      final api = starters();
      await tester.pumpWidget(chat(api));
      await tester.pumpAndSettle();

      api.answer('chat.getQuickActions', (_) => sampleStarters(arabic: false));
      final held = api.hold('chat.getQuickActions');
      await containerOf(tester)
          .read(languageProvider.notifier)
          .choose(AppLanguage.english);
      await tester.pump();

      expect(find.text('فلوسي بتروح فين؟'), findsNothing);

      held.complete();
      await tester.pumpAndSettle();
      expect(find.text('Where does my money go?'), findsOneWidget);
    });

    testWidgets('a long reply wraps, and goes with the next message', (
      tester,
    ) async {
      tester.view
        ..physicalSize = const Size(360, 700)
        ..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      const long =
          'آه، اعملّي ميزانية للأكل والشرب بالمبلغ اللي قلت عليه من أول الشهر الجاي';
      final api = starters()
        ..answer(
          'chat.sendMessage',
          (_) => {
            'conversationId': 7,
            'response': 'تمام.',
            'agent': {
              'version': 1,
              'blocks': [
                {
                  'kind': 'quick_replies',
                  'replies': [long],
                },
              ],
            },
          },
        );
      await tester.pumpWidget(chat(api));
      await tester.pumpAndSettle();
      await tester.tap(find.text('فلوسي بتروح فين؟'));
      await tester.pumpAndSettle();

      final chip = tester.getRect(find.byType(AiReplyChip));
      expect(chip.height, greaterThan(48));
      expect(chip.left, greaterThanOrEqualTo(0));
      expect(chip.right, lessThanOrEqualTo(360));
      expect(
        chip.bottom,
        lessThanOrEqualTo(tester.getRect(find.byType(TextField)).top),
      );

      api.answer(
        'chat.sendMessage',
        (_) => {'conversationId': 7, 'response': 'حاضر.'},
      );
      await tester.tap(find.byType(AiReplyChip));
      await tester.pumpAndSettle();
      expect(find.byType(AiReplyChip), findsNothing);
    });
  });

  group('AiConversationsSheet & AiMemoriesSheet (AI-03, AI-05)', () {
    testWidgets(
      'AiConversationsSheet displays thread list and switches active thread',
      (tester) async {
        final fakeApi = FakeApi();
        fakeApi.answer('chat.getConversations', (_) {
          return [
            {
              'id': 101,
              'title': 'محادثة ميزانية رمضان',
              'createdAt': '2026-10-25T12:00:00Z',
            },
            {
              'id': 102,
              'title': 'تحليل فواتير البيت',
              'createdAt': '2026-10-26T14:00:00Z',
            },
          ];
        });

        late ProviderContainer container;
        await tester.pumpWidget(
          ProviderScope(
            overrides: _testOverrides(fakeApi),
            child: Consumer(
              builder: (context, ref, _) {
                container = ProviderScope.containerOf(context);
                return MaterialApp(
                  locale: const Locale('ar'),
                  supportedLocales: AppLocalizations.supportedLocales,
                  localizationsDelegates:
                      AppLocalizations.localizationsDelegates,
                  home: Scaffold(
                    body: Builder(
                      builder: (sheetCtx) => ElevatedButton(
                        onPressed: () => AiConversationsSheet.show(sheetCtx),
                        child: const Text('افتح المحادثات'),
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
        );
        await tester.pumpAndSettle();

        await tester.tap(find.text('افتح المحادثات'));
        await tester.pumpAndSettle();

        expect(find.text('المحادثات اللي فاتت'), findsOneWidget);
        expect(find.text('محادثة ميزانية رمضان'), findsOneWidget);
        expect(find.text('تحليل فواتير البيت'), findsOneWidget);

        // Tap on second conversation
        await tester.tap(find.text('تحليل فواتير البيت'));
        await tester.pumpAndSettle();

        // Active conversation id switched to 102
        expect(container.read(activeConversationIdProvider), 102);
      },
    );

    testWidgets('AiMemoriesSheet displays remembered items and forgets one', (
      tester,
    ) async {
      final fakeApi = FakeApi();

      bool forgetCalled = false;
      fakeApi.answer('chat.listMemories', (_) {
        return [
          {
            'id': 1,
            'content': 'المستخدم يفضل التوفير للمصيف في الصيف',
            'category': 'preference',
            'confidence': 0.95,
          },
        ];
      });

      fakeApi.answer('chat.forgetMemory', (input) {
        forgetCalled = true;
        return {'ok': true};
      });

      await tester.pumpWidget(
        ProviderScope(
          overrides: _testOverrides(fakeApi),
          child: MaterialApp(
            locale: const Locale('ar'),
            supportedLocales: AppLocalizations.supportedLocales,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            home: Scaffold(
              body: Builder(
                builder: (context) => ElevatedButton(
                  onPressed: () => AiMemoriesSheet.show(context),
                  child: const Text('افتح الذاكرة'),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('افتح الذاكرة'));
      await tester.pumpAndSettle();

      expect(find.text('ذاكرة المساعد'), findsOneWidget);
      expect(
        find.text('المستخدم يفضل التوفير للمصيف في الصيف'),
        findsOneWidget,
      );

      // Tap delete icon
      await tester.tap(find.byIcon(Icons.close_rounded));
      await tester.pumpAndSettle();

      expect(forgetCalled, isTrue);
    });
  });
}
