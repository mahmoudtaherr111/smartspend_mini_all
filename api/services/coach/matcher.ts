/**
 * Which commitment a recorded payment pays, decided by fixed rules, never by a model (docs/decisions/0051).
 *
 * A payment is linked on its own only when all five hold:
 *   1. exactly one commitment could take it, and no other commitment shows any sign of it; a commitment whose own
 *      amount differs from the payment does not compete with one whose amount is exactly it (two Netflix plans);
 *   2. a strong identifier names it: the commitment's own name in any script and spelling (`sameName`), a phrase the
 *      user confirmed before, the very person it is with, or for rent the word «إيجار» itself (the landlord's name is
 *      rarely in the message);
 *   3. the amount is what is due, exactly (or a whole number of installments the sentence says); a repayment of a debt
 *      by its very person may be any part of what is left, over its installments in order; a bill whose
 *      amount varies takes any amount, and a subscription or bill whose price moved by at most 15% takes the new
 *      price (`pin`: that date's amount becomes what was paid, and the caller says the price changed);
 *   4. the direction and kind fit (the caller filters with `canPayCashflow`);
 *   5. the due date is open: up to ten days before it (any time for a debt repaid by its person), or any time after while unpaid. The date paid is the open one
 *      nearest the payment within ten days either way, so one missed month never shifts the months after it; with
 *      none that near, the oldest open one (a late payment).
 * Anything short of that with some sign of a commitment is a question with buttons; no sign at all is silence.
 *
 * Pure: the caller loads the rows and the open due dates. Text is compared as normalized tokens, never logged.
 */
import { westernDigits } from "../../../contracts/arabic-text";
import Decimal from "decimal.js";
import { normalizeArabic } from "../../lib/unified-normalizer";
import { buildBrandIndex, findBrand } from "../../lib/names/brand-names";
import { sameName } from "../../lib/names/name-key";
import { addDays } from "./schedule";

export interface MatchPayment {
  id: number;
  /** A magnitude in pounds. */
  amount: number | string;
  /** Description and the sentence it came from. */
  text: string;
  contactId: number | null;
  /** Cairo day of the payment. */
  day: string;
  /** The bank or wallet a captured message came from, normalized ("cib", "vf-cash"). */
  sender?: string | null;
  /**
   * The reading's proposed commitment, resolved from the owner's log.
   * It can suggest a question but does not prove which obligation was paid.
   */
  suggestedCashflowId?: number | null;
}

export interface OpenDue {
  dueDay: string;
  effectiveDay: string;
  /** What is still owed; null when unknown. */
  remaining: number | null;
  undated?: boolean;
  /** The amount is an estimate (a bill that varies): any amount pays it. */
  estimated?: boolean;
}

export interface MatchCommitment {
  id: number;
  title: string;
  kind: string;
  contactId: number | null;
  contactName?: string | null;
  beneficiaryName?: string | null;
  provider?: string | null;
  /** Other names of the same thing: a known subscription's English and Arabic names and statement tokens. */
  aliases?: string[];
  hints: Array<{ kind: string; value: string; weight: number }>;
  /** Open due dates, oldest first. */
  open: OpenDue[];
}

export interface Allocation {
  cashflowId: number;
  dueDay: string;
  amount: number;
}

export type MatchDecision =
  | {
    status: "linked";
    cashflowId: number;
    allocations: Allocation[];
    /** The paid date's amount becomes what was paid: a bill that varies, or a price that moved (`priceChange`). */
    pin?: { dueDay: string; amount: number };
    /** The subscription's price moved: what it was and what was paid. */
    priceChange?: { from: number; to: number };
  }
  | { status: "ask"; candidates: Array<{ cashflowId: number; dueDay: string; amount: number | null }> }
  | { status: "none" };

