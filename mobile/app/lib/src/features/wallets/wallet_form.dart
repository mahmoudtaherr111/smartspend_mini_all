import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import 'message_source.dart';
import 'wallet_models.dart';
import 'wallet_providers.dart';

/// Opens the sheet that adds a wallet, or edits [wallet]'s name, balance and how its bank messages are told apart:
/// who sends them, the card's last digits, a word only they carry (decision 0068). Returns true when saved.
Future<bool> showWalletForm(BuildContext context, {Wallet? wallet}) async {
  final saved = await showSmartSpendSheet<bool>(
    context: context,
    scrollable: true,
    builder: (_) => _WalletForm(wallet: wallet),
  );
  return saved ?? false;
}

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
    text: widget.wallet == null ? '' : _plain(widget.wallet!.current),
  );
  final _lastFourFocusNode = FocusNode();
  final _balanceFocusNode = FocusNode();
  late String? _source = widget.wallet?.captureSourceSlug;
  bool _busy = false;
  String? _nameError;
  String? _lastFourError;
  String? _balanceError;
  String? _error;

  late final String _initialName = (widget.wallet?.name ?? '').trim();
  late final String _initialLastFour = (widget.wallet?.lastFour ?? '').trim();
  late final String _initialBalance = widget.wallet == null
      ? ''
      : _plain(widget.wallet!.current).trim();
  late final String _initialMark = (widget.wallet?.captureMark ?? '').trim();
  late final String? _initialSource = widget.wallet?.captureSourceSlug;

  bool get _isDirty =>
      _name.text.trim() != _initialName ||
      _lastFour.text.trim() != _initialLastFour ||
      _balance.text.trim() != _initialBalance ||
      _mark.text.trim() != _initialMark ||
      _source != _initialSource;

  Future<void> _pickSource() async {
    final picked = await pickMessageSource(context, current: _source);
    if (picked == null || !mounted) return;
    unawaited(SmartSpendHaptics.selection());
    setState(() => _source = picked.isEmpty ? null : picked);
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
    _name.addListener(_onFieldChanged);
    _lastFour.addListener(_onFieldChanged);
    _balance.addListener(_onFieldChanged);
    _mark.addListener(_onFieldChanged);
  }

  void _onFieldChanged() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    _name.removeListener(_onFieldChanged);
    _lastFour.removeListener(_onFieldChanged);
    _balance.removeListener(_onFieldChanged);
    _mark.removeListener(_onFieldChanged);
    _mark.dispose();
    _name.dispose();
    _lastFour.dispose();
    _balance.dispose();
    _lastFourFocusNode.dispose();
    _balanceFocusNode.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context);
    final name = _name.text.trim();
    final lastFour = normalizeDigits(_lastFour.text.trim());
    final balanceText = _balance.text.trim();
    final mark = _mark.text.trim();
    setState(() {
      _nameError = name.isEmpty ? l10n.walletNameRequired : null;
      _lastFourError =
          lastFour.isNotEmpty && !RegExp(r'^\d{4}$').hasMatch(lastFour)
          ? l10n.walletLastFourInvalid
          : null;
      _balanceError =
          balanceText.isNotEmpty &&
              parseAmount(balanceText, signed: true) == null
          ? l10n.walletBalanceInvalid
          : null;
      _error = null;
    });
    if (_nameError != null || _lastFourError != null || _balanceError != null) {
      return;
    }

    setState(() => _busy = true);
    final repository = ref.read(walletsRepositoryProvider);
    final balance = balanceText.isEmpty
        ? null
        : parseAmount(balanceText, signed: true).toString();
    try {
      final wallet = widget.wallet;
      if (wallet == null) {
        await repository.create(
          name: name,
          kind: walletKindForSource(_source),
          lastFour: lastFour,
          balance: balance,
          sourceSlug: _source,
          mark: mark,
        );
      } else {
        final sourceChanged = _source != _initialSource;
        await repository.update(
          wallet.id,
          name: name,
          lastFour: lastFour,
          balance: balance,
          // A wallet takes the look of the bank it is now tied to; untied, it keeps the one it had.
          kind: sourceChanged && _source != null
              ? walletKindForSource(_source)
              : null,
          sourceSlug: sourceChanged ? (_source ?? '') : null,
          mark: mark != _initialMark ? mark : null,
        );
      }
      unawaited(SmartSpendHaptics.success());
      ref.invalidate(walletsProvider);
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
    final editing = widget.wallet != null;
    final error = _error;
    final sourceName = switch (_source) {
      final String slug =>
        ref
                .watch(messageSourcesProvider)
                .value
                ?.where((source) => source.slug == slug)
                .firstOrNull
                ?.nameFor(context) ??
            slug,
      null => null,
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
        focusNodes: [_lastFourFocusNode, _balanceFocusNode],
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
              const SizedBox(height: SmartSpendSpacing.md),
              TextField(
                controller: _balance,
                focusNode: _balanceFocusNode,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                  signed: true,
                ),
                textInputAction: TextInputAction.next,
                decoration: InputDecoration(
                  labelText: l10n.walletBalanceLabel,
                  errorText: _balanceError,
                  suffixText: MoneyLocale.of(context).symbol,
                ),
              ),
              const SizedBox(height: SmartSpendSpacing.xl),
              Text(l10n.walletMessagesTitle, style: textTheme.titleSmall),
              const SizedBox(height: SmartSpendSpacing.xs),
              Text(
                l10n.walletMessagesHelp,
                style: textTheme.bodySmall?.copyWith(
                  color: context.smartSpendColors.mutedForeground,
                ),
              ),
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
                  labelText: l10n.walletLastFourLabel,
                  helperText: l10n.walletLastFourHelp,
                  errorText: _lastFourError,
                  counterText: '',
                ),
              ),
              const SizedBox(height: SmartSpendSpacing.md),
              TextField(
                key: const ValueKey('wallet-mark'),
                controller: _mark,
                textInputAction: TextInputAction.done,
                maxLength: 40,
                onSubmitted: (_) => _save(),
                decoration: InputDecoration(
                  labelText: l10n.walletMarkLabel,
                  hintText: l10n.walletMarkHint,
                  counterText: '',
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
