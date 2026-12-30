import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/cairo_time.dart';
import '../../core/providers.dart';
import '../account/smart_profile.dart';
import '../ai/ai_providers.dart'
    show
        monthComparisonFamily,
        monthlyReportFamily,
        quickQuestionsProvider,
        yearlyInsightsFamily;
import '../auth/auth_api.dart';
import '../auth/session_controller.dart';
import '../budgets/budget_providers.dart';
import '../business/business_providers.dart';
import '../calendar/calendar_providers.dart';
import '../commitments/commitment_api.dart';
import '../contacts/contacts_providers.dart';
import '../goals/goals_providers.dart';
import '../infrastructure/remote_config.dart';
import '../seasons/seasons_api.dart';
import '../stats/stats_providers.dart';
import '../wallets/wallet_providers.dart';
import 'category_names.dart';
import 'category_style.dart';
import 'ledger_api.dart';
import 'ledger_models.dart';
import 'offline/ledger_store.dart';
import 'offline/offline_rules.dart';

/// Messenger key for [RecordScreen] so notices raised after popping child sheets or detail screens
/// render above [RecordComposer] instead of covering its send button on the root shell messenger.
final recordMessengerKeyProvider = Provider<GlobalKey<ScaffoldMessengerState>>(
  (ref) => GlobalKey<ScaffoldMessengerState>(),
);

/// Tracks whether [RecordComposer]'s text input currently has focus so [RecordScreen] can hide
/// the bottom composer when an inline question/capture field opens the software keyboard.
final composerFocusedProvider = NotifierProvider<ComposerFocusNotifier, bool>(
  ComposerFocusNotifier.new,
);

class ComposerFocusNotifier extends Notifier<bool> {
  @override
  bool build() => false;

  void setFocused(bool focused) {
    if (state != focused) state = focused;
  }
}

final ledgerApiProvider = Provider<LedgerApi>(
  (ref) => LedgerApi(ref.watch(trpcClientProvider)),
);

/// Where the phone keeps the outbox and the offline copy of the ledger. Tests replace it with a [MemoryLedgerStore].
final ledgerStoreProvider = Provider<LedgerStore>(
  (ref) => FileLedgerStore(getApplicationSupportDirectory),
);

final localLedgerProvider = Provider<LocalLedger>((ref) {
  final ledger = LocalLedger(ref.watch(ledgerStoreProvider));
  ref.onDispose(ledger.close);
  return ledger;
});

/// Who owns cached ledger answers right now: signing out or switching accounts resets providers watching it.
final _ledgerSessionScopeProvider =
    Provider<({bool signedIn, String? accountKey})>(
      (ref) => switch (ref.watch(sessionProvider)) {
        SignedIn(:final user?) => (
          signedIn: true,
          accountKey: accountKeyOf(user),
        ),
        SignedIn() => (signedIn: true, accountKey: null),
        _ => (signedIn: false, accountKey: null),
      },
    );

/// Whether the last call reached the server. Screens show an offline banner while it did not.
final networkStatusProvider = NotifierProvider<NetworkStatus, bool>(
  NetworkStatus.new,
);

class NetworkStatus extends Notifier<bool> {
  @override
  bool build() => true;

  void reached() => state = true;

  void unreachable() => state = false;
}

/// The person's payday when their month starts on it; null when it does not, or when the profile cannot be read
/// (the month then runs from the 1st, as on the web without a profile).
final salaryDayProvider = FutureProvider<int?>((ref) async {
  final scope = ref.watch(_ledgerSessionScopeProvider);
  if (!scope.signedIn) return null;
  try {
    return paydayOf(await ref.watch(smartProfileProvider.future));
  } on Object {
    return null;
  }
});

/// The month shown on the record tab, "2026-10", from the server's date and the payday.
final currentMonthProvider = FutureProvider<String>((ref) async {
  final salaryDay = await ref.watch(salaryDayProvider.future);
  final today = await ref.watch(todayProvider.future);
  return currentMonthKey(today, salaryDay: salaryDay);
});

