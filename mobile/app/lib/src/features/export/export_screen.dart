import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/cairo_time.dart';
import '../../l10n/app_localizations.dart';
import '../business/business_providers.dart';
import '../ledger/ledger_api.dart';
import '../ledger/ledger_providers.dart';
import '../stats/stats_providers.dart';
import 'export_api.dart';
import 'export_models.dart';

/// Screen allowing the user to export transactions and exercise their Law 151 data access right (REC-15).
class ExportScreen extends ConsumerStatefulWidget {
  const ExportScreen({super.key});

  static const path = '/more/export';

  @override
  ConsumerState<ExportScreen> createState() => _ExportScreenState();
}

class _ExportScreenState extends ConsumerState<ExportScreen> {
  ExportPeriod _period = ExportPeriod.thisMonth;
  ExportFormat _format = ExportFormat.xlsx;
  ExportScope? _scopeOverride;
  int _selectedYear = cairoNowDate().year;

  bool _loading = false;
  String? _error;
  File? _exportedFile;

  ExportScope _effectiveScope(int? activeBusinessId) {
    final override = _scopeOverride;
    if (override == ExportScope.activeBusiness && activeBusinessId == null) {
      return ExportScope.personal;
    }
    return override ??
        (activeBusinessId != null
            ? ExportScope.activeBusiness
            : ExportScope.personal);
  }

