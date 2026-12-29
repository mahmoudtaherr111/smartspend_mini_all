/**
 * One way to call a model, over any provider, with a chain to fall back to.
 *
 * What this replaces: four near-identical client files and an `if (provider === …)`
 * ladder that picked ONE provider and, when it failed, gave up on the model entirely.
 * The keys for the other three were sitting right there in the same request. A 429 on
 * Gemini dropped a paying user's long narrative to the rule engine while Groq was idle.
 *
 * Three things this owns, none of which existed:
 *
 *   1. A CHAIN, ordered by priority, not a single provider. The head of the chain is
 *      whatever the caller asked for, so the healthy path is bit-for-bit what it was.
 *   2. A CIRCUIT BREAKER, so a provider that is down costs one request its timeout
 *      rather than costing every request its timeout — and so `ai_providers.healthStatus`
 *      finally has a writer instead of the admin dashboard's permanent green dot.
 *   3. FAILURE CLASSIFICATION. "Rate limited" and "your key is wrong" need opposite
 *      responses; both used to be `catch (err)`. A bad key opens the breaker, a 429
 *      moves to the next provider without holding it against this one, and a schema
 *      the provider cannot parse is asked for more loosely (json_schema, then
 *      json_object, then nothing) rather than failing.
 *
 * Deliberately not here: prompt building, taxonomy, parsing, or anything that knows what
 * a transaction is. This file moves strings to a provider and back.
 */
import { createHash } from "node:crypto";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { Anthropic, callClaude, type ClaudeResult } from "./anthropic-client";
import { assertSafePublicHttpsUrl } from "./ssrf-guard";

export type LlmProtocol = "openai" | "gemini" | "anthropic";

/** A connector's stored protocol as one the router speaks; anything unknown is OpenAI-compatible. */
export function asLlmProtocol(protocol: string | null | undefined): LlmProtocol {
  return protocol === "gemini" || protocol === "anthropic" ? protocol : "openai";
}

/** One provider+model the router may try. */
export interface LlmRoute {
  /** Provider identity, e.g. "gemini", "groq", "openrouter", or any admin-defined slug. */
  slug: string;
  protocol: LlmProtocol;
  /** Ignored for gemini, which the SDK addresses itself. */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Lower runs first. Mirrors `ai_providers.priority`. */
  priority: number;
  /** `ai_providers.id`, when the route came from the database. */
  providerId?: number;
  /**
   * Ask the provider to skip visible reasoning. Set for models the admin marked as
   * reasoning-capable: they answer into `reasoning_content` and leave `content` null,
   * which reads downstream as a provider that returned nothing.
   */
  suppressReasoning?: boolean;
  /** Per-route deadline. Some hosted endpoints are an order of magnitude slower. */
  timeoutMs?: number;
}

/**
 * A response schema in the shape both protocols understand.
 *
 * `SchemaType.STRING` is the literal string `"string"`, so a Gemini schema is already
 * JSON Schema in all the ways that matter here. The adapters massage the differences.
 */
export interface StructuredSchema {
  type: string;
  properties?: Record<string, unknown>;
  required?: string[];
  items?: unknown;
  [key: string]: unknown;
}

export interface LlmImage {
  mimeType: string;
  /** Pure base64 payload without a data-URI prefix. */
  data: string;
}

export interface LlmRequest {
  systemPrompt: string;
  userPrompt: string;
  /** Optional inline images attached to the user turn (multimodal calls such as receipts). */
  images?: LlmImage[];
  maxOutputTokens: number;
  /**
   * Ask for the least thinking the model allows. For a reply of a few dozen tokens
   * (classification), thinking only adds latency and cost, and its tokens come out of
   * `maxOutputTokens`, so a small cap ends in MAX_TOKENS. Gemini 3 gets `thinkingLevel`; on the
   * OpenAI-compatible hosts whose dialect is known (OpenAI, DeepSeek, OpenRouter, Groq's reasoning
   * models) thinking is turned off or kept low, with headroom where it cannot be turned off
   * (`applyThinkingSuppression`). A model that refuses the setting is asked once more without it.
   */
  lowThinking?: boolean | "minimal";
  temperature?: number;
  /** Asked for, never assumed: `degradedSchema` reports whether it survived. */
  schema?: StructuredSchema;
  /** Per-attempt ceiling. */
  timeoutMs?: number;
  /**
   * Ceiling for the WHOLE chain, measured from the first attempt.
   *
   * `timeoutMs` bounds one provider; five providers at 25 seconds each bounded nothing
   * that the user experiences, and the client had usually given up long before the last
   * one was tried — while every request after the abandonment kept running and kept
   * costing. With a deadline, a route is only started if there is time left in which its
   * answer could still be useful.
   */
  deadlineMs?: number;
  /**
   * Lets the caller shape the prompt for whoever actually serves the request.
   *
   * Models want different things — Fireworks' instruct models take a terser system
   * prompt than Gemini. Without this the fallback would send the primary's prompt to a
   * model it was not written for, which is a quality regression hiding inside a
   * reliability feature. Called once per route, so it should be cheap or memoized.
   */
  promptFor?: (route: LlmRoute) => { systemPrompt: string; userPrompt: string };
  /**
   * `systemPrompt` is the same on every call: have each provider bill it at its cached rate, in its own way.
   *   - Gemini: an explicit context cache (`prompt-cache.ts`), since its own caching hits only when it happens to.
   *   - Claude: a `cache_control` mark on the system block. Writing the cache costs 1.25x input, reading it 0.1x.
   *   - OpenAI GPT-5.6 and later: explicit mode with a breakpoint after the system message, so only the shared part is
   *     written (1.25x) and never the sentence; without a breakpoint nothing is written or cached.
   *   - Older OpenAI models: caching is automatic and free to write; a stable `prompt_cache_key` routes calls with this
   *     prompt to the same cache.
   *   - DeepSeek and the other compatible hosts cache a repeated prefix on their own; nothing is sent.
   * Where a cache costs something to keep or to write, it is used only once the last hour had `minPerHour` calls with
   * this prompt (counted across servers; 0 is from the first call). A cache that cannot be had never fails the call.
   */
  promptCache?: { minPerHour: number };
}

/** Where the routes learn whether this prompt is busy enough to cache, and Gemini's cache name. Installed at boot. */
export interface PromptCacheStore {
  /** Counts this call and says whether the last hour had at least `minPerHour` calls with this prompt. */
  busy(input: { apiKey: string; model: string; systemPrompt: string; minPerHour: number }): Promise<boolean>;
  /** Gemini: the cache to send, or null to send the prompt itself (and possibly start creating one for later calls). */
  nameFor(input: { apiKey: string; model: string; systemPrompt: string; minPerHour: number }): Promise<string | null>;
  /** Gemini no longer knows this cache: stop handing it out. */
  forget(input: { apiKey: string; model: string; systemPrompt: string }): Promise<void>;
}

