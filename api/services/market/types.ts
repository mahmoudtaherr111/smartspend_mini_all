/**
 * The market service's public shapes. A fact is a number with the page it came from and the time it was looked up;
 * the service never returns a number without both, and never a recommendation (decision 0072).
 */
import type { MarketKind } from "../../../contracts/market";

export type { MarketKind };

export interface MarketQuoteInput {
  kind: MarketKind;
  /** gold: gold_24k | gold_21k | gold_18k | gold_pound | ounce (none = all). fx: usd | eur | sar | gbp | aed | kwd. */
  asset?: string;
  /** fx and certificates: a bank by name (NBE, بنك مصر, CIB...). */
  bank?: string;
  /** egx: an index (EGX30) or a stock, fund or ticker by name. */
  symbol?: string;
}

export interface MarketCallContext {
  identity: { userId: number; userType: string };
  /** Where the lookup came from, so its cost is attributed to that channel's budget. */
  channel?: "voice" | "chat" | "whatsapp";
  signal?: AbortSignal;
  /** The call's id, so the per-call quota counts one call's lookups together. */
  callId?: string;
  /** What is left of the user's daily AI cost cap in USD, when the caller knows it; a lookup that may cost more is refused. */
  budgetRemainingUsd?: number;
  /** For tests. */
  now?: Date;
}

export interface MarketSource {
  /** The site's name as Google Search reported it (a domain), or the structured source's name. */
  name: string;
  url: string;
}

/**
 * How a value was obtained: `grounded` is a number read from a real page through Google Search; `computed` is derived
 * from a grounded one by a stated formula; `reference` is a structured world-market source, not the Egyptian price;
 * `admin_table` is a row the admin maintains.
 */
export type MarketBasis = "grounded" | "computed" | "reference" | "admin_table";

export interface MarketFact {
  /** A stable id for the spoken-number check, such as `gold_21k` or `usd_cbe_sell`. */
  ref?: string;
  label: string;
  value: number;
  unit: string;
  currency: string;
  source: MarketSource;
  /** When the value was looked up (or, for a structured source, when the source says it was updated), ISO. */
  asOf: string;
  /** The same instant on Cairo's clock, ready to read out. */
  asOfDisplay: string;
  stale: boolean;
  basis: MarketBasis;
  /** A time the page itself gave, as written; the model's text, so unverified and only for context. */
  reportedTime?: string;
  /** The numbers that go with the value (term in months, bank, payout...). */
  meta?: Record<string, string | number>;
}

export type MarketFailureReason =
  | "disabled"
  | "bad_request"
  | "search_unavailable"
  | "no_confirmed_value"
  | "timeout"
  | "provider_error"
  | "budget"
  | "quota"
  | "out_of_domain"
  | "advice_refused";

export interface MarketQuoteOk {
  ok: true;
  kind: MarketKind;
  facts: MarketFact[];
  /** What the caller must say or keep in mind (a value is computed, a source is a reference, the table is old). */
  notes: string[];
  /** True when the answer is a fallback (reference or old table) because the grounded lookup was not possible. */
  degraded: boolean;
  fromCache: boolean;
  /** What the model calls this lookup made cost, in USD: zero for a cache hit. Add it to the call's cost. */
  costUsd: number;
}

export interface MarketFailure {
  ok: false;
  reason: MarketFailureReason;
  costUsd: number;
}

export type MarketQuoteResult = MarketQuoteOk | MarketFailure;

export interface MarketSearchOk {
  ok: true;
  /** A short Arabic answer of facts, written from the sources; never a recommendation or a forecast. */
  answer: string;
  /** Figures the answer names, each with its source. */
  facts: MarketFact[];
  sources: MarketSource[];
  asOf: string;
  asOfDisplay: string;
  notes: string[];
  fromCache: boolean;
  costUsd: number;
}

export type MarketSearchResult = MarketSearchOk | MarketFailure;
