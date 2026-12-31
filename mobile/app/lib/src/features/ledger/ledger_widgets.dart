import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/cairo_time.dart';
import '../../l10n/app_localizations.dart';
import 'category_names.dart';
import 'category_style.dart';
import 'ledger_models.dart';
import 'ledger_providers.dart';
import 'offline/removals.dart';
import 'transaction_detail_screen.dart';

/// The month at a glance: what was spent, what came in, and how many transactions, from
/// `expense.getMonthSummary`.
class MonthSummaryCard extends ConsumerWidget {
  const MonthSummaryCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final month = ref.watch(currentMonthProvider).value;
    final summary = ref.watch(monthSummaryProvider);
    final monthName = month == null
        ? ''
        : DateWords.of(context).monthName(month);

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.lg),
        child: () {
          final MonthSummary? value = summary.value;
          if (value != null) {
            return Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  l10n.summarySpentIn(monthName),
                  style: textTheme.bodyMedium?.copyWith(
                    color: colors.mutedForeground,
                  ),
                ),
                const SizedBox(height: SmartSpendSpacing.xs),
                AmountText(value.expense, style: textTheme.displaySmall),
                const SizedBox(height: SmartSpendSpacing.md),
                // Wraps onto two lines on a narrow phone or with large text instead of overflowing.
                Wrap(
                  alignment: WrapAlignment.spaceBetween,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  spacing: SmartSpendSpacing.md,
                  runSpacing: SmartSpendSpacing.xs,
                  children: [
                    Wrap(
                      spacing: SmartSpendSpacing.xs,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text(
                          '${l10n.summaryIncome} ',
                          style: textTheme.bodyMedium?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                        AmountText(
                          value.income,
                          kind: AmountKind.income,
                          style: textTheme.bodyLarge,
                        ),
                      ],
                    ),
                    Text(
                      l10n.summaryCount(value.count),
                      style: textTheme.bodyMedium?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                  ],
                ),
              ],
            );
          }
          if (summary.hasError) {
            return Row(
              children: [
                Expanded(child: Text(l10n.summaryLoadFailed)),
                SmartSpendButton(
                  label: l10n.retry,
                  variant: ButtonVariant.quiet,
                  expand: false,
                  onPressed: () => ref.invalidate(monthSummaryProvider),
                ),
              ],
            );
          }
          return const Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Skeleton(width: 110),
              SizedBox(height: SmartSpendSpacing.sm),
              Skeleton(width: 180, height: 36),
              SizedBox(height: SmartSpendSpacing.md),
              Skeleton(width: 220),
            ],
          );
        }(),
      ),
    );
  }
}

/// Transactions under a heading for each day: «النهارده», «امبارح», «الخميس 15 أكتوبر». Tapping any row opens its
/// detail screen with a shared-element flight (REC-08, MON-03, FND-05). With [onDelete], a row can be swiped toward
/// the start of the line (to the right in Arabic, the mirror of a list's left swipe on iOS), or deleted through the
/// screen reader's actions menu (rule 12.2: every gesture has another way).
class LedgerDayList extends ConsumerStatefulWidget {
  const LedgerDayList({
    super.key,
    required this.entries,
    this.onDelete,
    this.onEntryTap,
  });

  final List<LedgerEntry> entries;
  final void Function(LedgerEntry entry)? onDelete;
  final void Function(LedgerEntry entry, Object heroTag)? onEntryTap;

  @override
  ConsumerState<LedgerDayList> createState() => _LedgerDayListState();
}

class _LedgerDayListState extends ConsumerState<LedgerDayList> {
  final Object _heroScope = Object();

  @override
  Widget build(BuildContext context) {
    final hiddenIds = ref.watch(hiddenEntryIdsProvider);
    final words = DateWords.of(context);
    final now = cairoNow(clock.now());
    final items = _flattenDayItems(
      widget.entries,
      hiddenIds: hiddenIds,
      words: words,
      now: now,
    );
    final children = <Widget>[
      for (final item in items)
        switch (item) {
          _DayHeaderItem(:final label) => SectionHeader(label),
          _DayEntryItem(:final entry) => _buildEntryRow(
            context,
            entry,
            heroScope: _heroScope,
            onDelete: widget.onDelete,
            onEntryTap: widget.onEntryTap,
          ),
        },
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: children,
    );
  }
}

/// Lazy sliver version of [LedgerDayList]: builds only visible headers and rows regardless of how many pages are loaded.
class SliverLedgerDayList extends ConsumerStatefulWidget {
  const SliverLedgerDayList({
    super.key,
    required this.entries,
    this.onDelete,
    this.onEntryTap,
  });

  final List<LedgerEntry> entries;
  final void Function(LedgerEntry entry)? onDelete;
  final void Function(LedgerEntry entry, Object heroTag)? onEntryTap;

  @override
  ConsumerState<SliverLedgerDayList> createState() =>
      _SliverLedgerDayListState();
}

class _SliverLedgerDayListState extends ConsumerState<SliverLedgerDayList> {
  final Object _heroScope = Object();

  @override
  Widget build(BuildContext context) {
    final hiddenIds = ref.watch(hiddenEntryIdsProvider);
    final words = DateWords.of(context);
    final now = cairoNow(clock.now());
    final items = _flattenDayItems(
      widget.entries,
      hiddenIds: hiddenIds,
      words: words,
      now: now,
    );
    return SliverList.builder(
      itemCount: items.length,
      itemBuilder: (context, index) => switch (items[index]) {
        _DayHeaderItem(:final label) => SectionHeader(label),
        _DayEntryItem(:final entry) => _buildEntryRow(
          context,
          entry,
          heroScope: _heroScope,
          onDelete: widget.onDelete,
          onEntryTap: widget.onEntryTap,
        ),
      },
    );
  }
}

