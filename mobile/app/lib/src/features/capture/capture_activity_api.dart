import 'package:smartspend_api/smartspend_api.dart';

import '../ledger/ledger_models.dart';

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
  factory CaptureActivityItem.fromJson(Map<String, Object?> json) =>
      CaptureActivityItem(
        key: json['key'] as String? ?? '',
        state: json['state'] as String? ?? 'waiting',
        eventId: (json['eventId'] as num?)?.toInt(),
        expenseId: (json['expenseId'] as num?)?.toInt(),
        amount: readAmount(json['amountEgp']),
        canUndo: json['canUndo'] == true,
        reason: json['reason'] as String?,
        title: json['title'] as String?,
        walletId: (json['walletId'] as num?)?.toInt(),
        source: json['source'] as String?,
        sourceNameAr: _name(json['sourceName'], 'ar'),
        sourceNameEn: _name(json['sourceName'], 'en'),
        kind: json['kind'] as String?,
        at: json['at'] != null
            ? DateTime.tryParse(json['at'].toString())
            : null,
        needsPurpose: json['needsPurpose'] == true,
        needsWallet: json['needsWallet'] == true,
        needsOwnPair: json['needsOwnPair'] == true,
        needsSameCheck: json['needsSameCheck'] == true,
      );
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

  static String? _name(Object? names, String language) =>
      names is Map ? names[language] as String? : null;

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
      for (final item in raw is List<Object?> ? raw : const [])
        if (item is Map<String, Object?>) CaptureActivityItem.fromJson(item),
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
