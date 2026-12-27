import 'package:flutter/foundation.dart';
import 'package:smartspend_api/smartspend_api.dart';

/// The five logics a commitment follows (docs/decisions/0051-commitments-ecosystem.md).
enum CommitmentShape { fixed, schedule, recurring, balance, gam3eya }

CommitmentShape shapeOf(String? value) => switch (value) {
  'fixed' => CommitmentShape.fixed,
  'schedule' => CommitmentShape.schedule,
  'balance' => CommitmentShape.balance,
  'gam3eya' => CommitmentShape.gam3eya,
  _ => CommitmentShape.recurring,
};

String? _nonEmpty(String? value) =>
    value != null && value.isNotEmpty ? value : null;

/// A known service's brand from the server's catalog (Netflix, Shahid…); the admin can set its logo and colour.
@immutable
class CatalogBrand {
  const CatalogBrand({
    required this.slug,
    required this.name,
    required this.nameAr,
    this.brandColor,
    this.logoUrl,
    this.cycle = 'monthly',
    this.group = 'general_subscriptions',
    this.aliases = const [],
  });

  factory CatalogBrand.fromDto(CatalogBrandDto dto) => CatalogBrand(
    slug: dto.slug,
    name: dto.name,
    nameAr: dto.nameAr,
    brandColor: _nonEmpty(dto.brandColor),
    logoUrl: _nonEmpty(dto.logoUrl),
    cycle: dto.cycle ?? 'monthly',
    group: dto.group ?? 'general_subscriptions',
    aliases: [
      for (final alias in dto.aliases ?? const <String>[])
        if (alias.trim().isNotEmpty) alias,
    ],
  );

  factory CatalogBrand.fromJson(Map<String, Object?> json) =>
      CatalogBrand.fromDto(CatalogBrandDto.fromJson(json));

  final String slug;
  final String name;
  final String nameAr;
  final String? brandColor;
  final String? logoUrl;
  final String cycle;

  /// streaming | music | ai_tools | software | general_subscriptions: the picker's sections.
  final String group;

  /// Other names people call it by («جي بي تي», "Claude Code"), set in the admin catalog: the search finds it by
  /// these too (docs/decisions/0074-one-brand-resolver.md).
  final List<String> aliases;
}

/// One due date of a commitment, with its status as the server decided it (mobile rule 8).
@immutable
class DueDate {
  const DueDate({
    required this.cashflowId,
    required this.dueDay,
    required this.day,
    required this.title,
    required this.kind,
    required this.direction,
    required this.status,
    this.amount,
    this.paid = 0,
    this.remaining,
    this.number,
    this.total,
    this.label,
    this.estimated = false,
    this.undated = false,
    this.key,
    this.settlements = const [],
    this.catalogSlug,
    this.brandColor,
    this.logoUrl,
  });

  factory DueDate.fromDto(
    DueDateDto dto, {
    List<LinkedPayment>? overrideSettlements,
  }) => DueDate(
    cashflowId: dto.cashflowId,
    dueDay: dto.dueDay,
    day: dto.day ?? dto.effectiveDay ?? dto.dueDay,
    title: dto.title,
    kind: dto.kind,
    direction: dto.direction,
    status: dto.status,
    amount: dto.amount,
    paid: dto.paid,
    remaining: dto.remaining,
    number: dto.number,
    total: dto.total,
    label: _nonEmpty(dto.label),
    estimated: dto.estimated ?? false,
    undated: dto.undated ?? false,
    key: _nonEmpty(dto.key),
    settlements:
        overrideSettlements ??
        [
          for (final item in dto.settlements ?? const <LinkedPaymentDto>[])
            LinkedPayment.fromDto(item),
        ],
    catalogSlug: _nonEmpty(dto.catalogSlug),
    brandColor: _nonEmpty(dto.brandColor),
    logoUrl: _nonEmpty(dto.logoUrl),
  );

  factory DueDate.fromJson(Map<String, Object?> json) =>
      DueDate.fromDto(DueDateDto.fromJson(json));

  final int cashflowId;

