/**
 * No number the facts do not back ever reaches the screen, even while the answer streams (GOAL standard 3).
 *
 * The model writes money as a fact reference, `{{f12}}`, and the guard writes the figure from the fact ledger with its
 * unit; a figure it typed itself is held with its sentence until the sentence ends, then let through only when the
 * ledger, the user's own words, or the shape of a date or a small count backs it. A sentence that fails is dropped and
 * counted (never logged as text). Sentences stream one by one: a sentence is the unit that can be held back whole.
 */
import type { FactLedger } from "../voice/brain/facts";
import { extractSpokenNumbers } from "../voice/brain/validator";

/** Figures the way the app writes them: Western digits, thousands apart, piasters only when there are some. */
export function formatAmount(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: Number.isInteger(rounded) ? 0 : 2 });
}

export function formatFact(value: number, unit: string): string {
  switch (unit) {
    case "EGP":
      return `${formatAmount(value)} جنيه`;
    case "EGP/day":
      return `${formatAmount(value)} جنيه في اليوم`;
    case "EGP/month":
      return `${formatAmount(value)} جنيه في الشهر`;
    case "percent":
      return `${formatAmount(value)}%`;
    case "days":
      return `${formatAmount(value)} يوم`;
    case "months":
      return `${formatAmount(value)} شهر`;
    default:
      return formatAmount(value);
  }
}

const ARABIC_DIGITS: Record<string, string> = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9", "٫": ".", "٬": "," };

function westernDigits(text: string): string {
  return text.replace(/[٠-٩٫٬]/g, (char) => ARABIC_DIGITS[char] ?? char);
}

/** The numbers a text states, Western or Arabic digits, with thousands separators and decimals. */
export function writtenNumbers(text: string): Array<{ value: number; index: number; raw: string }> {
  const plain = westernDigits(text);
  const found: Array<{ value: number; index: number; raw: string }> = [];
  for (const match of plain.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)) {
    const value = Number(match[0].replace(/,/g, ""));
    if (Number.isFinite(value)) found.push({ value, index: match.index ?? 0, raw: match[0] });
  }
  return found;
}

const REF = /\{\{\s*(f\d+)\s*\}\}/g;
const SENTENCE_END = /[.!?؟\n]/;

/** A number that is a date, a year, a time or a small count, not a figure to check. */
function isBenign(text: string, number: { value: number; index: number; raw: string }): boolean {
  const plain = westernDigits(text);
  const before = plain.slice(Math.max(0, number.index - 12), number.index);
  const after = plain.slice(number.index + number.raw.length, number.index + number.raw.length + 12);
  if (/^\s*[/:-]\s*\d/.test(after) || /\d\s*[/:-]\s*$/.test(before)) return true; // 15/12, 10:30, 2026-12-15
  if (number.value >= 1990 && number.value <= 2100 && Number.isInteger(number.value)) return true; // a year
  if (/(?:يوم|اليوم|تاريخ|الساعة|ساعة|شهر|سنة)\s*$/.test(before) && number.value <= 31) return true; // يوم 25
  return number.value < 10;
}

export interface GuardStats {
  blockedSentences: number;
  unknownRefs: number;
  checkedNumbers: number;
}

export class NumberGuard {
  private pending = "";
  readonly stats: GuardStats = { blockedSentences: 0, unknownRefs: 0, checkedNumbers: 0 };

  constructor(
    private readonly ledger: FactLedger,
    private readonly emit: (text: string) => void,
  ) {}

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

  /** The index just past the first real sentence end, or -1 when no sentence is complete yet. */
  private sentenceEnd(): number {
    for (let i = 0; i < this.pending.length; i += 1) {
      const char = this.pending[i];
      if (!SENTENCE_END.test(char)) continue;
      if (char === "." && /\d/.test(this.pending[i - 1] ?? "") && /\d/.test(this.pending[i + 1] ?? "")) continue;
      if (char === "." && i === this.pending.length - 1) return -1; // could be a decimal point still arriving
      return i + 1;
    }
    return -1;
  }

  /** Writes a sentence out, its refs filled, or drops it when a figure in it is not backed. */
  private release(sentence: string): void {
    let unknown = false;
    const filled = sentence.replace(REF, (_, ref: string) => {
      const fact = this.ledger.byRef(ref);
      if (!fact) {
        unknown = true;
        return "";
      }
      return formatFact(fact.value, fact.unit);
    });
    if (unknown) {
      this.stats.unknownRefs += 1;
      this.stats.blockedSentences += 1;
      return;
    }
    // Only the numbers the model typed itself are checked; the refs it used are the ledger's own.
    const typed = sentence.replace(REF, " ");
    const approximate = /حوالي|تقريب|يعني حوالي|أكتر من|اكتر من|أقل من|اقل من/.test(typed);
    for (const number of writtenNumbers(typed)) {
      if (isBenign(typed, number)) continue;
      this.stats.checkedNumbers += 1;
      if (!this.ledger.allows(number.value, approximate)) {
        this.stats.blockedSentences += 1;
        return;
      }
    }
    if (filled) this.emit(filled);
  }
}

/** Notes the user's own numbers (digits, Arabic words, and multipliers like «33 ألف» or «خمسمية») so the answer may repeat them. */
export function noteUserNumbers(ledger: FactLedger, text: string): void {
  for (const number of writtenNumbers(text)) ledger.noteUserValue(number.value);
  for (const number of extractSpokenNumbers(text)) ledger.noteUserValue(number.value);
}
