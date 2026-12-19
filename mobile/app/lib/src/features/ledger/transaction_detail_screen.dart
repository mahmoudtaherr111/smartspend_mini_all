import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../capture/capture_api.dart';
import '../capture/not_mine_sheet.dart';
import '../commitments/add_commitment_screen.dart';
import '../commitments/commitment_api.dart';
import '../commitments/commitment_models.dart';
import '../contacts/person_transactions_sheet.dart';
import '../wallets/wallet_detail_screen.dart';
import '../wallets/wallet_form.dart';
import '../wallets/wallet_models.dart';
import '../wallets/wallet_providers.dart';
import '../wallets/wallet_style.dart';
import 'category_style.dart';
import 'edit_transaction_sheet.dart';
import 'ledger_models.dart';
import 'ledger_providers.dart';
import 'purpose_picker.dart';
import 'receipts/receipt_models.dart';
import 'record_screen.dart';
import 'taxonomy_catalog.dart';

/// Optional launch context passed via `GoRouter`'s `extra` when tapping a [TransactionRow]: carries the preloaded
/// [entry] and its [heroTag] so the shared-element flight lands smoothly while `expense.getById` refreshes.
final class TransactionDetailLaunch {
  const TransactionDetailLaunch({this.entry, this.heroTag});

  final LedgerEntry? entry;
  final Object? heroTag;
}

/// One transaction's full view (REC-08, MON-03 in .agents/mobile-program/features.json): its amount on the hero wash
/// (read in words by the screen reader), category, date and time, linked wallet or person, note, how it was recorded
/// and its original sentence, plus editing (REC-07), linking to a commitment, and undoable deletion.
class TransactionDetailScreen extends ConsumerWidget {
  const TransactionDetailScreen({
    super.key,
    required this.entryId,
    this.initialEntry,
    this.heroTag,
  });

  static const path = '/transaction/:entryId';

  static String pathFor(int id) => '/transaction/$id';

  static String pathOf(int id) => pathFor(id);

  final int entryId;
  final LedgerEntry? initialEntry;
  final Object? heroTag;

  static void _goBack(BuildContext context) {
    if (context.canPop()) {
      context.pop();
    } else {
      context.go(RecordScreen.path);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final online = ref.watch(networkStatusProvider);
    final detail = ref.watch(transactionDetailProvider(entryId));
    final hiddenIds = ref.watch(hiddenEntryIdsProvider);

    Future<void> refresh() async {
      try {
        ref.invalidate(transactionDetailProvider(entryId));
        await ref.read(transactionDetailProvider(entryId).future);
      } catch (_) {
        if (context.mounted) {
          showSmartSpendNotice(context, l10n.refreshFailedNotice);
        }
      }
    }

    final Widget body = () {
      final LedgerEntry? entry =
          detail.value ?? (!online ? initialEntry : null);
      if (entry != null) {
        if (hiddenIds.contains(entryId)) {
          return _Scrolling(
            children: [
              EmptyState(
                icon: Icons.receipt_long_rounded,
                title: l10n.transactionNotFoundTitle,
                message: l10n.transactionNotFoundBody,
                actionLabel: l10n.transactionBack,
                onAction: () => _goBack(context),
              ),
            ],
          );
        }
        return _Scrolling(
          children: [_Filled(entry: entry, online: online, heroTag: heroTag)],
        );
      }
      if (detail.hasValue && detail.value == null) {
        return _Scrolling(
          children: [
            EmptyState(
              icon: Icons.receipt_long_rounded,
              title: l10n.transactionNotFoundTitle,
              message: l10n.transactionNotFoundBody,
              actionLabel: l10n.transactionBack,
              onAction: () => _goBack(context),
            ),
          ],
        );
      }
      if (detail.hasError) {
        return _Scrolling(
          children: [
            ErrorState(
              message: switch (detail.error) {
                ApiException(:final message) when message.isNotEmpty => message,
                _ => l10n.transactionLoadFailed,
              },
              retryLabel: l10n.retry,
              onRetry: () => ref.invalidate(transactionDetailProvider(entryId)),
            ),
          ],
        );
      }
      if (initialEntry != null) {
        return _Scrolling(
          children: [
            _Filled(entry: initialEntry!, online: online, heroTag: heroTag),
          ],
        );
      }
      return const _Loading();
    }();

    return Scaffold(
      appBar: AppBar(
        leading: context.canPop()
            ? null
            : BackButton(onPressed: () => _goBack(context)),
        title: Text(l10n.transactionTitle),
      ),
      body: Column(
        children: [
          if (!online) OfflineBanner(l10n.offlineBanner),
          Expanded(
            child: RefreshIndicator(onRefresh: refresh, child: body),
          ),
        ],
      ),
    );
  }
}

class _Filled extends ConsumerWidget {
  const _Filled({required this.entry, required this.online, this.heroTag});