  /// The key the server's payments use; [day] is when it is due after a move.
  final String dueDay;
  final String day;
  final String title;
  final String kind;
  final String direction;

  /// paid | partial | due | overdue | unconfirmed | skipped
  final String status;
  final num? amount;
  final num paid;
  final num? remaining;
  final int? number;
  final int? total;
  final String? label;
  final bool estimated;
  final bool undated;

  /// The question key of an app-open "اتدفع؟".
  final String? key;
  final List<LinkedPayment> settlements;
  final String? catalogSlug;
  final String? brandColor;
  final String? logoUrl;

  bool get isPaid => status == 'paid';
  bool get isOpen => status != 'paid' && status != 'skipped';
  bool get isIncome => direction == 'in';
}

/// A payment linked to a due date, and how it got there.
@immutable
class LinkedPayment {
  const LinkedPayment({
    required this.id,
    required this.amount,
    required this.source,
    required this.matchedBy,
    this.expenseId,
    this.expenseSource,
    this.description,
    this.date,
  });

  factory LinkedPayment.fromDto(LinkedPaymentDto dto) {
    final expense = dto.expense;
    return LinkedPayment(
      id: dto.id,
      amount: dto.amount,
      source: dto.source,
      matchedBy: dto.matchedBy,
      expenseId: expense?.id,
      expenseSource: _nonEmpty(expense?.source),
      description: _nonEmpty(expense?.description),
      date: DateTime.tryParse(expense?.date ?? '')?.toLocal(),
    );
  }

  factory LinkedPayment.fromJson(Map<String, Object?> json) =>
      LinkedPayment.fromDto(LinkedPaymentDto.fromJson(json));

  final int id;
  final num amount;

  /// linked | declared
  final String source;

  /// user | auto | question | voice | chat
  final String matchedBy;
  final int? expenseId;

  /// voice | manual | sms | image…
  final String? expenseSource;
  final String? description;
  final DateTime? date;
}

@immutable
class CommitmentProgress {
  const CommitmentProgress({
    this.paidCount,
    this.totalCount,
    this.remainingAmount,
    this.paidAmount = 0,
    this.next,
    this.lastDay,
    this.overdue = 0,
  });

  factory CommitmentProgress.fromDto(CommitmentProgressDto dto) =>
      CommitmentProgress(
        paidCount: dto.paidCount,
        totalCount: dto.totalCount,
        remainingAmount: dto.remainingAmount,
        paidAmount: dto.paidAmount,
        next: dto.next != null ? DueDate.fromDto(dto.next!) : null,
        lastDay: _nonEmpty(dto.lastDay),
        overdue: dto.overdue,
      );

  factory CommitmentProgress.fromJson(Map<String, Object?> json) =>
      CommitmentProgress.fromDto(CommitmentProgressDto.fromJson(json));

  final int? paidCount;
  final int? totalCount;
  final num? remainingAmount;
  final num paidAmount;
  final DueDate? next;
  final String? lastDay;
  final int overdue;

  double? get fraction => paidCount != null && (totalCount ?? 0) > 0
      ? (paidCount! / totalCount!).clamp(0.0, 1.0)
      : null;
}

/// A commitment as the hub and its page show it.
@immutable
class Commitment {
  const Commitment({
    required this.id,
    required this.kind,
    required this.shape,
    required this.direction,
    required this.title,
    required this.progress,
    this.amount,
    this.amountVaries = false,
    this.estimatedAmount,
    this.recurrence = 'monthly',
    this.intervalCount = 1,
    this.startDay,
    this.endDay,
    this.occurrenceCount,
    this.totalAmount,
    this.provider,
    this.contactName,
    this.beneficiaryName,
    this.paymentMethod,
    this.gam3eyaTurn,
    this.status = 'active',
    this.remindDaysBefore,
    this.remindHour,
    this.remindersEnabled = true,
    this.catalog,
    this.sayHint,
    this.payoutDay,
    this.payoutAmount,
    this.items = const [],
  });

