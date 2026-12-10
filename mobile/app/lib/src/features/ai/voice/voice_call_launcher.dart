import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_call_audio/smartspend_call_audio.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../../core/preferences.dart';
import '../../../l10n/app_localizations.dart';
import '../ai_providers.dart';
import 'voice_call_controller.dart';
import 'voice_call_screen.dart';
import 'voice_call_state.dart';
import 'voice_models.dart';
import 'voice_picker_sheet.dart';

/// What happens when the person taps «مكالمة»: back to the call that is already on, or a new one. The order is the
/// one the design guide asks for: the server's answer first, then the choice of voice (only when the admin offers
/// more than one), then one explanation with one button before the system's microphone prompt, then the call. A refused microphone does not stop the call: it goes on by text.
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

    final voice = await _chooseVoice(context, ref, eligibility);
    if (!context.mounted) return;
    // Closing the sheet is a "no": nothing starts. No voice offered at all: the server picks its own.
    if (voice == _cancelled) return;

    var permission = await audio.microphonePermission();
    if (permission == MicrophonePermission.notDetermined) {
      if (!context.mounted) return;
      final proceed = await showVoiceCallIntroSheet(context);
      if (!proceed || !context.mounted) return;
      permission = await audio.requestMicrophonePermission();
    }

    final result = await api.startVoiceCall(voice: voice);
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
              title: l10n.callNotifTitle,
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

/// Stands for a closed voice sheet, to tell it from "no voice offered" (null).
const _cancelled = '';

/// The id of the voice this call starts with. One offered voice (or none) is no choice, so no sheet; with several,
/// the sheet opens on the one the person picked last when it is still offered, else the server's default. A pick
/// is remembered on this phone. Returns [_cancelled] when the sheet is closed.
Future<String?> _chooseVoice(
  BuildContext context,
  WidgetRef ref,
  VoiceEligibility eligibility,
) async {
  final store = ref.read(preferencesStoreProvider);
  final remembered = (await store.read()).callVoice;
  final initial = preselectedVoice(
    eligibility.voices,
    remembered: remembered,
    serverDefault: eligibility.defaultVoice,
  );
  if (initial == null || eligibility.voices.length < 2) return initial?.id;
  if (!context.mounted) return _cancelled;
  final picked = await VoicePickerSheet.show(
    context,
    voices: eligibility.voices,
    initialId: initial.id,
  );
  if (picked == null) return _cancelled;
  if (picked != remembered) {
    // A phone that cannot save the choice still makes the call.
    try {
      await store.write((await store.read()).copyWith(callVoice: picked));
    } on Object {
      // Nothing is lost but the memory of the choice.
    }
  }
  return picked;
}

/// One sentence on what the microphone is for, and one button, before the system asks.
Future<bool> showVoiceCallIntroSheet(BuildContext context) async {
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
                l10n.callIntroTitle,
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