  final LedgerEntry entry;
  final bool online;
  final Object? heroTag;

  String _kindWord(AppLocalizations l10n) {
    if (entry.isRefund) return l10n.transactionKindRefund;
    return switch (entry.type) {
      'income' => l10n.transactionKindIncome,
      'transfer' => l10n.transactionKindTransfer,
      'investment' => l10n.transactionKindInvestment,
      _ => l10n.transactionKindExpense,
    };
  }

  (IconData, String)? _sourceInfo(AppLocalizations l10n, String? source) =>
      switch (source) {
        'ai_parsed' => (
          Icons.chat_bubble_outline_rounded,
          l10n.transactionSourceTyped,
        ),
        'manual' => (Icons.edit_note_rounded, l10n.transactionSourceManual),
        'voice' => (Icons.mic_rounded, l10n.transactionSourceVoice),
        'sms' => (Icons.sms_rounded, l10n.transactionSourceSms),
        'image' => (Icons.receipt_rounded, l10n.transactionSourceImage),
        _ => null,
      };

  Future<void> _edit(BuildContext context) async {
    final l10n = AppLocalizations.of(context);
    final saved = await showEditTransactionSheet(context, entry: entry);
    if (saved && context.mounted) {
      showSmartSpendNotice(context, l10n.editSaved);
    }
  }

  Future<void> _linkCommitment(BuildContext context, WidgetRef ref) async {
    final l10n = AppLocalizations.of(context);
    CommitmentsOverview overview;
    try {
      overview = await ref.read(commitmentsOverviewProvider.future);
    } on Object {
      if (context.mounted) {
        showSmartSpendNotice(context, l10n.genericActionFailed);
      }
      return;
    }
    if (!context.mounted) return;

    final candidates = <DueDate>[
      for (final d in overview.due)
        if (d.isOpen && d.cashflowId > 0 && d.dueDay.isNotEmpty) d,
      for (final item in overview.items)
        if (item.progress.next case final DueDate next
            when next.isOpen &&
                next.cashflowId > 0 &&
                next.dueDay.isNotEmpty &&
                !overview.due.any(
                  (d) =>
                      d.cashflowId == next.cashflowId &&
                      d.dueDay == next.dueDay,
                ))
          next,
    ];

    final picked = await showSmartSpendSheet<DueDate>(
      context: context,
      scrollable: true,
      builder: (sheetContext) {
        final textTheme = Theme.of(sheetContext).textTheme;
        final colors = sheetContext.smartSpendColors;
        return Padding(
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
              Text(l10n.commitmentLinkTitle, style: textTheme.titleLarge),
              const SizedBox(height: SmartSpendSpacing.md),
              if (candidates.isEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(
                    vertical: SmartSpendSpacing.lg,
                  ),
                  child: Text(
                    l10n.commitmentLinkEmpty,
                    style: textTheme.bodyMedium?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
                )
              else
                for (final candidate in candidates)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: Icon(
                      Icons.event_repeat_rounded,
                      color: colors.accent,
                    ),
                    title: Text(inlineName(candidate.title)),
                    subtitle: Text(candidate.day),
                    trailing: candidate.amount != null
                        ? AmountText(candidate.amount!)
                        : null,
                    onTap: () => Navigator.of(sheetContext).pop(candidate),
                  ),
            ],
          ),
        );
      },
    );

