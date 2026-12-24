// Buying over the real Android store plugin, with only Google's side faked: what each answer of Google Play becomes for
// the person, and what happens to a payment the server did not hear about.
// ignore_for_file: implementation_imports, invalid_use_of_visible_for_testing_member
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:in_app_purchase/in_app_purchase.dart';
import 'package:in_app_purchase_android/billing_client_wrappers.dart';
import 'package:in_app_purchase_android/in_app_purchase_android.dart';
import 'package:in_app_purchase_android/src/messages.g.dart';
import 'package:in_app_purchase_platform_interface/in_app_purchase_platform_interface.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_app/src/features/plans/store_purchases.dart';

import 'support/test_app.dart';

class _Google implements InAppPurchaseApi {
  late InAppPurchaseAndroidPlatform platform;

  /// What the sheet ends with; null opens no sheet at all.
  PlatformBillingResponse? sheet = PlatformBillingResponse.ok;
  List<PlatformPurchase> sold = [];

  /// What the person's Google account already holds.
  List<PlatformPurchase> owned = [];
  final marks = <String?>[];
  int acknowledged = 0;

  static PlatformBillingResult _result([
    PlatformBillingResponse code = PlatformBillingResponse.ok,
  ]) => PlatformBillingResult(responseCode: code, debugMessage: '');

  @override
  Future<bool> isReady() async => true;
  @override
  Future<PlatformBillingResult> startConnection(
    int handle,
    dynamic mode,
    dynamic pending,
  ) async => _result();
  @override
  Future<PlatformBillingResult> acknowledgePurchase(String token) async {
    acknowledged++;
    return _result();
  }

  @override
  Future<PlatformPurchasesResponse> queryPurchasesAsync(
    PlatformProductType type,
  ) async => PlatformPurchasesResponse(
    billingResult: _result(),
    purchases: type == PlatformProductType.subs ? owned : [],
  );

  @override
  Future<PlatformBillingResult> launchBillingFlow(
    PlatformBillingFlowParams params,
  ) async {
    marks.add(params.accountId);
    final code = sheet;
    if (code == null) {
      return _result(PlatformBillingResponse.itemAlreadyOwned);
    }
    Timer.run(() => send(code, sold));
    return _result();
  }

