import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../business/business_screen.dart';
import '../wallets/wallet_providers.dart';
import 'category_names.dart';
import 'category_style.dart';
import 'ledger_models.dart';
import 'ledger_providers.dart';
import 'offline/outbox.dart';
import 'taxonomy_catalog.dart';

/// Opens the sheet that records a transaction by hand (REC-12).
/// Returns true when the entry was saved or queued offline.
Future<bool> showManualRecordSheet(BuildContext context) async {
  final saved = await showSmartSpendSheet<bool>(
    context: context,
    builder: (_) => MoneyPrivacy(
      hidden: false,
      child: ManualRecordSheet(hostContext: context),
    ),
  );
  return saved ?? false;
}

/// The manual record sheet: custom Egyptian keypad, type switch, category & subcategory picker,
/// contact picker, date and wallet (REC-12).
class ManualRecordSheet extends ConsumerStatefulWidget {
  const ManualRecordSheet({super.key, this.hostContext});

  final BuildContext? hostContext;

  @override
  ConsumerState<ManualRecordSheet> createState() => _ManualRecordSheetState();
}

class _ManualRecordSheetState extends ConsumerState<ManualRecordSheet> {
  // 'expense', 'income', 'transfer', 'investment', 'refund'
  String _type = 'expense';
  // Direction for 'transfer' and 'investment' ('outgoing' or 'incoming').
  String _direction = 'outgoing';
  String _amountBuffer = '';
  late String _category;
  String? _subCategory;
  TaxonomyPurpose? _purposeCategory;
  String? _purposeSubId;
  late DateTime _date;

