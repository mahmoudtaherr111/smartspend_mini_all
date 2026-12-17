/**
 * market: prices, rates and market facts in the advisor's field (decision 0072): gold, currencies, bank certificates
 * and deposits, the Egyptian stock market, and an in-domain web search only when a fact from outside the app that
 * changes over time is needed. Every figure comes with its source and time and enters the call's fact ledger, so the
 * live model and the analyst may say it and the spoken-number check can verify it. Information only: never a pick.
 */
import { getMarketQuote, searchFinance, type MarketFact } from "../../../market";
import type { ToolRunOutcome } from "../../gateway/call-session";
import { renderModeOf, str, type ToolContext, type VoiceTool } from "./types";

const KINDS = ["gold", "fx", "certificates", "egx", "search"] as const;

const REFUSALS: Record<string, string> = {
  search_unavailable: "قول إنك مش قادر توصل لسعر مؤكد دلوقتي، ومتخمنش رقم.",
  no_confirmed_value: "قول إنك مش لاقي رقم مؤكد بمصدر، ومتخمنش رقم.",
  out_of_domain: "ده برة مجال الفلوس في التطبيق. قول ده بلطف وارجع لفلوس المستخدم.",
  advice_refused: "قول إنك مبتقدرش ترشح سهم أو صندوق بعينه، واعرض تحسبله أو تقارنله معلومات.",
  quota: "خلصت البحث المتاح النهارده. قول ده بوضوح.",
  budget: "قول إنك مش قادر تجيب السعر دلوقتي.",
  disabled: "الخدمة دي مش متاحة دلوقتي. قول ده بوضوح.",
};

/** Hoists uniform metadata (source, as_of, basis, currency, stale) to response level when all facts share it. */
function remember(ctx: ToolContext, rawFacts: MarketFact[]) {
  ctx.ledger.nextBatch();
  const slice = rawFacts.slice(0, 8);
  const mode = renderModeOf(ctx);
  const uniform = <T,>(pick: (f: MarketFact) => T): T | undefined => {
    if (!slice.length) return undefined;
    const first = pick(slice[0]);
    return slice.every((f) => pick(f) === first) ? first : undefined;
  };
  const sharedSource = uniform((f) => f.source.name);
  const sharedAsOf = uniform((f) => f.asOfDisplay);
  const sharedBasis = uniform((f) => f.basis);
  const sharedCurrency = uniform((f) => f.currency);
  const sharedStale = uniform((f) => f.stale);

  const facts = slice.map((fact) => {
    const entry = ctx.ledger.add({
      id: `market_${fact.ref ?? fact.label}`.slice(0, 60),
      label: fact.label,
      value: fact.value,
      source: "price",
      ...(fact.unit === "percent" ? { unit: "percent" as const } : {}),
      ...(fact.stale ? { stale: true } : {}),
    });
    return {
      ref: entry.ref,
      label: fact.label,
      ...(mode === "voice" ? { say: entry.say } : { value: fact.value }),
      ...(fact.unit && fact.unit !== "EGP" ? { unit: fact.unit } : {}),
      ...(sharedCurrency === undefined && fact.currency ? { currency: fact.currency } : {}),
      ...(sharedSource === undefined ? { source: fact.source.name } : {}),
      ...(sharedAsOf === undefined ? { as_of: fact.asOfDisplay } : {}),
      ...(sharedBasis === undefined ? { basis: fact.basis } : {}),
      ...(sharedStale === undefined && fact.stale ? { stale: true } : {}),
      ...(fact.meta ? { meta: fact.meta } : {}),
    };
  });

  const shared: Record<string, unknown> = {
    ...(sharedSource ? { source: sharedSource } : {}),
    ...(sharedAsOf ? { as_of: sharedAsOf } : {}),
    ...(sharedBasis ? { basis: sharedBasis } : {}),
    ...(sharedCurrency ? { currency: sharedCurrency } : {}),
    ...(sharedStale ? { stale: true } : {}),
  };
  return { facts, shared };
}

function priceCard(facts: MarketFact[]) {
  const first = facts[0];
  if (!first) return undefined;
  return {
    kind: "price" as const,
    title: first.label,
    value: first.value,
    unit: first.unit === "percent" ? "%" : first.currency || first.unit,
    source: first.source.name,
    asOf: first.asOf ?? first.asOfDisplay,
    ...(first.source.url ? { url: first.source.url } : {}),
  };
}

async function run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolRunOutcome> {
  const kind = KINDS.includes(args.kind as (typeof KINDS)[number]) ? (args.kind as (typeof KINDS)[number]) : null;
  if (!kind) return { response: { ok: false, error: "bad_kind" } };
  const mode = renderModeOf(ctx);
  const marketCtx = { identity: ctx.identity, channel: ctx.channel, signal: ctx.signal, callId: ctx.identity.callId, now: ctx.now() };
  if (kind === "search") {
    const question = str(args.question, 300);
    if (!question) return { response: { ok: false, error: "missing_question" } };
    const result = await searchFinance(question, marketCtx);
    if (!result.ok) return { costUsd: result.costUsd, response: { ok: false, error: result.reason, say: REFUSALS[result.reason] ?? REFUSALS.no_confirmed_value } };
    const { facts, shared } = remember(ctx, result.facts);
    const card = mode === "analyst" ? undefined : priceCard(result.facts);
    return {
      costUsd: result.costUsd,
      response: {
        ok: true,
        answer: result.answer,
        ...shared,
        ...(facts.length ? { facts } : {}),
        sources: result.sources.slice(0, 3).map((source) => source.name),
        as_of: result.asOfDisplay,
        ...(result.notes.length ? { notes: result.notes } : {}),
        ...(mode === "voice" ? { say: "قول الإجابة باختصار ومعاها المصدر والوقت. معلومات بس، بلا ترشيح ولا توقع." } : {}),
      },
      ...(card ? { card } : {}),
    };
  }
  const result = await getMarketQuote(
    { kind, asset: str(args.asset, 30), bank: str(args.bank, 40), symbol: str(args.symbol, 60) },
    marketCtx,
  );
  if (!result.ok) return { costUsd: result.costUsd, response: { ok: false, error: result.reason, say: REFUSALS[result.reason] ?? REFUSALS.no_confirmed_value } };
  const { facts, shared } = remember(ctx, result.facts);
  const card = mode === "analyst" ? undefined : priceCard(result.facts);
  return {
    costUsd: result.costUsd,
    response: {
      ok: true,
      ...shared,
      facts,
      ...(result.notes.length ? { notes: result.notes } : {}),
      ...(result.degraded ? { degraded: true } : {}),
      ...(mode === "voice"
        ? { say: "قول الرقم ومصدره ووقته. لو basis مش grounded وضّح إنه محسوب أو مرجعي. معلومات بس." }
        : {}),
    },
    ...(card ? { card } : {}),
  };
}

export const marketTool: VoiceTool = {
  declaration: {
    name: "market",
    description:
      "Gold, currency, certificate/deposit rates and the Egyptian stock market, with source and time; kind search for " +
      "another money fact from outside the app that changes over time. Information only.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: [...KINDS] },
        asset: { type: "string", description: "gold_24k|gold_21k|gold_18k|gold_pound|ounce, usd|eur|sar|gbp|aed|kwd, certificate|deposit" },
        bank: { type: "string" },
        symbol: { type: "string", description: "egx index, stock or fund" },
        question: { type: "string", description: "search only" },
      },
      required: ["kind"],
    },
  },
  run,
};
