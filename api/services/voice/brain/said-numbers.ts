/**
 * The numbers in a person's own words, however they put them: digits, Arabic number words, «بجنيه» and «بجنيهين»,
 * English number words ("forty five", "a hundred and fifty") and shorthand ("5k"). Used wherever an amount must be one
 * the person said. The assistant's own words are read by `extractSpokenNumbers` (validator.ts) in the call, and by
 * `numbersInDigits` in the text channels.
 */
import { arabicIndicToAscii, isKnownNumberWord, parseArabicNumbers } from "../../../lib/arabic-number-parser";
import { extractSpokenNumbers } from "./validator";

const WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const SCALES: Record<string, number> = { hundred: 100, thousand: 1_000, grand: 1_000, million: 1_000_000 };
const FRACTIONS: Record<string, number> = { half: 0.5, quarter: 0.25 };

/** "forty five", "a hundred and fifty", "two and a half thousand". A lone "one" is a word, not an amount. */
function englishNumbers(text: string): number[] {
  const tokens = text.toLowerCase().match(/[a-z]+|\d[\d,]*(?:\.\d+)?|[^\sa-z\d-]/g) ?? [];
  const found: number[] = [];
  let total = 0;
  let group = 0;
  let read: string[] = [];
  const flush = () => {
    if (read.length && read.join() !== "one") found.push(total + group);
    total = 0;
    group = 0;
    read = [];
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const value = WORDS[token];
    const scale = SCALES[token];
    if (value !== undefined) {
      // "twenty five" is one number; "twenty thirty" and "five six" are two.
      const fits = value < 10 ? group % 10 === 0 && group % 100 !== 10 : group % 100 === 0;
      if (!fits) flush();
      group += value;
      read.push(token);
    } else if (scale !== undefined) {
      const digits = Number((tokens[i - 1] ?? "").replace(/,/g, ""));
      if (!read.length && digits > 0) group = digits;
      if (scale === 100) group = (group || 1) * 100;
      else {
        total += (group || 1) * scale;
        group = 0;
      }
      read.push(token);
    } else if (token === "and" && read.length) {
      const article = tokens[i + 1] === "a" ? 1 : 0;
      const fraction = FRACTIONS[tokens[i + 1 + article]];
      if (fraction !== undefined) {
        group += fraction;
        i += 1 + article;
      } else if (!(SCALES[read[read.length - 1]] && WORDS[tokens[i + 1]] !== undefined)) flush();
    } else flush();
  }
  flush();
  // "a pound" is an amount, "a pound of meat" a weight.
  if (/\b(?:a|one)\s+(?:pound|egp)\b(?!\s+of\b)/i.test(text)) found.push(1);
  return found;
}

/** «جبت شاي بجنيهين», «دفعت جنيه للسايس»: the pound said with no number beside it. */
function poundsAlone(text: string): number[] {
  const parsed = parseArabicNumbers(text);
  const found = [...parsed.matchAll(/(?<!\p{L})و?ب?جني[هة]ين(?!\p{L})(?:\s+و\s*(نص|ربع))?/gu)].map(
    ([, more]) => 2 + (more === "نص" ? 0.5 : more ? 0.25 : 0),
  );
  if (/(?<!\p{L})(?:وبجني[هة]|بجني[هة]|(?:دفعت|صرفت|[إا]ديت|سبت)\s+جني[هة])(?!\p{L})|^\s*جني[هة](?!\p{L})/u.test(parsed)) found.push(1);
  return found;
}

/** Every number the person said in `text`. */
export function saidNumbers(text: string): number[] {
  const shorthand = [...arabicIndicToAscii(text).matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k|m)\b/gi)].map(
    ([, digits, unit]) => Number(digits.replace(/,/g, "")) * (/k/i.test(unit) ? 1_000 : 1_000_000),
  );
  return [...extractSpokenNumbers(text).map((number) => number.value), ...shorthand, ...englishNumbers(text), ...poundsAlone(text)];
}

/** Number words in a set phrase that count nothing: «ألف مبروك», «مية في المية», «مية مية», "one in ten", "a million thanks". */
const NOT_A_FIGURE =
  /(?<!\p{L})(?:و?(?:[أا]لف\s+)+(?:مبروك|سلام[ةه]|شكر|حمد\S*|هنا)|(?:ب?ال)?مي[ةه]\s+(?:في|ف)\s+المي[ةه]|مي[ةه]\s+مي[ةه]|(?:مي[تةه]|[أا]لف)\s+(?:فل(?:\s+وعشر[ةه])?|مر[ةه]|سلام[ةه])|خمسين\s+(?:و\s?)?تلاتين\s+(?:و\s?)?عشرين|عشر[ةه]\s+على\s+عشر[ةه]|من\s+كل\s+عشر[ةه]?|[أا]لف\s+ليل[ةه]|ست(?:ات)?\s+(?:ال)?(?:بيت|كل))(?!\p{L})|\b(?:(?:one|two|three|four|five|six|seven|eight|nine)\s+(?:in|out\s+of)\s+(?:every\s+)?ten|fifty[\s-]+thirty[\s-]+twenty|a\s+(?:hundred\s+percent|(?:thousand|million)\s+(?:thanks|times|congratulations)))\b/giu;
