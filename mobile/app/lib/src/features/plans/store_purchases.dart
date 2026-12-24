import 'dart:async';
import 'dart:io' show Platform;

import 'package:flutter/services.dart' show PlatformException;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:in_app_purchase/in_app_purchase.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/providers.dart';

/// What the server says the stores can sell here (`pro.storeBilling`).
final class StoreBilling {
  const StoreBilling({
    required this.available,
    required this.productIds,
    required this.accountToken,
  });

  factory StoreBilling.fromJson(Map<String, Object?> json) => StoreBilling(
    available: (Platform.isIOS ? json['appStore'] : json['googlePlay']) == true,
    productIds: [
      for (final id in json['productIds'] as List<Object?>? ?? const [])
        if (id is String) id,
    ],
    accountToken: json['accountToken'] as String? ?? '',
  );

  static Future<StoreBilling> ask(TrpcClient client) async {
    final data = await client.query(Procedures.pro.storeBilling);
    return StoreBilling.fromJson(
      data is Map<String, Object?> ? data : const {},
    );
  }

  final bool available;
  final List<String> productIds;

  /// Passed to the store with a purchase, so the purchase stays tied to this account.
  final String accountToken;
}

enum PurchaseOutcome {
  /// The server confirmed it: the plan is on.
  active,

  /// The store has not taken the money yet (cash, or a parent's approval).
  pending,

  /// The store took the payment and the server has not confirmed it yet; it is sent again until it does.
  confirming,

  /// The person closed the store's sheet.
  cancelled,
  failed,

  /// The purchase belongs to another SmartSpend account.
  anotherAccount,
}

/// Buying and restoring Pro. The store sells; the server decides. Nothing here grants a plan: a purchase counts only
/// after `pro.verifyStorePurchase` confirms it with the store.
abstract interface class StorePurchases {
  Future<List<ProductDetails>> products(List<String> ids);
  Future<PurchaseOutcome> buy(ProductDetails product);

  /// Sends the server every purchase this phone's store account holds; null when it holds none.
  Future<PurchaseOutcome?> restore();

  /// Follows the store while an account is signed in, and calls [onConfirmed] when the server confirms a purchase.
  void start(void Function() onConfirmed);

  /// Sends what the server has not confirmed yet: when the app starts and each time it comes back.
  Future<void> sendWaiting();
  void stop();
}

/// The states in which `pro.verifyStorePurchase` says a purchase pays for the plan now.
const _paying = {'active', 'cancelled', 'in_grace_period'};

final class InAppStorePurchases implements StorePurchases {
  InAppStorePurchases(
    this._client, {
    this.retryDelays = const [
      Duration(seconds: 10),
      Duration(seconds: 30),
      Duration(minutes: 2),
      Duration(minutes: 10),
    ],
  });

  final TrpcClient _client;
  final _store = InAppPurchase.instance;

  /// How long to wait before a payment the server did not confirm is sent again, longer each time.
  final List<Duration> retryDelays;

  StreamSubscription<List<PurchaseDetails>>? _updates;
  void Function()? _onConfirmed;

  /// The purchase the person is making now, waiting for its answer.
  ({String productId, Completer<PurchaseOutcome> answer})? _buying;

  /// While the store is asked for what was bought before: what became of each purchase it named.
  List<Future<PurchaseOutcome>>? _asked;

  /// Paid for, and not confirmed by the server yet, by token.
  final _waiting = <String, PurchaseDetails>{};

  /// Products with a payment the store still waits to have finished. The App Store sells such a product to nobody, and
  /// a payment it restores does not say it is unfinished.
  final _unfinished = <String>{};

  /// Tokens the server answered about since the app started.
  final _answered = <String>{};
  Future<void> _tail = Future.value();
  Timer? _retry;
  int _failures = 0;

  String get _storeId => Platform.isIOS ? 'app_store' : 'google_play';

  @override
  Future<List<ProductDetails>> products(List<String> ids) async {
    if (!await _store.isAvailable()) return const [];
    final answer = await _store.queryProductDetails(ids.toSet());
    return answer.productDetails;
  }

