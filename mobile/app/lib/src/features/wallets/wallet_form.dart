import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../calendar/calendar_providers.dart';
import 'message_source.dart';
import 'wallet_models.dart';
import 'wallet_providers.dart';

/// Opens the sheet that adds an account, or edits [wallet]: what it is first (cash, a card, a bank account, a mobile
/// wallet), then how its bank messages find it (who sends them, the last digits, a word only they carry; decisions
/// 0068 and 0069) and its money (a credit card's limit and debt). Returns true when saved.
Future<bool> showWalletForm(BuildContext context, {Wallet? wallet}) async {
  final saved = await showSmartSpendSheet<bool>(
    context: context,
    scrollable: true,
    builder: (_) => _WalletForm(wallet: wallet),
  );
  return saved ?? false;
}

/// What an account is, as the person says it.
enum AccountKind { cash, card, account, wallet }

/// What a card pays from.
enum CardKind { debit, credit, prepaid }

/// The balance type the server keeps for a choice (`wallet_kind`).
String balanceKindFor(AccountKind kind, CardKind card) => switch (kind) {
  AccountKind.cash || AccountKind.wallet => 'cash',
  AccountKind.account => 'bank',
  AccountKind.card => switch (card) {
    CardKind.debit => 'debit',
    CardKind.credit => 'credit',
    CardKind.prepaid => 'prepaid',
  },
};

/// The choice an account's balance type and sender stand for; null when it was never said.
(AccountKind, CardKind)? accountKindOf(Wallet wallet) =>
    switch (wallet.balanceKind) {
      'cash' when wallet.isHandCash => (AccountKind.cash, CardKind.debit),
      'cash' => (AccountKind.wallet, CardKind.debit),
      'bank' => (AccountKind.account, CardKind.debit),
      'debit' => (AccountKind.card, CardKind.debit),
      'credit' => (AccountKind.card, CardKind.credit),
      'prepaid' => (AccountKind.card, CardKind.prepaid),
      _ => null,
    };

class _WalletForm extends ConsumerStatefulWidget {
  const _WalletForm({this.wallet});

  final Wallet? wallet;

  @override
  ConsumerState<_WalletForm> createState() => _WalletFormState();
}

class _WalletFormState extends ConsumerState<_WalletForm> {
  late final _name = TextEditingController(text: widget.wallet?.name);
  late final _lastFour = TextEditingController(text: widget.wallet?.lastFour);
  late final _mark = TextEditingController(text: widget.wallet?.captureMark);
  late final _balance = TextEditingController(
    text: widget.wallet == null || widget.wallet!.isCredit
        ? ''
        : _plain(widget.wallet!.current),
  );
  late final _limit = TextEditingController(
    text: widget.wallet?.creditLimit == null
        ? ''
        : _plain(widget.wallet!.creditLimit!),
  );
  late final _owed = TextEditingController(
    text: widget.wallet?.owed == null ? '' : _plain(widget.wallet!.owed!),
  );
  final _lastFourFocusNode = FocusNode();
  final _balanceFocusNode = FocusNode();
  final _limitFocusNode = FocusNode();
  final _owedFocusNode = FocusNode();
  late String? _source = widget.wallet?.captureSourceSlug;
  late final (AccountKind, CardKind)? _initialKind = widget.wallet == null
      ? null
      : accountKindOf(widget.wallet!);
  late AccountKind? _kind = _initialKind?.$1;
  late CardKind _card = _initialKind?.$2 ?? CardKind.debit;
  late bool _showMark = (widget.wallet?.captureMark ?? '').isNotEmpty;
  bool _busy = false;
  String? _nameError;
  String? _lastFourError;
  String? _balanceError;
  String? _error;

  late final String _initialName = (widget.wallet?.name ?? '').trim();
  late final String _initialLastFour = (widget.wallet?.lastFour ?? '').trim();
  late final String _initialBalance = _balance.text.trim();
  late final String _initialLimit = _limit.text.trim();
  late final String _initialOwed = _owed.text.trim();
  late final String _initialMark = (widget.wallet?.captureMark ?? '').trim();
  late final String? _initialSource = widget.wallet?.captureSourceSlug;

  bool get _credit => _kind == AccountKind.card && _card == CardKind.credit;
  bool get _hasMessages => _kind != AccountKind.cash;

