/**
 * One lookup the model answers, from the checks before it to the facts after it:
 *
 *   before: Google Search not refused lately, the day's AI cost not spent, the call's own remaining budget, the quotas;
 *   the call: askGrounded, priced from its tokens and its search queries, recorded in the AI ledger without content;
 *   after:  grounded on a real page (else nothing), the JSON read and checked by the kind's own `parse`.
 *
 * It returns the data with the page it was grounded on, or a reason. A number the model wrote without a page is never
 * returned, and a refusal of Google Search is `search_unavailable`, never a guess.
 */
import { recordAiLedger } from "../../lib/ai-ledger";
import { costAtRates, PUBLISHED_RATES, ratesFor, type ModelRates } from "../../lib/ai-pricing";
import { assertDailyAiCost } from "../../lib/feature-switches";
import { createLogger } from "../../lib/log";
import { getSystemSettings } from "../../lib/settings-cache";
import type { MarketConfig } from "./config";
import { askGrounded, GroundedError, type GroundedAnswer } from "./grounded-model";
import { groundingIsDown, markGroundingDown, takeLookup } from "./shared-state";
import type { MarketCallContext, MarketFailureReason, MarketSource } from "./types";

const log = createLogger("market");

/** Tokens a typical lookup uses, to estimate whether the call's remaining budget can pay for one. */
const TYPICAL_INPUT_TOKENS = 3_000;
const TYPICAL_OUTPUT_TOKENS = 600;

export interface GroundedLookupInput<T> {
  /** `quote` (a price or rate) or `search` (an in-domain question): it picks the quotas and the ledger channel. */
  purpose: "quote" | "search";
  /** For the ledger's metadata and the logs: the kind and asset, never what was asked. */
  label: string;
  prompt: string;
  system?: string;
  config: MarketConfig;
  ctx: MarketCallContext;
  /** Reads the model's JSON and returns the data, or null when nothing in it is believable. */
  parse: (json: Record<string, unknown>) => T | null;
  /** Hosts a source must belong to; when set, only such sources are kept and at least one is needed. */
  onlyDomains?: string[];
  maxTokens?: number;
}

export type GroundedLookupResult<T> =
  | { ok: true; data: T; source: MarketSource; sources: MarketSource[]; costUsd: number; model: string }
  | { ok: false; reason: MarketFailureReason; costUsd: number };

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** True when a host is one of the domains or a subdomain of one. */
export function hostAllowed(host: string, domains: string[]): boolean {
  const clean = host.toLowerCase().replace(/^www\./, "");
  return !!clean && domains.some((domain) => clean === domain || clean.endsWith(`.${domain}`));
}

/** A source's host: Google reports the site's domain as the chunk title and the page as a redirect address. */
function sourceHost(title: string, url: string): string {
  const fromTitle = title.toLowerCase().replace(/^www\./, "");
  if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(fromTitle)) return fromTitle;
  return hostOf(url);
}

/** The first JSON object in a model's text, with or without a code fence around it; null when there is none. */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          const value: unknown = JSON.parse(text.slice(start, index + 1));
          return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** A number as a page writes it: Arabic-Indic digits, thousands separators and a decimal comma included. */
export function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const western = value
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/٫/g, ".")
    .replace(/[٬,\s]/g, "")
    .replace(/[^\d.+-]/g, "");
  if (!western) return null;
  const parsed = Number(western);
  return Number.isFinite(parsed) ? parsed : null;
}

/** True when the line the model quoted from the page contains the number it gave. */
export function evidenceHas(evidence: unknown, value: number): boolean {
  if (typeof evidence !== "string" || !evidence.trim()) return false;
  const text = evidence
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/٫/g, ".")
    .replace(/[٬,\s]/g, "");
  const forms = new Set([String(value), value.toFixed(2), value.toFixed(1)]);
  if (value >= 100) {
    forms.add(String(Math.round(value)));
    forms.add(String(Math.trunc(value)));
  }
  return [...forms].some((form) => text.includes(form));
}

async function ratesOf(model: string): Promise<ModelRates> {
  const rates = await ratesFor("gemini", model).catch(() => null);
  if (rates) return rates;
  const published = PUBLISHED_RATES[model] ?? PUBLISHED_RATES["gemini-3.8-flash"];
  return { input: published.input, output: published.output, cached: published.cached ?? published.input, source: "published" };
}

/** What the lookup costs at the provider: its tokens, and each Google Search query at the configured fee. */
export async function lookupCostUsd(model: string, inputTokens: number, outputTokens: number, queries: number, searchFeeUsd: number): Promise<number> {
  const tokens = costAtRates(await ratesOf(model), { promptTokens: inputTokens, completionTokens: outputTokens });
  return Number((tokens + queries * searchFeeUsd).toFixed(8));
}

async function estimatedCostUsd(config: MarketConfig): Promise<number> {
  return lookupCostUsd(config.models[0], TYPICAL_INPUT_TOKENS, TYPICAL_OUTPUT_TOKENS, 1, config.searchFeeUsd);
}