/// The month's totals; without a network, the last ones seen for the same month.
final monthSummaryProvider = FutureProvider<MonthSummary>((ref) async {
  final month = await ref.watch(currentMonthProvider.future);
  final salaryDay = await ref.watch(salaryDayProvider.future);
  final businessId = ref.watch(activeBusinessIdProvider);
  final local = ref.watch(localLedgerProvider);
  try {
    final summary = await ref
        .watch(ledgerApiProvider)
        .monthSummary(month, salaryDay: salaryDay, businessId: businessId);
    ref.read(networkStatusProvider.notifier).reached();
    if (businessId == null) {
      unawaited(
        local.update(
          (stored) => stored.copyWith(summaryMonth: month, summary: summary),
        ),
      );
    }
    return summary;
  } on ApiNetworkException {
    ref.read(networkStatusProvider.notifier).unreachable();
    if (businessId == null) {
      final stored = await local.snapshot();
      if (stored.summaryMonth == month && stored.summary != null) {
        return stored.summary!;
      }
    }
    rethrow;
  }
});

/// The latest transactions on the record tab; without a network, the last ones seen.
final recentEntriesProvider = FutureProvider<LedgerPage>((ref) async {
  final businessId = ref.watch(activeBusinessIdProvider);
  final local = ref.watch(localLedgerProvider);
  try {
    final page = await ref
        .watch(ledgerApiProvider)
        .list(
          limit: 10,
          businessId: businessId,
          personalOnly: businessId == null,
        );
    ref.read(networkStatusProvider.notifier).reached();
    if (businessId == null) {
      unawaited(local.update((stored) => stored.copyWith(recent: page)));
    }
    return page;
  } on ApiNetworkException {
    ref.read(networkStatusProvider.notifier).unreachable();
    if (businessId == null) {
      final cached = (await local.snapshot()).recent;
      if (cached != null) return cached;
    }
    rethrow;
  }
});

/// One transaction's full row (`expense.getById`), or null when it was deleted elsewhere. Without a network, falls
/// back to any row already loaded or cached on this phone for the same account.
final transactionDetailProvider = FutureProvider.family<LedgerEntry?, int>((
  ref,
  id,
) async {
  final scope = ref.watch(_ledgerSessionScopeProvider);
  if (!scope.signedIn) return null;
  try {
    final entry = await ref.watch(ledgerApiProvider).getById(id);
    ref.read(networkStatusProvider.notifier).reached();
    return entry;
  } on ApiNetworkException {
    ref.read(networkStatusProvider.notifier).unreachable();
    final monthFilter = ref.read(transactionsMonthFilterProvider);
    for (final list in [
      if (monthFilter != null)
        ref.read(allEntriesForMonthProvider(monthFilter)).value?.entries,
      ref.read(allEntriesProvider).value?.entries,
      ref.read(recentEntriesProvider).value?.entries,
    ]) {
      final hit = list?.where((entry) => entry.id == id).firstOrNull;
      if (hit != null) return hit;
    }
    final stored = await ref.read(localLedgerProvider).snapshot();
    final sameAccount =
        scope.accountKey == null ||
        stored.accountKey == null ||
        stored.accountKey == scope.accountKey;
    if (sameAccount) {
      final hit = stored.recent?.entries
          .where((entry) => entry.id == id)
          .firstOrNull;
      if (hit != null) return hit;
    }
    rethrow;
  }
});

/// The people saved on this account (`profile.listContacts`).
final contactsProvider = FutureProvider<List<ContactSummary>>((ref) async {
  final scope = ref.watch(_ledgerSessionScopeProvider);
  if (!scope.signedIn) return const [];
  return ref.watch(ledgerApiProvider).contacts();
});

/// The person's custom categories (`expense.getCategoryList`).
final customCategoriesProvider = FutureProvider<List<String>>((ref) async {
  final scope = ref.watch(_ledgerSessionScopeProvider);
  if (!scope.signedIn) return const [];
  return ref.watch(ledgerApiProvider).customCategories();
});

