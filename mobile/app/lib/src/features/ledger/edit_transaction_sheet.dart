import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/cairo_time.dart';
import '../../l10n/app_localizations.dart';
import '../commitments/commitment_api.dart';
import '../wallets/wallet_models.dart';
import '../wallets/wallet_providers.dart';
import 'category_names.dart';
import 'ledger_models.dart';
import 'ledger_providers.dart';
import 'purpose_picker.dart';
import 'taxonomy_catalog.dart';

/// Opens the sheet that edits [entry] (REC-07 in .agents/mobile-program/features.json). Returns the adjusted linked
/// commitments when saved on the server (empty when none were affected), or null when cancelled.
Future<List<AdjustedCommitment>?> showEditTransactionSheet(
  BuildContext context, {
  required LedgerEntry entry,
}) async {
  final adjusted = await showSmartSpendSheet<List<AdjustedCommitment>>(
    context: context,
    // The person opened the sheet to edit the amount: numbers show even while privacy mode hides amounts elsewhere.
    builder: (_) =>
        MoneyPrivacy(hidden: false, child: _EditTransactionSheet(entry: entry)),
  );
  if (adjusted != null && adjusted.isNotEmpty && context.mounted) {
    showSmartSpendNotice(
      context,
      _adjustedCommitmentsNotice(context, adjusted),
    );
  }
  return adjusted;
}

String _adjustedCommitmentsNotice(
  BuildContext context,
  List<AdjustedCommitment> adjusted,
) {
  final l10n = AppLocalizations.of(context);
  final first = adjusted.first;
  final amountText = moneyText(context, first.amount);
  if (adjusted.length == 1) {
    return first.amount > 0
        ? l10n.editCommitmentTrimmed(first.title, amountText)
        : l10n.editCommitmentUnlinked(first.title);
  }
  return l10n.editCommitmentsAdjusted(adjusted.length, first.title, amountText);
}

class _EditTransactionSheet extends ConsumerStatefulWidget {
  const _EditTransactionSheet({required this.entry});

  final LedgerEntry entry;

  @override
  ConsumerState<_EditTransactionSheet> createState() =>
      _EditTransactionSheetState();
}

/// Edits a saved transaction. What it was for is one choice, the purpose (`PurposePicker`), with the way the money
/// moved beside it; the server derives the kind from both (`kindForPurpose`), so there is no separate "type" to get
/// wrong. A row filed before purposes keeps its old name until the person picks one.
class _EditTransactionSheetState extends ConsumerState<_EditTransactionSheet> {
  late bool _incoming;

  /// Money that came in is money back from a purchase: its spending purpose is offered.
  late bool _refund;
  late final TextEditingController _amountController;
  late final TextEditingController _feeController;
  late final TextEditingController _noteController;
  final FocusNode _amountFocusNode = FocusNode();
  final FocusNode _feeFocusNode = FocusNode();
  SpendingPurpose? _purpose;

  /// One of the person's own spending categories, picked instead of a purpose.
  String? _custom;
  late DateTime _date;
  int? _walletId;
  int? _contactId;
  String? _amountError;
  String? _feeError;
  String? _serverError;
  bool _saving = false;
  bool _dateChanged = false;

  late final bool _initialIncoming;
  late final SpendingPurpose? _initialPurpose;
  late final String _initialAmount;
  late final String _initialNote;
  late final int? _initialWalletId;
  late final int? _initialContactId;

