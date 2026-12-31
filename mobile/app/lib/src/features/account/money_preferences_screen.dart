import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import 'account_providers.dart';
import 'payday_refresh.dart';

/// Screen for configuring payday (financial month start), currency, and decimal places (ACC-02).
class MoneyPreferencesScreen extends ConsumerStatefulWidget {
  const MoneyPreferencesScreen({super.key});

  static const path = '/more/money-prefs';

  @override
  ConsumerState<MoneyPreferencesScreen> createState() =>
      _MoneyPreferencesScreenState();
}

class _MoneyPreferencesScreenState
    extends ConsumerState<MoneyPreferencesScreen> {
  final _incomeController = TextEditingController();
  final _incomeFocusNode = FocusNode();
  bool _hasFixedSalary = false;
  int _salaryDay = 1;
  String _currency = 'EGP';
  bool _saving = false;
  bool _initialized = false;
  String? _incomeError;

  @override
  void dispose() {
    _incomeController.dispose();
    _incomeFocusNode.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_initialized) return;
    final l10n = AppLocalizations.of(context);
    final rawIncome = _incomeController.text.trim();
    num? parsedIncome;
    if (rawIncome.isNotEmpty) {
      parsedIncome = parseAmount(rawIncome);
      if (parsedIncome == null || parsedIncome <= 0) {
        setState(() => _incomeError = l10n.moneyPrefsInvalidIncome);
        return;
      }
    }
    setState(() {
      _incomeError = null;
      _saving = true;
    });
    try {
      final repo = ref.read(accountRepositoryProvider);
      await repo.updateMoneyPreferences(
        hasFixedSalary: _hasFixedSalary,
        salaryDay: _hasFixedSalary ? _salaryDay : null,
        monthlyIncome: parsedIncome?.toDouble(),
        currency: _currency,
      );
      refreshAfterPaydayChange(ref);
      if (mounted) {
        showSmartSpendNotice(context, l10n.moneyPrefsSaved);
      }
    } on ApiException catch (e) {
      if (mounted) {
        showSmartSpendNotice(context, e.message);
      }
    } on Object {
      if (mounted) {
        showSmartSpendNotice(context, l10n.genericActionFailed);
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;

    final profileAsync = ref.watch(userProfileProvider);

    profileAsync.whenData((profile) {
      if (!_initialized) {
        _hasFixedSalary = profile.hasFixedSalary;
        _salaryDay = profile.salaryDay;
        _currency = profile.currency.isNotEmpty ? profile.currency : 'EGP';
        final income = profile.monthlyIncome;
        if (income != null && income > 0) {
          _incomeController.text = income == income.roundToDouble()
              ? '${income.round()}'
              : '$income';
        }
        _initialized = true;
      }
    });

    return Scaffold(
      appBar: AppBar(title: Text(l10n.moneyPrefsTitle)),
      body: !_initialized
          ? profileAsync.isLoading
                ? const Center(child: CircularProgressIndicator())
                : profileAsync.hasError
                ? Center(
                    child: ErrorState(
                      message: l10n.genericActionFailed,
                      retryLabel: l10n.retry,
                      onRetry: () => ref.invalidate(userProfileProvider),
                    ),
                  )
                : const Center(child: CircularProgressIndicator())
          : SmartSpendKeyboardAccessory(
              focusNodes: [_incomeFocusNode],
              doneLabel: l10n.keyboardDone,
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(SmartSpendSpacing.screen),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    GroupedSection(
                      title: l10n.moneyPrefsSalaryDay,
                      children: [
                        SwitchListTile.adaptive(
                          value: _hasFixedSalary,
                          onChanged: _saving
                              ? null
                              : (enabled) =>
                                    setState(() => _hasFixedSalary = enabled),
                          title: Text(
                            l10n.moneyPrefsFixedPaydayToggle,
                            style: textTheme.titleSmall,
                          ),
                          subtitle: Text(
                            _hasFixedSalary
                                ? l10n.moneyPrefsSalaryDayBody
                                : l10n.moneyPrefsCalendarMonthHint,
                            style: textTheme.bodySmall?.copyWith(
                              color: colors.mutedForeground,
                              height: 1.45,
                            ),
                          ),
                        ),
                        if (_hasFixedSalary)
                          Padding(
                            padding: const EdgeInsets.fromLTRB(
                              SmartSpendSpacing.md,
                              0,
                              SmartSpendSpacing.md,
                              SmartSpendSpacing.md,
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                const Divider(height: 1),
                                const SizedBox(height: SmartSpendSpacing.md),
                                Wrap(
                                  alignment: WrapAlignment.spaceBetween,
                                  crossAxisAlignment: WrapCrossAlignment.center,
                                  spacing: SmartSpendSpacing.sm,
                                  children: [
                                    Text(
                                      l10n.appDayP0OfTheMonth('$_salaryDay'),
                                      style: textTheme.titleMedium?.copyWith(
                                        color: colors.accent,
                                      ),
                                    ),
                                    Text(
                                      _salaryDay == 1
                                          ? l10n.appStartOfMonth
                                          : l10n.moneyPrefsCyclePreview(
                                              '$_salaryDay',
                                              '${_salaryDay - 1}',
                                            ),
                                      style: textTheme.bodySmall?.copyWith(
                                        color: colors.mutedForeground,
                                      ),
                                    ),
                                  ],
                                ),
                                Slider(
                                  value: _salaryDay.toDouble(),
                                  min: 1,
                                  max: 31,
                                  divisions: 30,
                                  label: '$_salaryDay',
                                  onChanged: _saving
                                      ? null
                                      : (val) => setState(
                                          () => _salaryDay = val.round(),
                                        ),
                                ),
                              ],
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: SmartSpendSpacing.lg),
                    GroupedSection(
                      title: l10n.moneyPrefMonthlyIncomeLabel,
                      children: [
                        Padding(
                          padding: const EdgeInsets.all(SmartSpendSpacing.md),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              TextField(
                                controller: _incomeController,
                                focusNode: _incomeFocusNode,
                                enabled: !_saving,
                                keyboardType:
                                    const TextInputType.numberWithOptions(
                                      decimal: true,
                                    ),
                                onChanged: (_) {
                                  if (_incomeError != null) {
                                    setState(() => _incomeError = null);
                                  }
                                },
                                decoration: InputDecoration(
                                  labelText: l10n.moneyPrefMonthlyIncomeLabel,
                                  helperText: l10n.moneyPrefMonthlyIncomeHint,
                                  errorText: _incomeError,
                                  prefixIcon: const Icon(
                                    Icons.payments_outlined,
                                  ),
                                  border: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(
                                      SmartSpendRadii.md,
                                    ),
                                  ),
                                ),
                              ),
                              const SizedBox(height: SmartSpendSpacing.md),
                              ListTile(
                                contentPadding: EdgeInsets.zero,
                                leading: const Icon(
                                  Icons.currency_exchange_rounded,
                                ),
                                title: Text(l10n.moneyPrefCurrencyLabel),
                                trailing: Text(
                                  _currency,
                                  style: textTheme.titleSmall?.copyWith(
                                    color: colors.accent,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: SmartSpendSpacing.xl),
                    SmartSpendButton(
                      label: l10n.profileSave,
                      busy: _saving,
                      // A save sends every field, so it waits for what they are now.
                      onPressed: _initialized ? _save : null,
                    ),
                  ],
                ),
              ),
            ),
    );
  }
}