  factory Commitment.fromDto(CommitmentDto dto) => Commitment(
    id: dto.id,
    kind: dto.kind,
    shape: shapeOf(dto.shape),
    direction: dto.direction,
    title: dto.title,
    amount: dto.amount,
    amountVaries: dto.amountVaries ?? false,
    estimatedAmount: dto.estimatedAmount,
    recurrence: dto.recurrence ?? 'monthly',
    intervalCount: dto.intervalCount ?? 1,
    startDay: _nonEmpty(dto.startDay),
    endDay: _nonEmpty(dto.endDay),
    occurrenceCount: dto.occurrenceCount,
    totalAmount: dto.totalAmount,
    provider: _nonEmpty(dto.provider),
    contactName: _nonEmpty(dto.contactName),
    beneficiaryName: _nonEmpty(dto.beneficiaryName),
    paymentMethod: _nonEmpty(dto.paymentMethod),
    gam3eyaTurn: dto.gam3eyaTurn,
    status: dto.status ?? 'active',
    remindDaysBefore: dto.remindDaysBefore,
    remindHour: dto.remindHour,
    remindersEnabled: dto.remindersEnabled ?? true,
    catalog: dto.catalog != null ? CatalogBrand.fromDto(dto.catalog!) : null,
    sayHint: _nonEmpty(dto.sayHint),
    progress: CommitmentProgress.fromDto(dto.progress),
    payoutDay: _nonEmpty(dto.payout?.dueDay),
    payoutAmount: dto.payout?.amount,
    items: [
      for (final item in dto.items ?? const <CommitmentScheduleItemDto>[])
        (
          dueDay: item.dueDay,
          amount: item.amount,
          label: _nonEmpty(item.label),
        ),
    ],
  );

  factory Commitment.fromJson(Map<String, Object?> json) =>
      Commitment.fromDto(CommitmentDto.fromJson(json));

  final int id;
  final String kind;
  final CommitmentShape shape;
  final String direction;
  final String title;
  final num? amount;
  final bool amountVaries;
  final num? estimatedAmount;
  final String recurrence;
  final int intervalCount;
  final String? startDay;
  final String? endDay;
  final int? occurrenceCount;
  final num? totalAmount;
  final String? provider;
  final String? contactName;
  final String? beneficiaryName;
  final String? paymentMethod;
  final int? gam3eyaTurn;
  final String status;
  final int? remindDaysBefore;
  final int? remindHour;
  final bool remindersEnabled;
  final CatalogBrand? catalog;
  final String? sayHint;
  final CommitmentProgress progress;
  final String? payoutDay;
  final num? payoutAmount;

  /// A schedule's own dates and amounts as they were entered, before any payment or change to one date.
  final List<({String dueDay, num? amount, String? label})> items;

  bool get isIncome => direction == 'in';

  /// The filter group it shows under in the hub.
  CommitmentGroup get group => switch (kind) {
    'installment' ||
    'loan' ||
    'property' ||
    'card' => CommitmentGroup.installments,
    'school' || 'university' || 'lessons' => CommitmentGroup.education,
    'debt' => CommitmentGroup.debts,
    'gam3eya' => CommitmentGroup.gam3eya,
    'salary' || 'freelance' => CommitmentGroup.income,
    _ => isIncome ? CommitmentGroup.income : CommitmentGroup.bills,
  };
}

enum CommitmentGroup { installments, bills, education, debts, gam3eya, income }

@immutable
class CommitmentsSummary {
  const CommitmentsSummary({
    this.dueThisMonth = 0,
    this.paidThisMonth = 0,
    this.leftThisMonth = 0,
    this.overdue = 0,
    this.installmentsLeft = 0,
  });

  factory CommitmentsSummary.fromDto(CommitmentsSummaryDto dto) =>
      CommitmentsSummary(
        dueThisMonth: dto.dueThisMonth,
        paidThisMonth: dto.paidThisMonth,
        leftThisMonth: dto.leftThisMonth,
        overdue: dto.overdue,
        installmentsLeft: dto.installmentsLeft,
      );

  factory CommitmentsSummary.fromJson(Map<String, Object?> json) =>
      CommitmentsSummary.fromDto(CommitmentsSummaryDto.fromJson(json));