/// Sentences waiting on the server for an answer (`expense.getPendingClarifications`).
final pendingClarificationsProvider =
    FutureProvider<List<PendingClarification>>((ref) async {
      final scope = ref.watch(_ledgerSessionScopeProvider);
      if (!scope.signedIn) return const [];
      try {
        final items = await ref
            .watch(ledgerApiProvider)
            .pendingClarifications();
        ref.read(networkStatusProvider.notifier).reached();
        return items;
      } on ApiNetworkException {
        ref.read(networkStatusProvider.notifier).unreachable();
        rethrow;
      }
    });

/// Identifies a linked person when listing their transactions.
typedef PersonTransactionsQuery = ({int contactId, String name});

/// A person's transactions a page at a time, in the ledger the person works in now: the entries linked to them, and
/// those that only mention their name (`expense.searchTransactions`) and are linked to nobody. Without a contact it is
/// the loans linked to nobody.
final personTransactionsProvider =
    AsyncNotifierProvider.family<
      PersonTransactions,
      PersonTransactionsState,
      PersonTransactionsQuery
    >(PersonTransactions.new);

final class PersonTransactionsState {
  const PersonTransactionsState({
    required this.entries,
    this.linkedCursor,
    this.mentionsCursor,
    this.mentionsFrom,
    this.loadingMore = false,
    this.moreFailed = false,
  });

  /// Newest first.
  final List<LedgerEntry> entries;

  /// Where the linked entries and the mentions of the name go on; null once each is finished.
  final String? linkedCursor;
  final String? mentionsCursor;

  /// The oldest moment looked at for mentions.
  final DateTime? mentionsFrom;
  final bool loadingMore;
  final bool moreFailed;

  bool get hasMore => linkedCursor != null || mentionsCursor != null;

  PersonTransactionsState loading({bool failed = false}) =>
      PersonTransactionsState(
        entries: entries,
        linkedCursor: linkedCursor,
        mentionsCursor: mentionsCursor,
        mentionsFrom: mentionsFrom,
        loadingMore: !failed,
        moreFailed: failed,
      );
}

class PersonTransactions extends AsyncNotifier<PersonTransactionsState> {
  PersonTransactions(this.query);

  final PersonTransactionsQuery query;

  @override
  Future<PersonTransactionsState> build() async {
    final scope = ref.watch(_ledgerSessionScopeProvider);
    if (!scope.signedIn) return const PersonTransactionsState(entries: []);
    return _page(
      ref.watch(ledgerApiProvider),
      ref.watch(activeBusinessIdProvider),
      null,
    );
  }

  /// Loads what comes after the entries shown.
  Future<void> loadMore() async {
    final current = state.value;
    if (state.isLoading || current == null) return;
    if (current.loadingMore || !current.hasMore) return;
    final businessId = ref.read(activeBusinessIdProvider);
    state = AsyncData(current.loading());
    try {
      final next = await _page(
        ref.read(ledgerApiProvider),
        businessId,
        current,
      );
      if (!ref.mounted || ref.read(activeBusinessIdProvider) != businessId) {
        return;
      }
      state = AsyncData(next);
    } on Object {
      if (ref.mounted) state = AsyncData(current.loading(failed: true));
    }
  }

  Future<PersonTransactionsState> _page(
    LedgerApi api,
    int? businessId,
    PersonTransactionsState? after,
  ) async {
    final contact = query.contactId > 0;
    final (linked, mentions) = await (
      after != null && after.linkedCursor == null
          ? Future.value(const LedgerPage(entries: []))
          : api.list(
              limit: 100,
              contactId: contact ? query.contactId : null,
              unlinkedContact: !contact,
              loanOnly: !contact,
              businessId: businessId,
              personalOnly: businessId == null,
              before: after?.linkedCursor,
            ),
      !contact || (after != null && after.mentionsCursor == null)
          ? Future.value(const SearchPage(entries: []))
          : api.searchTransactions(
              query.name,
              businessId: businessId,
              personalOnly: businessId == null,
              before: after?.mentionsCursor,
            ),
    ).wait;
    final byId = <int, LedgerEntry>{
      for (final entry in after?.entries ?? const <LedgerEntry>[])
        entry.id: entry,
      for (final entry in linked.entries)
        if (contact || (entry.contactId == null && isLoanEntry(entry)))
          entry.id: entry,
    };
    for (final entry in mentions.entries) {
      if (entry.contactId == query.contactId ||
          (entry.contactId == null &&
              namesPerson(
                '${entry.description ?? ''}\n${entry.rawText ?? ''}',
                query.name,
              ))) {
        byId.putIfAbsent(entry.id, () => entry);
      }
    }
    return PersonTransactionsState(
      entries: byId.values.toList()..sort((a, b) => b.date.compareTo(a.date)),
      linkedCursor: linked.nextCursor,
      mentionsCursor: mentions.nextCursor,
      mentionsFrom: mentions.searchedFrom ?? after?.mentionsFrom,
    );
  }
}

