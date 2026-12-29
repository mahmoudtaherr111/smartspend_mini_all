import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/src/internals.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_app/src/core/install_marker.dart';
import 'package:smartspend_app/src/core/providers.dart';
import 'package:smartspend_app/src/features/ai/ai_api.dart';
import 'package:smartspend_app/src/features/ai/ai_compare_view.dart';
import 'package:smartspend_app/src/features/ai/ai_models.dart';
import 'package:smartspend_app/src/features/ai/ai_providers.dart';
import 'package:smartspend_app/src/features/ai/ai_report_view.dart';
import 'package:smartspend_app/src/features/ai/ai_yearly_insights_view.dart';
import 'package:smartspend_app/src/features/infrastructure/remote_config.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/l10n/app_localizations.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/test_app.dart';

List<Override> _testOverrides(
  FakeApi fakeApi, [
  List<Override> extra = const [],
  DateTime? today,
  int? salaryDay,
]) {
  final trpc = TrpcClient(
    baseUri: Uri.parse('http://localhost'),
    httpClient: fakeApi.client,
  );
  return [
    trpcClientProvider.overrideWithValue(trpc),
    aiApiProvider.overrideWithValue(AiApi(trpc)),
    installMarkerProvider.overrideWithValue(MemoryInstallMarker()),
    sessionStoreProvider.overrideWithValue(MemorySessionStore('test-token')),
    todayProvider.overrideWith((ref) async => today ?? DateTime(2026, 10, 15)),
    salaryDayProvider.overrideWith((ref) async => salaryDay),
    ...extra,
  ];
}

