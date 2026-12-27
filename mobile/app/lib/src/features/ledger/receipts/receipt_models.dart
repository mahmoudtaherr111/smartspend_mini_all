import 'package:flutter/foundation.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../ledger_models.dart';

/// How a parsed receipt should be recorded into the ledger.
enum ReceiptMode {
  single('single'),
  byCategory('by_category'),
  itemized('itemized');

  const ReceiptMode(this.wire);
  final String wire;

  static ReceiptMode fromWire(Object? raw) => switch (raw) {
    'by_category' => ReceiptMode.byCategory,
    'itemized' => ReceiptMode.itemized,
    _ => ReceiptMode.single,
  };
}

/// Monetary breakdown extracted from a receipt.
@immutable
final class ReceiptTotals {
  const ReceiptTotals({
    required this.finalTotal,
    this.subtotal,
    this.tax = 0,
    this.serviceCharge = 0,
    this.deliveryFee = 0,
    this.discount = 0,
    this.adjustment = 0,
  });

  final num finalTotal;
  final num? subtotal;
  final num tax;
  final num serviceCharge;
  final num deliveryFee;
  final num discount;
  final num adjustment;

  factory ReceiptTotals.fromDto(ReceiptTotalsDto dto) => ReceiptTotals(
    finalTotal: dto.finalTotal,
    subtotal: dto.subtotal,
    tax: dto.tax,
    serviceCharge: dto.serviceCharge,
    deliveryFee: dto.deliveryFee,
    discount: dto.discount,
    adjustment: dto.adjustment,
  );

  factory ReceiptTotals.fromJson(Map<String, Object?> json) =>
      ReceiptTotals.fromDto(ReceiptTotalsDto.fromJson(json));
}

/// One purchased line item from a receipt (`receiptV2.items`).
@immutable
final class ReceiptLineItem {
  const ReceiptLineItem({
    required this.id,
    required this.name,
    required this.rawAmount,
    required this.allocatedAmount,
    required this.category,
    required this.subCategory,
    required this.purpose,
    this.quantity,
    this.purposeLabels,
  });

  final String id;
  final String name;
  final num? quantity;
  final num rawAmount;
  final num allocatedAmount;
  final String category;
  final String subCategory;
  final SpendingPurpose? purpose;
  final ParsedPurposeLabels? purposeLabels;

  factory ReceiptLineItem.fromDto(ReceiptLineItemDto dto) => ReceiptLineItem(
    id: dto.id,
    name: dto.name,
    quantity: dto.quantity,
    rawAmount: dto.rawAmount,
    allocatedAmount: dto.allocatedAmount,
    category: dto.category,
    subCategory: dto.subCategory,
    purpose: SpendingPurpose(
      category: dto.purpose.category,
      sub: dto.purpose.sub,
    ),
    purposeLabels: ParsedPurposeLabels.fromDto(dto.purposeLabels),
  );

  factory ReceiptLineItem.fromJson(Map<String, Object?> json) =>
      ReceiptLineItem.fromDto(ReceiptLineItemDto.fromJson(json));
}

/// Items of a mixed receipt grouped by main Taxonomy v2 category.
@immutable
final class ReceiptCategoryGroup {
  const ReceiptCategoryGroup({
    required this.id,
    required this.category,
    required this.subCategory,
    required this.description,
    required this.rawAmount,
    required this.allocatedAmount,
    required this.itemCount,
    this.purpose,
    this.purposeLabels,
    this.itemIds = const [],
  });

  final String id;
  final String category;
  final String subCategory;
  final String description;
  final num rawAmount;
  final num allocatedAmount;
  final int itemCount;
  final SpendingPurpose? purpose;
  final ParsedPurposeLabels? purposeLabels;
  final List<String> itemIds;

  factory ReceiptCategoryGroup.fromDto(ReceiptCategoryGroupDto dto) =>
      ReceiptCategoryGroup(
        id: dto.id,
        category: dto.category,
        subCategory: dto.subCategory,
        description: dto.description,
        rawAmount: dto.rawAmount,
        allocatedAmount: dto.allocatedAmount,
        itemCount: dto.itemCount,
        purpose: SpendingPurpose(
          category: dto.purpose.category,
          sub: dto.purpose.sub,
        ),
        purposeLabels: ParsedPurposeLabels.fromDto(dto.purposeLabels),
        itemIds: dto.itemIds,
      );

  factory ReceiptCategoryGroup.fromJson(Map<String, Object?> json) =>
      ReceiptCategoryGroup.fromDto(ReceiptCategoryGroupDto.fromJson(json));
}