let promptCacheStore: PromptCacheStore | null = null;

export function setPromptCacheStore(store: PromptCacheStore | null): void {
  promptCacheStore = store;
}

/** Looking a cache up must never slow a recording down: past this, the call goes without it. */
const PROMPT_CACHE_LOOKUP_MS = 250;

type PromptCacheInput = { apiKey: string; model: string; systemPrompt: string; minPerHour: number };

async function askPromptCache<T>(route: LlmRoute, req: LlmRequest, fallback: T, ask: (store: PromptCacheStore, input: PromptCacheInput) => Promise<T>): Promise<T> {
  const store = promptCacheStore;
  if (!store || !req.promptCache || !req.systemPrompt) return fallback;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      ask(store, { apiKey: route.apiKey, model: route.model, systemPrompt: req.systemPrompt, minPerHour: req.promptCache.minPerHour }),
      new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), PROMPT_CACHE_LOOKUP_MS); }),
    ]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

const promptCacheFor = (route: LlmRoute, req: LlmRequest) =>
  askPromptCache<string | null>(route, req, null, (store, input) => store.nameFor(input));

const promptCacheBusy = (route: LlmRoute, req: LlmRequest) =>
  askPromptCache(route, req, false, (store, input) => store.busy(input));

/** The same key for every call with this prompt, so OpenAI routes them to the same cache. Names no user. */
export function promptCacheKey(systemPrompt: string): string {
  return `ss-${createHash("sha256").update(systemPrompt).digest("hex").slice(0, 24)}`;
}

/** OpenAI's models with explicit cache breakpoints: GPT-5.6 and later. */
export function hasCacheBreakpoints(model: string): boolean {
  const match = /^gpt-(\d+)(?:\.(\d+))?/.exec(model.toLowerCase());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2] ?? 0);
  return major > 5 || (major === 5 && minor >= 6);
}

/** Gemini refused the cache itself (expired, deleted, another key's): the same call without it can still succeed. */
function isPromptCacheFailure(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  const message = String((err as Error | null)?.message ?? "");
  return status === 404 || /cached.?content/i.test(message);
}

export type FailureKind =
  | "rate_limited"
  | "auth"
  | "unsupported_schema"
  | "server"
  | "timeout"
  | "network"
  | "empty_response"
  /**
   * The provider answered 200 with a reply it had to cut short.
   *
   * Transport success and semantic success are different facts, and conflating them is
   * how a JSON object severed mid-key reached the parser as a successful classification.
   * A truncated answer is worth trying somewhere else; a parse error after the fact is
   * not, because by then the chain has already returned.
   */
  | "truncated";

export interface LlmAttempt {
  slug: string;
  model: string;
  ok: boolean;
  latencyMs: number;
  failure?: FailureKind;
  status?: number;
  message?: string;
  /**
   * What THIS attempt cost, whether or not it produced the answer.
   *
   * Accounting used to read the winning call only, so a first provider that consumed
   * 90 input tokens and returned an empty body was billed as free. Every failed attempt
   * past the request boundary spent real input tokens; a ledger that cannot see them
   * under-reports by exactly the amount the failover cost.
   */
  promptTokens?: number;
  /** Output tokens, thinking included: budgets read this. */
  completionTokens?: number;
  /** The part of `completionTokens` the model spent thinking, when the provider reports it. */
  reasoningTokens?: number;
  /** Prompt tokens the provider served from its own cache. Not new spend. */
  cachedTokens?: number;
  /** Prompt tokens written to the provider's cache on this call, billed above the input rate (Claude, GPT-5.6+). */
  cacheWriteTokens?: number;
  totalTokens?: number;
  /** Verbatim from the provider: "stop", "length", "content_filter", … */
  finishReason?: string;
  /** Milliseconds the provider asked us to wait, from `Retry-After`. */
  retryAfterMs?: number;
}

export interface LlmResponse {
  text: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  route: LlmRoute;
  latencyMs: number;
  /** Every route tried, in order — the audit trail for the admin funnel. */
  attempts: LlmAttempt[];
  /**
   * Summed over every attempt, including the ones that failed.
   *
   * The top-level `promptTokens`/`completionTokens` describe the call that answered,
   * which is what the caller wants to reason about. This is what the request actually
   * cost, which is what billing wants. They are different numbers whenever a failover
   * happened, and reporting only the first is why cost telemetry disagreed with the
   * provider invoices.
   */
  attemptTotals: {
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
    totalTokens: number;
  };
  /** True when the provider would not honour the schema and we sent the request anyway. */
  degradedSchema: boolean;
}

export class LlmChainError extends Error {
  constructor(
    message: string,
    readonly attempts: LlmAttempt[],
  ) {
    super(message);
    this.name = "LlmChainError";
  }
}

// ─── Circuit breaker ────────────────────────────────────────────────────────

/**
 * In-process on purpose.
 *
 * A shared breaker in Redis would be more accurate across instances, but it would make
 * every classification depend on Redis being up — importing an availability problem into
 * the layer whose whole job is surviving one. Each instance learns for itself within a
 * cooldown; the cost of that is one wasted request per instance per cooldown.
 */
interface BreakerState {
  consecutiveFailures: number;
  openedAt: number;
  /** Wall-clock instant the route may be tried again. Honours `Retry-After`. */
  openUntil: number;
  lastFailure?: FailureKind;
  lastMessage?: string;
}

const OPEN_AFTER_FAILURES = 3;
const COOLDOWN_MS = 60_000;
/** A bad key does not fix itself in a minute, and each retry is a wasted round trip. */
const AUTH_COOLDOWN_MS = 10 * 60_000;
/** However long a provider asks us to wait, stop believing it after this. */
const MAX_COOLDOWN_MS = 30 * 60_000;

const breakers = new Map<string, BreakerState>();

/**
 * Health is per ROUTE, not per provider name.
 *
 * A gateway is one slug in front of many models. Keying on the slug meant a 401 on a
 * model whose key had been revoked condemned every sibling model behind the same
 * gateway — including the ones the admin had configured precisely as its backup.
 */
export function routeKey(slug: string, model: string): string {
  return `${slug}::${model}`;
}

/** Called when the health of a route changes. Wired to the DB by the caller. */
export type HealthReporter = (
  slug: string,
  status: "healthy" | "degraded" | "down",
  detail?: string,
) => void;

let reportHealth: HealthReporter = () => {};

export function setHealthReporter(fn: HealthReporter): void {
  reportHealth = fn;
}

/** Called on auth or quota/billing failures so key errors surface in the admin console. Wired at boot. */
export type KeyErrorReporter = (info: {
  slug: string;
  model: string;
  kind: FailureKind;
  status?: number;
  message: string;
}) => void;

let reportKeyError: KeyErrorReporter = () => {};

