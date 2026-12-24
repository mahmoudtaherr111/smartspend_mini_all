import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../../l10n/app_localizations.dart';
import '../../plans/plan_models.dart';
import '../../plans/plan_providers.dart';
import '../../privacy/ai_consent.dart';
import '../ledger_models.dart';
import '../ledger_providers.dart';
import '../offline/outbox.dart';
import 'receipt_image_service.dart';
import 'receipt_models.dart';
import 'receipt_review_sheet.dart';
import 'receipt_source_sheet.dart';

/// The largest photo sent; the server refuses what it cannot read in one request.
const _maxReceiptBytes = 6 * 1024 * 1024;

/// Orchestrates the entire receipt intake journey (`REC-06`).
/// Returns what became of the receipt for the composer to finish like any recording, or null when nothing was read.
Future<SubmitOutcome?> startReceiptIntake({
  required BuildContext context,
  required WidgetRef ref,
}) async {
  // 1. Admin-configured plan feature gate check (REC-06 acceptance)
  // A plan that cannot be known now stops nobody: the server decides on the photo.
  final userPlan = await ref
      .read(userPlanProvider.future)
      .then<UserPlanInfo?>((plan) => plan, onError: (Object _) => null);
  if (userPlan != null && !userPlan.receiptsEnabled) {
    if (!context.mounted) return null;
    await showUpgradePromptSheet(
      context: context,
      reason: UpgradeLimitReason.receipts,
    );
    return null;
  }

  // 2. Connectivity check (images are not queued offline)
  final isOnline = ref.read(connectivityProvider).asData?.value ?? true;
  if (!isOnline) {
    if (context.mounted) {
      showSmartSpendNotice(
        context,
        AppLocalizations.of(context).monReadingReceiptsNeedsInternet,
      );
    }
    return null;
  }

  // 3. The person's yes to AI reading, then the source: camera or gallery
  if (!context.mounted || !await ensureAiConsent(context, ref)) return null;
  if (!context.mounted) return null;
  final source = await ReceiptSourceSheet.show(context);
  if (source == null || !context.mounted) return null;

  final picker = ref.read(receiptImagePickerProvider);
  PickedReceiptImage? picked;

  try {
    if (source == ReceiptSource.camera) {
      picked = await picker.pickFromCamera();
    } else {
      picked = await picker.pickFromGallery();
    }
  } on PlatformException {
    if (context.mounted) {
      showSmartSpendNotice(
        context,
        AppLocalizations.of(context).monWeCanTOpenThe,
      );
    }
    return null;
  }

  if (picked == null || !context.mounted) return null;
  if (picked.bytes.lengthInBytes > _maxReceiptBytes) {
    showSmartSpendNotice(
      context,
      AppLocalizations.of(context).monThisPhotoIsTooLarge,
    );
    return null;
  }

  final base64String = base64Encode(picked.bytes);

  // 5. The photo is kept while the question is asked again, when the server says the yes no longer holds.
  var scan = await _scan(context, ref, base64String, picked.mimeType);
  if (scan.needsConsent && context.mounted) {
    if (!await askAiConsentAgain(context, ref) || !context.mounted) return null;
    scan = await _scan(context, ref, base64String, picked.mimeType);
  }
  final parsedReceipt = scan.receipt;

  if (parsedReceipt == null || !context.mounted) return null;

  // Unreadable photo check
  if (parsedReceipt.amount <= 0) {
    if (context.mounted) {
      showSmartSpendNotice(
        context,
        AppLocalizations.of(context).monThePhotoIsnTClear,
      );
    }
    return null;
  }

  // 6. Receipt Engine v2 opens the dedicated ReceiptReviewSheet with mode switching (single / by category / itemized),
  // date selection, warnings, and photo preview, then confirms through the outbox with stable clientRequestIds.
  // Legacy server responses without `receiptV2` keep the original ReviewSheet path.
  final l10n = AppLocalizations.of(context);
  final name = parsedReceipt.merchant?.trim().isNotEmpty == true
      ? parsedReceipt.merchant!.trim()
      : parsedReceipt.description.trim();
  final label = name.isEmpty ? l10n.monReceipt : '${l10n.monReceipt} · $name';

  if (parsedReceipt.v2 != null) {
    final chosen = await showSmartSpendSheet<List<ParsedItem>>(
      context: context,
      scrollable: true,
      builder: (_) => MoneyPrivacy(
        hidden: false,
        child: ReceiptReviewSheet(
          receipt: parsedReceipt,
          imageBytes: picked!.bytes,
        ),
      ),
    );
    if (chosen == null || chosen.isEmpty || !context.mounted) return null;
    await ref.read(outboxProvider.future);
    return ref.read(outboxProvider.notifier).confirmReceipt(label, chosen);
  }

  await ref.read(outboxProvider.future);
  return ref
      .read(outboxProvider.notifier)
      .submitReceipt(
        label,
        ParsedItem(
          amount: parsedReceipt.amount,
          type: parsedReceipt.type,
          direction: parsedReceipt.direction,
          category: parsedReceipt.category,
          subCategory: parsedReceipt.subCategory,
          purpose: parsedReceipt.purpose,
          purposeLabels: parsedReceipt.purposeLabels,
          description: name.isEmpty ? l10n.monReceipt : name,
          source: 'image',
        ),
      );
}

