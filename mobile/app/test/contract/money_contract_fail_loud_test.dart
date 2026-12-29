import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_app/src/features/ai/ai_models.dart';
import 'package:smartspend_app/src/features/budgets/budget_api.dart';
import 'package:smartspend_app/src/features/budgets/budget_models.dart';
import 'package:smartspend_app/src/features/calendar/calendar_models.dart';
import 'package:smartspend_app/src/features/capture/capture_activity_api.dart';
import 'package:smartspend_app/src/features/capture/capture_api.dart';
import 'package:smartspend_app/src/features/commitments/commitment_api.dart';
import 'package:smartspend_app/src/features/commitments/commitment_models.dart';
import 'package:smartspend_app/src/features/contacts/contact_models.dart';
import 'package:smartspend_app/src/features/contacts/contacts_api.dart';
import 'package:smartspend_app/src/features/goals/goal_models.dart';
import 'package:smartspend_app/src/features/goals/goals_api.dart';
import 'package:smartspend_app/src/features/ledger/ledger_api.dart';
import 'package:smartspend_app/src/features/ledger/ledger_models.dart';
import 'package:smartspend_app/src/features/ledger/receipts/receipt_models.dart';
import 'package:smartspend_app/src/features/seasons/season_models.dart';
import 'package:smartspend_app/src/features/stats/stats_models.dart';
import 'package:smartspend_app/src/features/wallets/wallet_models.dart';
import 'package:smartspend_app/src/features/wallets/wallet_providers.dart';

import '../support/sample_commitments.dart';
import '../support/test_app.dart';

