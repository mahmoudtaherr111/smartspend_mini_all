import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/preferences.dart';

/// The Calendar's line «your financial month starts on day N» is an explanation, not news: it shows on the first
/// [paydayTipDays] different days the Calendar opens for a payday, then retires. Closing it, or opening the payday
/// setting from it, retires it at once. A new payday brings it back, because the month it explains has changed.
const paydayTipDays = 3;

final paydayTipProvider =
    NotifierProvider<PaydayTipController, PaydayTipRecord>(
      PaydayTipController.new,
    );

class PaydayTipController extends Notifier<PaydayTipRecord> {
  @override
  PaydayTipRecord build() => ref.read(initialPreferencesProvider).paydayTip;

  /// Whether the line shows today ([today] is `YYYY-MM-DD`) for [salaryDay]. The day it retires on keeps it.
  bool visibleFor(int salaryDay, String today) {
    final tip = state;
    if (tip.salaryDay != salaryDay) return true;
    if (tip.done) return false;
    return tip.daysShown < paydayTipDays || tip.lastShownDay == today;
  }

  /// Counts [today] once for [salaryDay].
  void shown(int salaryDay, String today) {
    final tip = state;
    if (tip.salaryDay != salaryDay) {
      _save(
        PaydayTipRecord(
          salaryDay: salaryDay,
          daysShown: 1,
          lastShownDay: today,
        ),
      );
    } else if (tip.lastShownDay != today && !tip.done) {
      _save(
        PaydayTipRecord(
          salaryDay: salaryDay,
          daysShown: tip.daysShown + 1,
          lastShownDay: today,
        ),
      );
    }
  }

  /// The person closed the line or opened the setting from it: it has done its work for [salaryDay].
  void retire(int salaryDay) {
    final tip = state;
    _save(
      PaydayTipRecord(
        salaryDay: salaryDay,
        daysShown: tip.salaryDay == salaryDay ? tip.daysShown : 0,
        lastShownDay: tip.salaryDay == salaryDay ? tip.lastShownDay : null,
        done: true,
      ),
    );
  }

  void _save(PaydayTipRecord tip) {
    state = tip;
    final store = ref.read(preferencesStoreProvider);
    unawaited(
      store
          .read()
          .then((saved) => store.write(saved.copyWith(paydayTip: tip)))
          .catchError((Object _) {}),
    );
  }
}