    if (picked == null || !context.mounted) return;
    try {
      await ref
          .read(ledgerApiProvider)
          .linkCommitment(
            expenseId: entry.id,
            cashflowId: picked.cashflowId,
            dueDay: picked.dueDay,
            amount: entry.amount.abs(),
          );
      refreshLedger(ref);
      refreshCommitments(ref);
      if (context.mounted) {
        unawaited(SmartSpendHaptics.success());
        showSmartSpendNotice(context, l10n.commitmentLinkedNotice);
      }
    } on ApiException catch (e) {
      if (context.mounted) {
        showSmartSpendNotice(
          context,
          e.message.isNotEmpty ? e.message : l10n.genericActionFailed,
        );
      }
    } on Object {
      if (context.mounted) {
        showSmartSpendNotice(context, l10n.genericActionFailed);
      }
    }
  }

  void _delete(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final container = ProviderScope.containerOf(context, listen: false);
    final api = ref.read(ledgerApiProvider);
    final navigator = Navigator.of(context);

    container.read(hiddenEntryIdsProvider.notifier).hide(entry.id);
    container.read(allEntriesProvider.notifier).hide(entry);
    unawaited(SmartSpendHaptics.impact());

    var undone = false;
    TransactionDetailScreen._goBack(context);
    if (!navigator.mounted) return;

    final recordCtx = recordScaffoldMessengerKey.currentContext;
    final noticeContext = (recordCtx != null && recordCtx.mounted)
        ? recordCtx
        : navigator.context;

    showSmartSpendNotice(
      noticeContext,
      l10n.entryDeleted,
      // The record tab's own messenger: looking it up from its key's context would find the outer one.
      messenger: recordScaffoldMessengerKey.currentState,
      undoLabel: l10n.undo,
      onUndo: () {
        undone = true;
        container.read(hiddenEntryIdsProvider.notifier).restore(entry.id);
        container.read(allEntriesProvider.notifier).restore(entry);
      },
    ).closed.then((_) async {
      if (undone) return;
      try {
        await api.delete(entry.id);
        container.read(hiddenEntryIdsProvider.notifier).restore(entry.id);
        invalidateLedgerContainer(container);
      } on Object {
        container.read(hiddenEntryIdsProvider.notifier).restore(entry.id);
        container.read(allEntriesProvider.notifier).restore(entry);
        final errRecordCtx = recordScaffoldMessengerKey.currentContext;
        final errContext = (errRecordCtx != null && errRecordCtx.mounted)
            ? errRecordCtx
            : (navigator.mounted ? navigator.context : null);
        if (errContext != null && errContext.mounted) {
          unawaited(SmartSpendHaptics.error());
          showSmartSpendNotice(
            errContext,
            l10n.deleteFailed,
            messenger: recordScaffoldMessengerKey.currentState,
          );
        }
      }
    });
  }

  void _openPerson(BuildContext context, ContactSummary contact) {
    showSmartSpendSheet<void>(
      context: context,
      builder: (_) => PersonTransactionsSheet.fromContact(contact),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final words = DateWords.of(context);
    final now = clock.now();
    final hidden = MoneyPrivacy.hiddenOf(context);
    final wallets = ref.watch(walletsProvider).value ?? const <Wallet>[];
    final contacts =
        ref.watch(contactsProvider).value ?? const <ContactSummary>[];

    final wallet = entry.walletId == null
        ? null
        : wallets.where((w) => w.id == entry.walletId).firstOrNull;
    final contact = entry.contactId == null
        ? null
        : contacts.where((c) => c.id == entry.contactId).firstOrNull;

    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final sub = entry.subCategory?.trim();
    final storedCategory = sub != null && sub.isNotEmpty && sub != 'عام'
        ? '${entry.category} · $sub'
        : entry.category;
    final categorySubtitle =
        entry.purposeLabels?.label(arabic: arabic, separator: ' · ') ??
        storedCategory;
    final dateText =
        '${words.day(entry.date, now: now)} · ${inlineName(words.clock(entry.date))}';
    final description = entry.description?.trim();
    final rawText = entry.rawText?.trim();
    final sourceInfo = _sourceInfo(l10n, entry.source);
    final receiptDetails = StoredReceiptDetails.fromMetadata(
      entry.parsedMetadata,
    );

    Widget iconTile = CategoryTile(category: entry.category);
    if (heroTag != null && SmartSpendMotion.enabledOf(context)) {
      iconTile = Hero(tag: (heroTag!, 'icon'), child: iconTile);
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        HeroFigure(
          label:
              '${_kindWord(l10n)} · ${inlineName(entry.titleFor(arabic: arabic))}',
          amount: entry.displayAmount,
          kind: entryKind(entry),
          story: dateText,
          wash: true,
          leading: iconTile,
          amountHeroTag: heroTag == null ? null : (heroTag!, 'amount'),
        ),
        const SizedBox(height: SmartSpendSpacing.md),
        if (entry.needsSameCheck) ...[
          _AskSamePayment(entry: entry, online: online),
          const SizedBox(height: SmartSpendSpacing.md),
        ],
        if (entry.needsOwnPair) ...[
          _AskOwnPair(entry: entry, online: online),
          const SizedBox(height: SmartSpendSpacing.md),
        ],
        if (entry.needsWallet) ...[
          _PickWallet(entry: entry, online: online),
          const SizedBox(height: SmartSpendSpacing.md),
        ],
        if (entry.needsAtmChoice) ...[
          _AskAtmCash(online: online),
          const SizedBox(height: SmartSpendSpacing.md),
        ],
        if (entry.needsPurpose) ...[
          _PickPurpose(entry: entry, online: online),
          const SizedBox(height: SmartSpendSpacing.md),
        ],
        GroupedSection(
          title: l10n.transactionDetailsSection,
          children: [
            if ((entry.bundleFee ?? 0) > 0) ...[
              GroupedRow(
                icon: Icons.payments_outlined,
                title: l10n.capturePrincipalLabel,
                value: AmountText(entry.amount.abs()),
              ),
              GroupedRow(
                icon: Icons.receipt_long_outlined,
                title: l10n.captureFeeLabel,
                value: AmountText(entry.bundleFee!),
              ),
            ],
            GroupedRow(
              icon: categoryIcon(entry.category),
              tint: categoryColor(context, entry.category),
              title: l10n.transactionCategoryLabel,
              subtitle: inlineName(categorySubtitle),
            ),
            GroupedRow(
              icon: Icons.schedule_rounded,
              title: l10n.transactionDateLabel,
              subtitle: dateText,
            ),
            if (entry.walletId != null)
              GroupedRow(
                icon: wallet?.kind.icon ?? Icons.account_balance_wallet_rounded,
                tint: wallet == null
                    ? colors.mutedForeground
                    : walletKindColor(context, wallet.kind),
                title: l10n.transactionWalletLabel,
                subtitle: wallet == null
                    ? l10n.transactionWalletUnknown
                    : inlineName(wallet.name),
                onTap: wallet == null
                    ? null
                    : () => context.push(
                        WalletDetailScreen.pathFor(entry.walletId!),
                      ),
              ),
            if (entry.contactId != null)
              GroupedRow(
                icon: Icons.person_rounded,
                title: l10n.transactionPersonLabel,
                subtitle: contact == null
                    ? l10n.transactionPersonUnknown
                    : [
                        inlineName(contact.name),
                        if (contact.relation != null &&
                            contact.relation!.trim().isNotEmpty)
                          contact.relation!.trim(),
                      ].join(' · '),
                onTap: contact == null
                    ? null
                    : () => _openPerson(context, contact),
              ),
            if (description != null && description.isNotEmpty)
              GroupedRow(
                icon: Icons.notes_rounded,
                title: l10n.transactionNoteLabel,
                subtitle: inlineName(
                  hidden ? maskDigits(description) : description,
                ),
              ),
            if (sourceInfo != null)
              GroupedRow(
                icon: sourceInfo.$1,
                title: l10n.transactionSourceLabel,
                subtitle: sourceInfo.$2,
              ),
            // A family member's or a work card on this phone: its messages are ignored (decision 0084).
            if (entry.source == 'sms' && online)
              GroupedRow(
                key: const ValueKey('transaction-not-mine'),
                icon: Icons.visibility_off_outlined,
                title: l10n.transactionNotMine,
                subtitle: l10n.transactionNotMineBody,
                trailing: const SizedBox.shrink(),
                onTap: () => _notMine(context, ref, entry),
              ),
            // A hand-entered transaction has no sentence: its stored text is one the app made up from its fields.
            if (rawText != null &&
                rawText.isNotEmpty &&
                entry.source != 'manual')
              GroupedRow(
                icon: Icons.format_quote_rounded,
                title: l10n.transactionSentenceLabel,
                subtitle: '«${hidden ? maskDigits(rawText) : rawText}»',
              ),
          ],
        ),
        if (receiptDetails != null &&
            (receiptDetails.items.isNotEmpty ||
                receiptDetails.tax > 0 ||
                receiptDetails.serviceCharge > 0 ||
                receiptDetails.discount > 0)) ...[
          const SizedBox(height: SmartSpendSpacing.md),
          GroupedSection(
            title: l10n.receiptDetailsSection,
            children: [
              for (final item in receiptDetails.items)
                GroupedRow(
                  icon: Icons.receipt_long_outlined,
                  title: item.quantity != null && item.quantity != 1
                      ? '${inlineName(item.name)} × ${item.quantity}'
                      : inlineName(item.name),
                  value: AmountText(item.rawAmount),
                ),
              if (receiptDetails.subtotal != null &&
                  receiptDetails.subtotal! > 0 &&
                  receiptDetails.subtotal != receiptDetails.receiptTotal)
                GroupedRow(
                  icon: Icons.summarize_outlined,
                  title: l10n.receiptSubtotalLabel,
                  value: AmountText(receiptDetails.subtotal!),
                ),
              if (receiptDetails.serviceCharge > 0)
                GroupedRow(
                  icon: Icons.room_service_outlined,
                  title: l10n.receiptServiceLabel,
                  value: AmountText(receiptDetails.serviceCharge),
                ),
              if (receiptDetails.tax > 0)
                GroupedRow(
                  icon: Icons.percent_rounded,
                  title: l10n.receiptTaxLabel,
                  value: AmountText(receiptDetails.tax),
                ),
              if (receiptDetails.deliveryFee > 0)
                GroupedRow(
                  icon: Icons.local_shipping_outlined,
                  title: l10n.receiptDeliveryLabel,
                  value: AmountText(receiptDetails.deliveryFee),
                ),
              if (receiptDetails.discount > 0)
                GroupedRow(
                  icon: Icons.local_offer_outlined,
                  title: l10n.receiptDiscountLabel,
                  value: AmountText(receiptDetails.discount),
                ),
              if (receiptDetails.receiptTotal > 0 &&
                  receiptDetails.mode != 'single')
                GroupedRow(
                  icon: Icons.receipt_rounded,
                  title: l10n.receiptTotalLabel,
                  value: AmountText(receiptDetails.receiptTotal),
                ),
            ],
          ),
        ],
        if (!online) ...[
          const SizedBox(height: SmartSpendSpacing.lg),
          InlineMessage(l10n.transactionEditOffline, tone: MessageTone.warning),
        ],
        GroupedSection(
          children: [
            GroupedRow(
              icon: Icons.edit_rounded,
              title: l10n.transactionEditAction,
              subtitle: online ? null : l10n.transactionEditOffline,
              tint: online ? colors.accent : colors.mutedForeground,
              trailing: const SizedBox.shrink(),
              onTap: online ? () => _edit(context) : null,
            ),
            GroupedRow(
              icon: Icons.event_repeat_rounded,
              title: l10n.commitmentLinkAction,
              subtitle: online ? null : l10n.transactionEditOffline,
              tint: online ? colors.accent : colors.mutedForeground,
              trailing: const SizedBox.shrink(),
              onTap: online ? () => _linkCommitment(context, ref) : null,
            ),
            if (!entry.incoming && !entry.excludedFromTotals)
              GroupedRow(
                icon: Icons.add_alarm_rounded,
                title: l10n.transactionMakeCommitment,
                subtitle: online ? null : l10n.transactionEditOffline,
                tint: online ? colors.accent : colors.mutedForeground,
                trailing: const SizedBox.shrink(),
                onTap: online
                    ? () => context.push(
                        AddCommitmentScreen.path,
                        extra: CommitmentPrefill(
                          title: entry.titleFor(arabic: arabic),
                          amount: entry.displayAmount,
                          day:
                              '${entry.date.year}-${entry.date.month.toString().padLeft(2, '0')}-${entry.date.day.toString().padLeft(2, '0')}',
                          originExpenseId: entry.id,
                        ),
                      )
                    : null,
              ),
            GroupedRow(
              icon: Icons.delete_outline_rounded,
              title: l10n.transactionDeleteAction,
              subtitle: online ? null : l10n.transactionDeleteOffline,
              tint: online ? null : colors.mutedForeground,
              destructive: online,
              trailing: online ? null : const SizedBox.shrink(),
              onTap: online ? () => _delete(context, ref) : null,
            ),
          ],
        ),
      ],
    );
  }
}

