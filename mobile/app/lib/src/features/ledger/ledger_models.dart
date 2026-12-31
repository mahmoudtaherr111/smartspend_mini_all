/// The ledger as the app reads it from the API: parsed sentences, saved transactions and month totals. Each type
/// reads the JSON the procedure named on it answers with (mobile/AGENTS.md, rule 1), and tolerates what MySQL
/// decimals and optional columns send: amounts as strings, missing or null fields.
library;

import 'package:smartspend_api/smartspend_api.dart';

import '../commitments/commitment_models.dart' show CommitmentLink;
import 'category_names.dart';

export 'package:smartspend_api/smartspend_api.dart'
    show ApiContractException, readAmount;

/// What `ai.parseExpense` decided about a sentence (`api/lib/smart-pipeline.ts#PipelineResult`).
enum ParseDecision {
  /// Sure enough to save without asking.
  autoSave,

  /// Read, but the person should look before it is saved.
  review,

  /// Something is missing; the server asks a question.
  clarify,
}

/// The localized purpose the classifier read, alongside the category the ledger currently stores.
final class ParsedPurposeLabels {
  const ParsedPurposeLabels({
    this.categoryAr = '',
    this.subAr = '',
    this.categoryEn = '',
    this.subEn = '',
  });

  factory ParsedPurposeLabels.fromDto(ParsedPurposeLabelsDto dto) =>
      ParsedPurposeLabels(
        categoryAr: dto.categoryAr,
        subAr: dto.subAr,
        categoryEn: dto.categoryEn,
        subEn: dto.subEn,
      );

  factory ParsedPurposeLabels.fromJson(Map<String, Object?> json) =>
      ParsedPurposeLabels.fromDto(ParsedPurposeLabelsDto.fromJson(json));

  final String categoryAr;
  final String subAr;
  final String categoryEn;
  final String subEn;

  String? label({required bool arabic, String separator = '/'}) {
    final useArabic = arabic || categoryEn.isEmpty;
    final category = useArabic ? categoryAr : categoryEn;
    final sub = useArabic ? subAr : subEn;
    if (category.isEmpty) return null;
    return sub.isEmpty || sub == 'عام' || sub == 'General'
        ? category
        : '$category$separator$sub';
  }

  Map<String, Object?> toJson() => {
    'categoryAr': categoryAr,
    'subAr': subAr,
    'categoryEn': categoryEn,
    'subEn': subEn,
  };
}

/// A selected spending category and subcategory, identified by their taxonomy ids.
final class SpendingPurpose {
  const SpendingPurpose({required this.category, required this.sub});

  static SpendingPurpose? fromJson(Object? json) {
    return switch (json) {
      {'category': final String category, 'sub': final String sub} =>
        SpendingPurpose(category: category, sub: sub),
      _ => null,
    };
  }

  final String category;
  final String sub;

  Map<String, Object?> toJson() => {'category': category, 'sub': sub};

  @override
  bool operator ==(Object other) =>
      other is SpendingPurpose &&
      other.category == category &&
      other.sub == sub;

  @override
  int get hashCode => Object.hash(category, sub);
}

/// One transaction read from a sentence (`api/lib/rule-engine.ts#ParsedTransaction`), as `expense.create` takes it.
final class ParsedItem {
  const ParsedItem({
    required this.amount,
    required this.type,
    required this.category,
    this.subCategory,
    this.description,
    this.date,
    this.direction,
    this.contactId,
    this.personName,
    this.personRelationship,
    this.walletId,
    this.businessId,
    this.source,
    this.placeHint,
    this.paymentMethod,
    this.reviewReasons = const [],
    this.purposeLabels,
    this.purpose,
    this.readingItemId,
    this.clientRequestId,
    this.receiptMeta,
  });

  factory ParsedItem.fromDto(ParsedItemDto dto) => ParsedItem(
    amount: dto.amount,
    type: dto.type,
    category: dto.category,
    subCategory: dto.subCategory,
    description: dto.description,
    date: dto.date,
    direction: dto.direction,
    contactId: dto.contactId,
    personName: dto.personMentioned,
    personRelationship: dto.personRelationship,
    walletId: dto.walletId,
    businessId: dto.businessId,
    source: dto.source,
    placeHint: dto.placeHint,
    paymentMethod: dto.paymentMethod,
    reviewReasons: dto.reviewReasons ?? const [],
    readingItemId: dto.readingItemId,
    clientRequestId: dto.clientRequestId,
    purpose: dto.purpose != null
        ? SpendingPurpose(
            category: dto.purpose!.category,
            sub: dto.purpose!.sub,
          )
        : null,
    purposeLabels: dto.purposeLabels != null
        ? ParsedPurposeLabels.fromDto(dto.purposeLabels!)
        : null,
    receiptMeta: dto.receiptMeta,
  );

