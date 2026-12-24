import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/providers.dart';
import '../ai/ai_providers.dart' show quickQuestionsProvider;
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
    return await ref.watch(ledgerApiProvider).salaryDay();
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
    for (final list in [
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

/// Transactions linked to one person, paged directly from the server by `contactId` so older loans always appear and
/// unrelated rows whose text happens to share a word never leak in.
final personTransactionsProvider =
    FutureProvider.family<List<LedgerEntry>, PersonTransactionsQuery>((
      ref,
      query,
    ) async {
      final scope = ref.watch(_ledgerSessionScopeProvider);
      if (!scope.signedIn) return const [];
      final api = ref.watch(ledgerApiProvider);
      final entries = <LedgerEntry>[];
      int? cursor;
      for (var pageIndex = 0; pageIndex < 10; pageIndex++) {
        final page = query.contactId > 0
            ? await api.list(
                contactId: query.contactId,
                limit: 100,
                before: cursor,
              )
            : await api.list(
                unlinkedContact: true,
                loanOnly: true,
                limit: 100,
                before: cursor,
              );
        for (final entry in page.entries) {
          if (query.contactId > 0) {
            if (entry.contactId == query.contactId) entries.add(entry);
          } else if (entry.contactId == null && isLoanEntry(entry)) {
            entries.add(entry);
          }
        }
        cursor = page.nextCursor;
        if (cursor == null) break;
      }
      entries.sort((a, b) => b.date.compareTo(a.date));
      return entries;
    });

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

/// Every transaction, a page at a time, for the full list.
final allEntriesProvider = AsyncNotifierProvider<AllEntries, LedgerListState>(
  AllEntries.new,
);

/// The full list so far, and whether more pages remain.
final class LedgerListState {
  const LedgerListState({
    required this.entries,
    this.nextCursor,
    this.total,
    this.loadingMore = false,
  });

  final List<LedgerEntry> entries;

  /// Where the next page starts; null once the oldest entry is loaded.
  final int? nextCursor;

  /// How many entries match in all, for a list that says so.
  final int? total;
  final bool loadingMore;

  bool get hasMore => nextCursor != null;

  LedgerListState loading(bool loadingMore) => LedgerListState(
    entries: entries,
    nextCursor: nextCursor,
    total: total,
    loadingMore: loadingMore,
  );

  /// This list with [page] after its last entry.
  LedgerListState followedBy(LedgerPage page) => LedgerListState(
    entries: [...entries, ...page.entries],
    nextCursor: page.nextCursor,
    total: total,
  );
}

class AllEntries extends AsyncNotifier<LedgerListState> {
  static const pageSize = 30;

  @override
  Future<LedgerListState> build() async {
    final businessId = ref.watch(activeBusinessIdProvider);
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
          );
      return LedgerListState(
        entries: page.entries,
        nextCursor: page.nextCursor,
      );
    } on ApiNetworkException {
      if (businessId == null) {
        final cached = (await ref.read(localLedgerProvider).snapshot()).recent;
        if (cached != null && cached.entries.isNotEmpty) {
          return LedgerListState(
            entries: cached.entries,
            nextCursor: cached.nextCursor,
          );
        }
      }
      rethrow;
    }
  }

  /// Loads the next page after the last entry shown.
  Future<void> loadMore() async {
    final current = state.value;
    if (current == null || current.loadingMore || !current.hasMore) return;
    final businessId = ref.read(activeBusinessIdProvider);
    state = AsyncData(current.loading(true));
    try {
      final page = await ref
          .read(ledgerApiProvider)
          .list(
            limit: pageSize,
            before: current.nextCursor,
            businessId: businessId,
            personalOnly: businessId == null,
          );
      state = AsyncData(current.followedBy(page));
    } on Object {
      if (ref.mounted) state = AsyncData(current.loading(false));
    }
  }
}

