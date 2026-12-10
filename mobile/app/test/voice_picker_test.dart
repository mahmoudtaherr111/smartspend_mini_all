// The choice of voice before a live call: which voice is chosen when the sheet opens, what a change does, how it
// looks and reads (an icon and a word for how a voice sounds, 48 dp targets, a label for the screen reader, both
// directions), and how the last choice is kept on the phone.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_models.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_picker_sheet.dart';
import 'package:smartspend_app/src/l10n/app_localizations.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

const _rayqa = VoiceChoice(
  id: 'ar-eg-csagent-1',
  label: 'صوت ست رايقة',
  gender: VoiceGender.female,
);
const _hadi = VoiceChoice(
  id: 'ar-eg-csagent-2',
  label: 'صوت ست هادي',
  gender: VoiceGender.female,
);
const _karim = VoiceChoice(
  id: 'ar-eg-csagent-3',
  label: 'صوت أستاذ كريم',
  gender: VoiceGender.male,
);
const _plain = VoiceChoice(id: 'ar-eg-plain', label: 'صوت سمارت');

/// A page with a button that opens the sheet and keeps what the sheet answered.
class _Host extends StatefulWidget {
  const _Host({required this.voices, required this.initialId});

  final List<VoiceChoice> voices;
  final String initialId;

  @override
  State<_Host> createState() => _HostState();
}

class _HostState extends State<_Host> {
  String? answer = 'not asked';

  @override
  Widget build(BuildContext context) => Scaffold(
    body: Center(
      child: TextButton(
        onPressed: () async {
          final picked = await VoicePickerSheet.show(
            context,
            voices: widget.voices,
            initialId: widget.initialId,
          );
          setState(() => answer = picked);
        },
        child: const Text('open'),
      ),
    ),
    bottomNavigationBar: Text(answer ?? 'closed'),
  );
}

Widget _app({
  required List<VoiceChoice> voices,
  required String initialId,
  Locale locale = const Locale('ar'),
  Brightness brightness = Brightness.dark,
  bool disableAnimations = false,
  double textScale = 1,
}) => MaterialApp(
  locale: locale,
  supportedLocales: AppLocalizations.supportedLocales,
  localizationsDelegates: AppLocalizations.localizationsDelegates,
  theme: brightness == Brightness.dark
      ? SmartSpendTheme.dark()
      : SmartSpendTheme.light(),
  builder: (context, child) => MediaQuery(
    data: MediaQuery.of(context).copyWith(
      disableAnimations: disableAnimations,
      textScaler: TextScaler.linear(textScale),
    ),
    child: child!,
  ),
  home: _Host(voices: voices, initialId: initialId),
);