  @override
  void start(void Function() onConfirmed) {
    _onConfirmed = onConfirmed;
    _listen();
  }

  @override
  void stop() {
    _onConfirmed = null;
    _retry?.cancel();
    unawaited(_updates?.cancel());
    _updates = null;
    _waiting.clear();
    _unfinished.clear();
    _answered.clear();
  }

  void _listen() {
    if (_updates != null) return;
    try {
      _updates = _store.purchaseStream.listen(_received, onError: (_) {});
    } on Object {
      // A phone without a store has nothing to follow.
    }
  }

  void _received(List<PurchaseDetails> purchases) {
    for (final purchase in purchases) {
      final token = purchase.verificationData.serverVerificationData;
      switch (purchase.status) {
        case PurchaseStatus.pending:
          _answer(purchase, PurchaseOutcome.pending);
        case PurchaseStatus.canceled:
          _answer(purchase, PurchaseOutcome.cancelled);
        case PurchaseStatus.purchased || PurchaseStatus.restored
            when token.isNotEmpty:
          final asked = _asked;
          if (asked == null &&
              purchase.status == PurchaseStatus.restored &&
              _answered.contains(token)) {
            continue;
          }
          final outcome = _inTurn(() => _report(purchase));
          asked?.add(outcome);
        case PurchaseStatus.purchased ||
            PurchaseStatus.restored ||
            PurchaseStatus.error:
          _answerFromPast(purchase);
      }
    }
  }

  /// Gives the purchase in progress its answer. Google Play names no product when its sheet closes without a sale.
  void _answer(PurchaseDetails purchase, PurchaseOutcome outcome) {
    final buying = _buying;
    if (buying == null || buying.answer.isCompleted) return;
    if (purchase.productID.isNotEmpty &&
        purchase.productID != buying.productId) {
      return;
    }
    buying.answer.complete(outcome);
  }

  /// The store sold nothing now. When that is because the person already has it, the earlier purchase is the answer.
  void _answerFromPast(PurchaseDetails purchase) {
    final buying = _buying;
    if (buying == null || buying.answer.isCompleted) return;
    final owned = purchase.error?.message.contains('itemAlreadyOwned') ?? true;
    if (!owned) return _answer(purchase, PurchaseOutcome.failed);
    unawaited(
      restore().then(
        (outcome) => _answer(purchase, outcome ?? PurchaseOutcome.failed),
        onError: (Object _) => _answer(purchase, PurchaseOutcome.failed),
      ),
    );
  }

  /// One purchase at a time reaches the server, in the order the store gave them.
  Future<T> _inTurn<T>(Future<T> Function() task) {
    final run = _tail.then((_) => task());
    _tail = run.then<void>((_) {}, onError: (Object _) {});
    return run;
  }

  Future<PurchaseOutcome> _report(PurchaseDetails purchase) async {
    final outcome = await _confirm(purchase);
    if (outcome == PurchaseOutcome.active) _onConfirmed?.call();
    _answer(purchase, outcome);
    return outcome;
  }

  Future<PurchaseOutcome> _confirm(PurchaseDetails purchase) async {
    final token = purchase.verificationData.serverVerificationData;
    final String? state;
    try {
      final data = await _client.mutate(
        Procedures.pro.verifyStorePurchase,
        input: {'store': _storeId, 'purchaseToken': token},
      );
      state = data is Map<String, Object?> ? data['state'] as String? : null;
    } on ApiException catch (error) {
      if (error.code == 'FORBIDDEN') {
        _waiting.remove(token);
        return PurchaseOutcome.anotherAccount;
      }
      return _keep(token, purchase);
    } on Object {
      return _keep(token, purchase);
    }
    _waiting.remove(token);
    if (_waiting.isEmpty) _failures = 0;
    if (state == 'pending') return PurchaseOutcome.pending;
    _answered.add(token);
    // Finished only after the server has it, so a lost answer is delivered again by the store.
    if (purchase.pendingCompletePurchase ||
        _unfinished.contains(purchase.productID)) {
      try {
        await _store.completePurchase(purchase);
        _unfinished.remove(purchase.productID);
      } on Object {
        // The server has it and tells Google itself; the App Store delivers it again.
      }
    }
    return _paying.contains(state)
        ? PurchaseOutcome.active
        : PurchaseOutcome.failed;
  }

