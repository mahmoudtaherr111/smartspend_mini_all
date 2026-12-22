/**
 * Currencies against the Egyptian pound: the Central Bank of Egypt's official rate and the rates of the big banks
 * (buy and sell), read from real pages by Google Search and checked against the reference rate. When Google Search is
 * refused and no bank was asked for, the answer is the reference mid-market rate, labelled as that and not cached.
 * Decision 0072.
 */
import { FX_ASSETS, FX_TITLES, MARKET_BANKS, marketBankFor, type FxAsset } from "../../../contracts/market";
import type { MarketConfig } from "./config";
import { evidenceHas, groundedLookup, toNumber } from "./grounded-lookup";
import { egpPer, getUsdRates, FX_REFERENCE_SOURCE } from "./reference-sources";
import { failure, makeFact, round, serveQuote, type Computed } from "./serve";
import { inCooldown, marketCacheKey, startCooldown } from "./shared-state";
import type { MarketCallContext, MarketFact, MarketQuoteInput, MarketQuoteResult, MarketSource } from "./types";

/** The banks asked about when none was named: the three largest. */
const DEFAULT_BANK_IDS = ["nbe", "misr", "cib"];

interface Rate {
  buy: number | null;
  sell: number | null;
}

interface FxReading {
  cbe: Rate | null;
  banks: Array<Rate & { bank: string }>;
  pageTime?: string;
}

function prompt(asset: FxAsset, bankIds: string[]): string {
  const banks = bankIds.map((id) => MARKET_BANKS.find((bank) => bank.id === id)!);
  return `Use Google Search to find today's exchange rates in Egypt and answer with one JSON object and nothing else.
Question: how many Egyptian pounds the ${FX_TITLES[asset]} (${asset.toUpperCase()}) buys today. Give (1) the Central Bank of Egypt's official rate and (2) the buy and sell rates of ${banks.map((bank) => `${bank.en} (${bank.ar})`).join(", ")}.
Rules: use only rates you read on a page in the search results. Do not estimate, convert, average or guess; leave a number null when you cannot find it. Give no advice and no forecast.
Answer exactly in this form, with the bank ids ${JSON.stringify(bankIds)}:
{"cbe": {"buy": number or null, "sell": number or null}, "banks": [{"bank": "<id>", "buy": number or null, "sell": number or null}], "evidence": "the line of the page that shows the Central Bank's or the first bank's rate, copied exactly", "page_time": "the date or time the page shows, as written, or an empty string"}`;
}

/** A rate the page gave, kept only when it is inside the bounds and near the reference. */
function believable(value: unknown, asset: FxAsset, config: MarketConfig, reference: number | null): number | null {
  const number = toNumber(value);
  if (number === null) return null;
  const bounds = config.bounds[asset];
  if (number < bounds.min || number > bounds.max) return null;
  if (reference !== null && Math.abs(number / reference - 1) * 100 > config.fxTolerancePct) return null;
  return number;
}

function readRate(raw: unknown, asset: FxAsset, config: MarketConfig, reference: number | null): Rate | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const buy = believable(record.buy, asset, config, reference);
  const sell = believable(record.sell, asset, config, reference);
  // A bank buys below what it sells; a pair the other way round is a misreading of the page.
  if (buy !== null && sell !== null && buy > sell * 1.01) return null;
  return buy === null && sell === null ? null : { buy, sell };
}

function parseReading(json: Record<string, unknown>, asset: FxAsset, bankIds: string[], needBank: boolean, config: MarketConfig, reference: number | null): FxReading | null {
  const cbe = readRate(json.cbe, asset, config, reference);
  const banks: FxReading["banks"] = [];
  for (const item of Array.isArray(json.banks) ? json.banks : []) {
    if (typeof item !== "object" || item === null) continue;
    const id = marketBankFor(String((item as Record<string, unknown>).bank))?.id;
    if (!id || !bankIds.includes(id) || banks.some((entry) => entry.bank === id)) continue;
    const rate = readRate(item, asset, config, reference);
    if (rate) banks.push({ bank: id, ...rate });
  }
  if (needBank ? banks.length === 0 : !cbe && banks.length === 0) return null;
  if (config.requireEvidence) {
    const values = [cbe?.sell, cbe?.buy, ...banks.flatMap((bank) => [bank.sell, bank.buy])].filter((value): value is number => typeof value === "number");
    if (!values.some((value) => evidenceHas(json.evidence, value))) return null;
  }
  const pageTime = typeof json.page_time === "string" ? json.page_time.trim().slice(0, 60) : "";
  return { cbe, banks, ...(pageTime ? { pageTime } : {}) };
}