  void send(PlatformBillingResponse code, List<PlatformPurchase> purchases) =>
      platform.billingClientManager.client.hostCallbackHandler
          .onPurchasesUpdated(
            PlatformPurchasesResponse(
              billingResult: _result(code),
              purchases: purchases,
            ),
          );

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

PlatformPurchase _purchase(
  String token, {
  PlatformPurchaseState state = PlatformPurchaseState.purchased,
}) => PlatformPurchase(
  orderId: 'GPA.1',
  products: ['pro_monthly'],
  isAutoRenewing: true,
  packageName: 'com.smartspend.app',
  purchaseTime: 1,
  purchaseToken: token,
  signature: 's',
  originalJson: '{}',
  developerPayload: '',
  isAcknowledged: false,
  purchaseState: state,
  quantity: 1,
);

final _pro = ProductDetails(
  id: 'pro_monthly',
  title: '',
  description: '',
  price: '',
  rawPrice: 1,
  currencyCode: 'EGP',
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late _Google google;
  late FakeApi api;
  late InAppStorePurchases purchases;
  var confirmed = 0;

  List<Object?> sent() => [
    for (final call in api.calls)
      if (call.path == 'pro.verifyStorePurchase')
        (call.input! as Map<String, Object?>)['purchaseToken'],
  ];
  Future<void> settle() =>
      Future<void>.delayed(const Duration(milliseconds: 80));

  setUp(() {
    // Keeps the package from registering the real channel.
    debugDefaultTargetPlatformOverride = TargetPlatform.windows;
    InAppPurchase.instance;
    debugDefaultTargetPlatformOverride = null;
    google = _Google();
    google.platform = InAppPurchaseAndroidPlatform(
      manager: BillingClientManager(
        billingClientFactory: (updated, choice) =>
            BillingClient(updated, choice, api: google),
      ),
    );
    InAppPurchasePlatform.instance = google.platform;
    api = FakeApi();
    api.answer(
      'pro.storeBilling',
      (_) => {
        'googlePlay': true,
        'appStore': false,
        'productIds': ['pro_monthly'],
        'accountToken': 'mark-of-this-account',
      },
    );
    api.answer(
      'pro.verifyStorePurchase',
      (_) => {'state': 'active', 'plan': 'pro'},
    );
    confirmed = 0;
    purchases = InAppStorePurchases(
      TrpcClient(
        baseUri: Uri.parse('http://localhost:3000'),
        httpClient: api.client,
      ),
      retryDelays: const [Duration(milliseconds: 30)],
    )..start(() => confirmed++);
    addTearDown(purchases.stop);
  });

  Future<PurchaseOutcome> buy() =>
      purchases.buy(_pro).timeout(const Duration(seconds: 3));

  test('a sale is confirmed once, finished, and carries the mark asked at the '
      'moment of buying', () async {
    google.sold = [_purchase('good')];
    expect(await buy(), PurchaseOutcome.active);
    expect(sent(), ['good']);
    expect(google.acknowledged, 1);
    expect(google.marks, ['mark-of-this-account']);
    expect(confirmed, 1);
  });

  test('a closed sheet and a refused card are answers', () async {
    google.sheet = PlatformBillingResponse.userCanceled;
    expect(await buy(), PurchaseOutcome.cancelled);
    google.sheet = PlatformBillingResponse.billingUnavailable;
    expect(await buy(), PurchaseOutcome.failed);
    google
      ..sheet = PlatformBillingResponse.ok
      ..sold = [_purchase('cash', state: PlatformPurchaseState.pending)];
    expect(await buy(), PurchaseOutcome.pending);
    expect(sent(), isEmpty);
  });

  test('what the person already has is confirmed instead of sold', () async {
    google
      ..sheet = PlatformBillingResponse.itemAlreadyOwned
      ..owned = [_purchase('earlier')];
    expect(await buy(), PurchaseOutcome.active);
    google.sheet = null;
    expect(await buy(), PurchaseOutcome.active);
    expect(sent().toSet(), {'earlier'});

    google.owned = [];
    expect(await buy(), PurchaseOutcome.failed);
  });

  test('a payment the server did not hear is being confirmed, and is sent '
      'again until it is', () async {
    var down = true;
    api.answer('pro.verifyStorePurchase', (_) {
      if (down) {
        throw const TrpcFailure('INTERNAL_SERVER_ERROR', 500, 'restarting');
      }
      return {'state': 'active', 'plan': 'pro'};
    });
    google.sold = [_purchase('paid')];

    expect(await buy(), PurchaseOutcome.confirming);
    expect(google.acknowledged, 0);
    down = false;
    await settle();

    expect(sent(), ['paid', 'paid']);
    expect(google.acknowledged, 1);
    expect(confirmed, 1);
  });

  test('a purchase completed while the app was closed is found at the next '
      'start, and sent once', () async {
    google.owned = [_purchase('while-away')];
    await purchases.sendWaiting();
    await settle();
    await purchases.sendWaiting();
    await settle();

    expect(sent(), ['while-away']);
    expect(confirmed, 1);
  });

  test('a payment still pending is not finished at the store', () async {
    api.answer('pro.verifyStorePurchase', (_) => {'state': 'pending'});
    google.owned = [_purchase('cash', state: PlatformPurchaseState.pending)];
    await purchases.sendWaiting();
    await settle();

    expect(sent(), ['cash']);
    expect(google.acknowledged, 0);
    expect(confirmed, 0);
  });

  test("another account's purchase is named as such and left alone", () async {
    api.answer(
      'pro.verifyStorePurchase',
      (_) => throw const TrpcFailure('FORBIDDEN', 403, 'another account'),
    );
    google.owned = [_purchase('theirs')];
    expect(await purchases.restore(), PurchaseOutcome.anotherAccount);
    expect(google.acknowledged, 0);
    google.owned = [];
    expect(await purchases.restore(), isNull);
  });
}