/// Structured Receipt Engine v2 payload returned alongside legacy fields by `image.parseReceipt`.
@immutable
final class ReceiptV2 {
  const ReceiptV2({
    required this.receiptGroupId,
    required this.docType,
    required this.description,
    required this.totals,
    required this.mathStatus,
    required this.recommendedMode,
    required this.availableModes,
    this.merchant,
    this.receiptDate,
    this.dateSuggested,
    this.dateOld = false,
    this.paymentMethod,
    this.warnings = const [],
    this.items = const [],
    this.categoryGroups = const [],
  });

  final String receiptGroupId;
  final String docType;
  final String? merchant;
  final String description;
  final String? receiptDate;
  final String? dateSuggested;
  final bool dateOld;
  final String? paymentMethod;
  final ReceiptTotals totals;
  final String mathStatus;
  final List<String> warnings;
  final ReceiptMode recommendedMode;
  final List<ReceiptMode> availableModes;
  final List<ReceiptLineItem> items;
  final List<ReceiptCategoryGroup> categoryGroups;

  factory ReceiptV2.fromDto(ReceiptV2Dto dto) {
    final rawModes = dto.availableModes
        .map(ReceiptMode.fromWire)
        .toSet()
        .toList();
    return ReceiptV2(
      receiptGroupId: dto.receiptGroupId,
      docType: dto.docType,
      merchant: dto.merchant,
      description: dto.description,
      receiptDate: dto.receiptDate,
      dateSuggested: dto.dateSuggested,
      dateOld: dto.dateOld,
      paymentMethod: dto.paymentMethod,
      totals: ReceiptTotals.fromDto(dto.totals),
      mathStatus: dto.mathStatus,
      warnings: dto.warnings,
      recommendedMode: ReceiptMode.fromWire(dto.recommendedMode),
      availableModes: rawModes.isEmpty ? const [ReceiptMode.single] : rawModes,
      items: [for (final item in dto.items) ReceiptLineItem.fromDto(item)],
      categoryGroups: [
        for (final group in dto.categoryGroups)
          ReceiptCategoryGroup.fromDto(group),
      ],
    );
  }

  factory ReceiptV2.fromJson(Map<String, Object?> json) =>
      ReceiptV2.fromDto(ReceiptV2Dto.fromJson(json));

  /// The same receipt with the line for what was not read (`rest`, `RECEIPT_REST_ID` on the server) named [name].
  ReceiptV2 withRestNamed(String name) {
    final shop = merchant?.trim() ?? '';
    return ReceiptV2(
      receiptGroupId: receiptGroupId,
      docType: docType,
      description: description,
      totals: totals,
      mathStatus: mathStatus,
      recommendedMode: recommendedMode,
      availableModes: availableModes,
      merchant: merchant,
      receiptDate: receiptDate,
      dateSuggested: dateSuggested,
      dateOld: dateOld,
      paymentMethod: paymentMethod,
      warnings: warnings,
      items: [
        for (final item in items)
          item.id != 'rest'
              ? item
              : ReceiptLineItem(
                  id: item.id,
                  name: name,
                  rawAmount: item.rawAmount,
                  allocatedAmount: item.allocatedAmount,
                  category: item.category,
                  subCategory: item.subCategory,
                  purpose: item.purpose,
                  purposeLabels: item.purposeLabels,
                ),
      ],
      categoryGroups: [
        for (final group in categoryGroups)
          group.id != 'grp:rest'
              ? group
              : ReceiptCategoryGroup(
                  id: group.id,
                  category: group.category,
                  subCategory: group.subCategory,
                  description: shop.isEmpty ? name : '$name — $shop',
                  rawAmount: group.rawAmount,
                  allocatedAmount: group.allocatedAmount,
                  itemCount: group.itemCount,
                  purpose: group.purpose,
                  purposeLabels: group.purposeLabels,
                  itemIds: group.itemIds,
                ),
      ],
    );
  }

  /// Builds the compact `receiptMeta` object stored in `expenses.parsed_metadata.receipt`.
  Map<String, Object?> toReceiptMeta({
    required ReceiptMode mode,
    List<ReceiptLineItem>? includedItems,
  }) {
    final storedItems = includedItems ?? items;
    return {
      'receiptGroupId': receiptGroupId,
      'mode': mode.wire,
      'docType': docType,
      if (merchant != null && merchant!.trim().isNotEmpty)
        'merchant': merchant!.trim(),
      if (receiptDate != null && receiptDate!.isNotEmpty)
        'receiptDate': receiptDate,
      if (paymentMethod != null && paymentMethod!.isNotEmpty)
        'paymentMethod': paymentMethod,
      'receiptTotal': totals.finalTotal,
      if (totals.subtotal != null) 'subtotal': totals.subtotal,
      if (totals.tax > 0) 'tax': totals.tax,
      if (totals.serviceCharge > 0) 'serviceCharge': totals.serviceCharge,
      if (totals.deliveryFee > 0) 'deliveryFee': totals.deliveryFee,
      if (totals.discount > 0) 'discount': totals.discount,
      'mathStatus': mathStatus,
      if (storedItems.isNotEmpty)
        'items': [
          for (final item in storedItems.take(60))
            {
              'name': item.name,
              if (item.quantity != null && item.quantity! > 0)
                'quantity': item.quantity,
              'rawAmount': item.rawAmount,
              'allocatedAmount': item.allocatedAmount,
              'category': item.category,
              'subCategory': item.subCategory,
            },
        ],
    };
  }
}

