import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/preferences.dart';
import '../../l10n/app_localizations.dart';
import '../ledger/category_names.dart';
import '../ledger/category_style.dart';
import '../ledger/ledger_api.dart';
import '../ledger/ledger_providers.dart';
import '../plans/plan_providers.dart';
import '../stats/stats_providers.dart';
import 'ai_chat_view.dart';
import 'ai_models.dart';
import 'ai_providers.dart';

/// Monthly insights report view with instant cache loading, verified facts, and export (AI-06, AI-08).
class AiReportView extends ConsumerStatefulWidget {
  const AiReportView({super.key});

  @override
  ConsumerState<AiReportView> createState() => _AiReportViewState();
}

class _AiReportViewState extends ConsumerState<AiReportView> {
  bool _isRefreshing = false;
  bool _isExporting = false;
  final Map<String, MonthlyInsights> _ephemeralReports = {};

  String _reportKey(String month, AppLanguage language) =>
      '${language.code}:$month';

  /// Makes the month's report, or a fresh one with [force]: the only place a report calls the model.
  Future<void> _handleRefresh(String month, {bool force = true}) async {
    if (_isRefreshing) return;
    final key = _reportKey(month, ref.read(languageProvider));
    setState(() => _isRefreshing = true);
    try {
      final generated = await ref
          .read(aiApiProvider)
          .generateMonthlyInsights(month: month, forceRefresh: force);
      if (generated.persisted) {
        if (mounted) setState(() => _ephemeralReports.remove(key));
        ref.invalidate(monthlyReportFamily(month));
      } else if (mounted) {
        setState(() => _ephemeralReports[key] = generated);
      }
    } on Object catch (error) {
      if (mounted) {
        showSmartSpendNotice(
          context,
          error is ApiException
              ? error.message
              : AppLocalizations.of(context).aiWeCouldnTUpdateThe,
        );
      }
    } finally {
      if (mounted) setState(() => _isRefreshing = false);
    }
  }

