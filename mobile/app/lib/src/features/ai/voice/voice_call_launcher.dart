import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_call_audio/smartspend_call_audio.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../../l10n/app_localizations.dart';
import '../../notifications/push_notification_service.dart';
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
/// microphone does not stop the call: it goes on by text. When the server says calls are in their trial, the person
/// is told what that means and agrees once (decision 0087); when every line is busy, they may ask to be told, or go on
/// in the chat ([onChat]).
Future<void> startVoiceCallFlow(
  BuildContext context,
  WidgetRef ref, {
  VoidCallback? onChat,
}) async {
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

    var result = await api.startVoiceCall(persona: persona);
    if (!context.mounted) return;
    if (result is VoiceStartBlocked && result.needsTrialConsent) {
      final agreed = await showVoiceTrialSheet(context);
      if (!agreed || !context.mounted) return;
      await api.answerVoiceTrial(agreed: true);
      ref.invalidate(voiceEligibilityProvider);
      result = await api.startVoiceCall(persona: persona);
      if (!context.mounted) return;
    }
    switch (result) {
      case VoiceStartBlocked(canNotify: true, :final message):
        final choice = await showVoiceBusySheet(
          context,
          message: message ?? l10n.callUnavailable,
        );
        if (!context.mounted) return;
        switch (choice) {
          case VoiceBusyChoice.notify:
            // The notification is the whole point here, so this is the moment to ask for it.
            final allowed = await ref
                .read(pushNotificationServiceProvider)
                .requestPermission();
            if (allowed) await api.notifyWhenLineFree();
            if (!context.mounted) return;
            showSmartSpendNotice(
              context,
              allowed ? l10n.callBusyNotifyDone : l10n.callBusyNotifyOff,
            );
          case VoiceBusyChoice.chat:
            onChat?.call();
          case null:
            break;
        }
      case VoiceStartBlocked(:final message):
        // The server's own Arabic sentence, as it is.
        showSmartSpendNotice(context, message ?? l10n.callUnavailable);
      case VoiceStartOk():
        await controller.start(
          VoiceCallLaunch(
            callId: result.callId,
            ticket: result.ticket,
            maxSeconds: result.maxSeconds,
            trial: result.trial,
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

/// What a trial call means, in plain words, before the first one: agreeing is a tap on the button, closing is a no.
Future<bool> showVoiceTrialSheet(BuildContext context) async {
  final l10n = AppLocalizations.of(context);
  final agreed = await _showCallSheet<bool>(
    context,
    icon: Icons.science_outlined,
    title: l10n.callTrialTitle,
    paragraphs: [l10n.callTrialBody, l10n.callTrialAdvice],
    actions: [
      (l10n.callTrialAgree, ButtonVariant.primary, true),
      (l10n.callTrialDecline, ButtonVariant.quiet, false),
    ],
  );
  return agreed ?? false;
}

enum VoiceBusyChoice { notify, chat }

/// Every line is busy: the server's sentence with about how long, and what the person can do meanwhile.
Future<VoiceBusyChoice?> showVoiceBusySheet(
  BuildContext context, {
  required String message,
}) {
  final l10n = AppLocalizations.of(context);
  return _showCallSheet<VoiceBusyChoice>(
    context,
    icon: Icons.phone_paused_outlined,
    title: l10n.callBusyTitle,
    paragraphs: [message],
    actions: [
      (l10n.callBusyNotify, ButtonVariant.primary, VoiceBusyChoice.notify),
      (l10n.callBusyChat, ButtonVariant.quiet, VoiceBusyChoice.chat),
    ],
  );
}

Future<T?> _showCallSheet<T>(
  BuildContext context, {
  required IconData icon,
  required String title,
  required List<String> paragraphs,
  required List<(String, ButtonVariant, T)> actions,
}) => showSmartSpendSheet<T>(
  context: context,
  scrollable: true,
  builder: (sheet) {
    final colors = sheet.smartSpendColors;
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
          Center(child: Icon(icon, size: 40, color: colors.accent)),
          const SizedBox(height: SmartSpendSpacing.lg),
          Semantics(
            header: true,
            child: Text(
              title,
              textAlign: TextAlign.center,
              style: textTheme.titleLarge,
            ),
          ),
          for (final text in paragraphs) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            Text(
              text,
              textAlign: TextAlign.center,
              style: textTheme.bodyMedium?.copyWith(
                color: colors.mutedForeground,
              ),
            ),
          ],
          const SizedBox(height: SmartSpendSpacing.xl),
          for (final (label, variant, value) in actions) ...[
            SmartSpendButton(
              label: label,
              variant: variant,
              onPressed: () => Navigator.of(sheet).pop(value),
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
          ],
        ],
      ),
    );
  },
);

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
