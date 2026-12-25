import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../l10n/app_localizations.dart';
import '../infrastructure/remote_config.dart';

/// Where someone who cannot get in writes to, as the server names it (`appConfig.get`, which needs no session).
/// Nothing is shown when the server names no way.
class SupportContact extends ConsumerWidget {
  const SupportContact({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final config = ref.watch(remoteConfigProvider).value;
    final email = config?.supportEmail ?? '';
    final whatsapp = config?.supportWhatsapp ?? '';
    if (email.isEmpty && whatsapp.isEmpty) return const SizedBox.shrink();

    Future<void> open(Uri address) async {
      var opened = false;
      try {
        opened = await launchUrl(address, mode: LaunchMode.externalApplication);
      } on Object {
        // Said below; the address itself stays readable on the button.
      }
      if (!opened && context.mounted) {
        showSmartSpendNotice(context, l10n.supportOpenFailed);
      }
    }

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        const SizedBox(height: SmartSpendSpacing.md),
        Text(
          l10n.supportCannotSignIn,
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.bodySmall
              ?.copyWith(color: context.smartSpendColors.mutedForeground),
        ),
        if (whatsapp.isNotEmpty)
          TextButton.icon(
            icon: const Icon(Icons.chat_outlined),
            label: Text(l10n.supportWhatsapp(ltrIsolate('+$whatsapp'))),
            onPressed: () => open(Uri.https('wa.me', '/$whatsapp')),
          ),
        if (email.isNotEmpty)
          TextButton.icon(
            icon: const Icon(Icons.email_outlined),
            label: Text(ltrIsolate(email)),
            onPressed: () => open(Uri(scheme: 'mailto', path: email)),
          ),
      ],
    );
  }
}
