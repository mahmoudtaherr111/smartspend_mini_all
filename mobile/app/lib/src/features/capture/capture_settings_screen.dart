import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../wallets/message_source.dart';
import 'capture_api.dart';
import 'capture_controller.dart';
import 'not_mine_sheet.dart';

/// What the person controls about bank message capture (decisions 0033, 0034 and 0084): the phones that send, the
/// cards, senders and phrases ignored with what each one hid, and deleting what capture keeps.
class CaptureSettingsScreen extends ConsumerWidget {
  const CaptureSettingsScreen({super.key});

  static const path = '/more/capture-settings';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final devices = ref.watch(captureDevicesProvider).value ?? const [];
    final ignored = ref.watch(captureIgnoredProvider).value ?? const [];
    return Scaffold(
      appBar: AppBar(title: Text(l10n.captureSettingsTitle)),
      body: ListView(
        padding: const EdgeInsets.all(SmartSpendSpacing.screen),
        children: [
          Text(l10n.captureDevicesTitle, style: textTheme.titleMedium),
          if (devices.isEmpty)
            Text(l10n.captureDevicesEmpty, style: textTheme.bodyMedium),
          for (final device in devices) _DeviceTile(device: device),
          const SizedBox(height: SmartSpendSpacing.xl),
          Text(l10n.captureIgnoredTitle, style: textTheme.titleMedium),
          Text(l10n.captureIgnoredBody, style: textTheme.bodyMedium),
          for (final marker in ignored) _IgnoredTile(marker: marker),
          const SizedBox(height: SmartSpendSpacing.lg),
          Text(l10n.captureIgnoreCardTitle, style: textTheme.titleSmall),
          const _AddIgnoredCard(),
          const SizedBox(height: SmartSpendSpacing.lg),
          Text(l10n.captureIgnorePhraseTitle, style: textTheme.titleSmall),
          Text(l10n.captureIgnorePhraseBody, style: textTheme.bodySmall),
          const _AddIgnoredPhrase(),
          const SizedBox(height: SmartSpendSpacing.xl),
          Text(l10n.captureDeleteTitle, style: textTheme.titleMedium),
          Text(l10n.captureDeleteBody, style: textTheme.bodyMedium),
          const SizedBox(height: SmartSpendSpacing.md),
          const _DeleteMyData(),
        ],
      ),
    );
  }
}

class _DeviceTile extends ConsumerWidget {
  const _DeviceTile({required this.device});

  final CaptureDeviceRow device;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final connector = ref.read(captureConnectorProvider);
    return FutureBuilder<bool>(
      future: connector.isThisPhone(device),
      builder: (context, here) => ListTile(
        contentPadding: EdgeInsets.zero,
        leading: Icon(
          device.platform == 'ios' ? Icons.phone_iphone : Icons.phone_android,
        ),
        title: Text(
          here.data == true
              ? l10n.captureThisPhone
              : (device.label ?? l10n.captureOtherPhone),
        ),
        trailing: TextButton(
          onPressed: () async {
            try {
              await connector.revoke(device);
            } on Object {
              if (context.mounted) {
                showSmartSpendNotice(context, l10n.captureSettingsFailed);
              }
            }
          },
          child: Text(l10n.captureDeviceStop),
        ),
      ),
    );
  }
}

/// The name of a bank or wallet from its slug, or the sender id the catalog does not know; null for any bank.
String? _bankName(
  BuildContext context,
  WidgetRef ref, {
  String? slug,
  String? sender,
}) {
  if (slug != null) {
    return ref
            .watch(messageSourcesProvider)
            .value
            ?.where((source) => source.slug == slug)
            .firstOrNull
            ?.nameFor(context) ??
        slug;
  }
  return sender == null ? null : inlineName(sender);
}

/// One rule: what it ignores, of which bank, and what it hid so far (decision 0084).
class _IgnoredTile extends ConsumerWidget {
  const _IgnoredTile({required this.marker});

  final IgnoredMarker marker;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final bank = _bankName(
      context,
      ref,
      slug: marker.sourceSlug,
      sender: marker.sender,
    );
    final title = marker.wholeSender
        ? l10n.captureIgnoredSender(bank ?? l10n.notMineAnyBank)
        : [
            marker.card
                ? l10n.captureIgnoredCard(ltrIsolate(marker.value))
                : l10n.captureIgnoredPhrase(inlineName(marker.value)),
            bank ?? l10n.notMineAnyBank,
          ].join(' · ');
    final last = marker.lastHitAt;
    return ListTile(
      contentPadding: EdgeInsets.zero,
      title: Text(title),
      subtitle: Text(
        marker.hits > 0 && last != null
            ? l10n.captureIgnoredHits(
                marker.hits,
                DateWords.of(context).day(last, now: clock.now()),
              )
            : l10n.captureIgnoredNoHits,
      ),
      trailing: IconButton(
        icon: const Icon(Icons.close),
        tooltip: l10n.captureIgnoredRemove,
        onPressed: () async {
          try {
            await ref.read(captureApiProvider).unignore(marker.id);
            ref.invalidate(captureIgnoredProvider);
            if (context.mounted) {
              showSmartSpendNotice(context, l10n.captureIgnoredRemoved);
            }
          } on Object {
            if (context.mounted) {
              showSmartSpendNotice(context, l10n.captureSettingsFailed);
            }
          }
        },
      ),
    );
  }
}

