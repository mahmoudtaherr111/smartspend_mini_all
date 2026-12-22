import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';
import '../ledger/category_names.dart';
import '../ledger/ledger_providers.dart';
import '../more/bank_capture_card.dart';
import 'capture_activity_providers.dart';
import 'capture_api.dart';
import 'capture_controller.dart';
import 'capture_overview_card.dart';
import 'not_mine_sheet.dart';

/// The captured bank transactions waiting for the person (decision 0028): each one is recorded or dismissed here,
/// as from its notification, and one whose amount the message gave in another currency asks for the pounds first.
class CaptureReviewScreen extends ConsumerWidget {
  const CaptureReviewScreen({super.key});

  static const path = '/more/capture';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final server = ref.watch(captureServerStatusProvider).value;
    final automatic = server?.automatic == true;
    if (automatic) {
      final consentGiven = server?.consented == true && server?.enabled == true;
      return Scaffold(
        appBar: AppBar(
          title: Text(l10n.captureAutomaticTitle),
          actions: [
            if (consentGiven)
              IconButton(
                key: const ValueKey('capture-settings-sheet-button'),
                tooltip: l10n.captureSettingsButton,
                icon: const Icon(Icons.tune_rounded),
                onPressed: () => showSmartSpendSheet<void>(
                  context: context,
                  scrollable: true,
                  builder: (_) => const Padding(
                    padding: EdgeInsets.fromLTRB(
                      SmartSpendSpacing.screen,
                      0,
                      SmartSpendSpacing.screen,
                      SmartSpendSpacing.xl,
                    ),
                    child: BankCaptureCard(),
                  ),
                ),
              ),
          ],
        ),
        body: consentGiven
            ? RefreshIndicator(
                onRefresh: () async {
                  ref
                    ..invalidate(captureActivityProvider)
                    ..invalidate(captureServerStatusProvider)
                    ..invalidate(captureStatusProvider);
                  await ref.read(captureActivityProvider.future);
                },
                child: ListView(
                  padding: const EdgeInsets.all(SmartSpendSpacing.screen),
                  children: const [CaptureOverviewCard()],
                ),
              )
            : const SingleChildScrollView(
                padding: EdgeInsets.all(SmartSpendSpacing.screen),
                child: BankCaptureCard(),
              ),
      );
    }
    final pending = ref.watch(capturePendingProvider);
    final offers = ref.watch(captureAutoOffersProvider).value ?? const [];
    final wallets = ref.watch(captureWalletOffersProvider).value ?? const [];
    return Scaffold(
      appBar: AppBar(title: Text(l10n.captureReviewTitle)),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(capturePendingProvider.future),
        child: switch (pending) {
          AsyncData(:final value)
              when value.isEmpty && offers.isEmpty && wallets.isEmpty =>
            ListView(
              padding: const EdgeInsets.all(SmartSpendSpacing.screen),
              children: [
                EmptyState(
                  icon: Icons.inbox_outlined,
                  title: l10n.captureReviewTitle,
                  message: l10n.captureReviewEmpty,
                ),
              ],
            ),
          AsyncData(:final value) => ListView(
            padding: const EdgeInsets.all(SmartSpendSpacing.screen),
            children: [
              for (final offer in offers) ...[
                _AutoOfferCard(offer: offer),
                const SizedBox(height: SmartSpendSpacing.lg),
              ],
              for (final offer in wallets) ...[
                _WalletOfferCard(offer: offer),
                const SizedBox(height: SmartSpendSpacing.lg),
              ],
              for (final item in value) ...[
                _PendingCard(key: ValueKey(item.eventId), item: item),
                const SizedBox(height: SmartSpendSpacing.lg),
              ],
            ],
          ),
          AsyncError() => ListView(
            padding: const EdgeInsets.all(SmartSpendSpacing.screen),
            children: [
              ErrorState(
                message: l10n.captureReviewFailed,
                retryLabel: l10n.retry,
                onRetry: () => ref.invalidate(capturePendingProvider),
              ),
            ],
          ),
          _ => const Center(child: CircularProgressIndicator()),
        },
      ),
    );
  }
}

/// Asks once whether a bank and kind the person keeps confirming may be recorded on their own (decision 0030).
class _AutoOfferCard extends ConsumerStatefulWidget {
  const _AutoOfferCard({required this.offer});

  final AutoOffer offer;

  @override
  ConsumerState<_AutoOfferCard> createState() => _AutoOfferCardState();
}

