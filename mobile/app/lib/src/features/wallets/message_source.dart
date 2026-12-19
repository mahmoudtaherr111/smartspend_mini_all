import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';
import 'wallet_models.dart';

/// A bank, wallet or payment app whose messages capture reads (`capture.sources`): what a wallet says its messages
/// come from (decision 0068).
final class MessageSource {
  const MessageSource({
    required this.slug,
    required this.kind,
    required this.nameAr,
    required this.nameEn,
  });

  /// `wallet`, `payment_network`, `bank` or `fintech`.
  final String kind;
  final String slug;
  final String nameAr;
  final String nameEn;

  String nameFor(BuildContext context) =>
      Localizations.localeOf(context).languageCode == 'en' && nameEn.isNotEmpty
      ? nameEn
      : nameAr;
}

/// The catalog's banks and wallets, without the phone's own messaging apps.
final messageSourcesProvider = FutureProvider<List<MessageSource>>((ref) async {
  final data = await ref
      .watch(trpcClientProvider)
      .query(Procedures.capture.sources);
  final raw = data is Map<String, Object?> ? data['sources'] : null;
  return [
    for (final item in (raw as List<Object?>? ?? const []))
      if (item case {'slug': final String slug, 'kind': final String kind}
          when kind != 'sms_app')
        MessageSource(
          slug: slug,
          kind: kind,
          nameAr: (item['nameAr'] as String?) ?? slug,
          nameEn: (item['nameEn'] as String?) ?? '',
        ),
  ];
});

/// The look a wallet takes from the source its messages come from; any other bank is a card.
WalletKind walletKindForSource(String? slug) => switch (slug) {
  'vodafone_cash' => WalletKind.vodafoneCash,
  'etisalat_cash' => WalletKind.etisalatCash,
  'orange_cash' => WalletKind.orangeCash,
  'instapay' => WalletKind.instaPay,
  'fawry' => WalletKind.fawry,
  'cib' => WalletKind.cib,
  'nbe' => WalletKind.nbe,
  'banque_misr' => WalletKind.banqueMisr,
  'qnb' => WalletKind.qnb,
  _ => WalletKind.card,
};

/// Opens the list. Returns the chosen slug, an empty string for the first row ("no messages", or [noneLabel]), or
/// null when closed without a choice.
Future<String?> pickMessageSource(
  BuildContext context, {
  String? current,
  String? noneLabel,
}) => showSmartSpendSheet<String>(
  context: context,
  scrollable: true,
  builder: (_) => _SourcePicker(current: current, noneLabel: noneLabel),
);

class _SourcePicker extends ConsumerStatefulWidget {
  const _SourcePicker({this.current, this.noneLabel});

  final String? current;

  /// What the first row, no source, means here.
  final String? noneLabel;

  @override
  ConsumerState<_SourcePicker> createState() => _SourcePickerState();
}

class _SourcePickerState extends ConsumerState<_SourcePicker> {
  String _query = '';

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final sources = ref.watch(messageSourcesProvider);
    final query = _query.trim().toLowerCase();

    Widget row(String slug, String title, IconData icon) => ListTile(
      key: ValueKey('source-$slug'),
      contentPadding: EdgeInsets.zero,
      leading: Icon(icon),
      title: Text(title),
      trailing:
          widget.current == slug || (slug.isEmpty && widget.current == null)
          ? const Icon(Icons.check_rounded)
          : null,
      onTap: () => Navigator.of(context).pop(slug),
    );

    return Padding(
      padding: const EdgeInsets.fromLTRB(
        SmartSpendSpacing.screen,
        0,
        SmartSpendSpacing.screen,
        SmartSpendSpacing.xl,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.walletSourceLabel, style: textTheme.titleLarge),
          const SizedBox(height: SmartSpendSpacing.md),
          TextField(
            key: const ValueKey('source-search'),
            decoration: InputDecoration(
              prefixIcon: const Icon(Icons.search_rounded),
              hintText: l10n.walletSourceSearch,
            ),
            onChanged: (value) => setState(() => _query = value),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          if (query.isEmpty)
            row(
              '',
              widget.noneLabel ?? l10n.walletSourceNoneOption,
              Icons.payments_outlined,
            ),
          sources.when(
            loading: () => const Padding(
              padding: EdgeInsets.all(SmartSpendSpacing.xl),
              child: Center(child: CircularProgressIndicator()),
            ),
            error: (_, _) => Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                InlineMessage(
                  l10n.walletSourcesFailed,
                  tone: MessageTone.warning,
                ),
                const SizedBox(height: SmartSpendSpacing.sm),
                SmartSpendButton(
                  label: l10n.retry,
                  variant: ButtonVariant.quiet,
                  onPressed: () => ref.invalidate(messageSourcesProvider),
                ),
              ],
            ),
            data: (list) {
              final shown = list
                  .where(
                    (source) =>
                        query.isEmpty ||
                        source.nameAr.contains(query) ||
                        source.nameEn.toLowerCase().contains(query) ||
                        source.slug.contains(query),
                  )
                  .toList();
              final groups = [
                // A way to pay (InstaPay, Fawry) is not an account: its messages land on the bank account
                // it moves money from (decision 0069).
                (
                  l10n.walletSourceWallets,
                  Icons.phone_iphone_rounded,
                  {'wallet'},
                ),
                (
                  l10n.walletSourceBanks,
                  Icons.account_balance_rounded,
                  {'bank'},
                ),
                (l10n.walletSourceApps, Icons.credit_card_rounded, {'fintech'}),
              ];
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  for (final (title, icon, kinds) in groups)
                    if (shown.any((source) => kinds.contains(source.kind))) ...[
                      const SizedBox(height: SmartSpendSpacing.md),
                      Text(title, style: textTheme.labelLarge),
                      for (final source in shown)
                        if (kinds.contains(source.kind))
                          row(source.slug, source.nameFor(context), icon),
                    ],
                ],
              );
            },
          ),
        ],
      ),
    );
  }
}