/** Words that say nothing about which commitment: paying verbs, money, prepositions. */
const STOP = new Set([
  "دفعت", "دفع", "دفعنا", "ادفع", "هدفع", "سددت", "سدد", "سداد", "تسديد", "دفعه", "دفعة",
  "جنيه", "جنية", "جنيهات", "ج", "جم", "egp", "le", "الف", "آلاف", "الاف", "مية", "ميه", "مليون",
  "في", "من", "علي", "على", "عن", "الى", "الي", "ل", "و", "ب", "مع", "بتاع", "بتاعت", "بتاعه", "ده", "دي", "النهارده", "امبارح",
  "انا", "احنا", "شهر", "الشهر", "النهاردة",
  // Renewing and paying said other ways: they name no commitment, so a learned phrase never needs them again.
  "جددت", "تجديد", "اتجدد", "اتجددت", "اتدفع", "اتدفعت", "اتخصم", "اتخصمت", "اشتركت", "مني", "ليا", "حولت", "بعت",
]);

/** A price that moved by at most this share is still the same subscription or bill (decision 2 of the 2026-12 plan). */
const PRICE_DRIFT = new Decimal("0.15");
/** Kinds whose price moves from time to time without being a different thing. */
const PRICED_KINDS = new Set(["subscription", "bill"]);
/** The word that names rent whoever the landlord is. */
const RENT_WORDS = new Set(["ايجار", "اجار", "rent"]);
/** Words that can accompany «إيجار» and still mean the home rent (not a car, shop or pitch). */
const HOME_RENT_WORDS = new Set([
  "شقه", "شقتي", "شقتنا", "بيت", "بيتي", "بيتنا", "منزل", "سكن", "سكني", "صاحب", "مالك",
  "apartment", "flat", "home", "house", "housing",
  "يناير", "فبراير", "مارس", "ابريل", "مايو", "يونيو", "يونيه", "يوليو", "يوليه", "اغسطس", "سبتمبر", "اكتوبر", "نوفمبر", "ديسمبر",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
]);

/**
 * Whether a sentence that contains «إيجار» names nothing other than home rent, a month, or this rent's own title /
 * landlord. «ايجار العربية في الساحل», «ايجار المحل» or «ايجار ملعب الكورة» carry other nouns, so they ask instead of
 * auto-linking to home rent.
 */
function isHomeRentOnly(tokens: string[], commitment: MatchCommitment): boolean {
  const allowed = new Set<string>([
    ...RENT_WORDS,
    ...HOME_RENT_WORDS,
    ...matchTokens(commitment.title),
    ...matchTokens(commitment.contactName ?? ""),
    ...matchTokens(commitment.beneficiaryName ?? ""),
    ...matchTokens(commitment.provider ?? ""),
  ]);
  for (const token of tokens) {
    if (/^\d+$/.test(token)) continue;
    if (said(token, allowed)) continue;
    if (token.length >= 3 && /^[وبلف]/u.test(token)) {
      const stripped = token.slice(1).replace(/^(ال)(?=\p{L}{3,})/u, "");
      if (said(stripped, allowed)) continue;
    }
    return false;
  }
  return true;
}

/** Kinds whose name is an ordinary noun ("الشقة", "التلاجة"): the sentence must also say it is an installment. */
const INSTALLMENT_KINDS = new Set(["installment", "loan", "property"]);
const INSTALLMENT_CUES = new Set(["قسط", "اقساط", "قسطين", "تقسيط", "مقدم"]);

/**
 * What to say when paying a commitment, shown on its page: the cue word comes first for an installment kind whose name
 * lacks it ("التلاجة" → "دفعت قسط التلاجة"), since the matcher needs it there.
 */
export function sayHintOf(kind: string, title: string): string {
  const name = title.trim();
  const hasCue = matchTokens(name).some((word) => INSTALLMENT_CUES.has(word));
  return INSTALLMENT_KINDS.has(kind) && !hasCue ? `دفعت قسط ${name}` : `دفعت ${name}`;
}

/** Generic words of a commitment's name: they do not tell two commitments apart. */
const GENERIC = new Set(["قسط", "اقساط", "قسطين", "التزام", "مصاريف", "مصروف", "مصروفات", "فاتوره", "اشتراك", "دفعه", "سداد"]);

