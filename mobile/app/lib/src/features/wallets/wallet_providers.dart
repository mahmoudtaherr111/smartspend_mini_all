import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart' hide AsyncError;
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/providers.dart';
import '../auth/session_controller.dart';
import '../ledger/ledger_models.dart';
import '../ledger/ledger_providers.dart';
import 'wallet_models.dart';

/// The person's wallets and cards on the server (`api/wallet-router.ts`).
final class WalletsRepository {
  const WalletsRepository(this._client);

  final TrpcClient _client;

  Future<List<Wallet>> list() async {
    final data = await _client.query(Procedures.wallet.getWallets);
    return [
      for (final raw in requirePayloadList(data, type: 'WalletDto'))
        requireDto(raw, Wallet.fromJson, type: 'WalletDto', field: '<item>'),
    ];
  }

  Future<WalletMonth> month(
    int walletId,
    String month, {
    int? salaryDay,
  }) async {
    final data = await _client.query(
      Procedures.wallet.getWalletMonth,
      input: {'walletId': walletId, 'month': month, 'salaryDay': ?salaryDay},
    );
    return WalletMonth.fromJson(data is Map<String, Object?> ? data : const {});
  }

  /// A page of the wallet's transactions, newest first; [before] is the page before's `nextCursor`.
  Future<LedgerPage> transactions(
    int walletId, {
    int limit = 50,
    String? before,
  }) async {
    final data = await _client.query(
      Procedures.wallet.getWalletTransactions,
      input: {
        'walletId': walletId,
        'limit': limit,
        'cursor': ?before,
        'groupLinkedFees': true,
      },
    );
    return LedgerPage.fromJson(data is Map<String, Object?> ? data : const {});
  }

  /// [balance] as typed; the server reads Arabic digits and separators and refuses anything else with a message.
  Future<void> create({
    required String name,
    required WalletKind kind,
    String? lastFour,
    String? balance,
    String? sourceSlug,
    String? mark,
    String? balanceKind,
    String? creditLimit,
    String? owed,
  }) async {
    await _client.mutate(
      Procedures.wallet.createWallet,
      input: {
        'name': name,
        'provider': kind.provider,
        if (lastFour != null && lastFour.isNotEmpty) 'lastFourDigits': lastFour,
        if (balance != null && balance.isNotEmpty) 'balance': balance,
        if (sourceSlug != null && sourceSlug.isNotEmpty)
          'captureSourceSlug': sourceSlug,
        if (mark != null && mark.isNotEmpty) 'captureMark': mark,
        'balanceKind': ?balanceKind,
        if (creditLimit != null && creditLimit.isNotEmpty)
          'creditLimit': creditLimit,
        if (owed != null && owed.isNotEmpty) 'owed': owed,
      },
    );
  }

  Future<void> update(
    int id, {
    String? name,
    String? lastFour,
    String? balance,
    WalletKind? kind,

    /// How the wallet is told apart in bank messages: an empty string clears it, null leaves it.
    String? sourceSlug,
    String? mark,
    String? balanceKind,
    List<String>? extraDigits,

    /// A credit card's limit: an empty string clears it, null leaves it.
    String? creditLimit,
    String? owed,
  }) async {
    await _client.mutate(
      Procedures.wallet.updateWallet,
      input: {
        'id': id,
        'name': ?name,
        'lastFourDigits': ?lastFour,
        'provider': ?kind?.provider,
        if (sourceSlug != null)
          'captureSourceSlug': sourceSlug.isEmpty ? null : sourceSlug,
        if (mark != null) 'captureMark': mark.isEmpty ? null : mark,
        if (balance != null && balance.isNotEmpty) 'balance': balance,
        'balanceKind': ?balanceKind,
        'extraDigits': ?extraDigits,
        if (creditLimit != null)
          'creditLimit': creditLimit.isEmpty ? null : creditLimit,
        if (owed != null && owed.isNotEmpty) 'owed': owed,
      },
    );
  }

  /// The person looked at an account made from their messages (decision 0069).
  Future<void> review(int id) async {
    await _client.mutate(Procedures.wallet.reviewWallet, input: {'id': id});
  }

  /// Joins [fromId] into [intoId]: its rows, digits and word move, and it is deleted.
  Future<void> merge({required int fromId, required int intoId}) async {
    await _client.mutate(
      Procedures.wallet.mergeWallet,
      input: {'fromId': fromId, 'intoId': intoId},
    );
  }

  /// Last digits seen in the person's messages from one bank or wallet, with the account holding each.
  Future<List<SeenDigits>> seenDigits(String sourceSlug) async {
    final data = await _client.query(
      Procedures.wallet.seenDigits,
      input: {'captureSourceSlug': sourceSlug},
    );
    return [
      for (final raw in (data as List<Object?>? ?? const []))
        if (raw is Map<String, Object?> && raw['digits'] is String)
          SeenDigits(
            digits: raw['digits']! as String,
            walletId: (raw['walletId'] as num?)?.toInt(),
            walletName: raw['walletName'] as String?,
          ),
    ];
  }

  Future<void> delete(int id) async {
    await _client.mutate(Procedures.wallet.deleteWallet, input: {'id': id});
  }
}

final walletsRepositoryProvider = Provider<WalletsRepository>(
  (ref) => WalletsRepository(ref.watch(trpcClientProvider)),
);

/// Who owns cached wallet answers right now: signing out or switching to another account resets any provider that
/// watches it, while `me` filling in extra profile fields for the same account does not re-fetch.
final _walletSessionScopeProvider =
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