  factory ParsedItem.fromJson(Map<String, Object?> json) =>
      ParsedItem.fromDto(ParsedItemDto.fromJson(json));

  final num amount;

  /// `expense`, `income`, `transfer` or `investment`.
  final String type;
  final String category;
  final String? subCategory;
  final String? description;
  final String? date;

  /// `incoming` or `outgoing` for transfers and refunds.
  final String? direction;
  final int? contactId;
  final String? personName;
  final String? personRelationship;
  final int? walletId;
  final int? businessId;
  final String? source;
  final String? placeHint;
  final String? paymentMethod;
  final List<String> reviewReasons;
  final ParsedPurposeLabels? purposeLabels;
  final SpendingPurpose? purpose;
  final String? readingItemId;

  /// Stable per-item idempotency key assigned when the reading arrives, kept across removals and edits.
  final String? clientRequestId;
  final Map<String, Object?>? receiptMeta;

  /// The same keys [ParsedItem.fromJson] reads, so an item can wait in the outbox.
  Map<String, Object?> toJson() => {
    'amount': amount,
    'type': type,
    'category': category,
    'subCategory': subCategory,
    'description': description,
    'date': date,
    'direction': direction,
    if (contactId != null) 'contactId': contactId,
    'person_mentioned': personName,
    'person_relationship': personRelationship,
    'walletId': walletId,
    'businessId': ?businessId,
    'source': source,
    'placeHint': ?placeHint,
    'paymentMethod': ?paymentMethod,
    if (reviewReasons.isNotEmpty) 'reviewReasons': reviewReasons,
    if (purposeLabels != null) 'purposeLabels': purposeLabels!.toJson(),
    'purpose': ?purpose?.toJson(),
    if (readingItemId != null) 'readingItemId': readingItemId,
    if (clientRequestId != null) 'clientRequestId': clientRequestId,
    if (receiptMeta != null) 'receiptMeta': receiptMeta,
  };

  /// The same item carrying a stable [clientRequestId] when none was assigned yet.
  ParsedItem withClientRequestId(String id) => clientRequestId != null
      ? this
      : ParsedItem(
          amount: amount,
          type: type,
          category: category,
          subCategory: subCategory,
          description: description,
          date: date,
          direction: direction,
          contactId: contactId,
          personName: personName,
          personRelationship: personRelationship,
          walletId: walletId,
          businessId: businessId,
          source: source,
          placeHint: placeHint,
          paymentMethod: paymentMethod,
          reviewReasons: reviewReasons,
          purposeLabels: purposeLabels,
          purpose: purpose,
          readingItemId: readingItemId,
          clientRequestId: id,
          receiptMeta: receiptMeta,
        );

  /// The item as the person corrected it on the review card. A new filing drops the reading's purpose labels,
  /// which described the old one, and keeps [readingItemId], so the server learns the correction from the
  /// matching clause (`learnFromReview` in `api/expense-router.ts`).
  ParsedItem corrected({
    num? amount,
    ({String category, String subCategory, SpendingPurpose? purpose})? filing,
    ({int? contactId, String? name, String? relationship})? person,
    String? date,
  }) => ParsedItem(
    amount: amount ?? this.amount,
    type: type,
    category: filing?.category ?? category,
    subCategory: filing == null ? subCategory : filing.subCategory,
    description: description,
    date: date ?? this.date,
    direction: direction,
    contactId: person == null ? contactId : person.contactId,
    personName: person == null ? personName : person.name,
    personRelationship: person == null
        ? personRelationship
        : person.relationship,
    walletId: walletId,
    businessId: businessId,
    source: source,
    placeHint: placeHint,
    paymentMethod: paymentMethod,
    reviewReasons: reviewReasons,
    purposeLabels: filing == null ? purposeLabels : null,
    purpose: filing == null ? purpose : filing.purpose,
    readingItemId: readingItemId,
    clientRequestId: clientRequestId,
    receiptMeta: receiptMeta,
  );

