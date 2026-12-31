import 'dart:math';

import 'package:smartspend_api/smartspend_api.dart';

import 'ledger_models.dart';
import 'receipts/receipt_models.dart';

/// Sentinel for an optional nullable field (`walletId`, `contactId`) left untouched in [LedgerApi.update].
const Object unchangedField = _UnchangedField();

final class _UnchangedField {
  const _UnchangedField();
}

/// The ledger procedures the app calls, as `src/components/expenses/ExpenseForm.tsx`, `RecentExpenses.tsx`,
/// `EditExpenseDialog.tsx`, `PendingQuestionsCard.tsx` and `src/pages/Home.tsx` call them on the web.
class LedgerApi {
  LedgerApi(this._client, {Random? random})
    : _random = random ?? Random.secure();

  final TrpcClient _client;
  final Random _random;

  /// Reads a typed sentence: `ai.parseExpense`.
  Future<ParseResult> parse(
    String text, {
    bool? businessMode,
    String? requestId,
    DateTime? recordedAt,
  }) async {
    final data = await _client.mutate(
      Procedures.ai.parseExpense,
      input: {
        'text': text,
        'inputChannel': 'text',
        'partialBooking': true,
        'skipRestatementClarification': true,
        'clientRequestId': ?requestId,
        'businessMode': ?businessMode,
        'recordedAt': ?recordedAt?.toUtc().toIso8601String(),
      },
    );
    return ParseResult.fromDto(
      ParseExpenseDto.fromJson(
        requirePayloadObject(data, type: 'ParseExpenseDto'),
      ),
    );
  }

  /// Transcribes and parses a spoken sentence: `ai.parseVoiceExpense` (REC-05).
  Future<ParseResult> parseVoice({
    required String audioBase64,
    String mimeType = 'audio/m4a',
    int durationSeconds = 0,
    bool? businessMode,
    String? requestId,
    DateTime? recordedAt,
  }) async {
    final data = await _client.mutate(
      Procedures.ai.parseVoiceExpense,
      input: {
        'audioBase64': audioBase64,
        'mimeType': mimeType,
        'durationSeconds': durationSeconds,
        'partialBooking': true,
        'skipRestatementClarification': true,
        'clientRequestId': ?requestId,
        'businessMode': ?businessMode,
        'recordedAt': ?recordedAt?.toUtc().toIso8601String(),
      },
    );
    return ParseResult.fromDto(
      ParseExpenseDto.fromJson(
        requirePayloadObject(data, type: 'ParseExpenseDto'),
      ),
    );
  }

  /// Parses a photographed receipt: `image.parseReceipt` (REC-06).
  Future<ReceiptData> parseReceipt({
    required String imageBase64,
    String mimeType = 'image/jpeg',
    String? ocrTextHint,
    bool saveExpense = false,
  }) async {
    final data = await _client.mutate(
      Procedures.image.parseReceipt,
      input: {
        'imageBase64': imageBase64,
        'mimeType': mimeType,
        'saveExpense': saveExpense,
        'ocrTextHint': ?ocrTextHint,
      },
    );
    return ReceiptData.fromJson(
      requirePayloadObject(data, type: 'ParseReceiptDto'),
    );
  }

  /// Hints which category a sentence belongs to while typing: `expense.previewCategory`.
  Future<CategoryPreview?> previewCategory(String text) async {
    final data = await _client.query(
      Procedures.expense.previewCategory,
      input: {'text': text},
    );
    return data is Map<String, Object?> ? CategoryPreview.fromJson(data) : null;
  }

