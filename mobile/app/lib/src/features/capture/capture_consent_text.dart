import 'package:flutter/material.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';

/// What the person agrees to before bank messages are read, the same on both phones but for how a message is chosen.
/// The server keeps the yes with the version of this text (`CAPTURE_CONSENT_TEXT_VERSION` in
/// `api/lib/capture/consent.ts`): a change here changes the version there.
class CaptureConsentText extends StatelessWidget {
  const CaptureConsentText({
    super.key,
    required this.ios,
    required this.companies,
  });

  final bool ios;

  /// The AI companies that read, as the server names them (`capture.status`).
  final List<String> companies;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final names = companies.isEmpty
        ? l10n.aiConsentGoogle
        : companies.map(ltrIsolate).join(l10n.aiConsentAnd);
    final lines = [
      ios ? l10n.captureConsentWhatIos : l10n.captureConsentWhatAndroid,
      l10n.captureConsentWho(names),
      l10n.captureConsentHidden,
      l10n.captureConsentAfter,
      l10n.captureConsentStop,
    ];
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final line in lines) ...[
          Text(line, style: Theme.of(context).textTheme.bodyMedium),
          const SizedBox(height: SmartSpendSpacing.md),
        ],
      ],
    );
  }
}
