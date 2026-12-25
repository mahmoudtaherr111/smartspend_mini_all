/**
 * Sends recordings to the providers no faster than their projects take them.
 *
 * A provider refuses input tokens above a project's allowance a minute, cached ones included, and at the evening peak
 * every recording carries the whole instructions. The admin writes each provider's allowance in
 * `understanding_tokens_per_minute` ("gemini=4000000, openai=2000000"); a recording then takes its tokens from the first
 * provider, in the console's order, that has room this minute, and waits a few seconds for room before it falls to a
 * provider with no written allowance. The count is shared through Redis, so every server draws on one allowance;
 * without Redis each process keeps its own.
 */
import { estimateTokensFromText } from "../ai-usage-policy";
import { executeLlmChain, LlmChainError, type LlmAttempt, type LlmRequest, type LlmRoute } from "../llm-router";
import { getRedisClient } from "../redis-client";

const BUCKET_MS = 5_000;
const WINDOW_BUCKETS = 12;
const WINDOW_MS = BUCKET_MS * WINDOW_BUCKETS;
export const MAX_WAIT_MS = 5_000;
const RETRY_MS = 250;

/** "gemini=4000000, groq=300000" as provider → tokens a minute; what cannot be read is left out. */
export function parsePaceLimits(value: string | undefined): Map<string, number> {
  const limits = new Map<string, number>();
  for (const part of String(value ?? "").split(/[,\n]/)) {
    const [slug, tokens] = part.split("=").map((side) => side.trim());
    const limit = Number(tokens?.replace(/_/g, ""));
    if (slug && Number.isFinite(limit) && limit > 0) limits.set(slug, Math.floor(limit));
  }
  return limits;
}

interface Allowance {
  key: string;
  limit: number;
}

/** A project's allowance is per model. An extra Gemini key with no number of its own is taken as the same project's. */
export function allowanceOf(route: Pick<LlmRoute, "slug" | "model">, limits: ReadonlyMap<string, number>): Allowance | null {
  const slug = limits.has(route.slug) ? route.slug : route.slug.startsWith("gemini-") ? "gemini" : route.slug;
  const limit = limits.get(slug);
  return limit ? { key: `understanding:pace:{${slug}:${route.model}}`, limit } : null;
}

const RESERVE_LUA = `
local sum = 0
for i = 1, #KEYS do sum = sum + tonumber(redis.call('GET', KEYS[i]) or '0') end
if sum > 0 and sum + tonumber(ARGV[1]) > tonumber(ARGV[2]) then return 0 end
redis.call('INCRBY', KEYS[1], ARGV[1])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return 1
`;

const memory = new Map<string, number>();
export const resetPace = (): void => memory.clear();

/** The current bucket first. */
const bucketsOf = (key: string, now: number) =>
  Array.from({ length: WINDOW_BUCKETS }, (_, back) => `${key}:${Math.floor(now / BUCKET_MS) - back}`);

/** Takes `tokens` when the last minute leaves room; a request larger than the whole allowance goes when it is alone. */
async function reserve(allowance: Allowance, tokens: number, now: number): Promise<boolean> {
  const buckets = bucketsOf(allowance.key, now);
  const client = await getRedisClient();
  if (client) {
    try {
      return Number(await client.eval(RESERVE_LUA, {
        keys: buckets, arguments: [String(tokens), String(allowance.limit), String(WINDOW_MS + 2 * BUCKET_MS)],
      })) === 1;
    } catch {
      // This process counts alone until Redis answers.
    }
  }
  const sum = buckets.reduce((total, bucket) => total + (memory.get(bucket) ?? 0), 0);
  if (sum > 0 && sum + tokens > allowance.limit) return false;
  add(buckets[0], tokens);
  return true;
}

function add(bucket: string, tokens: number): void {
  memory.set(bucket, (memory.get(bucket) ?? 0) + tokens);
  if (memory.size > 2_000) memory.delete(memory.keys().next().value!);
}

