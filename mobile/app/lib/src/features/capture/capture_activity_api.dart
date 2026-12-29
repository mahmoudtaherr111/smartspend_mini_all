import 'package:smartspend_api/smartspend_api.dart';

final class CaptureActivityItem {
  const CaptureActivityItem({
    required this.key,
    required this.state,
    this.eventId,
    this.expenseId,
    this.amount,
    this.canUndo = false,
    this.reason,
    this.title,
    this.walletId,
    this.source,
    this.sourceNameAr,
    this.sourceNameEn,
    this.kind,
    this.at,
    this.needsPurpose = false,
    this.needsWallet = false,
    this.needsOwnPair = false,
    this.needsSameCheck = false,
  });
  factory CaptureActivityItem.fromDto(CaptureActivityItemDto dto) =>
      CaptureActivityItem(
        key: dto.key,
        state: dto.state,
        eventId: dto.eventId,
        expenseId: dto.expenseId,
        amount: dto.amountEgp,
        canUndo: dto.canUndo ?? false,
        reason: dto.reason,
        title: dto.title,
        walletId: dto.walletId,
        source: dto.source,
        sourceNameAr: dto.sourceName?.ar,
        sourceNameEn: dto.sourceName?.en,
        kind: dto.kind,
        at: dto.at != null ? DateTime.tryParse(dto.at!) : null,
        needsPurpose: dto.needsPurpose ?? false,
        needsWallet: dto.needsWallet ?? false,
        needsOwnPair: dto.needsOwnPair ?? false,
        needsSameCheck: dto.needsSameCheck ?? false,
      );

  factory CaptureActivityItem.fromJson(Map<String, Object?> json) =>
      CaptureActivityItem.fromDto(CaptureActivityItemDto.fromJson(json));
  final String key;
  final String state;
  final int? eventId;
  final int? expenseId;
  final num? amount;
  final bool canUndo;

  /// Why a message waits or stopped, for `delayed` and `failed` (`captureJobOutcome` on the server).
  final String? reason;

  /// The ledger line of a recorded payment ("شراء · TALABAT · CIB").
  final String? title;

  /// The card or wallet the payment landed on, when one is known: the short notice opens its page.
  final int? walletId;

  /// Bank/wallet catalog source slug when known.
  final String? source;

  /// Who sent a message that has no payment yet: its bank's name in each language, or its sender id.
  final String? sourceNameAr;
  final String? sourceNameEn;
  String? sourceName({required bool arabic}) =>
      arabic ? sourceNameAr : sourceNameEn;

  /// Movement kind reported by capture (e.g. transfer_in, transfer_out, purchase, bill).
  final String? kind;

  /// When the bank message arrived / was recorded.
  final DateTime? at;

  /// Whether this captured movement represents incoming money.
  bool get isIncoming =>
      kind == 'transfer_in' ||
      kind == 'salary' ||
      kind == 'deposit' ||
      kind == 'refund' ||
      kind == 'cash_in';

  /// The person still has something to tell about it (its purpose, account, pair or a possible repeat).
  bool get needsAnswer =>
      needsPurpose || needsWallet || needsOwnPair || needsSameCheck;

  /// A payment nothing was recorded from yet: a tap opens the question (`openPendingCapture`).
  bool get waitsForPerson => state == 'review';

  /// Whether this row should appear in the top "Needs your review" section.
  bool get needsReview =>
      needsAnswer || (state != 'recorded' && state != 'removed');

  /// Saved without knowing what it was for: marked «حدد التصنيف», and a tap opens the transaction to pick it.
  final bool needsPurpose;

  /// Its wallet could not be told: marked «من أنهي حساب؟».
  final bool needsWallet;

  /// It may be one leg of a move between the person's own accounts: marked «بين حساباتك؟».
  final bool needsOwnPair;

  /// It may repeat a payment the person typed: marked «نفس العملية؟».
  final bool needsSameCheck;
}

/// All money changes still go through the shared server procedures.
final class CaptureActivityApi {
  const CaptureActivityApi(this._client);
  final TrpcClient _client;
  Future<List<CaptureActivityItem>> activity() async {
    final raw = await _client.query(
      Procedures.capture.activity,
      input: {'limit': 30},
    );
    return [
      for (final item in requirePayloadList(
        raw,
        type: 'CaptureActivityItemDto',
      ))
        requireDto(
          item,
          CaptureActivityItem.fromJson,
          type: 'CaptureActivityItemDto',
          field: '<item>',
        ),
    ];
  }

  Future<void> undo(int eventId) => _client.mutate(
    Procedures.capture.answer,
    input: {'eventId': eventId, 'action': 'undo'},
  );
  Future<void> setWalletKind(int walletId, String kind) => _client.mutate(
    Procedures.capture.setWalletKind,
    input: {'walletId': walletId, 'kind': kind},
  );
}
