import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_call_audio/smartspend_call_audio.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../../l10n/app_localizations.dart';
import '../ai_providers.dart';
import '../assistant/assistant_picker_sheet.dart';
import '../assistant/assistant_providers.dart';
import 'voice_call_controller.dart';
import 'voice_call_screen.dart';
import 'voice_call_state.dart';
import 'voice_models.dart';

/// What happens when the person taps «مكالمة»: back to the call that is already on, or a new one. The order is the
/// one the design guide asks for: the server's answer first, then the choice of assistant (only the first time, decision
/// 0085), then one explanation with one button before the system's microphone prompt, then the call. A refused
/// microphone does not stop the call: it goes on by text.
Future<void> startVoiceCallFlow(BuildContext context, WidgetRef ref) async {
  final controller = ref.read(voiceCallControllerProvider.notifier);
  if (ref.read(voiceCallControllerProvider).status != VoiceCallStatus.idle) {
    await openVoiceCallScreen(context);
    return;
  }
  final l10n = AppLocalizations.of(context);
  final audio = ref.read(callAudioProvider);
  final api = ref.read(aiApiProvider);
  try {
    final eligibility = await api.getVoiceEligibility();
    if (!context.mounted) return;
    if (!eligibility.available) {
      showSmartSpendNotice(context, l10n.callUnavailable);
      return;
    }

    final choice = await ref.read(assistantChoiceProvider.future);
    if (!context.mounted) return;
    final persona = await pickAssistant(
      context,
      choice: choice,
      save: ref.read(assistantChoiceProvider.notifier).choose,
    );
    // Closing the sheet without choosing is a "no": nothing starts.
    if (persona == null || !context.mounted) return;
    final assistant = choice.byId(persona) ?? choice.currentPersona;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final name = assistant?.name(arabic: arabic) ?? '';

    var permission = await audio.microphonePermission();
    if (permission == MicrophonePermission.notDetermined) {
      if (!context.mounted) return;
      final proceed = await showVoiceCallIntroSheet(context, name: name);
      if (!proceed || !context.mounted) return;
      permission = await audio.requestMicrophonePermission();
    }

    final result = await api.startVoiceCall(persona: persona);
    if (!context.mounted) return;
    switch (result) {
      case VoiceStartBlocked(:final message):
        // The server's own Arabic sentence, as it is.
        showSmartSpendNotice(context, message ?? l10n.callUnavailable);
      case VoiceStartOk():
        await controller.start(
          VoiceCallLaunch(
            callId: result.callId,
            ticket: result.ticket,
            maxSeconds: result.maxSeconds,
            notification: CallNotificationTexts(
              title: l10n.callNotifTitle(name),
              text: l10n.callNotifText,
              channelName: l10n.callNotifChannel,
              endLabel: l10n.callEnd,
            ),
          ),
          microphoneAllowed: permission == MicrophonePermission.granted,
        );
        if (!context.mounted) return;
        await openVoiceCallScreen(context);
    }
  } on Object {
    if (context.mounted) {
      showSmartSpendNotice(context, l10n.callFailedCouldNotStart);
    }
  }
}

/// One sentence on what the microphone is for, and one button, before the system asks.
Future<bool> showVoiceCallIntroSheet(
  BuildContext context, {
  required String name,
}) async {
  final proceed = await showSmartSpendSheet<bool>(
    context: context,
    scrollable: true,
    builder: (sheet) {
      final colors = sheet.smartSpendColors;
      final l10n = AppLocalizations.of(sheet);
      final textTheme = Theme.of(sheet).textTheme;
      return Padding(
        padding: const EdgeInsets.fromLTRB(
          SmartSpendSpacing.screen,
          SmartSpendSpacing.lg,
          SmartSpendSpacing.screen,
          SmartSpendSpacing.lg,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Icon(Icons.mic_rounded, size: 40, color: colors.accent),
            ),
            const SizedBox(height: SmartSpendSpacing.lg),
            Semantics(
              header: true,
              child: Text(
                l10n.callIntroTitle(name),
                textAlign: TextAlign.center,
                style: textTheme.titleLarge,
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            Text(
              l10n.callIntroBody,
              textAlign: TextAlign.center,
              style: textTheme.bodyMedium?.copyWith(
                color: colors.mutedForeground,
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.xl),
            SmartSpendButton(
              label: l10n.voicePermissionAllowCta,
              onPressed: () => Navigator.of(sheet).pop(true),
            ),
          ],
        ),
      );
    },
  );
  return proceed ?? false;
}
