/**
 * Egyptian Arabic number engine — the single place a spoken amount becomes a digit.
 *
 * This is compositional, not a word-by-word substitution table. "ميتين وخمسين" is one
 * amount of 250, not a 200 next to a 50, and "خمستاشر الف وخمسمية" is 15,500 rather
 * than three fragments. Getting that wrong does not merely mis-read a number: the
 * decomposer treats each fragment as its own transaction, so one spoken amount becomes
 * several phantom rows.
 *
 * Handles: ASCII and Arabic-Indic digits, spoken numerals including the Egyptian teens
 * (خمستاشر), run-together thousands (خمستلاف), fractions (ونص / وربع / وتلت), and the
 * street units باكو (1,000) and أرنب (1,000,000).
 */

import { normalizeArabic } from "./unified-normalizer";

// ─── Lexicon ───────────────────────────────────────────────────────

export const numMap: Record<string, number> = {
  // "واحد" is deliberately absent: "واحد صاحبي" / "واحد بيبسي" must not yield 1.
  اتنين: 2, إثنين: 2, اثنين: 2,
  تلاتة: 3, تلاته: 3, ثلاثة: 3, ثلاثه: 3, تلات: 3, ثلاث: 3,
  اربعة: 4, اربعه: 4, أربعة: 4, أربعه: 4, اربع: 4, أربع: 4,
  خمسة: 5, خمسه: 5, خمس: 5,
  ستة: 6, سته: 6, ست: 6,
  سبعة: 7, سبعه: 7, سبع: 7,
  تمانية: 8, تمانيه: 8, تمنية: 8, تمنيه: 8, تمان: 8, تمن: 8,
  تسعة: 9, تسعه: 9, تسع: 9,
  عشرة: 10, عشره: 10, عشر: 10,
  حداشر: 11, احداشر: 11, "أحد عشر": 11,
  اتناشر: 12, اطناشر: 12, "اثنا عشر": 12,
  تلاتاشر: 13, "ثلاثة عشر": 13,
  اربعتاشر: 14, "أربعة عشر": 14,
  خمستاشر: 15, "خمسة عشر": 15,
  ستاشر: 16, "ستة عشر": 16,
  سبعتاشر: 17, "سبعة عشر": 17,
  تمنتاشر: 18, تمانتاشر: 18, "ثمانية عشر": 18,
  تسعتاشر: 19, "تسعة عشر": 19,
  عشرين: 20,
  تلاتين: 30, ثلاثين: 30,
  اربعين: 40, أربعين: 40,
  خمسين: 50,
  ستين: 60,
  سبعين: 70,
  تمنين: 80, ثمانين: 80, تمانين: 80,
  تسعين: 90,
  // "مية" alone is water in Egyptian Arabic; it is resolved contextually below.
  مائة: 100, مائته: 100, مئة: 100,
  ميتين: 200, متين: 200, مئتين: 200, مائتين: 200,
  تلتمية: 300, تلتميه: 300, ثلاثمائة: 300, ثلثمائة: 300,
  ربعمية: 400, ربعميه: 400, اربعمية: 400, اربعميه: 400, أربعمائة: 400, اربعمائة: 400,
  خمسمية: 500, خمسميه: 500, خمسمائة: 500, خمسمائه: 500,
  ستمية: 600, ستميه: 600, ستمائة: 600, ستمائه: 600,
  سبعمية: 700, سبعميه: 700, سبعمائة: 700, سبعمائه: 700,
  تمنمية: 800, تمنميه: 800, تمانمية: 800, تمانميه: 800, ثمانمائة: 800, ثمانمائه: 800,
  تسعمية: 900, تسعميه: 900, تسعمائة: 900, تسعمائه: 900,

  // The "-ميت" hundreds, which this table was missing entirely.
  //
  // Egyptians say "خمسميت جنيه" far more often than "خمسمية جنيه" — the ta is the
  // spoken form before a counted noun. Without these, "اديت مروان خمسميت جنيه" parsed
  // to NO amount at all: the transaction reached the user with an empty figure, from a
  // sentence a person would read without hesitating. Found by running the parser
  // against ordinary speech rather than against the table's own vocabulary.
  ميت: 100,
  تلتميت: 300, ربعميت: 400, اربعميت: 400,
  خمسميت: 500, ستميت: 600, سبعميت: 700, تمنميت: 800, تمانميت: 800, تسعميت: 900,
};

