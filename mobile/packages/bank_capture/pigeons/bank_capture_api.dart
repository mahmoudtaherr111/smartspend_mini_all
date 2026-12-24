// The contract between Dart and the native side of bank_capture. Pigeon turns it into
// lib/src/bank_capture_api.g.dart, Kotlin and Swift; after editing it, run from this package:
//   dart run pigeon --input pigeons/bank_capture_api.dart && dart format lib/src
import 'package:pigeon/pigeon.dart';

@ConfigurePigeon(
  PigeonOptions(
    dartOut: 'lib/src/bank_capture_api.g.dart',
    dartPackageName: 'bank_capture',
    kotlinOut: 'android/src/main/kotlin/com/smartspend/bank_capture/BankCaptureApi.g.kt',
    kotlinOptions: KotlinOptions(package: 'com.smartspend.bank_capture'),
    swiftOut: 'ios/bank_capture/Sources/bank_capture/BankCaptureApi.g.swift',
  ),
)
/// How this phone can hand bank and wallet messages to the app.
enum CaptureMethod {
  /// Android: the app reads the notifications of bank, wallet and SMS apps itself.
  notificationListener,

  /// iOS: a Shortcuts automation on incoming messages passes each message to the app.
  shortcutsAutomation,
}

/// Whether the user let the app capture messages.
enum CaptureAccess {
  /// The user granted the access the method needs.
  granted,

  /// The method needs access the user has not granted yet.
  notGranted,

  /// The app cannot tell: on iOS the automation lives in the Shortcuts app.
  unknown,
}

/// A sender of messages the phone does not know, whose messages it keeps to itself until the person says.
class CaptureSender {
  CaptureSender({required this.name, required this.messages});

  String name;

  /// How many of its messages wait on the phone.
  int messages;
}

class CaptureStatus {
  CaptureStatus({
    required this.method,
    required this.access,
    required this.connected,
    this.ownerKey,
    required this.notificationsAllowed,
    required this.waiting,
  });

  CaptureMethod method;
  CaptureAccess access;

  /// The native side holds a device token for the signed-in account (decision 0028).
  bool connected;

  /// The account that token belongs to, as `CaptureSetup.ownerKey` named it; null while not connected. The app
  /// compares it with who signs in.
  String? ownerKey;

  /// The phone may show the app's notifications (Android 13 asks for it).
  bool notificationsAllowed;

  /// Signals captured and not yet sent.
  int waiting;

  /// When the last bank notification was captured and when the last batch reached the server (milliseconds since
  /// the epoch).
  int? lastCaptureAt;
  int? lastUploadAt;

  /// Why the last send failed, as an id ("offline", "device_revoked", "capture_disabled", "consent_required").
  String? lastError;

  /// This build declares SMS reading (the SMS build only), and whether the person allowed it.
  bool? smsSupported;
  CaptureAccess? smsAccess;

  /// iOS: when each ready-made shortcut last ran, by the word its automation looks for (milliseconds since the
  /// epoch). A run proves that word's automation is on; iOS tells no app otherwise. Null on Android.
  Map<String, int>? shortcutRuns;

  /// iOS: the shortcut version each word last ran with, to offer a newer link. Null on Android.
  Map<String, int>? shortcutVersions;

  /// iOS: the system's major version (27 can add a shortcut with its automation). Null on Android.
  int? iosMajorVersion;

  /// Android: senders waiting for the person's word (is this a bank?), those they picked and those they refused.
  List<CaptureSender>? newSenders;
  List<String>? pickedSenders;
  List<String>? refusedSenders;

  /// Android: when the system last had the notification listener bound (milliseconds since the epoch). Access may be
  /// granted while the system keeps the app asleep.
  int? listenerSeenAt;

  /// Android: the battery setting lets the app run in the background.
  bool? batteryUnrestricted;

  /// Android: whose steps apply to keep the app running ("xiaomi", "oppo", "vivo", "huawei", "samsung", "other").
  String? maker;

  /// Android: the person opened the maker's own list of apps that start by themselves; null when it has none we know.
  bool? autostartOpened;
}

/// What the native side needs to send signals on its own, while the app is closed.
class CaptureSetup {
  CaptureSetup({
    required this.baseUrl,
    required this.deviceToken,
    required this.ownerKey,
    required this.language,
  });

  /// The API's origin, without a path.
  String baseUrl;

  /// From `capture.registerDevice`; kept encrypted by the native side and never given back to Dart.
  String deviceToken;

  /// The account the token belongs to ("local:12"). Signals captured for another account are dropped.
  String ownerKey;

  /// The interface language ("ar" or "en"), for the notices.
  String language;
}

@HostApi()
abstract class BankCaptureHostApi {
  CaptureStatus getStatus();

  /// Opens where the user grants access: Android's notification access screen for this app, or the Shortcuts
  /// app on iOS.
  void openAccessSettings();

  /// Starts capturing for the signed-in account with its device token.
  void connect(CaptureSetup setup);

  /// Stops capturing and forgets the token, the waiting signals and what was seen (signing out).
  void disconnect();

  /// The interface language changed.
  void setLanguage(String language);

  /// The API's origin changed (a test server's new host): what the shortcut sends goes there from now on. Does
  /// nothing while capture is not connected.
  void updateBaseUrl(String baseUrl);

  /// The person's word on a sender: its messages are sent from now on, those waiting included, or never kept.
  void decideSender(String name, bool send);

  /// Opens the app's page in the phone's settings, where its battery use is chosen.
  void openBatterySettings();

  /// Opens the maker's list of apps allowed to start by themselves, or the app's page when it has none.
  void openAutostartSettings();

  /// Sends what is waiting now.
  void sendNow();

  /// Asks for permission to show notifications (Android 13 and newer). True when the app may show them.
  @async
  bool requestNotificationPermission();

  /// Asks for the SMS permissions in the SMS build; false in the default build or when refused.
  @async
  bool requestSmsPermission();

  /// Queues the inbox's bank SMS of the last [days] days, at most [max] of them, through the same filter as a live
  /// SMS. Returns how many were queued; 0 without the SMS build or permission.
  int importSmsInbox(int days, int max);
}
