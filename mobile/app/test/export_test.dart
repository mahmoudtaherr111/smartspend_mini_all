import 'dart:io';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/core/providers.dart';
import 'package:smartspend_app/src/features/account/smart_profile.dart';
import 'package:smartspend_app/src/features/export/export_api.dart';
import 'package:smartspend_app/src/features/export/export_models.dart';
import 'package:smartspend_app/src/features/export/export_screen.dart';
import 'package:smartspend_app/src/routing/app_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/test_app.dart';

void main() {
  group('Export transactions & Law 151 (REC-15)', () {
    test('ExportResult parses json correctly', () {
      final res = ExportResult.fromJson({
        'format': 'csv',
        'data': 'التاريخ,النوع,المبلغ\n2026-10-31,مصروف,150',
        'filename': 'expenses_12.csv',
      });

      expect(res.format, 'csv');
      expect(res.filename, 'expenses_12.csv');
      expect(res.data, isA<String>());
    });

    testWidgets(
      'ExportScreen presents period options, Law 151 notice, and exports',
      (tester) async {
        final api = FakeApi();
        api.answer('localAuth.me', (_) => phoneUser());

        Map<String, Object?>? exportArgs;
        api.answer('export.myExpenses', (input) {
          exportArgs = input as Map<String, Object?>?;
          return {
            'format': 'xlsx',
            'data': 'UEsDBBQAAAAIAAA=', // Mock base64 xlsx
            'filename': 'expenses_user.xlsx',
          };
        });

        final tempDir = Directory.systemTemp.createTempSync('export_test_');
        addTearDown(() {
          try {
            tempDir.deleteSync(recursive: true);
          } catch (_) {}
        });

        final app = TestApp(
          token: 'test-token',
          api: api,
          overrides: [
            exportApiProvider.overrideWith(
              (ref) => ExportApi(
                ref.watch(trpcClientProvider),
                documentsDirectoryResolver: () async => tempDir,
              ),
            ),
          ],
        );
        await app.pump(tester);

        app.container.read(routerProvider).go(ExportScreen.path);
        await tester.pumpAndSettle();

        expect(find.text('صدّر بياناتك'), findsOneWidget);
        expect(find.text('الشهر ده'), findsOneWidget);
        expect(find.text('آخر 3 شهور'), findsOneWidget);
        expect(find.text('كل العمليات من الأول'), findsOneWidget);

        await tester.scrollUntilVisible(
          find.textContaining('151 لسنة 2020'),
          100,
        );
        await tester.pumpAndSettle();
        expect(find.textContaining('151 لسنة 2020'), findsOneWidget);

        await tester.scrollUntilVisible(
          find.widgetWithText(SmartSpendButton, 'صدّر الملف'),
          100,
        );
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(SmartSpendButton, 'صدّر الملف'));
        await tester.pumpAndSettle();

        expect(exportArgs, isNotNull);
        expect(exportArgs!['format'], 'xlsx');
        expect(find.textContaining('الملف جاهز'), findsOneWidget);

        // Select a specific year and "All entries" scope.
        await tester.drag(find.byType(ListView).first, const Offset(0, 800));
        await tester.pumpAndSettle();
        await tester.tap(find.text('سنة معينة'));
        await tester.pumpAndSettle();
        final allScope = find.text('كل العمليات (شخصي وشغل)');
        await tester.dragUntilVisible(
          allScope,
          find.byType(ListView).first,
          const Offset(0, -150),
        );
        await tester.pumpAndSettle();
        await tester.tap(allScope);
        await tester.pumpAndSettle();
        final exportBtn = find.widgetWithText(SmartSpendButton, 'صدّر الملف');
        await tester.dragUntilVisible(
          exportBtn,
          find.byType(ListView).first,
          const Offset(0, -150),
        );
        await tester.pumpAndSettle();
        await tester.tap(exportBtn);
        await tester.pumpAndSettle();

        expect(exportArgs!['startDate'], endsWith('-01-01'));
        expect(exportArgs!['endDate'], endsWith('-12-31'));
        expect(exportArgs!.containsKey('businessId'), isFalse);
      },
    );

    testWidgets(
      'ExportScreen awaits salaryDayProvider before computing payday month range',
      (tester) async {
        await withClock(
          Clock.fixed(DateTime.utc(2026, 10, 18, 10, 0)),
          () async {
            final api = FakeApi();
            api
              ..answer('localAuth.me', (_) => phoneUser())
              ..answer(
                'profile.getSmartProfile',
                (_) => {
                  ...sampleSmartProfile(),
                  'financialInfo': {'hasFixedSalary': true, 'salaryDay': 25},
                },
              );

            Map<String, Object?>? exportArgs;
            api.answer('export.myExpenses', (input) {
              exportArgs = input as Map<String, Object?>?;
              return {
                'format': 'xlsx',
                'data': 'UEsDBBQAAAAIAAA=',
                'filename': 'expenses_user.xlsx',
              };
            });

            final tempDir = Directory.systemTemp.createTempSync(
              'export_payday_',
            );
            addTearDown(() {
              try {
                tempDir.deleteSync(recursive: true);
              } catch (_) {}
            });

            final app = TestApp(
              token: 'test-token',
              api: api,
              overrides: [
                exportApiProvider.overrideWith(
                  (ref) => ExportApi(
                    ref.watch(trpcClientProvider),
                    documentsDirectoryResolver: () async => tempDir,
                  ),
                ),
              ],
            );
            await app.pump(tester);
            app.container.read(routerProvider).go(ExportScreen.path);
            await tester.pumpAndSettle();

            // Hold the next profile fetch and invalidate smartProfileProvider so salaryDayProvider is loading.
            final profileGate = api.hold('profile.getSmartProfile');
            app.container.invalidate(smartProfileProvider);
            await tester.pump();

            await tester.scrollUntilVisible(
              find.widgetWithText(SmartSpendButton, 'صدّر الملف'),
              100,
            );
            await tester.pump();
            await tester.tap(
              find.widgetWithText(SmartSpendButton, 'صدّر الملف'),
            );
            await tester.pump();

            // Export has not fired yet because salaryDayProvider is still resolving.
            expect(exportArgs, isNull);

            profileGate.complete();
            await tester.pumpAndSettle();

            expect(exportArgs, isNotNull);
            expect(exportArgs!['startDate'], '2026-09-25');
            expect(exportArgs!['endDate'], '2026-10-24');
          },
        );
      },
    );
  });
}
