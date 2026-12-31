import 'dart:async';
import 'dart:convert';

import 'package:bank_capture/bank_capture.dart';
import 'package:clock/clock.dart';
import 'package:crypto/crypto.dart';
import 'package:device_lock/device_lock.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/src/internals.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:in_app_purchase/in_app_purchase.dart' show ProductDetails;
import 'package:smartspend_app/src/app.dart';
import 'package:smartspend_app/src/config/app_config.dart';
import 'package:smartspend_app/src/core/account_scope.dart';
import 'package:smartspend_app/src/core/install_marker.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/core/providers.dart';
import 'package:smartspend_app/src/core/session_store.dart';
import 'package:smartspend_app/src/features/auth/google_identity.dart';
import 'package:smartspend_app/src/features/auth/human_check.dart';
import 'package:smartspend_app/src/features/auth/session_controller.dart';
import 'package:smartspend_app/src/features/capture/capture_controller.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/ledger/offline/outbox.dart';
import 'package:smartspend_app/src/features/ledger/voice/pending_voice_store.dart';
import 'package:smartspend_app/src/features/ledger/voice/voice_providers.dart';
import 'package:smartspend_app/src/features/lock/app_lock.dart';
import 'package:smartspend_app/src/features/lock/lock_store.dart';
import 'package:smartspend_app/src/features/notifications/push_notification_service.dart';
import 'package:smartspend_app/src/features/notifications/push_permission_offer.dart';
import 'package:smartspend_app/src/features/plans/store_purchases.dart';
import 'package:smartspend_app/src/features/privacy/ai_consent.dart';

import 'device_fakes.dart';

/// A tRPC error the fake API answers with.
final class TrpcFailure implements Exception {
  const TrpcFailure(
    this.code,
    this.status,
    this.message, {
    this.retryAfterSeconds,
    this.limitKind,
  });

  final String code;
  final int status;
  final String message;
  final int? retryAfterSeconds;
  final String? limitKind;
}

/// The API as the app sees it: answers each procedure by its path the way `api/` does, and records what was
/// asked. Unknown procedures answer 404.
final class FakeApi {
  FakeApi() {
    answer('auth.me', (_) => null);
    answer('localAuth.me', (_) => null);
    answer('localAuth.getVerificationSettings', (_) => {'enabled': false});
    answer('localAuth.getBotPhoneNumber', (_) => '201555000111');
    answer('localAuth.logout', (_) => {'success': true});
    answer('localAuth.waitingPasswordReset', (_) => null);
    // An account with nothing recorded yet: the record tab asks these as it opens.
    answer('profile.getSmartProfile', (_) => sampleSmartProfile());
    answer(
      'expense.list',
      (_) => {'items': <Object?>[], 'nextCursor': null, 'total': 0},
    );
    // Agreed already; the tests of the question answer otherwise.
    answer(
      'privacy.aiConsent',
      (_) => {
        'granted': true,
        'textVersion': aiConsentTextVersion,
        'companies': ['Google (Gemini)'],
      },
    );
    answer('expense.byClientRequestIds', (_) => <Object?>[]);
    answer(
      'ai.getUserLimits',
      (_) => {
        'offline': {'limit': 3},
      },
    );
    answer(
      'expense.getMonthSummary',
      (_) => {'totalIncome': 0, 'totalExpense': 0, 'count': 0},
    );
  }

  final _answers = <String, Object? Function(Object? input)>{};

  /// Every call, in order, as `<path>` with the Bearer token it carried (or `-`).
  final calls = <({String path, String? token, Object? input})>[];

  /// Whether the phone has lost the internet: every call then fails before reaching the server.
  bool offline = false;

  void answer(String path, Object? Function(Object? input) handler) =>
      _answers[path] = handler;

  /// Changes each answer before it is sent: a test that needs to know whose data a screen shows marks it here.
  Object? Function(Object? answer)? decorate;

  final _held = <String, Completer<void>>{};

  /// Holds the next call to [path] until the returned completer completes, as a slow network would.
  Completer<void> hold(String path) => _held[path] = Completer<void>();

