import 'package:flutter/material.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import 'ios_ui_labels.dart';

/// The pictures of the iPhone setup (decision 0069): the parts of the Shortcuts app the person has to touch, drawn
/// here in the app's own colours with iOS's words in the iPhone's language, and a ring where to tap. Drawn rather
/// than screenshots, so the shortcut's word and the language follow the person, and nothing goes stale with a file.

/// The word a shortcut looks for, as a small tile.
class WordBadge extends StatelessWidget {
  const WordBadge({super.key, required this.word});

  final String word;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: SmartSpendSpacing.sm,
        vertical: SmartSpendSpacing.xs,
      ),
      decoration: BoxDecoration(
        color: colors.accent.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
      ),
      child: Text(
        ltrIsolate(word),
        style: Theme.of(context).textTheme.titleMedium
            ?.copyWith(color: colors.accent),
      ),
    );
  }
}

/// One shape of message a word catches: a check, what kind of messages, and an example with the word marked.
class ShapeCard extends StatelessWidget {
  const ShapeCard({
    super.key,
    required this.word,
    required this.shape,
    required this.selected,
    required this.working,
    required this.common,
    required this.onTap,
  });

  final String word;
  final (String, String) shape;
  final bool selected;
  final bool working;
  final bool common;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final (title, example) = shape;
    final at = example.indexOf(word);
    final latin = RegExp(r'^[A-Za-z]').hasMatch(example);
    return Semantics(
      button: true,
      selected: selected,
      child: Material(
        color: selected
            ? colors.accent.withValues(alpha: 0.12)
            : colors.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(SmartSpendRadii.lg),
          side: BorderSide(
            color: selected ? colors.accent : colors.border,
            width: selected ? 2 : 1,
          ),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(SmartSpendRadii.lg),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(SmartSpendSpacing.md),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Icon(
                      selected
                          ? Icons.check_circle_rounded
                          : Icons.radio_button_unchecked_rounded,
                      color: selected ? colors.accent : colors.mutedForeground,
                    ),
                    const SizedBox(width: SmartSpendSpacing.sm),
                    Expanded(child: Text(title, style: textTheme.titleSmall)),
                    if (working)
                      StatusTag(l10n.iosShapeWorking)
                    else if (common)
                      StatusTag(l10n.iosShapeCommon),
                  ],
                ),
                const SizedBox(height: SmartSpendSpacing.sm),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: SmartSpendSpacing.md,
                    vertical: SmartSpendSpacing.sm,
                  ),
                  decoration: BoxDecoration(
                    color: colors.surfaceRaised,
                    borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                  ),
                  child: Directionality(
                    textDirection: latin
                        ? TextDirection.ltr
                        : TextDirection.rtl,
                    child: Text.rich(
                      at < 0
                          ? TextSpan(text: example)
                          : TextSpan(
                              children: [
                                TextSpan(text: example.substring(0, at)),
                                TextSpan(
                                  text: word,
                                  style: textTheme.titleSmall?.copyWith(
                                    color: colors.warning,
                                    backgroundColor: colors.warning.withValues(
                                      alpha: 0.16,
                                    ),
                                  ),
                                ),
                                TextSpan(
                                  text: example.substring(at + word.length),
                                ),
                              ],
                            ),
                      style: textTheme.bodyMedium,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// A dark panel like the Shortcuts app's, left to right like iOS's own words in it.
class _Panel extends StatelessWidget {
  const _Panel({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return ExcludeSemantics(
      child: Directionality(
        textDirection: TextDirection.ltr,
        child: Container(
          padding: const EdgeInsets.all(SmartSpendSpacing.md),
          decoration: BoxDecoration(
            color: colors.surfaceRaised,
            borderRadius: BorderRadius.circular(SmartSpendRadii.lg),
            border: Border.all(color: colors.border),
          ),
          child: child,
        ),
      ),
    );
  }
}

/// A ring where to tap.
class _Ring extends StatelessWidget {
  const _Ring({required this.child, this.good = false});

  final Widget child;
  final bool good;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return Container(
      padding: const EdgeInsets.all(SmartSpendSpacing.xs),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(SmartSpendRadii.pill),
        border: Border.all(
          color: good ? colors.accent : colors.warning,
          width: 3,
        ),
      ),
      child: child,
    );
  }
}

/// iOS's switch, on or off.
class _Switch extends StatelessWidget {
  const _Switch({required this.on});

  final bool on;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return Container(
      width: SmartSpendSpacing.xxl * 1.6,
      height: SmartSpendSpacing.xxl,
      padding: const EdgeInsets.all(SmartSpendSpacing.xs / 2),
      alignment: on ? Alignment.centerRight : Alignment.centerLeft,
      decoration: BoxDecoration(
        color: on ? colors.accent : colors.border,
        borderRadius: BorderRadius.circular(SmartSpendRadii.pill),
      ),
      child: Container(
        width: SmartSpendSpacing.xxl - SmartSpendSpacing.xs,
        decoration: BoxDecoration(
          color: colors.foreground,
          shape: BoxShape.circle,
        ),
      ),
    );
  }
}

/// The trigger's first lines: "When I receive a message where", then "Message contains" and the word.
class _Trigger extends StatelessWidget {
  const _Trigger({
    required this.word,
    required this.labels,
    this.ringArrow = false,
  });