  /// Returns a copy carrying [businessId] when this item does not already have one.
  ParsedItem withBusinessId(int? businessId) =>
      this.businessId != null || businessId == null
      ? this
      : ParsedItem(
          amount: amount,
          type: type,
          category: category,
          subCategory: subCategory,
          description: description,
          date: date,
          direction: direction,
          contactId: contactId,
          personName: personName,
          personRelationship: personRelationship,
          walletId: walletId,
          businessId: businessId,
          source: source,
          placeHint: placeHint,
          paymentMethod: paymentMethod,
          reviewReasons: reviewReasons,
          purposeLabels: purposeLabels,
          purpose: purpose,
          readingItemId: readingItemId,
          clientRequestId: clientRequestId,
          receiptMeta: receiptMeta,
        );

  /// Whether `expense.create` would accept it (`api/expense-router.ts`: a positive amount and a category).
  bool get isSavable => amount > 0 && category.trim().isNotEmpty;

  /// The direction saved with it: transfers and investments when known, and `incoming` for refunds.
  String? get directionToSave {
    if (type == 'transfer' || type == 'investment') {
      return direction == 'incoming' || direction == 'outgoing'
          ? direction
          : null;
    }
    return type == 'expense' && direction == 'incoming' ? 'incoming' : null;
  }

  /// The person linked to a contact by name when no explicit [contactId] was picked
  /// (`contracts/expense-save.ts#personToSave`). A name alone is enough; the relationship travels when known.
  Map<String, String> get personToSave {
    if (contactId != null) return const {};
    final name = (personName ?? '').trim();
    if (name.isEmpty) return const {};
    final relationship = (personRelationship ?? '').trim();
    return {
      'personName': name.length > 60 ? name.substring(0, 60) : name,
      if (relationship.isNotEmpty)
        'personRelationship': relationship.length > 40
            ? relationship.substring(0, 40)
            : relationship,
    };
  }

  /// «أكل وشرب» or «مواصلات/أوبر» when the subcategory says more than «عام», in the language asked for.
  String categoryLabel({bool arabic = true}) =>
      filingName(category, subCategory, arabic: arabic);
}

/// A row of the ledger in the shape a notice of what was saved shows.
ParsedItem savedItemOf(LedgerEntry entry) => ParsedItem(
  amount: entry.amount.abs(),
  type: entry.type,
  category: entry.category,
  subCategory: entry.subCategory,
  description: entry.description,
  placeHint: entry.placeHint,
  paymentMethod: entry.paymentMethod,
  purposeLabels: entry.purposeLabels,
);

/// `ai.parseExpense`'s answer.
final class ParseResult {
  const ParseResult({
    required this.decision,
    required this.items,
    this.clarificationQuestion,
    this.clarificationId,
    this.classificationLogId,
    this.alertMessage,
    this.partialReady = false,
    this.transcript,
    this.restateSentence = false,
    this.noticeOnly = false,
    this.askAbout,
  });

  factory ParseResult.fromDto(ParseExpenseDto dto) => ParseResult(
    decision: switch (dto.decision) {
      'auto_save' => ParseDecision.autoSave,
      'clarify' => ParseDecision.clarify,
      _ => ParseDecision.review,
    },
    items: [for (final item in dto.items) ParsedItem.fromDto(item)],
    clarificationQuestion: dto.clarificationQuestion,
    clarificationId: dto.clarificationId,
    classificationLogId: dto.classificationLogId,
    alertMessage: dto.alertMessage,
    partialReady: dto.partialReady ?? false,
    transcript: dto.text.trim().isNotEmpty ? dto.text.trim() : null,
    restateSentence: dto.restateSentence ?? false,
    noticeOnly: dto.noticeOnly ?? false,
    askAbout: dto.askAbout,
  );

  factory ParseResult.fromJson(Map<String, Object?> json) {
    final decision = requireString(json, 'decision', type: 'ParseResult');
    final rawItems = requireList(json, 'items', type: 'ParseResult');
    final rawText = optionalString(json, 'text', type: 'ParseResult');
    return ParseResult(
      decision: switch (decision) {
        'auto_save' => ParseDecision.autoSave,
        'clarify' => ParseDecision.clarify,
        _ => ParseDecision.review,
      },
      items: [
        for (final item in rawItems)
          requireDto(
            item,
            ParsedItem.fromJson,
            type: 'ParseResult',
            field: 'items',
          ),
      ],
      clarificationQuestion: optionalString(
        json,
        'clarificationQuestion',
        type: 'ParseResult',
      ),
      clarificationId: optionalInt(
        json,
        'clarificationId',
        type: 'ParseResult',
      ),
      classificationLogId: optionalInt(
        json,
        'classificationLogId',
        type: 'ParseResult',
      ),
      alertMessage: optionalString(json, 'alertMessage', type: 'ParseResult'),
      partialReady:
          optionalBool(json, 'partialReady', type: 'ParseResult') ?? false,
      transcript: rawText != null && rawText.trim().isNotEmpty
          ? rawText.trim()
          : null,
      restateSentence:
          optionalBool(json, 'restateSentence', type: 'ParseResult') ?? false,
      noticeOnly:
          optionalBool(json, 'noticeOnly', type: 'ParseResult') ?? false,
      askAbout: optionalString(json, 'askAbout', type: 'ParseResult'),
    );
  }