  List<String> get paths => [for (final call in calls) call.path];

  Object? lastInput(String path) =>
      calls.lastWhere((call) => call.path == path).input;

  late final http.Client client = MockClient((request) async {
    if (offline) throw http.ClientException('No internet', request.url);
    final path = request.url.path.replaceFirst('/api/trpc/', '');
    final rawInput = request.method == 'GET'
        ? request.url.queryParameters['input']
        : (request.body.isEmpty ? null : request.body);
    final input = rawInput == null ? null : jsonDecode(rawInput);
    final authorization = request.headers['authorization'];
    calls.add((
      path: path,
      token: authorization?.replaceFirst('Bearer ', ''),
      input: input,
    ));
    final held = _held.remove(path);
    if (held != null) await held.future;
    final handler = _answers[path];
    if (handler == null) {
      return _json({
        'error': {
          'message': 'No procedure $path',
          'code': -32004,
          'data': {'code': 'NOT_FOUND', 'httpStatus': 404, 'path': path},
        },
      }, 404);
    }
    try {
      final answer = handler(input);
      return _json({
        'result': {'data': decorate?.call(answer) ?? answer},
      }, 200);
    } on TrpcFailure catch (failure) {
      return _json({
        'error': {
          'message': failure.message,
          'code': -32000,
          'data': {
            'code': failure.code,
            'httpStatus': failure.status,
            'path': path,
            'retryAfterSeconds': ?failure.retryAfterSeconds,
            'limitKind': ?failure.limitKind,
          },
        },
      }, failure.status);
    }
  });

  static http.Response _json(Object body, int status) => http.Response.bytes(
    utf8.encode(jsonEncode(body)),
    status,
    headers: {'content-type': 'application/json; charset=utf-8'},
  );
}

/// The Keychain or Keystore, in memory.
final class MemorySessionStore extends SessionStore {
  MemorySessionStore([this.token]);

  String? token;

  @override
  Future<String?> readToken() async => token;

  @override
  Future<void> writeToken(String token) async => this.token = token;

  @override
  Future<void> clear() async => token = null;
}

final class FakeGoogleIdentity implements GoogleIdentity {
  FakeGoogleIdentity({this.isAvailable = true});

  @override
  final bool isAvailable;

  /// What the account picker returns; null is the person closing it.
  String? idToken = 'google-id-token';
  String nonce = 'nonce-made-for-this-sign-in-0123456789abcdef';
  Object? failure;
  int requests = 0;
  int signOuts = 0;

  @override
  Future<GoogleCredential?> requestCredential() async {
    requests++;
    final failure = this.failure;
    if (failure != null) throw failure;
    final idToken = this.idToken;
    return idToken == null
        ? null
        : GoogleCredential(idToken: idToken, nonce: nonce);
  }

  @override
  Future<void> signOut() async => signOuts++;
}

/// The native capture, in Dart: what it was told and what it answers.
final class FakeBankCapture implements BankCapture {
  CaptureMethod method = CaptureMethod.notificationListener;
  CaptureAccess access = CaptureAccess.notGranted;

  /// iOS: when each word's shortcut last ran, and the system's major version.
  Map<String, int>? shortcutRuns;
  int? iosMajorVersion;
  CaptureSetup? setup;
  int disconnects = 0;
  int settingsOpened = 0;

  /// How many times the app asked the native side to send what waits.
  int sends = 0;
  int waiting = 0;
  String? language;

  /// Android: senders waiting for the person's word, what they said, and what keeps the app running.
  List<CaptureSender> newSenders = [];
  List<String> pickedSenders = [];
  List<String> refusedSenders = [];
  int? lastCaptureAt;
  int? listenerSeenAt;
  bool? batteryUnrestricted;
  String? maker;
  bool? autostartOpened;
  int batteryOpened = 0;