/// The person's wallets and cards; without a network, the last list seen for this account.
final walletsProvider = FutureProvider<List<Wallet>>((ref) async {
  final scope = ref.watch(_walletSessionScopeProvider);
  if (!scope.signedIn) return const [];
  final local = ref.watch(localLedgerProvider);
  try {
    final wallets = await ref.watch(walletsRepositoryProvider).list();
    ref.read(networkStatusProvider.notifier).reached();
    unawaited(
      local.update(
        (stored) => stored.copyWith(
          accountKey: scope.accountKey ?? stored.accountKey,
          wallets: wallets,
        ),
      ),
    );
    return wallets;
  } on ApiNetworkException {
    ref.read(networkStatusProvider.notifier).unreachable();
    final stored = await local.snapshot();
    final sameAccount =
        scope.accountKey == null ||
        stored.accountKey == null ||
        stored.accountKey == scope.accountKey;
    if (sameAccount && stored.wallets != null) return stored.wallets!;
    rethrow;
  }
});

/// A wallet's detail: its row from the list, this month's money in and out, and its transactions so far.
final class WalletDetail {
  const WalletDetail({
    required this.wallet,
    required this.month,
    required this.transactions,
    this.nextCursor,
    this.loadingMore = false,
    this.moreFailed = false,
    this.isPartial = false,
  });

  final Wallet wallet;
  final WalletMonth month;
  final List<LedgerEntry> transactions;

  /// Where the next page starts; null once the oldest transaction is shown.
  final String? nextCursor;
  final bool loadingMore;

  /// The last [WalletDetailController.loadMore] brought nothing.
  final bool moreFailed;
  final bool isPartial;

  WalletDetail _more({
    LedgerPage? page,
    bool loadingMore = false,
    bool moreFailed = false,
  }) => WalletDetail(
    wallet: wallet,
    month: month,
    transactions: [...transactions, ...?page?.entries],
    nextCursor: page == null ? nextCursor : page.nextCursor,
    loadingMore: loadingMore,
    moreFailed: moreFailed,
    isPartial: isPartial,
  );
}

final walletDetailProvider =
    AsyncNotifierProvider.family<WalletDetailController, WalletDetail?, int>(
      WalletDetailController.new,
    );

class WalletDetailController extends AsyncNotifier<WalletDetail?> {
  WalletDetailController(this.id);

  final int id;

  @override
  Future<WalletDetail?> build() => _loadWalletDetail(ref, id);

  /// Adds the page of older transactions after the last one shown.
  Future<void> loadMore() async {
    final current = state.value;
    if (state.isLoading ||
        current == null ||
        current.loadingMore ||
        current.nextCursor == null) {
      return;
    }
    state = AsyncData(current._more(loadingMore: true));
    try {
      final page = await ref
          .read(walletsRepositoryProvider)
          .transactions(id, before: current.nextCursor);
      if (ref.mounted) state = AsyncData(current._more(page: page));
    } on Object {
      if (ref.mounted) state = AsyncData(current._more(moreFailed: true));
    }
  }
}

Future<WalletDetail?> _loadWalletDetail(Ref ref, int id) async {
  final wallets = await ref.watch(walletsProvider.future);
  final wallet = wallets.where((w) => w.id == id).firstOrNull;
  if (wallet == null) return null;
  final repository = ref.watch(walletsRepositoryProvider);
  final monthKey = await ref.watch(currentMonthProvider.future);
  final salaryDay = await ref.watch(salaryDayProvider.future);
  try {
    final (month, page) = await (
      repository.month(id, monthKey, salaryDay: salaryDay),
      repository.transactions(id),
    ).wait;
    ref.read(networkStatusProvider.notifier).reached();
    return WalletDetail(
      wallet: wallet,
      month: month,
      transactions: page.entries,
      nextCursor: page.nextCursor,
    );
  } on Object catch (e) {
    var isServerError = e is ApiException;
    if (e case ParallelWaitError(
      errors: (final AsyncError? err1, final AsyncError? err2),
    )) {
      isServerError =
          err1?.error is ApiException || err2?.error is ApiException;
    }
    if (!isServerError &&
        (e is ApiNetworkException || e is ParallelWaitError)) {
      ref.read(networkStatusProvider.notifier).unreachable();
      final stored = await ref.read(localLedgerProvider).snapshot();
      final cachedEntries =
          stored.recent?.entries.where((e) => e.walletId == id).toList() ??
          const [];
      return WalletDetail(
        wallet: wallet,
        month: const WalletMonth(moneyIn: 0, moneyOut: 0, count: 0),
        transactions: cachedEntries,
        isPartial: true,
      );
    }
    rethrow;
  }
}

/// A balance moves with what a person does and only a bank message or the person updates it (see the wallets system
/// page), so after a week it may no longer be true: these are the cash/bank wallets with a known balance to ask about.
/// Credit cards and message-created accounts without a balance yet are excluded from the available-cash check.
List<Wallet> staleWallets(List<Wallet> wallets, DateTime now) => [
  for (final wallet in wallets)
    if (wallet.cashBalanceIncluded &&
        wallet.balanceKnown &&
        (wallet.balanceObservedAt == null ||
            now.difference(wallet.balanceObservedAt!) >
                const Duration(days: 7)))
      wallet,
];

/// Last digits seen in bank messages, and the account that already holds them.
final class SeenDigits {
  const SeenDigits({required this.digits, this.walletId, this.walletName});

  final String digits;
  final int? walletId;
  final String? walletName;
}

/// Digits seen in the messages of one bank or wallet (empty without a source).
final seenDigitsProvider = FutureProvider.autoDispose
    .family<List<SeenDigits>, String>(
      (ref, sourceSlug) =>
          ref.watch(walletsRepositoryProvider).seenDigits(sourceSlug),
    );