  bool get _isDirty =>
      _name.text.trim() != _initialName ||
      _lastFour.text.trim() != _initialLastFour ||
      _balance.text.trim() != _initialBalance ||
      _limit.text.trim() != _initialLimit ||
      _owed.text.trim() != _initialOwed ||
      _mark.text.trim() != _initialMark ||
      _source != _initialSource ||
      _kind != _initialKind?.$1 ||
      (_kind == AccountKind.card && _card != _initialKind?.$2);

  Future<void> _pickSource() async {
    final picked = await pickMessageSource(context, current: _source);
    if (picked == null || !mounted) return;
    unawaited(SmartSpendHaptics.selection());
    setState(() => _source = picked.isEmpty ? null : picked);
    // A new account takes the sender's name until the person writes their own.
    if (widget.wallet == null &&
        _name.text.trim().isEmpty &&
        picked.isNotEmpty) {
      final source = ref
          .read(messageSourcesProvider)
          .value
          ?.where((item) => item.slug == picked)
          .firstOrNull;
      if (source != null && mounted) _name.text = source.nameFor(context);
    }
  }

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

  static String _plain(num value) => value == value.roundToDouble()
      ? value.round().toString()
      : value.toStringAsFixed(2);

  @override
  void initState() {
    super.initState();
    for (final controller in [
      _name,
      _lastFour,
      _balance,
      _mark,
      _limit,
      _owed,
    ]) {
      controller.addListener(_onFieldChanged);
    }
  }