Future<void> _open(WidgetTester tester) async {
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

/// The label of the voice shown as chosen: the row that has the filled check.
String _chosen(WidgetTester tester) {
  final row = find
      .ancestor(
        of: find.byIcon(Icons.check_circle_rounded),
        matching: find.byType(Row),
      )
      .first;
  return tester
      .widgetList<Text>(find.descendant(of: row, matching: find.byType(Text)))
      .first
      .data!;
}

void main() {
  group('which voice is chosen when the sheet opens', () {
    const offered = [_rayqa, _hadi, _karim];

    test('the one chosen last, while it is still offered', () {
      expect(
        preselectedVoice(
          offered,
          remembered: _karim.id,
          serverDefault: _hadi.id,
        ),
        _karim,
      );
    });

    test('else the default of the server', () {
      expect(
        preselectedVoice(offered, remembered: 'gone', serverDefault: _hadi.id),
        _hadi,
      );
      expect(preselectedVoice(offered, serverDefault: _hadi.id), _hadi);
    });

    test('else the first, and none when none is offered', () {
      expect(
        preselectedVoice(offered, remembered: 'gone', serverDefault: 'gone'),
        _rayqa,
      );
      expect(preselectedVoice(const []), isNull);
    });

    test(
      'the server describes a voice; an unknown gender reads as neutral',
      () {
        final eligibility = VoiceEligibility.fromJson({
          'available': true,
          'voices': [
            {'id': 'a', 'label': 'أ', 'gender': 'female'},
            {'id': 'b', 'label': 'ب', 'gender': 'male'},
            {'id': 'c', 'label': 'ج', 'gender': 'neutral'},
            {'id': 'd', 'label': 'د', 'gender': 'robot'},
            {'id': 'e', 'label': 'هـ'},
          ],
          'defaultVoice': 'b',
        });
        expect(eligibility.voices.map((voice) => voice.gender), [
          VoiceGender.female,
          VoiceGender.male,
          VoiceGender.neutral,
          VoiceGender.neutral,
          VoiceGender.neutral,
        ]);
        expect(eligibility.defaultVoice, 'b');
      },
    );
  });

  group('the voice kept on the phone', () {
    test('survives a write and a read, and no more than the id is kept', () {
      const saved = DevicePreferences(callVoice: 'ar-eg-csagent-3');
      final json = saved.toJson();
      expect(json['callVoice'], 'ar-eg-csagent-3');
      expect(DevicePreferences.fromJson(json).callVoice, 'ar-eg-csagent-3');
      expect(
        const DevicePreferences().toJson().containsKey('callVoice'),
        isFalse,
      );
    });

    test('a damaged value reads as none', () {
      for (final bad in <Object?>[42, '', 'x' * 65, null, <Object?>[]]) {
        expect(
          DevicePreferences.fromJson({'callVoice': bad}).callVoice,
          isNull,
        );
      }
    });

    test(
      'changing another choice keeps it, and the voice keeps the others',
      () {
        const prefs = DevicePreferences(callVoice: 'v');
        expect(prefs.copyWith(themeChoice: ThemeChoice.dark).callVoice, 'v');
        expect(
          prefs
              .copyWith(callVoice: 'w')
              .copyWith(language: AppLanguage.english)
              .themeChoice,
          ThemeChoice.system,
        );
      },
    );

    test('the file on the phone round-trips it', () async {
      final dir = await Directory.systemTemp.createTemp('voice_pref_');
      addTearDown(() => dir.delete(recursive: true));
      final store = FilePreferencesStore(() async => dir);
      expect((await store.read()).callVoice, isNull);
      await store.write(
        (await store.read()).copyWith(
          language: AppLanguage.english,
          callVoice: 'ar-eg-csagent-1',
        ),
      );
      final again = FilePreferencesStore(() async => dir);
      final read = await again.read();
      expect(read.callVoice, 'ar-eg-csagent-1');
      expect(read.language, AppLanguage.english);
    });
  });

  group('the sheet', () {
    testWidgets(
      'opens on the voice it is given, with an Arabic label and a cue for each',
      (tester) async {
        await tester.pumpWidget(
          _app(
            voices: const [_rayqa, _hadi, _karim, _plain],
            initialId: _hadi.id,
          ),
        );
        await _open(tester);

        expect(find.text('اختار صوت سمارت'), findsOneWidget);
        for (final voice in const [_rayqa, _hadi, _karim, _plain]) {
          expect(find.text(voice.label), findsOneWidget);
        }
        // A word and an icon for how each sounds; the colour of the row says only which is chosen.
        expect(find.text('صوت نسائي'), findsNWidgets(2));
        expect(find.text('صوت رجالي'), findsOneWidget);
        expect(find.text('صوت محايد'), findsOneWidget);
        expect(find.byIcon(Icons.female_rounded), findsNWidgets(2));
        expect(find.byIcon(Icons.male_rounded), findsOneWidget);
        expect(find.byIcon(Icons.record_voice_over_outlined), findsOneWidget);
        // One chosen, marked by a filled check where the others have an empty circle.
        expect(find.byIcon(Icons.check_circle_rounded), findsOneWidget);
        expect(
          find.byIcon(Icons.radio_button_unchecked_rounded),
          findsNWidgets(3),
        );
        expect(_chosen(tester), _hadi.label);
      },
    );

    testWidgets('a tap changes the voice, and the button answers it', (
      tester,
    ) async {
      await tester.pumpWidget(
        _app(voices: const [_rayqa, _hadi, _karim], initialId: _hadi.id),
      );
      await _open(tester);

      await tester.tap(find.text(_karim.label));
      await tester.pumpAndSettle();
      expect(_chosen(tester), _karim.label);
      expect(find.byIcon(Icons.check_circle_rounded), findsOneWidget);

      await tester.tap(find.text(_rayqa.label));
      await tester.pumpAndSettle();
      expect(_chosen(tester), _rayqa.label);

      await tester.tap(find.text('ابدأ المكالمة'));
      await tester.pumpAndSettle();
      expect(find.text('اختار صوت سمارت'), findsNothing);
      expect(find.text(_rayqa.id), findsOneWidget);
    });

    testWidgets('the button without a change answers the voice it opened on', (
      tester,
    ) async {
      await tester.pumpWidget(
        _app(voices: const [_rayqa, _hadi], initialId: _hadi.id),
      );
      await _open(tester);
      await tester.tap(find.text('ابدأ المكالمة'));
      await tester.pumpAndSettle();
      expect(find.text(_hadi.id), findsOneWidget);
    });

    testWidgets('closing it answers nothing', (tester) async {
      await tester.pumpWidget(
        _app(voices: const [_rayqa, _hadi], initialId: _hadi.id),
      );
      await _open(tester);
      await tester.tap(find.byTooltip('اقفل'));
      await tester.pumpAndSettle();
      expect(find.text('closed'), findsOneWidget);
    });

    testWidgets('reads right to left in Arabic and left to right in English', (
      tester,
    ) async {
      await tester.pumpWidget(
        _app(voices: const [_rayqa, _hadi], initialId: _hadi.id),
      );
      await _open(tester);
      expect(
        Directionality.of(tester.element(find.text(_hadi.label))),
        TextDirection.rtl,
      );
      // The cue and the check sit on opposite ends, the icon first in reading order.
      final iconX = tester
          .getCenter(find.byIcon(Icons.female_rounded).first)
          .dx;
      final textX = tester.getCenter(find.text(_hadi.label)).dx;
      final checkX = tester
          .getCenter(find.byIcon(Icons.check_circle_rounded))
          .dx;
      expect(iconX, greaterThan(textX));
      expect(checkX, lessThan(textX));

      await tester.pumpWidget(
        _app(
          voices: const [_rayqa, _hadi],
          initialId: _hadi.id,
          locale: const Locale('en'),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text("Choose Smart's voice"), findsOneWidget);
      expect(find.text('Female voice'), findsNWidgets(2));
      expect(find.text('Start the call'), findsOneWidget);
      expect(
        Directionality.of(tester.element(find.text(_hadi.label))),
        TextDirection.ltr,
      );
    });

    for (final brightness in Brightness.values) {
      testWidgets(
        'meets the touch and label guidelines in ${brightness.name}',
        (tester) async {
          final handle = tester.ensureSemantics();
          await tester.pumpWidget(
            _app(
              voices: const [_rayqa, _hadi, _karim, _plain],
              initialId: _hadi.id,
              brightness: brightness,
            ),
          );
          await _open(tester);
          await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
          await expectLater(tester, meetsGuideline(iOSTapTargetGuideline));
          await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
          await expectLater(tester, meetsGuideline(textContrastGuideline));
          handle.dispose();
        },
      );
    }

    testWidgets(
      'a screen reader hears the name and the cue, and which one is chosen',
      (tester) async {
        final handle = tester.ensureSemantics();
        await tester.pumpWidget(
          _app(voices: const [_rayqa, _hadi, _karim], initialId: _hadi.id),
        );
        await _open(tester);

        expect(find.bySemanticsLabel('صوت ست هادي، صوت نسائي'), findsOneWidget);
        expect(
          find.bySemanticsLabel('صوت أستاذ كريم، صوت رجالي'),
          findsOneWidget,
        );
        // The chosen one is a checked radio; the others are not.
        expect(
          tester.getSemantics(find.bySemanticsLabel('صوت ست هادي، صوت نسائي')),
          matchesSemantics(
            label: 'صوت ست هادي، صوت نسائي',
            hasCheckedState: true,
            isChecked: true,
            isInMutuallyExclusiveGroup: true,
            hasTapAction: true,
          ),
        );
        expect(
          tester.getSemantics(
            find.bySemanticsLabel('صوت أستاذ كريم، صوت رجالي'),
          ),
          matchesSemantics(
            label: 'صوت أستاذ كريم، صوت رجالي',
            hasCheckedState: true,
            isChecked: false,
            isInMutuallyExclusiveGroup: true,
            hasTapAction: true,
          ),
        );
        handle.dispose();
      },
    );

    testWidgets('with reduced motion the choice changes without animating', (
      tester,
    ) async {
      await tester.pumpWidget(
        _app(
          voices: const [_rayqa, _hadi],
          initialId: _hadi.id,
          disableAnimations: true,
        ),
      );
      await _open(tester);
      await tester.tap(find.text(_rayqa.label));
      // One frame, no waiting for an animation to end.
      await tester.pump();
      await tester.pump();
      expect(_chosen(tester), _rayqa.label);
      final material = tester.widget<Material>(
        find
            .ancestor(
              of: find.text(_rayqa.label),
              matching: find.byType(Material),
            )
            .first,
      );
      expect(material.animationDuration, Duration.zero);
    });

    testWidgets(
      'at twice the text size every voice stays whole and the sheet scrolls',
      (tester) async {
        tester.view.physicalSize = const Size(360 * 3, 640 * 3);
        tester.view.devicePixelRatio = 3;
        addTearDown(tester.view.reset);
        await tester.pumpWidget(
          _app(
            voices: const [_rayqa, _hadi, _karim, _plain],
            initialId: _hadi.id,
            textScale: 2,
          ),
        );
        await _open(tester);
        expect(tester.takeException(), isNull);
        expect(find.text(_karim.label), findsOneWidget);
      },
    );
  });
}