export const multiplierMap: Record<string, number> = {
  الف: 1000, ألف: 1000, آلاف: 1000, الاف: 1000, ألاف: 1000, تلاف: 1000, تلآف: 1000,
  الفين: 2000, ألفين: 2000,
  مليون: 1000000, مليونين: 2000000, ملايين: 1000000,
  // Egyptian street units.
  باكو: 1000, باكوين: 2000,
  ارنب: 1000000, أرنب: 1000000,
};

/** Fraction words, applied to a stated or implied unit. */
const FRACTION_MAP: Record<string, number> = {
  نص: 0.5, نصف: 0.5,
  ربع: 0.25,
  تلت: 1 / 3, ثلث: 1 / 3,
};

/**
 * Run-together colloquial thousands. Egyptians elide the space, and no amount of
 * compositional cleverness recovers "خمستلاف" — it has to be listed.
 */
const RUN_TOGETHER: Record<string, number> = {
  الفين: 2000,
  تلاتلاف: 3000, تلتلاف: 3000,
  اربعتلاف: 4000, ربعتلاف: 4000,
  خمستلاف: 5000, خمسلاف: 5000,
  ستلاف: 6000, ستتلاف: 6000,
  سبعتلاف: 7000, سبعلاف: 7000,
  تمنتلاف: 8000, تمانتلاف: 8000,
  تسعتلاف: 9000, تسعلاف: 9000,
  عشرتلاف: 10000, عشرلاف: 10000,
};

/**
 * Context that makes "مية"/"ميه" the number 100 rather than water. Egyptians say
 * "فاتورة المية" for the water bill and "مية وخمسين" for 150; only the surrounding
 * words separate them.
 */
const WATER_BEFORE = /(فاتور|عداد|شرب|كوباي|ازاز|إزاز|زجاج|عبو|سخان|فلتر|خرطوم|حنفي|جركن|جركل|كرتون)/;
const WATER_AFTER = /^(?:معدني|معدنيه|معدنية|ساقع|ساقعه|ساقعة|سخن|سخنه|سخنة|صحي|صحيه|صحية)$/;

/**
 * True when "مية" at position `i` is water. Only the neighbouring words decide:
 * "ازازة مية 10" and "مية معدنية" are water, while "فاتورة المياه مية وخمسين" is a
 * bill of 150 — a water word elsewhere in the sentence says nothing about this one.
 */
function isWaterMention(words: string[], i: number): boolean {
  const before = words[i - 1];
  const after = words[i + 1];
  return Boolean((before && WATER_BEFORE.test(before)) || (after && WATER_AFTER.test(after)));
}

/**
 * True when "تمن" at position `i` means "the price of" rather than 8: the next word is
 * a noun, not a number, a currency or a thousand ("تمن جنيه", "تمن تلاف" stay numbers).
 */
function isPriceOf(words: string[], i: number): boolean {
  const next = words[i + 1];
  if (!next) return false;
  if (/^[،؛,;:!؟?….]$/.test(next)) return false;
  const { core } = stripClitic(next);
  if (isKnownNumberWord(core) || CURRENCY_UNIT.test(core)) return false;
  if (core === "و" || core === "وا") return false;
  if (/^\d/.test(core)) return false;
  return /^[؀-ۿ]/.test(core);
}

/**
 * The rules path normalizes Arabic letters before this parser runs (أ→ا, ة→ه, ئ→ي), so
 * the classical spellings in the lexicon arrive folded: "سبعمائة" reaches us as
 * "سبعمايه", which no key matched. The same sentence then produced two different
 * amounts — "خمسة آلاف وسبعمائة وعشرة" was 5710 on the AI path and 5000 + 10 on the
 * rules path, which the decomposer read as two separate transactions. Folding the keys
 * once keeps one lexicon answering for every spelling of the same word.
 */
function foldKeys(map: Record<string, number>): Record<string, number> {
  const folded: Record<string, number> = {};
  for (const [key, value] of Object.entries(map)) {
    const normalized = normalizeArabic(key);
    if (!(normalized in folded)) folded[normalized] = value;
  }
  return folded;
}

const FOLDED_NUM = foldKeys(numMap);
const FOLDED_MULTIPLIER = foldKeys(multiplierMap);
const FOLDED_RUN_TOGETHER = foldKeys(RUN_TOGETHER);
const FOLDED_FRACTION = foldKeys(FRACTION_MAP);

/** Looks a word up by its literal spelling first, then by its letter-folded form. */
function lookupNumberWord(
  map: Record<string, number>,
  folded: Record<string, number>,
  word: string,
): number | undefined {
  const direct = map[word];
  if (direct !== undefined) return direct;
  return folded[normalizeArabic(word)];
}

const ARABIC_INDIC_DIGITS = /[٠-٩۰-۹]/g;

