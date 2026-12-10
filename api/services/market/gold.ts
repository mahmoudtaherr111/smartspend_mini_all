/**
 * Gold in Egyptian pounds: the gram of 24, 21 and 18 karat, the gold pound and the ounce.
 *
 * The anchor is one price read from a real page by Google Search (a gram of 21 karat, or of 24 where the page lists
 * that), checked against the world price; the other values are computed from it with the standard formula and say so:
 * 21 karat is 24 karat x 0.875, 18 karat is 24 karat x 0.75, the gold pound is 8 grams of 21 karat, the ounce is
 * 31.1035 grams of 24 karat. When Google Search is refused, the answer is the world price converted at the reference
 * exchange rate, labelled as that (never the price of a Cairo gold shop) and not cached. Decision 0072.
 */
import { GOLD_ASSETS, GOLD_POUND_GRAMS_21K, GRAMS_PER_OUNCE, KARAT_PURITY } from "../../../contracts/market";
import type { MarketConfig } from "./config";
import { groundedLookup, evidenceHas, toNumber } from "./grounded-lookup";
import { getOuncePrice, getUsdRates, FX_REFERENCE_SOURCE, GOLD_REFERENCE_SOURCE, type OuncePrice, type UsdRates } from "./reference-sources";
import { failure, makeFact, round, serveQuote, type Computed } from "./serve";
import { inCooldown, marketCacheKey, startCooldown } from "./shared-state";
import type { MarketCallContext, MarketFact, MarketQuoteInput, MarketQuoteResult, MarketSource } from "./types";

const PROMPT = `Use Google Search to find today's price of gold in Egypt and answer with one JSON object and nothing else.
Question: today's selling price of one gram of 21 karat gold in Egyptian pounds, in Egypt (سعر جرام الذهب عيار 21 النهاردة في مصر). If the page you find lists only 24 karat, give the gram price of 24 karat instead.
Rules: use only a price you read on a page in the search results. Do not estimate, convert, average or guess. If you cannot find one, answer {"price_egp": null}. Give no advice and no forecast.
Answer exactly in this form:
{"karat": 21 or 24, "price_egp": number, "evidence": "the line of the page that shows the price, copied exactly", "page_time": "the date or time the page shows, as written, or an empty string"}`;

interface Anchor {
  karat: 21 | 24;
  pricePerGram: number;
  /** The gram of 24 karat this implies, unrounded. */
  per24: number;
  pageTime?: string;
}

const KARAT_TITLES: Record<string, string> = {
  gold_24k: "جرام الدهب عيار 24",
  gold_21k: "جرام الدهب عيار 21",
  gold_18k: "جرام الدهب عيار 18",
  gold_pound: "الجنيه الدهب (8 جرام عيار 21)",
  ounce: "أونصة الدهب",
};

function parityPer24(ounce: OuncePrice | null, rates: UsdRates | null): number | null {
  const egp = rates?.rates.EGP;
  return ounce && egp ? (ounce.usd / GRAMS_PER_OUNCE) * egp : null;
}

/** Every gold fact from one grounded anchor: the formula stated, the values rounded to the pound. */
function factsFromAnchor(anchorPer24: number, anchorKarat: 21 | 24 | null, base: { source: MarketSource; asOf: Date; stale: boolean; basis: "grounded" | "reference"; reportedTime?: string }): MarketFact[] {
  const g24 = Math.round(anchorPer24);
  const g21 = Math.round(anchorPer24 * KARAT_PURITY[21]);
  const g18 = Math.round(anchorPer24 * KARAT_PURITY[18]);
  const pound = g21 * GOLD_POUND_GRAMS_21K;
  const ounce = Math.round(anchorPer24 * GRAMS_PER_OUNCE);
  const computedBasis = base.basis === "grounded" ? "computed" : "reference";
  const mk = (ref: keyof typeof KARAT_TITLES, value: number, unit: string, basis: "grounded" | "computed" | "reference") =>
    makeFact({
      ref,
      label: KARAT_TITLES[ref],
      value,
      unit,
      currency: "EGP",
      source: base.source,
      asOf: base.asOf,
      stale: base.stale,
      basis,
      ...(base.reportedTime ? { reportedTime: base.reportedTime } : {}),
    });
  const grams = "جنيه للجرام";
  return [
    mk("gold_24k", g24, grams, anchorKarat === 24 ? base.basis : computedBasis),
    mk("gold_21k", g21, grams, anchorKarat === 21 ? base.basis : computedBasis),
    mk("gold_18k", g18, grams, computedBasis),
    mk("gold_pound", pound, "جنيه للجنيه الدهب", computedBasis),
    mk("ounce", ounce, "جنيه للأونصة", computedBasis),
  ];
}