/// Reads the photo behind a dialog that shows progress past 1s and a cancel past 10s, and says itself why a photo was
/// not read. [needsConsent] when the server first wants the person's yes to AI reading.
Future<({ReceiptData? receipt, bool needsConsent})> _scan(
  BuildContext context,
  WidgetRef ref,
  String imageBase64,
  String mimeType,
) async {
  var needsConsent = false;
  final completer = Completer<ReceiptData?>();
  // A refusal can arrive before the scanning dialog listens (it shows the server's words itself); without this it
  // would also be reported as an unhandled error.
  completer.future.ignore();

  // Execute parsing mutation
  final api = ref.read(ledgerApiProvider);
  unawaited(() async {
    try {
      final receipt = await api.parseReceipt(
        imageBase64: imageBase64,
        mimeType: mimeType,
        saveExpense: false,
      );
      if (!completer.isCompleted) completer.complete(receipt);
    } on ApiException catch (e) {
      needsConsent = e.limitKind == aiConsentLimitKind;
      if (completer.isCompleted) return;
      needsConsent ? completer.complete(null) : completer.completeError(e);
    } catch (e) {
      if (!completer.isCompleted) completer.completeError(e);
    }
  }());

  // Show processing sheet with progress past 1s and cancel past 10s
  ReceiptData? parsedReceipt;
  try {
    parsedReceipt = await showDialog<ReceiptData>(
      context: context,
      barrierDismissible: false,
      builder: (_) {
        return _ReceiptScanningDialog(
          future: completer.future,
          onCancel: () {
            if (!completer.isCompleted) {
              completer.complete(null);
            }
          },
        );
      },
    );
  } catch (_) {
    parsedReceipt = null;
  } finally {
    if (!completer.isCompleted) {
      completer.complete(null);
    }
  }

  return (receipt: parsedReceipt, needsConsent: needsConsent);
}

class _ReceiptScanningDialog extends StatefulWidget {
  const _ReceiptScanningDialog({required this.future, required this.onCancel});

  final Future<ReceiptData?> future;
  final VoidCallback onCancel;

  @override
  State<_ReceiptScanningDialog> createState() => _ReceiptScanningDialogState();
}

class _ReceiptScanningDialogState extends State<_ReceiptScanningDialog> {
  bool _showProgress = false;
  bool _showCancel = false;
  bool _closed = false;
  Timer? _timer1s;
  Timer? _timer10s;

  void _close([ReceiptData? result]) {
    if (_closed || !mounted) return;
    _closed = true;
    Navigator.of(context).pop(result);
  }

  @override
  void initState() {
    super.initState();
    _timer1s = Timer(const Duration(seconds: 1), () {
      if (mounted) setState(() => _showProgress = true);
    });
    _timer10s = Timer(const Duration(seconds: 10), () {
      if (mounted) setState(() => _showCancel = true);
    });
    widget.future.then((result) => _close(result)).catchError((Object error) {
      if (_closed || !mounted) return;
      _close(null);
      final isReceiptsPlanGate =
          error is ApiException &&
          (error.limitKind == 'feature_receipts' ||
              error.limitKind == 'plan_pro');
      if (isReceiptsPlanGate) {
        unawaited(
          showUpgradePromptSheet(
            context: context,
            reason: UpgradeLimitReason.receipts,
          ),
        );
      } else {
        final serverMessage = error is ApiException ? error.message.trim() : '';
        showSmartSpendNotice(
          context,
          serverMessage.isNotEmpty
              ? serverMessage
              : AppLocalizations.of(context).monThePhotoIsnTClear2,
        );
      }
    });
  }

  @override
  void dispose() {
    _timer1s?.cancel();
    _timer10s?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;

    return PopScope(
      canPop: _showCancel,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) return;
        _closed = true;
        widget.onCancel();
      },
      child: Center(
        child: Container(
          margin: const EdgeInsets.symmetric(horizontal: SmartSpendSpacing.xl),
          padding: const EdgeInsets.all(SmartSpendSpacing.lg),
          decoration: BoxDecoration(
            color: colors.surfaceRaised,
            borderRadius: BorderRadius.circular(SmartSpendRadii.lg),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (_showProgress) ...[
                const SizedBox.square(
                  dimension: 36,
                  child: CircularProgressIndicator.adaptive(strokeWidth: 3),
                ),
                const SizedBox(height: SmartSpendSpacing.md),
                Text(
                  AppLocalizations.of(context).monReadingTheReceipt,
                  style: Theme.of(context).textTheme.titleMedium!,
                ),
                const SizedBox(height: SmartSpendSpacing.xs),
                Text(
                  AppLocalizations.of(context).monFindingTheAmountAndDetails,
                  style: Theme.of(context).textTheme.bodySmall!
                      .copyWith(color: colors.mutedForeground),
                ),
              ] else ...[
                const SizedBox.square(
                  dimension: 24,
                  child: CircularProgressIndicator.adaptive(strokeWidth: 2.5),
                ),
              ],
              if (_showCancel) ...[
                const SizedBox(height: SmartSpendSpacing.md),
                SmartSpendButton(
                  label: AppLocalizations.of(context).monCancel,
                  variant: ButtonVariant.quiet,
                  onPressed: () {
                    _close(null);
                    widget.onCancel();
                  },
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
