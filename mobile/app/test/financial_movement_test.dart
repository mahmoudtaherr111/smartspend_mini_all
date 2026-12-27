import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ledger/category_style.dart';
import 'package:smartspend_app/src/features/ledger/ledger_models.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import 'support/test_app.dart';

void main() {
  LedgerEntry read(String? kind, String? movement) => LedgerEntry.fromJson(
    sampleLedgerEntry(
      id: 1,
      amount: '100.00',
      type: 'income',
      category: 'تحويل',
      date: '2026-10-20T10:00:00Z',
      movementKind: kind,
      movement: movement,
    ),
  );

  test(
    'keeps the financial meaning through offline serialization and editing',
    () {
      final own = read('own_transfer', 'in');
      expect(own.excludedFromTotals, isTrue);
      expect(own.displayType, 'transfer');
      expect(entryKind(own), AmountKind.neutral);
      expect(LedgerEntry.fromJson(own.toJson()).displayType, 'transfer');
      final loan = read('loan', 'in');
      expect(loan.excludedFromTotals, isFalse);
      expect(entryKind(loan), AmountKind.income);
    },
  );

  test('does not trust a kind it does not know or one without a direction', () {
    for (final (kind, movement) in [
      ('own_transfer', null),
      ('own_transfer', 'wrong'),
      ('invented', 'in'),
      (null, 'in'),
    ]) {
      expect(read(kind, movement).excludedFromTotals, isFalse);
    }
    expect(read(null, 'out').incoming, isFalse);
    expect(read(null, null).incoming, isTrue);
  });
}
