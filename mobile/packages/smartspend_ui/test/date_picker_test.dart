import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

Future<DateTime?> _open(WidgetTester tester, TargetPlatform platform) async {
  DateTime? result;
  var closed = false;
  await tester.pumpWidget(
    MaterialApp(
      theme: SmartSpendTheme.light().copyWith(platform: platform),
      home: Builder(
        builder: (context) => Scaffold(
          body: TextButton(
            onPressed: () async {
              result = await showSmartSpendDatePicker(
                context: context,
                // Outside the range: kept inside it.
                initialDate: DateTime(2030, 1, 1),
                firstDate: DateTime(2026, 1, 1),
                lastDate: DateTime(2026, 10, 19, 15),
                doneLabel: 'تم',
              );
              closed = true;
            },
            child: const Text('open'),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
  if (platform == TargetPlatform.iOS) {
    expect(find.byType(CupertinoDatePicker), findsOneWidget);
    expect(find.byType(DatePickerDialog), findsNothing);
    await tester.tap(find.text('تم'));
  } else {
    expect(find.byType(DatePickerDialog), findsOneWidget);
    await tester.tap(find.text('OK'));
  }
  await tester.pumpAndSettle();
  expect(closed, isTrue);
  return result;
}

void main() {
  testWidgets(
    'an iPhone gets the wheel in a sheet, and the day comes back at midnight',
    (tester) async {
      expect(await _open(tester, TargetPlatform.iOS), DateTime(2026, 10, 19));
    },
  );

  testWidgets('Android gets the calendar dialog', (tester) async {
    expect(await _open(tester, TargetPlatform.android), DateTime(2026, 10, 19));
  });
}