class _Scrolling extends StatelessWidget {
  const _Scrolling({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) => ListView(
    physics: const AlwaysScrollableScrollPhysics(),
    padding: const EdgeInsets.fromLTRB(
      SmartSpendSpacing.screen,
      SmartSpendSpacing.sm,
      SmartSpendSpacing.screen,
      SmartSpendSpacing.xxl,
    ),
    children: children,
  );
}

class _Loading extends StatelessWidget {
  const _Loading();

  @override
  Widget build(BuildContext context) => const _Scrolling(
    children: [
      Skeleton(height: 152, radius: SmartSpendRadii.lg),
      SizedBox(height: SmartSpendSpacing.lg),
      Skeleton(height: 260, radius: SmartSpendRadii.lg),
      SizedBox(height: SmartSpendSpacing.lg),
      Skeleton(height: 120, radius: SmartSpendRadii.lg),
    ],
  );
}

/// A captured payment saved without knowing what it was for: its category is picked here, in the transaction itself,
/// and saved with the tap. The mark goes away once it has one; nothing ever opens on its own.
class _PickPurpose extends ConsumerStatefulWidget {
  const _PickPurpose({required this.entry, required this.online});

  final LedgerEntry entry;
  final bool online;

  @override
  ConsumerState<_PickPurpose> createState() => _PickPurposeState();
}

class _PickPurposeState extends ConsumerState<_PickPurpose> {
  SpendingPurpose? _picked;
  bool _saving = false;

