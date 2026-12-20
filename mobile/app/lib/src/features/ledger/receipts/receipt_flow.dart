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
  final userPlan = await ref
      .read(userPlanProvider.future)
      .catchError((_) => const UserPlanInfo(plan: 'free', role: 'user'));
  if (!userPlan.receiptsEnabled) {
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

  // 3. Source selection: camera or gallery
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

  // 5. Progress past 1s, cancel past 10s dialog
  final completer = Completer<ReceiptData?>();
  // A refusal can arrive before the scanning dialog listens (it shows the server's words itself); without this it
  // would also be reported as an unhandled error.
  completer.future.ignore();

  // Execute parsing mutation
  final api = ref.read(ledgerApiProvider);
  unawaited(() async {
    try {
      final receipt = await api.parseReceipt(
        imageBase64: base64String,
        mimeType: picked!.mimeType,
        saveExpense: false,
      );
      if (!completer.isCompleted) completer.complete(receipt);
    } on ApiException catch (e) {
      if (!completer.isCompleted) completer.completeError(e);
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
      builder: (dialogContext) {
        return _ReceiptScanningDialog(
          future: completer.future,
          onDismissedByBack: () {
            if (!completer.isCompleted) {
              completer.complete(null);
            }
          },
          onCancel: () {
            if (!completer.isCompleted) {
              completer.complete(null);
            }
            Navigator.of(dialogContext).pop();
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
          receipt: parsedReceipt!,
          imageBytes: picked!.bytes,
        ),
      ),
    );
    if (chosen == null || chosen.isEmpty || !context.mounted) return null;
    await ref.read(outboxProvider.future);
    try {
      return await ref
          .read(outboxProvider.notifier)
          .confirmReceipt(label, chosen);
    } on ApiException catch (error) {
      if (context.mounted) showSmartSpendNotice(context, error.message);
      return null;
    } on ApiNetworkException {
      if (context.mounted) {
        showSmartSpendNotice(context, l10n.monWeCouldnTSaveIt);
      }
      return null;
    }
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

class _ReceiptScanningDialog extends StatefulWidget {
  const _ReceiptScanningDialog({
    required this.future,
    required this.onCancel,
    required this.onDismissedByBack,
  });

  final Future<ReceiptData?> future;
  final VoidCallback onCancel;
  final VoidCallback onDismissedByBack;

  @override
  State<_ReceiptScanningDialog> createState() => _ReceiptScanningDialogState();
}

class _ReceiptScanningDialogState extends State<_ReceiptScanningDialog> {
  bool _showProgress = false;
  bool _showCancel = false;
  Timer? _timer1s;
  Timer? _timer10s;

  @override
  void initState() {
    super.initState();
    _timer1s = Timer(const Duration(seconds: 1), () {
      if (mounted) setState(() => _showProgress = true);
    });
    _timer10s = Timer(const Duration(seconds: 10), () {
      if (mounted) setState(() => _showCancel = true);
    });
    widget.future
        .then((result) {
          if (mounted) Navigator.of(context).pop(result);
        })
        .catchError((Object error) {
          if (mounted) {
            Navigator.of(context).pop(null);
            final isProErr =
                error is ApiException &&
                (error.code == 'FORBIDDEN' || error.message.contains('pro'));
            if (isProErr) {
              unawaited(
                showUpgradePromptSheet(
                  context: context,
                  reason: UpgradeLimitReason.receipts,
                ),
              );
            } else {
              final serverMessage = error is ApiException
                  ? error.message.trim()
                  : '';
              showSmartSpendNotice(
                context,
                serverMessage.isNotEmpty
                    ? serverMessage
                    : AppLocalizations.of(context).monThePhotoIsnTClear2,
              );
            }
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
        if (didPop) widget.onDismissedByBack();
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
                  onPressed: widget.onCancel,
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