sealed class _DayListItem {
  const _DayListItem();
}

final class _DayHeaderItem extends _DayListItem {
  const _DayHeaderItem(this.label);

  final String label;
}

final class _DayEntryItem extends _DayListItem {
  const _DayEntryItem(this.entry);

  final LedgerEntry entry;
}

List<_DayListItem> _flattenDayItems(
  List<LedgerEntry> entries, {
  required Set<int> hiddenIds,
  required DateWords words,
  required DateTime now,
}) {
  final items = <_DayListItem>[];
  String? currentDay;
  for (final entry in entries) {
    if (entry.goneWith(hiddenIds)) continue;
    final day = words.day(cairoNow(entry.date), now: now);
    if (day != currentDay) {
      currentDay = day;
      items.add(_DayHeaderItem(day));
    }
    items.add(_DayEntryItem(entry));
  }
  return items;
}

Widget _buildEntryRow(
  BuildContext context,
  LedgerEntry entry, {
  required Object heroScope,
  void Function(LedgerEntry entry)? onDelete,
  void Function(LedgerEntry entry, Object heroTag)? onEntryTap,
}) {
  final heroTag = (heroScope, entry.id);
  return _EntryRow(
    entry: entry,
    heroTag: heroTag,
    onDelete: onDelete,
    onTap: () {
      if (onEntryTap != null) {
        onEntryTap(entry, heroTag);
        return;
      }
      context.push(
        TransactionDetailScreen.pathFor(entry.id),
        extra: TransactionDetailLaunch(entry: entry, heroTag: heroTag),
      );
    },
  );
}

class _EntryRow extends StatelessWidget {
  const _EntryRow({
    required this.entry,
    required this.heroTag,
    required this.onTap,
    this.onDelete,
  });

  final LedgerEntry entry;
  final Object heroTag;
  final VoidCallback onTap;
  final void Function(LedgerEntry entry)? onDelete;

  @override
  Widget build(BuildContext context) {
    final words = DateWords.of(context);
    final colors = context.smartSpendColors;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final category =
        entry.purposeLabels?.label(arabic: arabic) ??
        categoryName(entry.category, arabic: arabic);
    final title = entry.titleFor(arabic: arabic);
    // A row without its own description is titled by its category: the subtitle does not repeat it.
    final filing = title == category ? '' : '${inlineName(category)} · ';
    final row = TransactionRow(
      icon: categoryIcon(entry.category),
      iconColor: categoryColor(context, entry.category),
      title: title,
      subtitle:
          '$filing${inlineName(words.clock(cairoNow(entry.date)))}${(entry.bundleFee ?? 0) > 0 ? ' · ${AppLocalizations.of(context).captureFeeLabel}: ${moneyText(context, entry.bundleFee!)}' : ''}',
      amount: entry.displayAmount,
      kind: entryKind(entry),
      heroTag: heroTag,
      onTap: onTap,
    );
    final delete = onDelete;
    if (delete == null) return row;

    final label = AppLocalizations.of(context).deleteAction;
    return Semantics(
      customSemanticsActions: {
        CustomSemanticsAction(label: label): () => delete(entry),
      },
      child: Dismissible(
        key: ValueKey(entry.id),
        direction: DismissDirection.endToStart,
        onDismissed: (_) => delete(entry),
        background: Container(
          alignment: AlignmentDirectional.centerEnd,
          padding: const EdgeInsetsDirectional.only(end: SmartSpendSpacing.xl),
          decoration: BoxDecoration(
            color: colors.danger.withValues(alpha: 0.16),
            borderRadius: BorderRadius.circular(SmartSpendRadii.md),
          ),
          child: Icon(Icons.delete_outline_rounded, color: colors.danger),
        ),
        child: row,
      ),
    );
  }
}

/// Under a search that may go further back: how far it looked, and the button that goes on.
class OlderEntriesFooter extends StatelessWidget {
  const OlderEntriesFooter({
    required this.onPressed,
    this.label,
    this.searchedFrom,
    this.busy = false,
    this.error,
    super.key,
  });

  final VoidCallback onPressed;

  /// What the button says; a search goes on by default.
  final String? label;

  /// The oldest moment looked at so far.
  final DateTime? searchedFrom;
  final bool busy;
  final String? error;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Padding(
      padding: const EdgeInsets.only(top: SmartSpendSpacing.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (error case final String message) ...[
            InlineMessage(message),
            const SizedBox(height: SmartSpendSpacing.sm),
          ] else if (searchedFrom case final DateTime from) ...[
            Text(
              l10n.searchedBackTo(DateWords.of(context).date(cairoNow(from))),
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodySmall
                  ?.copyWith(color: context.smartSpendColors.mutedForeground),
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
          ],
          SmartSpendButton(
            label: label ?? l10n.searchOlderAction,
            variant: ButtonVariant.secondary,
            busy: busy,
            onPressed: onPressed,
          ),
        ],
      ),
    );
  }
}

/// Placeholder rows in the shape of transactions, while the list loads.
class LedgerSkeleton extends StatelessWidget {
  const LedgerSkeleton({super.key, this.rows = 4});

  final int rows;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        for (var i = 0; i < rows; i++)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: SmartSpendSpacing.sm),
            child: Row(
              children: [
                Skeleton(width: 44, height: 44),
                SizedBox(width: SmartSpendSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Skeleton(width: 140),
                      SizedBox(height: SmartSpendSpacing.xs),
                      Skeleton(width: 90, height: 12),
                    ],
                  ),
                ),
                Skeleton(width: 64, height: 18),
              ],
            ),
          ),
      ],
    );
  }
}
