import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../ledger/ledger_providers.dart';
import '../wallets/message_source.dart';
import '../wallets/wallet_providers.dart';
import 'capture_api.dart';
import 'capture_controller.dart';

/// «مش بتاعي» (decision 0084): what would be ignored for [target] and, when payments were recorded from it, the one
/// question whether to delete them (with its account) or keep them. Returns what was done, or null when the person
/// went back; the caller says it with [notMineNotice].
Future<NotMineResult?> showNotMineSheet(
  BuildContext context,
  NotMineTarget target,
) => showSmartSpendSheet<NotMineResult>(
  context: context,
  scrollable: true,
  builder: (_) => _NotMineSheet(target: target),
);

/// The line a screen shows after «مش بتاعي».
String notMineNotice(AppLocalizations l10n, NotMineResult result) =>
    result.removed > 0
    ? l10n.notMineDoneRemoved(result.removed)
    : l10n.notMineDone;

class _NotMineSheet extends ConsumerStatefulWidget {
  const _NotMineSheet({required this.target});

  final NotMineTarget target;

  @override
  ConsumerState<_NotMineSheet> createState() => _NotMineSheetState();
}

class _NotMineSheetState extends ConsumerState<_NotMineSheet> {
  late Future<NotMinePreview> _preview;
  bool? _removing;
  String? _error;

  @override
  void initState() {
    super.initState();
    _preview = ref.read(captureApiProvider).ignoreTarget(widget.target);
  }

  Future<void> _ignore({required bool removePast}) async {
    setState(() {
      _removing = removePast;
      _error = null;
    });
    try {
      final result = await ref
          .read(captureApiProvider)
          .ignoreAccount(widget.target, removePast: removePast);
      unawaited(SmartSpendHaptics.success());
      ref
        ..invalidate(captureIgnoredProvider)
        ..invalidate(capturePendingProvider)
        ..invalidate(walletsProvider);
      if (result.removed > 0 || result.walletRemoved) refreshLedger(ref);
      if (mounted) Navigator.of(context).pop(result);
    } on ApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } on ApiNetworkException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } finally {
      if (mounted) setState(() => _removing = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        SmartSpendSpacing.screen,
        0,
        SmartSpendSpacing.screen,
        SmartSpendSpacing.xl,
      ),
      child: FutureBuilder<NotMinePreview>(
        future: _preview,
        builder: (context, snapshot) {
          if (snapshot.hasError) {
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                InlineMessage(switch (snapshot.error) {
                  ApiException(:final message) => message,
                  ApiNetworkException(:final message) => message,
                  _ => l10n.notMineLoadFailed,
                }),
                const SizedBox(height: SmartSpendSpacing.md),
                SmartSpendButton(
                  label: l10n.retry,
                  variant: ButtonVariant.secondary,
                  onPressed: () => setState(() {
                    _preview = ref
                        .read(captureApiProvider)
                        .ignoreTarget(widget.target);
                  }),
                ),
                const SizedBox(height: SmartSpendSpacing.sm),
                SmartSpendButton(
                  label: l10n.notMineCancel,
                  variant: ButtonVariant.quiet,
                  onPressed: () => Navigator.of(context).pop(),
                ),
              ],
            );
          }
          final preview = snapshot.data;
          if (preview == null) {
            return const Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Skeleton(height: 28, radius: SmartSpendRadii.sm),
                SizedBox(height: SmartSpendSpacing.md),
                Skeleton(height: 72, radius: SmartSpendRadii.md),
                SizedBox(height: SmartSpendSpacing.md),
                Skeleton(height: 48, radius: SmartSpendRadii.md),
              ],
            );
          }
          return _Filled(
            preview: preview,
            removing: _removing,
            error: _error,
            onIgnore: _ignore,
          );
        },
      ),
    );
  }
}

class _Filled extends ConsumerWidget {
  const _Filled({
    required this.preview,
    required this.removing,
    required this.error,
    required this.onIgnore,
  });

