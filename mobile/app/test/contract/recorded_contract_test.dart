import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_app/src/features/budgets/budget_models.dart';
import 'package:smartspend_app/src/features/calendar/calendar_models.dart';
import 'package:smartspend_app/src/features/capture/capture_activity_api.dart';
import 'package:smartspend_app/src/features/commitments/commitment_models.dart';
import 'package:smartspend_app/src/features/contacts/contact_models.dart';
import 'package:smartspend_app/src/features/goals/goal_models.dart';
import 'package:smartspend_app/src/features/ledger/ledger_models.dart';
import 'package:smartspend_app/src/features/stats/stats_models.dart';
import 'package:smartspend_app/src/features/wallets/wallet_models.dart';

Map<String, Object?> _loadFixtures() {
  final candidates = [
    File('../../contracts/mobile-contract-fixtures.json'),
    File('contracts/mobile-contract-fixtures.json'),
  ];
  for (final file in candidates) {
    if (file.existsSync()) {
      return Map<String, Object?>.from(
        jsonDecode(file.readAsStringSync()) as Map,
      );
    }
  }
  throw StateError('contracts/mobile-contract-fixtures.json not found');
}

Map<String, Object?> _asMap(Object? raw) =>
    Map<String, Object?>.from(raw! as Map);

List<Map<String, Object?>> _asList(Object? raw) => [
  for (final item in raw! as List) Map<String, Object?>.from(item as Map),
];

void main() {
  final fixtures = _loadFixtures();

  test('covers every procedure declared in mobileContractProcedures', () {
    expect(
      fixtures.keys.toSet(),
      equals(mobileContractProcedures.keys.toSet()),
    );
  });

  test('decodes every recorded server response through generated DTOs and app models', () {
    // Ledger
    final listPage = LedgerPage.fromJson(_asMap(fixtures['expense.list']));
    expect(listPage.entries, isNotEmpty);

    final single = LedgerEntry.fromJson(_asMap(fixtures['expense.getById']));
    expect(single.amount, greaterThan(0));
    expect(single.placeHint, 'كشري التحرير');
    expect(single.paymentMethod, 'card');
    // Offline round-trip preserves shared entry fields.
    final roundTrip = LedgerEntry.fromJson(single.toJson());
    expect(roundTrip.placeHint, 'كشري التحرير');
    expect(roundTrip.paymentMethod, 'card');

    final search = SearchPage.fromJson(
      _asMap(fixtures['expense.searchTransactions']),
    );
    expect(search.entries.any((e) => e.placeHint == 'كشري التحرير'), isTrue);

    final byReq = [
      for (final raw in _asList(fixtures['expense.byClientRequestIds']))
        LedgerEntry.fromJson(raw),
    ];
    expect(byReq, isNotEmpty);

    final summary = MonthSummary.fromJson(
      _asMap(fixtures['expense.getMonthSummary']),
    );
    expect(summary.expense, greaterThan(0));
    expect(MonthSummary.fromJson(summary.toJson()).expense, summary.expense);

    final stats = MonthStats.fromJson(
      _asMap(fixtures['expense.getMonthlyStats']),
    );
    expect(stats.expense, greaterThan(0));
    expect(MonthStats.fromJson(stats.toJson()).expense, stats.expense);

    final yearly = YearlyStatsData.fromJson(
      '2026',
      _asMap(fixtures['expense.getYearlyStats']),
    );
    expect(yearly.count, greaterThan(0));

    final debts = DebtsSummary.fromJson(
      _asMap(fixtures['expense.getDebtBalances']),
    );
    expect(debts.owedToYou, greaterThan(0));
    final debtsOverview = DebtsOverview.fromJson(
      _asMap(fixtures['expense.getDebtBalances']),
    );
    expect(debtsOverview.totalLent, debts.owedToYou);

    if (fixtures['expense.previewCategory'] != null) {
      CategoryPreview.fromJson(_asMap(fixtures['expense.previewCategory']));
    }

    // Commitments
    final overview = CommitmentsOverview.fromJson(
      _asMap(fixtures['commitments.overview']),
    );
    expect(overview.items, isNotEmpty);
    expect(overview.summary.leftThisMonth, greaterThanOrEqualTo(0));

    final detail = CommitmentDetail.fromJson(
      _asMap(fixtures['commitments.detail']),
    );
    expect(detail.commitment.title, 'Netflix');

    final monthDates = [
      for (final raw in _asList(fixtures['commitments.month']))
        DueDate.fromJson(raw),
    ];
    expect(monthDates, isNotEmpty);

    final subs = [
      for (final raw in _asList(fixtures['commitments.subscriptions']))
        CatalogBrand.fromJson(raw),
    ];
    expect(subs, isNotEmpty);

    CommitmentsDefaultsDto.fromJson(_asMap(fixtures['commitments.defaults']));

    for (final raw in _asList(fixtures['commitments.paymentsFor'])) {
      PossiblePayment.fromJson(raw);
    }

    CommitmentQuestions.fromJson(_asMap(fixtures['commitments.questions']));

    final links = [
      for (final raw in _asList(fixtures['commitments.linksFor']))
        CommitmentLink.fromJson(raw),
    ];
    expect(links, isNotEmpty);

    if (fixtures['commitments.forSentence'] != null) {
      SentenceCommitment.fromJson(_asMap(fixtures['commitments.forSentence']));
    }

    // Wallets
    final wallets = [
      for (final raw in _asList(fixtures['wallet.getWallets']))
        Wallet.fromJson(raw),
    ];
    expect(wallets, isNotEmpty);
    expect(
      Wallet.fromJson(wallets.first.toJson()).balance,
      wallets.first.balance,
    );

    final walletMonth = WalletMonth.fromJson(
      _asMap(fixtures['wallet.getWalletMonth']),
    );
    expect(walletMonth.count, greaterThan(0));

    final walletTx = LedgerPage.fromJson(
      _asMap(fixtures['wallet.getWalletTransactions']),
    );
    expect(walletTx.entries, isNotEmpty);

    // Coach / Calendar
    final coach = CoachOverviewData.fromJson(
      _asMap(fixtures['coach.overview']),
    );
    expect(coach.position.walletsCount, greaterThan(0));

    // Budgets, Goals, Contacts, Capture Activity
    final budgetList = BudgetListDto.fromJson(_asMap(fixtures['budget.list']));
    expect(budgetList.budgets, isNotEmpty);
    final budget = BudgetStatus.fromDto(budgetList.budgets.first);
    expect(budget.monthlyLimit, 3000);

    final goalsList = GoalsListDto.fromJson(_asMap(fixtures['goals.list']));
    expect(goalsList.goals, isNotEmpty);
    final goal = Goal.fromDto(goalsList.goals.first);
    expect(goal.targetAmount, 30000);

    final contactList = ContactListDto.fromJson(
      _asMap(fixtures['profile.listContacts']),
    );
    expect(contactList.contacts, isNotEmpty);
    final contact = ContactSummary.fromDto(contactList.contacts.first);
    expect(contact.name, 'أحمد علي');

    for (final raw in _asList(fixtures['capture.activity'])) {
      CaptureActivityItem.fromJson(raw);
    }
  });
}
