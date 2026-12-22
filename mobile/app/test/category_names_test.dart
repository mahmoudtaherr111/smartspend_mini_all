// The interface language decides how a category is written, never what is stored or sent (decision 0088).
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/features/ledger/category_names.dart';
import 'package:smartspend_app/src/features/ledger/category_style.dart';

import 'support/sample_money.dart';
import 'support/sample_month.dart';
import 'support/test_app.dart';

final _arabic = RegExp('[\u0600-\u06FF]');

void main() {
  test('every category the app knows has an English name', () {
    for (final item in categoryTaxonomy) {
      expect(categoryName(item.name, arabic: false), isNot(contains(_arabic)));
      for (final sub in item.subcategories) {
        expect(
          subCategoryName(item.name, sub, arabic: false),
          isNot(contains(_arabic)),
          reason: '${item.name} / $sub',
        );
      }
    }
  });

  test(
    'a known category follows the language, a personal one keeps its word',
    () {
      expect(filingName('مواصلات', 'عام', arabic: false), 'Transport');
      expect(filingName('مواصلات', 'عام', arabic: true), 'مواصلات');
      expect(categoryName('رحلة دهب', arabic: false), 'رحلة دهب');
      expect(subCategoryName('رحلة دهب', 'غوص', arabic: false), 'غوص');
    },
  );

  test('search finds a category by its name in either language', () {
    expect(filingMatches('أكل وشرب', null, 'food'), isTrue);
    expect(filingMatches('أكل وشرب', null, 'اكل'), isTrue);
    expect(filingMatches('أكل وشرب', null, 'transport'), isFalse);
  });

  test('a budget named after its category is stored in Arabic', () {
    const names = ['أكل وشرب', 'تسوق'];
    expect(budgetTitle('أكل وشرب', arabic: false), 'Food & Drinks');
    expect(storedBudgetTitle('Food & Drinks', names), 'أكل وشرب');
    expect(
      storedBudgetTitle('Overall budget', names),
      storedOverallBudgetTitle,
    );
    expect(storedBudgetTitle('Dahab trip', names), 'Dahab trip');
  });

  testWidgets('no known category is written in Arabic on an English screen', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1170, 2532);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
    answerSampleMonth(api);
    answerSampleMoney(api);
    final app = TestApp(token: 'session-token', api: api);
    app.preferences.preferences = const DevicePreferences(
      language: AppLanguage.english,
    );
    await app.pump(tester);

    final known = {
      ...categoryNamesEn.keys,
      for (final subs in subCategoryNamesEn.values) ...subs.keys,
    };
    void check(String where) {
      for (final text in tester.widgetList<Text>(find.byType(Text))) {
        final shown = (text.data ?? '')
            .replaceAll(RegExp('[\u2066-\u2069\u200e\u200f]'), '')
            .split(RegExp(r'\s*[·:›,/]\s*'))
            .map((part) => part.trim());
        expect(shown.where(known.contains), isEmpty, reason: where);
      }
    }

    for (final tab in ['Record', 'Stats', 'AI Center', 'Calendar', 'More']) {
      await tester.tap(find.text(tab).last);
      await tester.pumpAndSettle();
      check(tab);
      for (var i = 0; i < 8; i++) {
        await tester.drag(
          find.byType(Scrollable).first,
          const Offset(0, -500),
          warnIfMissed: false,
        );
        await tester.pumpAndSettle();
        check(tab);
      }
    }
  });
}