  /// Whether the person picked a day. Until then the server dates the entry when it is saved, at the real time in
  /// Cairo, instead of the phone's day at a made-up noon (mobile rule 8).
  bool _datePicked = false;
  int? _walletId;
  ContactSummary? _selectedContact;
  final TextEditingController _noteController = TextEditingController();
  final FocusNode _noteFocusNode = FocusNode();
  String? _error;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _category = 'أكل وشرب';
    _subCategory = 'عام';
    _date = clock.now();
    // Open on the server's own first purpose when its catalog is at hand, so what the sheet shows is what is saved
    // (the local list's «أكل وشرب / عام» is not in the server's catalog and used to be filed elsewhere).
    _adoptCatalogDefault(ref.read(taxonomyCatalogProvider).value);
    ref.listenManual(taxonomyCatalogProvider, (_, next) {
      if (mounted && !_categoryChosen) {
        setState(() => _adoptCatalogDefault(next.value));
      }
    });
    _noteController.addListener(_onFieldChanged);
    _noteFocusNode.addListener(_onFieldChanged);
  }

  void _onFieldChanged() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    _noteController.removeListener(_onFieldChanged);
    _noteFocusNode.removeListener(_onFieldChanged);
    _noteController.dispose();
    _noteFocusNode.dispose();
    super.dispose();
  }

  bool get _isDirty =>
      _amountBuffer.isNotEmpty ||
      _noteController.text.trim().isNotEmpty ||
      _walletId != null ||
      _selectedContact != null;

  String get _ledgerType => _type == 'refund' ? 'expense' : _type;

  void _onDigit(String digit) {
    if (_saving) return;
    unawaited(SmartSpendHaptics.selection());
    setState(() {
      _error = null;
      if (_amountBuffer.contains('.') &&
          _amountBuffer.split('.')[1].length >= 2) {
        return; // Max 2 decimal digits
      }
      if (_amountBuffer == '0' && digit != '0') {
        _amountBuffer = digit;
      } else if (_amountBuffer.length < 9) {
        _amountBuffer += digit;
      }
    });
  }

  void _onDecimal() {
    if (_saving) return;
    unawaited(SmartSpendHaptics.selection());
    setState(() {
      _error = null;
      if (_amountBuffer.isEmpty) {
        _amountBuffer = '0.';
      } else if (!_amountBuffer.contains('.')) {
        _amountBuffer += '.';
      }
    });
  }

  void _onDelete() {
    if (_saving || _amountBuffer.isEmpty) return;
    unawaited(SmartSpendHaptics.selection());
    setState(() {
      _error = null;
      _amountBuffer = _amountBuffer.substring(0, _amountBuffer.length - 1);
    });
  }

  void _onClear() {
    if (_saving || _amountBuffer.isEmpty) return;
    unawaited(SmartSpendHaptics.warning());
    setState(() {
      _error = null;
      _amountBuffer = '';
    });
  }

  /// Whether the person picked a category themselves: the catalog default never overrides their choice.
  bool _categoryChosen = false;

  void _adoptCatalogDefault(List<TaxonomyPurpose>? catalog) {
    if (catalog == null || _categoryChosen) return;
    final purposes = purposesForType(catalog, _ledgerType);
    if (purposes.isEmpty) return;
    final first = purposes.first;
    _category = first.name;
    _purposeCategory = first;
    _purposeSubId = first.defaultSub.id;
    _subCategory = first.defaultSub.name;
  }

  void _setType(String newType) {
    if (_type == newType || _saving) return;
    unawaited(SmartSpendHaptics.selection());
    setState(() {
      _type = newType;
      _direction = 'outgoing';
      // Another type has other categories: the earlier pick does not carry over.
      _categoryChosen = false;
      final ledgerType = newType == 'refund' ? 'expense' : newType;
      final canonical = categoriesForType(ledgerType);
      _category = canonical.isNotEmpty ? canonical.first : 'أكل وشرب';
      _subCategory = defaultSubCategory(_category);
      _purposeCategory = null;
      _purposeSubId = null;
      _adoptCatalogDefault(ref.read(taxonomyCatalogProvider).value);
    });
  }

  Future<void> _pickCategory() async {
    if (_saving) return;
    final custom = ref.read(customCategoriesProvider).value ?? const <String>[];
    final ledgerType = _ledgerType;
    final catalog =
        ref.read(taxonomyCatalogProvider).value ?? const <TaxonomyPurpose>[];
    final purposes = {
      for (final purpose in purposesForType(catalog, ledgerType))
        purpose.name: purpose,
    };
    final available = <CategoryTaxonomy>[
      if (purposes.isEmpty)
        ...categoryTaxonomy.where((tax) => tax.type == ledgerType)
      else
        for (final purpose in purposes.values)
          CategoryTaxonomy(
            name: purpose.name,
            type: ledgerType,
            subcategories: [for (final sub in purpose.subs) sub.name],
          ),
      if (ledgerType == 'expense')
        for (final name in custom)
          if (!purposes.containsKey(name) &&
              !categoryTaxonomy.any((t) => t.name == name))
            CategoryTaxonomy(
              name: name,
              type: 'expense',
              subcategories: const ['عام'],
            ),
    ];
    if (available.isEmpty) return;

    final picked = await showSmartSpendSheet<String>(
      context: context,
      builder: (ctx) => _CategoryPickerSheet(
        categories: available,
        selected: _category,
        allowCustomCreation: ledgerType == 'expense',
      ),
    );

    if (picked != null && mounted) {
      unawaited(SmartSpendHaptics.selection());
      setState(() {
        _categoryChosen = true;
        _category = picked;
        _purposeCategory = purposes[picked];
        _purposeSubId = _purposeCategory?.defaultSub.id;
        _subCategory =
            _purposeCategory?.defaultSub.name ?? defaultSubCategory(picked);
      });
    }
  }

  List<String> get _subcategories =>
      _purposeCategory?.subs.map((sub) => sub.name).toList() ??
      subcategoriesForCategory(_category, current: _subCategory);

  Future<void> _pickSubCategory() async {
    if (_saving) return;
    final subs = _subcategories;
    if (subs.isEmpty) return;

    final picked = await showSmartSpendSheet<String>(
      context: context,
      scrollable: true,
      builder: (sheetContext) {
        final l10n = AppLocalizations.of(sheetContext);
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
              Text(
                l10n.manualRecordSubcategoryLabel,
                style: Theme.of(sheetContext).textTheme.titleLarge,
              ),
              const SizedBox(height: SmartSpendSpacing.sm),
              for (final sub in subs)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(sheetContext.subCategoryText(_category, sub)),
                  trailing: sub == _subCategory
                      ? Icon(Icons.check_rounded, color: colors.accent)
                      : null,
                  onTap: () => Navigator.of(sheetContext).pop(sub),
                ),
            ],
          ),
        );
      },
    );

    if (picked != null && mounted) {
      unawaited(SmartSpendHaptics.selection());
      setState(() {
        _subCategory = picked;
        _purposeSubId = _purposeCategory?.subs
            .where((sub) => sub.name == picked)
            .firstOrNull
            ?.id;
      });
    }
  }

  Future<void> _pickDate() async {
    if (_saving) return;
    final now = clock.now();
    final picked = await showSmartSpendDatePicker(
      context: context,
      doneLabel: AppLocalizations.of(context).keyboardDone,
      initialDate: _date,
      firstDate: DateTime(now.year - 2, 1, 1),
      lastDate: DateTime(now.year + 1, 12, 31),
    );
    if (picked != null && mounted) {
      unawaited(SmartSpendHaptics.selection());
      setState(() {
        _date = picked;
        _datePicked = true;
      });
    }
  }

  void _showNoticeOnRecordScaffold(String message) {
    final recordCtx = ref.read(recordMessengerKeyProvider).currentContext;
    final hostCtx = widget.hostContext;
    final targetContext = (recordCtx != null && recordCtx.mounted)
        ? recordCtx
        : (hostCtx != null && hostCtx.mounted ? hostCtx : context);
    if (targetContext.mounted) {
      // The record tab's own messenger: looking it up from its key's context would find the outer one.
      showSmartSpendNotice(
        targetContext,
        message,
        messenger: ref.read(recordMessengerKeyProvider).currentState,
      );
    }
  }

  Future<void> _save() async {
    final l10n = AppLocalizations.of(context);
    final amount = parseAmount(_amountBuffer);
    if (amount == null || amount <= 0) {
      unawaited(SmartSpendHaptics.warning());
      setState(() => _error = l10n.manualRecordAmountRequired);
      return;
    }
    if (_category.trim().isEmpty) {
      unawaited(SmartSpendHaptics.warning());
      setState(() => _error = l10n.manualRecordCategoryRequired);
      return;
    }

    setState(() {
      _saving = true;
      _error = null;
    });

    try {
      final outbox = ref.read(outboxProvider.notifier);
      final purposeCategory = _purposeCategory;
      final purposeSubId = _purposeSubId;
      final outcome = await outbox.submitManual(
        amount: amount.toDouble(),
        type: _ledgerType,
        category: _category,
        subCategory: _subCategory,
        purpose: purposeCategory != null && purposeSubId != null
            ? SpendingPurpose(category: purposeCategory.id, sub: purposeSubId)
            : null,
        description: _noteController.text.trim().isNotEmpty
            ? _noteController.text.trim()
            : null,
        direction: switch (_type) {
          'refund' => 'incoming',
          'transfer' || 'investment' => _direction,
          _ => null,
        },
        contactId: _selectedContact?.id,
        personName: _selectedContact?.name,
        personRelationship: _selectedContact?.relation,
        date: _datePicked ? _date : null,
        walletId: _walletId,
      );

      if (!mounted) return;

      switch (outcome) {
        case SubmitSaved():
          unawaited(SmartSpendHaptics.success());
          Navigator.of(context).pop(true);
          _showNoticeOnRecordScaffold(l10n.manualRecordSavedNotice);
        case SubmitQueued(:final message):
          unawaited(SmartSpendHaptics.success());
          Navigator.of(context).pop(true);
          _showNoticeOnRecordScaffold(message ?? l10n.manualRecordQueuedNotice);
        case SubmitFailed(:final message, :final kept):
          unawaited(SmartSpendHaptics.warning());
          if (kept) {
            Navigator.of(context).pop(true);
            _showNoticeOnRecordScaffold(message);
          } else {
            setState(() {
              _saving = false;
              _error = message;
            });
          }
        default:
          unawaited(SmartSpendHaptics.success());
          Navigator.of(context).pop(true);
          _showNoticeOnRecordScaffold(l10n.manualRecordSavedNotice);
      }
    } on Object {
      // Never a raw exception on screen: the guide's message, and the sheet keeps what was typed.
      if (mounted) {
        unawaited(SmartSpendHaptics.warning());
        setState(() {
          _saving = false;
          _error = l10n.monWeCouldnTSaveIt;
        });
      }
    }
  }

  Future<bool> _confirmDiscard() async {
    final l10n = AppLocalizations.of(context);
    final discard = await showDialog<bool>(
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
    return discard ?? false;
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(taxonomyCatalogProvider);
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final walletsAsync = ref.watch(walletsProvider);
    final contacts =
        ref.watch(contactsProvider).value ?? const <ContactSummary>[];
    final subcategories = _subcategories;
    final hideCustomKeypad = _noteFocusNode.hasFocus;

    return PopScope(
      canPop: !_isDirty || _saving,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        final shouldDiscard = await _confirmDiscard();
        if (shouldDiscard && context.mounted) {
          Navigator.of(context).pop(false);
        }
      },
      child: Container(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.92,
        ),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Header title & close button
              Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: SmartSpendSpacing.lg,
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        l10n.manualRecordTitle,
                        style: Theme.of(context).textTheme.headlineSmall!,
                      ),
                    ),
                    IconButton(
                      icon: const Icon(Icons.close_rounded),
                      onPressed: () async {
                        if (!_isDirty || await _confirmDiscard()) {
                          if (context.mounted) Navigator.of(context).pop(false);
                        }
                      },
                    ),
                  ],
                ),
              ),

              const SizedBox(height: SmartSpendSpacing.xs),

              // In work mode, where this entry goes; money moved between people or accounts stays personal.
              if (_type != 'transfer')
                const Padding(
                  padding: EdgeInsets.fromLTRB(
                    SmartSpendSpacing.lg,
                    0,
                    SmartSpendSpacing.lg,
                    SmartSpendSpacing.xs,
                  ),
                  child: ActiveBusinessBanner(),
                ),

              // Type Toggle (Expense / Income / Transfer / Investment / Refund)
              Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: SmartSpendSpacing.lg,
                ),
                child: Container(
                  padding: const EdgeInsets.all(SmartSpendSpacing.xs),
                  decoration: BoxDecoration(
                    color: colors.surfaceRaised,
                    borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                  ),
                  // Wraps onto a second line on a small phone or at large text instead of hiding types off-screen.
                  child: Wrap(
                    alignment: WrapAlignment.center,
                    runSpacing: SmartSpendSpacing.xs,
                    children: [
                      _TypeTab(
                        label: l10n.manualRecordTypeExpense,
                        icon: Icons.arrow_upward_rounded,
                        selected: _type == 'expense',
                        color: colors.danger,
                        onTap: () => _setType('expense'),
                      ),
                      _TypeTab(
                        label: l10n.manualRecordTypeIncome,
                        icon: Icons.arrow_downward_rounded,
                        selected: _type == 'income',
                        color: colors.accent,
                        onTap: () => _setType('income'),
                      ),
                      _TypeTab(
                        label: l10n.manualRecordTypeTransfer,
                        icon: Icons.swap_horiz_rounded,
                        selected: _type == 'transfer',
                        color: colors.info,
                        onTap: () => _setType('transfer'),
                      ),
                      _TypeTab(
                        label: l10n.manualRecordTypeInvestment,
                        icon: Icons.trending_up_rounded,
                        selected: _type == 'investment',
                        color: colors.ai,
                        onTap: () => _setType('investment'),
                      ),
                      _TypeTab(
                        label: l10n.manualRecordTypeRefund,
                        icon: Icons.replay_rounded,
                        selected: _type == 'refund',
                        color: colors.accent,
                        onTap: () => _setType('refund'),
                      ),
                    ],
                  ),
                ),
              ),

              if (_type == 'transfer' || _type == 'investment') ...[
                const SizedBox(height: SmartSpendSpacing.xs),
                Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: SmartSpendSpacing.lg,
                  ),
                  child: SegmentedButton<String>(
                    segments: [
                      ButtonSegment(
                        value: 'outgoing',
                        label: Text(l10n.editDirectionOut),
                      ),
                      ButtonSegment(
                        value: 'incoming',
                        label: Text(l10n.editDirectionIn),
                      ),
                    ],
                    selected: {_direction},
                    showSelectedIcon: false,
                    onSelectionChanged: _saving
                        ? null
                        : (value) {
                            unawaited(SmartSpendHaptics.selection());
                            setState(() => _direction = value.first);
                          },
                  ),
                ),
              ],

              const SizedBox(height: SmartSpendSpacing.md),

              // Hero Amount Display
              Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: SmartSpendSpacing.lg,
                ),
                child: Center(
                  child: Text(
                    _amountBuffer.isEmpty
                        ? '${l10n.manualRecordAmountHint} ${MoneyLocale.of(context).symbol}'
                        : '$_amountBuffer ${MoneyLocale.of(context).symbol}',
                    style: Theme.of(context).textTheme.displayMedium!.copyWith(
                      color: _amountBuffer.isEmpty
                          ? colors.mutedForeground.withValues(alpha: 0.4)
                          : (_type == 'income' ||
                                _type == 'refund' ||
                                ((_type == 'transfer' ||
                                        _type == 'investment') &&
                                    _direction == 'incoming'))
                          ? colors.accent
                          : colors.foreground,
                    ),
                  ),
                ),
              ),

              if (_error != null) ...[
                const SizedBox(height: SmartSpendSpacing.xs),
                Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: SmartSpendSpacing.lg,
                  ),
                  child: Text(
                    _error!,
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.titleSmall!
                        .copyWith(color: colors.danger),
                  ),
                ),
              ],

              const SizedBox(height: SmartSpendSpacing.sm),

              // Details Row: Category Chip, Subcategory Chip, Date Chip, Wallet & Contact
              Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: SmartSpendSpacing.lg,
                ),
                child: SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(
                    children: [
                      // Category Chip
                      ActionChip(
                        avatar: Icon(
                          categoryIcon(_category),
                          size: 18,
                          color: categoryColor(context, _category),
                        ),
                        label: Text(context.categoryText(_category)),
                        onPressed: _pickCategory,
                        backgroundColor: colors.surface,
                        side: BorderSide(color: colors.border),
                      ),
                      if (subcategories.length > 1) ...[
                        const SizedBox(width: SmartSpendSpacing.sm),
                        ActionChip(
                          avatar: const Icon(
                            Icons.subdirectory_arrow_left_rounded,
                            size: 16,
                          ),
                          label: Text(
                            context.subCategoryText(
                              _category,
                              _subCategory ?? subcategories.first,
                            ),
                          ),
                          onPressed: _pickSubCategory,
                          backgroundColor: colors.surface,
                          side: BorderSide(color: colors.border),
                        ),
                      ],
                      const SizedBox(width: SmartSpendSpacing.sm),

                      // Date Chip
                      ActionChip(
                        avatar: const Icon(
                          Icons.calendar_today_rounded,
                          size: 16,
                        ),
                        label: Text(
                          DateWords.of(context).day(_date, now: clock.now()),
                        ),
                        onPressed: _pickDate,
                        backgroundColor: colors.surface,
                        side: BorderSide(color: colors.border),
                      ),
                      const SizedBox(width: SmartSpendSpacing.sm),

                      // Wallet Dropdown / Chip
                      walletsAsync.maybeWhen(
                        data: (wallets) => wallets.isEmpty
                            ? const SizedBox.shrink()
                            : DropdownButtonHideUnderline(
                                child: DropdownButton<int?>(
                                  value: _walletId,
                                  hint: Text(
                                    l10n.manualRecordNoWallet,
                                    style: Theme.of(context)
                                        .textTheme
                                        .bodyMedium!,
                                  ),
                                  icon: const Icon(
                                    Icons.account_balance_wallet_outlined,
                                    size: 16,
                                  ),
                                  items: [
                                    DropdownMenuItem<int?>(
                                      value: null,
                                      child: Text(l10n.manualRecordNoWallet),
                                    ),
                                    for (final w in wallets)
                                      DropdownMenuItem<int?>(
                                        value: w.id,
                                        child: Text(w.name),
                                      ),
                                  ],
                                  onChanged: (id) =>
                                      setState(() => _walletId = id),
                                ),
                              ),
                        orElse: () => const SizedBox.shrink(),
                      ),

                      if (contacts.isNotEmpty) ...[
                        const SizedBox(width: SmartSpendSpacing.sm),
                        DropdownButtonHideUnderline(
                          child: DropdownButton<int?>(
                            value: _selectedContact?.id,
                            hint: Text(
                              l10n.manualRecordContactLabel,
                              style: Theme.of(context).textTheme.bodyMedium!,
                            ),
                            icon: const Icon(
                              Icons.person_outline_rounded,
                              size: 16,
                            ),
                            items: [
                              DropdownMenuItem<int?>(
                                value: null,
                                child: Text(l10n.manualRecordContactLabel),
                              ),
                              for (final c in contacts)
                                DropdownMenuItem<int?>(
                                  value: c.id,
                                  child: Text(inlineName(c.name)),
                                ),
                            ],
                            onChanged: (id) {
                              setState(() {
                                _selectedContact = id == null
                                    ? null
                                    : contacts
                                          .where((c) => c.id == id)
                                          .firstOrNull;
                              });
                            },
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ),

              const SizedBox(height: SmartSpendSpacing.xs),

              // Optional Note Field
              Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: SmartSpendSpacing.lg,
                ),
                child: TextField(
                  controller: _noteController,
                  focusNode: _noteFocusNode,
                  maxLines: 1,
                  textInputAction: TextInputAction.done,
                  onSubmitted: (_) => _noteFocusNode.unfocus(),
                  decoration: InputDecoration(
                    hintText: l10n.manualRecordNoteHint,
                    isDense: true,
                    prefixIcon: const Icon(Icons.edit_note_rounded, size: 20),
                    suffixIcon: hideCustomKeypad
                        ? IconButton(
                            tooltip: l10n.keyboardDone,
                            icon: const Icon(Icons.dialpad_rounded, size: 20),
                            onPressed: () => _noteFocusNode.unfocus(),
                          )
                        : null,
                    contentPadding: const EdgeInsets.symmetric(
                      horizontal: SmartSpendSpacing.sm,
                      vertical: SmartSpendSpacing.xs,
                    ),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                    ),
                  ),
                ),
              ),

              const SizedBox(height: SmartSpendSpacing.sm),

              // Custom Egyptian Numeric Keypad (hidden while Note TextField is focused so OS keyboard never collides)
              if (!hideCustomKeypad) ...[
                Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: SmartSpendSpacing.lg,
                  ),
                  child: _EgyptianNumericKeypad(
                    onDigit: _onDigit,
                    onDecimal: _onDecimal,
                    onDelete: _onDelete,
                    onClear: _onClear,
                    deleteLabel: AppLocalizations.of(context).monClear,
                  ),
                ),
                const SizedBox(height: SmartSpendSpacing.sm),
              ],

              // Save CTA Button
              Padding(
                padding: const EdgeInsets.fromLTRB(
                  SmartSpendSpacing.lg,
                  0,
                  SmartSpendSpacing.lg,
                  SmartSpendSpacing.md,
                ),
                child: SmartSpendButton(
                  label: l10n.manualRecordSave,
                  onPressed: _saving ? null : _save,
                  busy: _saving,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _TypeTab extends StatelessWidget {
  const _TypeTab({
    required this.label,
    required this.icon,
    required this.selected,
    required this.color,
    required this.onTap,
  });

  final String label;
  final IconData icon;
  final bool selected;
  final Color color;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return GestureDetector(
      onTap: onTap,
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 180),
        padding: const EdgeInsets.symmetric(
          horizontal: SmartSpendSpacing.md,
          vertical: SmartSpendSpacing.sm,
        ),
        decoration: BoxDecoration(
          color: selected ? colors.surface : Colors.transparent,
          borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            // Large text needs the row's width for the word.
            if (MediaQuery.textScalerOf(context).scale(10) <= 15) ...[
              Icon(
                icon,
                size: 16,
                color: selected ? color : colors.mutedForeground,
              ),
              const SizedBox(width: SmartSpendSpacing.xs),
            ],
            Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style:
                  (selected
                          ? Theme.of(context).textTheme.titleSmall
                          : Theme.of(context).textTheme.bodyMedium)!
                      .copyWith(
                        color: selected
                            ? colors.foreground
                            : colors.mutedForeground,
                      ),
            ),
          ],
        ),
      ),
    );
  }
}

