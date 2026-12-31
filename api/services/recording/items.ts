/**
 * A reading as the items the apps already know how to show and save.
 *
 * The understanding engine answers in taxonomy v2 with the nature of the money apart from its
 * purpose; the apps and the save procedures take `ParsedTransaction`s with today's category
 * names, row type and direction. Each item keeps what the engine read in `reading`, so a save
 * can be enriched from the server's own copy of it later (`saved-reading.ts`). Pure.
 */
import { randomUUID } from "node:crypto";
import type { Understanding, UnderstoodEvent } from "../../lib/understanding/engine";
import { foldForMatch, normalizeNumbersForMatching, numberMentions } from "../../lib/understanding/numbers";
import { TAXONOMY_VERSION } from "../../../contracts/taxonomy";
import { meansAnother } from "../../lib/relationship-normalizer";
import { personResolver } from "../../lib/understanding/reading-context";
import type { PromptPerson } from "../../lib/understanding/prompt";
import { purposeLabelsFor } from "./saved-reading";
import type { ParseDecision, ReadingSummary, RecordedItem } from "./types";

/** The save procedures' limits on a named person (`expense.create`, `expense.batchCreate`). */
const PERSON_NAME_MAX = 60;
const PERSON_RELATION_MAX = 40;

export const CLEAN_CONFIDENCE = 100;
export const SHOWN_CONFIDENCE = 60;

export interface ItemContext {
  /** The user's people as the reading context offered them: a named one is saved under their own name. */
  people: readonly PromptPerson[];
  /** Wallet names by id from the reading context, so draft cards and confirmations can show the matched account. */
  walletNames?: ReadonlyMap<number, string>;
  /** Set in business mode when the user has an active business. */
  businessId?: number | null;
  /** Current Cairo business day ("YYYY-MM-DD"): a sentence naming today keeps the real instant instead of noon UTC. */
  today?: string;
  /** Current instant used when `event.date === ctx.today`. */
  now?: Date;
}

export function readingSummaryOf(event: UnderstoodEvent): ReadingSummary {
  return {
    category: event.category,
    sub: event.sub,
    taxonomyVersion: TAXONOMY_VERSION,
    kind: event.kind,
    flow: event.flow,
    commitmentId: event.commitmentId,
    commitmentDueDay: event.commitmentDueDay,
    installments: event.installments,
    walletId: event.walletId,
    flags: [...event.flags],
  };
}

/** One event as one item. Events without an amount have no item: the question or the review covers them. */
export function toParsedItem(event: UnderstoodEvent, ctx: ItemContext, sentenceReasons: readonly string[] = []): RecordedItem {
  const reasons = [...new Set([...sentenceReasons, ...event.reasons])];
  const clean = reasons.length === 0;
  const item: RecordedItem = {
    readingItemId: randomUUID(),
    amount: event.amount,
    category: event.stored.category,
    subCategory: event.stored.subCategory,
    description: event.what || event.quote,
    type: event.stored.type,
    confidence: clean ? CLEAN_CONFIDENCE : SHOWN_CONFIDENCE,
    currency: "EGP",
    needsReview: !clean,
    parsedBy: "ai",
    clause: event.quote,
    reading: readingSummaryOf(event),
  };
  if (event.stored.direction) item.direction = event.stored.direction;
  if (event.walletId !== null && ctx.walletNames) {
    const walletName = ctx.walletNames.get(event.walletId);
    if (walletName) item.walletName = walletName;
  }
  const purposeLabels = purposeLabelsFor(event);
  if (purposeLabels) item.purposeLabels = purposeLabels;
  if (!clean) item.reviewReasons = reasons;
  // When the sentence named today, keep the real instant so wallet balances observe the real order;
  // earlier days carry noon UTC of that Cairo day.
  if (event.date) {
    item.date = ctx.today && event.date === ctx.today
      ? (ctx.now ?? new Date()).toISOString()
      : `${event.date}T12:00:00.000Z`;
  }

  const found = event.person ? personResolver(ctx.people)(event.person) : undefined;
  // «محمد صاحبي» is not the محمد kept as a brother: what the sentence says stands.
  const known = found && meansAnother(found.relation, event.personRelation) ? undefined : found;
  const name = (known?.name ?? event.person).trim().slice(0, PERSON_NAME_MAX);
  const relation = (known?.relation ?? event.personRelation ?? "").trim().slice(0, PERSON_RELATION_MAX);
  if (name) item.person_mentioned = name;
  if (name && relation) item.person_relationship = relation;

  // Everything earned or spent in work mode is the business's, whatever its category (the shop's electricity, lunch for
  // the staff). Money lent, borrowed or moved between accounts stays personal, where people's balances are kept.
  if (ctx.businessId && event.stored.type !== "transfer") {
    item.businessId = ctx.businessId;
    if (event.businessCategory && (event.category === "work" || event.category === "business_income")) item.subCategory = event.businessCategory;
  }
  return item;
}