  @override
  Future<void> decideSender(String name, {required bool send}) async {
    newSenders = [
      for (final sender in newSenders)
        if (sender.name != name) sender,
    ];
    pickedSenders = [
      for (final picked in pickedSenders)
        if (picked != name) picked,
      if (send) name,
    ];
    refusedSenders = [
      for (final refused in refusedSenders)
        if (refused != name) refused,
      if (!send) name,
    ];
  }

  @override
  Future<void> openBatterySettings() async => batteryOpened++;

  @override
  Future<void> openAutostartSettings() async => autostartOpened = true;

  @override
  Future<CaptureStatus> status() async => CaptureStatus(
    method: method,
    access: access,
    connected: setup != null,
    ownerKey: setup?.ownerKey,
    notificationsAllowed: true,
    waiting: waiting,
    shortcutRuns: shortcutRuns,
    iosMajorVersion: iosMajorVersion,
    lastCaptureAt: lastCaptureAt,
    newSenders: newSenders,
    pickedSenders: pickedSenders,
    refusedSenders: refusedSenders,
    listenerSeenAt: listenerSeenAt,
    batteryUnrestricted: batteryUnrestricted,
    maker: maker,
    autostartOpened: autostartOpened,
  );

  @override
  Future<void> openAccessSettings() async => settingsOpened++;

  @override
  Future<void> connect(CaptureSetup setup) async => this.setup = setup;

  @override
  Future<void> disconnect() async {
    disconnects++;
    setup = null;
  }

  @override
  Future<void> setLanguage(String language) async => this.language = language;

  /// The API origin the app last told the native side (`updateBaseUrl`).
  String? baseUrl;

  @override
  Future<void> updateBaseUrl(String baseUrl) async => this.baseUrl = baseUrl;

  @override
  Future<void> sendNow() async => sends++;

  @override
  Future<bool> requestNotificationPermission() async => true;

  @override
  Future<bool> requestSmsPermission() async => false;

  @override
  Future<int> importSmsInbox({int days = 30, int max = 500}) async => 0;
}

/// Push notifications as the phone gives them, in Dart: what the phone allows and the pushes that arrive while the
/// app is open.
final class FakePushService implements PushNotificationService {
  PushPermission permissionNow = PushPermission.granted;

  /// What the phone answers when asked.
  bool grantOnRequest = true;
  int requests = 0;
  int settingsOpened = 0;
  int initializations = 0;

  /// How many times an account left and its push token was deleted.
  int forgets = 0;
  final _messages = StreamController<ForegroundPush>.broadcast();

  /// A push arriving while the app is in the foreground.
  void receive(ForegroundPush push) => _messages.add(push);

  @override
  String? get fcmToken => null;

  @override
  Stream<ForegroundPush> get onForegroundMessage => _messages.stream;

  @override
  Future<PushPermission> permission() async => permissionNow;

  @override
  Future<bool> requestPermission() async {
    requests++;
    if (grantOnRequest) permissionNow = PushPermission.granted;
    return grantOnRequest;
  }

  @override
  Future<bool> openNotificationSettings() async {
    settingsOpened++;
    return true;
  }

  @override
  Future<void> initialize({bool askPermission = false}) async =>
      initializations++;

  /// How many times the app came back to the foreground and refreshed push.
  int resumes = 0;

  @override
  Future<void> refreshOnResume() async => resumes++;

  @override
  Future<void> forget() async => forgets++;

  /// The service belongs to the test, not to one account's providers: it keeps working in the next account's.
  @override
  void dispose() {}
}

/// A Smart Profile payload as `profile.getSmartProfile` answers it.
Map<String, Object?> sampleSmartProfile({
  Map<String, Object?> financialInfo = const {},
  bool profileCompleted = false,
  num? legacyMonthlyIncome,
  String? legacyGoal,
  String? legacyPersonality,
  int currentStreak = 0,
  int highestStreak = 0,
}) => {
  'financialInfo': financialInfo,
  'profileCompleted': profileCompleted,
  'legacy': {
    'monthlyIncome': legacyMonthlyIncome,
    'financialGoal': legacyGoal,
    'financialPersonality': legacyPersonality,
  },
  'gamification': {
    'currentStreak': currentStreak,
    'highestStreak': highestStreak,
  },
};

