import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/ledger/receipts/receipt_image_service.dart';
import 'package:smartspend_app/src/features/ledger/receipts/receipt_models.dart';
import 'package:smartspend_app/src/features/ledger/receipts/receipt_review_sheet.dart';
import 'package:smartspend_app/src/features/ledger/record_composer.dart';
import 'package:smartspend_app/src/features/ledger/record_flow.dart';
import 'package:smartspend_app/src/features/plans/plan_models.dart';
import 'package:smartspend_app/src/features/plans/plan_providers.dart';
import 'package:smartspend_app/src/features/privacy/ai_consent.dart';
import 'package:smartspend_app/src/l10n/app_localizations.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/device_fakes.dart';
import 'support/sample_month.dart';
import 'support/test_app.dart';

final class _RefusedCamera implements ReceiptImagePickerService {
  @override
  Future<PickedReceiptImage?> pickFromCamera() =>
      throw PlatformException(code: 'camera_access_denied');

  @override
  Future<PickedReceiptImage?> pickFromGallery() async => null;
}

void main() {
  testWidgets('shows camera button in composer', (tester) async {
    final fakeApi = FakeApi();
    fakeApi.answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(fakeApi);
    final app = TestApp(token: 'stored-token', api: fakeApi);
    await app.pump(tester);

    expect(find.byType(RecordComposer), findsOneWidget);
    expect(find.byTooltip('صوّر فاتورة'), findsOneWidget);
    expect(find.byIcon(Icons.camera_alt_outlined), findsOneWidget);
  });

  testWidgets(
    'free plan tapping camera displays UpgradePromptSheet for receipts',
    (tester) async {
      final fakeApi = FakeApi();
      fakeApi.answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(fakeApi);
      fakeApi.answer('pro.myPlan', (_) => {'plan': 'free', 'role': 'user'});
      final app = TestApp(
        token: 'stored-token',
        api: fakeApi,
        overrides: [
          userPlanProvider.overrideWith(
            (ref) async => const UserPlanInfo(plan: 'free', role: 'user'),
          ),
        ],
      );
      await app.pump(tester);

      await tester.tap(find.byTooltip('صوّر فاتورة'));
      await tester.pumpAndSettle();

      expect(find.byType(UpgradePromptSheet), findsOneWidget);
      expect(find.text('صوّر فواتيرك مع برو'), findsOneWidget);
      expect(find.text('اشترك في برو'), findsOneWidget);
    },
  );

  testWidgets('a refused camera explains the way forward and sends nothing', (
    tester,
  ) async {
    final fakeApi = FakeApi();
    fakeApi.answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(fakeApi);

    final app = TestApp(
      token: 'stored-token',
      api: fakeApi,
      overrides: [
        userPlanProvider.overrideWith(
          (ref) async => const UserPlanInfo(plan: 'pro', role: 'user'),
        ),
        receiptImagePickerProvider.overrideWithValue(_RefusedCamera()),
      ],
    );
    await app.pump(tester);

    await tester.tap(find.byTooltip('صوّر فاتورة'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('الكاميرا'));
    await tester.pumpAndSettle();

    expect(find.textContaining('مش قادرين نفتح الكاميرا'), findsOneWidget);
    expect(fakeApi.paths, isNot(contains('image.parseReceipt')));
  });

  testWidgets('pro user captures receipt, reviews and saves', (tester) async {
    final fakeApi = FakeApi();
    fakeApi.answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(fakeApi);
    fakeApi.answer(
      'image.parseReceipt',
      (_) => {
        'amount': 350.0,
        'description': 'مشتريات بقالة',
        'category': 'أكل وشرب',
        'subCategory': 'سوبرماركت',
        'purpose': {'category': 'groceries', 'sub': 'supermarket'},
        'type': 'expense',
        'merchant': 'سوبرماركت زهران',
        'confidence': 0.95,
        'ocrText': 'زهران ماركت الإجمالي 350 ج',
        'tokensUsed': 450,
        'parsedBy': 'gemini',
        'expenseId': null,
        'saved': false,
        'receiptV2': null,
      },
    );
    fakeApi.answer('expense.create', (_) => {'id': 991});

    final fakePicker = FakeReceiptImagePickerService(
      mockImage: PickedReceiptImage(
        bytes: Uint8List.fromList(List.filled(200, 42)),
        mimeType: 'image/jpeg',
      ),
    );

    final app = TestApp(
      token: 'stored-token',
      api: fakeApi,
      overrides: [
        userPlanProvider.overrideWith(
          (ref) async => const UserPlanInfo(plan: 'pro', role: 'user'),
        ),
        receiptImagePickerProvider.overrideWithValue(fakePicker),
      ],
    );
    await app.pump(tester);

    await tester.tap(find.byTooltip('صوّر فاتورة'));
    await tester.pumpAndSettle();

    // Pick camera
    await tester.tap(find.text('الكاميرا'));
    await tester.pumpAndSettle();

    // The same review card a typed sentence gets
    expect(find.byType(ReviewSheet), findsOneWidget);
    expect(find.text('راجع قبل ما نحفظ'), findsOneWidget);
    expect(find.text('سوبرماركت زهران'), findsOneWidget);
    expect(fakeApi.paths, isNot(contains('expense.create')));
    expect(find.text('احفظ'), findsOneWidget);

    // Tap save
    await tester.tap(find.text('احفظ'));
    await tester.pumpAndSettle();

    // Sheet dismissed and saved notification shown
    expect(find.byType(ReviewSheet), findsNothing);
    expect(find.byType(SnackBar), findsOneWidget);
    final saved = fakeApi.lastInput('expense.create')! as Map;
    expect(
      saved,
      containsPair('purpose', {'category': 'groceries', 'sub': 'supermarket'}),
    );
    expect(saved, containsPair('source', 'image'));
    expect(saved['clientRequestId'], isA<String>());
  });

  testWidgets('unreadable receipt image shows notice offering retake', (
    tester,
  ) async {
    final fakeApi = FakeApi();
    fakeApi.answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(fakeApi);
    fakeApi.answer(
      'image.parseReceipt',
      (_) => {
        'amount': 0.0,
        'description': '',
        'category': 'عام',
        'subCategory': null,
        'type': 'expense',
        'merchant': null,
        'confidence': 0.1,
        'ocrText': null,
        'tokensUsed': 100,
        'parsedBy': 'gemini',
        'expenseId': null,
        'saved': false,
        'receiptV2': null,
      },
    );

    final fakePicker = FakeReceiptImagePickerService(
      mockImage: PickedReceiptImage(
        bytes: Uint8List.fromList(List.filled(150, 99)),
        mimeType: 'image/jpeg',
      ),
    );

    final app = TestApp(
      token: 'stored-token',
      api: fakeApi,
      overrides: [
        userPlanProvider.overrideWith(
          (ref) async => const UserPlanInfo(plan: 'pro', role: 'user'),
        ),
        receiptImagePickerProvider.overrideWithValue(fakePicker),
      ],
    );
    await app.pump(tester);

    await tester.tap(find.byTooltip('صوّر فاتورة'));
    await tester.pumpAndSettle();

    await tester.tap(find.text('الكاميرا'));
    await tester.pumpAndSettle();

    // Review sheet should NOT appear, instead notice offering retake
    expect(find.byType(ReviewSheet), findsNothing);
    expect(find.byType(SnackBar), findsOneWidget);
    expect(
      find.text('الصورة مش واضحة أو مش قادرين نقرا المبلغ. جرّب في نور أحسن.'),
      findsOneWidget,
    );
  });

  testWidgets(
    'v2 mixed receipt opens ReceiptReviewSheet in by-category mode and batch-saves with receiptMeta',
    (tester) async {
      final fakeApi = FakeApi();
      fakeApi.answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(fakeApi);
      fakeApi.answer(
        'image.parseReceipt',
        (_) => {
          'amount': 550.0,
          'description': 'مشتريات كارفور',
          'category': 'أكل وشرب',
          'subCategory': 'بقالة',
          'purpose': {'category': 'groceries', 'sub': 'supermarket'},
          'type': 'expense',
          'merchant': 'كارفور',
          'confidence': 96,
          'ocrText': null,
          'tokensUsed': 2100,
          'parsedBy': 'receipt:v2',
          'expenseId': null,
          'saved': false,
          'receiptV2': {
            'version': 2,
            'receiptGroupId': 'rcpt-grp-1',
            'docType': 'retail',
            'merchant': 'كارفور',
            'description': 'مشتريات كارفور',
            'receiptDate': '2026-12-16',
            'dateSuggested': '2026-12-16',
            'dateOld': false,
            'currency': 'EGP',
            'currencyConfidence': 'explicit',
            'paymentMethod': 'card',
            'totals': {
              'subtotal': 500,
              'tax': 50,
              'serviceCharge': 0,
              'deliveryFee': 0,
              'discount': 0,
              'adjustment': 50,
              'finalTotal': 550,
            },
            'mathStatus': 'verified',
            'warnings': <String>[],
            'recommendedMode': 'by_category',
            'availableModes': ['by_category', 'single', 'itemized'],
            'items': [
              {
                'id': 'i1',
                'name': 'طماطم',
                'rawAmount': 200,
                'allocatedAmount': 220,
                'category': 'أكل وشرب',
                'subCategory': 'بقالة',
                'purpose': {
                  'category': 'groceries',
                  'sub': 'vegetables_fruits',
                },
                'purposeLabels': {
                  'categoryAr': 'بقالة وتموين',
                  'subAr': 'خضار وفاكهة',
                  'categoryEn': 'Groceries',
                  'subEn': 'Vegetables & fruit',
                },
              },
              {
                'id': 'i2',
                'name': 'مسحوق غسيل',
                'rawAmount': 300,
                'allocatedAmount': 330,
                'category': 'سكن',
                'subCategory': 'منظفات',
                'purpose': {'category': 'housing', 'sub': 'supplies'},
                'purposeLabels': {
                  'categoryAr': 'سكن',
                  'subAr': 'منظفات',
                  'categoryEn': 'Housing',
                  'subEn': 'Supplies',
                },
              },
            ],
            'categoryGroups': [
              {
                'id': 'grp:groceries',
                'category': 'أكل وشرب',
                'subCategory': 'بقالة',
                'purpose': {
                  'category': 'groceries',
                  'sub': 'vegetables_fruits',
                },
                'purposeLabels': {
                  'categoryAr': 'بقالة وتموين',
                  'subAr': 'خضار وفاكهة',
                  'categoryEn': 'Groceries',
                  'subEn': 'Vegetables & fruit',
                },
                'description': 'طماطم — كارفور',
                'rawAmount': 200,
                'allocatedAmount': 220,
                'itemCount': 1,
                'itemIds': ['i1'],
              },
              {
                'id': 'grp:housing',
                'category': 'سكن',
                'subCategory': 'منظفات',
                'purpose': {'category': 'housing', 'sub': 'supplies'},
                'purposeLabels': {
                  'categoryAr': 'سكن',
                  'subAr': 'منظفات',
                  'categoryEn': 'Housing',
                  'subEn': 'Supplies',
                },
                'description': 'مسحوق غسيل — كارفور',
                'rawAmount': 300,
                'allocatedAmount': 330,
                'itemCount': 1,
                'itemIds': ['i2'],
              },
            ],
          },
        },
      );
      fakeApi.answer(
        'expense.batchCreate',
        (_) => {
          'ids': [101, 102],
        },
      );

      final fakePicker = FakeReceiptImagePickerService(
        mockImage: PickedReceiptImage(
          bytes: Uint8List.fromList(List.filled(200, 42)),
          mimeType: 'image/jpeg',
        ),
      );

      final app = TestApp(
        token: 'stored-token',
        api: fakeApi,
        overrides: [
          userPlanProvider.overrideWith(
            (ref) async => const UserPlanInfo(plan: 'pro', role: 'user'),
          ),
          receiptImagePickerProvider.overrideWithValue(fakePicker),
        ],
      );
      await app.pump(tester);

      await tester.tap(find.byTooltip('صوّر فاتورة'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('الكاميرا'));
      await tester.pumpAndSettle();

      expect(find.byType(ReceiptReviewSheet), findsOneWidget);
      expect(
        find.byKey(const ValueKey('receipt-mode-switcher')),
        findsOneWidget,
      );

      await tester.tap(find.byKey(const ValueKey('receipt-save-button')));
      await tester.pumpAndSettle();

      expect(find.byType(ReceiptReviewSheet), findsNothing);
      final batch = fakeApi.lastInput('expense.batchCreate')! as List;
      expect(batch, hasLength(2));
      expect((batch[0] as Map)['receiptMeta'], isA<Map<Object?, Object?>>());
    },
  );

  testWidgets('a receipt with missing lines says so and names the rest', (
    tester,
  ) async {
    Map<String, Object?> line(String id, String name, num amount) => {
      'id': id,
      'name': name,
      'rawAmount': amount,
      'allocatedAmount': amount,
      'category': 'أكل وشرب',
      'subCategory': 'بقالة',
      'purpose': {'category': 'groceries', 'sub': 'supermarket'},
      'purposeLabels': {
        'categoryAr': 'بقالة وتموين',
        'subAr': 'سوبرماركت',
        'categoryEn': 'Groceries',
        'subEn': 'Supermarket',
      },
    };
    final receipt = ReceiptData.fromJson({
      'amount': 1240,
      'description': 'Shopping',
      'category': 'أكل وشرب',
      'subCategory': 'بقالة',
      'type': 'expense',
      'ocrText': null,
      'confidence': 0.9,
      'merchant': null,
      'expenseId': null,
      'receiptV2': {
        'version': 2,
        'receiptGroupId': 'g',
        'docType': 'retail',
        'merchant': null,
        'description': 'Shopping',
        'receiptDate': null,
        'dateSuggested': null,
        'dateOld': false,
        'paymentMethod': null,
        'totals': {
          'subtotal': null,
          'tax': 0,
          'serviceCharge': 0,
          'deliveryFee': 0,
          'discount': 0,
          'adjustment': 0,
          'finalTotal': 1240,
        },
        'mathStatus': 'mismatch',
        'warnings': ['items_truncated'],
        'recommendedMode': 'single',
        'availableModes': ['single', 'itemized'],
        'items': [line('i1', 'لبن', 40), line('rest', 'باقي الفاتورة', 1200)],
        'categoryGroups': <Object?>[],
      },
    });
    await tester.pumpWidget(
      ProviderScope(
        child: MaterialApp(
          theme: SmartSpendTheme.light(),
          locale: const Locale('en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(body: ReceiptReviewSheet(receipt: receipt)),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.textContaining("weren't read"), findsOneWidget);
    await tester.tap(find.text('Each item'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Rest of the receipt'), findsOneWidget);
  });

  testWidgets('the same photo is read after a yes the server asked for again', (
    tester,
  ) async {
    var granted = true;
    final fakeApi = FakeApi()
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer(
        'privacy.aiConsent',
        (_) => {
          'granted': granted,
          'textVersion': aiConsentTextVersion,
          'companies': ['Invented AI'],
        },
      )
      ..answer('privacy.setAiConsent', (_) {
        granted = true;
        return {'granted': true};
      });
    answerSampleMonth(fakeApi);
    fakeApi.answer('image.parseReceipt', (_) {
      throw granted
          ? const TrpcFailure('UNPROCESSABLE_CONTENT', 422, 'read this time')
          : const TrpcFailure(
              'FORBIDDEN',
              403,
              'refused for want of the yes',
              limitKind: aiConsentLimitKind,
            );
    });
    final app = TestApp(
      token: 'stored-token',
      api: fakeApi,
      overrides: [
        userPlanProvider.overrideWith(
          (ref) async => const UserPlanInfo(plan: 'pro', role: 'user'),
        ),
        receiptImagePickerProvider.overrideWithValue(
          FakeReceiptImagePickerService(
            mockImage: PickedReceiptImage(
              bytes: Uint8List.fromList(List.filled(200, 42)),
              mimeType: 'image/jpeg',
            ),
          ),
        ),
      ],
    );
    await app.pump(tester);

    granted = false;
    await tester.tap(find.byTooltip('صوّر فاتورة'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('الكاميرا'));
    await tester.pumpAndSettle();
    expect(find.text('refused for want of the yes'), findsNothing);
    await tester.ensureVisible(find.text('موافق، كمّل'));
    await tester.tap(find.text('موافق، كمّل'));
    await tester.pumpAndSettle();
    expect(
      fakeApi.paths.where((path) => path == 'image.parseReceipt'),
      hasLength(2),
    );
    expect(find.text('read this time'), findsOneWidget);
  });

  testWidgets('foreign currency server rejection shows exact server message', (
    tester,
  ) async {
    final fakeApi = FakeApi();
    fakeApi.answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(fakeApi);
    fakeApi.answer(
      'image.parseReceipt',
      (_) => throw const ApiException(
        code: 'UNPROCESSABLE_CONTENT',
        httpStatus: 422,
        message: 'الفاتورة دي بعملة أجنبية (499 ريال سعودي).',
      ),
    );

    final fakePicker = FakeReceiptImagePickerService(
      mockImage: PickedReceiptImage(
        bytes: Uint8List.fromList(List.filled(200, 42)),
        mimeType: 'image/jpeg',
      ),
    );

    final app = TestApp(
      token: 'stored-token',
      api: fakeApi,
      overrides: [
        userPlanProvider.overrideWith(
          (ref) async => const UserPlanInfo(plan: 'pro', role: 'user'),
        ),
        receiptImagePickerProvider.overrideWithValue(fakePicker),
      ],
    );
    await app.pump(tester);

    await tester.tap(find.byTooltip('صوّر فاتورة'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('الكاميرا'));
    await tester.pumpAndSettle();

    expect(
      find.text('الفاتورة دي بعملة أجنبية (499 ريال سعودي).'),
      findsOneWidget,
    );
  });

  testWidgets(
    'same-day receipt sends real UTC timestamp across Cairo midnight',
    (tester) async {
      await withClock(
        Clock.fixed(DateTime.utc(2026, 12, 23, 22, 30)),
        () async {
          final fakeApi = FakeApi();
          fakeApi.answer('localAuth.me', (_) => phoneUser());
          answerSampleMonth(fakeApi);
          fakeApi.answer(
            'image.parseReceipt',
            (_) => {
              'amount': 120.0,
              'description': 'مشتريات',
              'category': 'أكل وشرب',
              'subCategory': 'بقالة',
              'type': 'expense',
              'merchant': 'سوبرماركت',
              'confidence': 0.95,
              'ocrText': '120',
              'tokensUsed': 100,
              'parsedBy': 'gemini',
              'expenseId': null,
              'saved': false,
              'receiptV2': {
                'version': 2,
                'receiptGroupId': 'rcpt-same-day',
                'docType': 'retail',
                'merchant': 'سوبرماركت',
                'description': 'مشتريات',
                // 22:30 UTC on Dec 23 is 00:30 on Dec 24 in Cairo.
                'receiptDate': '2026-12-24',
                'dateSuggested': '2026-12-24',
                'dateOld': false,
                'currency': 'EGP',
                'currencyConfidence': 'explicit',
                'paymentMethod': 'cash',
                'totals': {
                  'subtotal': 120,
                  'tax': 0,
                  'serviceCharge': 0,
                  'deliveryFee': 0,
                  'discount': 0,
                  'adjustment': 0,
                  'finalTotal': 120,
                },
                'mathStatus': 'verified',
                'warnings': <String>[],
                'recommendedMode': 'single',
                'availableModes': ['single'],
                'items': [
                  {
                    'id': 'i1',
                    'name': 'لبن',
                    'rawAmount': 120,
                    'allocatedAmount': 120,
                    'category': 'أكل وشرب',
                    'subCategory': 'بقالة',
                    'purpose': {'category': 'groceries', 'sub': 'dairy_eggs'},
                    'purposeLabels': {
                      'categoryAr': 'بقالة وتموين',
                      'subAr': 'ألبان وبيض',
                      'categoryEn': 'Groceries',
                      'subEn': 'Dairy & eggs',
                    },
                  },
                ],
                'categoryGroups': <Object?>[],
              },
            },
          );
          fakeApi.answer('expense.create', (_) => {'id': 777});

          final fakePicker = FakeReceiptImagePickerService(
            mockImage: PickedReceiptImage(
              bytes: Uint8List.fromList(List.filled(200, 42)),
              mimeType: 'image/jpeg',
            ),
          );

          final app = TestApp(
            token: 'stored-token',
            api: fakeApi,
            overrides: [
              userPlanProvider.overrideWith(
                (ref) async => const UserPlanInfo(plan: 'pro', role: 'user'),
              ),
              receiptImagePickerProvider.overrideWithValue(fakePicker),
            ],
          );
          await app.pump(tester);

          await tester.tap(find.byTooltip('صوّر فاتورة'));
          await tester.pumpAndSettle();
          await tester.tap(find.text('الكاميرا'));
          await tester.pumpAndSettle();
          await tester.tap(find.byKey(const ValueKey('receipt-save-button')));
          await tester.pumpAndSettle();

          expect(
            fakeApi.lastInput('expense.create'),
            containsPair('date', '2026-12-23T22:30:00.000Z'),
          );
        },
      );
    },
  );

  testWidgets(
    'cancelling a slow receipt scan keeps the record screen mounted',
    (tester) async {
      final fakeApi = FakeApi();
      fakeApi.answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(fakeApi);
      fakeApi.answer(
        'image.parseReceipt',
        (_) => {
          'amount': 100.0,
          'description': 'فاتورة',
          'category': 'عام',
          'subCategory': null,
          'type': 'expense',
          'ocrText': null,
          'confidence': 0.9,
          'merchant': null,
          'expenseId': null,
          'receiptV2': null,
        },
      );
      final held = fakeApi.hold('image.parseReceipt');

      final fakePicker = FakeReceiptImagePickerService(
        mockImage: PickedReceiptImage(
          bytes: Uint8List.fromList(List.filled(200, 42)),
          mimeType: 'image/jpeg',
        ),
      );

      final app = TestApp(
        token: 'stored-token',
        api: fakeApi,
        overrides: [
          userPlanProvider.overrideWith(
            (ref) async => const UserPlanInfo(plan: 'pro', role: 'user'),
          ),
          receiptImagePickerProvider.overrideWithValue(fakePicker),
        ],
      );
      await app.pump(tester);

      await tester.tap(find.byTooltip('صوّر فاتورة'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('الكاميرا'));
      await tester.pump();

      // After 10 seconds the cancel button appears.
      await tester.pump(const Duration(seconds: 11));
      expect(find.text('إلغاء'), findsOneWidget);

      await tester.tap(find.text('إلغاء'));
      await tester.pumpAndSettle();

      // The dialog closed once and the record screen stays mounted.
      expect(find.byType(RecordComposer), findsOneWidget);
      expect(find.byType(Scaffold), findsWidgets);

      held.complete();
      await tester.pumpAndSettle();
      expect(find.byType(RecordComposer), findsOneWidget);
    },
  );

  testWidgets(
    'confirmed v2 receipt whose save fails queues cleanly and flushes once on reconnect',
    (tester) async {
      final fakeApi = FakeApi();
      fakeApi.answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(fakeApi);
      fakeApi.answer(
        'image.parseReceipt',
        (_) => {
          'amount': 250.0,
          'description': 'صيدلية العزبي',
          'category': 'صحة',
          'subCategory': 'أدوية',
          'purpose': {'category': 'health', 'sub': 'medicine'},
          'type': 'expense',
          'merchant': 'صيدلية العزبي',
          'confidence': 95,
          'ocrText': null,
          'tokensUsed': 1200,
          'parsedBy': 'receipt:v2',
          'expenseId': null,
          'saved': false,
          'receiptV2': {
            'version': 2,
            'receiptGroupId': 'rcpt-grp-net',
            'docType': 'pharmacy',
            'merchant': 'صيدلية العزبي',
            'description': 'صيدلية العزبي',
            'receiptDate': '2026-12-16',
            'dateSuggested': '2026-12-16',
            'dateOld': false,
            'currency': 'EGP',
            'currencyConfidence': 'explicit',
            'paymentMethod': 'cash',
            'totals': {
              'subtotal': 250,
              'tax': 0,
              'serviceCharge': 0,
              'deliveryFee': 0,
              'discount': 0,
              'adjustment': 0,
              'finalTotal': 250,
            },
            'mathStatus': 'verified',
            'warnings': <String>[],
            'recommendedMode': 'single',
            'availableModes': ['single'],
            'items': [
              {
                'id': 'i1',
                'name': 'دواء',
                'rawAmount': 250,
                'allocatedAmount': 250,
                'category': 'صحة',
                'subCategory': 'أدوية',
                'purpose': {'category': 'health', 'sub': 'medicine'},
                'purposeLabels': {
                  'categoryAr': 'صحة',
                  'subAr': 'أدوية',
                  'categoryEn': 'Health',
                  'subEn': 'Medicine',
                },
              },
            ],
            'categoryGroups': <Object?>[],
          },
        },
      );
      final savedByKey = <String, Map<String, Object?>>{};
      var attempts = 0;
      fakeApi.answer('expense.create', (input) {
        final map = Map<String, Object?>.from(input! as Map);
        final key = map['clientRequestId']! as String;
        savedByKey.putIfAbsent(key, () => {'id': 701, ...map});
        if (++attempts == 1) throw http.ClientException('Lost reply');
        return {'id': 701, 'duplicate': true};
      });

      final fakePicker = FakeReceiptImagePickerService(
        mockImage: PickedReceiptImage(
          bytes: Uint8List.fromList(List.filled(200, 42)),
          mimeType: 'image/jpeg',
        ),
      );

      final app = TestApp(
        token: 'stored-token',
        api: fakeApi,
        overrides: [
          userPlanProvider.overrideWith(
            (ref) async => const UserPlanInfo(plan: 'pro', role: 'user'),
          ),
          receiptImagePickerProvider.overrideWithValue(fakePicker),
        ],
      );
      await app.pump(tester);

      await tester.tap(find.byTooltip('صوّر فاتورة'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('الكاميرا'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('receipt-save-button')));
      await tester.pumpAndSettle();

      // Queued (never stuck in `sending`), and flushes automatically on reconnect.
      expect(app.ledgerStore.ledger.outbox, hasLength(1));
      expect(app.ledgerStore.ledger.outbox.single.state, OutboxState.queued);
      final key = app.ledgerStore.ledger.outbox.single.id;

      app.connection.add(true);
      await tester.pumpAndSettle();

      expect(app.ledgerStore.ledger.outbox, isEmpty);
      expect(savedByKey.keys, [key]);
    },
  );

  testWidgets(
    'Pro user hitting token limit on receipt scan sees server message, not Pro receipts offer',
    (tester) async {
      final fakeApi = FakeApi();
      fakeApi.answer('localAuth.me', (_) => phoneUser());
      answerSampleMonth(fakeApi);
      fakeApi.answer(
        'image.parseReceipt',
        (_) => throw const TrpcFailure(
          'FORBIDDEN',
          403,
          'رصيد الذكاء الاصطناعي بتاع الشهر ده خلص. هيرجع أول الشهر الجاي، أو تقدر ترقّي لـ Ultra.',
          limitKind: 'ai_tokens',
        ),
      );

      final fakePicker = FakeReceiptImagePickerService(
        mockImage: PickedReceiptImage(
          bytes: Uint8List.fromList(List.filled(200, 42)),
          mimeType: 'image/jpeg',
        ),
      );

      final app = TestApp(
        token: 'stored-token',
        api: fakeApi,
        overrides: [
          userPlanProvider.overrideWith(
            (ref) async => const UserPlanInfo(plan: 'pro', role: 'user'),
          ),
          receiptImagePickerProvider.overrideWithValue(fakePicker),
        ],
      );
      await app.pump(tester);

      await tester.tap(find.byTooltip('صوّر فاتورة'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('الكاميرا'));
      await tester.pumpAndSettle();

      expect(find.byType(UpgradePromptSheet), findsNothing);
      expect(
        find.textContaining('رصيد الذكاء الاصطناعي بتاع الشهر ده خلص'),
        findsOneWidget,
      );
    },
  );
}