/** Converts ٠-٩ and ۰-۹ to ASCII. JS \d is ASCII-only, so nothing downstream sees them otherwise. */
export function arabicIndicToAscii(text: string): string {
  return text.replace(ARABIC_INDIC_DIGITS, (d) => {
    const code = d.charCodeAt(0);
    const base = code >= 0x06f0 ? 0x06f0 : 0x0660;
    return String(code - base);
  });
}

/** True when the word alone is a number word, a multiplier, a run-together compound, a fraction or digits. */
export function isKnownNumberWord(word: string): boolean {
  return (
    lookupNumberWord(numMap, FOLDED_NUM, word) !== undefined ||
    lookupNumberWord(multiplierMap, FOLDED_MULTIPLIER, word) !== undefined ||
    lookupNumberWord(RUN_TOGETHER, FOLDED_RUN_TOGETHER, word) !== undefined ||
    lookupNumberWord(FRACTION_MAP, FOLDED_FRACTION, word) !== undefined ||
    isDigitLiteral(word)
  );
}

function stripClitic(word: string): { core: string; hadClitic: boolean } {
  if (word.length > 1 && (word.startsWith("و") || word.startsWith("ب") || word.startsWith("ل"))) {
    const core = word.slice(1);
    if (isKnownNumberWord(core)) return { core, hadClitic: true };
  }
  if (word.length > 2 && word.startsWith("بـ")) {
    return { core: word.slice(2), hadClitic: true };
  }
  return { core: word, hadClitic: false };
}

const ONE_FOLDED = normalizeArabic("واحد");

/** True when the words after position `i` are "و<tens>" or "و <tens>", as in "واحد وعشرين". */
function startsTensCompound(words: string[], i: number): boolean {
  const isTens = (token: string | undefined) => {
    if (!token) return false;
    const value = lookupNumberWord(numMap, FOLDED_NUM, token);
    return value !== undefined && value >= 20 && value <= 90 && value % 10 === 0;
  };
  const next = words[i + 1];
  if (!next) return false;
  if (next === "و") return isTens(words[i + 2]);
  return next.startsWith("و") && isTens(next.slice(1));
}

/** Currency words act as the unit "one" for a bare fraction: "جنيه ونص" is 1.5. */
const CURRENCY_UNIT = /^[وبل]?(?:ـ)?(?:ال)?(?:جنيه|جنية|جنيهات|ج)$/;

/**
 * True when a currency word, a thousand/million, punctuation or the end of the text follows position `i`:
 * "مية وواحد جنيه", "مية وواحد ألف".
 */
function endsAmount(words: string[], i: number): boolean {
  const next = words[i + 1];
  if (!next || /^[،؛,;:!؟?….]$/.test(next)) return true;
  const { core } = stripClitic(next);
  return CURRENCY_UNIT.test(core) || lookupNumberWord(multiplierMap, FOLDED_MULTIPLIER, core) !== undefined;
}

function isDigitLiteral(word: string): boolean {
  return /^\d+(?:[.,]\d+)*$/.test(word) && Number.isFinite(parseNumericLiteral(word));
}

/**
 * Reads a written number, deciding what a comma means.
 *
 * `replace(",", ".")` was a thousand-fold error on money: "دفعت 1,500" recorded as
 * 1.5 EGP. Egyptian writing uses the comma as a thousands separator, and it is
 * distinguishable — a decimal comma is never followed by exactly three digits, and a
 * thousands comma always is.
 *
 * Exported because `entity-extractor` had already worked this out and implemented it
 * separately. Two implementations of one rule is how the wrong one wins.
 */
export function parseNumericLiteral(word: string): number {
  const value = arabicIndicToAscii(word.trim()).replace(/٫/g, ".").replace(/٬/g, ",");
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(value)) return Number(value.replace(/,/g, ""));
  if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(value)) return Number(value.replace(/\./g, "").replace(",", "."));
  if (/^\d+(?:[.,]\d+)?$/.test(value)) return Number(value.replace(",", "."));
  return Number.NaN;
}

function digitValue(word: string): number {
  return parseNumericLiteral(word);
}

// ─── Accumulator ───────────────────────────────────────────────────

/**
 * Builds one number from a run of tokens.
 *
 * Additive composition ("ميتين" + "خمسين" = 250) is how Arabic numerals work, but it
 * must not be applied to two digit literals: "دفعت 100 و100" is two payments, and
 * summing them to 200 both loses a transaction and invents an amount.
 */
class NumberAccumulator {
  private total = 0;
  private segment = 0;
  private active = false;
  private lastWasDigitLiteral = false;