/// Default nullable/required fields of a `LedgerEntryDto` wire row; merge overrides on top.
Map<String, Object?> sampleLedgerEntry({
  required int id,
  required Object amount,
  required String category,
  String type = 'expense',
  String? subCategory,
  String? description,
  String? rawText,
  String? placeHint,
  String? paymentMethod,
  String source = 'manual',
  int? walletId,
  int? contactId,
  int? businessId,
  int? parentExpenseId,
  String? movementKind,
  String? movement,
  String? status = 'confirmed',
  String? clientRequestId,
  String date = '2026-10-19T12:00:00.000Z',
}) => {
  'id': id,
  'amount': amount,
  'type': type,
  'category': category,
  'subCategory': subCategory,
  'description': description,
  'rawText': rawText,
  'placeHint': placeHint,
  'paymentMethod': paymentMethod,
  'source': source,
  'walletId': walletId,
  'contactId': contactId,
  'businessId': businessId,
  'parentExpenseId': parentExpenseId,
  'movementKind': movementKind,
  'movement': movement,
  'status': status,
  'clientRequestId': clientRequestId,
  'date': date,
};

/// Default fields of a `WalletDto` wire row; merge overrides on top.
Map<String, Object?> sampleWallet({
  required int id,
  required String name,
  String provider = 'CIB',
  Object balance = '0.00',
  num? currentBalance,
  num balanceMoved = 0,
  String? lastFourDigits,
  String? balanceObservedAt,
  String balanceKind = 'unknown',
  bool cashBalanceIncluded = true,
  String? captureSourceSlug,
  String? captureMark,
  String? captureSender,
  List<String> extraDigits = const [],
  String? fromMessages,
  num? creditLimit,
  bool creditPosition = false,
  num? owed,
  num? available,
}) => {
  'id': id,
  'name': name,
  'provider': provider,
  'balance': balance,
  'currentBalance':
      currentBalance ??
      (balance is num ? balance : num.tryParse('$balance') ?? 0),
  'balanceMoved': balanceMoved,
  'lastFourDigits': lastFourDigits,
  'balanceObservedAt': balanceObservedAt,
  'balanceKind': balanceKind,
  'cashBalanceIncluded': cashBalanceIncluded,
  'captureSourceSlug': captureSourceSlug,
  'captureMark': captureMark,
  'captureSender': captureSender,
  'extraDigits': extraDigits,
  'fromMessages': fromMessages,
  'creditLimit': creditLimit,
  'creditPosition': creditPosition,
  'owed': owed,
  'available': available,
};

/// Default fields of a `MonthStatsDto` wire payload; merge overrides on top.
Map<String, Object?> sampleMonthStats({
  Object totalExpense = 0,
  Object totalIncome = 0,
  num dailyAverage = 0,
  int totalTxnCount = 0,
  int? count,
  num automatedExpense = 0,
  num automatedIncome = 0,
  num? netFlow,
  String? firstEntryMonth,
  List<Map<String, Object?>> categoryBreakdown = const [],
  List<Map<String, Object?>>? purposeBreakdown,
  List<Map<String, Object?>> dayTrend = const [],
  List<Map<String, Object?>> dayOfWeekTrend = const [],
  num previousExpense = 0,
  num previousIncome = 0,
  num? expenseChangePercent,
  num? incomeChangePercent,
  bool? spendingIncreased,
  int? comparisonDays,
  num? comparisonCurrent,
  num? comparisonPrevious,
  Map<String, Object?>? topSpendingDay,
  Map<String, Object?>? mostRecurringExpense,
}) {
  final exp = totalExpense is num
      ? totalExpense
      : num.tryParse('$totalExpense') ?? 0;
  final inc = totalIncome is num
      ? totalIncome
      : num.tryParse('$totalIncome') ?? 0;
  return {
    'totalExpense': totalExpense,
    'totalIncome': totalIncome,
    'dailyAverage': dailyAverage,
    'totalTxnCount': totalTxnCount,
    'count': count ?? totalTxnCount,
    'automatedExpense': automatedExpense,
    'automatedIncome': automatedIncome,
    'netFlow': netFlow ?? (inc - exp),
    'firstEntryMonth': firstEntryMonth,
    'categoryBreakdown': categoryBreakdown,
    'purposeBreakdown': purposeBreakdown ?? categoryBreakdown,
    'dayTrend': dayTrend,
    'dayOfWeekTrend': dayOfWeekTrend,
    'comparativeAnalysis': {
      'previousMonth': {
        'totalExpense': previousExpense,
        'totalIncome': previousIncome,
        'netFlow': previousIncome - previousExpense,
      },
    },
    'behavioralInsights': {
      'expenseChangePercent': expenseChangePercent,
      'incomeChangePercent': incomeChangePercent,
      'spendingIncreased': spendingIncreased,
      'comparison': {
        'days': comparisonDays,
        'current': comparisonCurrent ?? exp,
        'previous': comparisonPrevious ?? previousExpense,
      },
      'topSpendingDay': topSpendingDay,
      'mostRecurringExpense': mostRecurringExpense,
    },
  };
}

