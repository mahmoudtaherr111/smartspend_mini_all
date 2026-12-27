/**
 * The one way a text is folded before it is compared, for the server, the console and the shared contracts. People type
 * «مؤمن» or «مومن», «فاطمة» or «فاطمه», «٥٠» or "50" and mean one thing; whatever saves a word and whatever looks for it
 * must fold it alike, or it is saved and never found. The app's twin is `mobile/app/lib/src/core/arabic_text.dart`; both
 * are held to `mobile/app/test/fixtures/name_keys.json`. A folded text is for comparing, never for showing or keeping.
 * `tests/arabic-text-one-folding.test.ts` refuses another copy of these letters or digits.
 */

/** The letters written in place of one another, each with the one that stands for it. */
export const ARABIC_LETTER_FORMS: ReadonlyArray<readonly [string, string]> = [
  ["أ", "ا"], ["إ", "ا"], ["آ", "ا"], ["ٱ", "ا"], ["ى", "ي"], ["ئ", "ي"], ["ة", "ه"], ["ؤ", "و"],
];
const FORMS = new Map(ARABIC_LETTER_FORMS);

/** Harakat, a hamza or madda typed as a mark of its own, and the small alef. */
const MARKS = /[\u064B-\u065F\u0670]/g;

/**
 * Harakat dropped and every form of a letter as one letter. Nothing else changes: case, spaces, the tatweel and digits
 * stay. `keepAlefMaqsura` leaves «ى» alone where it tells two words apart («منى» the name, «مني» "from me").
 */
export function foldArabicLetters(text: string, options: { keepAlefMaqsura?: boolean } = {}): string {
  return text.replace(MARKS, "").replace(/[أإآٱىئةؤ]/g, (letter) =>
    letter === "ى" && options.keepAlefMaqsura ? letter : FORMS.get(letter)!);
}

/** Western digits for Arabic-Indic (٠-٩) and Persian (۰-۹) ones. One character for one, so positions stay. */
export function westernDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 0xf));
}

/** A whole text for comparing: lower case, one form of each letter, no harakat or tatweel, Western digits. */
export function foldArabic(text: string): string {
  return westernDigits(foldArabicLetters(text.toLowerCase())).replace(/ـ/g, "");
}

/** The words of a name or a sentence alone: `foldArabic` with everything but letters and digits as one space. */
export function foldWords(text: string): string {
  return foldArabic(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** A pattern source that finds `text` in unfolded writing, whichever form of a letter was typed. */
export function anyArabicSpelling(text: string): string {
  const forms = new Map<string, string>();
  for (const [form, letter] of ARABIC_LETTER_FORMS) forms.set(letter, (forms.get(letter) ?? letter) + form);
  return [...foldArabicLetters(text)]
    .map((letter) => (forms.has(letter) ? `[${forms.get(letter)}]` : letter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
}
