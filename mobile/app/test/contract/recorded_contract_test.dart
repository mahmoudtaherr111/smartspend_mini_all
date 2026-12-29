import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_app/src/features/ai/ai_models.dart';
import 'package:smartspend_app/src/features/budgets/budget_models.dart';
import 'package:smartspend_app/src/features/calendar/calendar_models.dart';
import 'package:smartspend_app/src/features/capture/capture_activity_api.dart';
import 'package:smartspend_app/src/features/capture/capture_api.dart';
import 'package:smartspend_app/src/features/commitments/commitment_models.dart';
import 'package:smartspend_app/src/features/contacts/contact_models.dart';
import 'package:smartspend_app/src/features/goals/goal_models.dart';
import 'package:smartspend_app/src/features/ledger/ledger_models.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/seasons/season_models.dart';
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

  test('decodes every recorded server response through generated DTOs and app models with non-empty nested payloads', () async {
    // Ledger
    final listPage = LedgerPage.fromJson(_asMap(fixtures['expense.list']));
    expect(listPage.entries, isNotEmpty);
    final bundledInList = listPage.entries.firstWhere(
      (e) => e.bundleTotal != null,
    );
    expect(bundledInList.bundlePrincipal, 185);
    expect(bundledInList.bundleFee, 15);
    expect(bundledInList.bundleTotal, 200);
    expect(bundledInList.purposeLabels, isNotNull);

    final single = LedgerEntry.fromJson(_asMap(fixtures['expense.getById']));
    expect(single.amount, greaterThan(0));
    expect(single.placeHint, 'كشري التحرير');
    expect(single.paymentMethod, 'card');
    expect(single.bundlePrincipal, 185);
    expect(single.bundleFee, 15);
    expect(single.bundleTotal, 200);
    expect(single.purposeLabels, isNotNull);

    // Offline FileLedgerStore round-trip preserves placeHint, paymentMethod, and bundle principal/fee/total.
    final tempDir = await Directory.systemTemp.createTemp(
      'smartspend_contract_',
    );
    addTearDown(() => tempDir.delete(recursive: true));
    final store = FileLedgerStore(() async => tempDir);
    final summary = MonthSummary.fromJson(
      _asMap(fixtures['expense.getMonthSummary']),
    );
    final stats = MonthStats.fromJson(
      _asMap(fixtures['expense.getMonthlyStats']),
    );
    final wallets = [
      for (final raw in _asList(fixtures['wallet.getWallets']))
        Wallet.fromJson(raw),
    ];
    await store.write(
      StoredLedger(
        accountKey: 'local:88994',
        recent: listPage,
        summaryMonth: '2026-12',
        summary: summary,
        statsByMonth: {'2026-12': stats},
        wallets: wallets,
      ),
    );
    final restored = await store.read();
    final restoredSingle = restored.recent!.entries.firstWhere(
      (e) => e.id == single.id,
    );
    expect(restoredSingle.placeHint, 'كشري التحرير');
    expect(restoredSingle.paymentMethod, 'card');
    expect(restoredSingle.bundlePrincipal, 185);
    expect(restoredSingle.bundleFee, 15);
    expect(restoredSingle.bundleTotal, 200);
    expect(restored.summary!.expense, summary.expense);
    expect(restored.statsByMonth['2026-12']!.expense, stats.expense);
    expect(restored.wallets!.first.balance, wallets.first.balance);

    final search = SearchPage.fromJson(
      _asMap(fixtures['expense.searchTransactions']),
    );
    expect(search.entries.any((e) => e.placeHint == 'كشري التحرير'), isTrue);

    final byReq = [
      for (final raw in _asList(fixtures['expense.byClientRequestIds']))
        LedgerEntry.fromJson(raw),
    ];
    expect(byReq, isNotEmpty);

    expect(summary.expense, greaterThan(0));
    expect(MonthSummary.fromJson(summary.toJson()).expense, summary.expense);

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

    // Server stub currently returns null for `expense.previewCategory`; verify both null live response and strict DTO decode.
    if (fixtures['expense.previewCategory'] != null) {
      CategoryPreview.fromJson(_asMap(fixtures['expense.previewCategory']));
    }
    final preview = CategoryPreview.fromJson(const {
      'amount': 100,
      'category': 'أكل وشرب',
      'subCategory': 'مطاعم',
      'itemCount': 1,
    });
    expect(preview.amount, 100);

    final season = SeasonSpending.fromJson(
      _asMap(fixtures['expense.getSeasonSpending']),
    );
    expect(season.total, greaterThan(0));
    expect(season.byCategory, isNotEmpty);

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
    expect(detail.dates.any((d) => d.settlements.isNotEmpty), isTrue);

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

    final defaults = CommitmentsDefaultsDto.fromJson(
      _asMap(fixtures['commitments.defaults']),
    );
    expect(defaults.remindDaysBefore, greaterThanOrEqualTo(0));

    final payments = [
      for (final raw in _asList(fixtures['commitments.paymentsFor']))
        PossiblePayment.fromJson(raw),
    ];
    expect(payments, isNotEmpty);

    final questions = CommitmentQuestions.fromJson(
      _asMap(fixtures['commitments.questions']),
    );
    expect(questions.links, isNotEmpty);

    final links = [
      for (final raw in _asList(fixtures['commitments.linksFor']))
        CommitmentLink.fromJson(raw),
    ];
    expect(links, isNotEmpty);

    if (fixtures['commitments.forSentence'] != null) {
      SentenceCommitment.fromJson(_asMap(fixtures['commitments.forSentence']));
    }

    // Wallets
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
    expect(coach.plan, isNotNull);
    expect(coach.plan!.steps, isNotEmpty);
    expect(coach.due.any((d) => d.settlements.isNotEmpty), isTrue);

    // Budgets, Goals, Contacts, Smart Profile, Capture, Compare Months
    final budgetList = BudgetListDto.fromJson(_asMap(fixtures['budget.list']));
    expect(budgetList.budgets, isNotEmpty);
    final budget = BudgetStatus.fromDto(budgetList.budgets.first);
    expect(budget.monthlyLimit, 3000);

    final goalsList = GoalsListDto.fromJson(_asMap(fixtures['goals.list']));
    expect(goalsList.goals, isNotEmpty);
    final goal = Goal.fromDto(goalsList.goals.first);
    expect(goal.targetAmount, 30000);
    expect(goal.savedAmount, 5000);

    final goalContribs = [
      for (final raw in _asList(fixtures['goals.contributions']))
        GoalContribution.fromJson(raw),
    ];
    expect(goalContribs, isNotEmpty);
    expect(goalContribs.first.amount, 5000);

    final contactList = ContactListDto.fromJson(
      _asMap(fixtures['profile.listContacts']),
    );
    expect(contactList.contacts, isNotEmpty);
    final contact = ContactSummary.fromDto(contactList.contacts.first);
    expect(contact.name, 'أحمد علي');

    final smartProfile = SmartProfileSummary.fromJson(
      _asMap(fixtures['profile.getSmartProfile']),
    );
    expect(smartProfile.monthlyIncome, 15000);
    expect(smartProfile.profileCompleted, isTrue);

    final activity = [
      for (final raw in _asList(fixtures['capture.activity']))
        CaptureActivityItem.fromJson(raw),
    ];
    expect(activity, isNotEmpty);

    final pendingCaptures = [
      for (final raw in _asList(fixtures['capture.pending']))
        ?PendingCapture.fromJson(raw),
    ];
    expect(pendingCaptures, isNotEmpty);
    expect(pendingCaptures.first.amount, 320);

    final notMine = NotMinePreview.fromJson(
      _asMap(fixtures['capture.ignoreTarget']),
    );
    expect(notMine.walletId, isNotNull);
    expect(notMine.pastCount, greaterThan(0));

    final comparison = MonthComparison.fromJson(
      _asMap(fixtures['ai.compareMonths']),
      firstMonth: '2026-12',
      secondMonth: '2026-11',
    );
    expect(comparison.hasFigures, isTrue);
    expect(comparison.first!.expense, greaterThan(0));

    final cachedInsights = CachedMonthlyInsightsDto.fromJson(
      _asMap(fixtures['ai.getCachedMonthlyInsights']),
    );
    expect(cachedInsights.exists, isA<bool>());
    expect(cachedInsights.isPreCloseDraft, isA<bool>());
  });
}
