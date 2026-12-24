import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../ledger/category_names.dart';
import '../ledger/ledger_providers.dart';
import 'capture_activity_providers.dart';
import 'capture_api.dart';
import 'capture_controller.dart';
import 'not_mine_sheet.dart';

/// Opens the captured payment [eventId] that waits for the person (decision 0028): they record it or dismiss it, typing
/// the pounds of a foreign charge and saying which way a transfer went when the message did not.
Future<void> openPendingCapture(
  BuildContext context,
  WidgetRef ref,
  int eventId,
) async {
  PendingCapture? find(List<PendingCapture> items) =>
      items.where((item) => item.eventId == eventId).firstOrNull;
  PendingCapture? item;
  try {
    item =
        find(await ref.read(capturePendingProvider.future)) ??
        find(await ref.refresh(capturePendingProvider.future));
  } on Object {
    ref.invalidate(capturePendingProvider);
    if (context.mounted) {
      showSmartSpendNotice(
        context,
        AppLocalizations.of(context).captureReviewFailed,
      );
    }
    return;
  }
  if (!context.mounted) return;
  if (item == null) {
    // Answered from its notification or on another phone.
    ref.invalidate(captureActivityProvider);
    return;
  }
  final waiting = item;
  await showSmartSpendSheet<void>(
    context: context,
    scrollable: true,
    builder: (_) => _PendingCaptureSheet(item: waiting),
  );
}

class _PendingCaptureSheet extends ConsumerStatefulWidget {
  const _PendingCaptureSheet({required this.item});

  final PendingCapture item;

  @override
  ConsumerState<_PendingCaptureSheet> createState() =>
      _PendingCaptureSheetState();
}

class _PendingCaptureSheetState extends ConsumerState<_PendingCaptureSheet> {
  final _amount = TextEditingController();
  bool _busy = false;
  bool? _incoming;
  String? _error;

  @override
  void dispose() {
    _amount.dispose();
    super.dispose();
  }

  Future<void> _answer({required bool record}) async {
    final l10n = AppLocalizations.of(context);
    final item = widget.item;
    if (record && item.needsDirection && _incoming == null) {
      setState(() => _error = l10n.captureDirectionNeeded);
      return;
    }
    double? amountEgp;
    if (record && item.amountEgp == null) {
      final typed = parseAmount(_amount.text);
      if (typed == null || typed <= 0) {
        setState(() => _error = l10n.captureAmountNeeded);
        return;
      }
      amountEgp = typed.toDouble();
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(captureApiProvider)
          .answer(
            item.eventId,
            record: record,
            amountEgp: amountEgp,
            incoming: record && item.needsDirection ? _incoming : null,
          );
      // A recorded transaction changes the ledger's lists and totals.
      if (record) refreshLedger(ref);
      _done();
    } on Object {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = l10n.captureAnswerFailed;
        });
      }
    }
  }

  void _done() {
    ref
      ..invalidate(capturePendingProvider)
      ..invalidate(captureActivityProvider);
    if (mounted) Navigator.of(context).pop();
  }

  /// Ignores this card's messages from now on (a family member's or a work card), asking once about what it recorded
  /// (decision 0084), and dismisses this one.
  Future<void> _ignoreCard() async {
    final l10n = AppLocalizations.of(context);
    final result = await showNotMineSheet(
      context,
      NotMineTarget.digits(
        widget.item.card!,
        sourceSlug: widget.item.sourceSlug,
      ),
    );
    if (result == null || !mounted) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(captureApiProvider)
          .answer(widget.item.eventId, record: false);
      if (mounted) showSmartSpendNotice(context, notMineNotice(l10n, result));
      _done();
    } on Object {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = l10n.captureAnswerFailed;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    final item = widget.item;
    final foreign = item.amountEgp == null;

    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final source = item.sourceName(arabic: arabic);

    // The person opened it to check the amount: it shows even while amounts are hidden.
    return MoneyPrivacy(
      hidden: false,
      child: Padding(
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
            if (source != null)
              Text(
                source,
                style: textTheme.labelLarge?.copyWith(
                  color: colors.mutedForeground,
                ),
              ),
            const SizedBox(height: SmartSpendSpacing.sm),
            if (foreign)
              Text(inlineName(item.writtenAmount), style: textTheme.titleLarge)
            else
              AmountText(item.amountEgp!, kind: AmountKind.pending),
            if (item.party != null)
              Text(inlineName(item.party!), style: textTheme.bodyLarge),
            Text(
              context.filingText(
                item.category,
                item.subCategory,
                separator: ' · ',
              ),
              style: textTheme.bodyMedium?.copyWith(
                color: colors.mutedForeground,
              ),
            ),
            if (item.possibleDuplicate) ...[
              const SizedBox(height: SmartSpendSpacing.sm),
              Text(
                l10n.captureMaybeDuplicate,
                style: textTheme.bodySmall?.copyWith(color: colors.warning),
              ),
            ],
            if (!item.certain && !foreign && !item.possibleDuplicate) ...[
              const SizedBox(height: SmartSpendSpacing.sm),
              Text(
                l10n.captureCheckAmount,
                style: textTheme.bodySmall?.copyWith(color: colors.warning),
              ),
            ],
            if (foreign) ...[
              const SizedBox(height: SmartSpendSpacing.md),
              Text(l10n.captureAmountNeeded, style: textTheme.bodySmall),
              const SizedBox(height: SmartSpendSpacing.sm),
              TextField(
                controller: _amount,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                decoration: InputDecoration(labelText: l10n.captureAmountLabel),
              ),
            ],
            if (item.needsDirection) ...[
              const SizedBox(height: SmartSpendSpacing.md),
              Text(l10n.captureDirectionNeeded, style: textTheme.bodyMedium),
              const SizedBox(height: SmartSpendSpacing.sm),
              Wrap(
                spacing: SmartSpendSpacing.sm,
                children: [
                  for (final incoming in const [true, false])
                    ChoiceChip(
                      label: Text(
                        incoming
                            ? l10n.captureDirectionIn
                            : l10n.captureDirectionOut,
                      ),
                      selected: _incoming == incoming,
                      onSelected: _busy
                          ? null
                          : (_) => setState(() {
                              _incoming = incoming;
                              _error = null;
                            }),
                    ),
                ],
              ),
            ],
            if (_error != null) ...[
              const SizedBox(height: SmartSpendSpacing.sm),
              Text(
                _error!,
                style: textTheme.bodySmall?.copyWith(color: colors.danger),
              ),
            ],
            const SizedBox(height: SmartSpendSpacing.lg),
            Row(
              children: [
                Expanded(
                  child: SmartSpendButton(
                    label: l10n.captureRecord,
                    busy: _busy,
                    onPressed: () => _answer(record: true),
                  ),
                ),
                const SizedBox(width: SmartSpendSpacing.md),
                Expanded(
                  child: SmartSpendButton(
                    label: l10n.captureDismiss,
                    variant: ButtonVariant.secondary,
                    onPressed: _busy ? null : () => _answer(record: false),
                  ),
                ),
              ],
            ),
            if (item.card != null)
              TextButton(
                onPressed: _busy ? null : _ignoreCard,
                child: Text(l10n.captureIgnoreThisCard(item.card!)),
              ),
          ],
        ),
      ),
    );
  }
}
