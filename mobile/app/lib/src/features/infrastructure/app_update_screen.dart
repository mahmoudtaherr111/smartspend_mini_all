import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../l10n/app_localizations.dart';
import '../ledger/ledger_providers.dart';
import 'return_refresh.dart';

/// Whether [url] is an openable HTTPS store link.
bool hasValidStoreUrl(String url) {
  final uri = Uri.tryParse(url.trim());
  return uri != null && uri.scheme == 'https' && uri.host.isNotEmpty;
}

/// Screen displayed when the server signals that the installed app build is too old (FND-11).
///
/// Works offline and displays a clear explanation with a store update action and a manual re-check.
class AppUpdateScreen extends ConsumerStatefulWidget {
  const AppUpdateScreen({super.key, this.minimumVersion, this.storeUrl = ''});

  static const path = '/update-required';

  final String? minimumVersion;
  final String storeUrl;

  @override
  ConsumerState<AppUpdateScreen> createState() => _AppUpdateScreenState();
}

class _AppUpdateScreenState extends ConsumerState<AppUpdateScreen> {
  bool _checking = false;

  Future<void> _handleUpdate(BuildContext context) async {
    final l10n = AppLocalizations.of(context);
    final uri = Uri.tryParse(widget.storeUrl.trim());
    final opened =
        uri != null &&
        hasValidStoreUrl(widget.storeUrl) &&
        await launchUrl(uri, mode: LaunchMode.externalApplication);
    if (!opened && context.mounted) {
      showSmartSpendNotice(context, l10n.appUpdateStoreUnavailable);
    }
  }

  Future<void> _checkAgain() async {
    setState(() => _checking = true);
    try {
      await ref.read(returnRefreshProvider).checkNow();
    } finally {
      if (mounted) setState(() => _checking = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final online = ref.watch(networkStatusProvider);
    final canOpenStore = hasValidStoreUrl(widget.storeUrl);

    return Scaffold(
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, constraints) => SingleChildScrollView(
            padding: const EdgeInsets.all(SmartSpendSpacing.screen),
            child: ConstrainedBox(
              constraints: BoxConstraints(
                minHeight:
                    (constraints.maxHeight - SmartSpendSpacing.screen * 2)
                        .clamp(0, double.infinity),
              ),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const SizedBox(height: SmartSpendSpacing.lg),
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Center(
                        child: Container(
                          width: 96,
                          height: 96,
                          decoration: BoxDecoration(
                            color: colors.accent.withValues(alpha: 0.12),
                            shape: BoxShape.circle,
                          ),
                          child: Icon(
                            Icons.system_update_rounded,
                            size: 48,
                            color: colors.accent,
                          ),
                        ),
                      ),
                      const SizedBox(height: SmartSpendSpacing.xl),
                      Text(
                        l10n.appPleaseUpdateTheApp,
                        textAlign: TextAlign.center,
                        style: textTheme.headlineSmall,
                      ),
                      const SizedBox(height: SmartSpendSpacing.sm),
                      Text(
                        l10n.appThisVersionIsNoLonger,
                        textAlign: TextAlign.center,
                        style: textTheme.bodyMedium?.copyWith(
                          color: colors.mutedForeground,
                          height: 1.5,
                        ),
                      ),
                      if (widget.minimumVersion != null) ...[
                        const SizedBox(height: SmartSpendSpacing.md),
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: SmartSpendSpacing.lg,
                            vertical: SmartSpendSpacing.sm,
                          ),
                          decoration: BoxDecoration(
                            color: colors.surface,
                            borderRadius: BorderRadius.circular(
                              SmartSpendRadii.md,
                            ),
                          ),
                          child: Text(
                            l10n.appMinimumVersionP0(
                              '${widget.minimumVersion}',
                            ),
                            textAlign: TextAlign.center,
                            style: textTheme.labelMedium?.copyWith(
                              color: colors.mutedForeground,
                            ),
                          ),
                        ),
                      ],
                      if (!canOpenStore) ...[
                        const SizedBox(height: SmartSpendSpacing.md),
                        InlineMessage(
                          l10n.appUpdateStoreUnavailable,
                          tone: MessageTone.warning,
                        ),
                      ],
                    ],
                  ),
                  Padding(
                    padding: const EdgeInsets.only(top: SmartSpendSpacing.xl),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (!online) ...[
                          Container(
                            padding: const EdgeInsets.all(SmartSpendSpacing.md),
                            decoration: BoxDecoration(
                              color: colors.warning.withValues(alpha: 0.12),
                              borderRadius: BorderRadius.circular(
                                SmartSpendRadii.md,
                              ),
                              border: Border.all(
                                color: colors.warning.withValues(alpha: 0.3),
                              ),
                            ),
                            child: Row(
                              children: [
                                Icon(
                                  Icons.wifi_off_rounded,
                                  color: colors.warning,
                                  size: 20,
                                ),
                                const SizedBox(width: SmartSpendSpacing.sm),
                                Expanded(
                                  child: Text(
                                    l10n.appYouReOfflineYourSaved,
                                    style: textTheme.bodySmall?.copyWith(
                                      color: colors.warning,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(height: SmartSpendSpacing.md),
                        ],
                        if (canOpenStore) ...[
                          SmartSpendButton(
                            label: l10n.appUpdateNow2,
                            variant: ButtonVariant.primary,
                            icon: Icons.open_in_new_rounded,
                            onPressed: () => _handleUpdate(context),
                          ),
                          const SizedBox(height: SmartSpendSpacing.sm),
                        ],
                        SmartSpendButton(
                          label: l10n.retry,
                          variant: canOpenStore
                              ? ButtonVariant.secondary
                              : ButtonVariant.primary,
                          busy: _checking,
                          onPressed: _checking ? null : _checkAgain,
                        ),
                      ],
                    ),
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
