import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/preferences.dart';
import '../../l10n/app_localizations.dart';
import 'push_notification_service.dart';

/// How often the offer may come back after «مش دلوقتي», and how many times in all.
const pushOfferGap = Duration(days: 7);
const pushOfferLimit = 3;

/// Waits for the saved notice (and its undo) to finish before offering, so the sheet never covers it. Tests wait none.
final pushOfferDelayProvider = Provider<Duration>(
  (ref) => const Duration(seconds: 5),
);

/// Whether a phone that does not allow notifications yet may be offered them now.
bool mayOfferPush(DevicePreferences preferences, DateTime now) {
  if (preferences.pushOfferCount >= pushOfferLimit) return false;
  final last = preferences.pushOfferedAt;
  return last == null || now.difference(last) >= pushOfferGap;
}

/// After a saved recording: if the phone does not let the app notify yet (every new install on Android 13 and newer,
/// and iOS until asked), says what notifications bring and then lets the phone ask. Android's own guidance: ask in
/// context, when the person sees what the notifications are for. A no is respected for a week, three times at most;
/// Settings › Notifications can turn them on any time.
Future<void> offerPushAfterSave(BuildContext context, WidgetRef ref) async {
  await Future<void>.delayed(ref.read(pushOfferDelayProvider));
  if (!context.mounted) return;
  // Something else is on top (a question about the save, another sheet): this time is not the right one.
  if (ModalRoute.of(context)?.isCurrent == false) return;

  final push = ref.read(pushNotificationServiceProvider);
  if (await push.permission() != PushPermission.notGranted) return;

  final store = ref.read(preferencesStoreProvider);
  final preferences = await store.read();
  final now = clock.now();
  if (!mayOfferPush(preferences, now)) return;
  // Counted before the sheet shows, so a closed app never makes it come back early.
  await store.write(
    preferences.copyWith(
      pushOfferCount: preferences.pushOfferCount + 1,
      pushOfferedAt: now,
    ),
  );
  if (!context.mounted) return;

  final accepted = await showSmartSpendSheet<bool>(
    context: context,
    scrollable: true,
    builder: (context) => const PushOfferSheet(),
  );
  if (accepted != true || !context.mounted) return;
  final l10n = AppLocalizations.of(context);
  final granted = await push.requestPermission();
  final latest = await store.read();
  if (latest.pushPermissionDenied != !granted) {
    await store.write(latest.copyWith(pushPermissionDenied: !granted));
  }
  if (!granted && context.mounted) {
    showSmartSpendNotice(
      context,
      l10n.notificationPermissionStillOff,
      actionLabel: l10n.notificationPermissionOpenSettings,
      onAction: () => unawaited(push.openNotificationSettings()),
    );
  }
}

class PushOfferSheet extends StatelessWidget {
  const PushOfferSheet({super.key});

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final l10n = AppLocalizations.of(context);

    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: SmartSpendSpacing.screen,
        vertical: SmartSpendSpacing.lg,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Center(
            child: Container(
              width: 56,
              height: 56,
              decoration: BoxDecoration(
                color: colors.accent.withValues(alpha: 0.12),
                shape: BoxShape.circle,
              ),
              child: Icon(
                Icons.notifications_active_rounded,
                size: 28,
                color: colors.accent,
              ),
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.lg),
          Text(
            l10n.pushOfferTitle,
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.titleLarge!
                .copyWith(color: colors.foreground),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          Text(
            l10n.pushOfferBody,
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.bodyMedium!
                .copyWith(color: colors.mutedForeground, height: 1.5),
          ),
          const SizedBox(height: SmartSpendSpacing.xl),
          SmartSpendButton(
            label: l10n.pushOfferAllow,
            onPressed: () => Navigator.of(context).pop(true),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendButton(
            label: l10n.monNotNow,
            variant: ButtonVariant.quiet,
            onPressed: () => Navigator.of(context).pop(false),
          ),
        ],
      ),
    );
  }
}