export function toParsedItems(understanding: Pick<Understanding, "outcome" | "events" | "reasons">, ctx: ItemContext): RecordedItem[] {
  if (understanding.outcome === "ask") return [];
  return understanding.events.filter((event) => event.amount > 0).map((event) => toParsedItem(event, ctx, understanding.reasons));
}

const quoteKey = (text: string) => foldForMatch(normalizeNumbersForMatching(text));

function uniqueQuoteSpan(sentence: string, quote: string): { start: number; end: number } | null {
  if (!quote) return null;
  let found: { start: number; end: number } | null = null;
  for (let start = sentence.indexOf(quote); start >= 0; start = sentence.indexOf(quote, start + 1)) {
    const end = start + quote.length;
    const before = sentence[start - 1];
    const attached = (before === "و" || before === "ف") && (start === 1 || sentence[start - 2] === " ");
    if (start > 0 && before !== " " && !attached) continue;
    if (end < sentence.length && sentence[end] !== " ") continue;
    if (found) return null;
    found = { start: attached ? start - 1 : start, end };
  }
  return found;
}

const missingAmountReason = (reason: string) => reason === "amount_missing" || reason === "model_doubt:amount";

/** A split is safe only when the rest of the reading would pass the normal save policy on its own. */
export function splitMissingAmounts(
  understanding: Understanding,
  ctx: ItemContext & { sentence: string },
): { ready: RecordedItem[]; missing: string[] } | null {
  if (
    understanding.outcome !== "show" || understanding.source !== "model" ||
    understanding.usage.degradedSchema || understanding.problems.length ||
    !understanding.reasons.includes("amount_missing") ||
    understanding.reasons.some(reason => reason !== "amount_missing" && !(reason === "model_asked" && understanding.askAbout === "amount")) ||
    (understanding.askAbout !== undefined && understanding.askAbout !== "amount") ||
    (understanding.question && understanding.askAbout !== "amount")
  ) return null;

  const sentence = quoteKey(ctx.sentence);
  const quotes = [...understanding.events, ...understanding.ignored].map(({ quote }) => uniqueQuoteSpan(sentence, quoteKey(quote)));
  if (quotes.some((span) => span === null)) return null;
  const ordered = quotes.flatMap((span) => span ? [span] : []).sort((a, b) => a.start - b.start);
  if (ordered.some((span, index) => index > 0 && ordered[index - 1].end > span.start)) return null;

  const ready: UnderstoodEvent[] = [];
  const missing: string[] = [];
  const commitments = new Set<number>();
  for (const event of understanding.events) {
    if (event.commitmentId !== null) {
      if (commitments.has(event.commitmentId)) return null;
      commitments.add(event.commitmentId);
    }
    if (Number.isFinite(event.amount) && event.amount > 0 && event.doubt === "none" && !event.flags.length && !event.reasons.length) {
      ready.push(event);
    } else if (
      event.amount === 0 && (event.doubt === "none" || event.doubt === "amount") &&
      event.flags.includes("amount_missing") && event.flags.every(missingAmountReason) &&
      event.reasons.every(missingAmountReason) && numberMentions(event.quote).length === 0
    ) {
      missing.push(event.quote);
    } else {
      return null;
    }
  }
  return ready.length && missing.length ? { ready: ready.map((event) => toParsedItem(event, ctx)), missing } : null;
}

/**
 * The decision the apps act on. `skipClarification` (the admin's sandbox) never opens a
 * question: what could be read is shown, and nothing readable is an empty review.
 */
export function decisionOf(outcome: Understanding["outcome"], skipClarification = false): ParseDecision {
  if (outcome === "save") return "auto_save";
  if (outcome === "show") return "review";
  return skipClarification ? "review" : "clarify";
}

/** 0 for a question, else the weakest item's confidence, as the pipeline reports it. */
export function overallConfidenceOf(decision: ParseDecision, items: readonly RecordedItem[]): number {
  if (decision === "clarify" || items.length === 0) return 0;
  return Math.min(...items.map((item) => item.confidence));
}