export async function groundedLookup<T>(input: GroundedLookupInput<T>): Promise<GroundedLookupResult<T>> {
  const { config, ctx } = input;
  const now = ctx.now ?? new Date();
  const fail = (reason: MarketFailureReason, costUsd = 0): GroundedLookupResult<T> => ({ ok: false, reason, costUsd });

  if (await groundingIsDown()) return fail("search_unavailable");

  const settings = await getSystemSettings();
  try {
    await assertDailyAiCost(settings);
  } catch {
    log.warn({ event: "market.budget_stop", scope: "daily_cost", label: input.label }, "The day's AI cost cap stopped a market lookup");
    return fail("budget");
  }
  if (ctx.budgetRemainingUsd !== undefined && ctx.budgetRemainingUsd < (await estimatedCostUsd(config))) {
    log.info({ event: "market.budget_stop", scope: "call_budget", label: input.label }, "The call's remaining budget cannot pay for a market lookup");
    return fail("budget");
  }

  const limits =
    input.purpose === "search"
      ? { userDaily: config.searchUserDaily, call: config.searchCall, globalDaily: config.globalDailyLookups }
      : { userDaily: config.userDailyLookups, call: config.callLookups, globalDaily: config.globalDailyLookups };
  const taken = await takeLookup(ctx.identity, ctx.callId, limits, input.purpose, now);
  if (!taken.allowed) {
    log.info({ event: "market.quota_stop", scope: taken.scope, purpose: input.purpose, label: input.label }, "A market lookup was refused by a quota");
    return fail("quota");
  }

  const startedAt = Date.now();
  let answer: GroundedAnswer;
  try {
    answer = await askGrounded({ prompt: input.prompt, system: input.system, config, settings, signal: ctx.signal, maxTokens: input.maxTokens });
  } catch (error) {
    const reason = error instanceof GroundedError ? error.reason : "provider_error";
    const httpStatus = error instanceof GroundedError ? (error.status ?? 0) : 0;
    const channelPrefix = ctx.channel && ctx.channel !== "voice" ? ctx.channel : "voice";
    void recordAiLedger({
      userId: ctx.identity.userId,
      userType: ctx.identity.userType,
      channel: input.purpose === "search" ? `${channelPrefix}_market_search` : `${channelPrefix}_market`,
      providerSlug: "gemini",
      modelId: config.models[0] ?? "unknown",
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: Date.now() - startedAt,
      httpStatus,
      finishReason: reason,
      outcome: reason,
      metadata: { label: input.label },
    });
    if (reason === "search_unavailable") {
      await markGroundingDown(config.groundingBackoffSeconds);
      log.warn({ event: "market.search_unavailable", label: input.label, backoffSeconds: config.groundingBackoffSeconds }, "Google Search was refused; not asked again for a while");
      return fail("search_unavailable");
    }
    log.warn({ event: "market.lookup_failed", reason, label: input.label }, "A market lookup failed");
    return fail(reason === "timeout" ? "timeout" : "provider_error");
  }

  const costUsd = await lookupCostUsd(answer.model, answer.inputTokens, answer.outputTokens, answer.queries.length, config.searchFeeUsd);
  const channelPrefix = ctx.channel && ctx.channel !== "voice" ? ctx.channel : "voice";
  void recordAiLedger({
    userId: ctx.identity.userId,
    userType: ctx.identity.userType,
    channel: input.purpose === "search" ? `${channelPrefix}_market_search` : `${channelPrefix}_market`,
    providerSlug: "gemini",
    modelId: answer.model,
    promptTokens: answer.inputTokens,
    completionTokens: answer.outputTokens,
    latencyMs: answer.latencyMs,
    costUsd,
    metadata: { label: input.label, searchQueries: answer.queries.length, sources: answer.sources.length },
  });

  const kept = input.onlyDomains
    ? answer.sources.filter((source) => hostAllowed(sourceHost(source.title, source.url), input.onlyDomains!))
    : answer.sources;
  if (!kept.length) {
    log.info({ event: "market.ungrounded", label: input.label, sources: answer.sources.length, allowlisted: !!input.onlyDomains }, "A lookup had no page to stand on");
    return fail("no_confirmed_value", costUsd);
  }
  const json = extractJsonObject(answer.text);
  const data = json ? input.parse(json) : null;
  if (data === null) {
    log.info({ event: "market.unbelievable", label: input.label }, "A lookup's answer was unreadable or outside the bounds");
    return fail("no_confirmed_value", costUsd);
  }

  // Prefer a page of a known Egyptian finance site as the one a fact points to.
  const known = config.domains;
  const sources: MarketSource[] = kept.map((source) => ({ name: sourceHost(source.title, source.url) || source.title || "web", url: source.url }));
  const preferred = sources.find((source) => hostAllowed(source.name, known)) ?? sources[0];
  log.info({ event: "market.lookup", label: input.label, model: answer.model, sources: sources.length, queries: answer.queries.length, ms: answer.latencyMs, costUsd }, "Market lookup answered");
  return { ok: true, data, source: preferred, sources, costUsd, model: answer.model };
}