  get isActive(): boolean {
    return this.active;
  }

  /** Returns true when the token was consumed as part of the current number. */
  addWord(value: number): boolean {
    // "خمس مية" is 500, not 105: a spoken unit before a bare hundred multiplies it.
    if (value === 100 && this.segment >= 2 && this.segment <= 9 && !this.lastWasDigitLiteral) {
      this.segment *= 100;
      this.active = true;
      return true;
    }
    this.segment += value;
    this.active = true;
    this.lastWasDigitLiteral = false;
    return true;
  }

  /** Digit literals never chain with one another. Returns false if a flush is needed first. */
  canAddDigit(): boolean {
    return !this.lastWasDigitLiteral;
  }

  addDigit(value: number): void {
    this.segment += value;
    this.active = true;
    this.lastWasDigitLiteral = true;
  }

  addMultiplier(value: number): void {
    const hasCoefficient = this.segment !== 0 || this.lastWasDigitLiteral;
    this.segment = hasCoefficient ? this.segment * value : value;
    this.total += this.segment;
    this.segment = 0;
    this.active = true;
    this.lastWasDigitLiteral = false;
  }

  addFraction(value: number): void {
    const base = this.segment !== 0 ? this.segment : this.total;
    // "ألفين ونص" is 2,500: the fraction applies to the magnitude of what came before.
    const unit = magnitudeUnit(base);
    this.segment += unit * value;
    this.lastWasDigitLiteral = false;
  }

  flush(): number | null {
    if (!this.active) return null;
    const value = this.total + this.segment;
    this.total = 0;
    this.segment = 0;
    this.active = false;
    this.lastWasDigitLiteral = false;
    return value;
  }
}

/** "ألفين ونص" -> half of a thousand; "جنيه ونص" -> half of one. */
function magnitudeUnit(base: number): number {
  if (base >= 1_000_000) return 1_000_000;
  if (base >= 1000) return 1000;
  if (base >= 100) return 100;
  return 1;
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}

// ─── Public API ────────────────────────────────────────────────────

