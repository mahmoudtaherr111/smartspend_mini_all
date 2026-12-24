import 'package:flutter/material.dart';
import 'package:in_app_purchase/in_app_purchase.dart' show ProductDetails;
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import 'plan_models.dart';

/// A subscription the store sells, with what a person must know before paying: which plan, for how long, and what it
/// gives.
final class StoreOffer {
  const StoreOffer._({
    required this.price,
    required this.isUltra,
    required this.isYearly,
    this.gives = const [],
  });

  /// Null for a product this build cannot describe: what is not described is not sold.
  static StoreOffer? of(
    ProductDetails product,
    Map<String, List<PlanCatalogItem>> catalog,
  ) {
    final ultra = [
      for (final item in catalog['ultra'] ?? const <PlanCatalogItem>[])
        ?item.line,
    ];
    return switch (product.id) {
      'pro_monthly' => StoreOffer._(
        price: product.price,
        isUltra: false,
        isYearly: false,
      ),
      'pro_yearly' => StoreOffer._(
        price: product.price,
        isUltra: false,
        isYearly: true,
      ),
      'ultra_monthly' when ultra.isNotEmpty => StoreOffer._(
        price: product.price,
        isUltra: true,
        isYearly: false,
        gives: ultra,
      ),
      _ => null,
    };
  }

  /// As the store writes it, in the person's currency.
  final String price;
  final bool isUltra;
  final bool isYearly;

  /// What the plan includes, line by line; empty for Pro, whose list is on the page above.
  final List<String> gives;
}

class StoreOfferCard extends StatelessWidget {
  const StoreOfferCard({
    super.key,
    required this.offer,
    required this.busy,
    required this.onBuy,
  });

  final StoreOffer offer;
  final bool busy;
  final VoidCallback? onBuy;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final store = Theme.of(context).platform == TargetPlatform.iOS
        ? 'App Store'
        : 'Google Play';

    return Card(
      elevation: 0,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
        side: BorderSide(color: colors.border),
      ),
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              offer.isUltra ? l10n.planUltra : l10n.planPro,
              style: textTheme.titleMedium,
            ),
            const SizedBox(height: SmartSpendSpacing.xs),
            Text(
              offer.isYearly
                  ? l10n.planPricePerYear(offer.price)
                  : l10n.planPricePerMonth(offer.price),
              style: textTheme.titleLarge,
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            if (offer.gives.isEmpty)
              Text(l10n.planOfferGivesPro, style: textTheme.bodyMedium)
            else
              for (final line in offer.gives)
                Text('• $line', style: textTheme.bodyMedium),
            const SizedBox(height: SmartSpendSpacing.sm),
            Text(
              offer.isYearly
                  ? l10n.planRenewsYearly(store)
                  : l10n.planRenewsMonthly(store),
              style: textTheme.bodySmall?.copyWith(
                color: colors.mutedForeground,
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.md),
            SmartSpendButton(
              label: offer.isUltra
                  ? l10n.planSubscribeUltra
                  : l10n.appUpgradeToPro,
              busy: busy,
              onPressed: onBuy,
            ),
          ],
        ),
      ),
    );
  }
}