export function setKeyErrorReporter(fn: KeyErrorReporter): void {
  reportKeyError = fn;
}

const QUOTA_OR_BILLING_MSG = /quota|billing|insufficient|credit|payment required|monthly limit|spend limit|hard limit/i;
const TRANSIENT_RATE_LIMIT_MSG = /rate[ _-]?limit.*exceeded|per[- ]minute|rpm|tpm|requests per/i;

function isKeyOrQuotaFailure(kind: FailureKind, status: number | undefined, message: string): boolean {
  if (kind === "auth" || status === 402) return true;
  if (kind === "rate_limited" && QUOTA_OR_BILLING_MSG.test(message) && !TRANSIENT_RATE_LIMIT_MSG.test(message)) return true;
  return false;
}

/** Reports auth or quota/billing failures from callers outside `executeLlmChain` so they stay DB-free. */
export function reportProviderKeyError(info: {
  slug: string;
  model: string;
  status?: number;
  message: string;
}): void {
  const kind = info.status
    ? classifyHttpStatus(info.status, info.message)
    : classifyThrownError(new Error(info.message)).kind;
  if (isKeyOrQuotaFailure(kind, info.status, info.message)) {
    reportKeyError({
      slug: info.slug,
      model: info.model,
      kind,
      status: info.status,
      message: info.message,
    });
  }
}

function stateIsOpen(state: BreakerState | undefined, now: number): boolean {
  if (!state || state.consecutiveFailures < OPEN_AFTER_FAILURES) return false;
  return now < state.openUntil;
}

/**
 * Is this route currently shut out? A PURE question.
 *
 * It used to answer by mutating: past the cooldown it decremented the failure count and
 * returned false, so asking about the breaker was how the breaker half-opened. Three
 * things read this — the chain (twice per request, once for each partition) and the
 * admin dashboard's polling — and every one of them silently consumed the single probe
 * the design intended to grant. A dashboard left open on a broken provider handed it a
 * free attempt every refresh.
 *
 * Half-open now falls out of the arithmetic instead: past `openUntil` this returns false,
 * the route is tried once like any other, and a failure sets a fresh `openUntil`.
 */
export function isCircuitOpen(slug: string, now = Date.now(), model?: string): boolean {
  if (model !== undefined) return stateIsOpen(breakers.get(routeKey(slug, model)), now);

  // No model named: the question is about the provider. It is shut out only if every
  // route we know of for it is.
  const prefix = `${slug}::`;
  let seen = false;
  for (const [key, state] of breakers) {
    if (!key.startsWith(prefix)) continue;
    seen = true;
    if (!stateIsOpen(state, now)) return false;
  }
  return seen;
}

function recordSuccess(route: LlmRoute): void {
  const key = routeKey(route.slug, route.model);
  const had = breakers.get(key);
  breakers.delete(key);
  if (had && had.consecutiveFailures >= OPEN_AFTER_FAILURES) {
    reportHealth(route.slug, "healthy");
  }
}

function recordFailure(
  route: LlmRoute,
  kind: FailureKind,
  message: string,
  retryAfterMs?: number,
  status?: number,
): void {
  const key = routeKey(route.slug, route.model);
  const state = breakers.get(key) || { consecutiveFailures: 0, openedAt: 0, openUntil: 0 };
  state.consecutiveFailures++;
  state.lastFailure = kind;
  state.lastMessage = message;

  if (isKeyOrQuotaFailure(kind, status, message)) {
    reportKeyError({ slug: route.slug, model: route.model, kind, status, message });
  }

  // An unusable key is not a flaky provider — open on the first one rather than paying
  // for two more round trips to learn what the 401 already said.
  const trip = kind === "auth" || state.consecutiveFailures >= OPEN_AFTER_FAILURES;
  if (trip) {
    if (kind === "auth") state.consecutiveFailures = OPEN_AFTER_FAILURES;
    const now = Date.now();
    // The provider knows better than our constant when it will serve us again. A 429
    // that names 600 seconds means 600 seconds; retrying at 60 is how a rate limit
    // becomes a rate limit plus ten wasted round trips.
    const cooldown = Math.min(
      MAX_COOLDOWN_MS,
      retryAfterMs ?? (kind === "auth" ? AUTH_COOLDOWN_MS : COOLDOWN_MS),
    );
    state.openedAt = now;
    state.openUntil = now + cooldown;
    reportHealth(route.slug, "down", `${kind}: ${message.slice(0, 180)}`);
  } else {
    reportHealth(route.slug, "degraded", `${kind}: ${message.slice(0, 180)}`);
  }
  breakers.set(key, state);
}

/** Test seam. Also forgets which structure each route was found to accept. */
export function resetCircuitBreakers(): void {
  breakers.clear();
  schemaModes.clear();
}

export function circuitSnapshot(now = Date.now()): Array<{
  slug: string;
  model: string;
  failures: number;
  open: boolean;
  openUntil: number;
  lastFailure?: FailureKind;
}> {
  return [...breakers.entries()].map(([key, s]) => {
    const [slug, model = ""] = key.split("::");
    return {
      slug,
      model,
      failures: s.consecutiveFailures,
      open: stateIsOpen(s, now),
      openUntil: s.openUntil,
      lastFailure: s.lastFailure,
    };
  });
}

/**
 * Seconds or an HTTP-date, per RFC 9110. Returns undefined for anything else rather
 * than guessing, because a wrong cooldown is worse than the default one.
 */
export function parseRetryAfter(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, at - now);
}

// ─── Failure classification ─────────────────────────────────────────────────

const INVALID_KEY_400 = /api[ _-]?key\s+(?:not\s+valid|is\s+invalid|invalid|expired|revoked)|invalid[ _-]?api[ _-]?key|api_key_invalid/i;
const BILLING_400 = /credit balance is too low|insufficient[ _-]?(?:balance|credit|credits|funds)|payment required|billing.*(?:disabled|inactive|required|not enabled)/i;

export function classifyHttpStatus(status: number, message = ""): FailureKind {
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 402 || status === 403) return "auth";
  if (status === 400 || status === 422) {
    if (INVALID_KEY_400.test(message) || BILLING_400.test(message)) return "auth";
    return "unsupported_schema";
  }
  return "server";
}

/**
 * Providers report the same conditions as prose in a dozen shapes. This reads the
 * message only when there is no status code to read instead.
 */
export function classifyThrownError(err: unknown): { kind: FailureKind; message: string } {
  const message = (err as { message?: string })?.message || String(err);
  const name = (err as { name?: string })?.name || "";
  const status = Number((err as { status?: number })?.status || 0);

  if (status) return { kind: classifyHttpStatus(status, message), message };
  if (name === "AbortError" || /timed? ?out/i.test(message)) return { kind: "timeout", message };
  if (/\b429\b|rate limit|quota|resource[_ ]exhausted/i.test(message)) {
    return { kind: "rate_limited", message };
  }
  if (/\b40[123]\b|api key|unauthorized|permission denied|credit balance is too low|insufficient[ _-]?(?:balance|credit|credits|funds)/i.test(message)) {
    return { kind: "auth", message };
  }
  if (/\b5\d\d\b|internal error|unavailable|overloaded/i.test(message)) {
    return { kind: "server", message };
  }
  return { kind: "network", message };
}