class _AutoOfferCardState extends ConsumerState<_AutoOfferCard> {
  bool _busy = false;

  Future<void> _answer(bool enabled) async {
    setState(() => _busy = true);
    try {
      await ref
          .read(captureApiProvider)
          .setAuto(widget.offer, enabled: enabled);
    } on Object {
      // The offer stays; it is asked again next time.
    }
    ref.invalidate(captureAutoOffersProvider);
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              l10n.captureAutoOffer(
                widget.offer.source ?? l10n.captureReviewTitle,
              ),
              style: textTheme.titleMedium,
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            Text(l10n.captureAutoOfferBody, style: textTheme.bodyMedium),
            const SizedBox(height: SmartSpendSpacing.lg),
            Row(
              children: [
                Expanded(
                  child: SmartSpendButton(
                    label: l10n.captureAutoYes,
                    busy: _busy,
                    onPressed: () => _answer(true),
                  ),
                ),
                const SizedBox(width: SmartSpendSpacing.md),
                Expanded(
                  child: SmartSpendButton(
                    label: l10n.captureAutoNo,
                    variant: ButtonVariant.secondary,
                    onPressed: _busy ? null : () => _answer(false),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// Suggests a wallet for a card seen in the person's messages, so its payments and balance land on it (0034).
class _WalletOfferCard extends ConsumerStatefulWidget {
  const _WalletOfferCard({required this.offer});

  final WalletOffer offer;

  @override
  ConsumerState<_WalletOfferCard> createState() => _WalletOfferCardState();
}

class _WalletOfferCardState extends ConsumerState<_WalletOfferCard> {
  bool _busy = false;

  Future<void> _answer(bool accept) async {
    setState(() => _busy = true);
    try {
      await ref
          .read(captureApiProvider)
          .answerWalletOffer(widget.offer, accept: accept);
    } on Object {
      // The suggestion stays; it is shown again next time.
    }
    ref.invalidate(captureWalletOffersProvider);
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              widget.offer.suffix.isEmpty
                  ? l10n.captureWalletOfferBare(widget.offer.source)
                  : l10n.captureWalletOffer(
                      widget.offer.source,
                      widget.offer.suffix,
                    ),
              style: textTheme.titleMedium,
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            Text(l10n.captureWalletOfferBody, style: textTheme.bodyMedium),
            const SizedBox(height: SmartSpendSpacing.lg),
            Row(
              children: [
                Expanded(
                  child: SmartSpendButton(
                    label: l10n.captureWalletAdd,
                    busy: _busy,
                    onPressed: () => _answer(true),
                  ),
                ),
                const SizedBox(width: SmartSpendSpacing.md),
                Expanded(
                  child: SmartSpendButton(
                    label: l10n.captureWalletNo,
                    variant: ButtonVariant.secondary,
                    onPressed: _busy ? null : () => _answer(false),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _PendingCard extends ConsumerStatefulWidget {
  const _PendingCard({super.key, required this.item});

  final PendingCapture item;

  @override
  ConsumerState<_PendingCard> createState() => _PendingCardState();
}

class _PendingCardState extends ConsumerState<_PendingCard> {
  final _amount = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _amount.dispose();
    super.dispose();
  }

  Future<void> _answer({required bool record}) async {
    final l10n = AppLocalizations.of(context);
    final item = widget.item;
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
          .answer(item.eventId, record: record, amountEgp: amountEgp);
      ref.invalidate(capturePendingProvider);
      // A recorded transaction changes the ledger's lists and totals.
      if (record) refreshLedger(ref);
      if (mounted) setState(() => _busy = false);
    } on Object {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = l10n.captureAnswerFailed;
        });
      }
    }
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
      ref.invalidate(capturePendingProvider);
      if (mounted) showSmartSpendNotice(context, notMineNotice(l10n, result));
    } on Object {
      if (mounted) setState(() => _error = l10n.captureAnswerFailed);
    }
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    final item = widget.item;
    final foreign = item.amountEgp == null;

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (item.source != null)
              Text(
                item.source!,
                style: textTheme.labelLarge?.copyWith(
                  color: colors.mutedForeground,
                ),
              ),
            const SizedBox(height: SmartSpendSpacing.sm),
            if (foreign)
              Text(
                inlineName(
                  '${item.currency} ${item.amount.toStringAsFixed(item.amount % 1 == 0 ? 0 : 2)}',
                ),
                style: textTheme.titleLarge,
              )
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
            if (!item.certain && !foreign) ...[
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
