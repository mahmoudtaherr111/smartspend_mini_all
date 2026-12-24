import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/cairo_time.dart';
import '../../l10n/app_localizations.dart';
import '../infrastructure/remote_config.dart';
import 'ledger_providers.dart';
import 'ledger_widgets.dart';
import 'offline/removals.dart';
import 'removal_notice.dart';

/// Transaction search screen (REC-11): search transactions by name, category, note or merchant.
/// Supports Arabic letter normalization (ا/أ/إ, ه/ة, ي/ى), older results a page at a time, a month filter,
/// offline cache search, and detailed empty states.
class TransactionSearchScreen extends ConsumerStatefulWidget {
  const TransactionSearchScreen({super.key});

  static const path = '/search';

  @override
  ConsumerState<TransactionSearchScreen> createState() =>
      _TransactionSearchScreenState();
}

class _TransactionSearchScreenState
    extends ConsumerState<TransactionSearchScreen> {
  final TextEditingController _controller = TextEditingController();
  final FocusNode _focusNode = FocusNode();
  Timer? _debounceTimer;
  String _activeQuery = '';
  String? _selectedMonth;

  @override
  void initState() {
    super.initState();
    _controller.addListener(_onTextChanged);
  }

  @override
  void dispose() {
    _debounceTimer?.cancel();
    _controller.removeListener(_onTextChanged);
    _controller.dispose();
    _focusNode.dispose();
    super.dispose();
  }

  void _onTextChanged() {
    final text = _controller.text;
    _debounceTimer?.cancel();
    _debounceTimer = Timer(const Duration(milliseconds: 300), () {
      if (mounted && _activeQuery != text) {
        setState(() {
          _activeQuery = text;
        });
      }
    });
  }

  void _clear() {
    _debounceTimer?.cancel();
    _controller.clear();
    setState(() {
      _activeQuery = '';
    });
    _focusNode.requestFocus();
  }

  TransactionSearchQuery _buildSearchQuery(String trimmed) {
    if (_selectedMonth != null) {
      final range = calendarMonthDayRange(_selectedMonth!);
      return (query: trimmed, startDate: range.startDay, endDate: range.endDay);
    }
    return (query: trimmed, startDate: null, endDate: null);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final words = DateWords.of(context);
    final colors = context.smartSpendColors;
    final hiddenIds = ref.watch(hiddenEntryIdsProvider);
    final today = ref.watch(cairoTodayProvider);
    final currentMonth =
        ref.watch(serverMonthProvider).value ??
        '${today.year}-${today.month.toString().padLeft(2, '0')}';
    final trimmedQuery = _activeQuery.trim();
    final searchQuery = _buildSearchQuery(trimmedQuery);

    final AsyncValue<SearchResult>? searchAsync = trimmedQuery.length >= 2
        ? ref.watch(transactionSearchResultsProvider(searchQuery))
        : null;

    Future<void> pickMonth() async {
      final picked = await showSmartSpendMonthPicker(
        context: context,
        selectedMonth: _selectedMonth ?? currentMonth,
        maxMonth: currentMonth,
        title: l10n.monthPickerTitle,
        clearLabel: l10n.monthPickerAllMonths,
      );
      if (picked == null || !mounted) return;
      setState(() {
        _selectedMonth = picked.isEmpty ? null : picked;
      });
    }

    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: ValueListenableBuilder<TextEditingValue>(
          valueListenable: _controller,
          builder: (context, value, _) => TextField(
            controller: _controller,
            focusNode: _focusNode,
            autofocus: true,
            textInputAction: TextInputAction.search,
            decoration: InputDecoration(
              hintText: l10n.searchHint,
              isDense: true,
              filled: false,
              border: InputBorder.none,
              enabledBorder: InputBorder.none,
              focusedBorder: InputBorder.none,
              errorBorder: InputBorder.none,
              disabledBorder: InputBorder.none,
              prefixIcon: const Icon(Icons.search_rounded),
              suffixIcon: value.text.isNotEmpty
                  ? IconButton(
                      icon: const Icon(Icons.clear_rounded, size: 20),
                      onPressed: _clear,
                    )
                  : null,
            ),
          ),
        ),
        actions: [
          IconButton(
            tooltip: l10n.monthFilterTooltip,
            icon: const Icon(Icons.calendar_month_rounded),
            onPressed: pickMonth,
          ),
        ],
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (_selectedMonth case final month?)
            Padding(
              padding: const EdgeInsets.fromLTRB(
                SmartSpendSpacing.screen,
                SmartSpendSpacing.xs,
                SmartSpendSpacing.screen,
                SmartSpendSpacing.xs,
              ),
              child: Align(
                alignment: AlignmentDirectional.centerStart,
                child: InputChip(
                  avatar: const Icon(Icons.calendar_month_rounded, size: 18),
                  label: Text(words.month(month)),
                  onPressed: pickMonth,
                  onDeleted: () => setState(() {
                    _selectedMonth = null;
                  }),
                ),
              ),
            ),
          Expanded(
            child: () {
              if (trimmedQuery.length < 2) {
                return Center(
                  child: Padding(
                    padding: const EdgeInsets.all(SmartSpendSpacing.xl),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(
                          Icons.search_rounded,
                          size: 48,
                          color: colors.mutedForeground.withValues(alpha: 0.4),
                        ),
                        const SizedBox(height: SmartSpendSpacing.md),
                        Text(
                          trimmedQuery.isEmpty
                              ? l10n.searchTitle
                              : l10n.searchHint,
                          textAlign: TextAlign.center,
                          style: Theme.of(context).textTheme.bodyLarge!
                              .copyWith(color: colors.mutedForeground),
                        ),
                      ],
                    ),
                  ),
                );
              }

              return searchAsync!.when(
                loading: () => const Padding(
                  padding: EdgeInsets.all(SmartSpendSpacing.screen),
                  child: LedgerSkeleton(rows: 5),
                ),
                error: (err, _) => Center(
                  child: Padding(
                    padding: const EdgeInsets.all(SmartSpendSpacing.xl),
                    child: ErrorState(
                      message: switch (err) {
                        ApiException(:final message) when message.isNotEmpty =>
                          message,
                        _ => l10n.ledgerLoadFailed,
                      },
                      retryLabel: l10n.retry,
                      onRetry: () => ref.invalidate(
                        transactionSearchResultsProvider(searchQuery),
                      ),
                    ),
                  ),
                ),
                data: (result) {
                  final visible = result.entries
                      .where((e) => !e.goneWith(hiddenIds))
                      .toList();
                  final older = OlderEntriesFooter(
                    searchedFrom: visible.isEmpty ? null : result.searchedFrom,
                    busy: result.loadingMore,
                    error: switch (result.moreError) {
                      null => null,
                      ApiException(:final message) when message.isNotEmpty =>
                        message,
                      _ => l10n.ledgerLoadFailed,
                    },
                    onPressed: () => ref
                        .read(
                          transactionSearchResultsProvider(searchQuery)
                              .notifier,
                        )
                        .loadMore(),
                  );

                  return Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (result.isOffline)
                        OfflineBanner(l10n.searchOfflineNotice),
                      Expanded(
                        child: visible.isEmpty
                            ? ListView(
                                padding: const EdgeInsets.all(
                                  SmartSpendSpacing.xl,
                                ),
                                children: [
                                  const SizedBox(height: SmartSpendSpacing.xl),
                                  EmptyState(
                                    icon: Icons.search_off_rounded,
                                    title: l10n.searchEmptyTitle(trimmedQuery),
                                    message: switch (result.searchedFrom) {
                                      final from? when result.hasMore =>
                                        l10n.searchedBackTo(
                                          words.date(cairoNow(from)),
                                        ),
                                      _ => l10n.searchEmptyBody,
                                    },
                                  ),
                                  if (result.hasMore) older,
                                ],
                              )
                            : ListView(
                                padding: const EdgeInsets.fromLTRB(
                                  SmartSpendSpacing.screen,
                                  SmartSpendSpacing.sm,
                                  SmartSpendSpacing.screen,
                                  SmartSpendSpacing.xl,
                                ),
                                children: [
                                  LedgerDayList(
                                    entries: visible,
                                    onDelete: (entry) =>
                                        deleteEntryWithUndo(context, entry),
                                  ),
                                  if (result.hasMore) older,
                                ],
                              ),
                      ),
                    ],
                  );
                },
              );
            }(),
          ),
        ],
      ),
    );
  }
}