function parseAnchor(json: Record<string, unknown>, config: MarketConfig, parity: number | null): Anchor | null {
  const karat = toNumber(json.karat);
  const price = toNumber(json.price_egp);
  if ((karat !== 21 && karat !== 24) || price === null) return null;
  const bounds = config.bounds[karat === 21 ? "gold_21k" : "gold_24k"];
  if (price < bounds.min || price > bounds.max) return null;
  if (config.requireEvidence && !evidenceHas(json.evidence, price)) return null;
  const per24 = karat === 21 ? price / KARAT_PURITY[21] : price;
  // The world price is the anchor of what a Cairo price can be: far from it, one of the two is wrong.
  if (parity !== null && Math.abs(per24 / parity - 1) * 100 > config.goldParityTolerancePct) return null;
  const pageTime = typeof json.page_time === "string" ? json.page_time.trim().slice(0, 60) : "";
  return { karat, pricePerGram: price, per24, ...(pageTime ? { pageTime } : {}) };
}

async function compute(config: MarketConfig, ctx: MarketCallContext, key: string): Promise<Computed | ReturnType<typeof failure>> {
  const now = ctx.now ?? new Date();
  const [ounce, rates] = await Promise.all([getOuncePrice(config, now), getUsdRates(config, now)]);
  const parity = parityPer24(ounce, rates);
  let costUsd = 0;
  let reason: ReturnType<typeof failure>["reason"] = "no_confirmed_value";

  if (await inCooldown(key)) {
    reason = "no_confirmed_value";
  } else {
    const found = await groundedLookup({
      purpose: "quote",
      label: "gold",
      prompt: PROMPT,
      config,
      ctx,
      parse: (json) => parseAnchor(json, config, parity),
    });
    costUsd += found.costUsd;
    if (found.ok) {
      const anchor = found.data;
      const facts = factsFromAnchor(anchor.per24, anchor.karat, { source: found.source, asOf: now, stale: false, basis: "grounded", reportedTime: anchor.pageTime });
      if (ounce) {
        facts.push(makeFact({ ref: "ounce_usd", label: "أونصة الدهب بالدولار (السعر العالمي)", value: round(ounce.usd), unit: "دولار للأونصة", currency: "USD", source: GOLD_REFERENCE_SOURCE, asOf: new Date(ounce.updatedAt), stale: ounce.stale, basis: "reference" }));
      }
      return {
        ok: true,
        facts,
        notes: [
          `سعر ${anchor.karat === 21 ? "عيار 21" : "عيار 24"} اتقرا من ${found.source.name}، وباقي العيارات محسوبة منه بالمعادلة: عيار 21 = عيار 24 × 0.875، وعيار 18 = عيار 24 × 0.75، والجنيه الدهب = 8 جرام عيار 21، والأونصة = 31.1035 جرام عيار 24. قول إنها محسوبة. السعر من غير مصنعية.`,
        ],
        degraded: false,
        costUsd,
        staleAfterSeconds: config.ttlSeconds.gold * 3,
      };
    }
    reason = found.reason;
    if (found.reason === "no_confirmed_value" || found.reason === "timeout" || found.reason === "provider_error") {
      await startCooldown(key, config.failureCooldownSeconds);
    }
  }

  // Google Search was refused or found nothing believable: the world price at the reference rate, labelled.
  if (config.goldParityFallback && ounce && rates && parity !== null && reason !== "budget" && reason !== "quota") {
    const asOf = new Date(Math.min(new Date(ounce.updatedAt).getTime(), new Date(rates.updatedAt).getTime()));
    const facts = factsFromAnchor(parity, null, { source: GOLD_REFERENCE_SOURCE, asOf, stale: ounce.stale || rates.stale, basis: "reference" });
    facts.push(makeFact({ ref: "ounce_usd", label: "أونصة الدهب بالدولار (السعر العالمي)", value: round(ounce.usd), unit: "دولار للأونصة", currency: "USD", source: GOLD_REFERENCE_SOURCE, asOf: new Date(ounce.updatedAt), stale: ounce.stale, basis: "reference" }));
    return {
      ok: true,
      facts,
      notes: [
        `مفيش سعر مصري مؤكد من محل دهب دلوقتي. الأرقام دي محسوبة من سعر الأونصة العالمي بالدولار (${GOLD_REFERENCE_SOURCE.name}) × سعر الدولار بالجنيه (${FX_REFERENCE_SOURCE.name}). قول إنها سعر عالمي محسوب وممكن تفرق عن سعر محل الدهب، ومن غير مصنعية.`,
      ],
      degraded: true,
      costUsd,
      staleAfterSeconds: config.ttlSeconds.gold * 3,
    };
  }
  return failure(reason, costUsd);
}

export async function goldQuote(input: MarketQuoteInput, ctx: MarketCallContext, config: MarketConfig): Promise<MarketQuoteResult> {
  const asset = input.asset?.trim().toLowerCase();
  if (asset && !(GOLD_ASSETS as readonly string[]).includes(asset)) return failure("bad_request");
  const key = marketCacheKey("gold", config.fingerprint, "all");
  return serveQuote({
    kind: "gold",
    key,
    ttlSeconds: config.ttlSeconds.gold,
    ctx,
    compute: () => compute(config, ctx, key),
    select: (facts) => (!asset ? facts : facts.filter((fact) => fact.ref === asset || (asset === "ounce" && fact.ref === "ounce_usd"))),
  });
}