/// Which bank a rule typed here belongs to: one from the catalog, or any bank.
class _BankChoice extends ConsumerWidget {
  const _BankChoice({required this.slug, required this.onChanged});

  final String? slug;
  final ValueChanged<String?> onChanged;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    return ListTile(
      contentPadding: EdgeInsets.zero,
      leading: const Icon(Icons.account_balance_rounded),
      title: Text(l10n.captureIgnoreBankLabel),
      subtitle: Text(
        _bankName(context, ref, slug: slug) ?? l10n.notMineAnyBank,
      ),
      onTap: () async {
        final picked = await pickMessageSource(
          context,
          current: slug,
          noneLabel: l10n.notMineAnyBank,
        );
        if (picked != null) onChanged(picked.isEmpty ? null : picked);
      },
    );
  }
}

/// A card by its digits and bank: «مش بتاعي» shows what it would ignore and asks once about what it recorded.
class _AddIgnoredCard extends ConsumerStatefulWidget {
  const _AddIgnoredCard();

  @override
  ConsumerState<_AddIgnoredCard> createState() => _AddIgnoredCardState();
}

class _AddIgnoredCardState extends ConsumerState<_AddIgnoredCard> {
  final _digits = TextEditingController();
  String? _bank;
  String? _error;

  @override
  void dispose() {
    _digits.dispose();
    super.dispose();
  }

  Future<void> _add() async {
    final l10n = AppLocalizations.of(context);
    final digits = _digits.text.trim();
    if (digits.length < 3 || digits.length > 4) {
      setState(() => _error = l10n.captureIgnoreDigitsNeeded);
      return;
    }
    setState(() => _error = null);
    final result = await showNotMineSheet(
      context,
      NotMineTarget.digits(digits, sourceSlug: _bank),
    );
    if (result == null || !mounted) return;
    _digits.clear();
    setState(() => _bank = null);
    showSmartSpendNotice(context, notMineNotice(l10n, result));
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          key: const ValueKey('ignore-digits'),
          controller: _digits,
          keyboardType: TextInputType.number,
          maxLength: 4,
          decoration: InputDecoration(
            labelText: l10n.captureIgnoreDigitsLabel,
            errorText: _error,
          ),
        ),
        _BankChoice(
          slug: _bank,
          onChanged: (slug) => setState(() => _bank = slug),
        ),
        SmartSpendButton(
          key: const ValueKey('ignore-card-add'),
          label: l10n.captureIgnoreAdd,
          variant: ButtonVariant.secondary,
          onPressed: _add,
        ),
      ],
    );
  }
}

/// A word or phrase only one card's messages carry, for a bank that writes no card number.
class _AddIgnoredPhrase extends ConsumerStatefulWidget {
  const _AddIgnoredPhrase();

  @override
  ConsumerState<_AddIgnoredPhrase> createState() => _AddIgnoredPhraseState();
}

class _AddIgnoredPhraseState extends ConsumerState<_AddIgnoredPhrase> {
  final _phrase = TextEditingController();
  String? _bank;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _phrase.dispose();
    super.dispose();
  }

  Future<void> _add() async {
    final l10n = AppLocalizations.of(context);
    final phrase = _phrase.text.trim();
    if (phrase.length < 3) {
      setState(() => _error = l10n.captureIgnorePhraseNeeded);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(captureApiProvider)
          .ignorePhrase(phrase, sourceSlug: _bank);
      _phrase.clear();
      ref.invalidate(captureIgnoredProvider);
      if (mounted) {
        setState(() => _bank = null);
        showSmartSpendNotice(context, l10n.captureIgnorePhraseDone);
      }
    } on ApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } on Object {
      if (mounted) setState(() => _error = l10n.captureSettingsFailed);
    }
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          key: const ValueKey('ignore-phrase'),
          controller: _phrase,
          maxLength: 60,
          decoration: InputDecoration(
            labelText: l10n.captureIgnorePhraseLabel,
            errorText: _error,
          ),
        ),
        _BankChoice(
          slug: _bank,
          onChanged: (slug) => setState(() => _bank = slug),
        ),
        SmartSpendButton(
          key: const ValueKey('ignore-phrase-add'),
          label: l10n.captureIgnorePhraseAdd,
          variant: ButtonVariant.secondary,
          busy: _busy,
          onPressed: _add,
        ),
      ],
    );
  }
}

class _DeleteMyData extends ConsumerStatefulWidget {
  const _DeleteMyData();

  @override
  ConsumerState<_DeleteMyData> createState() => _DeleteMyDataState();
}

class _DeleteMyDataState extends ConsumerState<_DeleteMyData> {
  bool _busy = false;

  Future<void> _delete() async {
    final l10n = AppLocalizations.of(context);
    final sure = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(l10n.captureDeleteConfirmTitle),
        content: Text(l10n.captureDeleteConfirmBody),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(l10n.captureDeleteCancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(l10n.captureDeleteConfirm),
          ),
        ],
      ),
    );
    if (sure != true || !mounted) return;
    setState(() => _busy = true);
    try {
      await ref.read(captureConnectorProvider).deleteMyData();
      if (mounted) showSmartSpendNotice(context, l10n.captureDeleted);
    } on Object {
      if (mounted) {
        showSmartSpendNotice(context, l10n.captureSettingsFailed);
      }
    }
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return SmartSpendButton(
      label: l10n.captureDeleteButton,
      variant: ButtonVariant.secondary,
      busy: _busy,
      onPressed: _delete,
    );
  }
}