/// Entries the server deleted since the app opened. The lists that load page by page hide them where they are instead
/// of starting again from the newest entry, and a month's figures say which of them they already leave out.
final deletedEntryIdsProvider = NotifierProvider<DeletedEntryIds, Set<int>>(
  DeletedEntryIds.new,
);

class DeletedEntryIds extends Notifier<Set<int>> {
  @override
  Set<int> build() => const {};

  void add(int id) => state = {...state, id};
}

/// Optional calendar month ("YYYY-MM") filter for [TransactionsScreen]; null lists every month.
final transactionsMonthFilterProvider =
    NotifierProvider<TransactionsMonthFilter, String?>(
      TransactionsMonthFilter.new,
    );

class TransactionsMonthFilter extends Notifier<String?> {
  @override
  String? build() => null;

  void select(String? month) => state = month;
}

/// Calendar day range ("YYYY-MM-01".."YYYY-MM-lastDay") for a "YYYY-MM" month key.
({String startDay, String endDay}) calendarMonthDayRange(String month) {
  final parts = month.split('-');
  final year = int.parse(parts[0]);
  final m = int.parse(parts[1]);
  final lastDay = DateTime.utc(year, m + 1, 0).day;
  final mm = m.toString().padLeft(2, '0');
  final dd = lastDay.toString().padLeft(2, '0');
  return (startDay: '$year-$mm-01', endDay: '$year-$mm-$dd');
}

/// Every transaction for one optional calendar month ("YYYY-MM"), or all months when null, a page at a time.
final allEntriesForMonthProvider =
    AsyncNotifierProvider.family<AllEntries, LedgerListState, String?>(
      AllEntries.new,
    );

/// Tracks which month filters have been opened in this container so [invalidateLedgerContainer] refreshes or
/// invalidates every cached filter without relying on static/global state.
final _openedEntryFiltersProvider = Provider<Set<String?>>((_) => <String?>{});

/// Every transaction across all months, a page at a time, for the unfiltered full list.
final allEntriesProvider = allEntriesForMonthProvider(null);

/// The full list so far, and whether more pages remain.
final class LedgerListState {
  const LedgerListState({
    required this.entries,
    this.nextCursor,
    this.total,
    this.loadingMore = false,
    this.isOffline = false,
    this.moreError,
  });

  final List<LedgerEntry> entries;

  /// Where the next page starts (`<iso>|<id>`); null once the oldest entry is loaded.
  final String? nextCursor;

  /// How many entries match in all, for a list that says so.
  final int? total;
  final bool loadingMore;
  final bool isOffline;
  final Object? moreError;

  bool get hasMore => nextCursor != null;

  LedgerListState loading(bool loadingMore, {Object? error}) => LedgerListState(
    entries: entries,
    nextCursor: nextCursor,
    total: total,
    loadingMore: loadingMore,
    isOffline: isOffline,
    moreError: error,
  );

  /// This list with [page] after its last entry, deduplicating any row already present.
  LedgerListState followedBy(LedgerPage page) {
    final seen = {for (final entry in entries) entry.id};
    return LedgerListState(
      entries: [
        ...entries,
        for (final entry in page.entries)
          if (seen.add(entry.id)) entry,
      ],
      nextCursor: page.nextCursor,
      total: total,
    );
  }
}