void main() {
  group('AiReportView Tests (AI-06, AI-08)', () {
    testWidgets('renders monthly report with low data warning banner', (
      tester,
    ) async {
      final fakeApi = FakeApi();

      await tester.pumpWidget(
        ProviderScope(
          overrides: _testOverrides(fakeApi, [
            monthlyReportFamily('2026-10').overrideWith((ref) async {
              return const MonthlyInsights(
                month: '2026-10',
                responseText:
                    'مفيش مصاريف مسجلة كافية في شهر 2026-10 لتقديم تحليل دقيق.',
                alerts: ['سجل المزيد من المعاملات'],
                hasLowData: true,
              );
            }),
          ]),
          child: MaterialApp(
            locale: const Locale('ar'),
            supportedLocales: AppLocalizations.supportedLocales,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            home: Scaffold(body: AiReportView()),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('تحليل الشهر'), findsOneWidget);
      expect(find.textContaining('بيانات قليلة'), findsOneWidget);
      expect(find.textContaining('مفيش مصاريف مسجلة كافية'), findsOneWidget);
    });

    testWidgets('renders verified facts table when data is present', (
      tester,
    ) async {
      final fakeApi = FakeApi();

      await tester.pumpWidget(
        ProviderScope(
          overrides: _testOverrides(fakeApi, [
            monthlyReportFamily('2026-10').overrideWith((ref) async {
              return const MonthlyInsights(
                month: '2026-10',
                responseText: 'تقرير شهر أكتوبر: إجمالي مصاريفك 4500 جنيه موزعة على البقالة والفواتير.',
                dataTable: [
                  {'category': 'بقالة', 'amount': 2500.0, 'percentage': 55.0},
                  {'category': 'فواتير', 'amount': 2000.0, 'percentage': 45.0},
                ],
              );
            }),
          ]),
          child: MaterialApp(
            locale: const Locale('ar'),
            supportedLocales: AppLocalizations.supportedLocales,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            home: Scaffold(body: AiReportView()),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('أعلى بنود الصرف:'), findsOneWidget);
      expect(find.text('بقالة'), findsOneWidget);
      expect(find.text('فواتير'), findsOneWidget);
    });

    testWidgets(
      'a month without a report costs no model call until the person asks for one',
      (tester) async {
        final fakeApi = FakeApi();
        var made = false;
        fakeApi.answer(
          'ai.getCachedMonthlyInsights',
          (_) => made
              ? {
                  'exists': true,
                  'isPreCloseDraft': false,
                  'insights': jsonEncode({
                    'response_text': 'صرفت الشهر ده 1,170 ج.م.',
                  }),
                }
              : {'exists': false, 'isPreCloseDraft': false, 'insights': null},
        );
        fakeApi.answer('ai.generateMonthlyInsights', (_) {
          made = true;
          return {
            'insights': jsonEncode({
              'response_text': 'صرفت الشهر ده 1,170 ج.م.',
            }),
            'cached': false,
            'model': 'gemini',
          };
        });

        await tester.pumpWidget(
          ProviderScope(
            overrides: _testOverrides(fakeApi),
            child: MaterialApp(
              locale: const Locale('ar'),
              supportedLocales: AppLocalizations.supportedLocales,
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              home: Scaffold(body: AiReportView()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        // Opening the tab, and stepping back a month, only read saved reports.
        expect(find.text('تقرير أكتوبر لسه ما اتعملش'), findsOneWidget);
        await tester.tap(find.byTooltip('الشهر اللي فات'));
        await tester.pumpAndSettle();
        expect(find.text('تقرير سبتمبر لسه ما اتعملش'), findsOneWidget);
        expect(fakeApi.paths, isNot(contains('ai.generateMonthlyInsights')));

        await tester.tap(find.text('اعمل التقرير'));
        await tester.pumpAndSettle();
        expect(
          fakeApi.paths.where((p) => p == 'ai.generateMonthlyInsights'),
          hasLength(1),
        );
        expect(fakeApi.lastInput('ai.generateMonthlyInsights'), {
          'month': '2026-09',
          'forceRefresh': false,
        });
        expect(find.textContaining('صرفت الشهر ده'), findsOneWidget);
      },
    );

    testWidgets('export button prompts upgrade for free user', (tester) async {
      final fakeApi = FakeApi()
        ..answer('pro.myPlan', (_) => {'plan': 'free', 'role': 'user'});

      await tester.pumpWidget(
        ProviderScope(
          overrides: _testOverrides(fakeApi, [
            monthlyReportFamily('2026-10').overrideWith((ref) async {
              return const MonthlyInsights(
                month: '2026-10',
                responseText: 'تحليل شهر أكتوبر مكتمل.',
              );
            }),
          ]),
          child: MaterialApp(
            locale: const Locale('ar'),
            supportedLocales: AppLocalizations.supportedLocales,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            home: Scaffold(body: AiReportView()),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Tap export button
      await tester.ensureVisible(find.text('صدّر التقرير'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('صدّر التقرير'));
      await tester.pumpAndSettle();

      // Shows upgrade sheet
      expect(find.byType(UpgradePromptSheet), findsOneWidget);
    });

    testWidgets(
      'displays unpersisted fallback report immediately and hides export button',
      (tester) async {
        final fakeApi = FakeApi();
        fakeApi.answer(
          'ai.getCachedMonthlyInsights',
          (_) => {'exists': false, 'insights': null, 'isPreCloseDraft': false},
        );
        fakeApi.answer(
          'ai.generateMonthlyInsights',
          (_) => {
            'model': 'backend',
            'cached': false,
            'persisted': false,
            'insights': jsonEncode({
              'response_text':
                  'ده التحليل الأساسي، لأن رصيد الذكاء الاصطناعي للشهر ده خلص.',
            }),
          },
        );

        await tester.pumpWidget(
          ProviderScope(
            key: const ValueKey('ephemeral-fallback-report'),
            overrides: _testOverrides(fakeApi),
            child: MaterialApp(
              locale: const Locale('ar'),
              supportedLocales: AppLocalizations.supportedLocales,
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              home: const Scaffold(body: AiReportView()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.text('تقرير أكتوبر لسه ما اتعملش'), findsOneWidget);
        await tester.tap(find.text('اعمل التقرير'));
        await tester.pumpAndSettle();

        expect(
          find.textContaining('رصيد الذكاء الاصطناعي للشهر ده خلص'),
          findsOneWidget,
        );
        expect(find.text('تقرير أكتوبر لسه ما اتعملش'), findsNothing);
        expect(find.text('صدّر التقرير'), findsNothing);
        expect(find.text('حلل تاني'), findsOneWidget);
      },
    );

    testWidgets(
      'replaces cached report with unpersisted fallback when analyzing again fails',
      (tester) async {
        final fakeApi = FakeApi();
        fakeApi.answer(
          'ai.getCachedMonthlyInsights',
          (_) => {
            'exists': true,
            'isPreCloseDraft': false,
            'insights': jsonEncode({
              'response_text': 'التقرير القديم المحفوظ.',
            }),
          },
        );
        fakeApi.answer(
          'ai.generateMonthlyInsights',
          (_) => {
            'model': 'backend',
            'cached': false,
            'persisted': false,
            'insights': jsonEncode({
              'response_text': 'الذكاء الاصطناعي مش متاح دلوقتي، ده الأساسي.',
            }),
          },
        );

        await tester.pumpWidget(
          ProviderScope(
            key: const ValueKey('ephemeral-refresh-fallback'),
            overrides: _testOverrides(fakeApi),
            child: MaterialApp(
              locale: const Locale('ar'),
              supportedLocales: AppLocalizations.supportedLocales,
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              home: const Scaffold(body: AiReportView()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.textContaining('التقرير القديم المحفوظ'), findsOneWidget);
        await tester.ensureVisible(find.text('حلل تاني'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('حلل تاني'));
        await tester.pumpAndSettle();

        expect(
          find.textContaining('الذكاء الاصطناعي مش متاح دلوقتي'),
          findsOneWidget,
        );
        expect(find.text('صدّر التقرير'), findsNothing);
      },
    );

    testWidgets(
      'shows primary Make the report button when cached closed-month report is a pre-close draft',
      (tester) async {
        final fakeApi = FakeApi();
        fakeApi.answer(
          'ai.getCachedMonthlyInsights',
          (_) => {
            'exists': true,
            'isPreCloseDraft': true,
            'insights': jsonEncode({'response_text': 'مسودة نص الشهر.'}),
          },
        );

        await tester.pumpWidget(
          ProviderScope(
            key: const ValueKey('pre-close-draft-report'),
            overrides: _testOverrides(fakeApi),
            child: MaterialApp(
              locale: const Locale('ar'),
              supportedLocales: AppLocalizations.supportedLocales,
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              home: const Scaffold(body: AiReportView()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.textContaining('مسودة نص الشهر'), findsOneWidget);
        expect(find.text('اعمل التقرير'), findsOneWidget);
        expect(find.text('حلل تاني'), findsNothing);
      },
    );
  });

  group('AiCompareView Tests (AI-07)', () {
    testWidgets('guards against comparing identical months', (tester) async {
      final fakeApi = FakeApi();

      await tester.pumpWidget(
        ProviderScope(
          overrides: _testOverrides(fakeApi),
          child: MaterialApp(
            locale: const Locale('ar'),
            supportedLocales: AppLocalizations.supportedLocales,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            home: Scaffold(body: AiCompareView()),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('قارن شهرين'), findsOneWidget);
    });

    testWidgets(
      'asks the server with month1 and month2 and shows both months in figures',
      (tester) async {
        final fakeApi = FakeApi();
        // The server's real answer (`api/ai-router.ts`, compareMonths): its zod input names month1 and month2, so the
        // old firstMonth/secondMonth were refused as a bad request and the tab only ever said it could not compare.
        fakeApi.answer('ai.compareMonths', (input) {
          final months = input! as Map<String, Object?>;
          if (months['month1'] == null || months['month2'] == null) {
            throw const TrpcFailure('BAD_REQUEST', 400, 'Invalid input');
          }
          return {
            'comparison': 'مقارنة ${months['month1']} مع ${months['month2']}:',
            'model': 'semantic-deterministic',
            'data': {
              'month1': {
                'totalExpense': 1170,
                'totalIncome': 15000,
                'netFlow': 13830,
                'transactionCount': 4,
              },
              'month2': {
                'totalExpense': 1500,
                'totalIncome': 0,
                'netFlow': -1500,
                'transactionCount': 2,
              },
              'expenseDifference': -330,
            },
          };
        });

        await tester.pumpWidget(
          ProviderScope(
            overrides: _testOverrides(fakeApi),
            child: MaterialApp(
              locale: const Locale('ar'),
              supportedLocales: AppLocalizations.supportedLocales,
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              home: Scaffold(body: AiCompareView()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(fakeApi.lastInput('ai.compareMonths'), {
          'month1': '2026-10',
          'month2': '2026-09',
        });
        expect(
          find.text('صرفت في أكتوبر 1,170 ج.م، أقل من سبتمبر بـ 330 ج.م.'),
          findsOneWidget,
        );
        expect(find.text('المصاريف'), findsOneWidget);
        expect(
          find.text('أكتوبر: 1,170 ج.م · سبتمبر: 1,500 ج.م'),
          findsOneWidget,
        );
        expect(find.text('ما عرفناش نقارن.'), findsNothing);
      },
    );
  });

  group('AiYearlyInsightsView Tests (AI-11)', () {
    testWidgets('renders yearly insights with categories and behaviors', (
      tester,
    ) async {
      final fakeApi = FakeApi();
      fakeApi.answer('ai.generateYearlyInsights', (input) {
        return {
          'summary': 'ملخص 2026: حققت التزاماً بميزانياتك في 8 أشهر من أصل 10.',
          'topCategories': [
            {'category': 'سكن وفواتير', 'total': 45000.0},
            {'category': 'بقالة وطعام', 'total': 38000.0},
          ],
          'habits': ['الصرف يزداد في نهاية الأسبوع بنسبة 40%'],
        };
      });

      await tester.pumpWidget(
        ProviderScope(
          overrides: _testOverrides(fakeApi),
          child: MaterialApp(
            locale: const Locale('ar'),
            supportedLocales: AppLocalizations.supportedLocales,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            home: Scaffold(body: AiYearlyInsightsView()),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('التقرير السنوي'), findsOneWidget);
      expect(
        find.textContaining('ملخص 2026: حققت التزاماً بميزانياتك'),
        findsOneWidget,
      );
    });
  });

  group('Salary-day cycle and report export contract', () {
    testWidgets(
      'report and comparison open on the running salary-day cycle and show its dates',
      (tester) async {
        final fakeApi = FakeApi();
        fakeApi.answer(
          'ai.getCachedMonthlyInsights',
          (_) => {'exists': false, 'isPreCloseDraft': false, 'insights': null},
        );
        fakeApi.answer(
          'ai.compareMonths',
          (_) => {
            'comparison': 'مقارنة',
            'data': {
              'month1': {
                'totalExpense': 9600,
                'totalIncome': 15000,
                'netFlow': 5400,
                'transactionCount': 12,
              },
              'month2': {
                'totalExpense': 9000,
                'totalIncome': 15000,
                'netFlow': 6000,
                'transactionCount': 10,
              },
              'expenseDifference': 600,
            },
          },
        );

        await tester.pumpWidget(
          ProviderScope(
            key: const ValueKey('salary-day-report'),
            overrides: _testOverrides(
              fakeApi,
              const [],
              DateTime(2026, 12, 22),
              25,
            ),
            child: MaterialApp(
              locale: const Locale('ar'),
              supportedLocales: AppLocalizations.supportedLocales,
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              home: const Scaffold(body: AiReportView()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(fakeApi.lastInput('ai.getCachedMonthlyInsights'), {
          'month': '2026-11',
        });
        expect(find.text('25 نوفمبر – 24 ديسمبر'), findsOneWidget);

        await tester.pumpWidget(
          ProviderScope(
            key: const ValueKey('salary-day-compare'),
            overrides: _testOverrides(
              fakeApi,
              const [],
              DateTime(2026, 12, 22),
              25,
            ),
            child: MaterialApp(
              locale: const Locale('ar'),
              supportedLocales: AppLocalizations.supportedLocales,
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              home: const Scaffold(body: AiCompareView()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(fakeApi.lastInput('ai.compareMonths'), {
          'month1': '2026-11',
          'month2': '2026-10',
        });
        expect(find.textContaining('25 نوفمبر – 24 ديسمبر'), findsWidgets);
      },
    );

    test(
      'exportMonthlyReportHtml reads HTML from the server data field',
      () async {
        final fakeApi = FakeApi();
        fakeApi.answer('export.monthlyReportHtml', (input) {
          expect(input, {'month': '2026-11'});
          return {
            'format': 'html',
            'filename': 'smartspend-report-2026-11.html',
            'data': '<html><body>Report</body></html>',
          };
        });
        final trpc = TrpcClient(
          baseUri: Uri.parse('http://localhost'),
          httpClient: fakeApi.client,
        );
        final html = await AiApi(trpc).exportMonthlyReportHtml('2026-11');
        expect(html, '<html><body>Report</body></html>');
      },
    );
  });

  group('After the ledger changes', () {
    testWidgets('the comparison and the year are asked for again', (
      tester,
    ) async {
      final fakeApi = FakeApi();
      var spent = 7000;
      Map<String, Object?> totals(int expense) => {
        'totalExpense': expense,
        'totalIncome': 15000,
        'netFlow': 15000 - expense,
        'transactionCount': 3,
      };
      fakeApi.answer(
        'ai.compareMonths',
        (_) => {
          'comparison': 'مقارنة',
          'data': {'month1': totals(spent), 'month2': totals(6000)},
        },
      );
      fakeApi.answer(
        'ai.generateYearlyInsights',
        (_) => {'insights': 'صرفت $spent جنيه في السنة.'},
      );
      for (final (view, path, before, after) in [
        (
          const AiCompareView() as Widget,
          'ai.compareMonths',
          '7,000 ج.م',
          '12,000 ج.م',
        ),
        (
          const AiYearlyInsightsView() as Widget,
          'ai.generateYearlyInsights',
          'صرفت 7000 جنيه',
          'صرفت 12000 جنيه',
        ),
      ]) {
        spent = 7000;
        await tester.pumpWidget(
          ProviderScope(
            key: ValueKey(path),
            overrides: _testOverrides(fakeApi),
            child: MaterialApp(
              locale: const Locale('ar'),
              supportedLocales: AppLocalizations.supportedLocales,
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              home: Scaffold(body: view),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.textContaining(before), findsWidgets);

        spent = 12000;
        invalidateLedgerContainer(
          ProviderScope.containerOf(tester.element(find.byType(Scaffold))),
        );
        await tester.pumpAndSettle();
        expect(fakeApi.paths.where((p) => p == path), hasLength(2));
        expect(find.textContaining(after), findsWidgets);
      }
    });

    testWidgets(
      'the report shows the figures of now beside the text written before',
      (tester) async {
        final fakeApi = FakeApi();
        var spent = 2200;
        fakeApi.answer(
          'ai.getCachedMonthlyInsights',
          (_) => {
            'exists': true,
            'isPreCloseDraft': false,
            'insights': jsonEncode({
              'response_text': 'صرفت 2,200 جنيه في الشهر.',
              'figures': {
                'totalExpense': spent,
                'totalIncome': 5000,
                'netFlow': 5000 - spent,
                'transactionCount': 2,
              },
              'written': {'day': '2026-10-12', 'changed': spent != 2200},
            }),
          },
        );
        await tester.pumpWidget(
          ProviderScope(
            key: const ValueKey('live-report'),
            overrides: _testOverrides(fakeApi),
            child: MaterialApp(
              locale: const Locale('ar'),
              supportedLocales: AppLocalizations.supportedLocales,
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              home: const Scaffold(body: AiReportView()),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.text('2,200 ج.م'), findsOneWidget);
        expect(find.text('التحليل اتكتب يوم 12 أكتوبر.'), findsOneWidget);

        spent = 6200;
        invalidateLedgerContainer(
          ProviderScope.containerOf(tester.element(find.byType(Scaffold))),
        );
        await tester.pumpAndSettle();
        expect(find.text('6,200 ج.م'), findsOneWidget);
        expect(find.textContaining('صرفت 2,200 جنيه'), findsOneWidget);
        expect(find.textContaining('سجلاتك اتغيرت بعده'), findsOneWidget);
      },
    );
  });
}
