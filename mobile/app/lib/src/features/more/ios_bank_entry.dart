import 'dart:async';

import 'package:bank_capture/bank_capture.dart';
import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/preferences.dart';
import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';
import '../capture/capture_api.dart';
import '../capture/capture_controller.dart';
import '../capture/capture_review_screen.dart';
import '../capture/ios_setup_screen.dart';
import '../notifications/push_permission_offer.dart';

/// The iPhone's bank messages in the More tab (decision 0069): one thing at a time. A card that starts the setup
/// until it is started; then one row, which says what is next: answer about a new sender, finish a word, update a shortcut, wait for the first
/// message, or (once a shortcut ran) open the bank messages page.
class IosBankEntry extends ConsumerWidget {
  const IosBankEntry({super.key, required this.status});

  final CaptureStatus status;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final server = ref.watch(captureServerStatusProvider).value;
    final preferences = ref.watch(devicePreferencesProvider).value;
    final shortcuts =
        ref.watch(iosShortcutsProvider).value ?? const <IosShortcut>[];
    final runs = status.shortcutRuns ?? const <String, int>{};
    final versions = status.shortcutVersions ?? const <String, int>{};
    final renew =
        server?.automatic == true && (!server!.consented || !server.aiReading);
    final picked = preferences?.iosShortcutsPicked ?? const <String>[];
    final turnedOn = preferences?.iosShortcutsTurnedOn ?? const <String>[];

    if (!status.connected ||
        renew ||
        (runs.isEmpty &&
            picked.isEmpty &&
            turnedOn.isEmpty &&
            status.lastCaptureAt == null)) {
      return _StartCard(renew: renew && status.connected);
    }
    final outdated = shortcuts
        .where(
          (item) =>
              item.url != null &&
              runs.containsKey(item.word) &&
              // A run that told no version is no reason to ask for an update.
              (versions[item.word] ?? item.version) < item.version,
        )
        .firstOrNull;
    // An automation made by hand names no word; the phone still notes when its last message came.
    final lastRun = runs.values.fold<int?>(
      status.lastCaptureAt,
      (latest, at) => latest == null || at > latest ? at : latest,
    );
    final colors = context.smartSpendColors;
    final (
      dot,
      title,
      subtitle,
      target,
    ) = status.newSenders?.isNotEmpty ?? false
        ? (
            colors.warning,
            l10n.captureNewSendersTitle,
            l10n.captureNewSendersRow,
            CaptureReviewScreen.path,
          )
        : picked.isNotEmpty
        ? (
            colors.warning,
            l10n.iosEntryContinue(picked.first),
            l10n.iosEntryContinueBody,
            IosSetupScreen.pathForWord(picked.first),
          )
        : outdated != null
        ? (
            colors.warning,
            l10n.iosEntryUpdate(outdated.word),
            l10n.iosEntryUpdateBody,
            IosSetupScreen.pathForWord(outdated.word),
          )
        : lastRun == null
        ? (
            colors.info,
            l10n.iosEntryReady,
            l10n.iosEntryReadyBody,
            IosSetupScreen.donePath,
          )
        : (
            colors.accent,
            l10n.iosEntryRunning,
            l10n.iosEntryRunningBody(_when(context, lastRun)),
            CaptureReviewScreen.path,
          );
    return GroupedSection(
      children: [
        GroupedRow(
          key: const ValueKey('ios-bank-entry'),
          icon: Icons.sms_outlined,
          tint: dot,
          title: title,
          subtitle: subtitle,
          onTap: () => context.push(target),
        ),
      ],
    );
  }
}

String _when(BuildContext context, int millis) {
  final words = DateWords.of(context);
  final at = DateTime.fromMillisecondsSinceEpoch(millis);
  return '${words.day(at, now: clock.now())} ${words.clock(at)}';
}

/// Before anything is set up: what it does, how long it takes, and one button.
class _StartCard extends ConsumerWidget {
  const _StartCard({required this.renew});

  final bool renew;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    return GroupedCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Icon(Icons.sms_outlined, color: colors.accent),
              const SizedBox(width: SmartSpendSpacing.sm),
              Expanded(
                child: Text(
                  l10n.iosEntryStartTitle,
                  style: textTheme.titleMedium,
                ),
              ),
            ],
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          Text(
            renew ? l10n.captureRenewConsent : l10n.iosEntryStartBody,
            style: textTheme.bodyMedium?.copyWith(
              color: colors.mutedForeground,
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.xs),
          Text(
            l10n.iosEntryStartTime,
            style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          SmartSpendButton(
            key: const ValueKey('ios-bank-start'),
            label: l10n.iosEntryStart,
            onPressed: () async {
              await context.push(IosSetupScreen.path);
              if (!context.mounted) return;
              final updated = await ref.read(bankCaptureProvider).status();
              if (context.mounted && updated.connected) {
                unawaited(offerPushAfterSave(context, ref));
              }
            },
          ),
        ],
      ),
    );
  }
}