  final ParseDecision decision;
  final List<ParsedItem> items;
  final String? clarificationQuestion;

  /// The pending question on the server, answered with `expense.answerClarification`.
  final int? clarificationId;

  /// The parse's trace, saved with the items so a correction can teach the classifier.
  final int? classificationLogId;

  /// A note the pipeline wants the person to read, such as an amount it was unsure of.
  final String? alertMessage;

  /// The server has a separate, idempotent booking for the complete items.
  final bool partialReady;

  /// What the server heard or read, kept in memory only (never serialized to `ledger.json`, mobile rule 7).
  final String? transcript;

  /// The original sentence was rejected and a reply replaces it instead of supplying a missing detail.
  final bool restateSentence;

  /// Nothing financial happened (planned, negated, question, chatter); no pending clarification was opened.
  final bool noticeOnly;

  /// Which detail the question asks for (`amount`, `flow`, `person`, `date`, `none`).
  final String? askAbout;

  /// The same reading with the items the person kept and corrected on the review card.
  ParseResult withItems(List<ParsedItem> corrected) => ParseResult(
    decision: decision,
    items: corrected,
    clarificationQuestion: clarificationQuestion,
    clarificationId: clarificationId,
    classificationLogId: classificationLogId,
    alertMessage: alertMessage,
    partialReady: partialReady,
    transcript: transcript,
    restateSentence: restateSentence,
    noticeOnly: noticeOnly,
    askAbout: askAbout,
  );

  /// The same keys [ParseResult.fromJson] reads, so a parse can wait in the outbox for the person.
  /// [transcript] is intentionally omitted so voice transcripts are never persisted on disk.
  Map<String, Object?> toJson() => {
    'decision': switch (decision) {
      ParseDecision.autoSave => 'auto_save',
      ParseDecision.review => 'review',
      ParseDecision.clarify => 'clarify',
    },
    'items': [for (final item in items) item.toJson()],
    'clarificationQuestion': clarificationQuestion,
    'clarificationId': clarificationId,
    'classificationLogId': classificationLogId,
    'alertMessage': alertMessage,
    if (partialReady) 'partialReady': true,
    if (restateSentence) 'restateSentence': true,
    if (noticeOnly) 'noticeOnly': true,
    if (askAbout != null) 'askAbout': askAbout,
  };
}

/// The committed items and questions still pending after a partial booking.
final class PartialBookingResult {
  const PartialBookingResult({
    required this.savedIds,
    required this.questions,
    this.news,
  });

  factory PartialBookingResult.fromJson(Map<String, Object?> json) =>
      PartialBookingResult(
        savedIds: [
          for (final id in json['savedIds'] as List<Object?>? ?? const [])
            if (id is num) id.toInt(),
        ],
        questions: [
          for (final row in json['questions'] as List<Object?>? ?? const [])
            if (row is Map<String, Object?>) PendingClarification.fromJson(row),
        ],
        news: SaveNews.of(json),
      );

  final List<int> savedIds;
  final List<PendingClarification> questions;
  final SaveNews? news;
}

/// What the server says with a save: the commitment each entry paid or may pay (decision 0051), and an entry the bank's
/// message had recorded already (decision 0064).
final class SaveNews {
  const SaveNews({this.links = const [], this.samePayment});

  /// Null when the answer does not say, as for a save found again after its answer was lost.
  static SaveNews? of(Map<String, Object?> json) {
    final links = json['commitmentLinks'];
    if (links is! List<Object?>) return null;
    final same = json['samePayments'];
    return SaveNews(
      links: [
        for (final link in links)
          if (link is Map<String, Object?>) CommitmentLink.fromJson(link),
      ],
      samePayment: same is List<Object?> ? samePaymentIn(same) : null,
    );
  }

  final List<CommitmentLink> links;
  final SamePayment? samePayment;

  /// Whether a commitment moved, or may.
  bool get touchesCommitments => links.any((link) => link.status != 'none');
}

