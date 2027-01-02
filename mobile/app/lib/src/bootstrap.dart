import 'dart:async';
import 'dart:io' show Platform;

import 'package:device_lock/device_lock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';
import 'package:smartspend_api/smartspend_api.dart';

import 'app.dart';
import 'config/app_config.dart';
import 'core/account_scope.dart';
import 'core/crash_reporter.dart';
import 'core/preferences.dart';
import 'core/providers.dart';
import 'features/capture/capture_controller.dart';
import 'routing/app_router.dart';

/// Starts the app: reads this build's configuration and the phone's preferences (the interface language must be
/// known before the first frame), then runs [SmartSpendApp] inside the providers of one account ([AccountScope]).
Future<void> bootstrap() async {
  WidgetsFlutterBinding.ensureInitialized();
  final version = await PackageInfo.fromPlatform()
      .then((info) => info.version)
      .catchError((Object _) => '');
  final deviceModel = await DeviceLock().deviceModel().catchError(
    (Object _) => '',
  );
  final config = AppConfig.fromEnvironment(
    appVersion: version,
    deviceModel: deviceModel,
  );
  final preferencesStore = FilePreferencesStore();
  var preferences = await preferencesStore.read();
  final installationId = await ensureDeviceInstallationId(
    preferencesStore: preferencesStore,
    secureStore: SecureCaptureInstallationIdStore(),
    currentPreferences: preferences,
  );
  if (preferences.captureInstallationId != installationId) {
    preferences = preferences.copyWith(captureInstallationId: installationId);
  }
  ProviderContainer? current;
  _crashReporter(() => current, appVersion: version).listen();
  runApp(
    AccountScope(
      preferences: preferences,
      overrides: [appConfigProvider.overrideWithValue(config)],
      child: _CurrentContainer(
        onContainer: (container) => current = container,
        child: const SmartSpendApp(),
      ),
    ),
  );
  unawaited(_keepFilesOutOfBackup());
}

/// The app's crash reports, sent through the same client as every other call.
CrashReporter crashReporterFor(
  ProviderContainer container, {
  required String appVersion,
}) => _crashReporter(() => container, appVersion: appVersion);

CrashReporter _crashReporter(
  ProviderContainer? Function() container, {
  required String appVersion,
}) => CrashReporter(
  send: (report) async {
    final active = container();
    if (active == null) return;
    await active
        .read(trpcClientProvider)
        .mutate(Procedures.clientReport.crash, input: report);
  },
  appVersion: appVersion,
  platform: Platform.isIOS ? 'ios' : 'android',
  screen: () =>
      container()
          ?.read(routerProvider)
          .routerDelegate
          .currentConfiguration
          .fullPath ??
      '',
);

/// Hands the active account's [ProviderContainer] to [bootstrap] whenever [AccountScope] starts afresh.
class _CurrentContainer extends StatelessWidget {
  const _CurrentContainer({required this.onContainer, required this.child});

  final void Function(ProviderContainer container) onContainer;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    onContainer(ProviderScope.containerOf(context, listen: false));
    return child;
  }
}

/// The offline copy of the ledger, the outbox, the phone's preferences (Application Support) and exported files
/// (Documents) stay on this phone: iOS would copy them to iCloud, while Android allows no backup of the app at all
/// (`android:allowBackup="false"`). The server keeps the ledger.
Future<void> _keepFilesOutOfBackup() async {
  try {
    final folders = [
      await getApplicationSupportDirectory(),
      await getApplicationDocumentsDirectory(),
    ];
    await DeviceLock().excludeFromBackup([
      for (final folder in folders) folder.path,
    ]);
  } on Object {
    // Tried again at the next start.
  }
}
