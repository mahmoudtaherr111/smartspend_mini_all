import 'package:flutter/material.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../../l10n/app_localizations.dart';
import 'assistant_models.dart';

/// Who the person talks to, Loji or Hazem (decision 0085): asked once before the first chat or call, and again from
/// Settings or the chat's header. Each one on its own row with its name, one line on how it talks and the first
/// letter of its name (never a colour alone). It answers the chosen id, or null when the person closes it.
class AssistantPickerSheet extends StatefulWidget {
  const AssistantPickerSheet({
    super.key,
    required this.personas,
    required this.initialId,
  });

  final List<AssistantPersona> personas;
  final String initialId;

  static Future<String?> show(
    BuildContext context, {
    required List<AssistantPersona> personas,
    required String initialId,
  }) => showSmartSpendSheet<String>(
    context: context,
    scrollable: true,
    builder: (_) =>
        AssistantPickerSheet(personas: personas, initialId: initialId),
  );

  @override
  State<AssistantPickerSheet> createState() => _AssistantPickerSheetState();
}

class _AssistantPickerSheetState extends State<AssistantPickerSheet> {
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
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    AssistantPersona? chosen;
    for (final persona in widget.personas) {
      if (persona.id == _selected) chosen = persona;
    }

    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SheetHeader(
          title: l10n.assistantPickTitle,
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
            l10n.assistantPickBody,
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
              for (final persona in widget.personas) ...[
                _PersonaRow(
                  persona: persona,
                  arabic: arabic,
                  selected: persona.id == _selected,
                  onTap: () => _select(persona.id),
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
            label: l10n.assistantPickStart(chosen?.name(arabic: arabic) ?? ''),
            icon: Icons.check_rounded,
            onPressed: () => Navigator.of(context).pop(_selected),
          ),
        ),
      ],
    );
  }
}

class _PersonaRow extends StatelessWidget {
  const _PersonaRow({
    required this.persona,
    required this.arabic,
    required this.selected,
    required this.onTap,
  });

  final AssistantPersona persona;
  final bool arabic;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final name = persona.name(arabic: arabic);
    final tagline = persona.tagline(arabic: arabic);

    // One radio in a group for a screen reader: «لوجي، دمها خفيف…»; the group says which is chosen.
    return Semantics(
      inMutuallyExclusiveGroup: true,
      checked: selected,
      label: l10n.assistantPickOption(name, tagline),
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
            constraints: const BoxConstraints(minHeight: 72),
            child: Padding(
              padding: const EdgeInsets.symmetric(
                horizontal: SmartSpendSpacing.md,
                vertical: SmartSpendSpacing.sm,
              ),
              child: Row(
                children: [
                  CircleAvatar(
                    radius: 22,
                    backgroundColor: colors.ai.withValues(alpha: 0.14),
                    child: Text(
                      name.isEmpty ? '' : name.characters.first,
                      style: textTheme.titleMedium?.copyWith(color: colors.ai),
                    ),
                  ),
                  const SizedBox(width: SmartSpendSpacing.md),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          name,
                          style: textTheme.titleMedium?.copyWith(
                            color: colors.foreground,
                          ),
                        ),
                        Text(
                          tagline,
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

/// Asks for the assistant when the person has not chosen yet (or [always], from Settings and the chat's header), and
/// saves the answer. Returns the assistant to use, or null when the person closed the sheet without choosing.
Future<String?> pickAssistant(
  BuildContext context, {
  required AssistantChoice choice,
  required Future<void> Function(String persona) save,
  bool always = false,
}) async {
  if (choice.personas.isEmpty) return choice.current;
  if (!always && !choice.needsChoice) return choice.current;
  if (choice.personas.length < 2 && !always) return choice.current;
  final picked = await AssistantPickerSheet.show(
    context,
    personas: choice.personas,
    initialId: choice.chosen ?? choice.current,
  );
  if (picked == null) return null;
  if (picked != choice.chosen) await save(picked);
  return picked;
}