/** «باكو» and «أرنب» are a thousand and a million only after a number («2 باكو»); «آلاف» alone names no figure. */
const BARE_UNIT = /(^|[^\p{L}\p{N}])((?:ال|بال|ب|و)?(?:باكو|[أا]رنب|[آأا]لاف|ملايين))(?!\p{L})/gu;
const HUNDRED_AFTER = "\\s+(?:جني[هة]|ألف|الف|مليون|دول|و\\s?(?:واحد|اتنين|تلات[ةه]|[أا]ربع[ةه]|خمس[ةه]|ست[ةه]|سبع[ةه]|تماني[ةه]|تسع[ةه]|عشر[ةه]|\\S+(?:اشر|ين))(?!\\p{L}))";
/**
 * «المية» is the water («دفعت المية», «المية والكهربا») unless an amount goes on after it («المية جنيه», «المية
 * وخمسين»); so is «مية» beside the other bills («نور ومية»).
 */
const WATER = new RegExp(
  `(?<!\\p{L})[وفل]?(?:ال|ل)مي[ةه](?!\\p{L})(?!${HUNDRED_AFTER})|(?<!\\p{L})مي[ةه](?=\\s+و(?:ال)?(?:كهربا|نور|غاز|نت)(?!\\p{L}))|(?<=(?<!\\p{L})(?:كهربا|نور|غاز|نت)\\s+و)مي[ةه](?!\\p{L})(?!${HUNDRED_AFTER})`,
  "gu",
);
const ENGLISH_NUMBER = `(?:${[...Object.keys(WORDS), ...Object.keys(SCALES)].join("|")})`;
/** "two and a half thousand", "a hundred and fifty", "2 million". */
const ENGLISH_PHRASE = new RegExp(
  `\\b(?:(?:a|\\d[\\d,]*(?:\\.\\d+)?)[\\s-]+(?=(?:${Object.keys(SCALES).join("|")})\\b))?${ENGLISH_NUMBER}\\b(?:[\\s-]+(?:and\\s+)?(?:a\\s+)?(?:${ENGLISH_NUMBER}|half|quarter)\\b)*`,
  "gi",
);

const isNumberWord = (word: string) => !/^\d/.test(word) && (isKnownNumberWord(word) || isKnownNumberWord(word.replace(/^(?:و?ال|[وبل])/, "")));

/**
 * A text with every number it states written in digits, however it was put: «9 آلاف», «خمسة آلاف وخمسمية», «7.5 ألف»,
 * "8k", "two thousand". A text that already has only digits comes back as it was.
 */
export function numbersInDigits(text: string): string {
  let out = arabicIndicToAscii(text).replace(/(\d)٬(?=\d{3})/g, "$1,").replace(/(\d)٫(?=\d)/g, "$1.");
  out = out.replace(NOT_A_FIGURE, " ").replace(WATER, " مياه ");
  out = out.replace(/(\d[\d,]*(?:\.\d+)?)(\s?k|m|\s?mn|\s?bn)\b/gi, (_all, digits: string, unit: string) => {
    const scale = { k: 1e3, m: 1e6, mn: 1e6, bn: 1e9 }[unit.trim().toLowerCase()] ?? 1;
    return String(Math.round(Number(digits.replace(/,/g, "")) * scale * 100) / 100);
  });
  out = out.replace(ENGLISH_PHRASE, (phrase) => {
    const values = englishNumbers(phrase);
    return values.length ? values.join(" , ") : phrase;
  });
  out = out.replace(BARE_UNIT, (whole, before: string, unit: string, index: number, all: string) => {
    const previous = all.slice(0, index + before.length).trim().split(/\s+/).at(-1) ?? "";
    return /^\p{P}?\d[\d.,]*$/u.test(previous) || isNumberWord(previous) ? whole : `${before} `;
  });
  // «التمنمية» is a number with its article; «الف» is a thousand, not an article.
  const words = out.replace(/(^|\s)(و?)ال(\S+)/g, (whole, before: string, and: string, rest: string) => (isKnownNumberWord(rest) ? `${before}${and}${rest}` : whole));
  return words.split(/[\s،؛.!؟?:«»"()*]+/).some(isNumberWord) ? parseArabicNumbers(words) : out;
}
