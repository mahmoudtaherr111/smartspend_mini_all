/**
 * Bank certificates and deposits: the yearly return in percent, the term in months and how the return is paid.
 *
 * The primary source is the table an admin maintains (`market_certificates_table`), used as it is while its date is
 * recent (`market_certificates_fresh_days`); no model is asked and nothing is cached, since reading it costs nothing.
 * When the table is old, or has nothing for the bank asked about, Google Search looks it up and the answer is cached
 * a day. When that fails too, the old table's rows are returned marked stale rather than nothing. Decision 0072.
 */
import { CERTIFICATE_PAYOUTS, CERTIFICATE_PAYOUT_LABELS, marketBankFor, MARKET_BANKS, type CertificatePayout, type CertificateRow } from "../../../contracts/market";
import { businessDateKey, parseBusinessInstant } from "../../lib/app-time";
import type { MarketConfig } from "./config";
import { evidenceHas, groundedLookup, toNumber } from "./grounded-lookup";
import { failure, makeFact, round, serveQuote, type Computed } from "./serve";
import { inCooldown, marketCacheKey, startCooldown } from "./shared-state";
import type { MarketCallContext, MarketFact, MarketQuoteInput, MarketQuoteResult } from "./types";

const DEFAULT_BANK_IDS = ["nbe", "misr", "cib", "bdc", "qnb"];
const MAX_FACTS = 40;

function prompt(bankIds: string[]): string {
  const banks = bankIds.map((id) => MARKET_BANKS.find((bank) => bank.id === id)!);
  return `Use Google Search to find the current return rates of bank certificates and deposits in Egyptian pounds in Egypt and answer with one JSON object and nothing else.
Question: the yearly return (in percent) of the certificates and fixed deposits that ${banks.map((bank) => `${bank.en} (${bank.ar})`).join(", ")} offer now, with the term in months and how the return is paid.
Rules: use only rates you read on a page in the search results. Do not estimate, average or guess; leave a product out when you cannot find its rate. At most 12 products, the ones for sale now. Give no advice and no ranking.
Answer exactly in this form, with the bank ids ${JSON.stringify(bankIds)} and payout one of ${JSON.stringify(CERTIFICATE_PAYOUTS)}:
{"products": [{"bank": "<id>", "product": "the product's name as the page shows it", "kind": "certificate" or "deposit", "term_months": number, "rate_pct": number, "payout": "<payout>", "evidence": "the line of the page that shows the rate, copied exactly"}], "page_time": "the date or time the page shows, as written, or an empty string"}`;
}

const PAYOUT_WORDS: Record<string, CertificatePayout> = {
  monthly: "monthly",
  quarterly: "quarterly",
  semiannual: "semiannual",
  semi_annual: "semiannual",
  annual: "annual",
  yearly: "annual",
  maturity: "maturity",
  at_maturity: "maturity",
};

function parseProducts(json: Record<string, unknown>, bankIds: string[], config: MarketConfig): { rows: CertificateRow[]; pageTime?: string } | null {
  const rows: CertificateRow[] = [];
  const bounds = config.bounds.certificate_rate_pct;
  for (const item of Array.isArray(json.products) ? json.products.slice(0, 12) : []) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const bank = marketBankFor(String(record.bank))?.id;
    const ratePct = toNumber(record.rate_pct);
    const termMonths = toNumber(record.term_months);
    const payout = PAYOUT_WORDS[String(record.payout ?? "").toLowerCase()];
    const product = typeof record.product === "string" ? record.product.trim().slice(0, 80) : "";
    if (!bank || !bankIds.includes(bank) || !product || !payout) continue;
    if (ratePct === null || ratePct < bounds.min || ratePct > bounds.max) continue;
    if (termMonths === null || !Number.isInteger(termMonths) || termMonths < 1 || termMonths > 600) continue;
    if (config.requireEvidence && !evidenceHas(record.evidence, ratePct)) continue;
    rows.push({ bank, product, kind: record.kind === "deposit" ? "deposit" : "certificate", termMonths, ratePct, payout });
  }
  if (!rows.length) return null;
  const pageTime = typeof json.page_time === "string" ? json.page_time.trim().slice(0, 60) : "";
  return { rows, ...(pageTime ? { pageTime } : {}) };
}

function factOf(row: CertificateRow, source: { name: string; url: string }, asOf: Date, stale: boolean, basis: "grounded" | "admin_table", reportedTime?: string): MarketFact {
  const bank = MARKET_BANKS.find((entry) => entry.id === row.bank)!;
  return makeFact({
    ref: `cert_${row.bank}_${row.termMonths}m_${row.payout}`,
    label: `${bank.ar}: ${row.product}`,
    value: round(row.ratePct),
    unit: "% في السنة",
    currency: "EGP",
    source,
    asOf,
    stale,
    basis,
    ...(reportedTime ? { reportedTime } : {}),
    meta: {
      bank: bank.id,
      kind: row.kind,
      termMonths: row.termMonths,
      payout: row.payout,
      payoutLabel: CERTIFICATE_PAYOUT_LABELS[row.payout],
      ...(row.minAmount ? { minAmount: row.minAmount } : {}),
    },
  });
}

