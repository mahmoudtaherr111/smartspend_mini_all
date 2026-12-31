import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/cairo_time.dart';
import '../../l10n/app_localizations.dart';
import '../account/money_preferences_screen.dart';
import '../account/smart_profile.dart';
import '../commitments/add_commitment_screen.dart';
import '../commitments/commitment_api.dart';
import '../commitments/commitment_models.dart';
import '../commitments/commitment_ui.dart' hide dayKeyOf;
import '../commitments/commitments_screen.dart';
import '../infrastructure/remote_config.dart';
import '../ledger/ledger_providers.dart';
import '../plans/plan_providers.dart';
import '../stats/stats_providers.dart';
import '../wallets/quick_balance_sheet.dart';
import '../wallets/wallet_providers.dart';
import '../wallets/wallets_screen.dart';
import 'calendar_grid.dart';
import 'calendar_models.dart';
import 'calendar_providers.dart';
import 'payday_tip.dart';

/// The Calendar & Payday Planning screen (CAL-01..CAL-06, STA-12).
/// Answers "Am I going to be OK until payday?" in one second with a number and a sentence,
/// provides a Cairo-week spending heatmap grid, commitments tracker with settling,
/// and active plan steps with Cairo reminders.
class CalendarScreen extends ConsumerWidget {
  const CalendarScreen({super.key});

  static const path = '/calendar';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final online = ref.watch(networkStatusProvider);
    final commitmentsOn =
        ref.watch(userPlanProvider).value?.commitmentsEnabled ?? true;
    final offset = ref.watch(calendarMonthOffsetProvider);
    final salaryDay = ref.watch(salaryDayProvider).value;
    final overviewAsync = ref.watch(coachOverviewProvider);
    final statsAsync = ref.watch(calendarMonthStatsProvider);
    final words = DateWords.of(context);
    final today = formatCairoIsoDate(ref.watch(cairoTodayProvider));
    // Rebuilds when the line is shown, closed or retired.
    ref.watch(paydayTipProvider);

    // Compute month key and current target date
    final currentMonth = calendarMonthKey(
      ref.watch(serverMonthProvider).value,
      0,
    );
    final monthKey = calendarMonthKey(
      ref.watch(serverMonthProvider).value,
      offset,
    );
    // Each day's commitment dates, for the logos on the grid and the day's sheet.
    final dues = <String, List<DueDate>>{};
    if (commitmentsOn) {
      for (final due
          in ref.watch(commitmentsMonthProvider(monthKey)).value ??
              const <DueDate>[]) {
        dues.putIfAbsent(due.day, () => []).add(due);
      }
    }
    final monthParts = monthKey.split('-');
    final targetDate = DateTime(
      int.parse(monthParts[0]),
      int.parse(monthParts[1]),
    );