  final String word;
  final IosUiLabels labels;
  final bool ringArrow;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final arrow = Icon(Icons.chevron_right_rounded, color: colors.info);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: SmartSpendSpacing.xs,
          children: [
            Text(labels.whenIReceive, style: textTheme.bodyLarge),
            if (ringArrow) _Ring(child: arrow) else arrow,
          ],
        ),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text.rich(
          TextSpan(
            children: [
              TextSpan(
                text: labels.message,
                style: textTheme.bodyMedium?.copyWith(color: colors.info),
              ),
              TextSpan(text: ' ${labels.contains} '),
              TextSpan(
                text: word,
                style: textTheme.bodyMedium?.copyWith(color: colors.info),
              ),
            ],
          ),
          style: textTheme.bodyMedium?.copyWith(color: colors.mutedForeground),
        ),
      ],
    );
  }
}

/// The sheet a shared shortcut opens with: its tile and the Add Shortcut button, ringed.
class AddShortcutPicture extends StatelessWidget {
  const AddShortcutPicture({
    super.key,
    required this.word,
    required this.labels,
  });

  final String word;
  final IosUiLabels labels;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    return _Panel(
      child: Column(
        children: [
          Container(
            width: SmartSpendSpacing.xxl * 5,
            padding: const EdgeInsets.all(SmartSpendSpacing.md),
            decoration: BoxDecoration(
              color: colors.accent.withValues(alpha: 0.6),
              borderRadius: BorderRadius.circular(SmartSpendRadii.md),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(
                  Icons.account_balance_wallet_outlined,
                  color: colors.foreground,
                ),
                const SizedBox(height: SmartSpendSpacing.sm),
                Text('SmartSpend $word', style: textTheme.titleSmall),
              ],
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.lg),
          _Ring(
            child: Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(
                vertical: SmartSpendSpacing.md,
              ),
              decoration: BoxDecoration(
                color: colors.info,
                borderRadius: BorderRadius.circular(SmartSpendRadii.pill),
              ),
              child: Text(
                '+ ${labels.addShortcut}',
                textAlign: TextAlign.center,
                style: textTheme.titleSmall?.copyWith(color: colors.background),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Three numbered taps in the shortcut: Edit, the arrow next to "where", the Automation switch.
class TurnOnPictures extends StatelessWidget {
  const TurnOnPictures({super.key, required this.word, required this.labels});

  final String word;
  final IosUiLabels labels;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    Widget step(int number, String text, Widget picture) => Padding(
      padding: const EdgeInsets.only(bottom: SmartSpendSpacing.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              CircleAvatar(
                radius: SmartSpendSpacing.md,
                backgroundColor: colors.warning,
                child: Text(
                  '$number',
                  style: textTheme.labelLarge?.copyWith(
                    color: colors.background,
                  ),
                ),
              ),
              const SizedBox(width: SmartSpendSpacing.sm),
              Expanded(child: Text(text, style: textTheme.titleSmall)),
            ],
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          picture,
        ],
      ),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        step(
          1,
          l10n.iosSetupTapEdit('SmartSpend $word', labels.edit),
          _Panel(
            child: Row(
              children: [
                Icon(Icons.chevron_left_rounded, color: colors.foreground),
                Expanded(
                  child: Text(
                    'SmartSpend $word',
                    textAlign: TextAlign.center,
                    style: textTheme.titleSmall,
                  ),
                ),
                _Ring(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: SmartSpendSpacing.sm,
                    ),
                    child: Text(labels.edit, style: textTheme.titleSmall),
                  ),
                ),
              ],
            ),
          ),
        ),
        step(
          2,
          l10n.iosSetupTapWhere,
          _Panel(
            child: _Trigger(word: word, labels: labels, ringArrow: true),
          ),
        ),
        step(
          3,
          l10n.iosSetupTapAutomation(labels.automation),
          _Panel(
            child: Row(
              children: [
                Expanded(
                  child: Text(labels.automation, style: textTheme.bodyLarge),
                ),
                const _Ring(child: _Switch(on: false)),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// What it should look like: Automation on, Confirm Before Run off.
class CheckPicture extends StatelessWidget {
  const CheckPicture({super.key, required this.word, required this.labels});

  final String word;
  final IosUiLabels labels;

  @override
  Widget build(BuildContext context) {
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    return _Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _Trigger(word: word, labels: labels),
          Divider(color: colors.border, height: SmartSpendSpacing.xl),
          Row(
            children: [
              Expanded(
                child: Text(labels.automation, style: textTheme.bodyLarge),
              ),
              const _Ring(good: true, child: _Switch(on: true)),
            ],
          ),
          Divider(color: colors.border, height: SmartSpendSpacing.xl),
          Row(
            children: [
              Expanded(
                child: Text(
                  labels.confirmBeforeRun,
                  style: textTheme.bodyLarge,
                ),
              ),
              const _Switch(on: false),
            ],
          ),
        ],
      ),
    );
  }
}

/// The banner iOS shows each time an automation runs.
class RunningBannerPicture extends StatelessWidget {
  const RunningBannerPicture({super.key, required this.labels});

  final IosUiLabels labels;

  @override
  Widget build(BuildContext context) {
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    return _Panel(
      child: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(SmartSpendSpacing.sm),
            decoration: BoxDecoration(
              color: colors.ai,
              borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
            ),
            child: Icon(Icons.layers_rounded, color: colors.foreground),
          ),
          const SizedBox(width: SmartSpendSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(labels.shortcuts, style: textTheme.titleSmall),
                Text(labels.running, style: textTheme.bodyMedium),
              ],
            ),
          ),
          Text(
            labels.now,
            style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
        ],
      ),
    );
  }
}