/** What the reading really took, over or under what was reserved. */
async function settle(key: string, tokens: number, now: number): Promise<void> {
  if (!tokens) return;
  const [bucket] = bucketsOf(key, now);
  const client = await getRedisClient();
  if (client) {
    try {
      await client.multi().incrBy(bucket, tokens).pExpire(bucket, WINDOW_MS + 2 * BUCKET_MS).exec();
      return;
    } catch {
      // Fall through to this process.
    }
  }
  add(bucket, tokens);
}

export interface PaceDeps {
  execute?: typeof executeLlmChain;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** `executeLlmChain` within the allowances the admin wrote; exactly it when none covers these routes. */
export function pacedChain(settings: Record<string, string>, deps: PaceDeps = {}): typeof executeLlmChain {
  const execute = deps.execute ?? executeLlmChain;
  const limits = parsePaceLimits(settings.understanding_tokens_per_minute);
  if (!limits.size) return execute;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;

  return async (routes: LlmRoute[], request: LlmRequest) => {
    const ordered = [...routes].sort((a, b) => a.priority - b.priority);
    const allowances = new Map(ordered.map((route) => [route, allowanceOf(route, limits)]));
    const tokens = estimateTokensFromText(request.systemPrompt) + estimateTokensFromText(request.userPrompt) + (request.maxOutputTokens ?? 0);

    // With no number for the provider the admin put first, nothing says it is full: the chain goes as it is.
    if (!ordered.length || !allowances.get(ordered[0])) return execute(routes, request);

    let chosen: LlmRoute | undefined;
    for (const startedAt = now(); !chosen; ) {
      for (const route of ordered) {
        const allowance = allowances.get(route);
        if (allowance && await reserve(allowance, tokens, now())) {
          chosen = route;
          break;
        }
      }
      if (chosen || now() - startedAt >= MAX_WAIT_MS) break;
      await sleep(RETRY_MS + Math.floor(Math.random() * RETRY_MS));
    }

    // The provider with room, then the console's order; with room nowhere, first the ones nothing is known of.
    const queue = (chosen
      ? [chosen, ...ordered.filter((route) => route !== chosen)]
      : [...ordered.filter((route) => !allowances.get(route)), ...ordered.filter((route) => allowances.get(route))]
    ).map((route, priority) => ({ ...route, priority }));

    let attempts: LlmAttempt[] = [];
    try {
      const response = await execute(queue, request);
      attempts = response.attempts;
      return response;
    } catch (error) {
      if (error instanceof LlmChainError) attempts = error.attempts;
      throw error;
    } finally {
      const owed = new Map<string, number>();
      const owe = (key: string | undefined, amount: number) => key && owed.set(key, (owed.get(key) ?? 0) + amount);
      if (chosen) owe(allowances.get(chosen)!.key, -tokens);
      for (const attempt of attempts) owe(allowanceOf(attempt, limits)?.key, attempt.totalTokens ?? 0);
      // A failed try reports no count, though the provider may have counted its input: the reservation stays.
      const first = attempts[0];
      if (chosen && (!first || (!first.ok && !first.totalTokens && first.failure !== "rate_limited"))) owe(allowances.get(chosen)!.key, tokens);
      await Promise.all([...owed].map(([key, amount]) => settle(key, Math.round(amount), now())));
    }
  };
}

/** The last minute of every allowance these routes draw on, for the console. */
export async function paceOf(routes: readonly LlmRoute[], settings: Record<string, string>, now = Date.now()) {
  const limits = parsePaceLimits(settings.understanding_tokens_per_minute);
  const client = await getRedisClient();
  return Promise.all(routes.map(async (route) => {
    const allowance = allowanceOf(route, limits);
    if (!allowance) return { slug: route.slug, model: route.model, limit: null, lastMinute: null };
    const buckets = bucketsOf(allowance.key, now);
    const values = client ? await client.mGet(buckets).catch(() => []) : buckets.map((bucket) => String(memory.get(bucket) ?? 0));
    return { slug: route.slug, model: route.model, limit: allowance.limit, lastMinute: Math.max(0, values.reduce((sum, value) => sum + (Number(value) || 0), 0)) };
  }));
}