  final num dueThisMonth;
  final num paidThisMonth;
  final num leftThisMonth;
  final int overdue;
  final num installmentsLeft;
}

/// `commitments.overview`.
@immutable
class CommitmentsOverview {
  const CommitmentsOverview({
    required this.today,
    this.items = const [],
    this.due = const [],
    this.summary = const CommitmentsSummary(),
  });

  factory CommitmentsOverview.fromDto(CommitmentsOverviewDto dto) =>
      CommitmentsOverview(
        today: dto.today,
        items: [for (final item in dto.items) Commitment.fromDto(item)],
        due: [for (final item in dto.due) DueDate.fromDto(item)],
        summary: CommitmentsSummary.fromDto(dto.summary),
      );

  factory CommitmentsOverview.fromJson(Map<String, Object?> json) =>
      CommitmentsOverview.fromDto(CommitmentsOverviewDto.fromJson(json));

  final String today;
  final List<Commitment> items;
  final List<DueDate> due;
  final CommitmentsSummary summary;
}

/// `commitments.detail`.
@immutable
class CommitmentDetail {
  const CommitmentDetail({
    required this.today,
    required this.commitment,
    this.dates = const [],
    this.filingCategory,
    this.filingSubCategory,
  });

  factory CommitmentDetail.fromDto(CommitmentDetailDto dto) => CommitmentDetail(
    today: dto.today,
    commitment: Commitment.fromDto(dto.commitment),
    dates: [for (final item in dto.dates) DueDate.fromDto(item)],
    filingCategory: _nonEmpty(dto.commitment.filing?.category),
    filingSubCategory: _nonEmpty(dto.commitment.filing?.subCategory),
  );

  factory CommitmentDetail.fromJson(Map<String, Object?> json) =>
      CommitmentDetail.fromDto(CommitmentDetailDto.fromJson(json));

  final String today;
  final Commitment commitment;
  final List<DueDate> dates;

  /// Where its payments are filed in the ledger: «أقساط وفوايد › أقساط».
  final String? filingCategory;
  final String? filingSubCategory;
}

/// A payment already recorded that may be the one that paid a date (`commitments.paymentsFor`).
@immutable
class PossiblePayment {
  const PossiblePayment({
    required this.id,
    required this.amount,
    required this.category,
    this.description,
    this.date,
  });

  factory PossiblePayment.fromDto(PossiblePaymentDto dto) => PossiblePayment(
    id: dto.id,
    amount: dto.amount,
    category: dto.category,
    description: _nonEmpty(dto.description),
    date: DateTime.tryParse(dto.date ?? '')?.toLocal(),
  );

  factory PossiblePayment.fromJson(Map<String, Object?> json) =>
      PossiblePayment.fromDto(PossiblePaymentDto.fromJson(json));

  final int id;
  final num amount;
  final String category;
  final String? description;
  final DateTime? date;
}

/// A choice offered for a payment that may pay one of several commitments.
@immutable
class LinkCandidate {
  const LinkCandidate({
    required this.cashflowId,
    required this.title,
    required this.dueDay,
    this.amount,
  });

  factory LinkCandidate.fromDto(LinkCandidateDto dto) => LinkCandidate(
    cashflowId: dto.cashflowId,
    title: dto.title,
    dueDay: dto.dueDay,
    amount: dto.amount,
  );

  factory LinkCandidate.fromJson(Map<String, Object?> json) =>
      LinkCandidate.fromDto(LinkCandidateDto.fromJson(json));

  final int cashflowId;
  final String title;
  final String dueDay;
  final num? amount;

  String get answer => '$cashflowId:$dueDay';
}

/// A commitment started from a payment («ضيفه لالتزاماتي», decision 0066): its name, amount and day, and the payment
/// that pays its first date.
@immutable
class CommitmentPrefill {
  const CommitmentPrefill({
    required this.title,
    required this.amount,
    required this.day,
    required this.originExpenseId,
  });

  final String title;
  final num amount;

  /// `YYYY-MM-DD`.
  final String day;
  final int originExpenseId;
}