  @override
  void initState() {
    super.initState();
    final entry = widget.entry;
    _incoming = entry.incoming;
    _purpose = entry.purpose;
    _refund = entry.isRefund;
    final absAmount = entry.amount.abs();
    final initialAmount = absAmount == absAmount.truncateToDouble()
        ? absAmount.toInt().toString()
        : absAmount.toString();
    _amountController = TextEditingController(text: initialAmount);
    _feeController = TextEditingController(
      text: (entry.bundleFee ?? 0).toString(),
    );
    _noteController = TextEditingController(text: entry.description ?? '');
    _date = cairoNow(entry.date);
    _walletId = entry.walletId;
    _contactId = entry.contactId;

    _initialIncoming = _incoming;
    _initialPurpose = _purpose;
    _initialAmount = initialAmount;
    _initialNote = (entry.description ?? '').trim();
    _initialWalletId = entry.walletId;
    _initialContactId = entry.contactId;

    _amountController.addListener(_onFieldChanged);
    _feeController.addListener(_onFieldChanged);
    _noteController.addListener(_onFieldChanged);
  }

  void _onFieldChanged() {
    if (mounted) setState(() {});
  }

  bool get _isDirty =>
      (widget.entry.bundleTotal != null &&
          parseAmount(_feeController.text, signed: true) !=
              (widget.entry.bundleFee ?? 0)) ||
      _incoming != _initialIncoming ||
      _amountController.text.trim() != _initialAmount ||
      _noteController.text.trim() != _initialNote ||
      _purpose != _initialPurpose ||
      _custom != null ||
      _dateChanged ||
      _walletId != _initialWalletId ||
      _contactId != _initialContactId;

