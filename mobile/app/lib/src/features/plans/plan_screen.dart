import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:in_app_purchase/in_app_purchase.dart' show ProductDetails;
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../infrastructure/data_stored_screen.dart';
import '../infrastructure/terms_screen.dart';
import '../limits/limits_api.dart';
import '../limits/limits_card.dart';
import 'cancel_plan_screen.dart';
import 'plan_models.dart';
import 'plan_providers.dart';
import 'store_offer_card.dart';
import 'store_purchases.dart';

/// Plan comparison, native store billing purchase (Google Play & App Store), and restore screen.
class PlanScreen extends ConsumerStatefulWidget {
  const PlanScreen({super.key});

  static const path = '/more/plan';

  static List<String> _fallbackProFeatures(BuildContext context) => [
    AppLocalizations.of(context).appReadReceiptsWithTheCamera,
    AppLocalizations.of(context).appKeepWorkApartFromPersonal,
    AppLocalizations.of(context).appGoalAnalysisAndTheDetailed,
    AppLocalizations.of(context).appNoSponsoredCards,
    AppLocalizations.of(context).appYourMonthlyReportOnWhatsapp,
  ];

  static List<String> _catalogHighlights(
    BuildContext context,
    Map<String, List<PlanCatalogItem>> catalog,
    UserPlanInfo planInfo,
  ) {
    final source = planInfo.isPro && planInfo.included.isNotEmpty
        ? planInfo.included
        : (catalog['pro'] ?? const <PlanCatalogItem>[]);
    final lines = [for (final item in source) ?item.line];
    return lines.isNotEmpty ? lines : _fallbackProFeatures(context);
  }

  @override
  ConsumerState<PlanScreen> createState() => _PlanScreenState();
}

class _PlanScreenState extends ConsumerState<PlanScreen> {
  bool _purchasing = false;
  bool _restoring = false;

