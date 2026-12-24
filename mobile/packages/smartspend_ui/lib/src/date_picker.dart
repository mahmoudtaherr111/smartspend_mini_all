import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';

import 'bottom_sheet.dart';
import 'buttons.dart';
import 'dates.dart';
import 'haptics.dart';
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

(int year, int month)? _parseMonthKey(String? raw) {
  if (raw == null) return null;
  final parts = raw.split('-');
  if (parts.length < 2) return null;
  final year = int.tryParse(parts[0]);
  final month = int.tryParse(parts[1]);
  if (year == null || month == null || month < 1 || month > 12) return null;
  return (year, month);
}

String _formatMonthKey(int year, int month) =>
    '${year.toString().padLeft(4, '0')}-${month.toString().padLeft(2, '0')}';

/// Opens a year-and-month picker sheet bounded to [minMonth]..[maxMonth] ("YYYY-MM").
/// Returns the chosen "YYYY-MM", an empty string when [clearLabel] is tapped, or null on dismiss.
Future<String?> showSmartSpendMonthPicker({
  required BuildContext context,
  required String selectedMonth,
  required String maxMonth,
  String? minMonth,
  required String title,
  String? clearLabel,
}) {
  final maxParsed =
      _parseMonthKey(maxMonth) ?? (DateTime.now().year, DateTime.now().month);
  final selectedParsed = _parseMonthKey(selectedMonth) ?? maxParsed;
  final minParsed =
      _parseMonthKey(minMonth) ?? (maxParsed.$1 - 10, maxParsed.$2);
  final minCandidate = _formatMonthKey(minParsed.$1, minParsed.$2);
  final maxKey = _formatMonthKey(maxParsed.$1, maxParsed.$2);
  final lower = minCandidate.compareTo(maxKey) <= 0 ? minParsed : maxParsed;

  return showSmartSpendSheet<String>(
    context: context,
    scrollable: true,
    builder: (sheetContext) => _MonthPickerSheet(
      title: title,
      clearLabel: clearLabel,
      initialYear: selectedParsed.$1.clamp(lower.$1, maxParsed.$1),
      selectedKey: _formatMonthKey(selectedParsed.$1, selectedParsed.$2),
      minKey: _formatMonthKey(lower.$1, lower.$2),
      maxKey: _formatMonthKey(maxParsed.$1, maxParsed.$2),
      minYear: lower.$1,
      maxYear: maxParsed.$1,
    ),
  );
}

class _MonthPickerSheet extends StatefulWidget {
  const _MonthPickerSheet({
    required this.title,
    required this.clearLabel,
    required this.initialYear,
    required this.selectedKey,
    required this.minKey,
    required this.maxKey,
    required this.minYear,
    required this.maxYear,
  });

  final String title;
  final String? clearLabel;
  final int initialYear;
  final String selectedKey;
  final String minKey;
  final String maxKey;
  final int minYear;
  final int maxYear;

  @override
  State<_MonthPickerSheet> createState() => _MonthPickerSheetState();
}

class _MonthPickerSheetState extends State<_MonthPickerSheet> {
  late int _year;

  @override
  void initState() {
    super.initState();
    _year = widget.initialYear;
  }

  @override
  Widget build(BuildContext context) {
    final words = DateWords.of(context);
    final years = [for (var y = widget.maxYear; y >= widget.minYear; y--) y];

    return Padding(
      padding: const EdgeInsets.only(bottom: SmartSpendSpacing.lg),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SheetHeader(
            title: widget.title,
            trailing: widget.clearLabel != null
                ? TextButton(
                    onPressed: () {
                      SmartSpendHaptics.selection();
                      Navigator.of(context).pop('');
                    },
                    child: Text(widget.clearLabel!),
                  )
                : null,
          ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(
              horizontal: SmartSpendSpacing.screen,
            ),
            child: Row(
              children: [
                for (var i = 0; i < years.length; i++) ...[
                  if (i > 0) const SizedBox(width: SmartSpendSpacing.xs),
                  ChoiceChip(
                    label: Text('${years[i]}'),
                    selected: years[i] == _year,
                    onSelected: (_) {
                      SmartSpendHaptics.selection();
                      setState(() => _year = years[i]);
                    },
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: SmartSpendSpacing.screen,
            ),
            child: GridView.count(
              crossAxisCount: 3,
              mainAxisSpacing: SmartSpendSpacing.sm,
              crossAxisSpacing: SmartSpendSpacing.sm,
              childAspectRatio: 2.1,
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              children: [
                for (var m = 1; m <= 12; m++)
                  () {
                    final key = _formatMonthKey(_year, m);
                    final enabled =
                        key.compareTo(widget.minKey) >= 0 &&
                        key.compareTo(widget.maxKey) <= 0;
                    final selected = key == widget.selectedKey;
                    final name = words.months[m - 1];
                    if (selected) {
                      return FilledButton(
                        onPressed: enabled
                            ? () {
                                SmartSpendHaptics.selection();
                                Navigator.of(context).pop(key);
                              }
                            : null,
                        child: Text(name, overflow: TextOverflow.ellipsis),
                      );
                    }
                    return OutlinedButton(
                      onPressed: enabled
                          ? () {
                              SmartSpendHaptics.selection();
                              Navigator.of(context).pop(key);
                            }
                          : null,
                      child: Text(name, overflow: TextOverflow.ellipsis),
                    );
                  }(),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