/// Read-only view of `expenses.parsed_metadata.receipt` shown on `TransactionDetailScreen`.
@immutable
final class StoredReceiptDetails {
  const StoredReceiptDetails({
    required this.receiptTotal,
    this.merchant,
    this.receiptDate,
    this.mode = 'single',
    this.subtotal,
    this.tax = 0,
    this.serviceCharge = 0,
    this.deliveryFee = 0,
    this.discount = 0,
    this.items = const [],
  });

  final num receiptTotal;
  final String? merchant;
  final String? receiptDate;
  final String mode;
  final num? subtotal;
  final num tax;
  final num serviceCharge;
  final num deliveryFee;
  final num discount;
  final List<StoredReceiptItem> items;

  static StoredReceiptDetails? fromMetadata(Map<String, Object?>? metadata) {
    final raw = metadata?['receipt'];
    if (raw is! Map<String, Object?>) return null;
    final total = (raw['receiptTotal'] as num?) ?? 0;
    final items = switch (raw['items']) {
      final List<Object?> list => [
        for (final entry in list)
          if (entry is Map<String, Object?>) StoredReceiptItem.fromJson(entry),
      ],
      _ => const <StoredReceiptItem>[],
    };
    if (total <= 0 && items.isEmpty) return null;
    return StoredReceiptDetails(
      receiptTotal: total,
      merchant: raw['merchant'] as String?,
      receiptDate: raw['receiptDate'] as String?,
      mode: raw['mode'] as String? ?? 'single',
      subtotal: raw['subtotal'] as num?,
      tax: (raw['tax'] as num?) ?? 0,
      serviceCharge: (raw['serviceCharge'] as num?) ?? 0,
      deliveryFee: (raw['deliveryFee'] as num?) ?? 0,
      discount: (raw['discount'] as num?) ?? 0,
      items: items,
    );
  }
}

@immutable
final class StoredReceiptItem {
  const StoredReceiptItem({
    required this.name,
    required this.rawAmount,
    this.quantity,
    this.allocatedAmount,
  });

  final String name;
  final num? quantity;
  final num rawAmount;
  final num? allocatedAmount;

  factory StoredReceiptItem.fromJson(Map<String, Object?> json) =>
      StoredReceiptItem(
        name: json['name'] as String? ?? '',
        quantity: json['quantity'] as num?,
        rawAmount: (json['rawAmount'] as num?) ?? 0,
        allocatedAmount: json['allocatedAmount'] as num?,
      );
}

/// Data extracted from a scanned receipt (`image.parseReceipt`).
@immutable
final class ReceiptData {
  const ReceiptData({
    required this.amount,
    required this.description,
    required this.category,
    this.subCategory,
    this.type = 'expense',
    this.direction,
    this.merchant,
    this.confidence = 1.0,
    this.ocrText,
    this.expenseId,
    this.purpose,
    this.purposeLabels,
    this.v2,
  });

  final num amount;
  final String description;
  final String category;
  final String? subCategory;
  final String type;
  final String? direction;
  final String? merchant;
  final num confidence;
  final String? ocrText;
  final int? expenseId;
  final SpendingPurpose? purpose;
  final ParsedPurposeLabels? purposeLabels;
  final ReceiptV2? v2;

  factory ReceiptData.fromDto(ParseReceiptDto dto) => ReceiptData(
    amount: dto.amount,
    description: dto.description,
    category: dto.category,
    subCategory: dto.subCategory,
    type: dto.type,
    direction: dto.direction,
    merchant: dto.merchant,
    confidence: dto.confidence,
    ocrText: dto.ocrText,
    expenseId: dto.expenseId,
    purpose: dto.purpose != null
        ? SpendingPurpose(
            category: dto.purpose!.category,
            sub: dto.purpose!.sub,
          )
        : null,
    purposeLabels: dto.purposeLabels != null
        ? ParsedPurposeLabels.fromDto(dto.purposeLabels!)
        : null,
    v2: dto.receiptV2 != null ? ReceiptV2.fromDto(dto.receiptV2!) : null,
  );

  factory ReceiptData.fromJson(Map<String, Object?> json) =>
      ReceiptData.fromDto(ParseReceiptDto.fromJson(json));
}
