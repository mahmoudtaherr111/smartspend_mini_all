/**
 * One spelling-proof key for a name, whatever script and however it is typed (decision 0065). People write a service
 * the way they say it: «شاهد», «شاهيد», «شاااهد», "shahid", "shahed", «نتفليكس», «نتفلكس», "netflx". A hand-made list
 * of every spelling never ends, and asking a model costs on every sentence. The key keeps what survives every
 * spelling, the consonants: each Arabic letter becomes its Latin sound class, vowels and long-vowel letters are
 * dropped, Egyptian ج is g, x is ks, p is b, ph is f, repeated letters count once. «شاهد» and "shahed" are both
 * `shhd`; «نتفليكس» and "netflix" are both `ntflks`.
 *
 * Matching (`sameName`) compares keys: equal keys are the same name; one edit apart is the same name only when the
 * key is long enough that a typo cannot make it another word (five letters or more). Short keys must be equal, and
 * a key under three letters ("WE") only matches the very same word. Words that are also everyday Arabic words
 * («شاهد» "watched", «كريم» a man's name, «طلبات» "orders") are `ordinaryWord`: callers ask for a cue before trusting
 * them in Arabic text.
 *
 * Pure and small: it runs on every sentence and every bank message without a model.
 */
import { levenshtein } from "../fuzzy-match";
import { normalizeArabic } from "../unified-normalizer";

const ARABIC: Record<string, string> = {
  "ب": "b", "ت": "t", "ث": "s", "ج": "g", "ح": "h", "خ": "kh", "د": "d", "ذ": "z", "ر": "r", "ز": "z", "س": "s",
  "ش": "sh", "ص": "s", "ض": "d", "ط": "t", "ظ": "z", "ع": "", "غ": "gh", "ف": "f", "ق": "k", "ك": "k", "ل": "l",
  "م": "m", "ن": "n", "ه": "h", "ة": "", "ء": "", "پ": "b", "چ": "g", "ڤ": "f", "گ": "g",
};
const ARABIC_VOWELS = new Set(["ا", "و", "ي", "ى", "آ", "أ", "إ", "ؤ", "ئ"]);