/** Gemini's SDK gives the HTTP status of a refused call on the error: kept, it says the call was answered and not billed. */
function geminiFailure(err: unknown): ProviderError {
  const { kind, message } = classifyThrownError(err);
  return new ProviderError(kind, message, Number((err as { status?: number } | null)?.status) || undefined);
}

// ─── Adapters ───────────────────────────────────────────────────────────────

interface Usage {
  promptTokens: number;
  /** Output, thinking included. */
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  cacheWriteTokens?: number;
  /** The part of `completionTokens` spent thinking. */
  reasoningTokens?: number;
}

const NO_USAGE: Usage = {
  promptTokens: 0,
  completionTokens: 0,
  cachedTokens: 0,
  totalTokens: 0,
};

interface AdapterResult extends Usage {
  text: string;
  finishReason?: string;
}

class ProviderError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
    readonly status?: number,
    /**
     * What the failed call still cost. A 200 with an empty body, or one cut off at the
     * token limit, consumed its whole input; only a request that never reached the
     * provider is free.
     */
    readonly usage?: Usage,
    readonly retryAfterMs?: number,
    readonly finishReason?: string,
  ) {
    super(message);
  }
}

/** Models that reason before every reply whatever they are asked. */
const ALWAYS_REASONS = /gpt-oss/i;
/** Output tokens added for such a model, so a short reply is not cut off by its reasoning. */
const REASONING_HEADROOM_TOKENS = 700;

/**
 * OpenAI's reasoning models: the o-series and GPT-5 onwards, optionally written with OpenRouter's `openai/` prefix.
 * On OpenAI's own host they refuse `max_tokens` and any `temperature` but the default, and take `reasoning_effort`.
 */
export function isOpenAiReasoningModel(model: string): boolean {
  return /^(?:openai\/)?(?:o\d|gpt-(?:[5-9]|\d{2,}))/i.test(model);
}

/** The base URL's host is this domain or one under it. */
function onHost(route: LlmRoute, domain: string): boolean {
  const host = hostOf(route.baseUrl).toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * How to ask a provider not to think out loud.
 *
 * There is no standard for this, and sending one vendor's extension to another is not
 * harmless: DeepSeek's own API documents `thinking: { type: "disabled" }` and has
 * thinking ON by default, so the vLLM-style `chat_template_kwargs.thinking=false` was
 * ignored and the model spent its entire output budget reasoning into a field the
 * OpenAI shape does not have — returning, as far as the caller could tell, nothing.
 *
 * Keyed on the base URL rather than the slug, because the slug is admin-chosen text and
 * the endpoint is what determines the dialect. On the hosts whose dialect is known, a short
 * structured call (`lowThinking`) turns thinking off even when the admin did not mark the model
 * as reasoning; elsewhere only the admin's mark sends anything, since a strict host refuses a
 * field it does not know. OpenAI's own host is handled with its token cap (`callOpenAICompatible`).
 */
function applyThinkingSuppression(body: Record<string, unknown>, route: LlmRoute, req: LlmRequest): void {
  if (hostOf(route.baseUrl) === "api.openai.com") return;
  const wanted = Boolean(route.suppressReasoning || req.lowThinking);
  if (onHost(route, "deepseek.com")) {
    if (wanted) body.thinking = { type: "disabled" };
    return;
  }
  // OpenRouter translates its own switch for every model behind it. A model whose reasoning is mandatory answers 400,
  // and is then asked for the least of it, kept out of the reply (`relaxRefusedField`).
  if (onHost(route, "openrouter.ai")) {
    if (wanted) body.reasoning = { effort: "none" };
    return;
  }
  // Groq answers 400 to `chat_template_kwargs`. Qwen there turns thinking off with `reasoning_effort: "none"`;
  // its other reasoning models only accept low to high, so their reasoning is kept out of `content` instead.
  // Groq also refuses reasoning fields on a model that does not reason, so without the admin's mark only the
  // models known to reason get them.
  if (onHost(route, "groq.com")) {
    const knownToReason = /qwen3/i.test(route.model) || ALWAYS_REASONS.test(route.model);
    if (!route.suppressReasoning && !(req.lowThinking && knownToReason)) return;
    if (/qwen/i.test(route.model)) body.reasoning_effort = "none";
    else if (ALWAYS_REASONS.test(route.model)) {
      // gpt-oss cannot turn reasoning off and refuses `reasoning_format`: it is asked for the least, kept out of the
      // reply, and given room for it, since its reasoning is spent from the same output allowance.
      body.reasoning_effort = "low";
      body.include_reasoning = false;
      if (typeof body.max_tokens === "number") body.max_tokens += REASONING_HEADROOM_TOKENS;
    } else body.reasoning_format = "hidden";
    return;
  }
  if (route.suppressReasoning) body.chat_template_kwargs = { thinking: false };
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return "";
  }
}

/**
 * OpenAI's cache fields for this call. GPT-5.6 and later: explicit mode, with a breakpoint after the system message
 * only when this prompt is busy enough that the 1.25x write is read back; otherwise nothing is written. Older models
 * cache on their own for free, and a stable key keeps calls with this prompt on the same cache.
 */
function openAiUserContent(req: LlmRequest): string | Array<Record<string, unknown>> {
  if (!req.images?.length) return req.userPrompt;
  return [
    { type: "text", text: req.userPrompt },
    ...req.images.map((img) => ({
      type: "image_url",
      image_url: { url: `data:${img.mimeType.split(";")[0]};base64,${img.data}`, detail: "high" },
    })),
  ];
}

async function openAiCacheFields(route: LlmRoute, req: LlmRequest): Promise<Record<string, unknown>> {
  const key = promptCacheKey(req.systemPrompt);
  if (!hasCacheBreakpoints(route.model)) return { prompt_cache_key: key };
  const fields: Record<string, unknown> = { prompt_cache_key: key, prompt_cache_options: { mode: "explicit" } };
  if (await promptCacheBusy(route, req)) {
    fields.messages = [
      { role: "system", content: [{ type: "text", text: req.systemPrompt, prompt_cache_breakpoint: { mode: "explicit" } }] },
      { role: "user", content: openAiUserContent(req) },
    ];
  }
  return fields;
}

/**
 * OpenAI-compatible: OpenRouter, DeepSeek, Groq, Fireworks, NVIDIA, Together, Ollama,
 * and whatever the admin adds next — the protocol is the same and only `baseUrl` differs.
 * That is the entire reason a new provider needs no code.
 */