/// Reloads everything that shows the ledger after a save, an edit, a deletion or an undo.
void refreshLedger(WidgetRef ref) {
  ref
    ..invalidate(quickQuestionsProvider)
    ..invalidate(coachOverviewProvider)
    ..invalidate(calendarMonthStatsProvider)
    ..invalidate(debtsSummaryProvider)
    ..invalidate(peopleDebtsDataProvider)
    ..invalidate(debtsOverviewProvider)
    ..invalidate(budgetComparisonProvider)
    ..invalidate(budgetsProvider)
    ..invalidate(goalsProvider)
    ..invalidate(commitmentsOverviewProvider)
    ..invalidate(seasonSpendingFamily)
    ..invalidate(yearlyStatsProvider)
    ..invalidate(monthSummaryProvider)
    ..invalidate(recentEntriesProvider)
    ..invalidate(allEntriesProvider)
    ..invalidate(transactionDetailProvider)
    ..invalidate(personTransactionsProvider)
    ..invalidate(contactsProvider)
    ..invalidate(pendingClarificationsProvider)
    ..invalidate(monthStatsByMonthProvider)
    ..invalidate(monthStatsProvider)
    ..invalidate(categoryTransactionsProvider)
    ..invalidate(walletsProvider)
    ..invalidate(walletDetailProvider);
}

/// Same as [refreshLedger] for callbacks that outlive the screen that started them (such as an undo snackbar after
/// popping a detail route). After a deletion the lists that load page by page keep their pages and the person's place
/// ([deletedEntryIdsProvider]): [pagedLists] is then false.
void invalidateLedgerContainer(
  ProviderContainer container, {
  bool pagedLists = true,
}) {
  if (pagedLists) {
    container
      ..invalidate(allEntriesProvider)
      ..invalidate(categoryTransactionsProvider);
  }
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
    ..invalidate(commitmentsOverviewProvider)
    ..invalidate(seasonSpendingFamily)
    ..invalidate(yearlyStatsProvider)
    ..invalidate(monthSummaryProvider)
    ..invalidate(recentEntriesProvider)
    ..invalidate(transactionDetailProvider)
    ..invalidate(personTransactionsProvider)
    ..invalidate(contactsProvider)
    ..invalidate(pendingClarificationsProvider)
    ..invalidate(monthStatsByMonthProvider)
    ..invalidate(monthStatsProvider)
    ..invalidate(walletsProvider)
    ..invalidate(walletDetailProvider);
}

/// Search result containing the matching entries and whether they came from the offline cache.
final class SearchResult {
  const SearchResult({
    required this.query,
    required this.entries,
    required this.isOffline,
  });

  final String query;
  final List<LedgerEntry> entries;
  final bool isOffline;
}

/// Searches transactions across category, subcategory, description and notes (REC-11).
/// Online: calls `expense.searchTransactions`. Offline or network failure: searches cached entries locally with Arabic normalization.
final transactionSearchResultsProvider =
    FutureProvider.family<SearchResult, String>((ref, query) async {
      final trimmed = query.trim();
      if (trimmed.length < 2) {
        return SearchResult(
          query: trimmed,
          entries: const [],
          isOffline: false,
        );
      }

      final online = ref.watch(networkStatusProvider);
      final businessId = ref.watch(activeBusinessIdProvider);
      if (!online) {
        return _searchOfflineCache(ref, trimmed, businessId: businessId);
      }

      try {
        final api = ref.watch(ledgerApiProvider);
        final entries = await api.searchTransactions(
          trimmed,
          businessId: businessId,
          personalOnly: businessId == null,
        );
        ref.read(networkStatusProvider.notifier).reached();
        return SearchResult(query: trimmed, entries: entries, isOffline: false);
      } on ApiNetworkException {
        ref.read(networkStatusProvider.notifier).unreachable();
        return _searchOfflineCache(ref, trimmed, businessId: businessId);
      }
    });

Future<SearchResult> _searchOfflineCache(
  Ref ref,
  String query, {
  int? businessId,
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

  final normalizedQ = normalizeArabic(query);
  final matches = unique.where((entry) {
    final desc = entry.description != null
        ? normalizeArabic(entry.description!)
        : '';
    final raw = entry.rawText != null ? normalizeArabic(entry.rawText!) : '';
    return filingMatches(entry.category, entry.subCategory, query) ||
        desc.contains(normalizedQ) ||
        raw.contains(normalizedQ);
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
