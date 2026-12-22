import 'package:flutter/material.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import 'category_names.dart';
import 'category_style.dart';
import 'ledger_models.dart';
import 'taxonomy_catalog.dart';

/// The one way to say what a transaction was for (taxonomy v2, decision 0052): a grid of categories with their icons,
/// then the chosen category's subcategories. It offers what fits the way the money moved: spending and the "between
/// my accounts / to a person / loans" movements for money that went out, income and the same movements for money that
/// came in, and the spending purposes again for money that came back from a purchase ([refund]). The server turns the chosen purpose into the transaction's kind with one rule (`kindForPurpose`), so a
/// transfer read as "to a person" can become groceries, and a payment can become "between my accounts".
///
/// Used by the edit sheet and by a captured payment that still needs its purpose; it never opens on its own.
class PurposePicker extends StatefulWidget {
  const PurposePicker({
    super.key,
    required this.catalog,
    required this.incoming,
    required this.onChanged,
    this.refund = false,
    this.waitForSub = false,
    this.selected,
    this.enabled = true,
    this.customCategories = const [],
    this.selectedCustom,
    this.onCustom,
  });

  final List<TaxonomyPurpose> catalog;

  /// The money came in.
  final bool incoming;

  /// The money came back from a purchase: its spending purpose is offered.
  final bool refund;

  /// Picking a category only opens its subcategories; the choice is made with the subcategory. For a picker that
  /// saves as soon as it changes.
  final bool waitForSub;
  final SpendingPurpose? selected;
  final ValueChanged<SpendingPurpose> onChanged;
  final bool enabled;

  /// The person's own spending categories (names), offered after the shared ones for money that went out.
  final List<String> customCategories;
  final String? selectedCustom;
  final ValueChanged<String>? onCustom;

  @override
  State<PurposePicker> createState() => _PurposePickerState();
}

/// The purposes that fit the direction, spending or income first, then the movements.
Iterable<TaxonomyPurpose> purposesForDirection(
  List<TaxonomyPurpose> catalog, {
  required bool incoming,
  bool refund = false,
}) => incoming && refund
    ? catalog.where((purpose) => purpose.group == 'spending')
    : [
        ...catalog.where(
          (purpose) => purpose.group == (incoming ? 'income' : 'spending'),
        ),
        ...catalog.where((purpose) => purpose.group == 'movement'),
      ];

class _PurposePickerState extends State<PurposePicker> {
  String? _open;

  @override
  void initState() {
    super.initState();
    _open = widget.selected?.category;
  }

  @override
  void didUpdateWidget(PurposePicker old) {
    super.didUpdateWidget(old);
    if (old.incoming != widget.incoming || old.refund != widget.refund) {
      _open = widget.selected?.category;
    }
  }

  void _pickCategory(TaxonomyPurpose purpose) {
    setState(() => _open = purpose.id);
    final keep =
        widget.selected?.category == purpose.id &&
        purpose.subs.any((sub) => sub.id == widget.selected!.sub);
    if (!keep && !widget.waitForSub) {
      widget.onChanged(
        SpendingPurpose(category: purpose.id, sub: purpose.defaultSub.id),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    final purposes = purposesForDirection(
      widget.catalog,
      incoming: widget.incoming,
      refund: widget.refund,
    ).toList();
    final open = purposes.where((item) => item.id == _open).firstOrNull;
    final custom = widget.incoming ? const <String>[] : widget.customCategories;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          l10n.purposePickerCategory,
          style: textTheme.labelLarge?.copyWith(color: colors.mutedForeground),
        ),
        const SizedBox(height: SmartSpendSpacing.xs),
        Wrap(
          spacing: SmartSpendSpacing.sm,
          runSpacing: SmartSpendSpacing.sm,
          children: [
            for (final purpose in purposes)
              _CategoryTile(
                category: purpose.name,
                label: context.categoryText(purpose.name),
                selected:
                    widget.selectedCustom == null &&
                    (widget.selected?.category ?? _open) == purpose.id,
                onTap: widget.enabled ? () => _pickCategory(purpose) : null,
              ),
            for (final name in custom)
              _CategoryTile(
                category: name,
                label: name,
                selected: widget.selectedCustom == name,
                onTap: widget.enabled && widget.onCustom != null
                    ? () {
                        setState(() => _open = null);
                        widget.onCustom!(name);
                      }
                    : null,
              ),
          ],
        ),
        if (open != null && widget.selectedCustom == null) ...[
          const SizedBox(height: SmartSpendSpacing.md),
          Text(
            l10n.purposePickerSub(context.categoryText(open.name)),
            style: textTheme.labelLarge?.copyWith(
              color: colors.mutedForeground,
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.xs),
          Wrap(
            spacing: SmartSpendSpacing.sm,
            runSpacing: SmartSpendSpacing.xs,
            children: [
              for (final sub in open.subs)
                ChoiceChip(
                  label: Text(context.subCategoryText(open.name, sub.name)),
                  selected:
                      widget.selected?.category == open.id &&
                      widget.selected?.sub == sub.id,
                  onSelected: widget.enabled
                      ? (_) => widget.onChanged(
                          SpendingPurpose(category: open.id, sub: sub.id),
                        )
                      : null,
                ),
            ],
          ),
        ],
      ],
    );
  }
}

/// One category: its icon on its colour, its name under it.
class _CategoryTile extends StatelessWidget {
  const _CategoryTile({
    required this.category,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  /// The stored name, which its icon and colour go by; [label] is what the person reads.
  final String category;
  final String label;
  final bool selected;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final tint = categoryColor(context, category);
    return Semantics(
      button: true,
      selected: selected,
      label: label,
      excludeSemantics: true,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
        child: AnimatedContainer(
          duration: SmartSpendMotion.short,
          width: 88,
          padding: const EdgeInsets.symmetric(
            vertical: SmartSpendSpacing.sm,
            horizontal: SmartSpendSpacing.xs,
          ),
          decoration: BoxDecoration(
            color: selected ? tint.withValues(alpha: 0.14) : null,
            border: Border.all(color: selected ? tint : colors.border),
            borderRadius: BorderRadius.circular(SmartSpendRadii.md),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(categoryIcon(category), color: tint),
              const SizedBox(height: SmartSpendSpacing.xs),
              Text(
                label,
                textAlign: TextAlign.center,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: textTheme.labelSmall,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
