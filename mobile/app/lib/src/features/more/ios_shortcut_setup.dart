import 'package:bank_capture/bank_capture.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';
import '../capture/capture_api.dart';
import '../capture/capture_controller.dart';

/// The iPhone's way in for bank messages, once capture is connected (decisions 0028 and 0061).
///
/// From iOS 27 a shortcut carries its automation, so the person does two things per word their bank writes: adds the
/// ready-made shortcut from its iCloud link, then turns on its Automation switch. iOS tells no app whether an
/// automation is on, so the proof is the shortcut running: the App Intent notes when each word's shortcut last ran,
/// and that word shows "on". Before iOS 27, or before the owner published the links, the manual steps stay.
class IosShortcutSetup extends ConsumerWidget {
  const IosShortcutSetup({super.key, required this.status});

  final CaptureStatus status;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final muted = textTheme.bodyMedium?.copyWith(
      color: context.smartSpendColors.mutedForeground,
    );
    final runs = status.shortcutRuns ?? const <String, int>{};
    final lastRun = runs.values.fold<int?>(
      null,
      (latest, at) => latest == null || at > latest ? at : latest,
    );
    final shortcuts = ref.watch(iosShortcutsProvider).value ?? const [];
    final published = shortcuts.where((item) => item.url != null).toList();
    final ready = (status.iosMajorVersion ?? 0) >= 27 && published.isNotEmpty;

    final steps = ready
        ? _ReadySteps(
            shortcuts: published,
            runs: runs,
            versions: status.shortcutVersions ?? const {},
          )
        : const _ManualSteps();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (lastRun != null) ...[
          Text(
            l10n.iosShortcutsRunning(_when(context, lastRun)),
            style: textTheme.titleSmall,
          ),
          const SizedBox(height: SmartSpendSpacing.xs),
          // Once a message came through, the steps fold away; they stay for adding another word.
          ExpansionTile(
            tilePadding: EdgeInsets.zero,
            childrenPadding: EdgeInsets.zero,
            title: Text(l10n.iosShortcutsSetupHow, style: muted),
            children: [steps],
          ),
        ] else
          steps,
      ],
    );
  }
}

/// "النهارده 9:41 م", from the phone's own record of when the shortcut ran.
String _when(BuildContext context, int millis) {
  final words = DateWords.of(context);
  final at = DateTime.fromMillisecondsSinceEpoch(millis);
  return '${words.day(at, now: DateTime.now())} ${words.clock(at)}';
}

/// iOS 27 with published links: two steps, and one row per word.
class _ReadySteps extends StatelessWidget {
  const _ReadySteps({
    required this.shortcuts,
    required this.runs,
    required this.versions,
  });

  final List<IosShortcut> shortcuts;
  final Map<String, int> runs;
  final Map<String, int> versions;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final muted = textTheme.bodyMedium?.copyWith(
      color: context.smartSpendColors.mutedForeground,
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(l10n.iosShortcutsReadyTitle, style: textTheme.titleSmall),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(l10n.iosShortcutsReadyStep1, style: textTheme.bodySmall),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(l10n.iosShortcutsReadyStep2, style: textTheme.bodySmall),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(l10n.iosShortcutsReadyStep3, style: textTheme.bodySmall),
        const SizedBox(height: SmartSpendSpacing.sm),
        for (final shortcut in shortcuts)
          _ShortcutRow(
            shortcut: shortcut,
            lastRun: runs[shortcut.word],
            version: versions[shortcut.word],
          ),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(l10n.iosShortcutsReadyHint, style: muted),
        // iOS 27 has no switch for the "Running…" banner of one automation; the one way is all of Shortcuts'.
        ExpansionTile(
          key: const ValueKey('shortcut-banner-help'),
          tilePadding: EdgeInsets.zero,
          childrenPadding: const EdgeInsets.only(bottom: SmartSpendSpacing.sm),
          title: Text(l10n.iosShortcutsBannerTitle, style: muted),
          children: [
            Text(l10n.iosShortcutsBannerBody, style: textTheme.bodySmall),
          ],
        ),
      ],
    );
  }
}

class _ShortcutRow extends StatelessWidget {
  const _ShortcutRow({
    required this.shortcut,
    required this.lastRun,
    required this.version,
  });

  final IosShortcut shortcut;
  final int? lastRun;
  final int? version;

  Future<void> _add(BuildContext context) async {
    final l10n = AppLocalizations.of(context);
    final opened = await launchUrl(
      shortcut.url!,
      mode: LaunchMode.externalApplication,
    );
    if (!opened && context.mounted) {
      showSmartSpendNotice(context, l10n.iosShortcutOpenFailed);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final lastRun = this.lastRun;
    final outdated =
        lastRun != null && version != null && version! < shortcut.version;
    return ListTile(
      contentPadding: EdgeInsets.zero,
      title: Wrap(
        spacing: SmartSpendSpacing.sm,
        runSpacing: SmartSpendSpacing.xs,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Text(l10n.iosShortcutWord(inlineName(shortcut.word))),
          if (shortcut.suggested) StatusTag(l10n.iosShortcutSuggested),
        ],
      ),
      // Before it runs, a line of the kind of message it catches, so the person picks the word their bank writes.
      subtitle: lastRun == null
          ? Text(l10n.iosShortcutExample(inlineName(shortcut.word)))
          : Text(
              outdated
                  ? l10n.iosShortcutNewer
                  : l10n.iosShortcutOn(_when(context, lastRun)),
            ),
      trailing: lastRun != null && !outdated
          ? null
          : TextButton(
              onPressed: () => _add(context),
              child: Text(
                outdated ? l10n.iosShortcutUpdate : l10n.iosShortcutAdd,
              ),
            ),
    );
  }
}

/// Before iOS 27, or before the links are published: the automation is made by hand.
class _ManualSteps extends ConsumerWidget {
  const _ManualSteps();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final muted = textTheme.bodyMedium?.copyWith(
      color: context.smartSpendColors.mutedForeground,
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(l10n.iosShortcutsGuideTitle, style: textTheme.titleSmall),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(l10n.iosShortcutsGuideIntro, style: muted),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(l10n.iosShortcutsGuideStep1, style: textTheme.bodySmall),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(l10n.iosShortcutsGuideStep2, style: textTheme.bodySmall),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(l10n.iosShortcutsGuideStep3, style: textTheme.bodySmall),
        const SizedBox(height: SmartSpendSpacing.md),
        SmartSpendButton(
          label: l10n.captureOpenShortcuts,
          variant: ButtonVariant.secondary,
          onPressed: () => ref.read(bankCaptureProvider).openAccessSettings(),
        ),
      ],
    );
  }
}