/** Lower case, no diacritics or tatweel, Arabic letter forms unified, digits Western; words kept apart by spaces. */
export function foldName(text: string): string {
  return normalizeArabic(String(text ?? ""))
    .toLowerCase()
    .replace(/ـ/g, "")
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function latinKey(word: string): string {
  const body = word
    .replace(/ph/g, "f").replace(/ck/g, "k").replace(/ch/g, "sh").replace(/th/g, "s").replace(/q/g, "k").replace(/x/g, "ks")
    .replace(/c(?=[eiy])/g, "s").replace(/c/g, "k").replace(/j/g, "g").replace(/v/g, "f").replace(/p/g, "b").replace(/z/g, "z");
  // The first letter's vowel is part of the name's shape only when it is a consonant-like w or y.
  return body.replace(/(?!^)[wy]/g, "").replace(/[aeiou]/g, "");
}

function arabicKey(word: string): string {
  let out = "";
  [...word].forEach((letter, index) => {
    if (ARABIC_VOWELS.has(letter)) {
      // A word-initial و or ي is a consonant ("وي", "ياهو"); elsewhere these letters are long vowels.
      if (index === 0 && (letter === "و" || letter === "ي")) out += letter === "و" ? "w" : "y";
      return;
    }
    out += ARABIC[letter] ?? (/[a-z0-9]/.test(letter) ? letter : "");
  });
  return out;
}

/** The consonant key of one word (`foldName` first). Digits stay: "365", "ps5". */
export function nameKey(word: string): string {
  // Letters said once even when typed many times: «شاااهد», "neeetflix". Done before the letters become sounds, so
  // «شه» (sh, h) stays two sounds.
  const folded = foldName(word).replace(/\s+/g, "").replace(/(.)\1+/gu, "$1");
  if (!folded) return "";
  return /[؀-ۿ]/.test(folded) ? arabicKey(folded) : latinKey(folded);
}

/** Franco-Arabic digits as the sounds they stand for: 2 ء, 3 ع (both silent in a key), 5 خ, 6 ط, 7 ح, 8 غ, 9 ص. */
const FRANCO: Record<string, string> = { "2": "", "3": "", "5": "kh", "6": "t", "7": "h", "8": "gh", "9": "s" };

/**
 * The key of a person's name word, reading a word typed in Franco-Arabic by its digits' sounds: «a7med» is `hmd` like
 * «أحمد», «mo7amed» is `mhmd` like «محمد», «3ali» is `l` like «علي». Only for people: a brand keeps its digits ("ps5").
 */
export function personNameKey(word: string): string {
  const folded = foldName(word).replace(/\s+/g, "");
  return nameKey(/[a-z]/.test(folded) ? folded.replace(/[2356789]/g, (digit) => FRANCO[digit]) : folded);
}

/**
 * Every word of `name` sounds like a word of `text` written in the other script: «طه» in "salaft ta7a 200", "Ahmed" in
 * «سلفت أحمد». A model that writes a typed name in its own script still names a person the user said.
 */
export function nameSaidInOtherScript(name: string, text: string): boolean {
  const latin = (word: string) => /[a-z]/.test(word);
  const wanted = foldName(name).split(" ").filter(Boolean);
  const words = foldName(text).split(" ").filter(Boolean);
  if (!wanted.length) return false;
  return wanted.every((part) => {
    const key = personNameKey(part);
    return Boolean(key) && words.some((word) => latin(word) !== latin(part) && personNameKey(word) === key);
  });
}

/** Two words are one name: the same key, or one typo apart on a key long enough to be unambiguous. */
export function sameName(a: string, b: string): boolean {
  const keyA = nameKey(a);
  const keyB = nameKey(b);
  if (!keyA || !keyB) return false;
  // A two-sound key («فاليو», "valu") is a name only on words long enough to be one; under that, the same word.
  if (keyA.length < 3 || keyB.length < 3) {
    return foldName(a) === foldName(b) || (keyA === keyB && keyA.length === 2 && Math.min(foldName(a).length, foldName(b).length) >= 4);
  }
  if (keyA === keyB) return true;
  return Math.min(keyA.length, keyB.length) >= 5 && Math.abs(keyA.length - keyB.length) <= 1 && levenshtein(keyA, keyB) <= 1;
}

/** Every word of `name` appears in `text` as the same name (the order and other words do not matter). */
export function nameIn(name: string, text: string, ignore: ReadonlySet<string> = new Set()): boolean {
  const wanted = foldName(name).split(" ").filter((word) => word && !ignore.has(word));
  if (!wanted.length) return false;
  const words = foldName(text).split(" ").filter(Boolean);
  // A word fused with «و» «ب» «ل» «ف» in front is read both ways: «لشاهد», «ونتفليكس».
  const readings = [...words, ...words.filter((word) => word.length >= 4 && /^[وبلف]/u.test(word)).map((word) => word.slice(1))];
  return wanted.every((part) => readings.some((word) => sameName(part, word)));
}

/**
 * Service names that are also everyday Egyptian words. In Arabic text they name the service only beside a cue
 * («اشتراك شاهد», «جددت شاهد») or where the person already has it as a commitment; in a bank message's Latin
 * merchant ("SHAHID") they are the service.
 */
const ORDINARY = new Set(["shhd", "krm", "tlbt", "nn", "wtsh"]);
export function ordinaryWord(word: string): boolean {
  return /[؀-ۿ]/.test(word) && ORDINARY.has(nameKey(word));
}

/** Words that say a subscription or a bill was paid or renewed. */
export const SUBSCRIPTION_CUES = new Set([
  "اشتراك", "اشتركت", "جددت", "تجديد", "اتجدد", "اتجددت", "اتدفع", "اتدفعت", "اتخصم", "اتخصمت", "دفعت", "سددت", "باقه", "باقة",
].map(foldName));