/** "قسطين", "شهرين", "2 قسط": how many installments a sentence says it pays. */
function statedCount(tokens: string[]): number {
  if (tokens.some((token) => token === "قسطين" || token === "شهرين")) return 2;
  const words: Record<string, number> = { "اتنين": 2, "تلات": 3, "تلاته": 3, "ثلاث": 3, "تلاتة": 3, "اربع": 4, "اربعه": 4 };
  for (let index = 0; index < tokens.length - 1; index += 1) {
    const next = tokens[index + 1];
    if (next !== "اقساط" && next !== "قسط" && next !== "شهور") continue;
    const count = Number(tokens[index]) || words[tokens[index]];
    if (count >= 2 && count <= 12) return count;
  }
  return 1;
}

/**
 * The tokens of a text, plus each long word without a fused «و» «ب» «ل» «ف» in front ("لماما" also reads "ماما",
 * "ونتفليكس" also "نتفليكس"). Extra readings only add chances to name a commitment; they never remove one.
 */
function readingsOf(tokens: string[]): string[] {
  const out = [...tokens];
  for (const token of tokens) {
    if (token.length >= 4 && /^[وبلف]/u.test(token)) out.push(token.slice(1).replace(/^(ال)(?=\p{L}{3,})/u, ""));
  }
  return out;
}

/** Normalized tokens: no diacritics or digit groups, the article and common prefixes off, stop words out. */
export function matchTokens(text: string): string[] {
  return westernDigits(normalizeArabic(text))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    // The article and its fused prepositions, only when a real word stays ("فاليو" keeps its letters).
    .map((token) => token.replace(/^(وال|بال|لل|ال)(?=\p{L}{3,})/u, ""))
    .filter((token) => token.length > 0 && !STOP.has(token));
}

const tokensIn = (needle: string[], hay: Set<string>) => needle.length > 0 && needle.every((token) => hay.has(token));

/** A word of the text that is this name's word, in any script and spelling («شاهد», "shahid", «نتفلكس», "netflx"). */
const said = (token: string, words: Set<string>) => words.has(token) || [...words].some((word) => sameName(token, word));

/** A name's words all appear in the text, however the person spells them (`sameName`, decision 0065). */
function namedIn(name: string, words: Set<string>): boolean {
  const tokens = matchTokens(name).filter((token) => !GENERIC.has(token));
  return tokens.length > 0 && tokens.every((token) => said(token, words));
}

/**
 * The commitment's names said as a run of words, however the words are split or joined (decision 0074): a commitment
 * "ChatGPT" is paid by «دفعت شات جي بي تي 1000», and «شات جي بي تي» by "CHATGPT". Word-by-word `namedIn` cannot see
 * these, since one side has one word and the other four.
 */
function runNamed(names: readonly string[], text: string): boolean {
  const [first, ...rest] = names.filter((name) => name.trim());
  if (!first || !text.trim()) return false;
  const index = buildBrandIndex([{ slug: "it", kind: "it", name: first, nameAr: first, aliases: rest, status: "active" }]);
  // The person already has the commitment, so its name may be an everyday word («شاهد»), as in `namedIn`.
  return findBrand(index, text, { kinds: ["it"], cued: true }) !== null;
}

/**
 * The phrase a confirmed payment teaches: its naming words only (no numbers, no paying or renewing verbs, no generic
 * words such as «اشتراك»), sorted, at most 160 characters. «جددت اشتراك شاهد» teaches «شاهد», so next month's «دفعت
 * شاهد» finds it.
 */
export function learnedPhrase(text: string): string | null {
  const tokens = [...new Set(matchTokens(text).filter((token) => !/^\d+$/.test(token) && !GENERIC.has(token)))].sort();
  const phrase = tokens.join(" ").slice(0, 160).trim();
  return phrase.length >= 2 ? phrase : null;
}

const commitmentPersonMatched = (commitment: MatchCommitment, payment: MatchPayment) =>
  commitment.contactId != null && payment.contactId === commitment.contactId;

interface Scored {
  commitment: MatchCommitment;
  strong: boolean;
  score: number;
  suggested: boolean;
  eligible: OpenDue[];
}

const cents = (value: number | string) => new Decimal(value).toDecimalPlaces(2);

const daysApart = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

/**
 * Rule 5's date: the open one nearest the payment within ten days either way (ties to the earlier), else the oldest
 * open one. A monthly charge pays its own month even when an earlier month was never recorded.
 */