    Future<void> refresh() async {
      ref.invalidate(coachOverviewProvider);
      ref.invalidate(commitmentsMonthProvider);
      ref.invalidate(calendarMonthStatsProvider);
      ref.invalidate(smartProfileProvider);
      ref.invalidate(walletsProvider);
      try {
        await Future.wait([
          ref.read(coachOverviewProvider.future),
          ref.read(calendarMonthStatsProvider.future),
        ]);
      } on Object {
        // The screen says what could not be loaded.
      }
    }

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.navCalendar),
        actions: [
          if (commitmentsOn)
            IconButton(
              tooltip: AppLocalizations.of(context).calAddACommitmentOrIncome,
              icon: const Icon(Icons.add_rounded),
              onPressed: () => context.push(AddCommitmentScreen.path),
            ),
        ],
      ),
      body: Column(
        children: [
          if (!online) OfflineBanner(l10n.offlineBanner),
          Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: SmartSpendSpacing.sm,
            ),
            child: MonthSwitcher(
              label: words.month(monthKey),
              previousTooltip: l10n.statsPreviousMonth,
              nextTooltip: l10n.statsNextMonth,
              pickTooltip: l10n.monthPickerTitle,
              onPrevious: () =>
                  ref.read(calendarMonthOffsetProvider.notifier).previous(),
              // Months ahead show the commitment dates to come; their spending is simply empty.
              onNext: offset <= -CalendarMonthOffset.monthsAhead
                  ? null
                  : () => ref.read(calendarMonthOffsetProvider.notifier).next(),
              onPickMonth: () async {
                final maxMonth = monthBefore(
                  currentMonth,
                  -CalendarMonthOffset.monthsAhead,
                );
                final picked = await showSmartSpendMonthPicker(
                  context: context,
                  selectedMonth: monthKey,
                  maxMonth: maxMonth,
                  title: l10n.monthPickerTitle,
                );
                if (!context.mounted) return;
                if (picked != null && picked.isNotEmpty) {
                  ref
                      .read(calendarMonthOffsetProvider.notifier)
                      .setOffset(monthsBetween(currentMonth, picked));
                }
              },
            ),
          ),

          // Payday month helper banner (STA-12): an explanation that retires (payday_tip.dart).
          if (salaryDay != null &&
              salaryDay > 1 &&
              ref
                  .watch(paydayTipProvider.notifier)
                  .visibleFor(salaryDay, today))
            _PaydayMonthBanner(salaryDay: salaryDay, today: today),

          Expanded(
            child: RefreshIndicator(
              onRefresh: refresh,
              child: ListView(
                padding: const EdgeInsets.all(SmartSpendSpacing.screen),
                children: [
                  // Hero Section: Cash position until payday (CAL-02)
                  if (overviewAsync.hasError && overviewAsync.hasValue) ...[
                    InlineMessage(
                      l10n.calLastPlanSeen,
                      tone: MessageTone.warning,
                    ),
                    const SizedBox(height: SmartSpendSpacing.sm),
                  ],
                  overviewAsync.when(
                    skipError: true,
                    data: (overview) => _HeroPaydayPlan(
                      overview: overview,
                      salaryDay: salaryDay,
                      commitmentsOn: commitmentsOn,
                    ),
                    loading: () => const _HeroLoadingPlaceholder(),
                    // A failed load must end in a way forward, never in a spinner that never stops.
                    error: (_, _) => ErrorState(
                      message: AppLocalizations.of(context).calendarLoadFailed,
                      retryLabel: AppLocalizations.of(context).retry,
                      onRetry: () => ref.invalidate(coachOverviewProvider),
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.lg),

                  // Calendar Grid Section (CAL-01)
                  statsAsync.when(
                    data: (stats) {
                      final daySpendMap = {
                        for (final p in stats.dayTrend) p.date: p.amount,
                      };
                      return _CalendarSection(
                        year: targetDate.year,
                        month: targetDate.month,
                        daySpendMap: daySpendMap,
                        salaryDay: salaryDay,
                        dues: dues,
                      );
                    },
                    loading: () => const Center(
                      child: Padding(
                        padding: EdgeInsets.all(SmartSpendSpacing.lg),
                        child: CircularProgressIndicator.adaptive(),
                      ),
                    ),
                    // The days seen before keep their figures; the rest are unknown, not empty.
                    error: (_, _) => _CalendarSection(
                      year: targetDate.year,
                      month: targetDate.month,
                      daySpendMap: {
                        for (final p in [...?statsAsync.value?.dayTrend])
                          p.date: p.amount,
                      },
                      salaryDay: salaryDay,
                      dues: dues,
                      failed: true,
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.xl),

                  // Commitments & Expected Income (CAL-03, CAL-04)
                  if (commitmentsOn) ...[
                    overviewAsync.when(
                      skipError: true,
                      data: (overview) =>
                          _CommitmentsSection(due: overview.due),
                      loading: () => const SizedBox.shrink(),
                      error: (_, _) => const SizedBox.shrink(),
                    ),
                    const SizedBox(height: SmartSpendSpacing.xl),
                  ],

                  // Active Plan Steps & Reminders (CAL-05, CAL-06)
                  overviewAsync.when(
                    skipError: true,
                    data: (overview) {
                      final plan = overview.plan;
                      if (plan == null) {
                        return const SizedBox.shrink();
                      }
                      return _ActivePlanSection(plan: plan, steps: plan.steps);
                    },
                    loading: () => const SizedBox.shrink(),
                    error: (_, _) => const SizedBox.shrink(),
                  ),
                  const SizedBox(height: SmartSpendSpacing.xxl),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Banner explaining the payday financial month shift (STA-12). Each day it shows is counted once, and closing it
/// or opening the payday setting from it retires it ([PaydayTipController]).
class _PaydayMonthBanner extends ConsumerStatefulWidget {
  const _PaydayMonthBanner({required this.salaryDay, required this.today});

  final int salaryDay;
  final String today;

  @override
  ConsumerState<_PaydayMonthBanner> createState() => _PaydayMonthBannerState();
}

class _PaydayMonthBannerState extends ConsumerState<_PaydayMonthBanner> {
  @override
  void initState() {
    super.initState();
    _countToday();
  }

  @override
  void didUpdateWidget(covariant _PaydayMonthBanner old) {
    super.didUpdateWidget(old);
    if (old.salaryDay != widget.salaryDay || old.today != widget.today) {
      _countToday();
    }
  }

  void _countToday() => WidgetsBinding.instance.addPostFrameCallback((_) {
    if (mounted) {
      ref
          .read(paydayTipProvider.notifier)
          .shown(widget.salaryDay, widget.today);
    }
  });

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final salaryDay = widget.salaryDay;
    final l10n = AppLocalizations.of(context);

    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: SmartSpendSpacing.screen,
        vertical: SmartSpendSpacing.xs,
      ),
      child: Material(
        color: colors.accent.withValues(alpha: 0.08),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
          side: BorderSide(color: colors.accent.withValues(alpha: 0.2)),
        ),
        child: InkWell(
          key: const Key('payday-month-banner'),
          borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
          onTap: () {
            ref.read(paydayTipProvider.notifier).retire(salaryDay);
            context.push(MoneyPreferencesScreen.path);
          },
          child: Padding(
            padding: const EdgeInsetsDirectional.only(
              start: SmartSpendSpacing.md,
              top: SmartSpendSpacing.xs,
              bottom: SmartSpendSpacing.xs,
            ),
            child: Row(
              children: [
                Icon(
                  Icons.info_outline_rounded,
                  size: 18,
                  color: colors.accent,
                ),
                const SizedBox(width: SmartSpendSpacing.sm),
                Expanded(
                  child: Text(
                    l10n.calYourFinancialMonthStartsOn(
                      '$salaryDay',
                      '${salaryDay - 1}',
                    ),
                    style: textTheme.bodySmall?.copyWith(
                      color: colors.foreground,
                    ),
                  ),
                ),
                IconButton(
                  key: const Key('payday-month-banner-close'),
                  tooltip: l10n.calClose,
                  icon: Icon(
                    Icons.close_rounded,
                    size: 18,
                    color: colors.mutedForeground,
                  ),
                  onPressed: () =>
                      ref.read(paydayTipProvider.notifier).retire(salaryDay),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Hero section answering "Am I going to be OK until payday?" (CAL-02).
class _HeroPaydayPlan extends StatelessWidget {
  const _HeroPaydayPlan({
    required this.overview,
    this.salaryDay,
    this.commitmentsOn = true,
  });

  final CoachOverviewData overview;
  final int? salaryDay;
  final bool commitmentsOn;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final pos = overview.position;

    final l10n = AppLocalizations.of(context);
    // With no known balance the headline is what is due (when commitments are on): what would be left is unknown.
    final free = pos.freeBeforeIncome;
    final showDuesHeadline = commitmentsOn && free == null;
    final heroColor = free == null
        ? colors.foreground
        : free >= 0
        ? colors.accent
        : colors.danger;

    final days = '${pos.days}';
    final explanationSentence = switch ((pos.untilIsPayday, showDuesHeadline)) {
      (true, true) => l10n.calDaysToPaydayDues(days, '${salaryDay ?? 1}'),
      (false, true) => l10n.calDaysToMonthEndDues(days),
      (true, false) => l10n.calP0DaysToPaydayDay(days, '${salaryDay ?? 1}'),
      (false, false) => l10n.calP0DaysToTheEnd(days),
    };

    return Container(
      padding: const EdgeInsets.all(SmartSpendSpacing.screen),
      decoration: BoxDecoration(
        color: colors.surface,
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                Icons.account_balance_wallet_outlined,
                size: 20,
                color: colors.mutedForeground,
              ),
              const SizedBox(width: SmartSpendSpacing.xs),
              Expanded(
                child: Text(
                  showDuesHeadline
                      ? l10n.calDueUntilPayday
                      : l10n.calLeftUntilPayday,
                  style: textTheme.labelLarge?.copyWith(
                    color: colors.mutedForeground,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: SmartSpendSpacing.xs),
          Text(
            explanationSentence,
            style: textTheme.bodyMedium?.copyWith(color: colors.foreground),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          FittedBox(
            fit: BoxFit.scaleDown,
            alignment: AlignmentDirectional.centerStart,
            child: Text(
              free != null
                  ? moneyText(context, free)
                  : commitmentsOn
                  ? moneyText(context, pos.duesKnown)
                  : l10n.calNotRecorded,
              style: textTheme.displaySmall?.copyWith(color: heroColor),
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          const Divider(height: 1),
          const SizedBox(height: SmartSpendSpacing.md),

          // Honest status notes from server position (CAL-02)
          for (final note in [
            if (free != null && pos.unknownBalanceAge)
              AppLocalizations.of(context).calOneBalanceHasNoKnown,
            if (commitmentsOn && pos.unknownAmounts.isNotEmpty)
              AppLocalizations.of(context)
                  .calCommitmentsWithNoKnownAmount(pos.unknownAmounts),
            if (commitmentsOn && pos.undatedItems.isNotEmpty)
              AppLocalizations.of(context)
                  .calCommitmentsWithNoDateSo(pos.undatedItems),
          ])
            Padding(
              padding: const EdgeInsets.only(bottom: SmartSpendSpacing.xs),
              child: Row(
                children: [
                  Icon(
                    Icons.info_outline_rounded,
                    size: 15,
                    color: colors.mutedForeground,
                  ),
                  const SizedBox(width: SmartSpendSpacing.xs),
                  Expanded(
                    child: Text(
                      note,
                      style: textTheme.bodySmall?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          if ((free != null && pos.unknownBalanceAge) ||
              (commitmentsOn && pos.unknownAmounts.isNotEmpty) ||
              (commitmentsOn && pos.undatedItems.isNotEmpty))
            const SizedBox(height: SmartSpendSpacing.xs),

          if (commitmentsOn && pos.unmarkedCount > 0)
            Padding(
              padding: const EdgeInsets.only(bottom: SmartSpendSpacing.sm),
              child: InlineMessage(
                l10n.calUnmarkedDates(pos.unmarkedCount),
                tone: MessageTone.info,
                action: TextButton(
                  key: const ValueKey('calendar-unmarked'),
                  onPressed: () => context.push(CommitmentsScreen.path),
                  child: Text(l10n.calUnmarkedOpen),
                ),
              ),
            ),
          if (free == null)
            Padding(
              padding: const EdgeInsets.only(bottom: SmartSpendSpacing.sm),
              child: InlineMessage(
                l10n.calNoBalanceYet,
                tone: MessageTone.info,
                action: TextButton(
                  key: const ValueKey('calendar-add-balance'),
                  onPressed: () => context.push(WalletsScreen.path),
                  child: Text(l10n.calAddBalance),
                ),
              ),
            ),

          // A plan on an old balance says so and offers a one-tap quick update sheet right on the calendar.
          Consumer(
            builder: (context, ref, _) {
              final wallets = ref.watch(walletsProvider).value ?? const [];
              final stale = staleWallets(wallets, clock.now());
              if (free == null || stale.isEmpty) {
                return const SizedBox.shrink();
              }
              final l10n = AppLocalizations.of(context);
              return Padding(
                padding: const EdgeInsets.only(bottom: SmartSpendSpacing.sm),
                child: InlineMessage(
                  l10n.calOldBalances,
                  tone: MessageTone.warning,
                  action: TextButton(
                    onPressed: () async {
                      if (await showQuickBalanceUpdateSheet(
                            context,
                            wallets: stale,
                            onOpenAllWallets: () =>
                                context.push(WalletsScreen.path),
                          ) &&
                          context.mounted) {
                        showSmartSpendNotice(
                          context,
                          l10n.walletQuickUpdateDone,
                        );
                      }
                    },
                    child: Text(l10n.calUpdateBalances),
                  ),
                ),
              );
            },
          ),

          // Financial breakdowns
          Wrap(
            spacing: SmartSpendSpacing.md,
            runSpacing: SmartSpendSpacing.sm,
            children: [
              if (commitmentsOn)
                ConstrainedBox(
                  constraints: const BoxConstraints(minWidth: 130),
                  child: _MetricItem(
                    label: AppLocalizations.of(context).calTotalCommitments,
                    value: moneyText(context, pos.duesKnown),
                    icon: Icons.assignment_outlined,
                  ),
                ),
              ConstrainedBox(
                constraints: const BoxConstraints(minWidth: 130),
                child: _MetricItem(
                  label: AppLocalizations.of(context).calWalletBalances,
                  value: free != null
                      ? moneyText(context, pos.walletsTotal)
                      : AppLocalizations.of(context).calNotRecorded,
                  icon: Icons.payments_outlined,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _MetricItem extends StatelessWidget {
  const _MetricItem({
    required this.label,
    required this.value,
    required this.icon,
  });

  final String label;
  final String value;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;

    return Container(
      padding: const EdgeInsets.all(SmartSpendSpacing.sm),
      decoration: BoxDecoration(
        color: colors.background,
        borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(icon, size: 14, color: colors.mutedForeground),
              const SizedBox(width: SmartSpendSpacing.xs),
              Expanded(
                child: Text(
                  label,
                  style: textTheme.labelSmall?.copyWith(
                    color: colors.mutedForeground,
                  ),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          ),
          const SizedBox(height: SmartSpendSpacing.xs / 2),
          Text(
            value,
            style: textTheme.titleSmall?.copyWith(color: colors.foreground),
          ),
        ],
      ),
    );
  }
}

class _HeroLoadingPlaceholder extends StatelessWidget {
  const _HeroLoadingPlaceholder();

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return Container(
      height: 180,
      decoration: BoxDecoration(
        color: colors.surface,
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
      ),
      child: const Center(child: CircularProgressIndicator.adaptive()),
    );
  }
}

/// Calendar grid section card (CAL-01).
class _CalendarSection extends StatelessWidget {
  const _CalendarSection({
    required this.year,
    required this.month,
    required this.daySpendMap,
    this.salaryDay,
    this.dues = const {},
    this.failed = false,
  });

  /// The month's figures could not be loaded: days without one are unknown, not empty.
  final bool failed;
  final int year;
  final int month;
  final Map<String, num> daySpendMap;
  final int? salaryDay;
  final Map<String, List<DueDate>> dues;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;

    return Container(
      padding: const EdgeInsets.all(SmartSpendSpacing.screen),
      decoration: BoxDecoration(
        color: colors.surface,
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                Icons.calendar_today_rounded,
                size: 20,
                color: colors.foreground,
              ),
              const SizedBox(width: SmartSpendSpacing.xs),
              Expanded(
                child: Text(
                  AppLocalizations.of(context).calThisMonthSSpending,
                  style: textTheme.titleMedium?.copyWith(
                    color: colors.foreground,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: SmartSpendSpacing.xs),
          Text(
            AppLocalizations.of(context).calTapADayToSee,
            style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          if (failed) ...[
            InlineMessage(
              AppLocalizations.of(context).calMonthNotLoaded,
              tone: MessageTone.warning,
            ),
            const SizedBox(height: SmartSpendSpacing.md),
          ],
          CalendarGrid(
            year: year,
            month: month,
            daySpendMap: daySpendMap,
            salaryDay: salaryDay,
            dues: dues,
          ),
        ],
      ),
    );
  }
}

/// Commitments & Income section (CAL-03, CAL-04): the due dates `coach.overview` lists, 45 days either side of
/// today, each with the status the server gave it.
class _CommitmentsSection extends ConsumerWidget {
  const _CommitmentsSection({required this.due});

  final List<DueDate> due;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Expanded(
              child: Text(
                AppLocalizations.of(context).calCommitmentsAndExpectedIncome,
                style: textTheme.titleMedium?.copyWith(
                  color: colors.foreground,
                ),
              ),
            ),
            TextButton(
              onPressed: () => context.push(CommitmentsScreen.path),
              child: Text(AppLocalizations.of(context).cmSeeAll),
            ),
          ],
        ),
        const SizedBox(height: SmartSpendSpacing.xs),
        if (due.isEmpty)
          Container(
            padding: const EdgeInsets.all(SmartSpendSpacing.lg),
            decoration: BoxDecoration(
              color: colors.surface,
              borderRadius: BorderRadius.circular(SmartSpendRadii.md),
            ),
            child: Center(
              child: Text(
                AppLocalizations.of(context).calNoCommitmentsThisMonthAdd,
                textAlign: TextAlign.center,
                style: textTheme.bodySmall?.copyWith(
                  color: colors.mutedForeground,
                ),
              ),
            ),
          )
        else
          ...due.map(
            (item) => _CommitmentCard(
              key: ValueKey('due-${item.cashflowId}-${item.dueDay}'),
              item: item,
            ),
          ),
      ],
    );
  }
}

/// One due date on the calendar. What can be done with it is what its own page does: `PaySheet` pays or links it, and
/// the commitment is unlinked and stopped through `CommitmentApi`.
class _CommitmentCard extends ConsumerWidget {
  const _CommitmentCard({super.key, required this.item});

  final DueDate item;

  /// Unlinks every payment of this due date; the recorded payments themselves stay as they are.
  Future<void> _undoPaid(BuildContext context, WidgetRef ref) async {
    final failed = AppLocalizations.of(context).calWeCouldnTUndoIt;
    try {
      final api = ref.read(commitmentApiProvider);
      for (final settlement in item.settlements) {
        await api.unlink(settlement.id);
      }
    } on Object {
      if (context.mounted) showSmartSpendNotice(context, failed);
    }
    refreshCommitments(ref);
  }

  /// Ends the whole commitment after the user confirms: it stops showing and stops counting; what was paid stays.
  Future<void> _stop(BuildContext context, WidgetRef ref) async {
    final l10n = AppLocalizations.of(context);
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(l10n.calStopThisCommitment),
        content: Text(l10n.calStopCommitmentP0Explained(item.title)),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(l10n.appCancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            style: TextButton.styleFrom(
              foregroundColor: Theme.of(dialogContext).colorScheme.error,
            ),
            child: Text(l10n.calStop),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      await ref.read(commitmentApiProvider).setStatus(item.cashflowId, 'ended');
    } on Object {
      if (context.mounted) {
        showSmartSpendNotice(context, l10n.calWeCouldnTStopIt);
      }
    }
    refreshCommitments(ref);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final l10n = AppLocalizations.of(context);

    final (statusLabel, statusColor) = dueStatusLook(context, item);

    return Container(
      margin: const EdgeInsets.only(bottom: SmartSpendSpacing.sm),
      padding: const EdgeInsets.all(SmartSpendSpacing.md),
      decoration: BoxDecoration(
        color: colors.surface,
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
      ),
      child: Row(
        children: [
          CircleAvatar(
            backgroundColor: colors.background,
            child: Icon(
              item.isIncome
                  ? Icons.arrow_downward_rounded
                  : Icons.arrow_upward_rounded,
              color: item.isIncome ? colors.accent : colors.foreground,
              size: 20,
            ),
          ),
          const SizedBox(width: SmartSpendSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        item.title,
                        style: textTheme.titleSmall?.copyWith(
                          color: colors.foreground,
                        ),
                      ),
                    ),
                    Text(
                      item.amount == null
                          ? '—'
                          : '${item.estimated ? '${l10n.cmAbout} ' : ''}${moneyText(context, item.amount!)}',
                      style: textTheme.titleSmall?.copyWith(
                        color: colors.foreground,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: SmartSpendSpacing.xs),
                Wrap(
                  spacing: SmartSpendSpacing.sm,
                  runSpacing: 2,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Text(
                      l10n.calDueOnDayP0(commitmentDayLabel(context, item.day)),
                      style: textTheme.labelSmall?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: SmartSpendSpacing.sm,
                        vertical: SmartSpendSpacing.xs / 2,
                      ),
                      decoration: BoxDecoration(
                        color: statusColor.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
                      ),
                      child: Text(
                        statusLabel,
                        style: textTheme.labelSmall?.copyWith(
                          color: statusColor,
                        ),
                      ),
                    ),
                    if (item.status == 'partial' && item.remaining != null)
                      Text(
                        l10n.appP0Left(moneyText(context, item.remaining!)),
                        style: textTheme.labelSmall?.copyWith(
                          color: colors.mutedForeground,
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(width: SmartSpendSpacing.sm),
          if (!item.isPaid)
            OutlinedButton(
              style: OutlinedButton.styleFrom(
                minimumSize: const Size(48, 36),
                padding: const EdgeInsets.symmetric(
                  horizontal: SmartSpendSpacing.md,
                ),
              ),
              onPressed: () => PaySheet.show(context, item),
              child: Text(item.isIncome ? l10n.cmGotIt : l10n.cmPaidIt),
            )
          else
            IconButton(
              icon: const Icon(Icons.check_circle_rounded),
              color: colors.accent,
              tooltip: l10n.calPaidTapToUndo,
              onPressed: item.settlements.isEmpty
                  ? null
                  : () => _undoPaid(context, ref),
            ),
          PopupMenuButton<String>(
            tooltip: l10n.calMoreOptions,
            icon: Icon(Icons.more_vert_rounded, color: colors.mutedForeground),
            onSelected: (value) {
              if (value == 'stop') _stop(context, ref);
            },
            itemBuilder: (_) => [
              PopupMenuItem(
                value: 'stop',
                child: Text(l10n.calStopThisCommitment),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// Active plan section and steps (CAL-05, CAL-06).
class _ActivePlanSection extends ConsumerWidget {
  const _ActivePlanSection({required this.plan, required this.steps});

  final ActivePlan plan;
  final List<PlanStep> steps;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;

    return Container(
      padding: const EdgeInsets.all(SmartSpendSpacing.screen),
      decoration: BoxDecoration(
        color: colors.surface,
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
        border: Border.all(color: colors.accent.withValues(alpha: 0.3)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Row(
                  children: [
                    Icon(Icons.flag_rounded, color: colors.accent, size: 22),
                    const SizedBox(width: SmartSpendSpacing.xs),
                    Expanded(
                      child: Text(
                        AppLocalizations.of(context).calActiveSavingPlan,
                        style: textTheme.titleMedium?.copyWith(
                          color: colors.foreground,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              TextButton(
                onPressed: () async {
                  final l10n = AppLocalizations.of(context);
                  final confirmed = await confirmInSheet(
                    context: context,
                    title: l10n.savingPlanEndConfirmTitle,
                    message: l10n.savingPlanEndConfirmBody,
                    confirmLabel: l10n.savingPlanEndConfirmAction,
                    cancelLabel: l10n.appCancel,
                  );
                  if (!confirmed) return;
                  try {
                    await ref.read(calendarApiProvider).endPlan(plan.id);
                    ref.invalidate(coachOverviewProvider);
                  } on Object {
                    if (context.mounted) {
                      showSmartSpendNotice(context, l10n.genericActionFailed);
                    }
                  }
                },
                child: Text(AppLocalizations.of(context).calEndThePlan),
              ),
            ],
          ),
          const SizedBox(height: SmartSpendSpacing.xs),
          Text(
            plan.goal ?? plan.title,
            style: textTheme.titleSmall?.copyWith(color: colors.foreground),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          const Divider(height: 1),
          const SizedBox(height: SmartSpendSpacing.md),
          Text(
            AppLocalizations.of(context).calPlanSteps,
            style: textTheme.labelLarge?.copyWith(
              color: colors.mutedForeground,
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          ...steps.map((step) => _StepTile(step: step)),
        ],
      ),
    );
  }
}

class _StepTile extends ConsumerWidget {
  const _StepTile({required this.step});

  final PlanStep step;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;

    final isDone = step.status == 'done';
    final isSkipped = step.status == 'skipped';

    return Container(
      margin: const EdgeInsets.only(bottom: SmartSpendSpacing.sm),
      padding: const EdgeInsets.all(SmartSpendSpacing.sm),
      decoration: BoxDecoration(
        color: colors.background,
        borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
      ),
      child: Row(
        children: [
          Checkbox(
            value: isDone,
            activeColor: colors.accent,
            onChanged: (val) async {
              final newStatus = (val == true) ? 'done' : 'pending';
              await ref
                  .read(calendarApiProvider)
                  .setStepStatus(stepId: step.id, status: newStatus);
              ref.invalidate(coachOverviewProvider);
            },
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  step.title,
                  style: textTheme.bodyMedium?.copyWith(
                    decoration: isDone ? TextDecoration.lineThrough : null,
                    color: isDone ? colors.mutedForeground : colors.foreground,
                  ),
                ),
              ],
            ),
          ),
          // Cairo reminder button (CAL-05)
          IconButton(
            icon: Icon(
              step.hasReminder
                  ? Icons.alarm_on_rounded
                  : Icons.alarm_add_rounded,
              size: 20,
              color: step.hasReminder ? colors.accent : colors.mutedForeground,
            ),
            tooltip: step.hasReminder
                ? AppLocalizations.of(context).calReminderOn
                : AppLocalizations.of(context).calTurnOnAReminder,
            onPressed: () async {
              if (step.hasReminder) {
                await ref.read(calendarApiProvider).cancelReminder(step.id);
                if (context.mounted) {
                  showSmartSpendNotice(
                    context,
                    AppLocalizations.of(context).calReminderCancelled,
                  );
                }
              } else {
                // 9:00 tomorrow on Cairo's clock: the day comes from the server (mobile rule 8), the phone's
                // clock only until the server has answered.
                final today =
                    ref.read(coachOverviewProvider).value?.today ??
                    dayKeyOf(cairoNowDate());
                final tomorrow = addDaysToDayKey(today, 1);
                if (tomorrow == null) return;
                await ref
                    .read(calendarApiProvider)
                    .setReminder(stepId: step.id, at: '${tomorrow}T09:00');
                if (context.mounted) {
                  showSmartSpendNotice(
                    context,
                    AppLocalizations.of(context).calReminderSetCairoTime,
                  );
                }
              }
              ref.invalidate(coachOverviewProvider);
            },
          ),
          if (!isDone && !isSkipped)
            IconButton(
              icon: const Icon(Icons.close_rounded, size: 18),
              tooltip: AppLocalizations.of(context).calSkipThisStep,
              onPressed: () async {
                await ref
                    .read(calendarApiProvider)
                    .setStepStatus(stepId: step.id, status: 'skipped');
                ref.invalidate(coachOverviewProvider);
              },
            ),
        ],
      ),
    );
  }
}