  final NotMinePreview preview;

  /// Which choice is being sent, while one is.
  final bool? removing;
  final String? error;
  final Future<void> Function({required bool removePast}) onIgnore;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    final sources =
        ref.watch(messageSourcesProvider).value ?? const <MessageSource>[];
    final bank = switch ((preview.sourceSlug, preview.sender)) {
      (final String slug, _) =>
        sources
                .where((source) => source.slug == slug)
                .firstOrNull
                ?.nameFor(context) ??
            slug,
      (null, final String sender) => inlineName(sender),
      _ => l10n.notMineAnyBank,
    };
    final digits = preview.digits.map(ltrIsolate).join(' / ');
    final mark = preview.mark == null ? null : inlineName(preview.mark!);
    final title = switch (preview.walletName) {
      final String name => l10n.notMineTitleAccount(inlineName(name)),
      null when preview.wholeSender => l10n.notMineTitleSender(bank),
      _ => l10n.notMineTitleCard(digits),
    };
    final what = [
      if (preview.wholeSender)
        l10n.notMineWhatSender(bank)
      else if (preview.digits.isNotEmpty)
        l10n.notMineWhatDigits(bank, digits),
      if (mark != null)
        preview.digits.isEmpty
            ? l10n.notMineWhatMark(bank, mark)
            : l10n.notMineWhatAlsoMark(mark),
    ].join(' ');
    final busy = removing != null;
    final past = preview.pastCount > 0;
    final error = this.error;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(title, style: textTheme.titleLarge),
        const SizedBox(height: SmartSpendSpacing.sm),
        Text(
          what,
          style: textTheme.bodyMedium?.copyWith(color: colors.foreground),
        ),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(
          l10n.notMineKeepsTransfers,
          style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
        ),
        const SizedBox(height: SmartSpendSpacing.md),
        InlineMessage(l10n.notMineSupplementary, tone: MessageTone.warning),
        const SizedBox(height: SmartSpendSpacing.lg),
        if (past) ...[
          Text(
            [
              l10n.notMinePastCount(preview.pastCount),
              if (preview.moneyOut > 0)
                l10n.notMinePastOut(moneyText(context, preview.moneyOut)),
            ].join(' '),
            style: textTheme.titleSmall,
          ),
          const SizedBox(height: SmartSpendSpacing.xs),
          Text(l10n.notMinePastQuestion, style: textTheme.bodyMedium),
          const SizedBox(height: SmartSpendSpacing.md),
        ],
        if (error != null) ...[
          InlineMessage(error),
          const SizedBox(height: SmartSpendSpacing.md),
        ],
        if (past) ...[
          SmartSpendButton(
            key: const ValueKey('not-mine-remove'),
            label: preview.walletId == null
                ? l10n.notMineRemove
                : l10n.notMineRemoveWithAccount,
            variant: ButtonVariant.destructive,
            busy: removing == true,
            onPressed: busy ? null : () => onIgnore(removePast: true),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendButton(
            key: const ValueKey('not-mine-keep'),
            label: l10n.notMineKeep,
            variant: ButtonVariant.secondary,
            busy: removing == false,
            onPressed: busy ? null : () => onIgnore(removePast: false),
          ),
        ] else
          SmartSpendButton(
            key: const ValueKey('not-mine-confirm'),
            label: l10n.notMineConfirm,
            busy: busy,
            onPressed: busy ? null : () => onIgnore(removePast: false),
          ),
        const SizedBox(height: SmartSpendSpacing.sm),
        SmartSpendButton(
          label: l10n.notMineCancel,
          variant: ButtonVariant.quiet,
          onPressed: busy ? null : () => Navigator.of(context).pop(),
        ),
        const SizedBox(height: SmartSpendSpacing.md),
        Text(
          l10n.notMineUndo,
          style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
        ),
      ],
    );
  }
}
