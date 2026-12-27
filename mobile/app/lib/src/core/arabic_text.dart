/// The one way a text is folded before it is compared in the Flutter app.
///
/// This is the Dart twin of `contracts/arabic-text.ts`: whatever saves a word
/// on the server and whatever looks for it on the phone must fold it alike.
/// Both sides are held to `mobile/app/test/fixtures/name_keys.json`.
/// A folded text is for comparing, never for showing or keeping.
library;

const _arabicLetterForms = <String, String>{
  'أ': 'ا',
  'إ': 'ا',
  'آ': 'ا',
  'ٱ': 'ا',
  'ى': 'ي',
  'ئ': 'ي',
  'ة': 'ه',
  'ؤ': 'و',
};

final _marks = RegExp(r'[\u064B-\u065F\u0670]');
final _foldableLetters = RegExp('[أإآٱىئةؤ]');
final _arabicOrPersianDigits = RegExp('[٠-٩۰-۹]');
final _nonWord = RegExp(r'[^\p{L}\p{N}]+', unicode: true);

/// Harakat dropped and every form of a letter as one letter. Nothing else
/// changes: case, spaces, the tatweel and digits stay. [keepAlefMaqsura] leaves
/// «ى» alone where it tells two words apart («منى» the name, «مني» "from me").
String foldArabicLetters(String text, {bool keepAlefMaqsura = false}) =>
    text.replaceAll(_marks, '').replaceAllMapped(_foldableLetters, (match) {
      final letter = match[0]!;
      return letter == 'ى' && keepAlefMaqsura
          ? letter
          : _arabicLetterForms[letter]!;
    });

/// Western digits for Arabic-Indic (٠-٩) and Persian (۰-۹) ones. One character
/// for one, so positions stay.
String westernDigits(String text) => text.replaceAllMapped(
  _arabicOrPersianDigits,
  (match) => String.fromCharCode(0x30 + (match[0]!.codeUnitAt(0) & 0xf)),
);

/// A whole text for comparing: lower case, one form of each letter, no harakat
/// or tatweel, Western digits.
String foldArabic(String text) =>
    westernDigits(foldArabicLetters(text.toLowerCase())).replaceAll('ـ', '');

/// The words of a name or a sentence alone: [foldArabic] with everything but
/// letters and digits as one space.
String foldWords(String text) =>
    foldArabic(text).replaceAll(_nonWord, ' ').trim();
