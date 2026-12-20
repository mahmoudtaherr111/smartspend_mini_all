import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../../l10n/app_localizations.dart';
import 'voice_call_controller.dart';
import 'voice_call_screen.dart';
import 'voice_call_state.dart';

/// The call, minimised: a bar above the tab bar while the person is elsewhere in the app. Tapping it opens the call;
/// its red button hangs up. Nothing shows when there is no call, or while the call screen itself is open.
class VoiceCallBar extends ConsumerWidget {
  const VoiceCallBar({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final call = ref.watch(voiceCallControllerProvider);
    if (!call.minimized || call.status == VoiceCallStatus.idle) {
      return const SizedBox.shrink();
    }
    final l10n = AppLocalizations.of(context);
    final assistant = callAssistant(context, ref);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final finished =
        call.status == VoiceCallStatus.ended || call.failure != null;
    final mood = callOrbMood(call);
    final accent = CallOrb.colorOf(colors, mood);

    return Material(
      color: colors.surfaceRaised,
      child: SafeArea(
        top: false,
        bottom: false,
        child: Row(
          children: [
            Expanded(
              child: Semantics(
                button: true,
                label: l10n.callBarOpen,
                excludeSemantics: true,
                child: InkWell(
                  onTap: () => openVoiceCallScreen(context),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(minHeight: 56),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: SmartSpendSpacing.screen,
                        vertical: SmartSpendSpacing.sm,
                      ),
                      child: Row(
                        children: [
                          Icon(CallOrb.iconOf(mood), color: accent),
                          const SizedBox(width: SmartSpendSpacing.md),
                          Expanded(
                            child: Text(
                              finished
                                  ? l10n.aiCallEnded
                                  : callStatusText(
                                      l10n,
                                      call,
                                      name: assistant.name,
                                      female: assistant.female,
                                    ),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: textTheme.titleSmall?.copyWith(
                                color: colors.foreground,
                              ),
                            ),
                          ),
                          if (!finished)
                            Text(
                              callClock(call.durationSeconds),
                              style: textTheme.labelLarge?.copyWith(
                                color: colors.mutedForeground,
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
            if (!finished)
              IconButton(
                constraints: const BoxConstraints(minWidth: 56, minHeight: 56),
                icon: Icon(Icons.call_end, color: colors.danger),
                tooltip: l10n.callEnd,
                onPressed: ref.read(voiceCallControllerProvider.notifier).end,
              ),
          ],
        ),
      ),
    );
  }
}
