import 'dart:io';
import 'dart:math';

import 'package:bank_capture/bank_capture.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../core/preferences.dart';
import '../../core/providers.dart';
import '../auth/auth_api.dart';
import '../auth/session_controller.dart';
import 'capture_api.dart';

/// Persists this phone's non-secret capture installation id in the device Keychain / Keystore so deleting and
/// reinstalling the app on the same iPhone reuses the existing `capture_devices` row instead of creating duplicates
/// and hitting the plan's device limit. Never stores credentials; `SessionController` still clears session and device
/// tokens on a fresh install.
abstract interface class CaptureInstallationIdStore {
  Future<String?> read();
  Future<void> write(String id);
}

class SecureCaptureInstallationIdStore implements CaptureInstallationIdStore {
  SecureCaptureInstallationIdStore([FlutterSecureStorage? storage])
    : _storage =
          storage ??
          const FlutterSecureStorage(
            iOptions: IOSOptions(
              accessibility: KeychainAccessibility.first_unlock_this_device,
            ),
          );

  static const _key = 'smartspend.capture.installation_id';
  static final _valid = RegExp(r'^[A-Za-z0-9_-]{8,64}$');

  final FlutterSecureStorage _storage;

  @override
  Future<String?> read() async {
    try {
      final value = await _storage.read(key: _key);
      return value != null && _valid.hasMatch(value) ? value : null;
    } on Object {
      return null;
    }
  }

  @override
  Future<void> write(String id) async {
    try {
      await _storage.write(key: _key, value: id);
    } on Object {
      // Best-effort: `preferences.json` still holds the id for this install.
    }
  }
}

/// For tests.
class MemoryCaptureInstallationIdStore implements CaptureInstallationIdStore {
  MemoryCaptureInstallationIdStore([this.installationId]);

  String? installationId;

  @override
  Future<String?> read() async => installationId;

  @override
  Future<void> write(String id) async => installationId = id;
}

/// Loads this phone's stable installation id from preferences or Keychain/Keystore, creating and storing one on first
/// use. Called once in `bootstrap()` so sessions, push subscriptions and capture devices share the same id.
Future<String> ensureDeviceInstallationId({
  required PreferencesStore preferencesStore,
  required CaptureInstallationIdStore secureStore,
  DevicePreferences? currentPreferences,
}) async {
  final preferences = currentPreferences ?? await preferencesStore.read();
  final existing = preferences.captureInstallationId;
  if (existing != null) {
    await secureStore.write(existing);
    return existing;
  }
  final persisted = await secureStore.read();
  if (persisted != null) {
    try {
      await preferencesStore.write(
        preferences.copyWith(captureInstallationId: persisted),
      );
    } on Object {
      // Best-effort: Keychain/Keystore already holds the id.
    }
    return persisted;
  }
  final random = Random.secure();
  final id = [
    for (var i = 0; i < 16; i++)
      random.nextInt(256).toRadixString(16).padLeft(2, '0'),
  ].join();
  await secureStore.write(id);
  try {
    await preferencesStore.write(
      preferences.copyWith(captureInstallationId: id),
    );
  } on Object {
    // Best-effort: Keychain/Keystore holds the id and memory carries it for this run.
  }
  return id;
}

final captureInstallationIdStoreProvider = Provider<CaptureInstallationIdStore>(
  (ref) => SecureCaptureInstallationIdStore(),
);

final captureApiProvider = Provider<CaptureApi>((ref) {
  ref.watch(sessionProvider);
  return CaptureApi(ref.watch(trpcClientProvider));
});

/// Whether capture is open on the server and what the person agreed to.
final captureServerStatusProvider = FutureProvider<CaptureServerStatus>(
  (ref) => ref.watch(captureApiProvider).status(),
);

/// The captured transactions waiting for the person, newest first.
final capturePendingProvider = FutureProvider<List<PendingCapture>>(
  (ref) => ref.watch(captureApiProvider).pending(),
);

/// The banks and kinds the person may now let record on their own.
final captureAutoOffersProvider = FutureProvider<List<AutoOffer>>(
  (ref) => ref.watch(captureApiProvider).autoOffers(),
);

/// Cards and accounts seen in messages with no wallet yet.
final captureWalletOffersProvider = FutureProvider<List<WalletOffer>>(
  (ref) => ref.watch(captureApiProvider).walletOffers(),
);

/// The cards and phrases the person asked capture to ignore.
final captureIgnoredProvider = FutureProvider<List<IgnoredMarker>>(
  (ref) => ref.watch(captureApiProvider).ignored(),
);

/// The ready-made iPhone shortcuts (decision 0061).
final iosShortcutsProvider = FutureProvider<List<IosShortcut>>(
  (ref) => ref.watch(captureApiProvider).iosShortcuts(),
);