/** Days from the table's date to today's Cairo date; null when the table was never dated. */
function tableAgeDays(updatedAt: string, now: Date): number | null {
  if (!updatedAt) return null;
  return Math.floor((Date.parse(`${businessDateKey(now)}T00:00:00Z`) - Date.parse(`${updatedAt}T00:00:00Z`)) / 86_400_000);
}

function tableFacts(rows: CertificateRow[], updatedAt: string, stale: boolean): MarketFact[] {
  const asOf = parseBusinessInstant(`${updatedAt} 00:00`);
  return rows.slice(0, MAX_FACTS).map((row) => {
    const bank = MARKET_BANKS.find((entry) => entry.id === row.bank)!;
    return factOf(row, { name: `${bank.ar} (جدول الأدمن)`, url: row.sourceUrl ?? bank.site }, asOf, stale, "admin_table");
  });
}

async function computeGrounded(bankIds: string[], config: MarketConfig, ctx: MarketCallContext, key: string, oldRows: CertificateRow[], updatedAt: string): Promise<Computed | ReturnType<typeof failure>> {
  const now = ctx.now ?? new Date();
  let costUsd = 0;
  let reason: ReturnType<typeof failure>["reason"] = "no_confirmed_value";
  if (!(await inCooldown(key))) {
    const found = await groundedLookup({ purpose: "quote", label: "certificates", prompt: prompt(bankIds), config, ctx, parse: (json) => parseProducts(json, bankIds, config), maxTokens: 2_000 });
    costUsd += found.costUsd;
    if (found.ok) {
      return {
        ok: true,
        facts: found.data.rows.map((row) => factOf(row, found.source, now, false, "grounded", found.data.pageTime)),
        notes: ["العوائد اتقرت من صفحات حقيقية وقت السؤال، والمصدر المكتوب هو أول صفحة اتقرت. العائد ممكن يتغير، فقول المصدر والوقت. الشهادات معلومة مش ترشيح."],
        degraded: false,
        costUsd,
        staleAfterSeconds: config.ttlSeconds.certificates * 3,
      };
    }
    reason = found.reason;
    if (found.reason === "no_confirmed_value" || found.reason === "timeout" || found.reason === "provider_error") {
      await startCooldown(key, config.failureCooldownSeconds);
    }
  }
  const wanted = oldRows.filter((row) => bankIds.includes(row.bank));
  if (wanted.length && updatedAt && reason !== "budget" && reason !== "quota") {
    return {
      ok: true,
      facts: tableFacts(wanted, updatedAt, true),
      notes: [`مفيش بحث مؤكد دلوقتي، فدي آخر أرقام عندي من جدول اتحدث بتاريخ ${updatedAt}. قول إن التاريخ قديم وإن العائد ممكن يكون اتغير.`],
      degraded: true,
      costUsd,
      staleAfterSeconds: 0,
    };
  }
  return failure(reason, costUsd);
}

export async function certificatesQuote(input: MarketQuoteInput, ctx: MarketCallContext, config: MarketConfig): Promise<MarketQuoteResult> {
  const now = ctx.now ?? new Date();
  const kindFilter = input.asset?.trim().toLowerCase();
  if (kindFilter && kindFilter !== "certificate" && kindFilter !== "deposit") return failure("bad_request");
  let bankId: string | null = null;
  if (input.bank?.trim()) {
    bankId = marketBankFor(input.bank)?.id ?? null;
    if (!bankId) return failure("bad_request");
  }
  const bankIds = bankId ? [bankId] : DEFAULT_BANK_IDS;
  const matches = (row: CertificateRow) => bankIds.includes(row.bank) && (!kindFilter || row.kind === kindFilter);

  // The admin's table, while it is recent: free and instant.
  const { rows, updatedAt } = config.certificates;
  const age = tableAgeDays(updatedAt, now);
  const wanted = rows.filter(matches);
  if (age !== null && age >= -1 && age <= config.certificatesFreshDays && wanted.length && (bankId || new Set(wanted.map((row) => row.bank)).size >= 2)) {
    return {
      ok: true,
      kind: "certificates",
      facts: tableFacts(wanted, updatedAt, false),
      notes: [`الأرقام من جدول بيحدّثه فريق التطبيق بتاريخ ${updatedAt}. قول التاريخ، والعائد ممكن يتغير. الشهادات معلومة مش ترشيح.`],
      degraded: false,
      fromCache: false,
      costUsd: 0,
    };
  }

  const key = marketCacheKey("certificates", config.fingerprint, bankId ?? "all");
  const result = await serveQuote({
    kind: "certificates",
    key,
    ttlSeconds: config.ttlSeconds.certificates,
    ctx,
    compute: () => computeGrounded(bankIds, config, ctx, key, rows.filter((row) => bankIds.includes(row.bank)), updatedAt),
    select: (facts) => (kindFilter ? facts.filter((fact) => fact.meta?.kind === kindFilter) : facts),
  });
  return result;
}