/// An entry just saved that the bank's message had recorded.
typedef SamePayment = ({int expenseId, num amount});

SamePayment? samePaymentIn(List<Object?> rows) {
  final first = rows.firstOrNull;
  if (first is! Map<String, Object?>) return null;
  final id = first['expenseId'];
  final amount = first['amount'];
  return id is int && amount is num ? (expenseId: id, amount: amount) : null;
}

/// A save as the server answered it.
typedef SavedEntries = ({List<int> ids, SaveNews? news});

/// `expense.answerClarification`'s answer: saved, or another question.
final class ClarificationResult {
  const ClarificationResult({
    required this.savedIds,
    required this.savedItems,
    this.nextQuestion,
    this.clarificationId,
    this.reviewItems = const [],
    this.noEntryInAnswer = false,
    this.answerQuestion,
    this.news,
  });

  factory ClarificationResult.fromJson(Map<String, Object?> json) {
    final saved = [
      for (final entry in json['saved'] as List<Object?>? ?? const [])
        if (entry is Map<String, Object?>) entry,
    ];
    return ClarificationResult(
      savedIds: [
        for (final entry in saved)
          if (entry['id'] case final num id) id.toInt(),
      ],
      savedItems: [for (final entry in saved) ParsedItem.fromJson(entry)],
      nextQuestion: json['needsClarification'] == true
          ? json['clarificationQuestion'] as String?
          : null,
      clarificationId: (json['clarificationId'] as num?)?.toInt(),
      reviewItems: _reviewItems(json['reviewItems']),
      noEntryInAnswer: json['noEntryInAnswer'] == true,
      answerQuestion: json['answerQuestion'] as String?,
      news: SaveNews.of(json),
    );
  }

  /// What the person sends to save the entries a question asks to confirm. The server takes other plain words of
  /// agreement too.
  static const String agree = 'save';

  final List<int> savedIds;
  final List<ParsedItem> savedItems;
  final SaveNews? news;

  /// Set when the server needs one more answer.
  final String? nextQuestion;
  final int? clarificationId;

  /// The entries the next question asks to confirm; [agree] saves exactly these.
  final List<ParsedItem> reviewItems;

  /// The answer held no entry: the same question stands.
  final bool noEntryInAnswer;

  /// What the server asked about that answer; null when it only had no amount.
  final String? answerQuestion;
}

List<ParsedItem> _reviewItems(Object? json) => [
  for (final item in json as List<Object?>? ?? const [])
    if (item is Map<String, Object?>) ParsedItem.fromJson(item),
];

/// A saved transaction, a row of `expenses` as `expense.list` or `expense.getById` returns it.
final class LedgerEntry {
  const LedgerEntry({
    required this.id,
    required this.amount,
    required this.type,
    required this.category,
    required this.date,
    this.subCategory,
    this.description,
    this.rawText,
    this.placeHint,
    this.paymentMethod,
    this.source,
    this.walletId,
    this.contactId,
    this.movementKind,
    this.movement,
    this.parentExpenseId,
    this.parsedMetadata,
    this.purposeLabels,
    this.reportPurposeCategoryId,
    this.reportPurposeSubId,
    this.needsPurpose = false,
    this.needsWallet = false,
    this.needsOwnPair = false,
    this.needsSameCheck = false,
    this.needsAtmChoice = false,
    this.businessId,
    this.status,
    this.clientRequestId,
    this.bundlePrincipal,
    this.bundleFeeId,
    this.bundleFee,
    this.bundleTotal,
  });

