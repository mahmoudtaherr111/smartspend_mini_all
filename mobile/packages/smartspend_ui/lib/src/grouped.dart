import 'package:flutter/material.dart';

import 'haptics.dart';
import 'theme.dart';
import 'tokens.dart';

/// Rows grouped on one rounded surface under a quiet title (design brief §2): settings, a wallet's actions, the
/// More tab. Rows are separated by hairlines that start after their icon.
class GroupedSection extends StatelessWidget {
  const GroupedSection({super.key, this.title, required this.children});

  final String? title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (title != null)
          Padding(
            padding: const EdgeInsetsDirectional.only(
              start: SmartSpendSpacing.lg,
              bottom: SmartSpendSpacing.sm,
              top: SmartSpendSpacing.lg,
            ),
            child: Semantics(
              header: true,
              child: Text(
                title!,
                style: Theme.of(context).textTheme.labelLarge
                    ?.copyWith(color: colors.mutedForeground),
              ),
            ),
          ),
        Card(
          clipBehavior: Clip.antiAlias,
          child: Column(
            children: [
              for (final (index, child) in children.indexed) ...[
                if (index > 0)
                  Divider(
                    height: 1,
                    indent: 64,
                    endIndent: 0,
                    color: colors.border,
                  ),
                child,
              ],
            ],
          ),
        ),
      ],
    );
  }
}

/// A titled card for content that is not a list of rows: a chart, a few sentences.
class GroupedCard extends StatelessWidget {
  const GroupedCard({super.key, this.title, required this.child});

  final String? title;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (title != null) ...[
              Semantics(
                header: true,
                child: Text(
                  title!,
                  style: Theme.of(context).textTheme.titleMedium
                      ?.copyWith(color: colors.foreground),
                ),
              ),
              const SizedBox(height: SmartSpendSpacing.md),
            ],
            child,
          ],
        ),
      ),
    );
  }
}

/// One row of a [GroupedSection]: a tinted icon tile, a title and an optional detail, and what is at the far end
/// (a switch, or a chevron when it opens a screen). A [value] such as a balance sits before the chevron, and moves
/// under the title when the text is large, so the title keeps the row's width.
class GroupedRow extends StatelessWidget {
  const GroupedRow({
    super.key,
    required this.icon,
    required this.title,
    this.subtitle,
    this.tint,
    this.value,
    this.trailing,
    this.onTap,
    this.destructive = false,
  });

  final IconData icon;
  final String title;
  final String? subtitle;

  /// The icon's colour, and its tile's at low strength; the accent by default.
  final Color? tint;

  /// A figure that belongs to the row, such as a wallet's balance.
  final Widget? value;
  final Widget? trailing;
  final VoidCallback? onTap;

  /// Signing out, deleting: the danger colour, never a chevron.
  final bool destructive;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final color = destructive ? colors.danger : (tint ?? colors.accent);
    // The same threshold as StatTileRow: from about 1.5 times the text size, the value goes under the title.
    final large = MediaQuery.textScalerOf(context).scale(10) > 15;
    final value = this.value;
    final end =
        trailing ??
        (onTap != null && !destructive
            ? Icon(Icons.chevron_right_rounded, color: colors.mutedForeground)
            : null);
    return MergeSemantics(
      child: InkWell(
        onTap: onTap == null
            ? null
            : () {
                SmartSpendHaptics.selection();
                onTap!();
              },
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 60),
          child: Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: SmartSpendSpacing.lg,
              vertical: SmartSpendSpacing.sm,
            ),
            child: Row(
              children: [
                Container(
                  width: 36,
                  height: 36,
                  decoration: BoxDecoration(
                    color: color.withValues(alpha: 0.14),
                    borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
                  ),
                  child: Icon(icon, size: 20, color: color),
                ),
                const SizedBox(width: SmartSpendSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        style: textTheme.titleMedium?.copyWith(
                          color: destructive ? colors.danger : null,
                        ),
                      ),
                      if (subtitle != null)
                        Text(
                          subtitle!,
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                      if (value != null && large)
                        Padding(
                          padding: const EdgeInsets.only(
                            top: SmartSpendSpacing.xs,
                          ),
                          child: value,
                        ),
                    ],
                  ),
                ),
                if (value != null && !large) ...[
                  const SizedBox(width: SmartSpendSpacing.sm),
                  // A long value («+ 850 EGP (owes you)») shares the row with the title instead of pushing past
                  // its edge; it gets at most as much room as the title.
                  Flexible(child: value),
                ],
                if (end != null) ...[
                  const SizedBox(width: SmartSpendSpacing.sm),
                  end,
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Moves between months (FND-07): the previous one at the start, the label, and the next one at the end, which is
/// disabled on the current month. The months themselves come from the server (mobile rule 8). When [onPickMonth] is
/// set, tapping the label opens a year-and-month picker so old months are reached in three taps.
class MonthSwitcher extends StatelessWidget {
  const MonthSwitcher({
    super.key,
    required this.label,
    this.subtitle,
    required this.onPrevious,
    required this.onNext,
    required this.previousTooltip,
    required this.nextTooltip,
    this.onPickMonth,
    this.pickTooltip,
  });

  final String label;
  final String? subtitle;
  final VoidCallback? onPrevious;

  /// Null on the current month.
  final VoidCallback? onNext;
  final String previousTooltip;
  final String nextTooltip;
  final VoidCallback? onPickMonth;
  final String? pickTooltip;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    void tap(VoidCallback? action) {
      if (action == null) return;
      SmartSpendHaptics.selection();
      action();
    }

    final Widget labelWidget = onPickMonth == null
        ? Text(
            label,
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.titleMedium,
          )
        : Semantics(
            button: true,
            label: pickTooltip ?? label,
            child: InkWell(
              onTap: () => tap(onPickMonth),
              borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 48),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: SmartSpendSpacing.sm,
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Flexible(
                        child: Text(
                          label,
                          textAlign: TextAlign.center,
                          overflow: TextOverflow.ellipsis,
                          style: Theme.of(context).textTheme.titleMedium,
                        ),
                      ),
                      const SizedBox(width: SmartSpendSpacing.xs),
                      Icon(
                        Icons.keyboard_arrow_down_rounded,
                        size: 20,
                        color: colors.mutedForeground,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          );

    return Row(
      children: [
        IconButton(
          tooltip: previousTooltip,
          onPressed: onPrevious == null ? null : () => tap(onPrevious),
          icon: const Icon(Icons.chevron_left_rounded),
        ),
        Expanded(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              labelWidget,
              if (subtitle case final String sub when sub.isNotEmpty)
                Text(
                  sub,
                  textAlign: TextAlign.center,
                  style: textTheme.bodySmall?.copyWith(
                    color: colors.mutedForeground,
                  ),
                ),
            ],
          ),
        ),
        IconButton(
          tooltip: nextTooltip,
          onPressed: onNext == null ? null : () => tap(onNext),
          icon: Icon(
            Icons.chevron_right_rounded,
            color: onNext == null ? colors.border : null,
          ),
        ),
      ],
    );
  }
}