function nearestOpen(eligible: OpenDue[], day: string): OpenDue | undefined {
  const near = eligible
    .filter((due) => !due.undated && daysApart(due.effectiveDay, day) <= 10)
    .sort((a, b) => daysApart(a.effectiveDay, day) - daysApart(b.effectiveDay, day) || a.effectiveDay.localeCompare(b.effectiveDay));
  return near[0] ?? eligible[0];
}

function score(commitment: MatchCommitment, payment: MatchPayment, tokens: string[], words: Set<string>): Scored {
  // Rule 5: open, up to ten days early or any time late; an undated debt is always open.
  const latest = addDays(payment.day, 10);
  const byPerson = commitment.kind === "debt" && commitmentPersonMatched(commitment, payment);
  const eligible = commitment.open.filter((due) => due.undated || byPerson || due.effectiveDay <= latest);
  let strong = false;
  let total = 0;
  if (commitment.contactId != null && payment.contactId === commitment.contactId) {
    strong = true;
    total += 3;
  }
  const rentExtraNoun = commitment.kind === "rent" && !isHomeRentOnly(tokens, commitment);
  for (const hint of commitment.hints) {
    if (hint.weight <= 0) continue;
    if (hint.kind === "phrase" && tokensIn(hint.value.split(" "), words)) {
      const hintTokens = new Set(hint.value.split(" "));
      const rentCovered = !rentExtraNoun || tokens.every((token) => /^\d+$/.test(token) || said(token, hintTokens));
      if (rentCovered) {
        strong = true;
        total += 3;
      }
    }
    if (hint.kind === "sender" && payment.sender && hint.value === payment.sender) {
      // A bank's sender can be shared by every payment it reports.
      total += 1;
    }
  }
  const titleTokens = matchTokens(commitment.title).filter((token) => !GENERIC.has(token));
  // An installment is named only with the word "قسط": "دهان الشقة" is not the flat's installment, "دفعت قسط الشقة" is.
  const needsCue = INSTALLMENT_KINDS.has(commitment.kind) && ![...words].some((word) => INSTALLMENT_CUES.has(word));
  const suggested = payment.suggestedCashflowId === commitment.id && !needsCue;
  if (!needsCue && (namedIn(commitment.title, words) || (commitment.aliases ?? []).some((alias) => namedIn(alias, words))
    || runNamed([commitment.title, ...(commitment.aliases ?? [])], payment.text))) {
    // Rent titles like «إيجار» or «إيجار الشقة» must still pass `isHomeRentOnly` so extra nouns or other landlords
    // («إيجار شقة الساحل», «إيجار المحل», «إيجار الشقة لعم أحمد») ask instead of auto-linking.
    if (rentExtraNoun) {
      total += 1;
    } else {
      strong = true;
      total += 3;
    }
  } else if (commitment.kind === "rent" && [...RENT_WORDS].some((word) => words.has(word))) {
    // «دفعت الإيجار» names the home rent only when nothing else follows it besides home words, the month or the
    // landlord; «ايجار العربية» or «ايجار المحل» is a weaker sign that asks rather than auto-linking.
    if (!rentExtraNoun) {
      strong = true;
      total += 3;
    } else {
      total += 1;
    }
  } else if (titleTokens.some((token) => said(token, words))) {
    total += 1;
  }
  const beneficiary = matchTokens(commitment.beneficiaryName ?? "");
  if (tokensIn(beneficiary, words)) total += 2;
  const provider = matchTokens(commitment.provider ?? "");
  if (tokensIn(provider, words)) total += 2;
  return { commitment, strong, score: total, suggested, eligible };
}

/** One repayment over a debt's open dates: the nearest first, the ones after it, then the ones before; null when it is more than what is left. */
function repaidOver(debt: MatchCommitment, nearest: OpenDue, amount: Decimal): Allocation[] | null {
  const at = debt.open.indexOf(nearest);
  const parts: Allocation[] = [];
  let left = amount;
  for (const due of [...debt.open.slice(at), ...debt.open.slice(0, at).reverse()]) {
    if (left.lte(0) || due.remaining == null) break;
    const part = Decimal.min(left, cents(due.remaining));
    parts.push({ cashflowId: debt.id, dueDay: due.dueDay, amount: part.toNumber() });
    left = left.minus(part);
  }
  return left.lte(0) ? parts : null;
}

