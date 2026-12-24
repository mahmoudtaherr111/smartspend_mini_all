import 'package:bank_capture/bank_capture.dart';
import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';

/// Whether the phone has kept the notification listener away for a day although the access is granted.
bool captureAsleep(CaptureStatus status) {
  final seen = status.listenerSeenAt;
  return status.connected &&
      status.access == CaptureAccess.granted &&
      seen != null &&
      clock.now().millisecondsSinceEpoch - seen >
          const Duration(days: 1).inMilliseconds;
}

/// What keeps an Android phone from putting the app to sleep: its battery setting, which the phone can tell us, and the
/// maker's own list, which it cannot, so opening it is all we know.
class CaptureBackgroundSteps extends ConsumerWidget {
  const CaptureBackgroundSteps({super.key, required this.status});

  final CaptureStatus status;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final capture = ref.read(bankCaptureProvider);
    final battery = status.batteryUnrestricted;
    final autostart = status.autostartOpened;
    final asleep = captureAsleep(status);
    if (!asleep && battery != false && autostart != false) {
      return const SizedBox.shrink();
    }

    Future<void> open(Future<void> Function() screen) async {
      try {
        await screen();
      } on Object {
        if (context.mounted) {
          showSmartSpendNotice(context, l10n.captureSettingsFailed);
        }
      }
      ref.invalidate(captureStatusProvider);
    }

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: SmartSpendSpacing.sm),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.captureKeepRunningTitle, style: textTheme.titleSmall),
          Text(
            asleep
                ? l10n.captureSleeping(
                    DateWords.of(context).day(
                      DateTime.fromMillisecondsSinceEpoch(
                        status.listenerSeenAt!,
                      ),
                      now: clock.now(),
                    ),
                  )
                : l10n.captureKeepRunningBody,
            style: textTheme.bodySmall?.copyWith(
              color: asleep ? colors.warning : colors.mutedForeground,
            ),
          ),
          if (battery != null)
            _Step(
              done: battery,
              text: battery ? l10n.captureBatteryDone : l10n.captureBatteryStep,
              onTap: () => open(capture.openBatterySettings),
            ),
          if (autostart != null)
            _Step(
              done: autostart,
              text: autostart
                  ? l10n.captureAutostartDone
                  : status.maker == 'samsung'
                  ? l10n.captureAutostartSamsung
                  : l10n.captureAutostartStep,
              onTap: () => open(capture.openAutostartSettings),
            ),
        ],
      ),
    );
  }
}

class _Step extends StatelessWidget {
  const _Step({required this.done, required this.text, required this.onTap});

  final bool done;
  final String text;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => ListTile(
    contentPadding: EdgeInsets.zero,
    leading: Icon(
      done ? Icons.check_circle_outline_rounded : Icons.battery_alert_outlined,
      color: done
          ? context.smartSpendColors.accent
          : context.smartSpendColors.warning,
    ),
    title: Text(text, style: Theme.of(context).textTheme.bodyMedium),
    trailing: const Icon(Icons.chevron_right),
    onTap: onTap,
  );
}