/// Default fields of a `GoalDto` wire row; merge overrides on top.
Map<String, Object?> sampleGoal({
  required int id,
  required String title,
  String? description,
  Object? targetAmount = '10000.00',
  String? targetDate,
  String status = 'active',
  num savedAmount = 0,
  num? remainingAmount,
  num? monthlyNeeded,
  Object? aiPlan,
  String? lastAnalyzedAt,
  String? createdAt,
}) => {
  'id': id,
  'title': title,
  'description': description,
  'targetAmount': targetAmount,
  'targetDate': targetDate,
  'status': status,
  'savedAmount': savedAmount,
  'remainingAmount': remainingAmount,
  'monthlyNeeded': monthlyNeeded,
  'aiPlan': ?aiPlan,
  'lastAnalyzedAt': ?lastAnalyzedAt,
  'createdAt': ?createdAt,
};

/// Default fields of a `BudgetStatusDto` wire row; merge overrides on top.
Map<String, Object?> sampleBudget({
  required int id,
  required String title,
  String? category,
  String? purposeCategoryId,
  String? purposeCategory,
  Object monthlyLimit = '1000.00',
  int? linkedGoalId,
  num currentSpent = 0,
  int percentage = 0,
  bool isExceeded = false,
  bool isNearLimit = false,
}) => {
  'id': id,
  'title': title,
  'category': category,
  'purposeCategoryId': purposeCategoryId,
  'purposeCategory': purposeCategory,
  'monthlyLimit': monthlyLimit,
  'linkedGoalId': linkedGoalId,
  'currentSpent': currentSpent,
  'percentage': percentage,
  'isExceeded': isExceeded,
  'isNearLimit': isNearLimit,
};

/// A phone user as `localAuth.me` answers it.
Map<String, Object?> phoneUser({String name = 'منى'}) => {
  'id': 42,
  'name': name,
  'phone': '01012345678',
  'email': null,
  'avatar': null,
  'role': 'user',
  'plan': 'free',
  'createdAt': '2026-10-01T09:00:00.000Z',
};

/// A Google user as `auth.me` answers it.
Map<String, Object?> googleUser() => {
  'id': 7,
  'name': 'Sara Ali',
  'email': 'sara@example.com',
  'avatar': 'https://lh3.googleusercontent.com/a/photo',
  'role': 'user',
  'plan': 'pro',
  'createdAt': '2026-10-01T09:00:00.000Z',
  'unionId': '109876543210',
};

/// The app as it starts on a phone, with every outside dependency replaced.
final class TestApp {
  TestApp({
    String? token,
    FakeApi? api,
    FakeGoogleIdentity? google,
    this.humanCheck,
    this.overrides = const <Override>[],
    FakeAudioRecorderService? recorder,
    MemoryLedgerStore? ledgerStore,
    MemoryPendingVoiceStore? voiceStore,
    this.purchases = const NoStorePurchases(),
  }) : ledgerStore = ledgerStore ?? MemoryLedgerStore(),
       voiceStore = voiceStore ?? MemoryPendingVoiceStore(),
       recorder = recorder ?? FakeAudioRecorderService(),
       store = MemorySessionStore(token),
       api = api ?? FakeApi(),
       google = google ?? FakeGoogleIdentity(isAvailable: false);