  Future<void> _save(SpendingPurpose purpose) async {
    final l10n = AppLocalizations.of(context);
    setState(() {
      _picked = purpose;
      _saving = true;
    });
    try {
      await ref
          .read(ledgerApiProvider)
          .update(id: widget.entry.id, purpose: purpose);
      refreshLedger(ref);
      if (mounted) showSmartSpendNotice(context, l10n.purposeSaved);
    } on Object {
      if (mounted) {
        setState(() => _picked = null);
        showSmartSpendNotice(context, l10n.editFailed);
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final catalog =
        ref.watch(taxonomyCatalogProvider).value ?? const <TaxonomyPurpose>[];
    if (catalog.isEmpty) return const SizedBox.shrink();
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              l10n.transactionPickPurpose,
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            PurposePicker(
              catalog: catalog,
              incoming: widget.entry.incoming,
              refund: widget.entry.isRefund,
              selected: _picked,
              waitForSub: true,
              enabled: widget.online && !_saving,
              onChanged: _save,
            ),
          ],
        ),
      ),
    );
  }
}

/// A captured payment whose wallet could not be told (two cards with the same last digits, or a wallet whose messages
/// carry none): the person picks it once, and that wallet learns the bank and digits for every later payment.
class _PickWallet extends ConsumerStatefulWidget {
  const _PickWallet({required this.entry, required this.online});

