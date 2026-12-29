import 'package:smartspend_api/smartspend_api.dart';

/// One balance row from `expense.getDebtBalances`.
final class DebtBalance {
  const DebtBalance({
    required this.name,
    required this.balance,
    required this.lent,
    required this.received,
    this.contactId,
    this.lastDate,
    this.count = 0,
    this.note,
    this.expenseId,
    this.fromCommitments = 0,
  });

  factory DebtBalance.fromDto(DebtBalanceDto dto) => DebtBalance(
    contactId: dto.contactId,
    name: dto.name,
    balance: dto.balance,
    lent: dto.lent,
    received: dto.received,
    count: dto.count,
    note: dto.note?.trim(),
    expenseId: dto.expenseId,
    fromCommitments: dto.fromCommitments ?? 0,
    lastDate: dto.lastDate != null
        ? DateTime.tryParse(dto.lastDate!)?.toLocal()
        : null,
  );

  factory DebtBalance.fromJson(Map<String, Object?> json) =>
      DebtBalance.fromDto(DebtBalanceDto.fromJson(json));

  final int? contactId;
  final String name;
  final num balance;
  final num lent;
  final num received;
  final DateTime? lastDate;
  final int count;
  final String? note;
  final int? expenseId;

  /// The part of [balance] that comes from debts kept as commitments and not from recorded transactions.
  final num fromCommitments;

  Map<String, Object?> toJson() => {
    'contactId': contactId,
    'name': name,
    'balance': balance,
    'lent': lent,
    'received': received,
    'count': count,
    if (note != null && note!.isNotEmpty) 'note': note,
    if (expenseId != null) 'expenseId': expenseId,
    if (fromCommitments != 0) 'fromCommitments': fromCommitments,
    if (lastDate != null) 'lastDate': lastDate!.toIso8601String(),
  };
}

/// The debts and loan standing of the user (`expense.getDebtBalances`).
final class DebtsSummary {
  const DebtsSummary({
    required this.balances,
    required this.owedToYou,
    required this.youOwe,
  });

  factory DebtsSummary.fromDto(DebtsSummaryDto dto) => DebtsSummary(
    balances: [for (final item in dto.balances) DebtBalance.fromDto(item)],
    owedToYou: dto.owedToYou,
    youOwe: dto.youOwe,
  );

  factory DebtsSummary.fromJson(Map<String, Object?> json) =>
      DebtsSummary.fromDto(DebtsSummaryDto.fromJson(json));

  final List<DebtBalance> balances;
  final num owedToYou;
  final num youOwe;

  num get net => owedToYou - youOwe;

  Map<String, Object?> toJson() => {
    'balances': [for (final b in balances) b.toJson()],
    'owedToYou': owedToYou,
    'youOwe': youOwe,
  };
}

/// A person with their contact details and their calculated debt balance.
final class ContactDebtItem {
  const ContactDebtItem({
    required this.name,
    this.contactId,
    this.relation,
    this.note,
    this.expenseId,
    this.balance = 0,
    this.transactionCount = 0,
    this.isSilenced = false,
    this.fromCommitments = 0,
  });

  final int? contactId;
  final String name;
  final String? relation;
  final String? note;
  final int? expenseId;
  final num balance;
  final int transactionCount;
  final bool isSilenced;

  /// The part of [balance] that comes from debts kept as commitments and not from recorded transactions.
  final num fromCommitments;

  bool get isSettled => balance == 0;
}

/// The aggregated data view for the People & Debts screen.
final class PeopleDebtsData {
  const PeopleDebtsData({
    required this.activeDebts,
    required this.settledContacts,
    required this.totalOwedToYou,
    required this.totalYouOwe,
    this.isOffline = false,
  });

  final List<ContactDebtItem> activeDebts;
  final List<ContactDebtItem> settledContacts;
  final num totalOwedToYou;
  final num totalYouOwe;
  final bool isOffline;

  num get net => totalOwedToYou - totalYouOwe;
}