  Future<void> _handleExport(String month) async {
    final plan = ref.read(userPlanProvider).value;
    // A plan that cannot be known now stops nobody: the server decides.
    if (plan != null && !plan.proReportEnabled) {
      await showUpgradePromptSheet(
        context: context,
        reason: UpgradeLimitReason.export,
      );
      return;
    }

    setState(() => _isExporting = true);
    try {
      final html = await ref.read(aiApiProvider).exportMonthlyReportHtml(month);
      if (html.isEmpty) throw StateError('empty report');
      final folder = await getTemporaryDirectory();
      final file = File('${folder.path}/smartspend-report-$month.html');
      await file.writeAsString(html);
      await SharePlus.instance.share(
        ShareParams(files: [XFile(file.path, mimeType: 'text/html')]),
      );
    } on Object {
      if (mounted) {
        showSmartSpendNotice(
          context,
          AppLocalizations.of(context).aiWeCouldnTExportThe,
        );
      }
    } finally {
      if (mounted) setState(() => _isExporting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    // Loaded with the page, so exporting already knows what the plan has.
    ref.listen(userPlanProvider, (_, _) {});
    final current = ref.watch(currentMonthProvider);
    final salaryDay = ref.watch(salaryDayProvider).value;
    final monthsBack = ref.watch(reportMonthsBackProvider);
    final months = ref.read(reportMonthsBackProvider.notifier);

    return current.when(
      loading: () => const _ReportSkeleton(),
      error: (_, _) => Center(
        child: ErrorState(
          message: l10n.aiWeCanTLoadThe2,
          retryLabel: l10n.retry,
          onRetry: () => ref.invalidate(currentMonthProvider),
        ),
      ),
      data: (currentMonth) {
        final month = monthBefore(currentMonth, monthsBack);
        final language = ref.watch(languageProvider);
        final ephemeral = _ephemeralReports[_reportKey(month, language)];
        final report = ref.watch(monthlyReportFamily(month));
        // Read again only when the ledger changed: a report that was not kept stands on the old figures.
        ref.listen(monthlyReportFamily(month), (before, now) {
          final key = _reportKey(month, language);
          if (now is AsyncData &&
              (before?.hasValue ?? false) &&
              _ephemeralReports.containsKey(key)) {
            setState(() => _ephemeralReports.remove(key));
          }
        });
        final words = DateWords.of(context);
        final cycleSubtitle = salaryDay != null && salaryDay > 1
            ? (() {
                final range = financialMonthDayRange(
                  month,
                  salaryDay: salaryDay,
                );
                return words.cycleRange(range.startDay, range.endDay);
              })()
            : null;
        return ListView(
          padding: const EdgeInsets.symmetric(
            horizontal: SmartSpendSpacing.screen,
            vertical: SmartSpendSpacing.md,
          ),
          children: [
            MonthSwitcher(
              label: words.month(month),
              subtitle: cycleSubtitle,
              onPrevious: months.previous,
              onNext: monthsBack == 0 ? null : months.next,
              previousTooltip: l10n.aiPreviousMonth,
              nextTooltip: l10n.aiNextMonth,
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            ...report.when(
              skipLoadingOnReload: false,
              loading: () => [const _ReportSkeleton()],
              error: (_, _) => [
                ErrorState(
                  message: l10n.aiWeCanTLoadThe2,
                  retryLabel: l10n.retry,
                  onRetry: () => ref.invalidate(monthlyReportFamily(month)),
                ),
              ],
              data: (data) {
                final displayed = ephemeral ?? data;
                return displayed == null
                    ? [_notMadeYet(month)]
                    : _reportContent(displayed, month);
              },
            ),
          ],
        );
      },
    );
  }

  /// No report for [month] yet: say what it is and make it on request, with the button busy while it is written.
  Widget _notMadeYet(String month) {
    final l10n = AppLocalizations.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        EmptyState(
          icon: Icons.auto_awesome_outlined,
          title: l10n.aiReportNotMadeTitle(
            DateWords.of(context).monthName(month),
          ),
          message: l10n.aiReportNotMadeBody,
        ),
        SmartSpendButton(
          label: l10n.aiMakeTheReport,
          icon: Icons.auto_awesome_rounded,
          busy: _isRefreshing,
          onPressed: () => _handleRefresh(month, force: false),
        ),
      ],
    );
  }

  List<Widget> _reportContent(MonthlyInsights report, String month) {
    final l10n = AppLocalizations.of(context);
    final totals = report.totals;
    final writtenDay = report.writtenDay;
    return [
      if (totals != null) ...[
        GroupedSection(
          children: [
            _totalRow(
              Icons.arrow_upward_rounded,
              l10n.aiCompareSpending,
              totals.expense,
            ),
            _totalRow(
              Icons.arrow_downward_rounded,
              l10n.aiCompareIncome,
              totals.income,
            ),
            _totalRow(
              Icons.account_balance_wallet_outlined,
              l10n.aiCompareNet,
              totals.net,
            ),
          ],
        ),
        const SizedBox(height: SmartSpendSpacing.md),
      ],
      if (report.hasLowData) ...[
        InlineMessage(
          l10n.aiLimitedDataRecordMoreThis,
          tone: MessageTone.warning,
        ),
        const SizedBox(height: SmartSpendSpacing.md),
      ],
      for (final alert in report.alerts) ...[
        InlineMessage(
          AiMarkdownBody.stripMarkers(alert),
          tone: alert.contains('🚨') || alert.contains('⚠️')
              ? MessageTone.warning
              : MessageTone.success,
        ),
        const SizedBox(height: SmartSpendSpacing.sm),
      ],
      GroupedCard(
        title: l10n.aiThisMonthSAnalysis,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            AiMarkdownBody(text: report.responseText),
            if (writtenDay != null) ...[
              const SizedBox(height: SmartSpendSpacing.sm),
              Text(
                (report.changedSinceWritten
                    ? l10n.aiReportWrittenBeforeChanges
                    : l10n.aiReportWrittenOn)(
                  DateWords.of(context).dayMonth(writtenDay),
                ),
                style: Theme.of(context).textTheme.bodySmall
                    ?.copyWith(color: context.smartSpendColors.mutedForeground),
              ),
            ],
          ],
        ),
      ),
      if (report.dataTable.isNotEmpty) ...[
        const SizedBox(height: SmartSpendSpacing.md),
        GroupedSection(
          title: l10n.aiTopConfirmedSpending,
          children: [
            for (final row in report.dataTable)
              _categoryRow(
                (row['category'] as String?) ?? l10n.aiGeneral,
                (row['amount'] as num?)?.toDouble() ?? 0,
                row['percent'] == null ? null : '${row['percent']}%',
              ),
          ],
        ),
      ],
      const SizedBox(height: SmartSpendSpacing.lg),
      if (report.persisted) ...[
        SmartSpendButton(
          label: l10n.aiExportTheReport,
          icon: Icons.ios_share_rounded,
          busy: _isExporting,
          onPressed: () => _handleExport(month),
        ),
        const SizedBox(height: SmartSpendSpacing.sm),
      ],
      SmartSpendButton(
        label: report.persisted && report.isPreCloseDraft
            ? l10n.aiMakeTheReport
            : l10n.aiAnalyzeAgain,
        icon: report.persisted && report.isPreCloseDraft
            ? Icons.auto_awesome_rounded
            : Icons.refresh_rounded,
        variant: report.persisted && report.isPreCloseDraft
            ? ButtonVariant.primary
            : ButtonVariant.secondary,
        busy: _isRefreshing,
        onPressed: () => _handleRefresh(month),
      ),
      const SizedBox(height: SmartSpendSpacing.xl),
    ];
  }

  Widget _totalRow(IconData icon, String title, num value) {
    return GroupedRow(
      icon: icon,
      title: title,
      value: Text(
        moneyText(context, value),
        style: Theme.of(context).textTheme.titleMedium,
      ),
    );
  }

  Widget _categoryRow(String category, double amount, String? percent) {
    return GroupedRow(
      icon: categoryIcon(category),
      tint: categoryColor(context, category),
      title: context.categoryText(category),
      subtitle: percent,
      value: AmountText(amount),
    );
  }
}

/// The report's shape while it loads.
class _ReportSkeleton extends StatelessWidget {
  const _ReportSkeleton();

  @override
  Widget build(BuildContext context) {
    return const Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Skeleton(height: 180),
        SizedBox(height: SmartSpendSpacing.md),
        Skeleton(height: 60),
        SizedBox(height: SmartSpendSpacing.sm),
        Skeleton(height: 60),
      ],
    );
  }
}