class AllEntries extends AsyncNotifier<LedgerListState> {
  AllEntries(this.monthFilter);

  static const pageSize = 30;
  final String? monthFilter;
  int _generation = 0;
  int _loadMoreId = 0;
  int? _activeLoadMoreToken;

  @override
  Future<LedgerListState> build() async {
    ++_generation;
    _activeLoadMoreToken = null;
    ref.read(_openedEntryFiltersProvider).add(monthFilter);
    final businessId = ref.watch(activeBusinessIdProvider);
    final range = monthFilter != null
        ? calendarMonthDayRange(monthFilter!)
        : null;
    // The rows someone clears leave room for older ones: the list goes on before it runs short.
    // Not in the same turn: reopening the list delivers what it missed while its screen is being built.
    ref.listen(deletedEntryIdsProvider, (_, deleted) async {
      await null;
      if (!ref.mounted) return;
      final shown = state.value?.entries.where((e) => !e.goneWith(deleted));
      if (shown != null && shown.length < pageSize) await loadMore();
    });
    try {
      final page = await ref
          .watch(ledgerApiProvider)
          .list(
            limit: pageSize,
            businessId: businessId,
            personalOnly: businessId == null,
            startDate: range?.startDay,
            endDate: range?.endDay,
          );
      if (ref.mounted) ref.read(networkStatusProvider.notifier).reached();
      return LedgerListState(
        entries: page.entries,
        nextCursor: page.nextCursor,
      );
    } on ApiNetworkException {
      if (ref.mounted) ref.read(networkStatusProvider.notifier).unreachable();
      if (businessId == null && monthFilter == null) {
        final cached = (await ref.read(localLedgerProvider).snapshot()).recent;
        if (cached != null && cached.entries.isNotEmpty) {
          return LedgerListState(
            entries: cached.entries,
            nextCursor: cached.nextCursor,
            isOffline: true,
          );
        }
      }
      rethrow;
    }
  }

  /// Reloads as many entries as are currently shown, keeping the person's place instead of jumping back to page 1.
  Future<void> refreshInPlace() async {
    final current = state.value;
    if (current == null || current.entries.length <= pageSize) {
      ref.invalidateSelf();
      return;
    }
    final gen = ++_generation;
    final loadMoreIdAtStart = _loadMoreId;
    final businessId = ref.read(activeBusinessIdProvider);
    final range = monthFilter != null
        ? calendarMonthDayRange(monthFilter!)
        : null;
    final initialTarget = current.entries.length;
    final api = ref.read(ledgerApiProvider);
    final collected = <LedgerEntry>[];
    final seen = <int>{};
    String? cursor;
    try {
      while (true) {
        final liveLength = state.value?.entries.length ?? 0;
        final target = liveLength > initialTarget ? liveLength : initialTarget;
        if (collected.length >= target) break;
        final requestLimit = (target - collected.length).clamp(1, 100);
        final page = await api.list(
          limit: requestLimit,
          before: cursor,
          businessId: businessId,
          personalOnly: businessId == null,
          startDate: range?.startDay,
          endDate: range?.endDay,
        );
        if (!ref.mounted ||
            _generation != gen ||
            ref.read(activeBusinessIdProvider) != businessId) {
          return;
        }
        for (final entry in page.entries) {
          if (seen.add(entry.id)) collected.add(entry);
        }
        cursor = page.nextCursor;
        if (cursor == null || page.entries.isEmpty) break;
      }
      if (!ref.mounted ||
          _generation != gen ||
          ref.read(activeBusinessIdProvider) != businessId) {
        return;
      }
      final latest = state.value ?? current;
      // Bump generation on commit so any loadMore() started with an older cursor drops its stale response.
      ++_generation;
      _activeLoadMoreToken = null;
      ref.read(networkStatusProvider.notifier).reached();
      state = AsyncData(
        LedgerListState(
          entries: collected,
          nextCursor: cursor,
          total: latest.total,
        ),
      );
    } on ApiNetworkException {
      if (ref.mounted && _generation == gen) {
        ref.read(networkStatusProvider.notifier).unreachable();
        _clearStaleLoadingMore(loadMoreIdAtStart);
      }
    } on Object {
      // Keep the rows already shown when a background refresh fails.
      if (ref.mounted && _generation == gen) {
        _clearStaleLoadingMore(loadMoreIdAtStart);
      }
    }
  }

