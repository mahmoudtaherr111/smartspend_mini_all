/**
 * No number the facts do not back ever reaches the screen, even while the answer streams (GOAL standard 3).
 *
 * The model writes money as a fact reference, `{{f12}}`, and the guard writes the figure from the fact ledger with its
 * unit, the way people say it (a rate in whole pounds, months as years and months); a figure it typed itself is held
 * (in digits, as thousands or in words) with its sentence until the sentence ends, then let through only when the ledger, the user's own words, or the shape
 * of a date or a small count backs it. A sentence that fails is never shown. While the turn may still repair its answer
 * (`allowRepair`), the failed sentence and everything after it in that step are held back for the turn to hand to the
 * model once (`takeHeld`), so the reader never sees a reply with a hole in it; after that, a failing sentence is
 * dropped and counted. Nothing held is ever logged as text. Sentences stream one by one: a sentence is the unit that can
 * be held back whole.
 */
import { westernDigits } from "../../../contracts/arabic-text";
import type { AppLanguage } from "../../../contracts/app-language";
import { factMetric, type CallFact, type FactLedger } from "../voice/brain/facts";
import { HELP_LINES } from "../voice/brain/distress";
import { numbersInDigits, saidNumbers } from "../voice/brain/said-numbers";

/** Figures the way the app writes them: Western digits, thousands apart, piasters only when there are some. */
export function formatAmount(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: Number.isInteger(rounded) ? 0 : 2 });
}

