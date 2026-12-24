import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/preferences.dart';
import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';

/// The server's public pages (`api/public-pages.ts`), which open without an account.
enum LegalPage {
  privacy('/privacy'),
  terms('/terms'),
  deleteAccount('/delete-account');

  const LegalPage(this.path);

  final String path;

  Uri address(Uri api, AppLanguage language) => api
      .resolve(path)
      .replace(
        queryParameters: language == AppLanguage.english
            ? {'lang': language.code}
            : null,
      );
}

/// Opens [page] in the browser, in the app's language.
Future<void> openLegalPage(
  BuildContext context,
  WidgetRef ref,
  LegalPage page,
) async {
  final failed = AppLocalizations.of(context).legalOpenFailed;
  final address = page.address(
    ref.read(appConfigProvider).apiBaseUri,
    ref.read(languageProvider),
  );
  var opened = false;
  try {
    opened = await launchUrl(address, mode: LaunchMode.externalApplication);
  } on Object {
    // Said below.
  }
  if (!opened && context.mounted) showSmartSpendNotice(context, failed);
}

/// The policy and the terms, a tap away wherever a person hands something over.
class LegalLinks extends ConsumerWidget {
  const LegalLinks({super.key, this.privacyOnly = false});

  final bool privacyOnly;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    return Wrap(
      alignment: WrapAlignment.center,
      children: [
        TextButton(
          onPressed: () => openLegalPage(context, ref, LegalPage.privacy),
          child: Text(l10n.legalPrivacyPolicy),
        ),
        if (!privacyOnly)
          TextButton(
            onPressed: () => openLegalPage(context, ref, LegalPage.terms),
            child: Text(l10n.termsTitle),
          ),
      ],
    );
  }
}