async function callOpenAICompatible(
  route: LlmRoute,
  req: LlmRequest,
  mode: SchemaMode,
): Promise<AdapterResult> {
  const url = `${route.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const plainMessages = () => [
    { role: "system", content: req.systemPrompt },
    { role: "user", content: openAiUserContent(req) },
  ];
  const onOpenAi = hostOf(route.baseUrl) === "api.openai.com";
  const openAiReasoning = onOpenAi && isOpenAiReasoningModel(route.model);
  const claudeOnOpenRouter = onHost(route, "openrouter.ai") && /^anthropic\//i.test(route.model);
  const body: Record<string, unknown> = { model: route.model, messages: plainMessages() };
  if (openAiReasoning) {
    // OpenAI's reasoning models refuse `max_tokens` and a temperature other than the default, and spend their
    // reasoning from the same allowance as the reply: a short call asks for little of it and gets room for it.
    const lowEffort = Boolean(req.lowThinking || route.suppressReasoning);
    body.max_completion_tokens = req.maxOutputTokens + (lowEffort ? REASONING_HEADROOM_TOKENS : 0);
    if (lowEffort) body.reasoning_effort = "low";
  } else {
    body.max_tokens = req.maxOutputTokens;
    // Current Claude models refuse a temperature other than the default, behind OpenRouter too.
    if (!claudeOnOpenRouter) body.temperature = req.temperature ?? 0.1;
  }
  // Only OpenAI's own host takes these fields; a strict compatible host answers 400 to a field it does not know.
  const cacheFields = req.promptCache && onOpenAi
    ? await openAiCacheFields(route, req)
    : null;
  if (cacheFields) Object.assign(body, cacheFields);
  // Claude behind OpenRouter caches only what is marked, at 1.25x input to write and 0.1x to read: marked once busy.
  if (claudeOnOpenRouter && req.promptCache && await promptCacheBusy(route, req)) {
    body.messages = [
      { role: "system", content: [{ type: "text", text: req.systemPrompt, cache_control: { type: "ephemeral" } }] },
      { role: "user", content: openAiUserContent(req) },
    ];
  }

  if (mode === "json_schema" && req.schema) {
    body.response_format = {
      type: "json_schema",
      json_schema: { name: "result", strict: false, schema: toJsonSchema(req.schema) },
    };
  } else if (mode !== "none") {
    body.response_format = { type: "json_object" };
  }

  // Reasoning models answer into `reasoning_content` and leave `content` null, so a
  // classification request comes back empty however well the model understood it —
  // DeepSeek V4 Flash on NVIDIA spent its entire output budget thinking out loud and
  // returned nothing. Each provider is asked in the dialect it actually implements.
  applyThinkingSuppression(body, route, req);

  /**
   * A 400 about one optional field added above: the same call can still be answered without it, or, for a model
   * whose reasoning cannot be turned off, with the least of it. False when the refusal is about anything else, which
   * the chain then handles (a looser structure, then the next route). Each change can happen once.
   */
  const relaxRefusedField = (detail: string): boolean => {
    if (body.prompt_cache_key !== undefined && /prompt_cache/i.test(detail)) {
      delete body.prompt_cache_key;
      delete body.prompt_cache_options;
      body.messages = plainMessages();
      return true;
    }
    if (openAiReasoning && body.reasoning_effort !== undefined && /reasoning_effort/i.test(detail)) {
      delete body.reasoning_effort;
      return true;
    }
    const reasoning = body.reasoning as { effort?: string } | undefined;
    if (reasoning?.effort === "none" && /reasoning/i.test(detail)) {
      body.reasoning = { effort: "low", exclude: true };
      if (typeof body.max_tokens === "number") body.max_tokens += REASONING_HEADROOM_TOKENS;
      return true;
    }
    return false;
  };

  const timeoutMs = route.timeoutMs ?? req.timeoutMs ?? 30_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const callDeadline = Date.now() + timeoutMs;

  // The deadline has to cover the BODY, and it has to be ours.
  //
  // Two separate holes. First, the timer used to be cleared in the `finally` of the
  // fetch — which is when the response HEADERS arrive — so a provider that answered 200
  // and then stalled mid-body left `await res.json()` waiting with nothing watching it.
  // Second, even with the timer alive, cancellation would depend on the fetch
  // implementation wiring the body stream to the signal. It does, and that is still
  // worth not depending on: the timeout is the one thing in this file whose whole
  // purpose is to hold when something else does not behave. So the abort fires AND the
  // read is raced against the same instant.
  const bounded = <T>(work: Promise<T>): Promise<T> =>
    withTimeout(work, Math.max(1, callDeadline - Date.now()), route.slug);

  try {
    await assertSafePublicHttpsUrl(url);
    const post = () => fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${route.apiKey}`,
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: controller.signal,
    });
    let res = await post();

    for (let relaxed = 0; !res.ok && res.status === 400 && relaxed < 3; relaxed++) {
      const detail = await bounded(res.text()).catch(() => "");
      if (!relaxRefusedField(detail)) {
        res = new Response(detail, { status: res.status, headers: res.headers });
        break;
      }
      res = await post();
    }

    if (!res.ok) {
      const detail = await bounded(res.text()).catch(() => "");
      throw new ProviderError(
        classifyHttpStatus(res.status, detail),
        `${route.slug} ${res.status}: ${detail.slice(0, 300)}`,
        res.status,
        undefined,
        parseRetryAfter(res.headers.get("retry-after")),
      );
    }

    const data = (await bounded(res.json())) as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
        /** DeepSeek's own name for the part of `prompt_tokens` served from its cache. */
        prompt_cache_hit_tokens?: number;
        /** The part of `completion_tokens` spent reasoning. */
        completion_tokens_details?: { reasoning_tokens?: number };
      };
    };

    const promptTokens = data.usage?.prompt_tokens || 0;
    const completionTokens = data.usage?.completion_tokens || 0;
    const reasoningTokens = Math.min(completionTokens, data.usage?.completion_tokens_details?.reasoning_tokens || 0);
    const usage: Usage = {
      promptTokens,
      completionTokens,
      cachedTokens: data.usage?.prompt_tokens_details?.cached_tokens || data.usage?.prompt_cache_hit_tokens || 0,
      totalTokens: data.usage?.total_tokens || promptTokens + completionTokens,
      ...(data.usage?.prompt_tokens_details?.cache_write_tokens ? { cacheWriteTokens: data.usage.prompt_tokens_details.cache_write_tokens } : {}),
      ...(reasoningTokens ? { reasoningTokens } : {}),
    };

    const choice = data.choices?.[0];
    const finishReason = choice?.finish_reason;
    const text = choice?.message?.content || "";

    // A reply the provider had to cut short is not an answer, and the caller cannot tell
    // the difference from a syntactically invalid one until it has already returned. It
    // costs the same either way, so the usage travels with the error.
    if (finishReason === "length") {
      throw new ProviderError(
        "truncated",
        `${route.slug} stopped at the output limit after ${completionTokens} tokens`,
        undefined,
        usage,
        undefined,
        finishReason,
      );
    }

    if (!text.trim()) {
      throw new ProviderError(
        "empty_response",
        `${route.slug} returned no content`,
        undefined,
        usage,
        undefined,
        finishReason,
      );
    }

    return { text, finishReason, ...usage };
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    const { kind, message } = classifyThrownError(err);
    throw new ProviderError(kind, message);
  } finally {
    clearTimeout(timer);
  }
}