  @override
  void initState() {
    super.initState();
    // What the More tab was told may be old.
    final kept = ref.exists(planAllowancesProvider);
    // Opening the page again asks for what failed the last time.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (kept) ref.invalidate(planAllowancesProvider);
      for (final provider in [planCatalogProvider, storeProductsProvider]) {
        if (ref.read(provider).hasError) ref.invalidate(provider);
      }
    });
  }

  /// What became of a purchase or a restore, in words; null when there is nothing to say.
  String? _saying(AppLocalizations l10n, PurchaseOutcome? outcome) =>
      switch (outcome) {
        PurchaseOutcome.pending => l10n.planPurchasePending,
        PurchaseOutcome.confirming => l10n.planPurchaseConfirming,
        PurchaseOutcome.anotherAccount => l10n.planPurchaseOtherAccount,
        _ => null,
      };

  void _planMayHaveChanged() {
    ref.invalidate(userPlanProvider);
    ref.invalidate(userLimitsProvider);
  }

  Future<void> _buy(ProductDetails product) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _purchasing = true);
    try {
      final outcome = await ref.read(storePurchasesProvider).buy(product);
      if (!mounted) return;
      if (outcome == PurchaseOutcome.active) _planMayHaveChanged();
      final text = switch (outcome) {
        PurchaseOutcome.active => l10n.planActivated,
        PurchaseOutcome.failed => l10n.planPurchaseFailed,
        _ => _saying(l10n, outcome),
      };
      if (text != null) showSmartSpendNotice(context, text);
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.planPurchaseFailed);
    } finally {
      if (mounted) setState(() => _purchasing = false);
    }
  }

  Future<void> _restorePurchases() async {
    final l10n = AppLocalizations.of(context);
    setState(() => _restoring = true);
    try {
      final outcome = await ref.read(storePurchasesProvider).restore();
      if (!mounted) return;
      if (outcome == PurchaseOutcome.active) _planMayHaveChanged();
      showSmartSpendNotice(
        context,
        outcome == PurchaseOutcome.active
            ? l10n.planRestored
            : _saying(l10n, outcome) ?? l10n.planNothingToRestore,
      );
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.genericActionFailed);
    } finally {
      if (mounted) setState(() => _restoring = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final products =
        ref.watch(storeProductsProvider).value ?? const <ProductDetails>[];
    final catalog =
        ref.watch(planCatalogProvider).value ??
        const <String, List<PlanCatalogItem>>{};
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;

    final planAsync = ref.watch(userPlanProvider);

    return Scaffold(
      appBar: AppBar(title: Text(l10n.planTitle)),
      body: planAsync.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (err, stack) => Center(
          child: ErrorState(
            message: l10n.genericActionFailed,
            retryLabel: l10n.retry,
            onRetry: () => ref.invalidate(userPlanProvider),
          ),
        ),
        data: (planInfo) {
          final isPro = planInfo.isPro;
          final badgeLabel = planInfo.plan == 'ultra'
              ? l10n.planUltra
              : (isPro ? l10n.planPro : l10n.planFree);
          final features = PlanScreen._catalogHighlights(
            context,
            catalog,
            planInfo,
          );

          return SingleChildScrollView(
            padding: const EdgeInsets.all(SmartSpendSpacing.screen),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Card(
                  elevation: 0,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                    side: BorderSide(
                      color: isPro ? colors.accent : colors.border,
                      width: 2,
                    ),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.all(SmartSpendSpacing.lg),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Wrap(
                          alignment: WrapAlignment.spaceBetween,
                          spacing: SmartSpendSpacing.sm,
                          runSpacing: SmartSpendSpacing.xs,
                          children: [
                            Text(
                              l10n.planCurrent,
                              style: textTheme.labelLarge?.copyWith(
                                color: colors.mutedForeground,
                              ),
                            ),
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: SmartSpendSpacing.md,
                                vertical: SmartSpendSpacing.xs,
                              ),
                              decoration: BoxDecoration(
                                color:
                                    (isPro
                                            ? colors.accent
                                            : colors.surfaceRaised)
                                        .withValues(alpha: 0.2),
                                borderRadius: BorderRadius.circular(
                                  SmartSpendRadii.sm,
                                ),
                              ),
                              child: Text(
                                badgeLabel,
                                style: textTheme.labelMedium?.copyWith(
                                  color: isPro
                                      ? colors.accent
                                      : colors.foreground,
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: SmartSpendSpacing.md),
                        Text(
                          isPro
                              ? AppLocalizations.of(context).appYouHaveAllOfPro
                              : AppLocalizations.of(context).appYouReOnTheFree,
                          style: textTheme.bodyMedium,
                        ),
                        if (isPro) ...[
                          const SizedBox(height: SmartSpendSpacing.lg),
                          TextButton(
                            onPressed: () =>
                                context.push(CancelPlanScreen.path),
                            child: Text(
                              l10n.cancelPlanTitle,
                              style: Theme.of(context).textTheme.bodyMedium
                                  ?.copyWith(color: colors.mutedForeground),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
                if (!planInfo.confirmed) ...[
                  const SizedBox(height: SmartSpendSpacing.md),
                  InlineMessage(
                    l10n.planNotConfirmed,
                    tone: MessageTone.warning,
                  ),
                ],
                const LimitsCard(),
                const SizedBox(height: SmartSpendSpacing.xl),
                Text(l10n.planFeaturesTitle, style: textTheme.titleMedium),
                const SizedBox(height: SmartSpendSpacing.md),
                Card(
                  elevation: 0,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                    side: BorderSide(color: colors.border),
                  ),
                  child: Column(
                    children: [
                      for (final feat in features)
                        ListTile(
                          leading: Icon(
                            Icons.check_circle_rounded,
                            color: colors.accent,
                          ),
                          title: Text(feat, style: textTheme.bodyMedium),
                        ),
                    ],
                  ),
                ),
                if (!isPro) ...[
                  const SizedBox(height: SmartSpendSpacing.xl),
                  for (final product in products)
                    if (StoreOffer.of(product, catalog) case final offer?) ...[
                      StoreOfferCard(
                        offer: offer,
                        busy: _purchasing,
                        onBuy: _restoring || _purchasing
                            ? null
                            : () => _buy(product),
                      ),
                      const SizedBox(height: SmartSpendSpacing.md),
                    ],
                  if (products.isEmpty) ...[
                    Text(
                      l10n.planStoreSoon,
                      textAlign: TextAlign.center,
                      style: textTheme.bodyMedium,
                    ),
                    const SizedBox(height: SmartSpendSpacing.sm),
                  ],
                  SmartSpendButton(
                    label: l10n.upgradeRestoreAction,
                    variant: ButtonVariant.quiet,
                    busy: _restoring,
                    onPressed: _purchasing ? null : _restorePurchases,
                  ),
                  if (products.isNotEmpty)
                    Wrap(
                      alignment: WrapAlignment.center,
                      children: [
                        TextButton(
                          onPressed: () => context.push(TermsScreen.path),
                          child: Text(l10n.termsTitle),
                        ),
                        TextButton(
                          onPressed: () => context.push(DataStoredScreen.path),
                          child: Text(l10n.dataStoredTitle),
                        ),
                      ],
                    ),
                ],
              ],
            ),
          );
        },
      ),
    );
  }
}
