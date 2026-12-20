import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../../l10n/app_localizations.dart';
import 'assistant_picker_sheet.dart';
import 'assistant_providers.dart';

/// «مساعدك» in Settings: who the person talks to now, and a tap to change it (decision 0085). Hidden while the
/// server has not answered, and when the admin has only one assistant on.
class AssistantRow extends ConsumerWidget {
  const AssistantRow({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final choice = ref.watch(assistantChoiceProvider).value;
    final persona = choice?.currentPersona;
    if (choice == null || persona == null || choice.personas.length < 2) {
      return const SizedBox.shrink();
    }
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return GroupedRow(
      icon: Icons.support_agent_rounded,
      title: l10n.assistantSettingsTitle,
      subtitle: l10n.assistantSettingsSubtitle(persona.name(arabic: arabic)),
      onTap: () => pickAssistant(
        context,
        choice: choice,
        save: ref.read(assistantChoiceProvider.notifier).choose,
        always: true,
      ),
    );
  }
}

/// The chat's header line: «بتكلّم لوجي · غيّر» (decision 0085).
class AssistantChatHeader extends ConsumerWidget {
  const AssistantChatHeader({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final choice = ref.watch(assistantChoiceProvider).value;
    final persona = choice?.currentPersona;
    if (choice == null || persona == null) return const SizedBox.shrink();
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        SmartSpendSpacing.screen,
        SmartSpendSpacing.xs,
        SmartSpendSpacing.screen,
        0,
      ),
      child: Row(
        children: [
          Icon(Icons.support_agent_rounded, size: 18, color: colors.ai),
          const SizedBox(width: SmartSpendSpacing.xs),
          Expanded(
            child: Text(
              l10n.assistantChatWith(persona.name(arabic: arabic)),
              style: textTheme.bodySmall?.copyWith(
                color: colors.mutedForeground,
              ),
            ),
          ),
          if (choice.personas.length > 1)
            TextButton(
              onPressed: () => pickAssistant(
                context,
                choice: choice,
                save: ref.read(assistantChoiceProvider.notifier).choose,
                always: true,
              ),
              child: Text(l10n.assistantChatChange),
            ),
        ],
      ),
    );
  }
}