  /// Saves [items] read from [rawText] and returns their ids. One item goes through `expense.create`, several
  /// through `expense.batchCreate`. Every item carries a request id the server deduplicates on (`[requestId]`, or
  /// `[requestId]:index` for several), so a save retried after a lost answer is not saved twice; pass the same
  /// [requestId] on every retry of one sentence.
  Future<SavedEntries> save(
    List<ParsedItem> items, {
    required String rawText,
    int? classificationLogId,
    String? requestId,
    String defaultSource = 'ai_parsed',
    DateTime? recordedAt,
  }) async {
    final baseId = requestId ?? newRequestId();
    final recordedAtIso = recordedAt?.toUtc().toIso8601String();
    Map<String, Object?> payload(ParsedItem item, String id) => {
      'amount': item.amount,
      'type': item.type,
      'category': item.category,
      'subCategory': ?item.subCategory,
      'description': ?item.description,
      'placeHint': ?item.placeHint,
      'paymentMethod': ?item.paymentMethod,
      'rawText': rawText,
      'source': item.source ?? defaultSource,
      'date': ?item.date,
      'recordedAt': ?recordedAtIso,
      'walletId': ?item.walletId,
      'businessId': ?item.businessId,
      'contactId': ?item.contactId,
      'classificationLogId': ?classificationLogId,
      'readingItemId': ?item.readingItemId,
      'purpose': ?item.purpose?.toJson(),
      'direction': ?item.directionToSave,
      'receiptMeta': ?item.receiptMeta,
      ...item.personToSave,
      'clientRequestId': id,
    };

    if (items.length == 1) {
      final single = items.single;
      final data = await _client.mutate(
        Procedures.expense.create,
        input: payload(single, single.clientRequestId ?? baseId),
      );
      final id = _object(data)['id'];
      return (
        ids: id is num ? [id.toInt()] : const <int>[],
        news: SaveNews.of(_object(data)),
      );
    }
    final data = await _client.mutate(
      Procedures.expense.batchCreate,
      input: [
        for (final (index, item) in items.indexed)
          payload(item, item.clientRequestId ?? '$baseId:$index'),
      ],
    );
    return (
      ids: [
        for (final id in _object(data)['ids'] as List<Object?>? ?? const [])
          if (id is num) id.toInt(),
      ],
      news: SaveNews.of(_object(data)),
    );
  }

  /// Looks up entries already saved under [clientRequestIds], and those booked from the partly read sentence
  /// [partialLogId]: `expense.byClientRequestIds`.
  Future<List<LedgerEntry>> byClientRequestIds(
    Iterable<String> clientRequestIds, {
    int? partialLogId,
  }) async {
    final ids = clientRequestIds
        .where((id) => id.trim().isNotEmpty)
        .toSet()
        .toList();
    if (ids.isEmpty) return const [];
    final data = await _client.query(
      Procedures.expense.byClientRequestIds,
      input: {'clientRequestIds': ids, 'partialLogId': ?partialLogId},
    );
    return [
      for (final item in requirePayloadList(data, type: 'LedgerEntryDto'))
        requireDto(
          item,
          LedgerEntry.fromJson,
          type: 'LedgerEntryDto',
          field: '<item>',
        ),
    ];
  }

  /// Commits the complete items once for this server-owned reading.
  Future<PartialBookingResult> commitPartialReading(
    int classificationLogId,
  ) async {
    final data = await _client.mutate(
      Procedures.expense.commitPartialReading,
      input: {'classificationLogId': classificationLogId},
    );
    return PartialBookingResult.fromJson(_object(data));
  }

  /// Answers the server's question about a sentence: `expense.answerClarification`.
  Future<ClarificationResult> answer(int clarificationId, String answer) async {
    final data = await _client.mutate(
      Procedures.expense.answerClarification,
      input: {'clarificationId': clarificationId, 'answer': answer},
    );
    return ClarificationResult.fromJson(_object(data));
  }

  /// Sentences waiting on the server for an answer: `expense.getPendingClarifications`.
  Future<List<PendingClarification>> pendingClarifications() async {
    final data = await _client.query(
      Procedures.expense.getPendingClarifications,
    );
    return [
      for (final item in data as List<Object?>? ?? const [])
        if (item is Map<String, Object?>) PendingClarification.fromJson(item),
    ];
  }

  /// Dismisses a pending question without recording the sentence: `expense.dismissClarification`.
  Future<void> dismissClarification(int clarificationId) => _client.mutate(
    Procedures.expense.dismissClarification,
    input: {'clarificationId': clarificationId},
  );

  /// Reads one saved transaction by [id], or null when it no longer exists: `expense.getById`.
  Future<LedgerEntry?> getById(int id) async {
    final data = await _client.query(
      Procedures.expense.getById,
      input: {'id': id},
    );
    return data is Map<String, Object?> ? LedgerEntry.fromJson(data) : null;
  }

  /// Edits a saved transaction: `expense.update`. Passing `null` to [walletId] or [contactId] unlinks it; leaving it
  /// at [unchangedField] keeps whatever the server already has. [relinkPerson] links whoever it names, or nobody, as
  /// saving the entry would.
  /// «ده تحويل بين حساباتك؟»: [own] makes both legs one move left out of the totals (decision 0063).
  Future<void> answerOwnPair(int expenseId, {required bool own}) async {
    await _client.mutate(
      Procedures.capture.answerOwnPair,
      input: {'expenseId': expenseId, 'own': own},
    );
  }

  /// «عايز السحب يزوّد الكاش؟»: [on] moves every withdrawal into the person's cash account (decision 0069).
  Future<void> answerAtmCash({required bool on}) async {
    await _client.mutate(Procedures.capture.answerAtmCash, input: {'on': on});
  }