/** «شهر», «شهرين», «3 شهور», «11 شهر»: Egyptian Arabic counts. */
function countWord(n: number, one: string, two: string, few: string, many: string): string {
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${n} ${few}`;
  return `${formatAmount(n)} ${many}`;
}

const plural = (n: number, word: string) => `${formatAmount(n)} ${word}${n === 1 ? "" : "s"}`;

/** Days as a count: «يومين», «5 أيام», «19 يوم». */
export function daysText(value: number, language: AppLanguage = "ar"): string {
  const days = Math.round(Math.abs(value));
  if (language === "en") return plural(days, "day");
  if (days === 0) return "0 يوم";
  return countWord(days, "يوم", "يومين", "أيام", "يوم");
}

/** Months as people say them: «4 شهور», «حوالي 16 سنة و9 شهور» (200.89 months), never «200.89 شهر». */
export function monthsText(value: number, language: AppLanguage = "ar"): string {
  const months = Math.abs(value);
  const whole = Math.abs(months - Math.round(months)) < 0.05;
  const english = language === "en";
  const about = whole ? "" : english ? "about " : "حوالي ";
  if (months < 0.5) return english ? "less than a month" : "أقل من شهر";
  if (months >= 12) {
    let years = Math.floor(months / 12);
    let rest = Math.round(months - years * 12);
    if (rest === 12) {
      years += 1;
      rest = 0;
    }
    if (english) return `${about}${plural(years, "year")}${rest ? ` and ${plural(rest, "month")}` : ""}`;
    const yearsText = countWord(years, "سنة", "سنتين", "سنين", "سنة");
    return `${about}${rest ? `${yearsText} و${countWord(rest, "شهر", "شهرين", "شهور", "شهر")}` : yearsText}`;
  }
  if (english) return `${about}${plural(Math.round(months), "month")}`;
  return `${about}${countWord(Math.round(months), "شهر", "شهرين", "شهور", "شهر")}`;
}

/**
 * A fact's figure with its unit. Recorded amounts keep their piasters (12,350.5 is what was entered); what was worked
 * out (a monthly installment, a daily allowance, a share) is said the way a person says it: whole pounds above a
 * hundred, a rate in whole pounds, a percent without decimals from ten up.
 */
export function formatFact(value: number, unit: string, source?: CallFact["source"], language: AppLanguage = "ar"): string {
  const pounds = (figure: number, arabic = "", english = "") =>
    language === "en" ? `EGP ${formatAmount(figure)}${english}` : `${formatAmount(figure)} جنيه${arabic}`;
  switch (unit) {
    case "EGP": {
      const shown = source === "computed" && Math.abs(value) >= 100 ? Math.round(value) : value;
      return pounds(shown);
    }
    case "EGP/day":
      return pounds(Math.abs(value) >= 10 ? Math.round(value) : value, " في اليوم", " a day");
    case "EGP/month":
      return pounds(Math.abs(value) >= 100 ? Math.round(value) : value, " في الشهر", " a month");
    case "percent":
      return `${formatAmount(Math.abs(value) >= 10 ? Math.round(value) : Math.round(value * 10) / 10)}%`;
    case "days":
      return daysText(value, language);
    case "months":
      return monthsText(value, language);
    default:
      return formatAmount(value);
  }
}

/** A text's numbers in Western writing, its separators too: «١٬٢٥٠٫٥» is "1,250.5". */
export function westernNumbers(text: string): string {
  return westernDigits(text).replace(/٫/g, ".").replace(/٬/g, ",");
}

/** The numbers a text states, Western or Arabic digits, with thousands separators and decimals. */
export function writtenNumbers(text: string): Array<{ value: number; index: number; raw: string }> {
  const plain = westernNumbers(text);
  const found: Array<{ value: number; index: number; raw: string }> = [];
  for (const match of plain.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)) {
    const value = Number(match[0].replace(/,/g, ""));
    if (Number.isFinite(value)) found.push({ value, index: match.index ?? 0, raw: match[0] });
  }
  return found;
}

/** A figure where a ref goes, with its sign: «500», «-5,837.64». */
const FIGURE = "[-−]?[\\d٠-٩][\\d٠-٩,٬.٫]*";
const FIGURE_ONLY = new RegExp(`^${FIGURE}$`);
/**
 * A fact reference however the model spelled it: `{{f12}}` as asked, `{f12}` or `[f12]` (the context shows refs in
 * brackets), and `{{…}}` or `{…}` holding something else, such as a figure (`{{500}}`), which is checked as typed.
 */
const REF_ANY = new RegExp(`[{[]{1,2}\\s*(f\\d+)\\s*[}\\]]{1,2}|\\{\\{\\s*([^{}]{0,24}?)\\s*\\}\\}|\\{\\s*(${FIGURE})\\s*\\}`, "gi");
/** A unit the model wrote after a ref whose figure already carries one («{{f3}} جنيه»). */
const UNIT_AFTER =
  /^\s*(جنيهاً|جنيها|جنيه|جنية|ج\.م\.?|EGP|%|في المية|بالمية|أيام|ايام|يوم|شهور|شهر|سنين|سنة|سنه)(?:\s+(في اليوم|يومياً|يوميا|في الشهر|شهرياً|شهريا))?/i;
/** The same in English: «{{f3}} EGP», «{{f3}} a day», «{{f3}} per month». */
const ENGLISH_UNIT_AFTER = /^\s*(EGP|(?:Egyptian\s+)?pounds?|%|percent|days?|months?)?(?:\s*\/\s*|\s+)?((?:a|per|each|every)\s+(?:day|month)|day\b|month\b|daily|monthly)?/i;
const SENTENCE_END = /[.!?؟\n]/;

/** `withUnit` for an English answer. */
function withEnglishUnit(fact: CallFact, after: string): { text: string; consumed: number } {
  const base = formatFact(fact.value, fact.unit, fact.source, "en");
  const unit = ENGLISH_UNIT_AFTER.exec(after);
  const word = unit?.[1]?.toLowerCase();
  const per = unit?.[2]?.toLowerCase();
  if (!unit || (!word && !per)) return { text: base, consumed: 0 };
  const wordEnd = word ? unit[0].toLowerCase().indexOf(word) + word.length : 0;
  if (fact.unit === "EGP") return word && /^(?:egp|(?:egyptian\s+)?pounds?)$/.test(word) ? { text: base, consumed: wordEnd } : { text: base, consumed: 0 };
  if (fact.unit === "EGP/day" || fact.unit === "EGP/month") {
    const same = per && per.includes(fact.unit === "EGP/day" ? "da" : "month");
    return { text: base, consumed: same ? unit[0].length : word && !/^(?:day|month|%|percent)/.test(word) ? wordEnd : 0 };
  }
  if (fact.unit === "percent" && word && /^(?:%|percent)$/.test(word)) return { text: base, consumed: wordEnd };
  const days = word?.startsWith("day");
  const months = word?.startsWith("month");
  if ((fact.unit === "days" && days) || (fact.unit === "months" && months)) return { text: base, consumed: wordEnd };
  if (fact.unit === "ratio" || fact.unit === "count") {
    if (months) return { text: monthsText(fact.value, "en"), consumed: wordEnd };
    if (days) return { text: daysText(fact.value, "en"), consumed: wordEnd };
  }
  return { text: base, consumed: 0 };
}

/** The figure a ref stands for, with the unit word the model added after it taken in, never said twice. */
function withUnit(fact: CallFact, unit: RegExpExecArray | null): { text: string; consumed: number } {
  const base = formatFact(fact.value, fact.unit, fact.source);
  if (!unit) return { text: base, consumed: 0 };
  const word = unit[1];
  const per = unit[2];
  const wordEnd = unit[0].indexOf(word) + word.length;
  const money = fact.unit === "EGP" || fact.unit === "EGP/day" || fact.unit === "EGP/month";
  if (money && /^(?:جنيه|جنية|ج\.م|EGP)/i.test(word)) {
    // «{{f}} جنيه في اليوم» for plain pounds: the rate is the model's own words and stays.
    if (fact.unit === "EGP" && per) return { text: `${base} ${per}`, consumed: unit[0].length };
    return { text: base, consumed: per ? unit[0].length : wordEnd };
  }
  if (fact.unit === "percent" && /^(?:%|في المية|بالمية)$/.test(word)) return { text: base, consumed: wordEnd };
  const days = /^(?:يوم|أيام|ايام)$/.test(word);
  const months = /^(?:شهر|شهور)$/.test(word);
  if (fact.unit === "days" && days) return { text: base, consumed: wordEnd };
  if (fact.unit === "months" && months) return { text: base, consumed: wordEnd };
  // A ratio the model calls months or days ("{{f36}} شهر" for 2,000,000 ÷ 9,955.5) is said as months or days.
  if ((fact.unit === "ratio" || fact.unit === "count") && months) return { text: monthsText(fact.value), consumed: wordEnd };
  if ((fact.unit === "ratio" || fact.unit === "count") && days) return { text: daysText(fact.value), consumed: wordEnd };
  return { text: base, consumed: 0 };
}

/** A figure the model typed right before its own ref. */
const TYPED_BEFORE = /(?:EGP\s*)?[-−]?(\d[\d,.]*)\s*(?:جنيه|EGP|pounds?)?(?:\s*(?:في اليوم|في الشهر|(?:a|per)\s+(?:day|month)))?\s*$/i;
/** A figure with its unit and nothing after it: a second figure here belongs to no words. */
const FIGURE_BEFORE = /\d[\d,.]*\s*(?:جنيه|شهر|شهور|سنة|سنين|يوم|أيام|%|EGP|pounds?|months?|years?|days?)(?:\s*(?:في اليوم|في الشهر|(?:a|per)\s+(?:day|month)))?\s+$/i;
/** Words that already say a figure is below zero: «هتقفل بسالب {{f3}}», "short by {{f3}}". */
const BELOW_ZERO = /(?:سالب|عجز|ناقص|نقص|محتاج|هتزوّ?د|deficit|short|negative|minus|over(?:spend|spent)?)[^.!?؟\d\n]{0,28}$/i;

/** Words the filling can leave twice: «حوالي حوالي 16 سنة», «جنيه جنيه». */
const PLURALS: Record<string, string> = { عملية: "عمليات", مرة: "مرات", يوم: "أيام", شهر: "شهور", سنة: "سنين", أسبوع: "أسابيع" };

function tidy(text: string): string {
  return text
    // «8 عملية» → «8 عمليات»: three to ten take the plural, and the model copies the unit it was shown.
    .replace(/(?<![\d,.٫/:-])([3-9]|10) (عملية|مرة|يوم|شهر|سنة|أسبوع)(?![\p{L}\p{N}])/gu, (_match, count: string, one: string) => `${count} ${PLURALS[one]}`)
    .replace(/(?<=[\u0600-\u06FF]), (?=[\u0600-\u06FF\d])/g, "، ")
    .replace(/(حوالي|تقريباً|تقريبا)\s+(?:حوالي|تقريباً|تقريبا)\s+/g, "$1 ")
    .replace(/جنيه(?:\s+جنيه)+/g, "جنيه")
    // «900 جنيه 900 جنيه»: a figure the model typed next to its ref.
    .replace(/(?<![\d,.])(\d[\d,.]*\s*جنيه)([)\]»]?)(?:\s+\1)+/g, "$1$2")
    .replace(/(?<![\d,.])(\d[\d,.]*)\s+(\1\s*جنيه)/g, "$2")
    .replace(/\bEGP(?:\s+EGP)+\b/g, "EGP")
    .replace(/\b(about|around)\s+(?:about|around)\s+/gi, "$1 ")
    .replace(/في اليوم(?:\s+(?:في اليوم|يومياً|يوميا))+/g, "في اليوم")
    .replace(/في اليوم(\s+بس)\s+في اليوم/g, "في اليوم$1")
    .replace(/في الشهر(?:\s+(?:في الشهر|شهرياً|شهريا))+/g, "في الشهر")
    // A figure the model typed (and the facts back) is written the way the app writes figures: «33,000», not «33000».
    .replace(/(?<![\d,./:-])(\d{4,})(\.\d+)?(?![\d/:-])/g, (match, whole: string, decimals: string | undefined, index: number, all: string) => {
      const value = Number(whole);
      // A number to call stays one: «16328».
      if (!decimals && HELP_LINES.includes(value) && !CURRENCY_NEXT.test(all.slice(index + match.length))) return match;
      if (!decimals && value >= 1990 && value <= 2100) return match;
      return formatAmount(Number(`${whole}${decimals ?? ""}`));
    });
}

/** A sentence about what the records hold, where only a recorded figure will do. */
const ABOUT_RECORDS = /صرف(?:ت|ك)|مصروفك|دفعت|قبضت|رصيد|اتسجل|متسجل|\b(?:spent|paid|earned|balance|recorded)\b/i;

/**
 * «مرتبي 8,000 أنظمه إزاي؟» → «4,000 للأساسيات، و1,600 تحوّشهم»: a round share of a sum the person just named is a
 * proposal anyone can check, not a claim about their records. Without this the split was cut out of its own answer.
 */
function shareOfTheirs(value: number, theirs: readonly number[], sentence: string): boolean {
  if (ABOUT_RECORDS.test(sentence)) return false;
  return theirs.some((sum) => sum >= 500 && value < sum && Number.isInteger(Math.round((value / sum) * 20 * 1e6) / 1e6));
}

/** Things counted that are no money: «كل عشر دقايق», «عشر مرات», "ten people". */
const COUNTED_NEXT = /^\s*(?:تيام|دقيق[ةه]|دقايق|دقائق|ثاني[ةه]|ثواني|مر[ةه]|مرات|ناس|نفر|أشخاص|اشخاص|شخص|خطو[ةه]|خطوات|نصيح[ةه]|نصايح|نصائح|أفكار|افكار|فكر[ةه]|طرق|طريق[ةه]|حاجات|حاج[ةه]|minutes?|seconds?|times|people|steps?|tips?|ideas?|ways|things)(?![\p{L}])/iu;

const CURRENCY_NEXT = /^\s*(?:جنيه|جني[هة]|ج\.?م|EGP|pounds?)/i;
/** What stands before an amount and never before a year. */
const AMOUNT_BEFORE = /(?:صرفت|دفعت|عليك|معاك|فاضلك|فاضل|رصيدك|بـ|EGP|\b(?:spent|owe|paid|have|left))\s*$/i;

/** A number that is a date, a year, a time or a small count, not a figure to check. `asTyped`: written in digits, not words. */
function isBenign(text: string, number: { value: number; index: number; raw: string }, asTyped: boolean): boolean {
  const plain = westernNumbers(text);
  const before = plain.slice(Math.max(0, number.index - 12), number.index);
  const after = plain.slice(number.index + number.raw.length, number.index + number.raw.length + 12);
  if (/^\s*[/:-]\s*\d/.test(after) || /\d\s*[/:-]\s*$/.test(before)) return true; // 15/12, 10:30, 2026-12-15
  if (number.value >= 1990 && number.value <= 2100 && Number.isInteger(number.value) && (asTyped || /(?:سنة|سنه|عام|\b(?:year|in|since))\s*$/i.test(before)) && !CURRENCY_NEXT.test(after) && !AMOUNT_BEFORE.test(before)) return true; // a year
  if (/(?:يوم|اليوم|تاريخ|الساعة|ساعة|شهر|سنة)\s*$/.test(before) && number.value <= 31) return true; // يوم 25
  // A stretch of time, «في 10 شهور», «على 12 شهر», «19 يوم»: a count of days or months, not money.
  if (/^\s*(?:يوم|أيام|ايام|شهر|شهور|سنة|سنه|سنين|أسبوع|اسبوع|أسابيع|اسابيع|ساعة|ساعات)(?![\p{L}])/u.test(after) && Number.isInteger(number.value) && number.value <= 120)
    return true;
  // A count in advice; how many times something was paid is the records' to say.
  if (COUNTED_NEXT.test(after) && Number.isInteger(number.value) && number.value <= 120 && !ABOUT_RECORDS.test(plain)) return true;
  if (/^(?:st|nd|rd|th)\b/i.test(after) && number.value <= 31) return true; // the 25th
  if (/(?:\bday|\bon|\bat|\bhour|\bmonth|\byear|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\.?\s*$/i.test(before) && number.value <= 31) return true; // December 25
  if (/^\s*(?:days?|weeks?|months?|years?|hours?|am|pm|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b/i.test(after) && Number.isInteger(number.value) && number.value <= 120) return true;
  // The numbers to call for help, never as an amount.
  if (HELP_LINES.includes(number.value) && !CURRENCY_NEXT.test(after)) return true;
  if (/عيار\s*$/.test(before) && number.value <= 24) return true; // عيار 21
  return number.value < 10;
}

export interface GuardStats {
  blockedSentences: number;
  unknownRefs: number;
  checkedNumbers: number;
  /** Unfinished sentences left out because the model's reply was cut at its output limit. */
  truncatedSentences: number;
}

/** What a step wrote that could not be shown: its text from the first failing sentence on, and why. */
export interface HeldText {
  text: string;
  /** Figures typed that no fact, user word or date backs. */
  numbers: number[];
  /** Refs that name no fact the turn holds. */
  unknownRefs: string[];
  /** Other reasons a sentence was held, in the model's language (a draft said to be done). */
  reasons: string[];
}

export class NumberGuard {
  private pending = "";
  private repairable = false;
  private held: HeldText | null = null;
  /** The figures the answer already wrote from refs. */
  private readonly said = new Set<number>();
  readonly stats: GuardStats = { blockedSentences: 0, unknownRefs: 0, checkedNumbers: 0, truncatedSentences: 0 };

  constructor(
    private readonly ledger: FactLedger,
    private readonly emit: (text: string) => void,
    /** A check beyond figures: a reason to hold the sentence back, or null to let it through. */
    private readonly veto?: (sentence: string) => string | null,
    /** The language the answer is written in: the units of its figures. */
    private readonly language: AppLanguage = "ar",
    /** The sums the person named in this message: an answer may propose round shares of them. */
    private readonly theirs: readonly number[] = [],
  ) {}

  /** While true, a failing sentence and the rest of its step are held for one repair instead of dropped. */
  allowRepair(allowed: boolean): void {
    this.repairable = allowed;
  }

  /** Text from the model; whole sentences that pass go out at once. */
  push(delta: string): void {
    this.pending += delta;
    for (;;) {
      const cut = this.sentenceEnd();
      if (cut < 0) break;
      const sentence = this.pending.slice(0, cut);
      this.pending = this.pending.slice(cut);
      this.release(sentence);
    }
  }

  /** The end of the stream: whatever is left is the last sentence. */
  flush(): void {
    if (this.pending) this.release(this.pending);
    this.pending = "";
  }

  /** The model's reply was cut at its output limit: an unfinished last sentence is left out, never shown cut. */
  dropPartial(): void {
    if (this.pending.trim()) this.stats.truncatedSentences += 1;
    this.pending = "";
  }

  /** What the step held back since the last call, if anything; the guard shows the next step's text again. */
  takeHeld(): HeldText | null {
    const held = this.held;
    this.held = null;
    return held;
  }

  /** The index just past the first real sentence end, or -1 when no sentence is complete yet. */
  private sentenceEnd(): number {
    for (let i = 0; i < this.pending.length; i += 1) {
      const char = this.pending[i];
      if (!SENTENCE_END.test(char)) continue;
      if (char === "." && /\d/.test(this.pending[i - 1] ?? "") && /\d/.test(this.pending[i + 1] ?? "")) continue;
      // «1. راجع الاشتراكات»: a list number's dot belongs to its item, never a sentence alone.
      if (char === "." && /(?:^|\n)\s*\d{1,2}$/.test(this.pending.slice(0, i))) continue;
      if (char === "." && i === this.pending.length - 1) return -1; // could be a decimal point still arriving
      return i + 1;
    }
    return -1;
  }

  /** Writes a sentence out, its refs filled, or holds or drops it when a figure in it is not backed. */
  private release(raw: string): void {
    // A line break the model escaped twice reached a reader as a backslash and an n.
    const sentence = raw.replace(/\\n/g, "\n");
    if (this.held) {
      this.held.text += sentence;
      return;
    }
    let filled = "";
    let typed = "";
    let last = 0;
    const unknownRefs: string[] = [];
    const shown: number[] = [];
    const pattern = new RegExp(REF_ANY.source, "gi");
    for (let match = pattern.exec(sentence); match; match = pattern.exec(sentence)) {
      const between = sentence.slice(last, match.index);
      filled += between;
      typed += between;
      let end = match.index + match[0].length;
      const inner = (match[1] ?? match[2] ?? match[3] ?? "").trim();
      if (/^f\d+$/i.test(inner)) {
        const fact = this.ledger.byRef(inner.toLowerCase());
        if (!fact) unknownRefs.push(inner);
        else {
          // «حوالي 377.48 جنيه {{f13}}»: the model typed the figure and then its ref; the ref says it once.
          const typedBefore = TYPED_BEFORE.exec(filled);
          if (typedBefore) {
            const value = Number(typedBefore[1].replace(/,/g, ""));
            if (Number.isFinite(value) && Math.abs(value - Math.abs(fact.value)) <= Math.max(1, Math.abs(fact.value) * 0.01)) {
              filled = filled.slice(0, typedBefore.index);
              typed = typed.replace(TYPED_BEFORE, "");
            }
          }
          // «أكبر بند 7,426 جنيه بـ 7,426 جنيه»: the ref stood where the name belongs.
          const twice = new RegExp(`(?<![\\d,.])${formatAmount(fact.value).replace(/\./g, "\\.")}\\s*(?:جنيه)?(\\s+بـ?\\s*)$`).exec(filled);
          if (twice && fact.label && shown.at(-1) === fact.value) filled = `${filled.slice(0, twice.index)}${fact.label}${twice[1]}`;
          const filling = this.language === "en" ? withEnglishUnit(fact, sentence.slice(end)) : withUnit(fact, UNIT_AFTER.exec(sentence.slice(end)));
          // «محتاج 569 شهر 2,000,000 جنيه»: a second ref with no words of its own, for a figure the answer already said.
          const stray = !typedBefore && !twice && (this.said.has(fact.value) || shown.includes(fact.value)) && FIGURE_BEFORE.test(filled);
          if (stray) filled = filled.trimEnd();
          else {
            filled += fact.value < 0 && BELOW_ZERO.test(filled) ? filling.text.replace(/[-−](?=\d)/, "") : filling.text;
            shown.push(fact.value);
          }
          typed += " ";
          end += filling.consumed;
        }
      } else if (FIGURE_ONLY.test(inner)) {
        // «{{500}}»: a figure where a ref goes. It is shown without the braces and checked as typed.
        filled += inner;
        typed += inner;
      } else {
        unknownRefs.push(inner || "{{}}");
      }
      last = end;
      pattern.lastIndex = end;
    }
    filled += sentence.slice(last);
    typed += sentence.slice(last);

    const unbacked: number[] = [];
    if (!unknownRefs.length) {
      // Only the numbers the model typed itself are checked; the refs it used are the ledger's own.
      // Thousands and words are read as the figure they say before anything is taken for a small count.
      const digits = numbersInDigits(typed);
      for (const number of writtenNumbers(digits)) {
        if (isBenign(digits, number, westernNumbers(typed).includes(number.raw))) continue;
        this.stats.checkedNumbers += 1;
        const before = digits.slice(0, number.index);
        const after = digits.slice(number.index + number.raw.length);
        const approximate =
          /(?:حوالي|حوالى|تقريبا|تقريباً|يعني|أكتر من|اكتر من|أقل من|اقل من|\b(?:about|around|roughly|nearly|almost|more than|less than|over|under))\s*(?:EGP\s*)?$/i.test(before) ||
          /^\s*(?:(?:جنيه|جنيهات|ج\.?م|pounds?)\s+)?(?:تقريبا|تقريباً|\b(?:roughly|approx\.?|approximately)\b)/i.test(after);
        const metric =
          factMetric(
            after.match(
              /^\s*(?:(?:جنيه|جنيهات|EGP|pounds?)\s+)?(?:مصروف\S*|مصاريف\S*|دخل\S*|مرتب\S*|رصيد\S*|دين\S*|ميزاني\S*|هدف\S*|spent|spending|expenses?|salary|income|balances?|debts?|loans?|budgets?|goals?)(?=\s|$|[.,!?؟،؛])/i,
            )?.[0] ?? "",
          ) ??
          factMetric(
            before
              .split(/[،؛.!؟?\n]/)
              .at(-1)
              ?.slice(-100) ?? "",
          );
        if (
          this.ledger.allowsClaim(number.value, approximate, metric, false, { strictApprox: true }) ||
          shareOfTheirs(number.value, this.theirs, typed)
        ) continue;
        unbacked.push(number.value);
      }
    }
    const vetoed = !unknownRefs.length && !unbacked.length && this.veto ? this.veto(filled) : null;
    if (unknownRefs.length || unbacked.length || vetoed) {
      if (unknownRefs.length) this.stats.unknownRefs += 1;
      this.stats.blockedSentences += 1;
      if (this.repairable) this.held = { text: sentence, numbers: unbacked, unknownRefs, reasons: vetoed ? [vetoed] : [] };
      return;
    }
    for (const value of shown) this.said.add(value);
    if (filled) this.emit(tidy(filled));
  }
}

/**
 * Notes the user's own numbers (digits, Arabic words, and multipliers like «33 ألف» or «خمسمية») so the answer may
 * repeat them, and returns them.
 */
export function noteUserNumbers(ledger: FactLedger, text: string): number[] {
  const values = [
    ...writtenNumbers(text).map((number) => number.value),
    ...saidNumbers(text),
  ];
  for (const value of values) ledger.noteUserValue(value);
  return values;
}