/// The phones registered to send the person's bank messages.
final captureDevicesProvider = FutureProvider<List<CaptureDeviceRow>>(
  (ref) => ref.watch(captureApiProvider).devices(),
);

enum CaptureConnectOutcome {
  connected,

  /// The admin has not opened capture yet.
  unavailable,
}

final captureConnectorProvider = Provider<CaptureConnector>(
  CaptureConnector.new,
);

/// Connects this phone's capture to the signed-in account (decision 0028): the person's consent, a device token for
/// this installation, and the native side set up to send on its own. Signing out disconnects it
/// (`SessionController.signOut`).
class CaptureConnector {
  CaptureConnector(this._ref);

  final Ref _ref;

  Future<CaptureConnectOutcome> connect({
    bool automaticConsentAccepted = false,
  }) async {
    final session = _ref.read(sessionProvider);
    final user = session is SignedIn ? session.user : null;
    if (user == null) throw StateError('capture needs a signed-in person');

    final api = _ref.read(captureApiProvider);
    final status = await api.status();
    if (!status.enabled) return CaptureConnectOutcome.unavailable;
    if (status.automatic && !automaticConsentAccepted) {
      throw StateError('capture consent scope changed');
    }
    await api.consent(status.consentTextVersion);
    if (status.automatic) {
      await api.setAiReading(true, status.consentTextVersion);
    }

    final token = await api.registerDevice(
      installationId: await _installationId(),
      platform: Platform.isIOS ? 'ios' : 'android',
    );
    final bankCapture = _ref.read(bankCaptureProvider);
    await bankCapture.connect(
      CaptureSetup(
        baseUrl: _ref.read(appConfigProvider).apiBaseUri.origin,
        deviceToken: token,
        ownerKey: ownerKey(user),
        language: _ref.read(languageProvider).code,
      ),
    );
    await bankCapture.requestNotificationPermission();
    await sendWaiting();
    _ref
      ..invalidate(captureServerStatusProvider)
      ..invalidate(captureStatusProvider);
    return CaptureConnectOutcome.connected;
  }

  /// Sends what the native side keeps waiting. iOS sends only when asked: the Shortcuts App Intent keeps a message the
  /// server did not take, and nothing else runs in the background there. So the app asks after connecting, when it
  /// starts and whenever it returns to the foreground (`SmartSpendApp`). On Android the worker also sends on its own;
  /// asking schedules one more send, which ends at once when nothing waits.
  Future<void> sendWaiting() async {
    try {
      final bankCapture = _ref.read(bankCaptureProvider);
      // A test server's address can change between starts; the shortcut follows the app to it.
      await bankCapture.updateBaseUrl(
        _ref.read(appConfigProvider).apiBaseUri.origin,
      );
      await bankCapture.sendNow();
    } on Object {
      // Asked again at the next start or return to the foreground.
    }
  }

  /// Whether [device] is this phone's own registration.
  Future<bool> isThisPhone(CaptureDeviceRow device) async {
    final preferences = await _ref.read(preferencesStoreProvider).read();
    final id =
        preferences.captureInstallationId ??
        await _ref.read(captureInstallationIdStoreProvider).read();
    return device.installationId.isNotEmpty && device.installationId == id;
  }

  /// Revokes [device]; when it is this phone, the native side also forgets its token and queue.
  Future<void> revoke(CaptureDeviceRow device) async {
    final here = await isThisPhone(device);
    await _ref.read(captureApiProvider).revokeDevice(device.id);
    if (here) await _ref.read(bankCaptureProvider).disconnect();
    _refresh();
  }

  /// Deletes the person's capture data on the server and stops capture on this phone.
  Future<void> deleteMyData() async {
    await _ref.read(captureApiProvider).deleteMyData();
    await _ref.read(bankCaptureProvider).disconnect();
    _refresh();
  }

  void _refresh() {
    _ref
      ..invalidate(captureDevicesProvider)
      ..invalidate(captureIgnoredProvider)
      ..invalidate(capturePendingProvider)
      ..invalidate(captureServerStatusProvider)
      ..invalidate(captureStatusProvider);
  }

  /// The account a device token belongs to, as the server names the pair (golden rule 1).
  static String ownerKey(AppUser user) =>
      '${user.kind == AccountKind.google ? 'oauth' : 'local'}:${user.id}';

  Future<String> _installationId() async {
    final id = await ensureDeviceInstallationId(
      preferencesStore: _ref.read(preferencesStoreProvider),
      secureStore: _ref.read(captureInstallationIdStoreProvider),
    );
    if (_ref.mounted) _ref.read(installationIdProvider.notifier).set(id);
    return id;
  }
}
