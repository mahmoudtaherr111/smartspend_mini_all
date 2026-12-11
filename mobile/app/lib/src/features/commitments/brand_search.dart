/// Finds a catalog service in the picker's search however its name is typed:
/// «شات جي بي تي», «تشات جي بي تي», "chat gpt", «جي بي تي», "GPT" and "ChatGPT"
/// all find ChatGPT (docs/decisions/0074-one-brand-resolver.md).
///
/// This is the server's name key (`api/lib/names/name-key.ts` and
/// `api/lib/names/brand-names.ts`) in Dart, so the search box and the call
/// agree on what a name is: the consonants of its words written together, each
/// Arabic letter as its Latin sound, Egyptian ج as g. Both sides are held to
/// the same spellings in `mobile/app/test/fixtures/name_keys.json`
/// (`test/brand_search_test.dart` here, `api/lib/names/brand-names.test.ts` on
/// the server). It runs on the phone with no request and no model.
library;

const _arabicSounds = <String, String>{
  'ب': 'b',
  'ت': 't',
  'ث': 's',
  'ج': 'g',
  'ح': 'h',
  'خ': 'kh',
  'د': 'd',
  'ذ': 'z',
  'ر': 'r',
  'ز': 'z',
  'س': 's',
  'ش': 'sh',
  'ص': 's',
  'ض': 'd',
  'ط': 't',
  'ظ': 'z',
  'ع': '',
  'غ': 'gh',
  'ف': 'f',
  'ق': 'k',
  'ك': 'k',
  'ل': 'l',
  'م': 'm',
  'ن': 'n',
  'ه': 'h',
  'ة': '',
  'ء': '',
  'پ': 'b',
  'چ': 'g',
  'ڤ': 'f',
  'گ': 'g',
};
const _arabicVowels = {'ا', 'و', 'ي', 'ى', 'آ', 'أ', 'إ', 'ؤ', 'ئ'};
final _arabicLetter = RegExp('[؀-ۿ]');

/// Words that say what kind of payment it is, never which one («اشتراك», "plan"): left out of a name.
final _genericWords = {
  'اشتراك',
  'اشتراكات',
  'اشترك',
  'اشتركت',
  'باقه',
  'خطه',
  'قسط',
  'اقساط',
  'تقسيط',
  'فاتوره',
  'حساب',
  'شهري',
  'شهريه',
  'سنوي',
  'سنويه',
  'خدمه',
  'تطبيق',
  'ابلكيشن',
  'برنامج',
  'موقع',
  'التزام',
  'مصاريف',
  'دفع',
  'سداد',
  'subscription',
  'subscriptions',
  'subscr',
  'sub',
  'plan',
  'monthly',
  'yearly',
  'annual',
  'app',
  'membership',
  'bill',
  'egypt',
  'eg',
  'com',
  'credit',
};

String _normalizeArabic(String text) => text
    .replaceAll(RegExp('[ً-ٰٟ]'), '')
    .replaceAll(RegExp('[إأآٱ]'), 'ا')
    .replaceAll('ى', 'ي')
    .replaceAll('ة', 'ه')
    .replaceAll('ؤ', 'و')
    .replaceAll('ئ', 'ي')
    .trim();

/// Lower case, no diacritics or tatweel, Arabic letter forms unified, digits Western; words kept apart by spaces.
String foldName(String text) => _normalizeArabic(text)
    .toLowerCase()
    .replaceAll('ـ', '')
    .replaceAllMapped(
      RegExp('[٠-٩]'),
      (match) => String.fromCharCode(match[0]!.codeUnitAt(0) - 0x0660 + 0x30),
    )
    .replaceAll(RegExp(r'[^\p{L}\p{N}]+', unicode: true), ' ')
    .trim();

