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
import 'core/crash_reporter.dart';
import 'core/preferences.dart';
import 'core/providers.dart';
import 'routing/app_router.dart';

/// Starts the app: reads this build's configuration and the phone's preferences (the interface language must be
/// known before the first frame), then runs [SmartSpendApp] inside Riverpod.
Future<void> bootstrap() async {
  WidgetsFlutterBinding.ensureInitialized();
  final version = await PackageInfo.fromPlatform()
      .then((info) => info.version)
      .catchError((Object _) => '');
  final config = AppConfig.fromEnvironment(appVersion: version);
  final preferences = await FilePreferencesStore().read();
  final container = ProviderContainer(
    overrides: [
      appConfigProvider.overrideWithValue(config),
      initialPreferencesProvider.overrideWithValue(preferences),
    ],
  );
  crashReporterFor(container, appVersion: version).listen();
  runApp(
    UncontrolledProviderScope(
      container: container,
      child: const SmartSpendApp(),
    ),
  );
  unawaited(_keepFilesOutOfBackup());
}

/// The app's crash reports, sent through the same client as every other call.
CrashReporter crashReporterFor(
  ProviderContainer container, {
  required String appVersion,
}) => CrashReporter(
  send: (report) => container
      .read(trpcClientProvider)
      .mutate(Procedures.clientReport.crash, input: report),
  appVersion: appVersion,
  platform: Platform.isIOS ? 'ios' : 'android',
  screen: () => container
      .read(routerProvider)
      .routerDelegate
      .currentConfiguration
      .fullPath,
);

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