/**
 * The decision for one payment among the commitments the caller already filtered by direction and kind.
 */
export function decideMatch(payment: MatchPayment, commitments: MatchCommitment[]): MatchDecision {
  const tokens = matchTokens(payment.text);
  const all = readingsOf(tokens);
  const words = new Set(all);
  const amount = cents(payment.amount);
  if (amount.lte(0)) return { status: "none" };
  const fits = (due: OpenDue | undefined) => due?.remaining != null && cents(due.remaining).eq(amount);
  const scored = commitments.map((commitment) => score(commitment, payment, tokens, words)).filter((item) => item.eligible.length > 0);
  // Rule 1: among commitments with an equal sign, the one whose amount is exactly the payment comes first.
  const signed = scored.filter((item) => item.score > 0 || item.suggested)
    .map((item) => ({ ...item, nearest: nearestOpen(item.eligible, payment.day)! }))
    .sort((a, b) => b.score - a.score || Number(fits(b.nearest)) - Number(fits(a.nearest)));
  if (!signed.length) return { status: "none" };

  const [top] = signed;
  const count = statedCount(tokens);
  // Several installments at once may run past the ten-day window: they start at the first open one.
  const firstOpen = top.commitment.open.indexOf(top.eligible[0]);
  const due = count > 1 ? top.commitment.open.slice(firstOpen, firstOpen + count) : [top.nearest];
  const allKnown = due.length === count && due.every((item) => item.remaining != null);
  const exact = allKnown && due.reduce((sum, item) => sum.plus(item.remaining!), new Decimal(0)).toDecimalPlaces(2).eq(amount);
  // A debt is repaid in parts: with its very person named, any part up to what is left is certain.
  const debtParts = !exact && top.commitment.kind === "debt" && commitmentPersonMatched(top.commitment, payment)
    ? repaidOver(top.commitment, top.nearest, amount) : null;
  // A bill that varies is paid by whatever it came to this time.
  const varies = count === 1 && due[0]?.estimated === true && !due[0].undated;
  // A subscription or bill whose price moved a little: the same thing at its new price.
  const owed = due[0]?.remaining != null ? cents(due[0].remaining) : null;
  const moved = count === 1 && !exact && !varies && PRICED_KINDS.has(top.commitment.kind) && owed !== null && owed.gt(0)
    && amount.minus(owed).abs().lte(owed.times(PRICE_DRIFT));
  // Rule 1: a rival counts when it has a sign of its own; a word every school shares ("مدرسة") is not one, and a
  // commitment whose own amount is known and differs does not compete with an exact one.
  const rivals = signed.slice(1).filter((item) => (item.strong || item.score >= 2)
    && !(exact && item.nearest.remaining != null && !fits(item.nearest)));
  if (!rivals.length && top.strong && (exact || debtParts || varies || moved)) {
    const repinned = varies || moved;
    return {
      status: "linked",
      cashflowId: top.commitment.id,
      allocations: debtParts ?? (repinned
        ? [{ cashflowId: top.commitment.id, dueDay: due[0].dueDay, amount: amount.toNumber() }]
        : due.map((item) => ({ cashflowId: top.commitment.id, dueDay: item.dueDay, amount: item.remaining! }))),
      ...(repinned ? { pin: { dueDay: due[0].dueDay, amount: amount.toNumber() } } : {}),
      ...(moved ? { priceChange: { from: owed!.toNumber(), to: amount.toNumber() } } : {}),
    };
  }
  // A question only when something points at a commitment: a strong name, or a weaker sign with the amount due.
  const candidates = signed
    .filter((item) => item.strong || item.score >= 2 || fits(item.nearest))
    .slice(0, 3);
  if (!candidates.length) return { status: "none" };
  return {
    status: "ask",
    candidates: candidates.map((item) => ({ cashflowId: item.commitment.id, dueDay: item.nearest.dueDay, amount: item.nearest.remaining })),
  };
}
