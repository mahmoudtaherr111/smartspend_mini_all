import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/infrastructure/app_info_sheet.dart';
import 'package:smartspend_app/src/features/infrastructure/remote_config.dart';
import 'package:smartspend_app/src/l10n/app_localizations.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

void main() {
  Widget wrap(Widget child, {String? version}) {
    return ProviderScope(
      overrides: [
        installedVersionDisplayProvider.overrideWith((_) async => version),
      ],
      child: MaterialApp(
        theme: SmartSpendTheme.light(),
        locale: const Locale('ar'),
        supportedLocales: AppLocalizations.supportedLocales,
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        home: Scaffold(body: child),
      ),
    );
  }

  testWidgets('shows the installed package version and build number', (
    tester,
  ) async {
    await tester.pumpWidget(wrap(const AppInfoSheet(), version: '2.4.0+19'));
    await tester.pumpAndSettle();

    expect(find.text('الإصدار 2.4.0+19'), findsOneWidget);
    expect(find.text('الإصدار 1.0.0+1'), findsNothing);
  });

  testWidgets('omits the version line when the platform version is unknown', (
    tester,
  ) async {
    await tester.pumpWidget(wrap(const AppInfoSheet()));
    await tester.pumpAndSettle();

    expect(find.text('الإصدار 1.0.0+1'), findsNothing);
  });
}