  void _onFieldChanged() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    for (final controller in [
      _name,
      _lastFour,
      _balance,
      _mark,
      _limit,
      _owed,
    ]) {
      controller
        ..removeListener(_onFieldChanged)
        ..dispose();
    }
    for (final node in [
      _lastFourFocusNode,
      _balanceFocusNode,
      _limitFocusNode,
      _owedFocusNode,
    ]) {
      node.dispose();
    }
    super.dispose();
  }

  /// A debit card at a bank whose account the person keeps here may be that account's card: asked, never assumed.
  Future<Wallet?> _accountThisCardDrawsFrom(String digits) async {
    if (widget.wallet != null ||
        _kind != AccountKind.card ||
        _card != CardKind.debit ||
        _source == null ||
        digits.isEmpty) {
      return null;
    }
    final accounts = (ref.read(walletsProvider).value ?? const <Wallet>[])
        .where(
          (wallet) =>
              wallet.captureSourceSlug == _source &&
              wallet.balanceKind == 'bank',
        )
        .toList();
    if (accounts.length != 1) return null;
    final account = accounts.single;
    final l10n = AppLocalizations.of(context);
    final join = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(l10n.walletJoinTitle(inlineName(account.name))),
        content: Text(l10n.walletJoinBody),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(l10n.walletJoinNo),
          ),
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(l10n.walletJoinYes),
          ),
        ],
      ),
    );
    return join == true ? account : null;
  }

  Future<void> _save() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context);
    final name = _name.text.trim();
    final lastFour = normalizeDigits(_lastFour.text.trim());
    final balanceText = _balance.text.trim();
    final limitText = _limit.text.trim();
    final owedText = _owed.text.trim();
    final mark = _mark.text.trim();
    String? amount(String text) =>
        text.isEmpty ? null : parseAmount(text, signed: true)?.toString();
    setState(() {
      _nameError = name.isEmpty ? l10n.walletNameRequired : null;
      _lastFourError =
          lastFour.isNotEmpty && !RegExp(r'^\d{3,4}$').hasMatch(lastFour)
          ? l10n.walletLastFourInvalid
          : null;
      // Only what is shown is checked: a credit card's limit and debt (never negative), else the balance.
      _balanceError = _credit
          ? ([limitText, owedText].any(
                  (text) =>
                      text.isNotEmpty &&
                      ((parseAmount(text, signed: true) ?? -1) < 0),
                )
                ? l10n.walletBalanceInvalid
                : null)
          : (balanceText.isNotEmpty &&
                    parseAmount(balanceText, signed: true) == null
                ? l10n.walletBalanceInvalid
                : null);
      _error = null;
    });
    if (_nameError != null || _lastFourError != null || _balanceError != null) {
      return;
    }

    final joinTo = await _accountThisCardDrawsFrom(lastFour);
    if (!mounted) return;
    setState(() => _busy = true);
    final repository = ref.read(walletsRepositoryProvider);
    final kind = _kind;
    final balanceKind = kind == null ? null : balanceKindFor(kind, _card);
    final source = _hasMessages ? _source : null;
    try {
      final wallet = widget.wallet;
      if (joinTo != null) {
        // The card is its account's: one balance, its digits added to the account's.
        await repository.update(
          joinTo.id,
          extraDigits: [...joinTo.extraDigits, lastFour],
        );
      } else if (wallet == null) {
        await repository.create(
          name: name,
          kind: walletKindForSource(source),
          lastFour: _hasMessages ? lastFour : null,
          balance: _credit ? null : amount(balanceText),
          sourceSlug: source,
          mark: _hasMessages ? mark : null,
          balanceKind: balanceKind,
          creditLimit: _credit ? amount(limitText) : null,
          owed: _credit ? amount(owedText) : null,
        );
      } else {
        final sourceChanged = source != _initialSource;
        final isStale = staleWallets([wallet], clock.now()).isNotEmpty;
        await repository.update(
          wallet.id,
          name: name,
          lastFour: _hasMessages ? lastFour : '',
          balance: _credit || (balanceText == _initialBalance && !isStale)
              ? null
              : amount(balanceText),
          // An account takes the look of the bank it is now tied to; untied, it keeps the one it had.
          kind: sourceChanged && source != null
              ? walletKindForSource(source)
              : null,
          sourceSlug: sourceChanged ? (source ?? '') : null,
          // Cash kept by hand has no messages: its word and extra digits go with them.
          mark: !_hasMessages
              ? (_initialMark.isNotEmpty ? '' : null)
              : (mark != _initialMark ? mark : null),
          extraDigits: !_hasMessages && wallet.extraDigits.isNotEmpty
              ? const []
              : null,
          balanceKind: balanceKind,
          creditLimit: _credit && limitText != _initialLimit
              ? (amount(limitText) ?? '')
              : null,
          owed: _credit && owedText != _initialOwed ? amount(owedText) : null,
        );
      }
      unawaited(SmartSpendHaptics.success());
      ref.invalidate(walletsProvider);
      ref.invalidate(coachOverviewProvider);
      if (mounted) Navigator.of(context).pop(true);
    } on ApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } on ApiNetworkException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final muted = textTheme.bodySmall?.copyWith(
      color: context.smartSpendColors.mutedForeground,
    );
    final editing = widget.wallet != null;
    final error = _error;
    final source = _source;
    final sourceName = switch (source) {
      final String slug =>
        ref
                .watch(messageSourcesProvider)
                .value
                ?.where((item) => item.slug == slug)
                .firstOrNull
                ?.nameFor(context) ??
            slug,
      null => null,
    };
    final seen = source == null || !_hasMessages
        ? const <SeenDigits>[]
        : ref.watch(seenDigitsProvider(source)).value ?? const <SeenDigits>[];
    final kindLabels = {
      AccountKind.cash: (l10n.walletKindHandCash, l10n.walletKindHandCashBody),
      AccountKind.card: (l10n.walletKindBankCard, l10n.walletKindBankCardBody),
      AccountKind.account: (
        l10n.walletKindBankAccount,
        l10n.walletKindBankAccountBody,
      ),
      AccountKind.wallet: (
        l10n.walletKindMobileWallet,
        l10n.walletKindMobileWalletBody,
      ),
    };
    final cardLabels = {
      CardKind.debit: (l10n.walletCardDebit, l10n.walletCardDebitBody),
      CardKind.credit: (l10n.walletCardCredit, l10n.walletCardCreditBody),
      CardKind.prepaid: (l10n.walletCardPrepaid, l10n.walletCardPrepaidBody),
    };
    return PopScope(
      canPop: !_isDirty || _busy,
      onPopInvokedWithResult: (didPop, result) async {
        if (didPop) return;
        final discard = await _confirmDiscard(context);
        if (discard && context.mounted) {
          Navigator.of(context).pop(false);
        }
      },
      child: SmartSpendKeyboardAccessory(
        focusNodes: [
          _lastFourFocusNode,
          _balanceFocusNode,
          _limitFocusNode,
          _owedFocusNode,
        ],
        doneLabel: l10n.keyboardDone,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(
            SmartSpendSpacing.screen,
            0,
            SmartSpendSpacing.screen,
            SmartSpendSpacing.xl,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                editing
                    ? l10n.walletFormEditTitle(widget.wallet!.name)
                    : l10n.walletFormAddTitle,
                style: textTheme.titleLarge,
              ),
              const SizedBox(height: SmartSpendSpacing.lg),
              if (error != null) ...[
                InlineMessage(error),
                const SizedBox(height: SmartSpendSpacing.md),
              ],
              Text(l10n.walletKindQuestion, style: textTheme.titleSmall),
              const SizedBox(height: SmartSpendSpacing.sm),
              GroupedSection(
                children: [
                  for (final kind in AccountKind.values)
                    _ChoiceRow(
                      key: ValueKey('account-kind-${kind.name}'),
                      title: kindLabels[kind]!.$1,
                      subtitle: kindLabels[kind]!.$2,
                      selected: _kind == kind,
                      onTap: () => setState(() => _kind = kind),
                    ),
                ],
              ),
              if (_kind == AccountKind.card) ...[
                const SizedBox(height: SmartSpendSpacing.lg),
                Text(l10n.walletCardQuestion, style: textTheme.titleSmall),
                const SizedBox(height: SmartSpendSpacing.sm),
                GroupedSection(
                  children: [
                    for (final card in CardKind.values)
                      _ChoiceRow(
                        key: ValueKey('card-kind-${card.name}'),
                        title: cardLabels[card]!.$1,
                        subtitle: cardLabels[card]!.$2,
                        selected: _card == card,
                        onTap: () => setState(() => _card = card),
                      ),
                  ],
                ),
              ],
              const SizedBox(height: SmartSpendSpacing.lg),
              TextField(
                controller: _name,
                textInputAction: TextInputAction.next,
                maxLength: 100,
                decoration: InputDecoration(
                  labelText: l10n.walletNameLabel,
                  hintText: l10n.walletNameHint,
                  errorText: _nameError,
                  counterText: '',
                ),
              ),
              if (_kind == AccountKind.cash) ...[
                const SizedBox(height: SmartSpendSpacing.xs),
                Text(l10n.walletHandCashHelp, style: muted),
              ],
              if (_hasMessages) ...[
                const SizedBox(height: SmartSpendSpacing.xl),
                Text(l10n.walletMessagesTitle, style: textTheme.titleSmall),
                const SizedBox(height: SmartSpendSpacing.xs),
                Text(l10n.walletMessagesHelpV2, style: muted),
                const SizedBox(height: SmartSpendSpacing.md),
                InkWell(
                  key: const ValueKey('wallet-source'),
                  borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                  onTap: _pickSource,
                  child: InputDecorator(
                    decoration: InputDecoration(
                      labelText: l10n.walletSourceLabel,
                      suffixIcon: const Icon(Icons.expand_more_rounded),
                    ),
                    child: Text(sourceName ?? l10n.walletSourceNone),
                  ),
                ),
                const SizedBox(height: SmartSpendSpacing.md),
                TextField(
                  controller: _lastFour,
                  focusNode: _lastFourFocusNode,
                  keyboardType: TextInputType.number,
                  textInputAction: TextInputAction.next,
                  maxLength: 4,
                  inputFormatters: [
                    FilteringTextInputFormatter.allow(RegExp('[0-9٠-٩]')),
                  ],
                  decoration: InputDecoration(
                    labelText: l10n.walletLastDigitsLabel,
                    helperText: l10n.walletLastFourHelp,
                    errorText: _lastFourError,
                    counterText: '',
                  ),
                ),
                if (seen.isNotEmpty) ...[
                  const SizedBox(height: SmartSpendSpacing.sm),
                  Text(l10n.walletSeenDigits, style: muted),
                  const SizedBox(height: SmartSpendSpacing.xs),
                  Wrap(
                    spacing: SmartSpendSpacing.sm,
                    runSpacing: SmartSpendSpacing.xs,
                    children: [
                      for (final item in seen)
                        _DigitsChip(
                          item: item,
                          selected: _lastFour.text.trim() == item.digits,
                          takenByOther:
                              item.walletId != null &&
                              item.walletId != widget.wallet?.id,
                          onTap: () => _lastFour.text = item.digits,
                        ),
                    ],
                  ),
                ],
                const SizedBox(height: SmartSpendSpacing.sm),
                if (!_showMark)
                  Align(
                    alignment: AlignmentDirectional.centerStart,
                    child: TextButton(
                      key: const ValueKey('wallet-mark-open'),
                      onPressed: () => setState(() => _showMark = true),
                      child: Text(l10n.walletNoDigitsQuestion),
                    ),
                  )
                else
                  TextField(
                    key: const ValueKey('wallet-mark'),
                    controller: _mark,
                    textInputAction: TextInputAction.done,
                    maxLength: 40,
                    decoration: InputDecoration(
                      labelText: l10n.walletMarkLabel,
                      hintText: l10n.walletMarkHint,
                      counterText: '',
                    ),
                  ),
              ],
              const SizedBox(height: SmartSpendSpacing.lg),
              if (_credit) ...[
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: TextField(
                        key: const ValueKey('credit-limit'),
                        controller: _limit,
                        focusNode: _limitFocusNode,
                        keyboardType: const TextInputType.numberWithOptions(
                          decimal: true,
                        ),
                        decoration: InputDecoration(
                          labelText: l10n.walletCreditLimitLabel,
                          suffixText: MoneyLocale.of(context).symbol,
                        ),
                      ),
                    ),
                    const SizedBox(width: SmartSpendSpacing.md),
                    Expanded(
                      child: TextField(
                        key: const ValueKey('credit-owed'),
                        controller: _owed,
                        focusNode: _owedFocusNode,
                        keyboardType: const TextInputType.numberWithOptions(
                          decimal: true,
                        ),
                        decoration: InputDecoration(
                          labelText: l10n.walletCreditOwedLabel,
                          suffixText: MoneyLocale.of(context).symbol,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: SmartSpendSpacing.xs),
                Text(
                  _balanceError ?? l10n.walletCreditHelp,
                  style: _balanceError == null
                      ? muted
                      : textTheme.bodySmall?.copyWith(
                          color: context.smartSpendColors.danger,
                        ),
                ),
              ] else
                TextField(
                  controller: _balance,
                  focusNode: _balanceFocusNode,
                  keyboardType: const TextInputType.numberWithOptions(
                    decimal: true,
                    signed: true,
                  ),
                  textInputAction: TextInputAction.done,
                  decoration: InputDecoration(
                    labelText: _kind == AccountKind.cash
                        ? l10n.walletCashBalanceLabel
                        : l10n.walletBalanceOptionalLabel,
                    errorText: _balanceError,
                    suffixText: MoneyLocale.of(context).symbol,
                  ),
                ),
              const SizedBox(height: SmartSpendSpacing.xl),
              SmartSpendButton(
                label: l10n.walletSave,
                busy: _busy,
                onPressed: _save,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// One choice in a list: its title, a line under it, and a mark when chosen.
class _ChoiceRow extends StatelessWidget {
  const _ChoiceRow({
    super.key,
    required this.title,
    required this.subtitle,
    required this.selected,
    required this.onTap,
  });

  final String title;
  final String subtitle;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return Semantics(
      selected: selected,
      inMutuallyExclusiveGroup: true,
      child: GroupedRow(
        icon: selected
            ? Icons.radio_button_checked_rounded
            : Icons.radio_button_unchecked_rounded,
        tint: selected ? colors.accent : colors.mutedForeground,
        title: title,
        subtitle: subtitle,
        trailing: const SizedBox.shrink(),
        onTap: () {
          unawaited(SmartSpendHaptics.selection());
          onTap();
        },
      ),
    );
  }
}

/// Last digits seen in the bank's messages: one tap fills them; those of another account are shown, not offered.
class _DigitsChip extends StatelessWidget {
  const _DigitsChip({
    required this.item,
    required this.selected,
    required this.takenByOther,
    required this.onTap,
  });

  final SeenDigits item;
  final bool selected;
  final bool takenByOther;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final label = '••${item.digits}';
    return Tooltip(
      message: takenByOther
          ? l10n.walletDigitsTaken(inlineName(item.walletName ?? ''))
          : label,
      child: FilterChip(
        key: ValueKey('seen-digits-${item.digits}'),
        label: Text(ltrIsolate(label)),
        selected: selected,
        onSelected: takenByOther ? null : (_) => onTap(),
      ),
    );
  }
}