  Future<bool> _confirmDiscard(BuildContext context) async {
    final l10n = AppLocalizations.of(context);
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(l10n.discardChangesTitle),
        content: Text(l10n.discardChangesBody),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(l10n.discardChangesCancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(l10n.discardChangesConfirm),
          ),
        ],
      ),
    );
    return confirmed ?? false;
  }

  @override
  void dispose() {
    _amountController.removeListener(_onFieldChanged);
    _feeController.removeListener(_onFieldChanged);
    _noteController.removeListener(_onFieldChanged);
    _amountController.dispose();
    _feeController.dispose();
    _noteController.dispose();
    _amountFocusNode.dispose();
    _feeFocusNode.dispose();
    super.dispose();
  }

  void _setIncoming(bool incoming, List<TaxonomyPurpose> catalog) {
    if (_incoming == incoming) return;
    setState(() {
      _incoming = incoming;
      _serverError = null;
      // An income purpose cannot describe money that went out; a spending purpose fits both (money back is a
      // refund), and the movements fit both.
      final group = catalog
          .where((item) => item.id == _purpose?.category)
          .firstOrNull
          ?.group;
      if (!incoming && group == 'income') _purpose = null;
      if (incoming && group == 'spending') _refund = true;
      if (incoming) _custom = null;
    });
  }

  Future<void> _pickDate() async {
    final now = clock.now();
    final first = DateTime(2020);
    final last = DateTime(now.year + 1, 12, 31);
    final initial = _date.isBefore(first)
        ? first
        : (_date.isAfter(last) ? last : _date);
    final picked = await showSmartSpendDatePicker(
      context: context,
      doneLabel: AppLocalizations.of(context).keyboardDone,
      initialDate: initial,
      firstDate: first,
      lastDate: last,
    );
    if (picked == null || !mounted) return;
    setState(() {
      _date = DateTime(
        picked.year,
        picked.month,
        picked.day,
        _date.hour,
        _date.minute,
        _date.second,
      );
      _dateChanged = true;
      _serverError = null;
    });
  }

  Future<void> _save() async {
    final l10n = AppLocalizations.of(context);
    final parsed = parseAmount(_amountController.text);
    final fee = widget.entry.bundleTotal == null
        ? null
        : parseAmount(_feeController.text, signed: true);
    if (widget.entry.bundleTotal != null &&
        (fee == null || fee < 0 || fee > 999999999)) {
      setState(() => _feeError = l10n.captureFeeInvalid);
      return;
    }
    if (parsed == null || parsed <= 0 || parsed > 999999999) {
      unawaited(SmartSpendHaptics.warning());
      setState(() {
        _amountError = l10n.editAmountInvalid;
        _serverError = null;
      });
      return;
    }

    setState(() {
      _saving = true;
      _amountError = null;
      _serverError = null;
    });

    try {
      final now = clock.now();
      final cairoToday = cairoNowDate(now);
      final isToday =
          _date.year == cairoToday.year &&
          _date.month == cairoToday.month &&
          _date.day == cairoToday.day;
      final dateIso = _dateChanged
          ? (isToday
                ? now.toUtc().toIso8601String()
                : DateTime.utc(
                    _date.year,
                    _date.month,
                    _date.day,
                    12,
                    0,
                    0,
                  ).toIso8601String())
          : null;
      final adjusted = await ref
          .read(ledgerApiProvider)
          .update(
            id: widget.entry.id,
            amount: parsed,
            linkedFeeAmount: fee,
            // The way the money moved, and what it was for: the server derives the kind from the two.
            direction: _incoming == _initialIncoming
                ? null
                : (_incoming ? 'incoming' : 'outgoing'),
            purpose: _custom != null
                ? null
                : _purpose != _initialPurpose || _incoming != _initialIncoming
                ? _purpose
                : null,
            // A row with no purpose yet, turned around: its type follows the direction.
            type:
                _custom == null &&
                    _purpose == null &&
                    _incoming != _initialIncoming
                ? (_incoming ? 'income' : 'expense')
                : null,
            movementKind:
                _custom != null &&
                    !const [
                      'spending',
                      'refund',
                    ].contains(widget.entry.financialKind)
                ? 'spending'
                : _custom == null &&
                      _purpose == null &&
                      _incoming != _initialIncoming
                ? (_incoming ? 'income' : 'spending')
                : null,
            category: _custom,
            subCategory: _custom == null ? null : 'عام',
            description: _noteController.text.trim(),
            date: dateIso,
            walletId: _walletId,
            contactId: _contactId,
          );
      unawaited(SmartSpendHaptics.success());
      refreshLedger(ref);
      if (adjusted.isNotEmpty) {
        refreshCommitments(ref);
      }
      if (mounted) Navigator.of(context).pop(adjusted);
    } on ApiException catch (error) {
      unawaited(SmartSpendHaptics.error());
      if (mounted) {
        setState(
          () => _serverError = error.message.isNotEmpty
              ? error.message
              : l10n.editFailed,
        );
      }
    } on ApiNetworkException catch (error) {
      ref.read(networkStatusProvider.notifier).unreachable();
      unawaited(SmartSpendHaptics.error());
      if (mounted) {
        setState(
          () => _serverError = error.message.isNotEmpty
              ? error.message
              : l10n.editFailed,
        );
      }
    } on Object {
      unawaited(SmartSpendHaptics.error());
      if (mounted) setState(() => _serverError = l10n.editFailed);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final words = DateWords.of(context);
    final online = ref.watch(networkStatusProvider);
    final customCategories =
        ref.watch(customCategoriesProvider).value ?? const <String>[];
    final wallets = ref.watch(walletsProvider).value ?? const <Wallet>[];
    final contacts =
        ref.watch(contactsProvider).value ?? const <ContactSummary>[];

    final catalog =
        ref.watch(taxonomyCatalogProvider).value ?? const <TaxonomyPurpose>[];
    final chosen = catalog
        .where((item) => item.id == _purpose?.category)
        .firstOrNull;
    final entry = widget.entry;
    final oldName = [
      context.categoryText(entry.category),
      if (entry.subCategory?.trim() case final String sub when sub.isNotEmpty)
        context.subCategoryText(entry.category, sub),
    ].join(' › ');

    final walletItems = <DropdownMenuItem<int?>>[
      DropdownMenuItem<int?>(
        value: null,
        child: Text(l10n.editWalletNone, overflow: TextOverflow.ellipsis),
      ),
      for (final wallet in wallets)
        DropdownMenuItem<int?>(
          value: wallet.id,
          child: Text(inlineName(wallet.name), overflow: TextOverflow.ellipsis),
        ),
      if (_walletId != null && !wallets.any((w) => w.id == _walletId))
        DropdownMenuItem<int?>(
          value: _walletId,
          child: Text(
            l10n.transactionWalletUnknown,
            overflow: TextOverflow.ellipsis,
          ),
        ),
    ];

    final contactItems = <DropdownMenuItem<int?>>[
      DropdownMenuItem<int?>(
        value: null,
        child: Text(l10n.editPersonNone, overflow: TextOverflow.ellipsis),
      ),
      for (final contact in contacts)
        DropdownMenuItem<int?>(
          value: contact.id,
          child: Text(
            inlineName(contact.name),
            overflow: TextOverflow.ellipsis,
          ),
        ),
      if (_contactId != null && !contacts.any((c) => c.id == _contactId))
        DropdownMenuItem<int?>(
          value: _contactId,
          child: Text(
            l10n.transactionPersonUnknown,
            overflow: TextOverflow.ellipsis,
          ),
        ),
    ];

    return PopScope(
      canPop: !_isDirty || _saving,
      onPopInvokedWithResult: (didPop, result) async {
        if (didPop) return;
        final discard = await _confirmDiscard(context);
        if (discard && context.mounted) {
          Navigator.of(context).pop();
        }
      },
      child: SmartSpendKeyboardAccessory(
        focusNodes: [_amountFocusNode, _feeFocusNode],
        doneLabel: l10n.keyboardDone,
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(
            SmartSpendSpacing.screen,
            0,
            SmartSpendSpacing.screen,
            SmartSpendSpacing.xl,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(l10n.editTransactionTitle, style: textTheme.titleLarge),
              const SizedBox(height: SmartSpendSpacing.xs),
              Text(
                l10n.editTransactionSubtitle,
                style: textTheme.bodySmall?.copyWith(
                  color: colors.mutedForeground,
                ),
              ),
              const SizedBox(height: SmartSpendSpacing.lg),
              SegmentedButton<bool>(
                segments: [
                  ButtonSegment(
                    value: false,
                    label: Text(l10n.editDirectionOut),
                  ),
                  ButtonSegment(value: true, label: Text(l10n.editDirectionIn)),
                ],
                selected: {_incoming},
                showSelectedIcon: false,
                onSelectionChanged: _saving
                    ? null
                    : (value) => _setIncoming(value.first, catalog),
              ),
              const SizedBox(height: SmartSpendSpacing.md),
              TextField(
                controller: _amountController,
                focusNode: _amountFocusNode,
                enabled: !_saving,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                textDirection: TextDirection.ltr,
                onChanged: (_) {
                  if (_amountError != null || _serverError != null) {
                    setState(() {
                      _amountError = null;
                      _serverError = null;
                    });
                  }
                },
                decoration: InputDecoration(
                  labelText: widget.entry.bundleTotal == null
                      ? l10n.editAmountLabel
                      : l10n.capturePrincipalLabel,
                  errorText: _amountError,
                ),
              ),
              const SizedBox(height: SmartSpendSpacing.md),
              if (widget.entry.bundleTotal != null) ...[
                TextField(
                  controller: _feeController,
                  focusNode: _feeFocusNode,
                  enabled: !_saving,
                  textDirection: TextDirection.ltr,
                  onChanged: (_) {
                    if (_feeError != null) setState(() => _feeError = null);
                  },
                  keyboardType: const TextInputType.numberWithOptions(
                    decimal: true,
                  ),
                  decoration: InputDecoration(
                    labelText: l10n.captureFeeLabel,
                    errorText: _feeError,
                  ),
                ),
                const SizedBox(height: SmartSpendSpacing.md),
              ],
              if (_purpose == null && _custom == null && oldName.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(bottom: SmartSpendSpacing.sm),
                  child: Text(
                    l10n.editCurrentFiling(oldName),
                    style: textTheme.bodySmall?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
                ),
              if (_incoming)
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(l10n.editRefundSwitch),
                  value: _refund,
                  onChanged: _saving
                      ? null
                      : (value) => setState(() {
                          _refund = value;
                          _serverError = null;
                          final group = catalog
                              .where((item) => item.id == _purpose?.category)
                              .firstOrNull
                              ?.group;
                          // The grid now holds the other kind of purpose: a choice from the old grid is let go.
                          if ((group == 'spending') != value) _purpose = null;
                        }),
                ),
              if (catalog.isEmpty)
                InlineMessage(
                  l10n.editPurposesUnavailable,
                  tone: MessageTone.warning,
                )
              else
                PurposePicker(
                  catalog: catalog,
                  incoming: _incoming,
                  refund: _refund,
                  selected: _custom == null ? _purpose : null,
                  enabled: !_saving,
                  customCategories: customCategories,
                  selectedCustom: _custom,
                  onCustom: (name) => setState(() {
                    _custom = name;
                    _serverError = null;
                  }),
                  onChanged: (purpose) => setState(() {
                    _purpose = purpose;
                    _custom = null;
                    _serverError = null;
                  }),
                ),
              if (_incoming && chosen?.group == 'spending' && _custom == null)
                Padding(
                  padding: const EdgeInsets.only(top: SmartSpendSpacing.xs),
                  child: Text(
                    l10n.editRefundHint(context.categoryText(chosen!.name)),
                    style: textTheme.bodySmall?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
                ),
              const SizedBox(height: SmartSpendSpacing.md),
              InkWell(
                onTap: _saving ? null : _pickDate,
                borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                child: InputDecorator(
                  decoration: InputDecoration(labelText: l10n.editDateLabel),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          '${words.day(_date, now: cairoNow(clock.now()))} · ${inlineName(words.clock(_date))}',
                          style: textTheme.bodyLarge,
                        ),
                      ),
                      Icon(
                        Icons.calendar_today_rounded,
                        size: 18,
                        color: colors.mutedForeground,
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: SmartSpendSpacing.md),
              DropdownButtonFormField<int?>(
                key: ValueKey('wallet-$_walletId-${wallets.length}'),
                initialValue: _walletId,
                isExpanded: true,
                decoration: InputDecoration(labelText: l10n.editWalletLabel),
                items: walletItems,
                onChanged: _saving
                    ? null
                    : (value) => setState(() {
                        _walletId = value;
                        _serverError = null;
                      }),
              ),
              const SizedBox(height: SmartSpendSpacing.md),
              DropdownButtonFormField<int?>(
                key: ValueKey('contact-$_contactId-${contacts.length}'),
                initialValue: _contactId,
                isExpanded: true,
                decoration: InputDecoration(labelText: l10n.editPersonLabel),
                items: contactItems,
                onChanged: _saving
                    ? null
                    : (value) => setState(() {
                        _contactId = value;
                        _serverError = null;
                      }),
              ),
              const SizedBox(height: SmartSpendSpacing.md),
              TextField(
                controller: _noteController,
                enabled: !_saving,
                maxLines: 2,
                minLines: 1,
                maxLength: 2000,
                decoration: InputDecoration(labelText: l10n.editNoteLabel),
              ),
              if (!online) ...[
                const SizedBox(height: SmartSpendSpacing.sm),
                InlineMessage(
                  l10n.transactionEditOffline,
                  tone: MessageTone.warning,
                ),
              ],
              if (_serverError case final String error) ...[
                const SizedBox(height: SmartSpendSpacing.sm),
                InlineMessage(error),
              ],
              const SizedBox(height: SmartSpendSpacing.lg),
              SmartSpendButton(
                label: l10n.editSave,
                busy: _saving,
                onPressed: _saving || !online ? null : _save,
              ),
              const SizedBox(height: SmartSpendSpacing.sm),
              SmartSpendButton(
                label: l10n.editCancel,
                variant: ButtonVariant.quiet,
                onPressed: _saving
                    ? null
                    : () => Navigator.of(context).maybePop(),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