  factory LedgerEntry.fromDto(LedgerEntryDto dto) {
    final parsedDate = DateTime.tryParse(dto.date)?.toUtc();
    if (parsedDate == null) {
      throw const ApiContractException(
        typeName: 'LedgerEntryDto',
        field: 'date',
        expected: 'ISO-8601 DateTime',
        actual: 'invalid String',
      );
    }
    return LedgerEntry(
      id: dto.id,
      amount: dto.amount,
      type: dto.type,
      category: dto.category,
      subCategory: dto.subCategory,
      description: dto.description,
      rawText: dto.rawText,
      placeHint: dto.placeHint,
      paymentMethod: dto.paymentMethod,
      source: dto.source,
      walletId: dto.walletId,
      contactId: dto.contactId,
      movementKind: dto.movementKind,
      movement: dto.movement,
      parentExpenseId: dto.parentExpenseId,
      parsedMetadata: dto.parsedMetadata is Map<String, Object?>
          ? dto.parsedMetadata! as Map<String, Object?>
          : dto.parsedMetadata is Map
          ? Map<String, Object?>.from(dto.parsedMetadata! as Map)
          : null,
      purposeLabels: dto.purposeLabels != null
          ? ParsedPurposeLabels.fromDto(dto.purposeLabels!)
          : null,
      reportPurposeCategoryId: dto.reportPurposeCategoryId,
      reportPurposeSubId: dto.reportPurposeSubId,
      needsPurpose: dto.needsPurpose ?? false,
      needsWallet: dto.needsWallet ?? false,
      needsOwnPair: dto.needsOwnPair ?? false,
      needsSameCheck: dto.needsSameCheck ?? false,
      needsAtmChoice: dto.needsAtmChoice ?? false,
      businessId: dto.businessId,
      status: dto.status,
      clientRequestId: dto.clientRequestId,
      bundlePrincipal: dto.bundle?.principalAmount,
      bundleFeeId: dto.bundle?.feeId,
      bundleFee: dto.bundle?.feeAmount,
      bundleTotal: dto.bundle?.totalAmount,
      date: parsedDate,
    );
  }

  factory LedgerEntry.fromJson(Map<String, Object?> json) =>
      LedgerEntry.fromDto(LedgerEntryDto.fromJson(json));

  final int id;

  /// Negative for a refund: money that came back to its category (docs/decisions/0010-refunds-net-their-category.md).
  final num amount;
  final String type;
  final String category;
  final String? subCategory;
  final String? description;
  final String? rawText;
  final String? placeHint;
  final String? paymentMethod;

  /// How it was recorded: `ai_parsed`, `manual`, `voice`, `sms` or `image`.
  final String? source;
  final int? walletId;
  final int? contactId;

  /// What the row is as the server keeps it (`contracts/ledger-movement.ts`): its kind, and `in` or `out`.
  final String? movementKind;
  final String? movement;

  /// The payment this row is the bank's fee of.
  final int? parentExpenseId;
  final Map<String, Object?>? parsedMetadata;
  final ParsedPurposeLabels? purposeLabels;
  final String? reportPurposeCategoryId;
  final String? reportPurposeSubId;

  /// A captured payment saved without knowing what it was for: the app marks it until the person picks a purpose.
  final bool needsPurpose;

  /// A captured payment whose wallet could not be told: the app asks «من أنهي حساب؟» once (decision 0063).
  final bool needsWallet;

  /// It may be one leg of a move between the person's own accounts at two banks: asked once (decision 0063).
  final bool needsOwnPair;

  /// The bank's message of a payment the person had typed: «دي نفس العملية؟», asked once (decision 0064).
  final bool needsSameCheck;

  /// The first withdrawal from a machine: whether it raises the person's cash is asked once (decision 0069).
  final bool needsAtmChoice;
  final int? businessId;

  /// The purpose the row is filed under (taxonomy v2), when the server knows it.
  SpendingPurpose? get purpose =>
      reportPurposeCategoryId != null && reportPurposeSubId != null
      ? SpendingPurpose(
          category: reportPurposeCategoryId!,
          sub: reportPurposeSubId!,
        )
      : null;

  /// The money came in: income, a refund, or the incoming side of a movement.
  bool get incoming => switch (movement) {
    'in' => true,
    'out' => false,
    _ => type == 'income' || isRefund,
  };

  final String? status;
  final String? clientRequestId;
  final num? bundlePrincipal;
  final int? bundleFeeId;
  final num? bundleFee;
  final num? bundleTotal;
  num get displayAmount => bundleTotal ?? amount.abs();

  /// Whether deleting [removed] takes this row away: itself, or the captured payment it is the fee of, since the
  /// server deletes a payment with its fee.
  bool goneWith(Set<int> removed) =>
      removed.contains(id) || removed.contains(parentExpenseId);

  /// The economic meaning the server gave the row; never infer exclusions from a category name.
  String? get financialKind =>
      const ['in', 'out'].contains(movement) &&
          const [
            'spending',
            'income',
            'personal_transfer',
            'loan',
            'gam3eya',
            'own_transfer',
            'cash_transfer',
            'card_payment',
            'investment',
            'refund',
          ].contains(movementKind)
      ? movementKind
      : null;

  bool get excludedFromTotals => const [
    'own_transfer',
    'cash_transfer',
    'card_payment',
    'investment',
  ].contains(financialKind);

  String get displayType => excludedFromTotals
      ? financialKind == 'investment'
            ? 'investment'
            : 'transfer'
      : type;

