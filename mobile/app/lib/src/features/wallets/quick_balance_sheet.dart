import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../calendar/calendar_providers.dart';
import 'wallet_models.dart';
import 'wallet_providers.dart';
import 'wallet_style.dart';

/// Opens a fast bottom sheet to confirm or update the balances of stale wallets in one tap.
/// Always sends `balance` so confirming an unchanged figure still stamps `balanceObservedAt` on the server.
Future<bool> showQuickBalanceUpdateSheet(
  BuildContext context, {
  required List<Wallet> wallets,
  VoidCallback? onOpenAllWallets,
}) async {
  if (wallets.isEmpty) return false;
  final saved = await showSmartSpendSheet<bool>(
    context: context,
    scrollable: true,
    builder: (_) => _QuickBalanceSheet(
      wallets: wallets,
      onOpenAllWallets: onOpenAllWallets,
    ),
  );
  return saved ?? false;
}

class _QuickBalanceSheet extends ConsumerStatefulWidget {
  const _QuickBalanceSheet({required this.wallets, this.onOpenAllWallets});

  final List<Wallet> wallets;
  final VoidCallback? onOpenAllWallets;

  @override
  ConsumerState<_QuickBalanceSheet> createState() => _QuickBalanceSheetState();
}

class _QuickBalanceSheetState extends ConsumerState<_QuickBalanceSheet> {
  late final Map<int, TextEditingController> _controllers = {
    for (final wallet in widget.wallets)
      wallet.id: TextEditingController(text: _plain(wallet.current)),
  };
  final Map<int, String?> _fieldErrors = {};
  bool _busy = false;
  String? _error;

  static String _plain(num value) => value == value.roundToDouble()
      ? value.round().toString()
      : value.toStringAsFixed(2);

  @override
  void dispose() {
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context);
    final parsed = <int, String>{};
    final errors = <int, String?>{};
    for (final wallet in widget.wallets) {
      final raw = (_controllers[wallet.id]?.text ?? '').trim();
      final value = raw.isEmpty ? null : parseAmount(raw, signed: true);
      if (value == null) {
        errors[wallet.id] = l10n.walletBalanceInvalid;
      } else {
        parsed[wallet.id] = value.toString();
      }
    }
    setState(() {
      _fieldErrors
        ..clear()
        ..addAll(errors);
      _error = null;
    });
    if (errors.isNotEmpty) return;

    setState(() => _busy = true);
    final repository = ref.read(walletsRepositoryProvider);
    try {
      for (final wallet in widget.wallets) {
        await repository.update(wallet.id, balance: parsed[wallet.id]);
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
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final now = clock.now();
    final words = DateWords.of(context);
    final error = _error;

    return SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(
        SmartSpendSpacing.screen,
        0,
        SmartSpendSpacing.screen,
        MediaQuery.viewInsetsOf(context).bottom + SmartSpendSpacing.xl,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.walletQuickUpdateTitle, style: textTheme.titleLarge),
          const SizedBox(height: SmartSpendSpacing.xs),
          Text(
            l10n.walletQuickUpdateSubtitle,
            style: textTheme.bodyMedium?.copyWith(
              color: colors.mutedForeground,
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.lg),
          if (error != null) ...[
            InlineMessage(error),
            const SizedBox(height: SmartSpendSpacing.md),
          ],
          for (final wallet in widget.wallets) ...[
            Row(
              children: [
                Icon(
                  wallet.kind.icon,
                  color: walletKindColor(context, wallet.kind),
                ),
                const SizedBox(width: SmartSpendSpacing.sm),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        inlineName(wallet.name),
                        style: textTheme.titleSmall,
                      ),
                      Text(
                        wallet.balanceObservedAt != null
                            ? l10n.walletUpdated(
                                words.day(wallet.balanceObservedAt!, now: now),
                              )
                            : l10n.walletUpdatedUnknown,
                        style: textTheme.bodySmall?.copyWith(
                          color: colors.mutedForeground,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            TextField(
              key: ValueKey('quick-balance-${wallet.id}'),
              controller: _controllers[wallet.id],
              keyboardType: const TextInputType.numberWithOptions(
                decimal: true,
                signed: true,
              ),
              textInputAction: TextInputAction.done,
              decoration: InputDecoration(
                labelText: l10n.walletQuickUpdateBalanceLabel,
                errorText: _fieldErrors[wallet.id],
                suffixText: MoneyLocale.of(context).symbol,
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.md),
          ],
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendButton(
            label: l10n.walletQuickUpdateConfirm,
            busy: _busy,
            onPressed: _submit,
          ),
          if (widget.onOpenAllWallets != null) ...[
            const SizedBox(height: SmartSpendSpacing.xs),
            TextButton(
              onPressed: _busy
                  ? null
                  : () {
                      Navigator.of(context).pop(false);
                      widget.onOpenAllWallets!();
                    },
              child: Text(l10n.walletQuickUpdateOpenAll),
            ),
          ],
        ],
      ),
    );
  }
}
