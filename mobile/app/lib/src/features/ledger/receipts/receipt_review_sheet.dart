import 'dart:async';
import 'dart:typed_data';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../../core/cairo_time.dart';
import '../../../l10n/app_localizations.dart';
import '../../business/business_screen.dart';
import '../category_style.dart';
import '../ledger_models.dart';
import '../record_flow.dart';
import 'receipt_models.dart';

/// Dedicated review sheet for Receipt Engine v2 (`REC-06`):
/// lets the person switch between single total, smart category split, and individual items,
/// inspect the receipt photo, toggle the printed receipt date vs today, edit or exclude any row,
/// and confirm saving atomically with exact tax/service/discount reconciliation.
class ReceiptReviewSheet extends StatefulWidget {
  const ReceiptReviewSheet({super.key, required this.receipt, this.imageBytes});

  final ReceiptData receipt;
  final Uint8List? imageBytes;

  @override
  State<ReceiptReviewSheet> createState() => _ReceiptReviewSheetState();
}

class _ReceiptReviewSheetState extends State<ReceiptReviewSheet> {
  late ReceiptMode _mode;
  late bool _usePrintedDate;
  late Map<ReceiptMode, List<ParsedItem>> _draftsByMode;

  ReceiptV2? _receipt;
  ReceiptV2 get _v2 => _receipt!;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_receipt != null) return;
    _receipt = widget.receipt.v2!.withRestNamed(
      AppLocalizations.of(context).receiptRest,
    );
    _mode = _v2.recommendedMode;
    _usePrintedDate = _v2.dateSuggested != null;
    _draftsByMode = {
      for (final mode in _v2.availableModes) mode: _buildDrafts(mode),
    };
  }

  String? _dateIsoForReceipt(String? receiptDate) {
    if (receiptDate == null) return null;
    final now = clock.now();
    final todayKey = formatCairoIsoDate(cairoNowDate(now));
    if (receiptDate == todayKey) return now.toUtc().toIso8601String();
    return '${receiptDate}T12:00:00.000Z';
  }

  String? get _activeDateIso {
    if (!_usePrintedDate) return null;
    return _dateIsoForReceipt(_v2.receiptDate);
  }

  List<ParsedItem> _buildDrafts(ReceiptMode mode) {
    final v2 = _v2;
    final date = _activeDateIso;
    final merchant = v2.merchant?.trim();

    switch (mode) {
      case ReceiptMode.single:
        final title = merchant != null && merchant.isNotEmpty
            ? merchant
            : v2.description.trim();
        return [
          ParsedItem(
            amount: v2.totals.finalTotal,
            type: widget.receipt.type,
            direction: widget.receipt.direction,
            category: widget.receipt.category,
            subCategory: widget.receipt.subCategory,
            purpose: widget.receipt.purpose,
            purposeLabels: widget.receipt.purposeLabels,
            description: title.isEmpty ? widget.receipt.description : title,
            date: date,
            source: 'image',
            receiptMeta: v2.toReceiptMeta(mode: ReceiptMode.single),
          ),
        ];

      case ReceiptMode.byCategory:
        return [
          for (final group in v2.categoryGroups)
            ParsedItem(
              amount: group.allocatedAmount,
              type: widget.receipt.type,
              direction: widget.receipt.direction,
              category: group.category,
              subCategory: group.subCategory,
              purpose: group.purpose,
              purposeLabels: group.purposeLabels,
              description: group.description,
              date: date,
              source: 'image',
              receiptMeta: v2.toReceiptMeta(
                mode: ReceiptMode.byCategory,
                includedItems: [
                  for (final item in v2.items)
                    if (group.itemIds.contains(item.id)) item,
                ],
              ),
            ),
        ];

      case ReceiptMode.itemized:
        return [
          for (final item in v2.items)
            ParsedItem(
              amount: item.allocatedAmount,
              type: widget.receipt.type,
              direction: widget.receipt.direction,
              category: item.category,
              subCategory: item.subCategory,
              purpose: item.purpose,
              purposeLabels: item.purposeLabels,
              description: item.quantity != null && item.quantity != 1
                  ? '${item.name} × ${item.quantity}'
                  : item.name,
              date: date,
              source: 'image',
              receiptMeta: v2.toReceiptMeta(
                mode: ReceiptMode.itemized,
                includedItems: [item],
              ),
            ),
        ];
    }
  }

  List<ParsedItem> get _currentItems => _draftsByMode[_mode] ?? const [];

  void _setUsePrintedDate(bool value) {
    if (_usePrintedDate == value) return;
    final nextDate = value ? _dateIsoForReceipt(_v2.receiptDate) : null;
    setState(() {
      _usePrintedDate = value;
      for (final mode in _draftsByMode.keys) {
        _draftsByMode[mode] = [
          for (final item in _draftsByMode[mode]!)
            ParsedItem(
              amount: item.amount,
              type: item.type,
              category: item.category,
              subCategory: item.subCategory,
              description: item.description,
              date: nextDate,
              direction: item.direction,
              contactId: item.contactId,
              personName: item.personName,
              personRelationship: item.personRelationship,
              walletId: item.walletId,
              source: item.source,
              reviewReasons: item.reviewReasons,
              purposeLabels: item.purposeLabels,
              purpose: item.purpose,
              readingItemId: item.readingItemId,
              clientRequestId: item.clientRequestId,
              receiptMeta: item.receiptMeta,
            ),
        ];
      }
    });
  }

  Future<void> _fixItem(int index) async {
    final items = _currentItems;
    final fixed = await showSmartSpendSheet<ParsedItem>(
      context: context,
      scrollable: true,
      builder: (sheetContext) => MoneyPrivacy(
        hidden: false,
        child: FixReviewItemSheet(item: items[index]),
      ),
    );
    if (fixed != null && mounted) {
      unawaited(SmartSpendHaptics.selection());
      setState(() {
        final updated = [...items];
        updated[index] = fixed;
        _draftsByMode[_mode] = updated;
      });
    }
  }

  void _removeItem(int index) {
    final items = _currentItems;
    if (items.length <= 1) return;
    unawaited(SmartSpendHaptics.selection());
    setState(() {
      final updated = [...items]..removeAt(index);
      _draftsByMode[_mode] = updated;
    });
  }

  Future<void> _openPhotoPreview() async {
    final bytes = widget.imageBytes;
    if (bytes == null) return;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => Dialog(
        insetPadding: const EdgeInsets.all(SmartSpendSpacing.md),
        child: Stack(
          children: [
            InteractiveViewer(child: Image.memory(bytes, fit: BoxFit.contain)),
            PositionedDirectional(
              top: SmartSpendSpacing.xs,
              end: SmartSpendSpacing.xs,
              child: IconButton(
                icon: const Icon(Icons.close_rounded),
                onPressed: () => Navigator.of(dialogContext).pop(),
              ),
            ),
          ],
        ),
      ),
    );
  }

  List<String> _warningMessages(AppLocalizations l10n) {
    final out = <String>[];
    for (final code in _v2.warnings) {
      final text = switch (code) {
        'math_mismatch' => l10n.receiptWarnMathMismatch,
        'old_date' => l10n.receiptWarnOldDate,
        'blurry' || 'cropped' || 'total_unclear' => l10n.receiptWarnBlurry,
        'handwritten' => l10n.receiptWarnHandwritten,
        'words_mismatch' => l10n.receiptWarnWordsMismatch,
        'items_truncated' => l10n.receiptWarnLinesMissing,
        _ => null,
      };
      if (text != null && !out.contains(text)) out.add(text);
    }
    return out;
  }

  String _modeLabel(AppLocalizations l10n, ReceiptMode mode) => switch (mode) {
    ReceiptMode.single => l10n.receiptModeSingle,
    ReceiptMode.byCategory => l10n.receiptModeByCategory,
    ReceiptMode.itemized => l10n.receiptModeItemized,
  };

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final items = _currentItems;
    final selectedTotal = items.fold<num>(0, (sum, item) => sum + item.amount);
    final warnings = _warningMessages(l10n);
    final adjustment = _v2.totals.adjustment;

    final saveLabel = items.length == 1
        ? l10n.receiptSaveOne(moneyText(context, selectedTotal))
        : l10n.receiptSaveMany(
            '${items.length}',
            moneyText(context, selectedTotal),
          );

    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(
        SmartSpendSpacing.screen,
        0,
        SmartSpendSpacing.screen,
        SmartSpendSpacing.lg,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const ActiveBusinessBanner(),
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      _v2.merchant?.trim().isNotEmpty == true
                          ? inlineName(_v2.merchant!.trim())
                          : l10n.receiptReviewTitle,
                      style: textTheme.titleLarge,
                    ),
                    const SizedBox(height: SmartSpendSpacing.xs),
                    Text(
                      l10n.reviewTapToFix,
                      style: textTheme.bodySmall?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                  ],
                ),
              ),
              if (widget.imageBytes != null) ...[
                const SizedBox(width: SmartSpendSpacing.sm),
                IconButton(
                  tooltip: l10n.receiptPreviewPhoto,
                  icon: const Icon(Icons.image_outlined),
                  onPressed: _openPhotoPreview,
                ),
              ],
            ],
          ),
          if (_v2.availableModes.length > 1) ...[
            const SizedBox(height: SmartSpendSpacing.md),
            SegmentedButton<ReceiptMode>(
              key: const ValueKey('receipt-mode-switcher'),
              showSelectedIcon: false,
              segments: [
                for (final mode in _v2.availableModes)
                  ButtonSegment<ReceiptMode>(
                    value: mode,
                    label: Text(_modeLabel(l10n, mode)),
                  ),
              ],
              selected: {_mode},
              onSelectionChanged: (selection) {
                if (selection.isEmpty) return;
                unawaited(SmartSpendHaptics.selection());
                setState(() => _mode = selection.first);
              },
            ),
          ],
          if (_v2.receiptDate != null) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            Wrap(
              spacing: SmartSpendSpacing.sm,
              children: [
                ChoiceChip(
                  label: Text(l10n.receiptDateUsePrinted(_v2.receiptDate!)),
                  selected: _usePrintedDate,
                  onSelected: (_) => _setUsePrintedDate(true),
                ),
                ChoiceChip(
                  label: Text(l10n.receiptDateUseToday),
                  selected: !_usePrintedDate,
                  onSelected: (_) => _setUsePrintedDate(false),
                ),
              ],
            ),
          ],
          if (warnings.isNotEmpty) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            InlineMessage(warnings.join('\n'), tone: MessageTone.warning),
          ],
          if (_mode != ReceiptMode.single && adjustment.abs() >= 0.05) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            InlineMessage(
              adjustment > 0
                  ? l10n.receiptExtrasIncluded(moneyText(context, adjustment))
                  : l10n.receiptDiscountApplied(
                      moneyText(context, adjustment.abs()),
                    ),
              tone: MessageTone.info,
            ),
          ],
          const SizedBox(height: SmartSpendSpacing.sm),
          for (final (index, item) in items.indexed)
            Row(
              key: ValueKey('receipt-item-$index'),
              children: [
                Expanded(
                  child: TransactionRow(
                    icon: categoryIcon(item.category),
                    iconColor: categoryColor(context, item.category),
                    title: item.description?.trim().isNotEmpty == true
                        ? inlineName(item.description!.trim())
                        : item.purposeLabels?.label(arabic: arabic) ??
                              item.categoryLabel(arabic: arabic),
                    subtitle:
                        item.purposeLabels?.label(arabic: arabic) ??
                        item.categoryLabel(arabic: arabic),
                    amount: item.amount,
                    kind: itemKind(item),
                    onTap: () => _fixItem(index),
                  ),
                ),
                if (items.length > 1)
                  IconButton(
                    tooltip: l10n.reviewRemoveItem,
                    icon: const Icon(Icons.close_rounded),
                    onPressed: () => _removeItem(index),
                  ),
              ],
            ),
          const SizedBox(height: SmartSpendSpacing.lg),
          SmartSpendButton(
            key: const ValueKey('receipt-save-button'),
            label: saveLabel,
            onPressed: items.isEmpty
                ? null
                : () => Navigator.pop(context, List<ParsedItem>.of(items)),
          ),
          SmartSpendButton(
            label: l10n.discardChangesConfirm,
            variant: ButtonVariant.quiet,
            onPressed: () => Navigator.pop(context, null),
          ),
        ],
      ),
    );
  }
}