void main() {
  group('money fields fail loudly when renamed or missing', () {
    test(
      'CommitmentsOverview throws when summary.leftThisMonth is renamed',
      () {
        final overview = sampleCommitmentsOverview();
        final summary = Map<String, Object?>.from(
          overview['summary']! as Map<String, Object?>,
        );
        final value = summary.remove('leftThisMonth');
        summary['remainingThisMonth'] = value;
        overview['summary'] = summary;

        expect(
          () => CommitmentsOverview.fromJson(overview),
          throwsA(isA<FormatException>()),
        );
      },
    );

    test('LedgerEntry throws when amount is renamed', () {
      expect(
        () => LedgerEntry.fromJson(const {
          'id': 1,
          'value': '185.00',
          'type': 'expense',
          'category': 'أكل وشرب',
          'date': '2026-10-19T14:20:00Z',
        }),
        throwsA(isA<FormatException>()),
      );
    });

    test('MonthSummary throws when totalExpense is renamed', () {
      expect(
        () => MonthSummary.fromJson(const {
          'totalIncome': 15000,
          'spent': 4250,
          'count': 10,
        }),
        throwsA(isA<FormatException>()),
      );
    });

    test('Wallet throws when balance is renamed', () {
      expect(
        () => Wallet.fromJson(const {
          'id': 1,
          'name': 'كارت CIB',
          'provider': 'CIB',
          'amount': '5000.00',
        }),
        throwsA(isA<FormatException>()),
      );
    });

    test('WalletMonth throws when moneyOut is renamed', () {
      expect(
        () => WalletMonth.fromJson(const {
          'moneyIn': 15000,
          'spent': 185,
          'count': 2,
        }),
        throwsA(isA<FormatException>()),
      );
    });

    test('CashPosition throws when duesKnown is renamed', () {
      expect(
        () => CashPosition.fromJson(const {
          'untilIsPayday': true,
          'until': '2026-11-25',
          'days': 16,
          'wallets': {'total': 5000, 'count': 1, 'unknownAge': 0},
          'knownDues': 1200,
          'incomeConfirmed': 0,
          'incomeEstimated': 0,
        }),
        throwsA(isA<FormatException>()),
      );
    });

    test('DebtsSummary throws when owedToYou is renamed', () {
      expect(
        () => DebtsSummary.fromJson(const {
          'balances': <Object?>[],
          'totalLent': 500,
          'youOwe': 0,
        }),
        throwsA(isA<FormatException>()),
      );
    });

    test('YearlyStatsData throws when totalExpense is renamed', () {
      expect(
        () => YearlyStatsData.fromJson('2026', const {
          'spent': 12000,
          'totalIncome': 50000,
          'netFlow': 38000,
          'count': 42,
          'monthlyData': <Object?>[],
        }),
        throwsA(isA<ApiContractException>()),
      );
    });

    test('MonthStats throws when totalExpense is renamed', () {
      expect(
        () => MonthStats.fromJson(const {
          'spent': 1200,
          'totalIncome': 5000,
          'dailyAverage': 40,
        }),
        throwsA(isA<ApiContractException>()),
      );
    });

    test(
      'BudgetStatus throws when monthlyLimit or currentSpent is renamed',
      () {
        expect(
          () => BudgetStatus.fromJson(const {
            'id': 1,
            'title': 'أكل وشرب',
            'limit': '3000.00',
            'currentSpent': 500,
            'percentage': 17,
            'isExceeded': false,
            'isNearLimit': false,
          }),
          throwsA(isA<ApiContractException>()),
        );
      },
    );

    test('Goal throws when savedAmount is renamed', () {
      expect(
        () => Goal.fromJson(const {
          'id': 1,
          'title': 'لابتوب',
          'targetAmount': '30000.00',
          'status': 'active',
          'saved': 1000,
        }),
        throwsA(isA<ApiContractException>()),
      );
    });

    test('DueDate throws when paid is renamed', () {
      expect(
        () => DueDate.fromJson(const {
          'cashflowId': 1,
          'dueDay': '2026-11-12',
          'title': 'Netflix',
          'kind': 'subscription',
          'direction': 'out',
          'status': 'due',
          'amount': 240,
          'paidAmount': 0,
        }),
        throwsA(isA<ApiContractException>()),
      );
    });

    test('Goal throws when required-nullable savedAmount or monthlyNeeded key is omitted', () {
      final missingSaved = sampleGoal(id: 1, title: 'لابتوب')
        ..remove('savedAmount');
      expect(
        () => Goal.fromJson(missingSaved),
        throwsA(isA<ApiContractException>()),
      );

      final missingMonthly = sampleGoal(id: 1, title: 'لابتوب')
        ..remove('monthlyNeeded');
      expect(
        () => Goal.fromJson(missingMonthly),
        throwsA(isA<ApiContractException>()),
      );
    });

    test('Wallet throws when required-nullable creditLimit or balanceMoved key is omitted', () {
      final missingLimit = sampleWallet(id: 1, name: 'كارت CIB')
        ..remove('creditLimit');
      expect(
        () => Wallet.fromJson(missingLimit),
        throwsA(isA<ApiContractException>()),
      );

      final missingMoved = sampleWallet(id: 1, name: 'كارت CIB')
        ..remove('balanceMoved');
      expect(
        () => Wallet.fromJson(missingMoved),
        throwsA(isA<ApiContractException>()),
      );
    });

    test('ParsedItem throws when amount is missing', () {
      expect(
        () => ParsedItem.fromJson(const {
          'type': 'expense',
          'category': 'أكل وشرب',
        }),
        throwsA(isA<ApiContractException>()),
      );
    });

    test('SeasonSpending throws when totalSpent is missing', () {
      expect(
        () => SeasonSpending.fromJson(const {
          'seasonId': 'ramadan',
          'seasonName': 'رمضان',
          'startDate': '2026-02-18',
          'endDate': '2026-03-19',
          'count': 3,
          'categoryBreakdown': <Object?>[],
        }),
        throwsA(isA<ApiContractException>()),
      );
    });

    test(
      'ReceiptData and ReceiptV2 throw when required money totals are missing',
      () {
        expect(
          () => ReceiptData.fromJson(const {
            'description': 'كارفور',
            'category': 'أكل وشرب',
            'subCategory': null,
            'type': 'expense',
            'merchant': null,
            'confidence': 0.9,
            'ocrText': null,
            'expenseId': null,
            'receiptV2': null,
          }),
          throwsA(isA<ApiContractException>()),
        );

        expect(
          () => ReceiptTotals.fromJson(const {
            'subtotal': 100,
            'tax': 14,
            'serviceCharge': 0,
            'deliveryFee': 0,
            'discount': 0,
            'adjustment': 0,
          }),
          throwsA(isA<ApiContractException>()),
        );
      },
    );

    test(
      'MonthComparison and MonthTotals throw when totalExpense is missing',
      () {
        expect(
          () => MonthTotals.fromJson(const {
            'totalIncome': 15000,
            'netFlow': 10000,
            'transactionCount': 5,
          }),
          throwsA(isA<ApiContractException>()),
        );

        expect(
          () => MonthComparison.fromJson(
            const {
              'data': {
                'month1': {
                  'totalExpense': 1000,
                  'totalIncome': 5000,
                  'netFlow': 4000,
                  'transactionCount': 3,
                },
                'month2': {
                  'totalExpense': 800,
                  'totalIncome': 5000,
                  'netFlow': 4200,
                  'transactionCount': 2,
                },
              },
            },
            firstMonth: '2026-10',
            secondMonth: '2026-09',
          ),
          throwsA(isA<ApiContractException>()),
        );
      },
    );

    test('NotMinePreview throws when past totals or required-nullable keys are missing', () {
      expect(
        () => NotMinePreview.fromJson(const {
          'walletId': null,
          'walletName': null,
          'sourceSlug': 'cib',
          'sender': null,
          'digits': ['1234'],
          'mark': null,
          'wholeSender': false,
          'past': {'count': 1, 'moneyOut': '100.00'},
        }),
        throwsA(isA<ApiContractException>()),
      );
    });

    test('SmartProfileSummary throws when required gamification or legacy is missing', () {
      expect(
        () => SmartProfileSummary.fromJson(const {
          'financialInfo': <String, Object?>{},
          'profileCompleted': true,
        }),
        throwsA(isA<ApiContractException>()),
      );
    });
  });

  group(
    'wrapper APIs fail loud and ledger sends placeHint and paymentMethod',
    () {
      TrpcClient clientFor(FakeApi api) => TrpcClient(
        baseUri: Uri.parse('http://localhost:3000'),
        httpClient: api.client,
      );

      test(
        'BudgetApi.listBudgets fails loud when budgets wrapper key is missing',
        () async {
          final api = FakeApi()
            ..answer('budget.list', (_) => <String, Object?>{});
          await expectLater(
            BudgetApi(clientFor(api)).listBudgets(),
            throwsA(isA<ApiContractException>()),
          );
        },
      );

      test(
        'GoalsApi.listGoals fails loud when goals or isPro is missing',
        () async {
          final api = FakeApi()
            ..answer('goals.list', (_) => {'goals': <Object?>[]});
          await expectLater(
            GoalsApi(clientFor(api)).listGoals(),
            throwsA(isA<ApiContractException>()),
          );
        },
      );

      test(
        'ContactsApi.listContacts fails loud when contacts key is missing',
        () async {
          final api = FakeApi()
            ..answer('profile.listContacts', (_) => <String, Object?>{});
          await expectLater(
            ContactsApi(clientFor(api)).listContacts(),
            throwsA(isA<ApiContractException>()),
          );
        },
      );

      test(
        'CommitmentApi.defaults fails loud when remindHour is missing',
        () async {
          final api = FakeApi()
            ..answer('commitments.defaults', (_) => {'remindDaysBefore': 2});
          await expectLater(
            CommitmentApi(clientFor(api)).defaults(),
            throwsA(isA<ApiContractException>()),
          );
        },
      );

      test(
        'LedgerApi.save and update transmit placeHint and paymentMethod',
        () async {
          final api = FakeApi()
            ..answer('expense.create', (_) => {'id': 900})
            ..answer('expense.update', (_) => {'success': true});
          final ledger = LedgerApi(clientFor(api));

          await ledger.save(
            const [
              ParsedItem(
                amount: 185,
                type: 'expense',
                category: 'أكل وشرب',
                description: 'غداء',
                placeHint: 'المعادي',
                paymentMethod: 'instapay',
              ),
            ],
            rawText: 'غداء 185 انستاباي في المعادي',
            requestId: 'req-place-method',
          );
          expect(
            api.lastInput('expense.create'),
            containsPair('placeHint', 'المعادي'),
          );
          expect(
            api.lastInput('expense.create'),
            containsPair('paymentMethod', 'instapay'),
          );

          await ledger.update(
            id: 900,
            placeHint: 'الزمالك',
            paymentMethod: 'card',
          );
          expect(
            api.lastInput('expense.update'),
            containsPair('placeHint', 'الزمالك'),
          );
          expect(
            api.lastInput('expense.update'),
            containsPair('paymentMethod', 'card'),
          );
        },
      );

      test('strict list callers throw ApiContractException on non-List or non-Map elements', () async {
        for (final badPayload in <Object?>[
          const <String, Object?>{'unexpected': true},
          const <Object?>['not-a-map'],
        ]) {
          final api = FakeApi()
            ..answer('wallet.getWallets', (_) => badPayload)
            ..answer('commitments.month', (_) => badPayload)
            ..answer('commitments.subscriptions', (_) => badPayload)
            ..answer('commitments.paymentsFor', (_) => badPayload)
            ..answer('commitments.linksFor', (_) => badPayload)
            ..answer('capture.activity', (_) => badPayload)
            ..answer('capture.pending', (_) => badPayload)
            ..answer('expense.byClientRequestIds', (_) => badPayload)
            ..answer('goals.contributions', (_) => badPayload);
          final client = clientFor(api);

          await expectLater(
            WalletsRepository(client).list(),
            throwsA(isA<ApiContractException>()),
          );
          await expectLater(
            CommitmentApi(client).month('2026-12'),
            throwsA(isA<ApiContractException>()),
          );
          await expectLater(
            CommitmentApi(client).subscriptions(),
            throwsA(isA<ApiContractException>()),
          );
          await expectLater(
            CommitmentApi(client).paymentsFor(1, '2026-12-01'),
            throwsA(isA<ApiContractException>()),
          );
          await expectLater(
            CommitmentApi(client).linksFor(const [1]),
            throwsA(isA<ApiContractException>()),
          );
          await expectLater(
            CaptureActivityApi(client).activity(),
            throwsA(isA<ApiContractException>()),
          );
          await expectLater(
            CaptureApi(client).pending(),
            throwsA(isA<ApiContractException>()),
          );
          await expectLater(
            LedgerApi(client).byClientRequestIds(const ['req-1']),
            throwsA(isA<ApiContractException>()),
          );
          await expectLater(
            GoalsApi(client).contributions(1),
            throwsA(isA<ApiContractException>()),
          );
        }
      });
    },
  );
}
