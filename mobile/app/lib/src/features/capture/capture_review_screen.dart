import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';
import '../more/bank_capture_card.dart';
import 'capture_activity_providers.dart';
import 'capture_controller.dart';
import 'capture_overview_card.dart';
import 'capture_senders.dart';

/// The bank messages page: what was recorded from them and what waits for the person, each opened on a tap
/// (`CaptureOverviewCard`), or how to turn capture on.
class CaptureReviewScreen extends ConsumerWidget {
  const CaptureReviewScreen({super.key});

  static const path = '/more/capture';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final status = ref.watch(captureServerStatusProvider);
    final server = status.value;
    if (server == null) {
      return Scaffold(
        appBar: AppBar(title: Text(l10n.captureAutomaticTitle)),
        body: status.hasError
            ? Padding(
                padding: const EdgeInsets.all(SmartSpendSpacing.screen),
                child: ErrorState(
                  message: l10n.captureReviewFailed,
                  retryLabel: l10n.retry,
                  onRetry: () => ref.invalidate(captureServerStatusProvider),
                ),
              )
            : const Center(child: CircularProgressIndicator.adaptive()),
      );
    }
    final consentGiven = server.consented && server.enabled;
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.captureAutomaticTitle),
        actions: [
          if (consentGiven)
            IconButton(
              key: const ValueKey('capture-settings-sheet-button'),
              tooltip: l10n.captureSettingsButton,
              icon: const Icon(Icons.tune_rounded),
              onPressed: () => showSmartSpendSheet<void>(
                context: context,
                scrollable: true,
                builder: (_) => const Padding(
                  padding: EdgeInsets.fromLTRB(
                    SmartSpendSpacing.screen,
                    0,
                    SmartSpendSpacing.screen,
                    SmartSpendSpacing.xl,
                  ),
                  child: BankCaptureCard(),
                ),
              ),
            ),
        ],
      ),
      body: consentGiven
          ? RefreshIndicator(
              onRefresh: () async {
                ref
                  ..invalidate(captureActivityProvider)
                  ..invalidate(capturePendingProvider)
                  ..invalidate(captureServerStatusProvider)
                  ..invalidate(captureStatusProvider);
                await ref.read(captureActivityProvider.future);
              },
              child: ListView(
                padding: const EdgeInsets.all(SmartSpendSpacing.screen),
                children: const [CaptureNewSenders(), CaptureOverviewCard()],
              ),
            )
          : const SingleChildScrollView(
              padding: EdgeInsets.all(SmartSpendSpacing.screen),
              child: BankCaptureCard(),
            ),
    );
  }
}
