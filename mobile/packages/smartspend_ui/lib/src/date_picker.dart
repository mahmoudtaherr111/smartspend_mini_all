import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';

import 'bottom_sheet.dart';
import 'buttons.dart';
import 'tokens.dart';

/// Asks for a day the way the phone itself does: the iPhone's wheel in a sheet on iOS, the calendar dialog on
/// Android. Returns the day at midnight, or null when the person closes it without choosing. [initialDate] is kept
/// inside [firstDate]..[lastDate]. [doneLabel] is the app's own word for "done" (the kit has no strings).
Future<DateTime?> showSmartSpendDatePicker({
  required BuildContext context,
  required DateTime initialDate,
  required DateTime firstDate,
  required DateTime lastDate,
  required String doneLabel,
}) async {
  DateTime day(DateTime value) => DateTime(value.year, value.month, value.day);
  final first = day(firstDate);
  final last = day(lastDate).isBefore(first) ? first : day(lastDate);
  var initial = day(initialDate);
  if (initial.isBefore(first)) initial = first;
  if (initial.isAfter(last)) initial = last;

  if (Theme.of(context).platform != TargetPlatform.iOS) {
    return showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: first,
      lastDate: last,
    );
  }

  var picked = initial;
  final done = await showSmartSpendSheet<bool>(
    context: context,
    builder: (sheetContext) => Padding(
      padding: const EdgeInsets.fromLTRB(
        SmartSpendSpacing.screen,
        0,
        SmartSpendSpacing.screen,
        SmartSpendSpacing.lg,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SizedBox(
            height: 216,
            child: CupertinoDatePicker(
              mode: CupertinoDatePickerMode.date,
              initialDateTime: initial,
              minimumDate: first,
              maximumDate: last,
              onDateTimeChanged: (value) => picked = day(value),
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          SmartSpendButton(
            label: doneLabel,
            onPressed: () => Navigator.of(sheetContext).pop(true),
          ),
        ],
      ),
    ),
  );
  return done == true ? picked : null;
}
