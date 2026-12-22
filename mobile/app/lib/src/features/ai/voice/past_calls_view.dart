import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../../l10n/app_localizations.dart';
import '../ai_providers.dart';
import 'voice_call_screen.dart';
import 'voice_models.dart';
import 'voice_protocol.dart';

/// The person's recent calls: when, how long and how each ended. Never what was said: the call's words are not
/// stored (docs/decisions, no transcripts).
class PastCallsView extends ConsumerWidget {
  const PastCallsView({super.key, required this.onStartNewCall});

  final VoidCallback onStartNewCall;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final calls = ref.watch(pastVoiceCallsProvider);

    Future<void> refresh() async {
      ref.invalidate(pastVoiceCallsProvider);
      await ref
          .read(pastVoiceCallsProvider.future)
          .catchError((Object _) => const <VoiceCallItem>[]);
    }

    final cached = calls.value;
    if (cached == null) {
      if (calls.hasError) {
        return ErrorState(
          message: l10n.aiWeCanTLoadYour3,
          retryLabel: l10n.aiTryAgain,
          onRetry: () => ref.invalidate(pastVoiceCallsProvider),
        );
      }
      return const Center(child: CircularProgressIndicator());
    }

    return RefreshIndicator(
      onRefresh: refresh,
      child: cached.isEmpty
          ? ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              children: [
                EmptyState(
                  icon: Icons.phone_in_talk,
                  title: l10n.aiNoPastCalls,
                  message: l10n.aiTalkToTheAssistantIn,
                  actionLabel: l10n.aiStartANewCall,
                  onAction: onStartNewCall,
                ),
                const _PrivacyNote(),
              ],
            )
          : ListView.separated(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.all(SmartSpendSpacing.screen),
              itemCount: cached.length + 2,
              separatorBuilder: (_, _) =>
                  const SizedBox(height: SmartSpendSpacing.sm),
              itemBuilder: (context, index) {
                if (index == 0) {
                  return SmartSpendButton(
                    label: l10n.aiStartANewCall,
                    icon: Icons.call,
                    onPressed: onStartNewCall,
                  );
                }
                if (index == cached.length + 1) {
                  return const _PrivacyNote();
                }
                return _CallRow(call: cached[index - 1]);
              },
            ),
    );
  }
}

class _CallRow extends StatelessWidget {
  const _CallRow({required this.call});

  final VoiceCallItem call;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final minutes = call.billedSeconds ~/ 60;
    final seconds = call.billedSeconds % 60;
    final length = minutes > 0
        ? l10n.aiP0MinP1Sec('$minutes', '$seconds')
        : l10n.aiP0Sec('$seconds');
    final reason = endReasonText(l10n, VoiceEndReason.parse(call.endReason));
    final clean = call.endReason == null || call.endReason == 'user';
    final when = DateFormat('d/M  HH:mm').format(call.startedAt);

    return Semantics(
      container: true,
      child: Container(
        padding: const EdgeInsets.all(SmartSpendSpacing.md),
        decoration: BoxDecoration(
          color: colors.surface,
          borderRadius: BorderRadius.circular(SmartSpendRadii.md),
          border: Border.all(color: colors.border),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(
              clean ? Icons.call : Icons.call_missed,
              color: clean ? colors.accent : colors.warning,
            ),
            const SizedBox(width: SmartSpendSpacing.md),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    l10n.aiVoiceCall,
                    style: textTheme.titleSmall?.copyWith(
                      color: colors.foreground,
                    ),
                  ),
                  Text(
                    when,
                    style: textTheme.bodySmall?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
                  Text(
                    l10n.aiDurationP0(length),
                    style: textTheme.bodySmall?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
                  if (reason != null)
                    Text(
                      reason,
                      style: textTheme.bodySmall?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// What happens to a call's words. Who agreed to trial calls reads that Google may use them, and can take it back.
class _PrivacyNote extends ConsumerWidget {
  const _PrivacyNote();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final colors = context.smartSpendColors;
    final l10n = AppLocalizations.of(context);
    final trial =
        ref.watch(voiceEligibilityProvider).value?.trialAgreed ?? false;
    final text = trial ? l10n.callTrialNote : l10n.aiYourPrivacyNeitherTheAudio;

    Future<void> takeBack() async {
      try {
        await ref.read(aiApiProvider).answerVoiceTrial(agreed: false);
        ref.invalidate(voiceEligibilityProvider);
        if (context.mounted) {
          showSmartSpendNotice(context, l10n.callTrialStopped);
        }
      } on Object {
        if (context.mounted) {
          showSmartSpendNotice(context, l10n.callTrialStopFailed);
        }
      }
    }

    final note = Padding(
      padding: const EdgeInsets.all(SmartSpendSpacing.screen),
      child: Row(
        children: [
          Icon(
            Icons.privacy_tip_outlined,
            size: 20,
            color: colors.mutedForeground,
          ),
          const SizedBox(width: SmartSpendSpacing.sm),
          Expanded(
            child: Text(
              text,
              style: Theme.of(context).textTheme.labelMedium
                  ?.copyWith(color: colors.mutedForeground),
            ),
          ),
        ],
      ),
    );
    if (!trial) return note;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        note,
        SmartSpendButton(
          label: l10n.callTrialStop,
          variant: ButtonVariant.quiet,
          onPressed: takeBack,
        ),
      ],
    );
  }
}
