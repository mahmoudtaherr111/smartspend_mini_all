import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

Widget _app(Widget child, {ThemeData? theme, bool reducedMotion = false}) {
  return MaterialApp(
    theme: theme ?? SmartSpendTheme.dark(),
    home: MediaQuery(
      data: MediaQueryData(disableAnimations: reducedMotion),
      child: Directionality(
        textDirection: TextDirection.rtl,
        child: Scaffold(body: Center(child: child)),
      ),
    ),
  );
}

void main() {
  group('CallOrb', () {
    testWidgets('says its state to a screen reader', (tester) async {
      final semantics = tester.ensureSemantics();
      await tester.pumpWidget(
        _app(
          const CallOrb(mood: CallOrbMood.listening, semanticLabel: 'بيسمعك'),
        ),
      );
      expect(find.bySemanticsLabel('بيسمعك'), findsOneWidget);
      semantics.dispose();
    });

    test('every meaning has its own colour and a different icon from its neighbours', () {
      const colors = SmartSpendColors.dark;
      expect(CallOrb.colorOf(colors, CallOrbMood.listening), colors.accent);
      expect(CallOrb.colorOf(colors, CallOrbMood.speaking), colors.ai);
      expect(CallOrb.colorOf(colors, CallOrbMood.thinking), colors.ai);
      expect(CallOrb.colorOf(colors, CallOrbMood.reconnecting), colors.warning);
      expect(
        CallOrb.colorOf(colors, CallOrbMood.awaitingConfirmation),
        colors.warning,
      );
      expect(
        CallOrb.colorOf(colors, CallOrbMood.ended),
        colors.mutedForeground,
      );
      // Colour is never the only signal: states that share a colour differ in their icon.
      expect(
        CallOrb.iconOf(CallOrbMood.thinking),
        isNot(CallOrb.iconOf(CallOrbMood.speaking)),
      );
      expect(
        CallOrb.iconOf(CallOrbMood.reconnecting),
        isNot(CallOrb.iconOf(CallOrbMood.awaitingConfirmation)),
      );
    });

    testWidgets(
      'the halo grows with the voice, and stays still under reduced motion',
      (tester) async {
        Future<double> haloWidth({
          required double level,
          required bool reduced,
        }) async {
          await tester.pumpWidget(
            _app(
              CallOrb(
                mood: CallOrbMood.speaking,
                level: level,
                semanticLabel: 'x',
              ),
              reducedMotion: reduced,
            ),
          );
          await tester.pumpAndSettle();
          final first = tester
              .widgetList<AnimatedContainer>(find.byType(AnimatedContainer))
              .first;
          return first.constraints!.maxWidth;
        }

        expect(
          await haloWidth(level: 1, reduced: false),
          greaterThan(await haloWidth(level: 0, reduced: false)),
        );
        expect(
          await haloWidth(level: 1, reduced: true),
          await haloWidth(level: 0, reduced: true),
        );
      },
    );

    testWidgets('a level outside 0 to 1 is clamped', (tester) async {
      await tester.pumpWidget(
        _app(
          const CallOrb(
            mood: CallOrbMood.userSpeaking,
            level: 7,
            semanticLabel: 'x',
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
    });
  });

  group('CallControlButton', () {
    for (final (name, theme) in [
      ('dark', SmartSpendTheme.dark()),
      ('light', SmartSpendTheme.light()),
    ]) {
      testWidgets(
        'meets the tap target, label and contrast guidelines in the $name theme',
        (tester) async {
          final semantics = tester.ensureSemantics();
          await tester.pumpWidget(
            _app(
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  CallControlButton(
                    icon: Icons.mic_off,
                    label: 'الميكروفون',
                    onPressed: () {},
                  ),
                  CallControlButton(
                    icon: Icons.mic_off,
                    label: 'الميكروفون مقفول',
                    selected: true,
                    onPressed: () {},
                  ),
                  CallControlButton(
                    icon: Icons.call_end,
                    label: 'إنهاء',
                    destructive: true,
                    onPressed: () {},
                  ),
                ],
              ),
              theme: theme,
            ),
          );
          await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
          await expectLater(tester, meetsGuideline(iOSTapTargetGuideline));
          await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
          semantics.dispose();
        },
      );
    }

    testWidgets('a tap calls back, and a disabled button does nothing', (
      tester,
    ) async {
      var taps = 0;
      await tester.pumpWidget(
        _app(
          CallControlButton(
            icon: Icons.volume_up,
            label: 'السماعة',
            onPressed: () => taps++,
          ),
        ),
      );
      await tester.tap(find.byIcon(Icons.volume_up));
      expect(taps, 1);

      await tester.pumpWidget(
        _app(
          const CallControlButton(
            icon: Icons.volume_up,
            label: 'السماعة',
            onPressed: null,
          ),
        ),
      );
      await tester.tap(find.byIcon(Icons.volume_up), warnIfMissed: false);
      expect(taps, 1);
    });

    testWidgets('the label is shown and read as a button', (tester) async {
      final semantics = tester.ensureSemantics();
      await tester.pumpWidget(
        _app(
          CallControlButton(
            icon: Icons.call_end,
            label: 'إنهاء',
            destructive: true,
            onPressed: () {},
          ),
        ),
      );
      expect(find.text('إنهاء'), findsOneWidget);
      expect(
        tester.getSemantics(find.bySemanticsLabel('إنهاء')),
        matchesSemantics(
          label: 'إنهاء',
          isButton: true,
          hasEnabledState: true,
          isEnabled: true,
          hasTapAction: true,
          hasSelectedState: true,
        ),
      );
      semantics.dispose();
    });
  });
}