export function parseArabicNumbers(text: string): string {
  if (!text) return text;

  let processed = arabicIndicToAscii(text).replace(/٫/g, ".").replace(/٬/g, ",");
  // Separate digits glued to a spoken multiplier ("33ألف", "5مليون") so they compose as one number.
  processed = processed.replace(/(\d)(?=(?:ألفين|الفين|ألف|الف|آلاف|الاف|ألاف|تلاف|تلآف|مليونين|مليون|ملايين|باكوين|باكو)\b)/g, "$1 ");

  // Punctuation must not hide a number word. Tokenizing on whitespace alone left
  // "وخمسين،" as one token that matched nothing, so "تلتمية وخمسين،" composed to 300 and
  // dropped the fifty — in any sentence with a comma, which is most spoken narratives.
  // The digit guards keep a thousands comma ("1,250") and a decimal inside a literal.
  processed = processed.replace(/(?<!\d)([،؛,;:!؟?…])(?!\d)/g, " $1 ");
  // A full stop is spaced out unless it sits between two digits, so "ميتين وتلاتين."
  // and "500." are read while "50.75" keeps its decimal point.
  processed = processed.replace(/(?<!\d)\.|\.(?!\d)/g, " . ");

  // Multi-word lexicon entries ("خمسة عشر") must resolve before tokenizing.
  for (const [key, value] of Object.entries(numMap)) {
    if (key.includes(" ")) {
      processed = processed.replace(new RegExp(`(^|\\s)${key}(?=\\s|$)`, "g"), `$1${value}`);
    }
  }

  const words = processed.split(/\s+/);
  const out: string[] = [];
  const acc = new NumberAccumulator();

  const flushInto = (): void => {
    const value = acc.flush();
    if (value !== null) out.push(formatNumber(value));
  };

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (!word) continue;

    const { core, hadClitic } = stripClitic(word);
    const fraction = lookupNumberWord(FRACTION_MAP, FOLDED_FRACTION, core);
    const joinedFraction = hadClitic ? word.startsWith("و") : words[i - 1] === "و";

    // A fraction can name its scale explicitly: "نص مليون", "اتنين ونص ألف".
    if (fraction !== undefined && words[i + 1]) {
      const next = words[i + 1];
      const scale = lookupNumberWord(multiplierMap, FOLDED_MULTIPLIER, next);
      if (scale !== undefined) {
        if (!joinedFraction) flushInto();
        // Egyptian "تلت تلاف" counts three thousands, while "تلت ألف" is a third.
        const countsThree = normalizeArabic(core) === "تلت" && /^(?:الاف|تلاف|ملايين)$/.test(normalizeArabic(next));
        acc.addWord(countsThree ? 3 : fraction);
        acc.addMultiplier(scale);
        i++;
        continue;
      }
    }

    // A fraction joined by waw continues the number: "ألفين ونص" is 2,500.
    if (joinedFraction && fraction !== undefined) {
      if (acc.isActive) {
        acc.addFraction(fraction);
        continue;
      }
      // "بجنيه ونص" — no number yet, but the preceding currency word is the unit.
      const prev = words[i - 1];
      if (prev && CURRENCY_UNIT.test(stripClitic(prev).core)) {
        out.pop();
        acc.addWord(1 + fraction);
        continue;
      }
    }

    // A fraction standing before the currency is the amount itself: "بنص جنيه" is 0.5.
    if (fraction !== undefined && !acc.isActive) {
      const next = words[i + 1];
      if (next && CURRENCY_UNIT.test(stripClitic(next).core)) {
        acc.addWord(fraction);
        continue;
      }
    }

    const runTogether = RUN_TOGETHER[core];
    if (runTogether !== undefined) {
      flushInto();
      acc.addWord(runTogether);
      continue;
    }

    if (isDigitLiteral(core)) {
      const value = digitValue(core);
      if (!acc.canAddDigit()) {
        // Two digit literals in a row are two separate amounts, not a sum.
        flushInto();
      }
      acc.addDigit(value);
      continue;
    }

    const multiplier = lookupNumberWord(multiplierMap, FOLDED_MULTIPLIER, core);
    if (multiplier !== undefined) {
      acc.addMultiplier(multiplier);
      continue;
    }

    const spokenHundred = /^المي[ةه]$/.test(core) && startsTensCompound(words, i + 1) &&
      (lookupNumberWord(numMap, FOLDED_NUM, words[i + 1]) ?? (normalizeArabic(words[i + 1]) === ONE_FOLDED ? 1 : 0)) > 0;
    if (core === "مية" || core === "ميه" || spokenHundred) {
      if (!isWaterMention(words, i)) {
        acc.addWord(100);
        continue;
      }
      // Water: the letter-folded lexicon also knows "ميه" (from "مئة"), so it must not
      // be looked up below — "ازازة مية 10" was read as 110.
      flushInto();
      out.push(word);
      continue;
    }

    // "تمن" is 8 only as a number: "دفعت تمن الأكل 50" names the price of the food.
    if ((core === "تمن" || core === "ثمن") && isPriceOf(words, i)) {
      flushInto();
      out.push(word);
      continue;
    }

    const word_ = lookupNumberWord(numMap, FOLDED_NUM, core);
    if (word_ !== undefined) {
      acc.addWord(word_);
      continue;
    }

    // "واحد" stays out of the lexicon ("واحد صاحبي" is a person), but "واحد وخمسين" is 51:
    // leaving it out read "دفعت واحد وخمسين جنيه" as 50, a pound lost on every such amount.
    const joinedOne = word.startsWith("و") && normalizeArabic(word.slice(1)) === ONE_FOLDED;
    const isOne = normalizeArabic(word) === ONE_FOLDED || joinedOne;
    if (isOne && startsTensCompound(words, i)) {
      acc.addWord(1);
      continue;
    }
    // "مية وواحد جنيه" is 101: a joined one closes a number when the amount ends there.
    if (joinedOne && acc.isActive && endsAmount(words, i)) {
      acc.addWord(1);
      continue;
    }

    // A bare waw between two numbers keeps the composition open ("مية و خمسين").
    if (word === "و" || word === "وا") {
      const next = words[i + 1];
      if (next) {
        const { core: nextCore } = stripClitic(next);
        const continues =
          lookupNumberWord(numMap, FOLDED_NUM, nextCore) !== undefined ||
          lookupNumberWord(multiplierMap, FOLDED_MULTIPLIER, nextCore) !== undefined ||
          RUN_TOGETHER[nextCore] !== undefined ||
          FRACTION_MAP[nextCore] !== undefined;
        if (continues && acc.isActive) continue;
      }
    }

    flushInto();
    out.push(word);
  }

  flushInto();
  // Re-attach the punctuation that was spaced out for tokenizing.
  return out.join(" ")
    .replace(/\b(\d+(?:\.\d+)?)\s+(?:إلا|الا)\s+(\d+(?:\.\d+)?)\b/g,
      (whole, base: string, deduction: string) => Number(base) > Number(deduction)
        ? formatNumber(Number(base) - Number(deduction)) : whole)
    .replace(/ +([،؛,;:!؟?….])/g, "$1");
}
