import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/budgets/budget_models.dart';
import 'package:smartspend_app/src/features/calendar/calendar_models.dart';
import 'package:smartspend_app/src/features/commitments/commitment_models.dart';
import 'package:smartspend_app/src/features/contacts/contact_models.dart';
import 'package:smartspend_app/src/features/goals/goal_models.dart';
import 'package:smartspend_app/src/features/ledger/ledger_models.dart';
import 'package:smartspend_app/src/features/stats/stats_models.dart';
import 'package:smartspend_app/src/features/wallets/wallet_models.dart';

import '../support/sample_commitments.dart';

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
  });
}
