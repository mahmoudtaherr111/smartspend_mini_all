import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

void main() {
  test('every purpose category of contracts/taxonomy.ts has its own icon and colour', () {
    // The statistics and reports group spending by these names; an unknown one falls back to the muted grey,
    // which made groceries and eating out the same colour in the stats tab's proportion bar.
    final taxonomy = File('../../../contracts/taxonomy.ts').readAsStringSync();
    final names = RegExp(r'nameAr: "([^"]+)", nameEn: "[^"]*", icon:')
        .allMatches(taxonomy)
        .map((match) => match.group(1)!)
        .toList();
    expect(names, hasLength(greaterThan(20)));
    final missing = [
      for (final name in names)
        if (!knownCategoryStyles.containsKey(name)) name,
    ];
    expect(missing, isEmpty);
    expect(categoryStyleIcon('بقالة وتموين'), isNot(neutralCategoryIcon));
  });
}