  /// «دي نفس العملية؟»: [same] keeps the bank's row and folds the typed one into it (decision 0064).
  Future<void> answerSamePayment(int expenseId, {required bool same}) async {
    await _client.mutate(
      Procedures.capture.answerSamePayment,
      input: {'expenseId': expenseId, 'same': same},
    );
  }

  /// Of the rows just saved, the first one the bank's message had recorded already (decision 0064), or null.
  Future<SamePayment?> samePaymentOf(List<int> ids) async {
    final data = await _client.query(
      Procedures.capture.samePayments,
      input: {'ids': ids.take(100).toList()},
    );
    return data is List<Object?> ? samePaymentIn(data) : null;
  }

  Future<List<AdjustedCommitment>> update({
    required int id,
    num? amount,
    String? type,
    bool? refund,
    String? movementKind,
    String? direction,
    num? linkedFeeAmount,
    String? category,
    String? subCategory,
    SpendingPurpose? purpose,
    String? description,
    String? placeHint,
    String? paymentMethod,
    String? date,
    Object? walletId = unchangedField,
    Object? contactId = unchangedField,
    ({String? name, String? relationship})? relinkPerson,
  }) async {
    final input = <String, Object?>{
      'id': id,
      'amount': ?amount,
      'type': ?type,
      'refund': ?refund,
      'movementKind': ?movementKind,
      'direction': ?direction,
      'linkedFeeAmount': ?linkedFeeAmount,
      'category': ?category,
      'subCategory': ?subCategory,
      'purpose': ?purpose?.toJson(),
      'description': ?description,
      'placeHint': ?placeHint,
      'paymentMethod': ?paymentMethod,
      'date': ?date,
      if (!identical(walletId, unchangedField)) 'walletId': walletId as int?,
      if (!identical(contactId, unchangedField)) 'contactId': contactId as int?,
      if (relinkPerson != null) ...{
        'relinkPerson': true,
        'personName': ?relinkPerson.name,
        'personRelationship': ?relinkPerson.relationship,
      },
    };
    final data = await _client.mutate(Procedures.expense.update, input: input);
    if (data is Map<String, Object?> &&
        data['adjustedCommitments'] is List<Object?>) {
      return [
        for (final item in data['adjustedCommitments']! as List<Object?>)
          if (item is Map<String, Object?>) AdjustedCommitment.fromJson(item),
      ];
    }
    return const [];
  }

  /// Removes a saved transaction: `expense.delete`.
  Future<void> delete(int id) =>
      _client.mutate(Procedures.expense.delete, input: {'id': id});

  /// The newest transactions first: `expense.list`. [before] continues after the last entry of the previous page
  /// (`<iso>|<id>`); [startDate] and [endDate] are Cairo wall-clock dates ("YYYY-MM-DD" or "YYYY-MM-DDTHH:mm:ss.SSS").
  Future<LedgerPage> list({
    int limit = 30,
    String? before,
    String? category,
    Map<String, String>? spendingCategory,
    int? businessId,
    bool personalOnly = false,
    int? contactId,
    bool unlinkedContact = false,
    bool loanOnly = false,
    String? type,
    String? startDate,
    String? endDate,
    bool count = false,
  }) async {
    final data = await _client.query(
      Procedures.expense.list,
      input: {
        'limit': limit,
        'groupLinkedFees': spendingCategory == null,
        'cursor': ?before,
        'category': ?category,
        'spendingCategory': ?spendingCategory,
        if (businessId != null)
          'businessId': businessId
        else if (personalOnly)
          'businessId': null,
        if (unlinkedContact) 'contactId': null else 'contactId': ?contactId,
        if (loanOnly) 'loanOnly': true,
        'type': ?type,
        'startDate': ?startDate,
        'endDate': ?endDate,
        if (count) 'count': true,
      },
    );
    return LedgerPage.fromJson(_object(data));
  }

  /// Searches transactions across category, subcategory, description and original sentence:
  /// `expense.searchTransactions` (`query` must be 2–100 characters), in a business or ([personalOnly]) the personal
  /// ledger alone, optionally bounded to [startDate]..[endDate].
  /// Without dates each page looks at the 180 days before the page [before] it, which may match nothing while older
  /// entries remain: only a null `nextCursor` ends the search.
  Future<SearchPage> searchTransactions(
    String query, {
    int? businessId,
    bool personalOnly = false,
    String? startDate,
    String? endDate,
    String? before,
  }) async {
    final trimmed = query.trim();
    if (trimmed.length < 2) return const SearchPage(entries: []);
    final safe = trimmed.length > 100 ? trimmed.substring(0, 100) : trimmed;
    final data = await _client.query(
      Procedures.expense.searchTransactions,
      input: {
        'query': safe,
        if (businessId != null)
          'businessId': businessId
        else if (personalOnly)
          'businessId': null,
        'startDate': ?startDate,
        'endDate': ?endDate,
        'cursor': ?before,
      },
    );
    return SearchPage.fromJson(_object(data));
  }

