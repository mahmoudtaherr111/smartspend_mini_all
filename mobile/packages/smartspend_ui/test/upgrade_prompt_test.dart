import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

Widget _localizedApp({
  required ThemeData theme,
  required Widget home,
  Locale locale = const Locale('ar'),
}) => MaterialApp(
  theme: theme,
  locale: locale,
  supportedLocales: const [Locale('ar'), Locale('en')],
  localizationsDelegates: GlobalMaterialLocalizations.delegates,
  home: home,
);

void main() {
  Widget testFrame({
    required Widget child,
    Brightness brightness = Brightness.light,
  }) {
    return _localizedApp(
      theme: brightness == Brightness.dark
          ? SmartSpendTheme.dark()
          : SmartSpendTheme.light(),
      home: Scaffold(
        body: Builder(
          builder: (context) => Center(
            child: ElevatedButton(
              onPressed: () => showUpgradePromptSheet(
                context: context,
                reason: UpgradeLimitReason.voiceSeconds,
                priceText: '99 ج.م / شهرياً',
              ),
              child: const Text('Open'),
            ),
          ),
        ),
      ),
    );
  }

  testWidgets('renders upgrade prompt with specific reason and highlights', (
    tester,
  ) async {
    await tester.pumpWidget(testFrame(child: const SizedBox()));
    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(find.text('وقت أطول للتسجيل بالصوت مع برو'), findsOneWidget);
    expect(find.textContaining('خلّصت وقت التسجيل بالصوت'), findsOneWidget);
    expect(find.text('99 ج.م / شهرياً'), findsOneWidget);
    expect(find.text('اشترك في برو'), findsOneWidget);
    expect(find.text('بعدين'), findsOneWidget);
  });

  testWidgets(
    'lists what the server says Pro includes, and nothing of its own',
    (tester) async {
      addTearDown(() => SmartSpendUpgradePrompt.highlights = null);
      SmartSpendUpgradePrompt.highlights = (_, reason) async => [
        '${reason.name}: 30 دقيقة في الشهر',
      ];
      await tester.pumpWidget(testFrame(child: const SizedBox()));
      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();
      expect(find.text('voiceSeconds: 30 دقيقة في الشهر'), findsOneWidget);
      expect(find.byIcon(Icons.check_circle_rounded), findsOneWidget);
    },
  );

  for (final locale in const [Locale('ar'), Locale('en')]) {
    testWidgets('no reason promises "unlimited" (${locale.languageCode})', (
      tester,
    ) async {
      for (final reason in UpgradeLimitReason.values) {
        await tester.pumpWidget(
          _localizedApp(
            theme: SmartSpendTheme.light(),
            locale: locale,
            home: Scaffold(
              body: UpgradePromptSheet(key: ValueKey(reason), reason: reason),
            ),
          ),
        );
        await tester.pumpAndSettle();
        final words = tester
            .widgetList<Text>(find.byType(Text))
            .map((text) => text.data ?? '')
            .join(' ');
        expect(
          words.toLowerCase(),
          isNot(
            matches(
              RegExp(
                r'unlimited|without.*limit|no monthly|بلا حدود|غير محدود|لا نهائي|بدون.*قيود|بدون حد',
              ),
            ),
          ),
          reason: reason.name,
        );
      }
    });
  }

  testWidgets('dismissing via quiet button closes sheet and returns false', (
    tester,
  ) async {
    bool? outcome;
    await tester.pumpWidget(
      _localizedApp(
        theme: SmartSpendTheme.dark(),
        home: Scaffold(
          body: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () async {
                outcome = await showUpgradePromptSheet(
                  context: context,
                  reason: UpgradeLimitReason.receipts,
                );
              },
              child: const Text('Open'),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(find.text('صوّر فواتيرك مع برو'), findsOneWidget);

    await tester.tap(find.text('بعدين'));
    await tester.pumpAndSettle();

    expect(find.text('صوّر فواتيرك مع برو'), findsNothing);
    expect(outcome, false);
  });

  testWidgets('tapping upgrade button calls callback and returns true', (
    tester,
  ) async {
    bool called = false;
    bool? outcome;
    await tester.pumpWidget(
      _localizedApp(
        theme: SmartSpendTheme.light(),
        home: Scaffold(
          body: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () async {
                outcome = await showUpgradePromptSheet(
                  context: context,
                  reason: UpgradeLimitReason.goals,
                  onUpgrade: () => called = true,
                );
              },
              child: const Text('Open'),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(find.text('أهداف أكتر مع برو'), findsOneWidget);

    await tester.tap(find.text('اشترك في برو'));
    await tester.pumpAndSettle();

    expect(called, true);
    expect(outcome, true);
  });

  testWidgets('renders cleanly at 200% text scale without overflow', (
    tester,
  ) async {
    await tester.pumpWidget(
      _localizedApp(
        theme: SmartSpendTheme.dark(),
        home: MediaQuery(
          data: const MediaQueryData(
            size: Size(360, 640),
            textScaler: TextScaler.linear(2.0),
          ),
          child: Scaffold(
            body: Builder(
              builder: (context) => ElevatedButton(
                onPressed: () => showUpgradePromptSheet(
                  context: context,
                  reason: UpgradeLimitReason.dailyEntries,
                ),
                child: const Text('Open'),
              ),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(find.text('تسجيلات ذكية أكتر مع برو'), findsOneWidget);
    // Verify no render flex overflow was thrown
    expect(tester.takeException(), isNull);
  });

  testWidgets('omits price section when priceText is not provided', (
    tester,
  ) async {
    await tester.pumpWidget(
      _localizedApp(
        theme: SmartSpendTheme.dark(),
        home: Scaffold(
          body: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () => showUpgradePromptSheet(
                context: context,
                reason: UpgradeLimitReason.general,
              ),
              child: const Text('Open'),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(find.textContaining('99 ج.م'), findsNothing);
    expect(find.text('اشترك في سمارت سبند برو'), findsOneWidget);
  });

  testWidgets('uses English defaults and supports localized overrides', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: SmartSpendTheme.light(),
        locale: const Locale('en'),
        home: Scaffold(
          body: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () => showUpgradePromptSheet(
                context: context,
                reason: UpgradeLimitReason.export,
                upgradeLabel: 'See Pro plans',
                dismissLabel: 'Not now',
              ),
              child: const Text('Open'),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(find.text('The detailed report to print'), findsOneWidget);
    expect(find.text('See Pro plans'), findsOneWidget);
    expect(find.text('Not now'), findsOneWidget);
  });

  testWidgets(
    'invokes SmartSpendUpgradePrompt.defaultOnUpgrade with mounted caller context when onUpgrade is omitted',
    (tester) async {
      BuildContext? receivedContext;
      var wasMounted = false;
      SmartSpendUpgradePrompt.defaultOnUpgrade = (ctx) {
        receivedContext = ctx;
        wasMounted = ctx.mounted;
      };
      addTearDown(() => SmartSpendUpgradePrompt.defaultOnUpgrade = null);

      bool? outcome;
      await tester.pumpWidget(
        _localizedApp(
          theme: SmartSpendTheme.dark(),
          home: Scaffold(
            body: Builder(
              builder: (context) => ElevatedButton(
                onPressed: () async {
                  outcome = await showUpgradePromptSheet(
                    context: context,
                    reason: UpgradeLimitReason.aiTokens,
                  );
                },
                child: const Text('Open'),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('اشترك في برو'));
      await tester.pumpAndSettle();

      expect(outcome, isTrue);
      expect(receivedContext, isNotNull);
      expect(wasMounted, isTrue);
    },
  );
}
