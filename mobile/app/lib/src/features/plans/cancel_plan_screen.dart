import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../l10n/app_localizations.dart';
import 'plan_providers.dart';

/// A store subscription renews at the store until it is cancelled there: nothing the server does stops the charge, so
/// the app opens the person's subscriptions page at [store] (`google_play` or `app_store`), or at this phone's own store
/// when it is not known which one they paid.
Future<void> openStoreSubscriptions(
  BuildContext context, {
  String? store,
}) async {
  final apple = store == null
      ? Theme.of(context).platform == TargetPlatform.iOS
      : store == 'app_store';
  var opened = false;
  try {
    opened = await launchUrl(
      Uri.parse(
        apple
            ? 'https://apps.apple.com/account/subscriptions'
            : 'https://play.google.com/store/account/subscriptions',
      ),
      mode: LaunchMode.externalApplication,
    );
  } on Object {
    // Said below, as when the phone has nothing to open it with.
  }
  if (!opened && context.mounted) {
    showSmartSpendNotice(
      context,
      AppLocalizations.of(context).appWeCanTCancelRight,
    );
  }
}

/// Screen guiding users to manage or cancel their subscription through Google Play or App Store (PLN-03).
class CancelPlanScreen extends ConsumerStatefulWidget {
  const CancelPlanScreen({super.key});

  static const path = '/more/cancel-plan';

  @override
  ConsumerState<CancelPlanScreen> createState() => _CancelPlanScreenState();
}

class _CancelPlanScreenState extends ConsumerState<CancelPlanScreen> {
  bool _opening = false;

  Future<void> _openStore() async {
    setState(() => _opening = true);
    await openStoreSubscriptions(
      context,
      store: ref.read(userPlanProvider).value?.chargingStore,
    );
    if (mounted) setState(() => _opening = false);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);

    return Scaffold(
      appBar: AppBar(title: Text(l10n.cancelPlanTitle)),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(SmartSpendSpacing.screen),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            InlineMessage(l10n.cancelPlanRetainNotice, tone: MessageTone.info),
            const SizedBox(height: SmartSpendSpacing.lg),
            Text(
              l10n.cancelPlanAtStore,
              style: Theme.of(context).textTheme.bodyLarge,
            ),
            const SizedBox(height: SmartSpendSpacing.xl),
            SmartSpendButton(
              label: l10n.cancelPlanOpenStore,
              icon: Icons.open_in_new_rounded,
              busy: _opening,
              onPressed: _openStore,
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            SmartSpendButton(
              label: l10n.appKeepMyPlan,
              variant: ButtonVariant.quiet,
              onPressed: _opening ? null : () => Navigator.of(context).pop(),
            ),
          ],
        ),
      ),
    );
  }
}