/// What the server did with a payment just saved (`commitments.linksFor`).
@immutable
class CommitmentLink {
  const CommitmentLink({
    required this.expenseId,
    required this.status,
    this.cashflowId,
    this.title,
    this.number,
    this.total,
    this.remainingAmount,
    this.settlementIds = const [],
    this.questionKey,
    this.candidates = const [],
    this.priceFrom,
    this.priceTo,
  });

  factory CommitmentLink.fromDto(CommitmentLinkDto dto) => CommitmentLink(
    expenseId: dto.expenseId,
    status: dto.status,
    cashflowId: dto.cashflowId,
    title: _nonEmpty(dto.title),
    number: dto.number,
    total: dto.total,
    remainingAmount: dto.remainingAmount,
    settlementIds: dto.settlementIds ?? const [],
    questionKey: _nonEmpty(dto.questionKey),
    candidates: [
      for (final item in dto.candidates ?? const <LinkCandidateDto>[])
        LinkCandidate.fromDto(item),
    ],
    priceFrom: dto.priceChange?.from,
    priceTo: dto.priceChange?.to,
  );

  factory CommitmentLink.fromJson(Map<String, Object?> json) =>
      CommitmentLink.fromDto(CommitmentLinkDto.fromJson(json));

  final int expenseId;

  /// linked | ask | none
  final String status;
  final int? cashflowId;
  final String? title;
  final int? number;
  final int? total;
  final num? remainingAmount;
  final List<int> settlementIds;
  final String? questionKey;
  final List<LinkCandidate> candidates;

  /// A subscription or bill linked at a price that moved by at most 15% (decision 0062): the old and the new price.
  final num? priceFrom;
  final num? priceTo;
}

/// A payment waiting for "which commitment is it?".
@immutable
class LinkQuestion {
  const LinkQuestion({
    required this.key,
    required this.amount,
    this.description,
    this.candidates = const [],
  });

  factory LinkQuestion.fromDto(LinkQuestionDto dto) => LinkQuestion(
    key: dto.key,
    amount: dto.expense.amount,
    description: _nonEmpty(dto.expense.description),
    candidates: [
      for (final item in dto.candidates) LinkCandidate.fromDto(item),
    ],
  );

  factory LinkQuestion.fromJson(Map<String, Object?> json) =>
      LinkQuestion.fromDto(LinkQuestionDto.fromJson(json));

  final String key;
  final num amount;
  final String? description;
  final List<LinkCandidate> candidates;
}

/// `commitments.questions`: what the app asks when it opens.
@immutable
class CommitmentQuestions {
  const CommitmentQuestions({this.dueChecks = const [], this.links = const []});

  factory CommitmentQuestions.fromDto(CommitmentQuestionsDto dto) =>
      CommitmentQuestions(
        dueChecks: [for (final item in dto.dueChecks) DueDate.fromDto(item)],
        links: [for (final item in dto.links) LinkQuestion.fromDto(item)],
      );

  factory CommitmentQuestions.fromJson(Map<String, Object?> json) =>
      CommitmentQuestions.fromDto(CommitmentQuestionsDto.fromJson(json));

  final List<DueDate> dueChecks;
  final List<LinkQuestion> links;

  bool get isEmpty => dueChecks.isEmpty && links.isEmpty;
}

/// A sentence naming a commitment without an amount ("دفعت نتفليكس"): what one button would pay.
@immutable
class SentenceCommitment {
  const SentenceCommitment({
    required this.cashflowId,
    required this.title,
    required this.dueDay,
    this.amount,
    this.number,
    this.total,
  });

  factory SentenceCommitment.fromDto(SentenceCommitmentDto dto) =>
      SentenceCommitment(
        cashflowId: dto.cashflowId,
        title: dto.title,
        dueDay: dto.dueDay,
        amount: dto.amount,
        number: dto.number,
        total: dto.total,
      );

  factory SentenceCommitment.fromJson(Map<String, Object?> json) =>
      SentenceCommitment.fromDto(SentenceCommitmentDto.fromJson(json));

  final int cashflowId;
  final String title;
  final String dueDay;
  final num? amount;
  final int? number;
  final int? total;
}