  final List<Override> overrides;

  /// The phone's app store.
  final StorePurchases purchases;

  /// The phone's microphone.
  final FakeAudioRecorderService recorder;

  final MemorySessionStore store;

  /// The outbox and the offline copy of the ledger. Given to another [TestApp], it is what the phone kept through
  /// closing the app.
  final MemoryLedgerStore ledgerStore;

  /// Temporary audio files waiting for their voice request to finish.
  final MemoryPendingVoiceStore voiceStore;

  /// The app lock as kept on the phone, and the phone's side of it.
  final lockStore = MemoryLockStore();
  final deviceLock = FakeDeviceLock();

  /// The native bank message capture.
  final bankCapture = FakeBankCapture();

  /// Push notifications on this phone.
  final push = FakePushService();

  /// Whether this start is the first of the installation; an installed app by default.
  final installMarker = MemoryInstallMarker();

  /// The phone's own choices, such as the interface language, as bootstrap() reads them before the first frame.
  final preferences = MemoryPreferencesStore();

  /// Persistent capture installation id (Keychain on iOS), surviving app reinstalls.
  final captureInstallationIds = MemoryCaptureInstallationIdStore();

  /// Whether the phone has a network; send false to cut it, true to bring it back.
  final connection = StreamController<bool>.broadcast();
  final FakeApi api;
  final FakeGoogleIdentity google;
  final HumanCheckBuilder? humanCheck;

  /// The providers of the account signed in now: the app starts a new container when the account changes, so read it
  /// again after a sign-out.
  ProviderContainer get container =>
      ProviderScope.containerOf(_tester.element(find.byType(SmartSpendApp)));
  late WidgetTester _tester;

  SessionState get session => container.read(sessionProvider);

  Future<void> pump(WidgetTester tester, {bool settle = true}) async {
    _tester = tester;
    await tester.pumpWidget(
      AccountScope(
        preferences: preferences.preferences,
        overrides: [
          appConfigProvider.overrideWithValue(
            AppConfig(
              environment: 'development',
              apiBaseUri: Uri.parse('http://localhost:3000'),
              userAgent: 'SmartSpend-Mobile (test)',
            ),
          ),
          installMarkerProvider.overrideWithValue(installMarker),
          sessionStoreProvider.overrideWithValue(store),
          httpClientProvider.overrideWithValue(api.client),
          googleIdentityProvider.overrideWithValue(google),
          humanCheckProvider.overrideWithValue(humanCheck),
          audioRecorderServiceProvider.overrideWithValue(recorder),
          pendingVoiceStoreProvider.overrideWithValue(voiceStore),
          bankCaptureProvider.overrideWithValue(bankCapture),
          pushNotificationServiceProvider.overrideWithValue(push),
          ledgerStoreProvider.overrideWithValue(ledgerStore),
          connectivityProvider.overrideWith((ref) => connection.stream),
          outboxRetryDelaysProvider.overrideWithValue(const []),
          pushOfferDelayProvider.overrideWithValue(Duration.zero),
          lockStoreProvider.overrideWithValue(lockStore),
          deviceLockProvider.overrideWithValue(deviceLock),
          preferencesStoreProvider.overrideWithValue(preferences),
          captureInstallationIdStoreProvider.overrideWithValue(
            captureInstallationIds,
          ),
          // The store plugin has no host in tests; on iOS it fails as soon as the app starts listening.
          storePurchasesProvider.overrideWithValue(purchases),
          ...overrides,
        ],
        child: const SmartSpendApp(),
      ),
    );
    if (settle) await tester.pumpAndSettle();
  }
}