/** Gemini speaks its own protocol and enforces `responseSchema` properly, unlike most. */
async function callGemini(
  route: LlmRoute,
  req: LlmRequest,
  mode: SchemaMode,
): Promise<AdapterResult> {
  const withSchema = mode === "json_schema";
  const genAI = new GoogleGenerativeAI(route.apiKey);
  const thinkingLevel = req.lowThinking === "minimal" && /^gemini-3\.1-flash-lite(?:-|$)/.test(route.model) ? "MINIMAL" : "LOW";
  // `req.timeoutMs` first: the chain narrows it to whatever is left of the trip budget,
  // and a per-route ceiling that outlives the trip is not a ceiling.
  const timeout = Math.min(route.timeoutMs ?? Infinity, req.timeoutMs ?? 30_000);
  const startedAt = Date.now();
  let cacheName = await promptCacheFor(route, req);
  const modelFor = (lowThinking: boolean) => {
    const generationConfig = {
      temperature: req.temperature ?? 0.1,
      // The budget used to be advisory here and enforced everywhere else: this path set
      // no output cap at all, so the "384 tokens for free plan" ceiling was fiction on
      // the default provider.
      maxOutputTokens: req.maxOutputTokens,
      responseMimeType: "application/json",
      ...(withSchema && req.schema ? { responseSchema: toGeminiSchema(req.schema) as never } : {}),
      ...(lowThinking ? ({ thinkingConfig: { thinkingLevel } } as Record<string, unknown>) : {}),
    };
    // A cached call carries no system instruction of its own: the cache holds it, and Gemini refuses both.
    return cacheName
      ? genAI.getGenerativeModelFromCachedContent({ name: cacheName, model: route.model, contents: [] }, { generationConfig })
      : genAI.getGenerativeModel({ model: route.model, systemInstruction: req.systemPrompt, generationConfig });
  };
  const wantsLowThinking = Boolean(req.lowThinking) && /^gemini-3/.test(route.model);
  const userContent = req.images?.length
    ? [
        { text: req.userPrompt },
        ...req.images.map((img) => ({
          inlineData: { mimeType: img.mimeType.split(";")[0], data: img.data },
        })),
      ]
    : req.userPrompt;
  const send = async (lowThinking: boolean) => {
    const left = () => Math.max(1, timeout - (Date.now() - startedAt));
    try {
      return await withTimeout(modelFor(lowThinking).generateContent(userContent), left(), route.slug);
    } catch (err) {
      if (!cacheName || !isPromptCacheFailure(err)) throw err;
      void promptCacheStore?.forget({ apiKey: route.apiKey, model: route.model, systemPrompt: req.systemPrompt }).catch(() => {});
      cacheName = null;
      return withTimeout(modelFor(lowThinking).generateContent(userContent), left(), route.slug);
    }
  };

  let result: Awaited<ReturnType<typeof send>>;
  try {
    result = await send(wantsLowThinking);
  } catch (err) {
    const refusedThinking = wantsLowThinking && /thinking/i.test((err as Error)?.message || "");
    if (!refusedThinking) {
      throw geminiFailure(err);
    }
    try {
      result = await send(false);
    } catch (retryErr) {
      throw geminiFailure(retryErr);
    }
  }

  const meta = result.response.usageMetadata;
  const thoughts = (meta as { thoughtsTokenCount?: number } | undefined)?.thoughtsTokenCount ?? 0;
  const usage: Usage = {
    promptTokens: meta?.promptTokenCount || 0,
    completionTokens: (meta?.candidatesTokenCount ?? 0) + thoughts,
    cachedTokens: (meta as { cachedContentTokenCount?: number })?.cachedContentTokenCount || 0,
    totalTokens: meta?.totalTokenCount || 0,
    ...(thoughts ? { reasoningTokens: thoughts } : {}),
  };

  // Gemini spells it MAX_TOKENS; the meaning is the OpenAI shape's `finish_reason:
  // "length"`, and so is the consequence — a JSON object cut mid-key that the caller
  // would otherwise receive as a successful classification.
  const finishReason = result.response.candidates?.[0]?.finishReason;
  if (finishReason === "MAX_TOKENS") {
    throw new ProviderError(
      "truncated",
      `gemini stopped at the output limit after ${usage.completionTokens} tokens`,
      undefined,
      usage,
      undefined,
      finishReason,
    );
  }

  // `.text()` throws on a blocked or empty candidate rather than returning "", and that
  // throw used to escape the adapter as an unclassified error.
  let text = "";
  try {
    text = result.response.text();
  } catch (err) {
    throw new ProviderError(
      "empty_response",
      `gemini returned no usable content: ${(err as Error)?.message || String(err)}`,
      undefined,
      usage,
      undefined,
      finishReason,
    );
  }
  if (!text.trim()) {
    throw new ProviderError(
      "empty_response",
      "gemini returned no content",
      undefined,
      usage,
      undefined,
      finishReason,
    );
  }

  return { text, finishReason, ...usage };
}

/**
 * Claude, through Anthropic's SDK (`anthropic-client.ts`). The SDK's typed errors carry the HTTP status, so they map
 * onto the same failure kinds as every other provider; a refusal is an answer this route cannot give, and the chain
 * moves on.
 */