  final LedgerEntry entry;
  final bool online;

  @override
  ConsumerState<_PickWallet> createState() => _PickWalletState();
}

class _PickWalletState extends ConsumerState<_PickWallet> {
  int? _picked;
  bool _saving = false;

  Future<void> _save(Wallet wallet) async {
    final l10n = AppLocalizations.of(context);
    setState(() {
      _picked = wallet.id;
      _saving = true;
    });
    try {
      await ref
          .read(ledgerApiProvider)
          .update(id: widget.entry.id, walletId: wallet.id);
      refreshLedger(ref);
      ref.invalidate(walletsProvider);
      if (mounted) {
        showSmartSpendNotice(
          context,
          l10n.transactionWalletLearned(inlineName(wallet.name)),
        );
      }
    } on Object {
      if (mounted) {
        setState(() => _picked = null);
        showSmartSpendNotice(context, l10n.editFailed);
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    // Cash kept by hand is never a bank message's account (decision 0069).
    final wallets = (ref.watch(walletsProvider).value ?? const <Wallet>[])
        .where((wallet) => !wallet.isHandCash)
        .toList();
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              l10n.transactionPickWallet,
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            Wrap(
              spacing: SmartSpendSpacing.sm,
              runSpacing: SmartSpendSpacing.xs,
              children: [
                for (final wallet in wallets)
                  ChoiceChip(
                    label: Text(inlineName(wallet.name)),
                    selected: _picked == wallet.id,
                    onSelected: widget.online && !_saving
                        ? (_) => _save(wallet)
                        : null,
                  ),
                // Not one of them: a new account, then it is one tap here.
                ActionChip(
                  key: const ValueKey('pick-wallet-new'),
                  avatar: const Icon(Icons.add_rounded),
                  label: Text(l10n.transactionNewAccount),
                  onPressed: widget.online && !_saving
                      ? () => showWalletForm(context)
                      : null,
                ),
                // Not the person's at all: a family member's or a work card (decision 0084).
                ActionChip(
                  key: const ValueKey('pick-wallet-not-mine'),
                  avatar: const Icon(Icons.visibility_off_outlined),
                  label: Text(l10n.transactionNotMyAccount),
                  onPressed: widget.online && !_saving
                      ? () => _notMine(context, ref, widget.entry)
                      : null,
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// «الكارت ده مش بتاعي» (decision 0084): the card this bank message came from is ignored from today, and what it
/// recorded goes or stays, as the person answers once. When this transaction went with it, the screen closes.
Future<void> _notMine(
  BuildContext context,
  WidgetRef ref,
  LedgerEntry entry,
) async {
  final l10n = AppLocalizations.of(context);
  final result = await showNotMineSheet(context, NotMineTarget.entry(entry.id));
  if (result == null || !context.mounted) return;
  showSmartSpendNotice(context, notMineNotice(l10n, result));
  refreshLedger(ref);
  if (result.removed > 0 && context.canPop()) context.pop();
}

/// The first withdrawal from a machine (decision 0069): whether withdrawals raise the person's cash, asked once.
class _AskAtmCash extends ConsumerStatefulWidget {
  const _AskAtmCash({required this.online});

  final bool online;

  @override
  ConsumerState<_AskAtmCash> createState() => _AskAtmCashState();
}

class _AskAtmCashState extends ConsumerState<_AskAtmCash> {
  bool _saving = false;

  Future<void> _answer(bool on) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _saving = true);
    try {
      await ref.read(ledgerApiProvider).answerAtmCash(on: on);
      refreshLedger(ref);
      ref.invalidate(walletsProvider);
      if (mounted) {
        showSmartSpendNotice(
          context,
          on ? l10n.transactionAtmCashYesDone : l10n.transactionAtmCashNoDone,
        );
      }
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.editFailed);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final enabled = widget.online && !_saving;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(l10n.transactionAtmCashQuestion, style: textTheme.titleMedium),
            const SizedBox(height: SmartSpendSpacing.xs),
            Text(
              l10n.transactionAtmCashBody,
              style: textTheme.bodySmall?.copyWith(
                color: context.smartSpendColors.mutedForeground,
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.md),
            SmartSpendButton(
              label: l10n.transactionAtmCashYes,
              busy: _saving,
              onPressed: enabled ? () => _answer(true) : null,
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            SmartSpendButton(
              label: l10n.transactionAtmCashNo,
              variant: ButtonVariant.secondary,
              onPressed: enabled ? () => _answer(false) : null,
            ),
          ],
        ),
      ),
    );
  }
}

/// Two legs of one move between the person's own accounts at two banks (decision 0063): asked once here, never in a
/// popup. "Yes" leaves both out of spending and income and remembers the name on them as the person's own.
class _AskOwnPair extends ConsumerStatefulWidget {
  const _AskOwnPair({required this.entry, required this.online});

  final LedgerEntry entry;
  final bool online;

  @override
  ConsumerState<_AskOwnPair> createState() => _AskOwnPairState();
}

class _AskOwnPairState extends ConsumerState<_AskOwnPair> {
  bool _saving = false;

  Future<void> _answer(bool own) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _saving = true);
    try {
      await ref
          .read(ledgerApiProvider)
          .answerOwnPair(widget.entry.id, own: own);
      refreshLedger(ref);
      if (mounted) {
        showSmartSpendNotice(
          context,
          own ? l10n.transactionOwnPairYesDone : l10n.transactionOwnPairNoDone,
        );
      }
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.editFailed);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final enabled = widget.online && !_saving;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(l10n.transactionOwnPairQuestion, style: textTheme.titleMedium),
            const SizedBox(height: SmartSpendSpacing.xs),
            Text(
              l10n.transactionOwnPairBody,
              style: textTheme.bodySmall?.copyWith(
                color: context.smartSpendColors.mutedForeground,
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.md),
            SmartSpendButton(
              label: l10n.transactionOwnPairYes,
              busy: _saving,
              onPressed: enabled ? () => _answer(true) : null,
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            SmartSpendButton(
              label: l10n.transactionOwnPairNo,
              variant: ButtonVariant.secondary,
              onPressed: enabled ? () => _answer(false) : null,
            ),
          ],
        ),
      ),
    );
  }
}