/// The phone's side of the app lock, in Dart: a PIN key that tags like the Keystore's HMAC key, and biometrics that
/// answer what the test asks.
class FakeDeviceLock implements DeviceLock {
  FakeDeviceLock({
    this.kind = BiometricKind.fingerprint,
    this.availability = BiometricAvailability.ready,
  });

  BiometricKind kind;
  BiometricAvailability availability;

  /// What the next biometric prompts answer, in order; success when empty.
  final outcomes = <BiometricOutcome>[];

  /// Prompts shown so far.
  int prompts = 0;
  bool cover = false;
  List<int>? _pinKey;
  Uint8List? _secret;

  /// Someone enrolled another finger: the key no longer opens.
  void changeEnrolment() => _secret = null;

  bool get hasPinKey => _pinKey != null;

  @override
  Future<LockCapabilities> capabilities() async =>
      LockCapabilities(kind: kind, availability: availability);

  BiometricOutcome _next() {
    prompts++;
    return outcomes.isEmpty ? BiometricOutcome.success : outcomes.removeAt(0);
  }

  @override
  Future<BiometricResult> enrollBiometrics(BiometricPromptText text) async {
    final outcome = _next();
    if (outcome != BiometricOutcome.success) {
      return BiometricResult(outcome: outcome);
    }
    _secret = Uint8List.fromList(List.generate(32, (i) => i * 7 % 256));
    return BiometricResult(
      outcome: outcome,
      secret: _secret,
      sealed: Uint8List.fromList([9, ..._secret!]),
    );
  }

  @override
  Future<BiometricResult> unlockWithBiometrics(
    BiometricPromptText text,
    Uint8List? sealed,
  ) async {
    final outcome = _next();
    if (outcome != BiometricOutcome.success) {
      return BiometricResult(outcome: outcome);
    }
    if (_secret == null) {
      return BiometricResult(outcome: BiometricOutcome.changed);
    }
    return BiometricResult(outcome: outcome, secret: _secret);
  }

  @override
  Future<void> forgetBiometrics() async => _secret = null;

  @override
  Future<Uint8List> pinTag(Uint8List input, {required bool create}) async {
    if (_pinKey == null) {
      if (!create) {
        throw PlatformException(code: 'no-pin-key', message: 'gone');
      }
      _pinKey = List.generate(32, (i) => (i * 31 + 5) % 256);
    }
    return Uint8List.fromList(Hmac(sha256, _pinKey!).convert(input).bytes);
  }

  @override
  Future<void> forgetPinKey() async => _pinKey = null;

  @override
  Future<void> setSwitcherCover(bool enabled) async => cover = enabled;

  bool screenProtected = false;

  @override
  Future<void> setScreenProtected(bool enabled) async =>
      screenProtected = enabled;

  final excludedFromBackup = <String>[];

  @override
  Future<void> excludeFromBackup(List<String> paths) async =>
      excludedFromBackup.addAll(paths);

  /// Optional monotonic elapsed-time source in ms; defaults to the active test clock.
  int Function()? elapsedMs;

  /// Optional async monotonic elapsed-time override for testing in-flight calls or failures.
  Future<int> Function()? elapsedMsAsync;

  /// Hardware model returned by [deviceModel].
  String deviceModelValue = 'Google Pixel 8';

  @override
  Future<int> elapsedRealtimeMs() async {
    if (elapsedMsAsync != null) return elapsedMsAsync!();
    return elapsedMs?.call() ?? clock.now().millisecondsSinceEpoch;
  }

  @override
  Future<String> deviceModel() async => deviceModelValue;
}

/// A store that sells nothing: the tests that buy pass their own.
base class NoStorePurchases implements StorePurchases {
  const NoStorePurchases();

  @override
  Future<List<ProductDetails>> products(List<String> ids) async => const [];

  @override
  Future<PurchaseOutcome> buy(ProductDetails product) async =>
      PurchaseOutcome.failed;

  @override
  Future<PurchaseOutcome?> restore() async => null;

  @override
  void start(void Function() onConfirmed) {}

  @override
  Future<void> sendWaiting() async {}

  @override
  void stop() {}
}