  /// When it happened, stored as a UTC instant. Convert with `cairoNow(date)` before displaying or bucketing by day.
  final DateTime date;

  /// Money returned to an expense category (`type == 'expense'` with a negative amount).
  bool get isRefund => type == 'expense' && amount < 0;

  /// The same keys [LedgerEntry.fromJson] reads, for the copy kept for offline use.
  Map<String, Object?> toJson() => {
    'id': id,
    'amount': amount,
    'type': type,
    'category': category,
    'subCategory': subCategory,
    'description': description,
    'rawText': rawText,
    'placeHint': placeHint,
    'paymentMethod': paymentMethod,
    'source': source ?? 'manual',
    'walletId': walletId,
    'contactId': contactId,
    'movementKind': movementKind,
    'movement': movement,
    'parentExpenseId': parentExpenseId,
    if (parsedMetadata != null) 'parsedMetadata': parsedMetadata,
    if (purposeLabels != null) 'purposeLabels': purposeLabels!.toJson(),
    if (reportPurposeCategoryId != null)
      'reportPurposeCategoryId': reportPurposeCategoryId,
    if (reportPurposeSubId != null) 'reportPurposeSubId': reportPurposeSubId,
    if (needsPurpose) 'needsPurpose': true,
    if (needsWallet) 'needsWallet': true,
    if (needsOwnPair) 'needsOwnPair': true,
    if (needsSameCheck) 'needsSameCheck': true,
    if (needsAtmChoice) 'needsAtmChoice': true,
    'businessId': businessId,
    'status': status,
    'clientRequestId': clientRequestId,
    if (bundleTotal != null)
      'bundle': {
        'principalAmount': bundlePrincipal ?? amount.abs(),
        'feeId': bundleFeeId,
        'feeAmount': bundleFee ?? 0,
        'totalAmount': bundleTotal,
      },
    'date': date.toUtc().toIso8601String(),
  };

  /// Prefer the description, then the reading's purpose, then the stored filing.
  String get title => titleFor(arabic: true);

  String titleFor({required bool arabic}) {
    for (final candidate in [
      description,
      purposeLabels?.label(arabic: arabic),
      if (subCategory case final sub? when !isGeneralSub(sub))
        subCategoryName(category, sub, arabic: arabic),
      categoryName(category, arabic: arabic),
    ]) {
      final value = candidate?.trim();
      if (value != null && value.isNotEmpty && value != 'عام') return value;
    }
    return category;
  }
}

/// A person from `profile.listContacts`, linked to transactions by `contactId`.
final class ContactSummary {
  const ContactSummary({
    required this.id,
    required this.name,
    this.relation,
    this.transactionCount = 0,
  });

  factory ContactSummary.fromDto(ContactSummaryDto dto) => ContactSummary(
    id: dto.id,
    name: dto.name,
    relation: dto.relation,
    transactionCount: dto.transactionCount ?? 0,
  );

  factory ContactSummary.fromJson(Map<String, Object?> json) =>
      ContactSummary.fromDto(ContactSummaryDto.fromJson(json));

  final int id;
  final String name;
  final String? relation;
  final int transactionCount;
}

/// A sentence waiting on the server for an answer (`expense.getPendingClarifications`).
final class PendingClarification {
  const PendingClarification({
    required this.id,
    required this.originalText,
    required this.question,
    this.createdAt,
    this.isVoice = false,
    this.restateSentence = false,
    this.reviewItems = const [],
  });

  factory PendingClarification.fromJson(Map<String, Object?> json) {
    final context = json['contextData'];
    final ctxMap = context is Map<String, Object?>
        ? context
        : const <String, Object?>{};
    return PendingClarification(
      id: (json['id'] as num).toInt(),
      originalText: json['originalText'] as String? ?? '',
      question: json['question'] as String? ?? '',
      createdAt: switch (json['createdAt']) {
        final String value => DateTime.tryParse(value)?.toLocal(),
        _ => null,
      },
      isVoice: ctxMap['source'] == 'voice',
      restateSentence: ctxMap['restateSentence'] == true,
      reviewItems: ctxMap['awaitingReadingReview'] == true
          ? _reviewItems(ctxMap['items'])
          : const [],
    );
  }

  final int id;
  final String originalText;
  final String question;
  final DateTime? createdAt;
  final bool isVoice;
  final bool restateSentence;

  /// The entries this question asks to confirm; empty for a question about a missing detail.
  final List<ParsedItem> reviewItems;
}

