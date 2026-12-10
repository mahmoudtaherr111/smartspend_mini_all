/**
 * What every kind of quote shares: building a fact with its time on Cairo's clock, and serving a lookup from the
 * shared cache or by running it once (the caller that ran it pays; copies are returned; a degraded answer is served
 * and never kept).
 */
import { businessTimeLabel } from "../../lib/app-time";
import { coalesce, readCached, writeCached } from "./shared-state";
import type { MarketCallContext, MarketFact, MarketFailure, MarketKind, MarketQuoteOk, MarketQuoteResult, MarketSource } from "./types";

export function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function makeFact(fact: Omit<MarketFact, "asOf" | "asOfDisplay" | "stale"> & { asOf: Date; stale?: boolean }): MarketFact {
  const { asOf, stale, ...rest } = fact;
  return { ...rest, asOf: asOf.toISOString(), asOfDisplay: businessTimeLabel(asOf), stale: stale ?? false };
}

export const failure = (reason: MarketFailure["reason"], costUsd = 0): MarketFailure => ({ ok: false, reason, costUsd });

/** What a lookup produced before it is cached or returned. */
export interface Computed {
  ok: true;
  facts: MarketFact[];
  notes: string[];
  /** A fallback (a reference price, an old table) instead of the grounded answer: served, never cached. */
  degraded: boolean;
  costUsd: number;
  /** After this many seconds a fact in the entry is stale, whatever its age was when it was stored. */
  staleAfterSeconds: number;
}

interface Stored {
  facts: MarketFact[];
  notes: string[];
  staleAfterSeconds: number;
}

/** A looked-up fact is stale when the lookup is older than the entry allows; a reference or table fact is stale as its own source says. */
function freshen(facts: MarketFact[], staleAfterSeconds: number, now: Date): MarketFact[] {
  return facts.map((fact) => ({
    ...fact,
    stale: fact.stale || ((fact.basis === "grounded" || fact.basis === "computed") && now.getTime() - new Date(fact.asOf).getTime() > staleAfterSeconds * 1000),
  }));
}

export async function serveQuote(options: {
  kind: MarketKind;
  key: string;
  ttlSeconds: number;
  ctx: MarketCallContext;
  compute: () => Promise<Computed | MarketFailure>;
  select?: (facts: MarketFact[]) => MarketFact[];
}): Promise<MarketQuoteResult> {
  const now = options.ctx.now ?? new Date();
  const select = options.select ?? ((facts: MarketFact[]) => facts);
  const done = (stored: Stored, extra: Pick<MarketQuoteOk, "degraded" | "fromCache" | "costUsd">): MarketQuoteResult => {
    const facts = select(freshen(stored.facts, stored.staleAfterSeconds, now));
    return facts.length ? { ok: true, kind: options.kind, facts, notes: [...stored.notes], ...extra } : failure("no_confirmed_value", extra.costUsd);
  };

  const cached = await readCached<Stored>(options.key);
  if (cached?.facts?.length) return done(cached, { degraded: false, fromCache: true, costUsd: 0 });

  const { value: computed, leader } = await coalesce(options.key, async () => {
    const result = await options.compute();
    if (result.ok && !result.degraded) {
      await writeCached(options.key, options.ttlSeconds, { facts: result.facts, notes: result.notes, staleAfterSeconds: result.staleAfterSeconds } satisfies Stored);
    }
    return result;
  });
  if (!computed.ok) return { ...computed, costUsd: leader ? computed.costUsd : 0 };
  return done(computed, { degraded: computed.degraded, fromCache: !leader, costUsd: leader ? computed.costUsd : 0 });
}

/** The page a fact points to, for a fact computed from a grounded one. */
export function sourceOf(source: MarketSource): MarketSource {
  return { name: source.name, url: source.url };
}

/**
 * A free-text name that goes into a prompt: letters, digits, spaces and a few joiners only, so what a caller said
 * cannot carry an instruction or a quote through to the model.
 */
export function cleanName(value: string | undefined, max = 40): string {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/[^\p{L}\p{M}\p{N} %\-&.]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}