/// The bank's message of a payment the person had typed (decision 0064): asked once, here. "Yes" keeps one row, the
/// bank's, with the category, person and commitment the typed one had; the screen then shows that row.
class _AskSamePayment extends ConsumerStatefulWidget {
  const _AskSamePayment({required this.entry, required this.online});

  final LedgerEntry entry;
  final bool online;

  @override
  ConsumerState<_AskSamePayment> createState() => _AskSamePaymentState();
}

class _AskSamePaymentState extends ConsumerState<_AskSamePayment> {
  bool _saving = false;

  Future<void> _answer(bool same) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _saving = true);
    try {
      await ref
          .read(ledgerApiProvider)
          .answerSamePayment(widget.entry.id, same: same);
      refreshLedger(ref);
      if (!mounted) return;
      showSmartSpendNotice(
        context,
        same ? l10n.transactionSameYesDone : l10n.transactionSameNoDone,
      );
      // The typed row may be the one that went away: leave its screen.
      if (same && widget.entry.source != 'sms' && context.canPop()) {
        context.pop();
      }
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.editFailed);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final enabled = widget.online && !_saving;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(l10n.transactionSameQuestion, style: textTheme.titleMedium),
            const SizedBox(height: SmartSpendSpacing.xs),
            Text(
              l10n.transactionSameBody,
              style: textTheme.bodySmall?.copyWith(
                color: context.smartSpendColors.mutedForeground,
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.md),
            SmartSpendButton(
              label: l10n.transactionSameYes,
              busy: _saving,
              onPressed: enabled ? () => _answer(true) : null,
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            SmartSpendButton(
              label: l10n.transactionSameNo,
              variant: ButtonVariant.secondary,
              onPressed: enabled ? () => _answer(false) : null,
            ),
          ],
        ),
      ),
    );
  }
}
