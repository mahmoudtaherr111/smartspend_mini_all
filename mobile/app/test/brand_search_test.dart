// The add-commitment search finds a service however its name is typed, with the server's own name keys
// (docs/decisions/0074-one-brand-resolver.md). The keys and cases are shared with the server's test
// (api/lib/names/brand-names.test.ts), so the phone and the call read a name the same way.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/core/arabic_text.dart';
import 'package:smartspend_app/src/features/commitments/brand_search.dart';

Map<String, Object?> _fixture() =>
    (jsonDecode(File('test/fixtures/name_keys.json').readAsStringSync()) as Map)
        .cast<String, Object?>();

void main() {
  final fixture = _fixture();

  test('every spelling folds the same way as the server', () {
    for (final row in (fixture['fold']! as List).cast<Map<String, Object?>>()) {
      final text = row['text'] as String;
      expect(foldArabic(text), row['arabic'], reason: 'foldArabic($text)');
      expect(foldWords(text), row['words'], reason: 'foldWords($text)');
      final kept = row['keepAlefMaqsura'] as String?;
      if (kept != null) {
        expect(
          foldArabicLetters(text, keepAlefMaqsura: true),
          kept,
          reason: 'keepAlefMaqsura($text)',
        );
      }
    }
  });

  test('every spelling gives the same keys as the server', () {
    for (final row in (fixture['keys']! as List).cast<Map<String, Object?>>()) {
      final text = row['text'] as String;
      final words = foldName(text).split(' ').where((w) => w.isNotEmpty);
      expect(nameKeys(words.toList()), row['keys'], reason: text);
    }
  });

  test('the search finds the service it names and no other', () {
    for (final row
        in (fixture['search']! as List).cast<Map<String, Object?>>()) {
      final query = row['query'] as String;
      final names = (row['names'] as List).cast<String>();
      expect(
        searchNames(query, names),
        row['found'],
        reason: '$query in $names',
      );
    }
  });

  test('an empty query or generic words alone name nothing', () {
    expect(searchNames('', ['Netflix']), isFalse);
    expect(searchNames('اشتراك شهري', ['Netflix', 'نتفليكس']), isFalse);
  });
}
