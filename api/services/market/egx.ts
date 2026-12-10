/**
 * The Egyptian Exchange, as information only: an index level (EGX30...), or a listed stock's or a fund's latest price
 * or net asset value, read from a real page by Google Search. The service returns the number, its source and its time;
 * it never says whether to buy or sell and never forecasts, because automated advice on listed securities is reserved
 * to licensed portfolio managers (FRA Decree 57/2024; decision 0072). A paid exchange data licence would replace the
 * search here without changing the answer's shape.
 */
import { foldMarketText } from "../../../contracts/market";
import type { MarketConfig } from "./config";
import { evidenceHas, groundedLookup, toNumber } from "./grounded-lookup";
import { cleanName, failure, makeFact, serveQuote, type Computed } from "./serve";
import { inCooldown, marketCacheKey, startCooldown } from "./shared-state";
import type { MarketCallContext, MarketQuoteInput, MarketQuoteResult } from "./types";

type Instrument = "index" | "stock" | "fund";

interface EgxReading {
  name: string;
  type: Instrument;
  value: number;
  changePct: number | null;
  session: "open" | "close" | "unknown";
  pageTime?: string;
}

function prompt(name: string): string {
  return `Use Google Search to find a quote on the Egyptian Exchange (EGX, البورصة المصرية) and answer with one JSON object and nothing else.
Question: the latest level or price of "${name}": an EGX index (such as EGX30), or a listed stock's last price in Egyptian pounds, or a fund's latest price or net asset value.
Rules: use only a number you read on a page in the search results. Do not estimate or guess; if you cannot find it, answer {"value": null}. This is information only: give no advice, no rating, no target and no forecast.
Answer exactly in this form:
{"name": "the instrument's name as the page shows it", "type": "index" or "stock" or "fund", "value": number, "change_pct": number or null, "session": "open" or "close" or "unknown", "evidence": "the line of the page that shows the number, copied exactly", "page_time": "the date or time the page shows, as written, or an empty string"}`;
}

function parseReading(json: Record<string, unknown>, config: MarketConfig): EgxReading | null {
  const type = json.type === "index" || json.type === "stock" || json.type === "fund" ? json.type : null;
  const value = toNumber(json.value);
  if (!type || value === null) return null;
  const bounds = config.bounds[type === "index" ? "egx_index" : "egx_equity"];
  if (value < bounds.min || value > bounds.max) return null;
  if (config.requireEvidence && !evidenceHas(json.evidence, value)) return null;
  const name = typeof json.name === "string" ? cleanName(json.name, 80) : "";
  if (!name) return null;
  const change = toNumber(json.change_pct);
  const pageTime = typeof json.page_time === "string" ? json.page_time.trim().slice(0, 60) : "";
  return {
    name,
    type,
    value,
    changePct: change !== null && Math.abs(change) <= 50 ? change : null,
    session: json.session === "open" || json.session === "close" ? json.session : "unknown",
    ...(pageTime ? { pageTime } : {}),
  };
}

async function compute(name: string, config: MarketConfig, ctx: MarketCallContext, key: string): Promise<Computed | ReturnType<typeof failure>> {
  const now = ctx.now ?? new Date();
  if (await inCooldown(key)) return failure("no_confirmed_value");
  const found = await groundedLookup({ purpose: "quote", label: "egx", prompt: prompt(name), config, ctx, parse: (json) => parseReading(json, config) });
  if (!found.ok) {
    if (found.reason === "no_confirmed_value" || found.reason === "timeout" || found.reason === "provider_error") {
      await startCooldown(key, config.failureCooldownSeconds);
    }
    return failure(found.reason, found.costUsd);
  }
  const reading = found.data;
  return {
    ok: true,
    facts: [
      makeFact({
        ref: `egx_${foldMarketText(name).replace(/\s+/g, "_")}`,
        label: reading.name,
        value: reading.value,
        unit: reading.type === "index" ? "نقطة" : "جنيه",
        currency: reading.type === "index" ? "points" : "EGP",
        source: found.source,
        asOf: now,
        basis: "grounded",
        ...(reading.pageTime ? { reportedTime: reading.pageTime } : {}),
        meta: { type: reading.type, session: reading.session, ...(reading.changePct !== null ? { changePct: reading.changePct } : {}) },
      }),
    ],
    notes: [
      "معلومة عن البورصة بس، مش توصية بشراء ولا بيع ومش توقع. قول المصدر والوقت، ولو الجلسة مقفولة يبقى ده آخر إغلاق.",
    ],
    degraded: false,
    costUsd: found.costUsd,
    staleAfterSeconds: config.ttlSeconds.egx * 3,
  };
}

export async function egxQuote(input: MarketQuoteInput, ctx: MarketCallContext, config: MarketConfig): Promise<MarketQuoteResult> {
  const name = cleanName(input.symbol, 50);
  if (name.length < 2) return failure("bad_request");
  const folded = foldMarketText(name).replace(/\s+/g, "");
  const key = marketCacheKey("egx", config.fingerprint, folded);
  return serveQuote({ kind: "egx", key, ttlSeconds: config.ttlSeconds.egx, ctx, compute: () => compute(name, config, ctx, key) });
}
