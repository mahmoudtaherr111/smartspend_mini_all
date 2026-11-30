/**
 * The shared half of prompt caching for a long system prompt that does not change between calls (the recording
 * reader's instructions, about 11k tokens). Each provider caches its own way (`LlmRequest.promptCache` in
 * `llm-router.ts`); what they share lives here, in Redis, so every server sees the same thing:
 *
 *   - How busy the prompt is: calls per key, model and prompt over the last hour. A cache that costs something to keep
 *     (Gemini's storage by the hour) or to write (Claude and GPT-5.6+, 1.25x input) pays off only when calls come back
 *     soon enough to read it, so those routes use one only once the hour had `minPerHour` calls.
 *   - Gemini's cache itself. Gemini caches a shared prefix on its own only when it happens to (4% of the input in a live
 *     run), so a busy prompt gets an explicit cache that every call names. It is never renewed: an hour later it
 *     lapses, and the next busy call creates a fresh one. One per API key, model and prompt; a new prompt version gets
 *     its own. Creating one runs beside the call that asked, never in its way, and a key or model Gemini will not cache
 *     for (a free-tier key, a model without caching) is left alone for an hour.
 *
 * Installed at boot (`installPromptCache`), so the router stays free of Redis for scripts and tests.
 */
import { createHash } from "node:crypto";
import { GoogleAICacheManager } from "@google/generative-ai/server";
import { setPromptCacheStore, type PromptCacheStore } from "./llm-router";
import { createLogger } from "./log";
import { executeSlidingWindowRateLimit, stateClaim, stateDel, stateGet, stateSet } from "./redis-client";

const log = createLogger("prompt-cache");

/** How long Gemini keeps a cache. The storage is billed for all of it. */
export const PROMPT_CACHE_TTL_SECONDS = 3600;
/** Stop handing a cache out this long before Gemini deletes it, so no call in flight meets a deleted cache. */
const STOP_BEFORE_SECONDS = 300;
const HOUR_MS = 3_600_000;
const CREATE_LOCK_SECONDS = 60;
const REFUSED_SECONDS = 3600;

export interface PromptCacheDeps {
  create(input: { apiKey: string; model: string; systemPrompt: string; ttlSeconds: number }): Promise<{ name: string; expireTime?: string; tokens?: number }>;
  now(): number;
}

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

/** Names the cache without the key or the prompt in it. */
export function promptCacheId(apiKey: string, model: string, systemPrompt: string): string {
  return sha(`${sha(apiKey)}\n${model}\n${sha(systemPrompt)}`).slice(0, 32);
}

const keys = (id: string) => ({
  name: `llm:pcache:name:${id}`,
  calls: `llm:pcache:calls:${id}`,
  lock: `llm:pcache:lock:${id}`,
  refused: `llm:pcache:refused:${id}`,
});

/** Gemini will not cache for this key or model (free tier, no caching, prompt too short): asking again won't help. */
function isRefusal(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  const message = String((err as Error | null)?.message ?? "");
  return status === 400 || status === 403 || status === 404 || (status === 429 && /cach/i.test(message));
}

const geminiDeps: PromptCacheDeps = {
  async create({ apiKey, model, systemPrompt, ttlSeconds }) {
    const cache = await new GoogleAICacheManager(apiKey).create({
      model,
      systemInstruction: systemPrompt,
      contents: [],
      ttlSeconds,
      displayName: "smartspend-prompt",
    });
    const tokens = (cache as { usageMetadata?: { totalTokenCount?: number } }).usageMetadata?.totalTokenCount;
    return { name: cache.name ?? "", expireTime: cache.expireTime, tokens };
  },
  now: () => Date.now(),
};

export function createPromptCacheStore(deps: PromptCacheDeps = geminiDeps): PromptCacheStore {
  async function create(id: string, input: { apiKey: string; model: string; systemPrompt: string }): Promise<void> {
    const at = keys(id);
    try {
      const cache = await deps.create({ ...input, ttlSeconds: PROMPT_CACHE_TTL_SECONDS });
      if (!cache.name) throw new Error("Gemini returned a cache without a name");
      const expiresIn = cache.expireTime ? Math.floor((Date.parse(cache.expireTime) - deps.now()) / 1000) : PROMPT_CACHE_TTL_SECONDS;
      const usable = Math.min(PROMPT_CACHE_TTL_SECONDS, Number.isFinite(expiresIn) ? expiresIn : PROMPT_CACHE_TTL_SECONDS) - STOP_BEFORE_SECONDS;
      if (usable > 0) await stateSet(at.name, usable, cache.name);
      log.info({ event: "prompt_cache.created", model: input.model, tokens: cache.tokens ?? null, ttlSeconds: PROMPT_CACHE_TTL_SECONDS }, "Prompt cache created");
    } catch (err) {
      const status = (err as { status?: number } | null)?.status ?? null;
      if (isRefusal(err)) {
        await stateSet(at.refused, REFUSED_SECONDS, String(status ?? "refused"));
        log.warn({ event: "prompt_cache.refused", model: input.model, status }, "Gemini will not cache this prompt; calls carry it themselves");
      } else {
        log.warn({ event: "prompt_cache.create_failed", model: input.model, status }, "Prompt cache could not be created; trying again later");
      }
    }
  }

  /** Counts the call; true once the last hour had `minPerHour` calls. The window keeps at most that many. */
  async function busy(id: string, minPerHour: number): Promise<boolean> {
    const window = await executeSlidingWindowRateLimit(keys(id).calls, Math.max(0, Math.floor(minPerHour)), HOUR_MS);
    return !window.allowed;
  }

  return {
    async busy({ apiKey, model, systemPrompt, minPerHour }) {
      if (!apiKey || !model || !systemPrompt) return false;
      return busy(promptCacheId(apiKey, model, systemPrompt), minPerHour);
    },
    async nameFor({ apiKey, model, systemPrompt, minPerHour }) {
      if (!apiKey || !model || !systemPrompt) return null;
      const id = promptCacheId(apiKey, model, systemPrompt);
      const at = keys(id);
      const [name, isBusy] = await Promise.all([stateGet(at.name), busy(id, minPerHour)]);
      if (name) return name;
      if (!isBusy) return null;
      if (await stateGet(at.refused)) return null;
      if (!(await stateClaim(at.lock, CREATE_LOCK_SECONDS))) return null;
      void create(id, { apiKey, model, systemPrompt });
      return null;
    },
    async forget({ apiKey, model, systemPrompt }) {
      await stateDel(keys(promptCacheId(apiKey, model, systemPrompt)).name);
    },
  };
}

export function installPromptCache(): void {
  setPromptCacheStore(createPromptCacheStore());
}
