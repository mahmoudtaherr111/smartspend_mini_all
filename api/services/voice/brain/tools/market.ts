/**
 * market: prices, rates and market facts in the advisor's field (decision 0072): gold, currencies, bank certificates
 * and deposits, the Egyptian stock market, and an in-domain web search only when a fact from outside the app that
 * changes over time is needed. Every figure comes with its source and time and enters the call's fact ledger, so the
 * live model and the analyst may say it and the spoken-number check can verify it. Information only: never a pick.
 */
import { getMarketQuote, searchFinance, type MarketFact } from "../../../market";
import type { ToolRunOutcome } from "../../gateway/call-session";
import { str, type ToolContext, type VoiceTool } from "./types";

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

function remember(ctx: ToolContext, facts: MarketFact[]) {
  ctx.ledger.nextBatch();
  return facts.slice(0, 8).map((fact) => {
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
      value: fact.value,
      say: entry.say,
      unit: fact.unit,
      currency: fact.currency,
      source: fact.source.name,
      as_of: fact.asOfDisplay,
      basis: fact.basis,
      stale: fact.stale,
      ...(fact.meta ? { meta: fact.meta } : {}),
    };
  });
}

async function run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolRunOutcome> {
  const kind = KINDS.includes(args.kind as (typeof KINDS)[number]) ? (args.kind as (typeof KINDS)[number]) : null;
  if (!kind) return { response: { ok: false, error: "bad_kind" } };
  const marketCtx = { identity: ctx.identity, signal: ctx.signal, callId: ctx.identity.callId, now: ctx.now() };
  if (kind === "search") {
    const question = str(args.question, 300);
    if (!question) return { response: { ok: false, error: "missing_question" } };
    const result = await searchFinance(question, marketCtx);
    if (!result.ok) return { costUsd: result.costUsd, response: { ok: false, error: result.reason, say: REFUSALS[result.reason] ?? REFUSALS.no_confirmed_value } };
    const facts = remember(ctx, result.facts);
    return {
      costUsd: result.costUsd,
      response: {
        ok: true,
        answer: result.answer,
        facts,
        sources: result.sources.slice(0, 3).map((source) => source.name),
        as_of: result.asOfDisplay,
        notes: result.notes,
        say: "قول الإجابة باختصار ومعاها المصدر والوقت. معلومات بس، من غير ترشيح ولا توقع.",
      },
    };
  }
  const result = await getMarketQuote(
    { kind, asset: str(args.asset, 30), bank: str(args.bank, 40), symbol: str(args.symbol, 60) },
    marketCtx,
  );
  if (!result.ok) return { costUsd: result.costUsd, response: { ok: false, error: result.reason, say: REFUSALS[result.reason] ?? REFUSALS.no_confirmed_value } };
  const facts = remember(ctx, result.facts);
  const first = result.facts[0];
  const card = first
    ? {
        kind: "price" as const,
        title: first.label,
        value: first.value,
        unit: first.unit === "percent" ? "%" : first.currency ?? first.unit,
        source: first.source.name,
        asOf: first.asOf ?? first.asOfDisplay,
        ...(first.source.url ? { url: first.source.url } : {}),
      }
    : undefined;
  return {
    costUsd: result.costUsd,
    response: {
      ok: true,
      facts,
      notes: result.notes,
      degraded: result.degraded,
      say:
        "قول الرقم المطلوب ومعاه مصدره ووقته. لو basis مش grounded قول إنه محسوب أو سعر عالمي مرجعي. " +
        "ده للمعلومة: متقولش يشتري ولا يبيع، ومتتوقعش السعر الجاي. أي حسبة على فلوسه بـ calculate.",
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