function factsOf(reading: FxReading, asset: FxAsset, source: MarketSource, asOf: Date): MarketFact[] {
  const title = FX_TITLES[asset];
  const facts: MarketFact[] = [];
  const add = (ref: string, { label }: { label: string }, value: number | null, meta?: Record<string, string | number>) => {
    if (value === null) return;
    facts.push(makeFact({ ref, label, value: round(value), unit: "جنيه", currency: "EGP", source, asOf, basis: "grounded", ...(reading.pageTime ? { reportedTime: reading.pageTime } : {}), ...(meta ? { meta } : {}) }));
  };
  add(`${asset}_cbe_sell`, { label: `${title}: سعر البنك المركزي (بيع)` }, reading.cbe?.sell ?? null, { side: "sell", who: "cbe" });
  add(`${asset}_cbe_buy`, { label: `${title}: سعر البنك المركزي (شراء)` }, reading.cbe?.buy ?? null, { side: "buy", who: "cbe" });
  for (const row of reading.banks) {
    const bank = MARKET_BANKS.find((entry) => entry.id === row.bank)!;
    add(`${asset}_${row.bank}_sell`, { label: `${title}: ${bank.ar} (بيع)` }, row.sell, { side: "sell", who: bank.id });
    add(`${asset}_${row.bank}_buy`, { label: `${title}: ${bank.ar} (شراء)` }, row.buy, { side: "buy", who: bank.id });
  }
  return facts;
}

async function compute(asset: FxAsset, bankId: string | null, config: MarketConfig, ctx: MarketCallContext, key: string): Promise<Computed | ReturnType<typeof failure>> {
  const now = ctx.now ?? new Date();
  const rates = await getUsdRates(config, now);
  const reference = rates ? egpPer(rates, asset.toUpperCase() as "USD") : null;
  const bankIds = bankId ? [bankId] : DEFAULT_BANK_IDS;
  let costUsd = 0;
  let reason: ReturnType<typeof failure>["reason"] = "no_confirmed_value";

  if (!(await inCooldown(key))) {
    const found = await groundedLookup({
      purpose: "quote",
      label: `fx:${asset}`,
      prompt: prompt(asset, bankIds),
      config,
      ctx,
      parse: (json) => parseReading(json, asset, bankIds, bankId !== null, config, reference),
    });
    costUsd += found.costUsd;
    if (found.ok) {
      return {
        ok: true,
        facts: factsOf(found.data, asset, found.source, now),
        notes: ["الأسعار اتقرت من صفحة حقيقية وقت السؤال. سعر البنك ممكن يتغير خلال اليوم. قول المصدر والوقت."],
        degraded: false,
        costUsd,
        staleAfterSeconds: config.ttlSeconds.fx * 3,
      };
    }
    reason = found.reason;
    if (found.reason === "no_confirmed_value" || found.reason === "timeout" || found.reason === "provider_error") {
      await startCooldown(key, config.failureCooldownSeconds);
    }
  }

  // A bank's own rate cannot be derived from a reference, so a question about a bank has no fallback.
  if (!bankId && config.fxReferenceFallback && rates && reference !== null && reason !== "budget" && reason !== "quota") {
    return {
      ok: true,
      facts: [
        makeFact({
          ref: `${asset}_reference`,
          label: `${FX_TITLES[asset]}: سعر مرجعي (متوسط السوق العالمي)`,
          value: round(reference),
          unit: "جنيه",
          currency: "EGP",
          source: FX_REFERENCE_SOURCE,
          asOf: new Date(rates.updatedAt),
          stale: rates.stale,
          basis: "reference",
        }),
      ],
      notes: ["مفيش سعر مؤكد من البنك المركزي أو بنك دلوقتي. ده سعر مرجعي عالمي بيتحدث يومياً، مش سعر البنك المركزي ولا سعر بنك بعينه، وممكن يفرق عن سعر الشباك. قول كده."],
      degraded: true,
      costUsd,
      staleAfterSeconds: config.ttlSeconds.fx * 3,
    };
  }
  return failure(reason, costUsd);
}

export async function fxQuote(input: MarketQuoteInput, ctx: MarketCallContext, config: MarketConfig): Promise<MarketQuoteResult> {
  const asset = input.asset?.trim().toLowerCase();
  if (!asset || !(FX_ASSETS as readonly string[]).includes(asset)) return failure("bad_request");
  let bankId: string | null = null;
  if (input.bank?.trim()) {
    bankId = marketBankFor(input.bank)?.id ?? null;
    if (!bankId) return failure("bad_request");
  }
  const key = marketCacheKey("fx", config.fingerprint, asset, bankId ?? "all");
  return serveQuote({ kind: "fx", key, ttlSeconds: config.ttlSeconds.fx, ctx, compute: () => compute(asset as FxAsset, bankId, config, ctx, key) });
}