class _EgyptianNumericKeypad extends StatelessWidget {
  const _EgyptianNumericKeypad({
    required this.onDigit,
    required this.onDecimal,
    required this.onDelete,
    required this.onClear,
    required this.deleteLabel,
  });

  final ValueChanged<String> onDigit;
  final VoidCallback onDecimal;
  final VoidCallback onDelete;
  final VoidCallback onClear;
  final String deleteLabel;

  static const _keys = [
    ('1', '١'),
    ('2', '٢'),
    ('3', '٣'),
    ('4', '٤'),
    ('5', '٥'),
    ('6', '٦'),
    ('7', '٧'),
    ('8', '٨'),
    ('9', '٩'),
  ];

  @override
  Widget build(BuildContext context) {
    return Directionality(
      textDirection: TextDirection.ltr,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (var row = 0; row < 3; row++)
            Padding(
              padding: const EdgeInsets.only(bottom: SmartSpendSpacing.sm),
              child: Row(
                children: [
                  for (var col = 0; col < 3; col++) ...[
                    if (col > 0) const SizedBox(width: SmartSpendSpacing.sm),
                    Expanded(
                      child: _KeypadButton(
                        westernDigit: _keys[row * 3 + col].$1,
                        easternDigit: _keys[row * 3 + col].$2,
                        onTap: () => onDigit(_keys[row * 3 + col].$1),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          Row(
            children: [
              Expanded(
                child: _ActionKeyButton(label: '.', onTap: onDecimal),
              ),
              const SizedBox(width: SmartSpendSpacing.sm),
              Expanded(
                child: _KeypadButton(
                  westernDigit: '0',
                  easternDigit: '٠',
                  onTap: () => onDigit('0'),
                ),
              ),
              const SizedBox(width: SmartSpendSpacing.sm),
              Expanded(
                child: _DeleteKeyButton(
                  onTap: onDelete,
                  onLongPress: onClear,
                  semanticsLabel: deleteLabel,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _KeypadButton extends StatelessWidget {
  const _KeypadButton({
    required this.westernDigit,
    required this.easternDigit,
    required this.onTap,
  });

  final String westernDigit;
  final String easternDigit;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return Material(
      color: colors.surfaceRaised,
      borderRadius: BorderRadius.circular(SmartSpendRadii.md),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
        child: Container(
          height: 48,
          alignment: Alignment.center,
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              Text(
                westernDigit,
                style: Theme.of(context).textTheme.headlineSmall!,
              ),
              const SizedBox(width: SmartSpendSpacing.xs),
              Text(
                easternDigit,
                style: Theme.of(context).textTheme.bodyMedium!
                    .copyWith(color: colors.mutedForeground),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ActionKeyButton extends StatelessWidget {
  const _ActionKeyButton({required this.label, required this.onTap});

  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return Material(
      color: colors.surfaceRaised.withValues(alpha: 0.6),
      borderRadius: BorderRadius.circular(SmartSpendRadii.md),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
        child: Container(
          height: 48,
          alignment: Alignment.center,
          child: Text(
            label,
            style: Theme.of(context).textTheme.headlineMedium!,
          ),
        ),
      ),
    );
  }
}

class _DeleteKeyButton extends StatelessWidget {
  const _DeleteKeyButton({
    required this.onTap,
    required this.onLongPress,
    required this.semanticsLabel,
  });

  final VoidCallback onTap;
  final VoidCallback onLongPress;
  final String semanticsLabel;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return Semantics(
      label: semanticsLabel,
      button: true,
      child: Material(
        color: colors.surfaceRaised.withValues(alpha: 0.6),
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
        child: InkWell(
          onTap: onTap,
          onLongPress: onLongPress,
          borderRadius: BorderRadius.circular(SmartSpendRadii.md),
          child: Container(
            height: 48,
            alignment: Alignment.center,
            child: Icon(
              Icons.backspace_outlined,
              size: 20,
              color: colors.foreground,
            ),
          ),
        ),
      ),
    );
  }
}

class _CategoryPickerSheet extends ConsumerStatefulWidget {
  const _CategoryPickerSheet({
    required this.categories,
    required this.selected,
    this.allowCustomCreation = false,
  });

  final List<CategoryTaxonomy> categories;
  final String selected;
  final bool allowCustomCreation;

  @override
  ConsumerState<_CategoryPickerSheet> createState() =>
      _CategoryPickerSheetState();
}

class _CategoryPickerSheetState extends ConsumerState<_CategoryPickerSheet> {
  final _searchController = TextEditingController();
  String _filter = '';
  bool _creating = false;

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  Future<void> _promptCreateCategory() async {
    if (_creating) return;
    final l10n = AppLocalizations.of(context);
    final controller = TextEditingController(text: _filter);
    final createdName = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(l10n.categoryCreateTitle),
        content: TextField(
          controller: controller,
          autofocus: true,
          decoration: InputDecoration(labelText: l10n.categoryNameLabel),
          onSubmitted: (value) => Navigator.of(dialogContext).pop(value.trim()),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: Text(l10n.discardChangesCancel),
          ),
          TextButton(
            onPressed: () =>
                Navigator.of(dialogContext).pop(controller.text.trim()),
            child: Text(l10n.categoryCreateAction),
          ),
        ],
      ),
    );
    controller.dispose();

    if (createdName == null || createdName.isEmpty || !mounted) return;
    setState(() => _creating = true);
    try {
      await ref.read(ledgerApiProvider).createCategory(createdName);
      ref.invalidate(customCategoriesProvider);
      if (!mounted) return;
      unawaited(SmartSpendHaptics.success());
      showSmartSpendNotice(context, l10n.categoryCreatedNotice);
      Navigator.of(context).pop(createdName);
    } on ApiException catch (e) {
      if (mounted) {
        showSmartSpendNotice(
          context,
          e.message.isNotEmpty ? e.message : l10n.genericActionFailed,
        );
      }
    } on Object {
      if (mounted) {
        showSmartSpendNotice(context, l10n.genericActionFailed);
      }
    } finally {
      if (mounted) setState(() => _creating = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final l10n = AppLocalizations.of(context);
    final filtered = widget.categories
        .where(
          (cat) =>
              filingMatches(cat.name, null, _filter) ||
              cat.subcategories.any(
                (sub) => filingMatches(cat.name, sub, _filter),
              ),
        )
        .toList();

    return Container(
      constraints: BoxConstraints(
        maxHeight: MediaQuery.sizeOf(context).height * 0.7,
      ),
      padding: const EdgeInsets.all(SmartSpendSpacing.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  l10n.manualRecordSelectCategory,
                  style: Theme.of(context).textTheme.titleLarge!,
                ),
              ),
              if (widget.allowCustomCreation)
                TextButton.icon(
                  onPressed: _creating ? null : _promptCreateCategory,
                  icon: const Icon(Icons.add_rounded, size: 18),
                  label: Text(l10n.categoryCreateAction),
                ),
              IconButton(
                icon: const Icon(Icons.close_rounded),
                onPressed: () => Navigator.of(context).pop(),
              ),
            ],
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          TextField(
            controller: _searchController,
            onChanged: (val) => setState(() => _filter = val.trim()),
            decoration: InputDecoration(
              hintText: l10n.searchHint,
              prefixIcon: const Icon(Icons.search_rounded, size: 20),
              isDense: true,
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(SmartSpendRadii.md),
              ),
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          Expanded(
            child: ListView.separated(
              itemCount: filtered.length,
              separatorBuilder: (_, _) => const Divider(height: 1),
              itemBuilder: (ctx, index) {
                final cat = filtered[index];
                final isSelected = cat.name == widget.selected;
                return ListTile(
                  leading: CategoryTile(category: cat.name, size: 38),
                  title: Text(
                    context.categoryText(cat.name),
                    style: (isSelected
                        ? Theme.of(context).textTheme.titleMedium
                        : Theme.of(context).textTheme.bodyLarge)!,
                  ),
                  trailing: isSelected
                      ? Icon(Icons.check_rounded, color: colors.accent)
                      : null,
                  onTap: () => Navigator.of(context).pop(cat.name),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}