  /// The person's custom categories: `expense.getCategoryList`.
  Future<List<String>> customCategories() async {
    final data = await _client.query(Procedures.expense.getCategoryList);
    return [
      for (final item in data as List<Object?>? ?? const [])
        if (item is Map<String, Object?>)
          if (item['name'] case final String name when name.trim().isNotEmpty)
            name.trim(),
    ];
  }

  /// Creates a custom personal category: `expense.createCategory`.
  Future<void> createCategory(String name) async {
    final trimmed = name.trim();
    if (trimmed.isEmpty) return;
    await _client.mutate(
      Procedures.expense.createCategory,
      input: {'name': trimmed},
    );
  }

  /// Manually links a saved expense to a commitment due date: `commitments.link`.
  Future<void> linkCommitment({
    required int expenseId,
    required int cashflowId,
    required String dueDay,
    num? amount,
  }) async {
    await _client.mutate(
      Procedures.commitments.link,
      input: {
        'expenseId': expenseId,
        'cashflowId': cashflowId,
        'dueDay': dueDay,
        'amount': ?amount,
      },
    );
  }

  /// The people saved on this account: `profile.listContacts`.
  Future<List<ContactSummary>> contacts() async {
    final data = await _client.query(
      Procedures.profile.listContacts,
      input: const {'filter': 'all'},
    );
    final dto = ContactListDto.fromJson(
      requirePayloadObject(data, type: 'ContactListDto'),
    );
    return [for (final item in dto.contacts) ContactSummary.fromDto(item)];
  }

  /// The totals of [month] ("2026-10"), counted from [salaryDay] when the person's month starts on payday, and scoped
  /// to [businessId] when Work Mode is on: `expense.getMonthSummary`.
  Future<MonthSummary> monthSummary(
    String month, {
    int? salaryDay,
    int? businessId,
  }) async {
    final data = await _client.query(
      Procedures.expense.getMonthSummary,
      input: {
        'month': month,
        'salaryDay': ?salaryDay,
        'businessId': ?businessId,
      },
    );
    return MonthSummary.fromJson(_object(data));
  }

  /// A random id for one save, 32 hex characters (the server allows 64).
  String newRequestId() => [
    for (var i = 0; i < 16; i++)
      _random.nextInt(256).toRadixString(16).padLeft(2, '0'),
  ].join();

  static Map<String, Object?> _object(Object? data) =>
      data is Map<String, Object?> ? data : const {};
}

/// The month that holds [now], as "YYYY-MM": with a payday after the 1st, a month runs from payday to payday and is
/// named after the month it starts in, so before payday today belongs to last month's cycle
/// (`src/pages/Home.tsx#currentMonthValue`, `api/services/financial-month.ts`).
String currentMonthKey(DateTime now, {int? salaryDay}) {
  final daysInMonth = DateTime(now.year, now.month + 1, 0).day;
  final beforePayday =
      salaryDay != null &&
      salaryDay > 1 &&
      now.day < min(salaryDay, daysInMonth);
  final start = DateTime(now.year, now.month - (beforePayday ? 1 : 0));
  return '${start.year}-${start.month.toString().padLeft(2, '0')}';
}

/// The first and last Cairo calendar days ("YYYY-MM-DD") of [month] ("YYYY-MM"), counted from [salaryDay] when the
/// person's month starts on payday (`api/services/financial-month.ts#getFinancialMonthDayRange`).
({String startDay, String endDay}) financialMonthDayRange(
  String month, {
  int? salaryDay,
}) {
  final parts = month.split('-');
  final year = int.parse(parts[0]);
  final monthNum = int.parse(parts[1]);
  String two(int value) => value.toString().padLeft(2, '0');

  final daysInMonth = DateTime.utc(year, monthNum + 1, 0).day;
  if (salaryDay == null || salaryDay <= 1) {
    return (startDay: '$month-01', endDay: '$month-${two(daysInMonth)}');
  }
  final clampedStart = min(salaryDay, daysInMonth);
  final startDay = '$year-${two(monthNum)}-${two(clampedStart)}';

  final nextMonth = monthNum == 12 ? 1 : monthNum + 1;
  final nextYear = monthNum == 12 ? year + 1 : year;
  final daysInNextMonth = DateTime.utc(nextYear, nextMonth + 1, 0).day;
  final clampedNextSalary = min(salaryDay, daysInNextMonth);
  final endDay = '$nextYear-${two(nextMonth)}-${two(clampedNextSalary - 1)}';
  return (startDay: startDay, endDay: endDay);
}