  void _clearStaleLoadingMore(int loadMoreIdAtStart) {
    final latest = state.value;
    final hasNewerPendingLoadMore =
        _activeLoadMoreToken != null &&
        _activeLoadMoreToken! > loadMoreIdAtStart;
    if (latest != null && latest.loadingMore && !hasNewerPendingLoadMore) {
      if (_activeLoadMoreToken != null &&
          _activeLoadMoreToken! <= loadMoreIdAtStart) {
        _activeLoadMoreToken = null;
      }
      state = AsyncData(latest.loading(false));
    }
  }

  /// Loads the next page after the last entry shown.
  Future<void> loadMore() async {
    if (state.isLoading) return;
    final current = state.value;
    if (current == null || current.loadingMore || !current.hasMore) return;
    final gen = _generation;
    final loadMoreToken = ++_loadMoreId;
    _activeLoadMoreToken = loadMoreToken;
    final businessId = ref.read(activeBusinessIdProvider);
    final range = monthFilter != null
        ? calendarMonthDayRange(monthFilter!)
        : null;
    state = AsyncData(current.loading(true));
    try {
      final page = await ref
          .read(ledgerApiProvider)
          .list(
            limit: pageSize,
            before: current.nextCursor,
            businessId: businessId,
            personalOnly: businessId == null,
            startDate: range?.startDay,
            endDate: range?.endDay,
          );
      if (_activeLoadMoreToken == loadMoreToken) {
        _activeLoadMoreToken = null;
      }
      if (!ref.mounted ||
          _generation != gen ||
          ref.read(activeBusinessIdProvider) != businessId) {
        return;
      }
      ref.read(networkStatusProvider.notifier).reached();
      final latest = state.value ?? current;
      state = AsyncData(latest.followedBy(page));
    } on ApiNetworkException catch (error) {
      if (_activeLoadMoreToken == loadMoreToken) {
        _activeLoadMoreToken = null;
      }
      if (ref.mounted && _generation == gen) {
        ref.read(networkStatusProvider.notifier).unreachable();
        final latest = state.value ?? current;
        state = AsyncData(latest.loading(false, error: error));
      }
    } on Object catch (error) {
      if (_activeLoadMoreToken == loadMoreToken) {
        _activeLoadMoreToken = null;
      }
      if (ref.mounted && _generation == gen) {
        final latest = state.value ?? current;
        state = AsyncData(latest.loading(false, error: error));
      }
    }
  }
}

/// Reloads what shows the ledger after a save, an edit, a deletion or an undo: what is on the screen now, and the rest
/// when it is next looked at.
void refreshLedger(WidgetRef ref) => invalidateLedgerContainer(ref.container);