  PurchaseOutcome _keep(String token, PurchaseDetails purchase) {
    if (purchase.pendingCompletePurchase) _unfinished.add(purchase.productID);
    if (_onConfirmed == null) return PurchaseOutcome.confirming;
    _waiting[token] = purchase;
    if (_retry?.isActive != true && _failures < retryDelays.length) {
      _retry = Timer(retryDelays[_failures++], _sendAgain);
    }
    return PurchaseOutcome.confirming;
  }

  void _sendAgain() {
    for (final purchase in [..._waiting.values]) {
      unawaited(_inTurn(() => _report(purchase)));
    }
  }

  @override
  Future<PurchaseOutcome> buy(ProductDetails product) async {
    _listen();
    // Asked now, not when the page opened: the store keeps this value with the money.
    final billing = await StoreBilling.ask(_client);
    if (!billing.available || billing.accountToken.isEmpty) {
      return PurchaseOutcome.failed;
    }
    final answer = Completer<PurchaseOutcome>();
    _buying = (productId: product.id, answer: answer);
    try {
      final started = await _store.buyNonConsumable(
        purchaseParam: PurchaseParam(
          productDetails: product,
          applicationUserName: billing.accountToken,
        ),
      );
      // The store opened no sheet: the person may already have the subscription.
      if (!started) return await restore() ?? PurchaseOutcome.failed;
      return await answer.future;
    } on PlatformException catch (error) {
      if (error.code != 'storekit_duplicate_product_object') rethrow;
      return await _settle(product.id);
    } finally {
      _buying = null;
    }
  }

  /// The App Store sold nothing: this product is already paid for and not finished. That payment is the answer.
  Future<PurchaseOutcome> _settle(String productId) async {
    _unfinished.add(productId);
    final paid = [
      for (final purchase in _waiting.values)
        if (purchase.productID == productId) purchase,
    ];
    if (paid.isEmpty) return await restore() ?? PurchaseOutcome.failed;
    var outcome = PurchaseOutcome.failed;
    for (final purchase in paid) {
      outcome = await _inTurn(() => _report(purchase));
      if (outcome == PurchaseOutcome.active) break;
    }
    return outcome;
  }

  @override
  Future<PurchaseOutcome?> restore() async {
    _listen();
    if (!await _store.isAvailable()) return null;
    final asked = _asked ??= [];
    try {
      await _store.restorePurchases();
      // The App Store reports what it restored on the stream with no end marker; Google Play has already done so.
      await Future<void>.delayed(
        Platform.isIOS ? const Duration(seconds: 2) : Duration.zero,
      );
    } finally {
      _asked = null;
    }
    final outcomes = await Future.wait(asked);
    for (final best in const [
      PurchaseOutcome.active,
      PurchaseOutcome.confirming,
      PurchaseOutcome.pending,
      PurchaseOutcome.anotherAccount,
    ]) {
      if (outcomes.contains(best)) return best;
    }
    return null;
  }

  @override
  Future<void> sendWaiting() async {
    _failures = 0;
    _retry?.cancel();
    _sendAgain();
    // The App Store delivers what is unfinished by itself. Google Play tells only who asks: a purchase made while the
    // app was closed, or one whose answer was lost, is found here.
    if (Platform.isIOS) return;
    try {
      if (await _store.isAvailable()) await _store.restorePurchases();
    } on Object {
      // Asked again the next time the app opens.
    }
  }
}

final storePurchasesProvider = Provider<StorePurchases>((ref) {
  final purchases = InAppStorePurchases(ref.watch(trpcClientProvider));
  ref.onDispose(purchases.stop);
  return purchases;
});

/// The products as the store prices them, or empty while the store cannot sell here.
final storeProductsProvider = FutureProvider<List<ProductDetails>>((ref) async {
  final billing = await StoreBilling.ask(ref.watch(trpcClientProvider));
  if (!billing.available) return const [];
  return ref.watch(storePurchasesProvider).products(billing.productIds);
});