  Future<void> _runExport() async {
    setState(() {
      _loading = true;
      _error = null;
      _exportedFile = null;
    });

    final now = cairoNowDate();
    final salaryDay = await ref
        .read(salaryDayProvider.future)
        .catchError((_) => null);
    if (!mounted) return;
    DateTime? startDate;
    DateTime? endDate = now;

    switch (_period) {
      case ExportPeriod.thisMonth:
        final monthKey = currentMonthKey(now, salaryDay: salaryDay);
        final range = financialMonthDayRange(monthKey, salaryDay: salaryDay);
        startDate = parseCairoIsoDate(range.startDay);
        endDate = parseCairoIsoDate(range.endDay) ?? now;
        break;
      case ExportPeriod.lastThreeMonths:
        final currentKey = currentMonthKey(now, salaryDay: salaryDay);
        final startKey = monthBefore(currentKey, 2);
        final startRange = financialMonthDayRange(
          startKey,
          salaryDay: salaryDay,
        );
        final endRange = financialMonthDayRange(
          currentKey,
          salaryDay: salaryDay,
        );
        startDate = parseCairoIsoDate(startRange.startDay);
        endDate = parseCairoIsoDate(endRange.endDay) ?? now;
        break;
      case ExportPeriod.specificYear:
        startDate = DateTime(_selectedYear, 1, 1);
        endDate = DateTime(_selectedYear, 12, 31);
        break;
      case ExportPeriod.allTime:
        startDate = null;
        endDate = null;
        break;
    }

    try {
      final api = ref.read(exportApiProvider);
      final activeBusinessId = ref.read(activeBusinessIdProvider);
      final scope = _effectiveScope(activeBusinessId);
      final file = await api.exportExpenses(
        format: _format,
        startDate: startDate,
        endDate: endDate,
        businessId: scope == ExportScope.activeBusiness
            ? activeBusinessId
            : null,
        personalOnly: scope == ExportScope.personal,
      );
      if (!mounted) return;
      setState(() {
        _loading = false;
        _exportedFile = file;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = AppLocalizations.of(context).appWeCouldnTPrepareThe;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final l10n = AppLocalizations.of(context);
    final activeBusinessId = ref.watch(activeBusinessIdProvider);
    final currentScope = _effectiveScope(activeBusinessId);
    final currentYear = cairoNowDate().year;
    final years = [for (var y = currentYear; y >= 2016; y--) y];
    final scopes = [
      ExportScope.personal,
      if (activeBusinessId != null) ExportScope.activeBusiness,
      ExportScope.all,
    ];

    return Scaffold(
      appBar: AppBar(title: Text(AppLocalizations.of(context).appExportMyData)),
      body: ListView(
        padding: const EdgeInsets.all(SmartSpendSpacing.screen),
        children: [
          Container(
            padding: const EdgeInsets.all(SmartSpendSpacing.md),
            decoration: BoxDecoration(
              color: colors.surface,
              borderRadius: BorderRadius.circular(SmartSpendRadii.lg),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 44,
                  height: 44,
                  decoration: BoxDecoration(
                    color: colors.accent.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                  ),
                  child: Icon(
                    Icons.file_download_outlined,
                    color: colors.accent,
                    size: 24,
                  ),
                ),
                const SizedBox(width: SmartSpendSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        AppLocalizations.of(context).appYourDataIsAlwaysYours,
                        style: Theme.of(context).textTheme.titleMedium!
                            .copyWith(color: colors.foreground),
                      ),
                      const SizedBox(height: SmartSpendSpacing.xs),
                      Text(
                        AppLocalizations.of(context)
                            .appDownloadEverythingYouRecordedIn,
                        style: Theme.of(context).textTheme.bodyMedium!
                            .copyWith(color: colors.mutedForeground),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.xl),
          Text(
            AppLocalizations.of(context).appPeriod,
            style: Theme.of(context).textTheme.titleMedium!
                .copyWith(color: colors.foreground),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          RadioGroup<ExportPeriod>(
            groupValue: _period,
            onChanged: (v) {
              if (_loading || v == null) return;
              setState(() => _period = v);
            },
            child: Column(
              children: [
                for (final p in ExportPeriod.values) ...[
                  Padding(
                    padding: const EdgeInsets.only(
                      bottom: SmartSpendSpacing.xs,
                    ),
                    child: Material(
                      color: _period == p
                          ? colors.accent.withValues(alpha: 0.08)
                          : colors.surface,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                        side: BorderSide(
                          color: _period == p ? colors.accent : colors.border,
                        ),
                      ),
                      child: RadioListTile<ExportPeriod>(
                        value: p,
                        title: Text(
                          switch (p) {
                            ExportPeriod.thisMonth => l10n.appThisMonth,
                            ExportPeriod.lastThreeMonths => l10n.appLast3Months,
                            ExportPeriod.specificYear =>
                              l10n.exportSpecificYear,
                            ExportPeriod.allTime =>
                              l10n.appEverythingFromTheStart,
                          },
                          style:
                              (_period == p
                                      ? Theme.of(context).textTheme.titleSmall
                                      : Theme.of(context).textTheme.bodyMedium)!
                                  .copyWith(color: colors.foreground),
                        ),
                        activeColor: colors.accent,
                      ),
                    ),
                  ),
                ],
                if (_period == ExportPeriod.specificYear) ...[
                  const SizedBox(height: SmartSpendSpacing.xs),
                  DropdownButtonFormField<int>(
                    key: ValueKey('export-year-$_selectedYear'),
                    initialValue: years.contains(_selectedYear)
                        ? _selectedYear
                        : currentYear,
                    decoration: InputDecoration(
                      labelText: l10n.exportSpecificYear,
                    ),
                    items: [
                      for (final y in years)
                        DropdownMenuItem<int>(value: y, child: Text('$y')),
                    ],
                    onChanged: _loading
                        ? null
                        : (y) {
                            if (y != null) setState(() => _selectedYear = y);
                          },
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.lg),
          Text(
            l10n.exportScopeTitle,
            style: Theme.of(context).textTheme.titleMedium!
                .copyWith(color: colors.foreground),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          RadioGroup<ExportScope>(
            groupValue: currentScope,
            onChanged: (v) {
              if (_loading || v == null) return;
              setState(() => _scopeOverride = v);
            },
            child: Column(
              children: [
                for (final s in scopes) ...[
                  Padding(
                    padding: const EdgeInsets.only(
                      bottom: SmartSpendSpacing.xs,
                    ),
                    child: Material(
                      color: currentScope == s
                          ? colors.accent.withValues(alpha: 0.08)
                          : colors.surface,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                        side: BorderSide(
                          color: currentScope == s
                              ? colors.accent
                              : colors.border,
                        ),
                      ),
                      child: RadioListTile<ExportScope>(
                        value: s,
                        title: Text(
                          switch (s) {
                            ExportScope.personal => l10n.exportScopePersonal,
                            ExportScope.activeBusiness =>
                              l10n.exportScopeBusiness,
                            ExportScope.all => l10n.exportScopeAll,
                          },
                          style:
                              (currentScope == s
                                      ? Theme.of(context).textTheme.titleSmall
                                      : Theme.of(context).textTheme.bodyMedium)!
                                  .copyWith(color: colors.foreground),
                        ),
                        activeColor: colors.accent,
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.lg),
          Text(
            AppLocalizations.of(context).appFileType,
            style: Theme.of(context).textTheme.titleMedium!
                .copyWith(color: colors.foreground),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          RadioGroup<ExportFormat>(
            groupValue: _format,
            onChanged: (v) {
              if (_loading || v == null) return;
              setState(() => _format = v);
            },
            child: Column(
              children: [
                for (final f in ExportFormat.values) ...[
                  Padding(
                    padding: const EdgeInsets.only(
                      bottom: SmartSpendSpacing.xs,
                    ),
                    child: Material(
                      color: _format == f
                          ? colors.accent.withValues(alpha: 0.08)
                          : colors.surface,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                        side: BorderSide(
                          color: _format == f ? colors.accent : colors.border,
                        ),
                      ),
                      child: RadioListTile<ExportFormat>(
                        value: f,
                        title: Text(
                          switch (f) {
                            ExportFormat.csv => l10n.appCsvFileSpreadsheet,
                            ExportFormat.xlsx => l10n.appExcelFileXlsx,
                            ExportFormat.json => l10n.appJsonFile,
                          },
                          style:
                              (_format == f
                                      ? Theme.of(context).textTheme.titleSmall
                                      : Theme.of(context).textTheme.bodyMedium)!
                                  .copyWith(color: colors.foreground),
                        ),
                        activeColor: colors.accent,
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.xl),
          // Law 151 note
          Container(
            padding: const EdgeInsets.all(SmartSpendSpacing.md),
            decoration: BoxDecoration(
              color: colors.surfaceRaised,
              borderRadius: BorderRadius.circular(SmartSpendRadii.md),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(
                  Icons.shield_outlined,
                  size: 20,
                  color: colors.mutedForeground,
                ),
                const SizedBox(width: SmartSpendSpacing.sm),
                Expanded(
                  child: Text(
                    AppLocalizations.of(context).appYouHaveTheRightTo,
                    style: Theme.of(context).textTheme.bodySmall!
                        .copyWith(color: colors.mutedForeground),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.xl),
          if (_error != null) ...[
            Container(
              padding: const EdgeInsets.all(SmartSpendSpacing.sm),
              decoration: BoxDecoration(
                color: colors.danger.withValues(alpha: 0.1),
                borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                border: Border.all(color: colors.danger.withValues(alpha: 0.3)),
              ),
              child: Text(
                _error!,
                style: Theme.of(context).textTheme.bodyMedium!
                    .copyWith(color: colors.danger),
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.md),
          ],
          if (_exportedFile != null) ...[
            Container(
              padding: const EdgeInsets.all(SmartSpendSpacing.md),
              decoration: BoxDecoration(
                color: colors.accent.withValues(alpha: 0.1),
                borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                border: Border.all(color: colors.accent.withValues(alpha: 0.4)),
              ),
              child: Row(
                children: [
                  Icon(
                    Icons.check_circle_rounded,
                    color: colors.accent,
                    size: 24,
                  ),
                  const SizedBox(width: SmartSpendSpacing.sm),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          AppLocalizations.of(context).appTheFileIsReady,
                          style: Theme.of(context).textTheme.titleSmall!
                              .copyWith(color: colors.accent),
                        ),
                        Text(
                          _exportedFile!.path
                              .split(Platform.pathSeparator)
                              .last,
                          style: Theme.of(context).textTheme.bodySmall!
                              .copyWith(color: colors.foreground),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.md),
          ],
          if (_exportedFile != null) ...[
            SmartSpendButton(
              label: AppLocalizations.of(context).exportShare,
              icon: Icons.ios_share_rounded,
              onPressed: () => SharePlus.instance.share(
                ShareParams(files: [XFile(_exportedFile!.path)]),
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
          ],
          SmartSpendButton(
            variant: _exportedFile == null
                ? ButtonVariant.primary
                : ButtonVariant.secondary,
            label: _loading
                ? AppLocalizations.of(context).appPreparingTheFile
                : AppLocalizations.of(context).appExportTheFile,
            busy: _loading,
            onPressed: _loading ? null : _runExport,
          ),
          const SizedBox(height: SmartSpendSpacing.xxl),
        ],
      ),
    );
  }
}