async function callAnthropic(
  route: LlmRoute,
  req: LlmRequest,
  mode: SchemaMode,
): Promise<AdapterResult> {
  const withSchema = mode === "json_schema";
  const timeout = Math.min(route.timeoutMs ?? Infinity, req.timeoutMs ?? 30_000);
  let result: ClaudeResult;
  const allowedClaudeMimes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
  const claudeContent = req.images?.length
    ? [
        ...req.images.map((img) => {
          const mime = img.mimeType.split(";")[0].toLowerCase();
          const mediaType = (allowedClaudeMimes.has(mime) ? mime : "image/jpeg") as "image/jpeg" | "image/png" | "image/webp" | "image/gif";
          return { type: "image" as const, source: { type: "base64" as const, media_type: mediaType, data: img.data } };
        }),
        { type: "text" as const, text: req.userPrompt },
      ]
    : req.userPrompt;
  try {
    result = await withTimeout(
      callClaude({
        apiKey: route.apiKey,
        baseUrl: route.baseUrl,
        model: route.model,
        system: req.systemPrompt,
        cacheSystem: Boolean(req.promptCache) && await promptCacheBusy(route, req),
        messages: [{ role: "user", content: claudeContent }],
        maxTokens: req.maxOutputTokens,
        ...(withSchema && req.schema ? { schema: req.schema } : {}),
        timeoutMs: timeout,
      }),
      timeout,
      route.slug,
    );
  } catch (err) {
    throw anthropicFailure(err, route.slug);
  }

  const usage: Usage = {
    promptTokens: result.promptTokens,
    // Thinking is billed as output, as every other adapter counts it.
    completionTokens: result.completionTokens + result.reasoningTokens,
    cachedTokens: result.cachedTokens,
    totalTokens: result.promptTokens + result.completionTokens + result.reasoningTokens,
    ...(result.cacheWriteTokens ? { cacheWriteTokens: result.cacheWriteTokens } : {}),
    ...(result.reasoningTokens ? { reasoningTokens: result.reasoningTokens } : {}),
  };
  const finishReason = result.stopReason ?? undefined;
  if (finishReason === "max_tokens" || finishReason === "model_context_window_exceeded") {
    throw new ProviderError("truncated", `${route.slug} stopped at the output limit after ${usage.completionTokens} tokens`, undefined, usage, undefined, finishReason);
  }
  if (finishReason === "refusal") {
    throw new ProviderError("empty_response", `${route.slug} declined to answer`, undefined, usage, undefined, finishReason);
  }
  if (!result.text.trim()) {
    throw new ProviderError("empty_response", `${route.slug} returned no content`, undefined, usage, undefined, finishReason);
  }
  return { text: result.text, finishReason, ...usage };
}

/** The SDK's error classes, read as the router's failure kinds. */
function anthropicFailure(err: unknown, slug: string): ProviderError {
  if (err instanceof ProviderError) return err;
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new ProviderError("timeout", `${slug} timed out`);
  if (err instanceof Anthropic.APIConnectionError) return new ProviderError("network", `${slug}: ${err.message}`);
  if (err instanceof Anthropic.APIError && err.status) {
    const headers = err.headers as Headers | undefined;
    return new ProviderError(
      classifyHttpStatus(err.status, err.message),
      `${slug} ${err.status}: ${err.message.slice(0, 300)}`,
      err.status,
      undefined,
      parseRetryAfter(headers?.get?.("retry-after") ?? null),
    );
  }
  const { kind, message } = classifyThrownError(err);
  return new ProviderError(kind, message);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Object.assign(new Error(`${label} timed out after ${ms}ms`), { name: "AbortError" })),
      ms,
    );
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * Gemini schemas carry `format: "enum"` and omit `additionalProperties`; strict JSON
 * Schema validators reject the first and object to the second.
 */
/**
 * Gemini's `responseSchema` is an OpenAPI subset: it answers 400 to `$schema`, `additionalProperties`
 * and `anyOf: [X, null]`, and the chain then retries with no schema at all. Zod's JSON Schema output
 * (`z.toJSONSchema`, marked by `$schema`) has all three, so convert it; any other schema passes unchanged.
 */
export function toGeminiSchema(schema: StructuredSchema): Record<string, unknown> {
  // Only JSON Schema documents are converted; every hand-written Gemini schema keeps today's exact shape.
  if (!("$schema" in schema)) return schema as unknown as Record<string, unknown>;
  const DROP = new Set(["$schema", "additionalProperties", "minLength", "maxLength", "pattern", "default", "$id", "title"]);
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const src = node as Record<string, unknown>;
    if (Array.isArray(src.anyOf)) {
      const others = src.anyOf.filter((item) => !(item && typeof item === "object" && (item as { type?: unknown }).type === "null"));
      if (others.length === 1 && others.length < src.anyOf.length) {
        return { ...(walk(others[0]) as Record<string, unknown>), nullable: true };
      }
    }
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(src)) {
      if (DROP.has(key)) continue;
      if (key === "const") { out.enum = [value]; continue; }
      if (key === "type" && Array.isArray(value)) {
        const types = value.filter((item) => item !== "null");
        out.type = types[0];
        if (types.length < value.length) out.nullable = true;
        continue;
      }
      out[key] = key === "properties" && value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([name, child]) => [name, walk(child)]))
        : walk(value);
    }
    if (out.properties && typeof out.properties === "object" && !out.propertyOrdering) {
      out.propertyOrdering = Object.keys(out.properties);
    }
    return out;
  };
  return walk(schema) as Record<string, unknown>;
}

export function toJsonSchema(schema: StructuredSchema): Record<string, unknown> {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;

    const src = node as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(src)) {
      if (key === "format" && value === "enum") continue;
      if (key === "nullable") continue;
      out[key] = walk(value);
    }
    if (out.type === "object" && out.properties && out.additionalProperties === undefined) {
      out.additionalProperties = false;
    }
    return out;
  };

  return walk(schema) as Record<string, unknown>;
}

// ─── The chain ──────────────────────────────────────────────────────────────

/**
 * How the reply's structure is asked for, strictest first. Gemini and Claude know only "the schema" and "nothing";
 * the OpenAI shape has `json_schema`, `json_object` and no `response_format`.
 */
export type SchemaMode = "json_schema" | "json_object" | "none";

/**
 * Per route (`routeKey`), the structure it answered with after refusing a stricter one, so a provider that refuses
 * `json_schema` costs that 400 once per process instead of on every request. Requests with and without a schema are
 * remembered apart: a schemaless prompt refused `json_object` (OpenAI wants the word "json" in it) must not cost a
 * schema caller on the same route its schema. Per process, like the breaker, and cleared with it
 * (`resetCircuitBreakers`).
 */
const schemaModes = new Map<string, { mode: SchemaMode; at: number }>();
/**
 * How long a looser structure is remembered. A 400 is not always about the structure (a prompt too long, a model id
 * mistyped for a while), so a route is asked with the full schema again after this, instead of losing it for good.
 */
const SCHEMA_MEMORY_MS = 30 * 60_000;

const schemaMemoryKey = (route: LlmRoute, req: LlmRequest): string =>
  `${routeKey(route.slug, route.model)}::${req.schema ? "schema" : "plain"}`;

/** The structures to try on this route, in order, and where to start. */
function schemaPlan(route: LlmRoute, req: LlmRequest): { modes: SchemaMode[]; start: number } {
  const modes: SchemaMode[] = route.protocol !== "openai"
    ? ["json_schema", "none"]
    : req.schema ? ["json_schema", "json_object", "none"] : ["json_object", "none"];
  // DeepSeek's API lists only `text` and `json_object` as response formats.
  let start = route.protocol === "openai" && onHost(route, "deepseek.com") ? modes.indexOf("json_object") : 0;
  const key = schemaMemoryKey(route, req);
  const remembered = schemaModes.get(key);
  if (remembered && Date.now() - remembered.at > SCHEMA_MEMORY_MS) schemaModes.delete(key);
  else if (remembered) start = Math.max(start, modes.indexOf(remembered.mode));
  return { modes, start };
}

