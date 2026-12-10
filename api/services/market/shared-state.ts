/**
 * What the market service shares between users, calls and server processes, all in Redis (decision 0013):
 *
 *   - the answer cache: one entry per question for everyone, its key holding what the answer depends on, stored and
 *     returned as copies, and never holding a degraded answer;
 *   - the quotas: a counter per Cairo day per user, per call, and for everyone, taken only when a model is about to
 *     be asked (a cache hit is free);
 *   - the backoff: while Google Search is refused (a free key out of quota), nobody asks it again for a few minutes;
 *   - the cooldown: a lookup that found nothing believable is not repeated at once.
 *
 * Within one process, identical lookups in flight at the same moment share one model call.
 */
import { businessDateKey } from "../../lib/app-time";
import { CACHE_SCHEMA_VERSION } from "../../lib/cache-keys";
import { cacheGet, cacheSet, executeSlidingWindowRateLimit, stateGet, stateSet } from "../../lib/redis-client";

const DAY_MS = 24 * 60 * 60 * 1000;
const CALL_WINDOW_MS = 3 * 60 * 60 * 1000;

export function marketCacheKey(kind: string, fingerprint: string, ...parts: string[]): string {
  return `market:${CACHE_SCHEMA_VERSION}:${kind}:${fingerprint}:${parts.join(":")}`;
}

export async function readCached<T>(key: string): Promise<T | null> {
  const raw = await cacheGet(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function writeCached(key: string, ttlSeconds: number, value: unknown): Promise<void> {
  if (ttlSeconds > 0) await cacheSet(key, ttlSeconds, JSON.stringify(value));
}

const inFlight = new Map<string, Promise<unknown>>();

/**
 * Runs `work` once for identical keys asked at the same time in this process; each caller gets its own copy, and only
 * the one that ran the work is the `leader` (the others did not pay for it).
 */
export async function coalesce<T>(key: string, work: () => Promise<T>): Promise<{ value: T; leader: boolean }> {
  const running = inFlight.get(key) as Promise<T> | undefined;
  if (running) return { value: structuredClone(await running), leader: false };
  const started: Promise<T> = work().finally(() => {
    if (inFlight.get(key) === started) inFlight.delete(key);
  });
  inFlight.set(key, started);
  return { value: structuredClone(await started), leader: true };
}

export interface QuotaLimits {
  userDaily: number;
  call: number;
  globalDaily: number;
}

export type QuotaResult = { allowed: true } | { allowed: false; scope: "user" | "call" | "global" };

/**
 * Takes one lookup from the quotas; 0 means no limit. The global and the call counters are taken after the user's
 * own, so a refused user does not eat what is left for everyone.
 */
export async function takeLookup(
  identity: { userId: number; userType: string },
  callId: string | undefined,
  limits: QuotaLimits,
  scope: string,
  now: Date,
): Promise<QuotaResult> {
  const day = businessDateKey(now);
  if (limits.userDaily > 0) {
    const result = await executeSlidingWindowRateLimit(`rl:market:${scope}:user:${day}:${identity.userType}:${identity.userId}`, limits.userDaily, DAY_MS);
    if (!result.allowed) return { allowed: false, scope: "user" };
  }
  if (limits.call > 0 && callId) {
    const result = await executeSlidingWindowRateLimit(`rl:market:${scope}:call:${callId}`, limits.call, CALL_WINDOW_MS);
    if (!result.allowed) return { allowed: false, scope: "call" };
  }
  if (limits.globalDaily > 0) {
    const result = await executeSlidingWindowRateLimit(`rl:market:global:${day}`, limits.globalDaily, DAY_MS);
    if (!result.allowed) return { allowed: false, scope: "global" };
  }
  return { allowed: true };
}

const GROUNDING_DOWN_KEY = `market:${CACHE_SCHEMA_VERSION}:grounding_down`;

export async function groundingIsDown(): Promise<boolean> {
  return (await stateGet(GROUNDING_DOWN_KEY)) !== null;
}

export async function markGroundingDown(seconds: number): Promise<void> {
  if (seconds > 0) await stateSet(GROUNDING_DOWN_KEY, seconds, "1");
}

export async function inCooldown(key: string): Promise<boolean> {
  return (await stateGet(`${key}:cool`)) !== null;
}

export async function startCooldown(key: string, seconds: number): Promise<void> {
  if (seconds > 0) await stateSet(`${key}:cool`, seconds, "1");
}
