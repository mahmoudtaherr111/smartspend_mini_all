import 'package:flutter/material.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../../l10n/app_localizations.dart';
import 'voice_models.dart';

/// The sheet before a call starts, when the admin offers more than one voice: each voice on its own row with the
/// server's Arabic label and a cue for how it sounds (an icon and a word, never a colour alone), the remembered or
/// default one already chosen. It answers the chosen voice's id, or null when the person closes it, and then no
/// call starts.
class VoicePickerSheet extends StatefulWidget {
  const VoicePickerSheet({
    super.key,
    required this.voices,
    required this.initialId,
  });

  final List<VoiceChoice> voices;
  final String initialId;

  static Future<String?> show(
    BuildContext context, {
    required List<VoiceChoice> voices,
    required String initialId,
  }) => showSmartSpendSheet<String>(
    context: context,
    scrollable: true,
    builder: (_) => VoicePickerSheet(voices: voices, initialId: initialId),
  );

  @override
  State<VoicePickerSheet> createState() => _VoicePickerSheetState();
}

class _VoicePickerSheetState extends State<VoicePickerSheet> {
  late String _selected = widget.initialId;

  void _select(String id) {
    if (id == _selected) return;
    SmartSpendHaptics.selection();
    setState(() => _selected = id);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;

    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SheetHeader(
          title: l10n.callVoiceTitle,
          trailing: IconButton(
            tooltip: l10n.appClose,
            icon: const Icon(Icons.close_rounded),
            onPressed: () => Navigator.of(context).pop(),
          ),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: SmartSpendSpacing.screen,
          ),
          child: Text(
            l10n.callVoiceBody,
            style: textTheme.bodyMedium?.copyWith(
              color: colors.mutedForeground,
            ),
          ),
        ),
        const SizedBox(height: SmartSpendSpacing.lg),
        Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: SmartSpendSpacing.screen,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              for (final voice in widget.voices) ...[
                _VoiceRow(
                  voice: voice,
                  selected: voice.id == _selected,
                  onTap: () => _select(voice.id),
                ),
                const SizedBox(height: SmartSpendSpacing.sm),
              ],
            ],
          ),
        ),
        const SizedBox(height: SmartSpendSpacing.md),
        Padding(
          padding: const EdgeInsets.fromLTRB(
            SmartSpendSpacing.screen,
            0,
            SmartSpendSpacing.screen,
            SmartSpendSpacing.lg,
          ),
          child: SmartSpendButton(
            label: l10n.callVoiceStart,
            icon: Icons.call_rounded,
            onPressed: () => Navigator.of(context).pop(_selected),
          ),
        ),
      ],
    );
  }
}

String voiceGenderText(AppLocalizations l10n, VoiceGender gender) =>
    switch (gender) {
      VoiceGender.female => l10n.callVoiceFemale,
      VoiceGender.male => l10n.callVoiceMale,
      VoiceGender.neutral => l10n.callVoiceNeutral,
    };

IconData _genderIcon(VoiceGender gender) => switch (gender) {
  VoiceGender.female => Icons.female_rounded,
  VoiceGender.male => Icons.male_rounded,
  VoiceGender.neutral => Icons.record_voice_over_outlined,
};

class _VoiceRow extends StatelessWidget {
  const _VoiceRow({
    required this.voice,
    required this.selected,
    required this.onTap,
  });

  final VoiceChoice voice;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final kind = voiceGenderText(l10n, voice.gender);

    // One radio in a group for a screen reader: «صوت ست هادي، صوت نسائي»; the group says which is chosen.
    return Semantics(
      inMutuallyExclusiveGroup: true,
      checked: selected,
      label: l10n.callVoiceOption(voice.label, kind),
      onTap: onTap,
      excludeSemantics: true,
      child: Material(
        animationDuration: SmartSpendMotion.of(context, SmartSpendMotion.short),
        color: selected
            ? colors.accent.withValues(alpha: 0.12)
            : colors.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(SmartSpendRadii.md),
          side: BorderSide(
            color: selected ? colors.accent : colors.border,
            width: selected ? 2 : 1,
          ),
        ),
        child: InkWell(
          onTap: onTap,
          customBorder: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(SmartSpendRadii.md),
          ),
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 64),
            child: Padding(
              padding: const EdgeInsets.symmetric(
                horizontal: SmartSpendSpacing.md,
                vertical: SmartSpendSpacing.sm,
              ),
              child: Row(
                children: [
                  CircleAvatar(
                    radius: 20,
                    backgroundColor: colors.surfaceRaised,
                    child: Icon(
                      _genderIcon(voice.gender),
                      color: colors.foreground,
                    ),
                  ),
                  const SizedBox(width: SmartSpendSpacing.md),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          voice.label,
                          style: textTheme.titleMedium?.copyWith(
                            color: colors.foreground,
                          ),
                        ),
                        Text(
                          kind,
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: SmartSpendSpacing.sm),
                  Icon(
                    selected
                        ? Icons.check_circle_rounded
                        : Icons.radio_button_unchecked_rounded,
                    color: selected ? colors.accent : colors.mutedForeground,
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
