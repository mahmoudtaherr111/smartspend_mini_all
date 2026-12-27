// Every text a person reads lives in the translation files (mobile rule 6). Arabic written in a screen breaks the
// English interface, so a new one fails here.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// Files where Arabic is data the server or the matching rules need, not interface text, with why.
const _allowed = {
  // Single Arabic letter and digit folding table shared with contracts/arabic-text.ts (decision 0103).
  'core/arabic_text.dart',
  // The taxonomy's own names, shared with the server; screens write them with category_names.dart (decision 0088).
  'features/ledger/category_style.dart',
  // Words the sentence rules match.
  'features/ledger/offline/offline_rules.dart',
  // Letter folding for phrases and search, and phrases the server compares.
  'features/ai/ai_models.dart',
  // Letter folding and the letter names behind commitment search, the same keys the server builds (decision 0074).
  'features/commitments/brand_search.dart',
  // Prompts sent to the assistant in the language it reads.
  'features/ai/ai_api.dart',
  // Sent to the server as the business description.
  'features/business/business_api.dart',
  // Legal pages wait for a lawyer's reviewed text; they are not to be translated by a model.
  'features/infrastructure/terms_screen.dart',
  'features/infrastructure/data_stored_screen.dart',
  // iOS's own words in the iPhone's language, as Apple writes them: not the app's text (decision 0069).
  'features/capture/ios_ui_labels.dart',
};

/// Single values that are data wherever they appear: what the server and the matching rules read.
const _dataWords = {
  // The words the ready-made iPhone shortcuts look for (decision 0069): the server's data, matched as given.
  'جم',
  'جنيه',
  'ج.م',
  // The phrase the server compares before deleting an account.
  'احذف حسابي',
  // The stored title of the budget of all spending; screens show it with budgetTitle.
  'الميزانية العامة',
  'عام',
  'الكل',
  'أكل وشرب',
  'مرتب',
  'تحويل',
  'متنوعات',
  'غير مصنف',
  'السبت',
  'الأحد',
  'الإثنين',
  'الثلاثاء',
  'الأربعاء',
  'الخميس',
  'الجمعة',
  'أ',
  'إ',
  'آ',
  'ا',
  'ؤ',
  'و',
  'ئ',
  'ي',
  'ى',
  'ة',
  'ه',
  'ـ',
  '٠',
  '١',
  '٢',
  '٣',
  '٤',
  '٥',
  '٦',
  '٧',
  '٨',
  '٩',
  '، ',
  '؟',
};

void main() {
  test('screens hold no Arabic text outside the translation files', () {
    final arabic = RegExp('[؀-ۿ]');
    final literal = RegExp(r"""'((?:[^'\\\n]|\\.)*)'""");
    final found = <String>[];
    for (final file in Directory(
      'lib/src',
    ).listSync(recursive: true).whereType<File>()) {
      final path = file.path.replaceAll(r'\', '/').replaceFirst('lib/src/', '');
      if (!path.endsWith('.dart') ||
          path.startsWith('l10n/') ||
          _allowed.contains(path)) {
        continue;
      }
      final lines = file.readAsLinesSync();
      for (var i = 0; i < lines.length; i++) {
        if (lines[i].trimLeft().startsWith('//')) continue;
        for (final match in literal.allMatches(lines[i])) {
          final text = match.group(1)!;
          // A digit class in a pattern or an unknown name's placeholder is no text.
          if (arabic.hasMatch(text) &&
              !text.contains('٠-٩') &&
              !text.contains('أإآ') &&
              !_dataWords.contains(text)) {
            found.add('$path:${i + 1}: $text');
          }
        }
      }
    }
    expect(found, isEmpty);
  });
}
