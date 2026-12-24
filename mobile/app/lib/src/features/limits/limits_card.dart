import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../plans/plan_providers.dart';
import 'limits_api.dart';
import 'limits_models.dart';

/// What is left of each limit that can refuse the person (REC-16), in recordings, minutes, messages and payments.
class LimitsCard extends ConsumerWidget {
  const LimitsCard({super.key, this.onlyWhenLow = false});

  /// The More tab shows the card only when it asks for something; the plan screen always does.
  final bool onlyWhenLow;

  static (IconData, String)? _titleOf(AppLocalizations l10n, String key) =>
      switch (key) {
        'recordings_day' => (Icons.edit_note_rounded, l10n.leftRecordingsDay),
        'recordings_month' => (
          Icons.edit_note_rounded,
          l10n.leftRecordingsMonth,
        ),
        'voice_month' => (Icons.mic_none_rounded, l10n.leftVoiceMonth),
        'chat_day' => (Icons.auto_awesome_outlined, l10n.leftChatDay),
        'chat_month' => (Icons.auto_awesome_outlined, l10n.leftChatMonth),
        'calls_day' => (Icons.call_outlined, l10n.leftCallsDay),
        'call_month' => (Icons.call_outlined, l10n.leftCallMonth),
        'bank_month' => (Icons.account_balance_outlined, l10n.leftBankMonth),
        // A limit this build has no words for.
        _ => null,
      };

  static String _detailOf(AppLocalizations l10n, PlanAllowance row) {
    final (limit, remaining) = (row.limit, row.remaining);
    if (limit == null || remaining == null) return l10n.appUnlimited;
    return switch (row.unit) {
      'percent' => l10n.leftPercent('$remaining'),
      'seconds' when remaining > 0 && remaining < 60 => l10n.leftSeconds(
        '$remaining',
      ),
      'seconds' => l10n.leftMinutes('${remaining ~/ 60}', '${limit ~/ 60}'),
      _ => l10n.leftOf('$remaining', '$limit'),
    };
  }

  static UpgradeLimitReason _reasonOf(PlanAllowance row) => switch (row.key) {
    'recordings_day' => UpgradeLimitReason.dailyEntries,
    'voice_month' => UpgradeLimitReason.voiceSeconds,
    'chat_month' => UpgradeLimitReason.aiTokens,
    _ => UpgradeLimitReason.general,
  };

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final rows = [
      for (final row
          in ref.watch(planAllowancesProvider).value ?? const <PlanAllowance>[])
        if (_titleOf(l10n, row.key) != null) row,
    ];
    final short =
        rows.where((row) => row.isExhausted).firstOrNull ??
        rows.where((row) => row.isLow).firstOrNull;
    if (rows.isEmpty || (onlyWhenLow && short == null)) {
      return const SizedBox.shrink();
    }
    final alarm = short == null
        ? null
        : short.isExhausted
        ? colors.danger
        : colors.warning;

    return Container(
      margin: const EdgeInsets.only(top: SmartSpendSpacing.md),
      padding: const EdgeInsets.all(SmartSpendSpacing.md),
      decoration: BoxDecoration(
        color: colors.surface,
        borderRadius: BorderRadius.circular(SmartSpendRadii.lg),
        border: Border.all(color: alarm ?? colors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Icon(
                Icons.speed_rounded,
                size: 20,
                color: alarm ?? colors.accent,
              ),
              const SizedBox(width: SmartSpendSpacing.sm),
              Expanded(
                child: Text(
                  l10n.leftTitle,
                  style: textTheme.titleSmall!.copyWith(
                    color: colors.foreground,
                  ),
                ),
              ),
              if (short != null && alarm != null) ...[
                const SizedBox(width: SmartSpendSpacing.xs),
                StatusTag(
                  short.isExhausted ? l10n.appLimitReached : l10n.appAlmostUsed,
                  color: alarm,
                ),
              ],
            ],
          ),
          for (final row in rows)
            if (!onlyWhenLow || row.isLow || row.isExhausted)
              if (_titleOf(l10n, row.key) case (final icon, final label)) ...[
                const SizedBox(height: SmartSpendSpacing.md),
                _QuotaRow(
                  icon: icon,
                  label: label,
                  detail: _detailOf(l10n, row),
                  fraction: row.usedFraction,
                  isLow: row.isLow || row.isExhausted,
                ),
              ],
          if (short != null && ref.watch(offersProProvider)) ...[
            const SizedBox(height: SmartSpendSpacing.md),
            SmartSpendButton(
              label: l10n.appUpgradeToPro,
              variant: ButtonVariant.secondary,
              onPressed: () => showUpgradePromptSheet(
                context: context,
                reason: short.isExhausted
                    ? _reasonOf(short)
                    : UpgradeLimitReason.general,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _QuotaRow extends StatelessWidget {
  const _QuotaRow({
    required this.icon,
    required this.label,
    required this.detail,
    required this.fraction,
    required this.isLow,
  });

  final IconData icon;
  final String label;
  final String detail;
  final double fraction;
  final bool isLow;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Expanded(
              child: Row(
                children: [
                  Icon(icon, size: 16, color: colors.mutedForeground),
                  const SizedBox(width: SmartSpendSpacing.xs),
                  Flexible(
                    child: Text(
                      label,
                      style: Theme.of(context).textTheme.titleSmall!
                          .copyWith(color: colors.foreground),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(width: SmartSpendSpacing.xs),
            Text(
              detail,
              style: Theme.of(context).textTheme.bodySmall!.copyWith(
                color: isLow ? colors.warning : colors.mutedForeground,
              ),
            ),
          ],
        ),
        const SizedBox(height: SmartSpendSpacing.xs),
        ClipRRect(
          borderRadius: BorderRadius.circular(SmartSpendRadii.pill),
          child: LinearProgressIndicator(
            value: fraction,
            backgroundColor: colors.surfaceRaised,
            valueColor: AlwaysStoppedAnimation<Color>(
              isLow ? colors.warning : colors.accent,
            ),
            minHeight: 6,
          ),
        ),
      ],
    );
  }
}