/// Same as [refreshLedger] for callbacks that outlive the screen that started them (such as an undo snackbar after
/// popping a detail route). After a deletion the lists that load page by page keep their pages and the person's place
/// ([deletedEntryIdsProvider]): [pagedLists] is then false. A new entry that pays no commitment leaves the
/// [commitments] as they are, and one that answers no question the [questions].
void invalidateLedgerContainer(
  ProviderContainer container, {
  bool pagedLists = true,
  bool commitments = true,
  bool questions = true,
}) {
  if (pagedLists) {
    final activeFilter = container.read(transactionsMonthFilterProvider);
    final trackedFilters = <String?>{
      null,
      activeFilter,
      ...container.read(_openedEntryFiltersProvider),
    };
    for (final filter in trackedFilters) {
      final provider = allEntriesForMonthProvider(filter);
      if (!container.exists(provider)) continue;
      final loaded = container.read(provider).value?.entries.length ?? 0;
      if (loaded > AllEntries.pageSize) {
        unawaited(container.read(provider.notifier).refreshInPlace());
      } else {
        container.invalidate(provider);
      }
    }
    if (container.exists(smartProfileProvider) &&
        container.read(sessionProvider) is SignedIn) {
      container.read(smartProfileProvider.notifier).ask().ignore();
    }
    container
      ..invalidate(categoryTransactionsProvider)
      ..invalidate(transactionSearchResultsProvider);
  }
  if (commitments) container.invalidate(commitmentsOverviewProvider);
  if (questions) container.invalidate(pendingClarificationsProvider);
  container
    ..invalidate(quickQuestionsProvider)
    ..invalidate(coachOverviewProvider)
    ..invalidate(calendarMonthStatsProvider)
    ..invalidate(debtsSummaryProvider)
    ..invalidate(peopleDebtsDataProvider)
    ..invalidate(debtsOverviewProvider)
    ..invalidate(budgetComparisonProvider)
    ..invalidate(budgetsProvider)
    ..invalidate(goalsProvider)
    ..invalidate(seasonSpendingFamily)
    ..invalidate(yearlyStatsProvider)
    ..invalidate(monthlyReportFamily)
    ..invalidate(monthComparisonFamily)
    ..invalidate(yearlyInsightsFamily)
    ..invalidate(monthSummaryProvider)
    ..invalidate(recentEntriesProvider)
    ..invalidate(transactionDetailProvider)
    ..invalidate(personTransactionsProvider)
    ..invalidate(contactsProvider)
    ..invalidate(monthStatsByMonthProvider)
    ..invalidate(monthStatsProvider)
    ..invalidate(walletsProvider)
    ..invalidate(walletDetailProvider);
}

/// The matching entries found so far, and whether they came from the offline cache.
final class SearchResult {
  const SearchResult({
    required this.query,
    required this.entries,
    required this.isOffline,
    this.nextCursor,
    this.searchedFrom,
    this.loadingMore = false,
    this.moreError,
  });

  final String query;
  final List<LedgerEntry> entries;
  final bool isOffline;

  /// Where the search goes on; null when nothing older is left to look at.
  final String? nextCursor;

  /// The oldest moment looked at so far.
  final DateTime? searchedFrom;
  final bool loadingMore;

  /// Why the last [TransactionSearch.loadMore] brought nothing.
  final Object? moreError;

  bool get hasMore => nextCursor != null;

  SearchResult loading({Object? failed}) => SearchResult(
    query: query,
    entries: entries,
    isOffline: isOffline,
    nextCursor: nextCursor,
    searchedFrom: searchedFrom,
    loadingMore: failed == null,
    moreError: failed,
  );

  /// This result with [page] after its last entry.
  SearchResult followedBy(SearchPage page) => SearchResult(
    query: query,
    entries: [...entries, ...page.entries],
    isOffline: isOffline,
    nextCursor: page.nextCursor,
    searchedFrom: page.searchedFrom ?? searchedFrom,
  );
}

/// Parameters for a bounded transaction search.
typedef TransactionSearchQuery = ({
  String query,
  String? startDate,
  String? endDate,
});

/// Searches transactions across category, subcategory, description and notes (REC-11).
/// Online: `expense.searchTransactions` within the requested dates, or back from today a page at a time.
/// Offline or network failure: searches cached entries locally with Arabic normalization.
final transactionSearchResultsProvider = AsyncNotifierProvider.autoDispose
    .family<TransactionSearch, SearchResult, TransactionSearchQuery>(
      TransactionSearch.new,
    );

class TransactionSearch extends AsyncNotifier<SearchResult> {
  TransactionSearch(this.params);

  final TransactionSearchQuery params;