String _latinKey(String word) {
  final body = word
      .replaceAll('ph', 'f')
      .replaceAll('ck', 'k')
      .replaceAll('ch', 'sh')
      .replaceAll('th', 's')
      .replaceAll('q', 'k')
      .replaceAll('x', 'ks')
      .replaceAll(RegExp('c(?=[eiy])'), 's')
      .replaceAll('c', 'k')
      .replaceAll('j', 'g')
      .replaceAll('v', 'f')
      .replaceAll('p', 'b');
  return body
      .replaceAll(RegExp('(?!^)[wy]'), '')
      .replaceAll(RegExp('[aeiou]'), '');
}

String _arabicKey(String word) {
  final out = StringBuffer();
  final letters = word.runes.map(String.fromCharCode).toList();
  for (var index = 0; index < letters.length; index++) {
    final letter = letters[index];
    if (_arabicVowels.contains(letter)) {
      if (index == 0 && (letter == 'و' || letter == 'ي')) {
        out.write(letter == 'و' ? 'w' : 'y');
      }
      continue;
    }
    out.write(
      _arabicSounds[letter] ??
          (RegExp('[a-z0-9]').hasMatch(letter) ? letter : ''),
    );
  }
  return out.toString();
}

/// The consonant key of one word, or of words written together.
String nameKey(String word) {
  // Letters said once even when typed many times («شاااهد», "neeetflix"), before the letters become sounds.
  final once = foldName(word)
      .replaceAll(RegExp(r'\s+'), '')
      .replaceAllMapped(RegExp(r'(.)\1+', unicode: true), (match) => match[1]!);
  if (once.isEmpty) return '';
  return _arabicLetter.hasMatch(once) ? _arabicKey(once) : _latinKey(once);
}

/// The keys of a few folded words, as the server reads them (`keysOf` in `api/lib/names/brand-names.ts`).
List<String> nameKeys(List<String> words) {
  if (words.isEmpty) return const [];
  final arabic = words.map(_arabicLetter.hasMatch).toList();
  final oneScript =
      arabic.every((value) => value) || arabic.every((value) => !value);
  String key(List<String> list) =>
      oneScript ? nameKey(list.join()) : list.map(nameKey).join();
  final keys = <String>{key(words)};
  final bare = [
    for (final word in words)
      _arabicLetter.hasMatch(word) && word.runes.length >= 3
          ? word.replaceAll(RegExp(r'ه$'), '')
          : word,
  ];
  if (bare.join(' ') != words.join(' ')) keys.add(key(bare));
  keys.remove('');
  return keys.toList();
}

List<String> _nameWords(String text) =>
    foldName(text)
        .split(' ')
        .where((word) => word.isNotEmpty && !_genericWords.contains(word))
        .toList();

int _distance(String a, String b) {
  var previous = List<int>.generate(b.length + 1, (index) => index);
  for (var i = 1; i <= a.length; i++) {
    final current = List<int>.filled(b.length + 1, 0)..[0] = i;
    for (var j = 1; j <= b.length; j++) {
      final cost = a[i - 1] == b[j - 1] ? 0 : 1;
      current[j] = [
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost,
      ].reduce((x, y) => x < y ? x : y);
    }
    previous = current;
  }
  return previous[b.length];
}

/// Whether what was typed in the search box names a service with these names (its two names and aliases): the same
/// key, one typo on a long key, or the start of a name typed so far ("chat g", «شات ج»).
bool searchNames(String query, Iterable<String> names) {
  final words = _nameWords(query);
  if (words.isEmpty) return false;
  final typed = nameKeys(words);
  final typedFolded = words.join();
  for (final name in names) {
    final nameWords = _nameWords(name);
    if (nameWords.isEmpty) continue;
    if (nameWords.join() == typedFolded) return true;
    for (final key in nameKeys(nameWords)) {
      for (final said in typed) {
        if (key.length < 3 || said.length < 3) continue;
        if (key == said || key.startsWith(said)) return true;
        if (key.length >= 5 &&
            said.length >= 5 &&
            (key.length - said.length).abs() <= 1 &&
            _distance(key, said) <= 1) {
          return true;
        }
      }
    }
  }
  return false;
}