/// A page of `expense.list` or `wallet.getWalletTransactions`.
final class LedgerPage {
  const LedgerPage({required this.entries, this.nextCursor, this.total});

  factory LedgerPage.fromDto(LedgerPageDto dto) => LedgerPage(
    entries: [for (final item in dto.items) LedgerEntry.fromDto(item)],
    nextCursor: switch (dto.nextCursor) {
      final String value when value.isNotEmpty => value,
      _ => null,
    },
    total: dto.total,
  );

  factory LedgerPage.fromJson(Map<String, Object?> json) =>
      LedgerPage.fromDto(LedgerPageDto.fromJson(json));

  final List<LedgerEntry> entries;

  /// Where the next page starts (`before` of the next call); null when this page is the last.
  final String? nextCursor;

  /// How many entries match in all, across every page; only when the call asked to count them.
  final int? total;

  Map<String, Object?> toJson() => {
    'items': [for (final entry in entries) entry.toJson()],
    'nextCursor': nextCursor,
    'total': total,
  };
}

/// One page of `expense.searchTransactions`.
final class SearchPage {
  const SearchPage({required this.entries, this.nextCursor, this.searchedFrom});

  factory SearchPage.fromDto(SearchPageDto dto) => SearchPage(
    entries: [for (final item in dto.items) LedgerEntry.fromDto(item)],
    nextCursor: switch (dto.nextCursor) {
      final String value when value.isNotEmpty => value,
      _ => null,
    },
    searchedFrom: switch (dto.searchedFrom) {
      final String value => DateTime.tryParse(value),
      _ => null,
    },
  );

  factory SearchPage.fromJson(Map<String, Object?> json) =>
      SearchPage.fromDto(SearchPageDto.fromJson(json));

  final List<LedgerEntry> entries;

  /// Where the search goes on; null when nothing older is left to look at.
  final String? nextCursor;

  /// The oldest moment this page looked at.
  final DateTime? searchedFrom;
}

/// `expense.getMonthSummary`: the month's totals from the daily rollups.
final class MonthSummary {
  const MonthSummary({
    required this.income,
    required this.expense,
    required this.count,
    this.ledgerVersion,
  });

  factory MonthSummary.fromDto(MonthSummaryDto dto) => MonthSummary(
    income: dto.totalIncome,
    expense: dto.totalExpense,
    count: dto.count,
    ledgerVersion: dto.ledgerVersion,
  );

  factory MonthSummary.fromJson(Map<String, Object?> json) =>
      MonthSummary.fromDto(MonthSummaryDto.fromJson(json));

  final num income;
  final num expense;
  final int count;

  /// The version of the person's records these totals were read at; null for totals kept on the phone.
  final int? ledgerVersion;

  num get net => income - expense;

  Map<String, Object?> toJson() => {
    'totalIncome': income,
    'totalExpense': expense,
    'count': count,
  };
}

/// What `expense.previewCategory` answered for a sentence being typed.
final class CategoryPreview {
  const CategoryPreview({
    required this.amount,
    required this.category,
    required this.subCategory,
    this.itemCount = 1,
  });

  factory CategoryPreview.fromDto(CategoryPreviewDto dto) => CategoryPreview(
    amount: dto.amount,
    category: dto.category,
    subCategory: dto.subCategory,
    itemCount: dto.itemCount,
  );

  factory CategoryPreview.fromJson(Map<String, Object?> json) =>
      CategoryPreview.fromDto(CategoryPreviewDto.fromJson(json));

  final num amount;
  final String category;
  final String subCategory;
  final int itemCount;
}

/// A linked commitment settlement adjusted when its transaction's amount was lowered (`expense.update`).
final class AdjustedCommitment {
  const AdjustedCommitment({
    required this.cashflowId,
    required this.title,
    required this.dueDay,
    required this.previousAmount,
    required this.amount,
  });

  factory AdjustedCommitment.fromJson(Map<String, Object?> json) =>
      AdjustedCommitment(
        cashflowId:
            optionalInt(json, 'cashflowId', type: 'AdjustedCommitment') ?? 0,
        title: optionalString(json, 'title', type: 'AdjustedCommitment') ?? '',
        dueDay:
            optionalString(json, 'dueDay', type: 'AdjustedCommitment') ?? '',
        previousAmount: readAmount(json['previousAmount']) ?? 0,
        amount: readAmount(json['amount']) ?? 0,
      );

  final int cashflowId;
  final String title;
  final String dueDay;
  final num previousAmount;
  final num amount;
}
