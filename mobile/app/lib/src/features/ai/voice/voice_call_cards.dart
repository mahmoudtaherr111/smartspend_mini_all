import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../../l10n/app_localizations.dart';
import 'voice_call_state.dart';
import 'voice_protocol.dart';

/// Whether [route] is a screen of the Flutter router; a guide card shows its button only then.
typedef RouteExists = bool Function(String route);

/// One card of the call: a figure from the user's records (fact), a draft waiting for «تأكيد» or «إلغاء», the steps
/// of a guide, or a market price with its source and time. A kind this build does not know never reaches here
/// (`parseVoiceCard` drops it).
class CallCardView extends StatelessWidget {
  const CallCardView({
    super.key,
    required this.entry,
    required this.onConfirm,
    required this.onCancel,
    required this.routeExists,
    required this.onOpenRoute,
  });

  final CallCardEntry entry;
  final void Function(String draftId) onConfirm;
  final void Function(String draftId) onCancel;
  final RouteExists routeExists;
  final void Function(String route) onOpenRoute;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final card = entry.card;
    final Widget body = switch (card) {
      VoiceFactCard() => _fact(context, card, textTheme, colors),
      VoiceDraftCard() => _draft(context, card, l10n, textTheme, colors),
      VoiceGuideCard() => _guide(context, card, l10n, textTheme, colors),
      VoicePriceCard() => _price(context, card, l10n, textTheme, colors),
    };
    return Container(
      padding: const EdgeInsets.all(SmartSpendSpacing.md),
      decoration: BoxDecoration(
        color: colors.surfaceRaised,
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
        border: Border.all(
          color:
              card is VoiceDraftCard && card.status == VoiceDraftStatus.pending
              ? colors.warning
              : colors.border,
        ),
      ),
      child: body,
    );
  }

  /// Money when the unit says so (or there is none); any other unit (a percentage, grams) is a plain number.
  static String _figure(BuildContext context, double value, String? unit) {
    final isMoney =
        unit == null ||
        unit.contains('ج.م') ||
        unit.contains('جنيه') ||
        unit.toUpperCase().contains('EGP');
    if (isMoney) return moneyText(context, value);
    return '${moneyDigits(value)} $unit';
  }

  Widget _row(
    BuildContext context,
    String label,
    String value, {
    String? note,
  }) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: SmartSpendSpacing.xs),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  label,
                  style: textTheme.bodyMedium?.copyWith(
                    color: colors.foreground,
                  ),
                ),
                if (note != null)
                  Text(
                    note,
                    style: textTheme.bodySmall?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(width: SmartSpendSpacing.md),
          Text(
            value,
            style: textTheme.titleSmall?.copyWith(color: colors.foreground),
          ),
        ],
      ),
    );
  }

  Widget _fact(
    BuildContext context,
    VoiceFactCard card,
    TextTheme textTheme,
    SmartSpendColors colors,
  ) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          card.title,
          style: textTheme.titleSmall?.copyWith(color: colors.foreground),
        ),
        if (card.period != null)
          Text(
            card.period!,
            style: textTheme.labelMedium?.copyWith(
              color: colors.mutedForeground,
            ),
          ),
        const SizedBox(height: SmartSpendSpacing.xs),
        for (final item in card.items)
          _row(context, item.label, _figure(context, item.value, item.unit)),
        if (card.coverage != null)
          for (final note
              in card.coverage!
                  .split('\n')
                  .map((line) => line.trim())
                  .where((line) => line.isNotEmpty)) ...[
            const SizedBox(height: SmartSpendSpacing.xs),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(
                  Icons.info_outline,
                  size: 16,
                  color: colors.mutedForeground,
                ),
                const SizedBox(width: SmartSpendSpacing.xs),
                Expanded(
                  child: Text(
                    note,
                    style: textTheme.bodySmall?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
                ),
              ],
            ),
          ],
      ],
    );
  }

  Widget _draft(
    BuildContext context,
    VoiceDraftCard card,
    AppLocalizations l10n,
    TextTheme textTheme,
    SmartSpendColors colors,
  ) {
    final pending = card.status == VoiceDraftStatus.pending;
    final settled = switch (card.status) {
      VoiceDraftStatus.executing => (l10n.callDraftExecuting, colors.warning),
      VoiceDraftStatus.executed => (
        card.message ?? l10n.callDraftDone,
        colors.accent,
      ),
      VoiceDraftStatus.cancelled => (
        l10n.callDraftCancelled,
        colors.mutedForeground,
      ),
      VoiceDraftStatus.expired => (
        l10n.callDraftExpired,
        colors.mutedForeground,
      ),
      VoiceDraftStatus.failed => (
        card.message ?? l10n.callDraftFailed,
        colors.danger,
      ),
      _ => null,
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          card.title,
          style: textTheme.titleSmall?.copyWith(color: colors.foreground),
        ),
        const SizedBox(height: SmartSpendSpacing.xs),
        for (final item in card.items)
          _row(
            context,
            item.label,
            item.amount == null ? '' : moneyText(context, item.amount!),
            note: item.detail,
          ),
        if (card.total != null) ...[
          const Divider(),
          _row(context, l10n.callCardTotal, moneyText(context, card.total!)),
        ],
        if (pending) ...[
          if (card.requiresTap)
            Padding(
              padding: const EdgeInsets.only(bottom: SmartSpendSpacing.sm),
              child: Text(
                l10n.callDraftTapOnly,
                style: textTheme.bodySmall?.copyWith(
                  color: colors.mutedForeground,
                ),
              ),
            ),
          const SizedBox(height: SmartSpendSpacing.sm),
          Row(
            children: [
              Expanded(
                child: SmartSpendButton(
                  label: l10n.callDraftCancel,
                  variant: ButtonVariant.secondary,
                  onPressed: () => onCancel(card.draftId),
                ),
              ),
              const SizedBox(width: SmartSpendSpacing.sm),
              Expanded(
                child: SmartSpendButton(
                  label: l10n.callDraftConfirm,
                  onPressed: () => onConfirm(card.draftId),
                ),
              ),
            ],
          ),
        ] else if (settled != null) ...[
          const SizedBox(height: SmartSpendSpacing.sm),
          Semantics(
            liveRegion: true,
            child: Text(
              settled.$1,
              style: textTheme.labelLarge?.copyWith(color: settled.$2),
            ),
          ),
        ],
      ],
    );
  }

  Widget _guide(
    BuildContext context,
    VoiceGuideCard card,
    AppLocalizations l10n,
    TextTheme textTheme,
    SmartSpendColors colors,
  ) {
    final route = card.route;
    final canOpen = route != null && routeExists(route);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          card.title,
          style: textTheme.titleSmall?.copyWith(color: colors.foreground),
        ),
        const SizedBox(height: SmartSpendSpacing.xs),
        for (var i = 0; i < card.steps.length; i++)
          Padding(
            padding: const EdgeInsets.symmetric(
              vertical: SmartSpendSpacing.xs / 2,
            ),
            child: Text(
              '${i + 1}. ${card.steps[i]}',
              style: textTheme.bodyMedium?.copyWith(color: colors.foreground),
            ),
          ),
        if (canOpen) ...[
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendButton(
            label: l10n.callGuideOpen,
            variant: ButtonVariant.secondary,
            onPressed: () => onOpenRoute(route),
          ),
        ],
      ],
    );
  }

  Widget _price(
    BuildContext context,
    VoicePriceCard card,
    AppLocalizations l10n,
    TextTheme textTheme,
    SmartSpendColors colors,
  ) {
    final time = card.asOfTime;
    final asOf = time == null
        ? null
        : l10n.callPriceAsOf(DateFormat.Hm().format(time.toLocal()));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          card.title,
          style: textTheme.titleSmall?.copyWith(color: colors.foreground),
        ),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(
          '${moneyDigits(card.value)} ${card.unit}',
          style: textTheme.titleMedium?.copyWith(color: colors.foreground),
        ),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(
          [l10n.callPriceSource(inlineName(card.source)), ?asOf].join(' · '),
          style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
        ),
      ],
    );
  }
}