  @override
  Future<SearchResult> build() async {
    final trimmed = params.query.trim();
    if (trimmed.length < 2) {
      return SearchResult(query: trimmed, entries: const [], isOffline: false);
    }

    final businessId = ref.watch(activeBusinessIdProvider);

    try {
      final page = await ref
          .watch(ledgerApiProvider)
          .searchTransactions(
            trimmed,
            businessId: businessId,
            personalOnly: businessId == null,
            startDate: params.startDate,
            endDate: params.endDate,
          );
      if (ref.mounted) ref.read(networkStatusProvider.notifier).reached();
      return SearchResult(
        query: trimmed,
        entries: page.entries,
        isOffline: false,
        nextCursor: page.nextCursor,
        searchedFrom: page.searchedFrom,
      );
    } on ApiNetworkException {
      if (ref.mounted) ref.read(networkStatusProvider.notifier).unreachable();
      return _offline(trimmed, businessId);
    }
  }

  Future<SearchResult> _offline(String query, int? businessId) =>
      _searchOfflineCache(
        ref,
        query,
        businessId: businessId,
        startDate: params.startDate,
        endDate: params.endDate,
      );

  /// Goes on after the last entry found, and past the days that held none. What was found stays when it fails.
  Future<void> loadMore() async {
    final current = state.value;
    if (state.isLoading || current == null) return;
    if (current.loadingMore || !current.hasMore) return;
    final businessId = ref.read(activeBusinessIdProvider);
    state = AsyncData(current.loading());
    try {
      final page = await ref
          .read(ledgerApiProvider)
          .searchTransactions(
            current.query,
            businessId: businessId,
            personalOnly: businessId == null,
            startDate: params.startDate,
            endDate: params.endDate,
            before: current.nextCursor,
          );
      if (!ref.mounted || ref.read(activeBusinessIdProvider) != businessId) {
        return;
      }
      state = AsyncData(current.followedBy(page));
    } on Object catch (error) {
      if (ref.mounted) state = AsyncData(current.loading(failed: error));
    }
  }
}

Future<SearchResult> _searchOfflineCache(
  Ref ref,
  String query, {
  int? businessId,
  String? startDate,
  String? endDate,
}) async {
  // Offline cache only holds the personal recent page; never leak personal rows into Work Mode.
  if (businessId != null) {
    return SearchResult(query: query, entries: const [], isOffline: true);
  }
  final local = ref.watch(localLedgerProvider);
  final stored = await local.snapshot();
  final cachedEntries = [
    if (stored.recent != null)
      ...stored.recent!.entries.where(
        (entry) => entry.businessId == null || entry.businessId == 0,
      ),
  ];

  final seen = <int>{};
  final unique = <LedgerEntry>[];
  for (final e in cachedEntries) {
    if (seen.add(e.id)) unique.add(e);
  }

  // As the server searches: every word somewhere on the entry, a number also as its amount.
  final words = normalizeArabic(normalizeArabicDigits(query))
      .split(RegExp(r'\s+'))
      .where((word) => word.isNotEmpty)
      .toList();
  final matches = unique.where((entry) {
    if (startDate != null || endDate != null) {
      final dayKey = formatCairoIsoDate(cairoNow(entry.date));
      if (startDate != null && dayKey.compareTo(startDate) < 0) return false;
      if (endDate != null && dayKey.compareTo(endDate) > 0) return false;
    }
    final written = normalizeArabic(
      normalizeArabicDigits(
        '${entry.description ?? ''} ${entry.rawText ?? ''}',
      ),
    );
    return words.every(
      (word) =>
          written.contains(word) ||
          num.tryParse(word) == entry.amount.abs() ||
          filingMatches(entry.category, entry.subCategory, word),
    );
  }).toList();

  return SearchResult(query: query, entries: matches, isOffline: true);
}

/// Asks `expense.previewCategory` to hint which category a sentence belongs to (REC-10).
/// Returns null when text has no digits, is too short, or when offline.
final categoryPreviewProvider = FutureProvider.autoDispose
    .family<CategoryPreview?, String>((ref, text) async {
      final trimmed = text.trim();
      if (!RegExp(r'[0-9٠-٩]').hasMatch(trimmed) || trimmed.length < 2) {
        return null;
      }
      final online = ref.watch(networkStatusProvider);
      if (!online) return null;

      final api = ref.watch(ledgerApiProvider);
      try {
        return await api.previewCategory(trimmed);
      } catch (_) {
        // Silent fallback: never fail or disrupt typing
        return null;
      }
    });
