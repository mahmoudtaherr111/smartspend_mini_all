import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/features/calendar/payday_tip.dart';

void main() {
  ProviderContainer containerWith(MemoryPreferencesStore store) {
    final container = ProviderContainer(
      overrides: [
        preferencesStoreProvider.overrideWithValue(store),
        initialPreferencesProvider.overrideWithValue(store.preferences),
      ],
    );
    addTearDown(container.dispose);
    return container;
  }

  test('the payday line shows on three different days, then retires', () async {
    final store = MemoryPreferencesStore();
    final tip = containerWith(store).read(paydayTipProvider.notifier);

    for (final day in [
      '2026-12-01',
      '2026-12-01',
      '2026-12-04',
      '2026-12-09',
    ]) {
      expect(tip.visibleFor(6, day), isTrue, reason: day);
      tip.shown(6, day);
    }
    // The third day keeps it until the day ends; the next day it is gone.
    expect(tip.visibleFor(6, '2026-12-09'), isTrue);
    expect(tip.visibleFor(6, '2026-12-10'), isFalse);

    await pumpEventQueue();
    expect(store.preferences.paydayTip.daysShown, 3);
    expect(store.preferences.paydayTip.salaryDay, 6);
  });

  test(
    'closing it retires it at once, and a new payday brings it back',
    () async {
      final store = MemoryPreferencesStore();
      final tip = containerWith(store).read(paydayTipProvider.notifier);

      tip.shown(6, '2026-12-01');
      tip.retire(6);
      expect(tip.visibleFor(6, '2026-12-01'), isFalse);

      // The person moved their payday: the month the line explains changed.
      expect(tip.visibleFor(25, '2026-12-02'), isTrue);
      tip.shown(25, '2026-12-02');
      expect(tip.visibleFor(25, '2026-12-03'), isTrue);
    },
  );

  test('what the phone kept is read back after the app restarts', () async {
    final store = MemoryPreferencesStore();
    final tip = containerWith(store).read(paydayTipProvider.notifier);
    tip.shown(6, '2026-12-01');
    tip.retire(6);
    await pumpEventQueue();

    final reread = DevicePreferences.fromJson(store.preferences.toJson());
    final again = containerWith(MemoryPreferencesStore(reread))
        .read(paydayTipProvider.notifier);
    expect(again.visibleFor(6, '2026-12-20'), isFalse);
  });
}
