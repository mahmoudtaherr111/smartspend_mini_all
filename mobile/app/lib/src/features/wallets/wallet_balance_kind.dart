import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../capture/capture_activity_providers.dart';
import '../capture/capture_controller.dart';
import '../ledger/ledger_providers.dart';
import 'wallet_models.dart';
import 'wallet_providers.dart';

class WalletBalanceKindChoice extends ConsumerStatefulWidget {
  const WalletBalanceKindChoice({
    super.key,
    required this.walletId,
    required this.kind,
    required this.walletKind,
  });
  final int walletId;

  /// What the person picked, or «unknown» when nobody did.
  final String kind;

  /// What the card is (its provider): the type shown while nobody picked one.
  final WalletKind walletKind;
  @override
  ConsumerState<WalletBalanceKindChoice> createState() =>
      _WalletBalanceKindChoiceState();
}

class _WalletBalanceKindChoiceState
    extends ConsumerState<WalletBalanceKindChoice> {
  bool _busy = false;
  Future<void> _choose(String kind) async {
    setState(() => _busy = true);
    try {
      await ref
          .read(captureActivityApiProvider)
          .setWalletKind(widget.walletId, kind);
      if (!mounted) return;
      refreshLedger(ref);
      ref.invalidate(walletsProvider);
      ref.invalidate(walletDetailProvider(widget.walletId));
    } on Object {
      if (mounted) {
        showSmartSpendNotice(
          context,
          AppLocalizations.of(context).walletKindFailed,
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final enabled =
        ref.watch(captureServerStatusProvider).value?.walletTypesEnabled ==
        true;
    if (!enabled) return const SizedBox.shrink();
    final online = ref.watch(networkStatusProvider);
    final l10n = AppLocalizations.of(context);
    final labels = balanceKindLabels(l10n);
    final chosen = labels.containsKey(widget.kind);
    final shown = chosen ? widget.kind : inferredBalanceKind(widget.walletKind);
    return GroupedSection(
      children: [
        GroupedRow(
          icon: Icons.tune_rounded,
          title: l10n.walletBalanceKindTitle,
          subtitle: chosen ? null : l10n.walletBalanceKindGuessed,
          value: Text(labels[shown] ?? l10n.walletKindUnknown),
          onTap: online && !_busy
              ? () async {
                  final picked = await showSmartSpendSheet<String>(
                    context: context,
                    builder: (sheetContext) =>
                        _KindSheet(labels: labels, selected: shown),
                  );
                  if (picked != null && picked != widget.kind) {
                    await _choose(picked);
                  }
                }
              : null,
        ),
      ],
    );
  }
}

/// The names of the balance types a person can pick; «مش محدد» is never offered, it is only what nobody chose.
Map<String, String> balanceKindLabels(AppLocalizations l10n) => {
  'cash': l10n.walletKindCash,
  'bank': l10n.walletKindBank,
  'debit': l10n.walletKindDebit,
  'credit': l10n.walletKindCredit,
};

/// The type a card most likely is when nobody picked one, from what it is: a mobile wallet holds cash, a bank's
/// account is a bank account, a card is a debit card. Only shown: it never changes totals, since only a credit
/// card (always picked by the person) is kept out of the money they have.
String inferredBalanceKind(WalletKind kind) => switch (kind) {
  WalletKind.vodafoneCash ||
  WalletKind.orangeCash ||
  WalletKind.etisalatCash ||
  WalletKind.instaPay ||
  WalletKind.fawry => 'cash',
  WalletKind.cib ||
  WalletKind.nbe ||
  WalletKind.banqueMisr ||
  WalletKind.qnb => 'bank',
  WalletKind.card => 'debit',
};

class _KindSheet extends StatelessWidget {
  const _KindSheet({required this.labels, required this.selected});

  final Map<String, String> labels;
  final String selected;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.all(SmartSpendSpacing.screen),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.walletBalanceKindTitle, style: textTheme.titleMedium),
          const SizedBox(height: SmartSpendSpacing.xs),
          Text(l10n.walletBalanceKindBody, style: textTheme.bodySmall),
          const SizedBox(height: SmartSpendSpacing.md),
          GroupedSection(
            children: [
              for (final entry in labels.entries)
                GroupedRow(
                  icon: entry.key == selected
                      ? Icons.radio_button_checked_rounded
                      : Icons.radio_button_unchecked_rounded,
                  title: entry.value,
                  trailing: const SizedBox.shrink(),
                  onTap: () => Navigator.of(context).pop(entry.key),
                ),
            ],
          ),
        ],
      ),
    );
  }
}
