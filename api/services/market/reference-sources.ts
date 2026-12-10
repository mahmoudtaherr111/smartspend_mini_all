/**
 * The two structured, free sources the service uses where they exist, without a model and without a licence fee:
 *
 *   - the world gold price (ounce, in US dollars): https://api.gold-api.com/price/XAU
 *   - the exchange rates against the US dollar, updated daily: https://open.er-api.com/v6/latest/USD
 *     (its terms ask for a link to https://www.exchangerate-api.com where the rates are shown)
 *
 * They are world mid-market references, not the Central Bank's rate or a Cairo gold shop's price: the service labels
 * them so, uses them to check what the grounded search found, and answers with them only when search is refused.
 * The Central Bank's own site refuses automated requests, and the service does not work around that.
 */
import { createLogger } from "../../lib/log";
import type { MarketConfig } from "./config";
import { marketCacheKey, readCached, writeCached } from "./shared-state";
import type { MarketSource } from "./types";

const log = createLogger("market");

export const GOLD_REFERENCE_SOURCE: MarketSource = { name: "gold-api.com", url: "https://gold-api.com/price/XAU" };
export const FX_REFERENCE_SOURCE: MarketSource = { name: "ExchangeRate-API", url: "https://www.exchangerate-api.com" };

const FETCH_TIMEOUT_MS = 5_000;
/** The gold price updates every few minutes; the rates once a day. */
const GOLD_STALE_MS = 90 * 60 * 1000;
const FX_STALE_MS = 36 * 60 * 60 * 1000;

export interface OuncePrice {
  usd: number;
  /** When the source says it was updated, ISO. */
  updatedAt: string;
  stale: boolean;
}

export interface UsdRates {
  /** Units of each currency for one US dollar. */
  rates: Record<string, number>;
  updatedAt: string;
  stale: boolean;
}

async function fetchJson(url: string): Promise<unknown | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: "application/json" } });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export async function getOuncePrice(config: MarketConfig, now: Date): Promise<OuncePrice | null> {
  const key = marketCacheKey("ref", config.fingerprint, "xau");
  const cached = await readCached<{ usd: number; updatedAt: string }>(key);
  const stored = cached ?? (await (async () => {
    const body = await fetchJson("https://api.gold-api.com/price/XAU");
    const price = isRecord(body) ? Number(body.price) : NaN;
    const bounds = config.bounds.ounce_usd;
    if (!Number.isFinite(price) || price < bounds.min || price > bounds.max) {
      log.warn({ event: "market.reference_unavailable", source: "gold-api" }, "The world gold price was unavailable or outside its bounds");
      return null;
    }
    const updated = isRecord(body) && typeof body.updatedAt === "string" ? new Date(body.updatedAt) : now;
    const value = { usd: price, updatedAt: (Number.isNaN(updated.getTime()) ? now : updated).toISOString() };
    await writeCached(key, config.ttlSeconds.gold, value);
    return value;
  })());
  if (!stored) return null;
  return { ...stored, stale: now.getTime() - new Date(stored.updatedAt).getTime() > GOLD_STALE_MS };
}

export async function getUsdRates(config: MarketConfig, now: Date): Promise<UsdRates | null> {
  const key = marketCacheKey("ref", config.fingerprint, "usd-rates");
  const cached = await readCached<{ rates: Record<string, number>; updatedAt: string }>(key);
  const stored = cached ?? (await (async () => {
    const body = await fetchJson("https://open.er-api.com/v6/latest/USD");
    if (!isRecord(body) || body.result !== "success" || !isRecord(body.rates)) {
      log.warn({ event: "market.reference_unavailable", source: "exchange-rates" }, "The reference exchange rates were unavailable");
      return null;
    }
    const rates: Record<string, number> = {};
    for (const code of ["EGP", "EUR", "SAR", "GBP", "AED", "KWD"]) {
      const rate = Number(body.rates[code]);
      if (Number.isFinite(rate) && rate > 0) rates[code] = rate;
    }
    if (!rates.EGP) return null;
    const unix = Number(body.time_last_update_unix);
    const updated = Number.isFinite(unix) && unix > 0 ? new Date(unix * 1000) : now;
    const value = { rates, updatedAt: updated.toISOString() };
    await writeCached(key, config.ttlSeconds.fx, value);
    return value;
  })());
  if (!stored) return null;
  return { ...stored, stale: now.getTime() - new Date(stored.updatedAt).getTime() > FX_STALE_MS };
}

/** Egyptian pounds for one unit of a currency, from the reference rates; null when the rates lack it. */
export function egpPer(rates: UsdRates, code: "USD" | "EUR" | "SAR" | "GBP" | "AED" | "KWD"): number | null {
  const egp = rates.rates.EGP;
  if (!egp) return null;
  if (code === "USD") return egp;
  const perUsd = rates.rates[code];
  return perUsd ? egp / perUsd : null;
}