/** Kinds worth trying somewhere else. An unusable schema is first asked for more loosely on the same provider. */
const MOVES_ON: ReadonlySet<FailureKind> = new Set<FailureKind>([
  "rate_limited",
  "auth",
  "server",
  "timeout",
  "network",
  "empty_response",
  // A model that ran out of output budget will do it again on the same prompt. Another
  // provider, with a different tokenizer and a different verbosity, might not.
  "truncated",
]);

/**
 * Below this, a further provider attempt is not worth starting.
 *
 * "There is time left" and "there is enough time left to be useful" are different
 * questions. Starting a 25-second route with 200ms of budget guarantees an abort, and
 * bills for the tokens the provider processed before hearing about it.
 */
const MIN_VIABLE_REMAINING_MS = 250;

/** At most one probe into the shut-out set per request. */
const MAX_OPEN_PROBES = 1;

/**
 * Try each route in order until one answers.
 *
 * The ordering rule that matters: on a 429 we move to the NEXT PROVIDER rather than
 * sleeping and retrying the same one. The old Gemini path slept 2.5s three times, which
 * is 7.5 seconds of an 8-second budget spent waiting for a quota that resets tomorrow,
 * while three other providers with valid keys sat unused in the same request.
 */
export async function executeLlmChain(
  routes: LlmRoute[],
  req: LlmRequest,
): Promise<LlmResponse> {
  const usable = routes.filter((r) => r.apiKey && r.model);
  if (usable.length === 0) {
    throw new LlmChainError("No provider has both a key and a model configured", []);
  }

  const chainStartedAt = Date.now();
  const deadlineAt = req.deadlineMs ? chainStartedAt + req.deadlineMs : Infinity;

  const attempts: LlmAttempt[] = [];
  const totals = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, totalTokens: 0 };
  const bill = (usage?: Usage): void => {
    if (!usage) return;
    totals.promptTokens += usage.promptTokens;
    totals.completionTokens += usage.completionTokens;
    totals.cachedTokens += usage.cachedTokens;
    totals.totalTokens += usage.totalTokens;
  };

  const ordered = [...usable].sort((a, b) => a.priority - b.priority);
  const now = Date.now();
  const closed = ordered.filter((r) => !isCircuitOpen(r.slug, now, r.model));
  const open = ordered.filter((r) => isCircuitOpen(r.slug, now, r.model));

  // A shut-out route is tried at most ONCE per request, and only behind everything we
  // still believe in.
  //
  // They used to be appended in full: during a broad outage — the moment the extra
  // round trips hurt most — every request paid for every dead provider before failing.
  // Refusing them outright would be worse, because then nothing would ever discover a
  // recovery and a blip would become a permanent outage. One probe buys the recovery
  // signal at a bounded price.
  const queue = [...closed, ...open.slice(0, MAX_OPEN_PROBES)];

  for (const route of queue) {
    const remaining = deadlineAt - Date.now();
    if (remaining < MIN_VIABLE_REMAINING_MS) {
      attempts.push({
        slug: route.slug,
        model: route.model,
        ok: false,
        latencyMs: 0,
        failure: "timeout",
        message: `skipped: ${Math.max(0, remaining)}ms left of the ${req.deadlineMs}ms budget`,
      });
      break;
    }

    const startedAt = Date.now();
    // Never let one route outlive the trip budget, whatever its own timeout says.
    const shaped: LlmRequest = {
      ...req,
      timeoutMs: Math.min(route.timeoutMs ?? req.timeoutMs ?? 30_000, remaining),
    };
    const { modes, start } = schemaPlan(route, req);

    for (let pass = start; pass < modes.length; pass++) {
      const mode = modes[pass];
      // Anything looser than the first structure no longer holds the reply to the schema.
      const degradedSchema = pass > 0;

      try {
        const call = route.protocol === "gemini" ? callGemini : route.protocol === "anthropic" ? callAnthropic : callOpenAICompatible;
        const prompted = req.promptFor ? { ...shaped, ...req.promptFor(route) } : shaped;
        const result = await call(route, prompted, mode);

        recordSuccess(route);
        if (pass > start) schemaModes.set(schemaMemoryKey(route, req), { mode, at: Date.now() });
        const usage: Usage = {
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
          cachedTokens: result.cachedTokens,
          totalTokens: result.totalTokens,
          ...(result.cacheWriteTokens ? { cacheWriteTokens: result.cacheWriteTokens } : {}),
          ...(result.reasoningTokens ? { reasoningTokens: result.reasoningTokens } : {}),
        };
        bill(usage);
        attempts.push({
          slug: route.slug,
          model: route.model,
          ok: true,
          latencyMs: Date.now() - startedAt,
          finishReason: result.finishReason,
          ...usage,
        });

        return {
          text: result.text,
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
          cachedTokens: result.cachedTokens,
          totalTokens: result.totalTokens,
          route,
          latencyMs: Date.now() - startedAt,
          attempts,
          attemptTotals: { ...totals },
          degradedSchema,
        };
      } catch (err) {
        const pe =
          err instanceof ProviderError
            ? err
            : new ProviderError(classifyThrownError(err).kind, classifyThrownError(err).message);

        bill(pe.usage);
        attempts.push({
          slug: route.slug,
          model: route.model,
          ok: false,
          latencyMs: Date.now() - startedAt,
          failure: pe.kind,
          status: pe.status,
          message: pe.message.slice(0, 300),
          finishReason: pe.finishReason,
          retryAfterMs: pe.retryAfterMs,
          ...(pe.usage ?? {}),
        });

        // NVIDIA answers 400 to a `response_format` it does not implement, and the
        // request is otherwise perfectly good. Ask more loosely on the same route —
        // the post-parse validator is the real guard anyway, so structure was never
        // something we were entitled to assume.
        if (pe.kind === "unsupported_schema" && pass < modes.length - 1) continue;

        // A route that refuses even an unstructured request counts against its health like any other failure, so
        // it opens after repeated refusals and the console sees it, instead of costing every request three 400s.
        if (MOVES_ON.has(pe.kind) || pe.kind === "unsupported_schema") recordFailure(route, pe.kind, pe.message, pe.retryAfterMs, pe.status);
        break;
      }
    }
  }

  const summary = attempts
    .map((a) => `${a.slug}(${a.failure || "?"}${a.status ? ` ${a.status}` : ""})`)
    .join(" \u2192 ");
  throw new LlmChainError(`All ${attempts.length} attempt(s) failed: ${summary}`, attempts);
}
