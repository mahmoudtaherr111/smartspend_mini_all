/// Bank and wallet message capture: what this phone can do and whether the user allowed it.
///
/// Android reads notifications itself (a notification listener written in Kotlin); iOS relies on a Shortcuts
/// automation. See docs/decisions/0022-flutter-mobile-app.md.
library;

import 'src/bank_capture_api.g.dart';

export 'src/bank_capture_api.g.dart'
    show
        CaptureAccess,
        CaptureMethod,
        CaptureSender,
        CaptureSetup,
        CaptureStatus;

/// The app's view of message capture on this phone.
class BankCapture {
  BankCapture({BankCaptureHostApi? hostApi})
    : _hostApi = hostApi ?? BankCaptureHostApi();

  final BankCaptureHostApi _hostApi;

  /// How this phone captures messages and whether the user allowed it.
  Future<CaptureStatus> status() => _hostApi.getStatus();

  /// Opens the screen where the user grants access: Android's notification access for this app, or the
  /// Shortcuts app on iOS. Ask [status] again when the app returns to the foreground.
  Future<void> openAccessSettings() => _hostApi.openAccessSettings();

  /// Starts capturing for the signed-in account with the device token `capture.registerDevice` gave this
  /// installation (decision 0028). The native side keeps the token encrypted and sends on its own.
  Future<void> connect(CaptureSetup setup) => _hostApi.connect(setup);

  /// Stops capturing and forgets the token, the waiting messages and what was seen. Signing out calls it.
  Future<void> disconnect() => _hostApi.disconnect();

  /// The interface language changed: the notices follow it.
  Future<void> setLanguage(String language) => _hostApi.setLanguage(language);

  /// The API's origin changed (a test server's new host): what the phone sends goes there from now on. Does nothing
  /// while capture is not connected.
  Future<void> updateBaseUrl(String baseUrl) => _hostApi.updateBaseUrl(baseUrl);

  /// The person's word on a sender the phone does not know ([CaptureStatus.newSenders]), or a change of mind.
  Future<void> decideSender(String name, {required bool send}) =>
      _hostApi.decideSender(name, send);

  /// Opens the app's page in the phone's settings, where its battery use is chosen (Android).
  Future<void> openBatterySettings() => _hostApi.openBatterySettings();

  /// Opens the maker's list of apps allowed to start by themselves (Android).
  Future<void> openAutostartSettings() => _hostApi.openAutostartSettings();

  /// Sends what is waiting now.
  Future<void> sendNow() => _hostApi.sendNow();

  /// Asks to show notifications (Android 13 and newer); true when the app may show them.
  Future<bool> requestNotificationPermission() =>
      _hostApi.requestNotificationPermission();

  /// Asks for the SMS permissions; only the SMS build ([CaptureStatus.smsSupported]) can say yes.
  Future<bool> requestSmsPermission() => _hostApi.requestSmsPermission();

  /// Queues the bank SMS of the last [days] days (30 at most, what the server keeps); returns how many.
  Future<int> importSmsInbox({int days = 30, int max = 500}) =>
      _hostApi.importSmsInbox(days, max);
}
