/**
 * Shared fakes for the market service's tests: an in-memory Redis, a settings map, and answers shaped like Google's
 * and like the two structured sources. Only tests import this file.
 */
import { vi } from "vitest";

export const redisState = {
  store: new Map<string, { value: string; ttl: number }>(),
  state: new Map<string, string>(),
  windows: new Map<string, number>(),
  sets: [] as Array<{ key: string; ttl: number }>,
};

export function resetRedis(): void {
  redisState.store.clear();
  redisState.state.clear();
  redisState.windows.clear();
  redisState.sets.length = 0;
}

export function redisMock() {
  return {
    cacheGet: vi.fn(async (key: string) => redisState.store.get(key)?.value ?? null),
    cacheSet: vi.fn(async (key: string, ttl: number, value: string) => {
      redisState.sets.push({ key, ttl });
      redisState.store.set(key, { value, ttl });
    }),
    stateGet: vi.fn(async (key: string) => redisState.state.get(key) ?? null),
    stateSet: vi.fn(async (key: string, _ttl: number, value: string) => {
      redisState.state.set(key, value);
    }),
    executeSlidingWindowRateLimit: vi.fn(async (key: string, max: number) => {
      const used = (redisState.windows.get(key) ?? 0) + 1;
      if (used > max) return { allowed: false, remaining: 0, resetMs: 1000 };
      redisState.windows.set(key, used);
      return { allowed: true, remaining: max - used, resetMs: 0 };
    }),
  };
}

export const settingsState: { values: Record<string, string> } = { values: {} };

export function settingsMock() {
  return { getSystemSettings: vi.fn(async () => ({ ai_api_key: "test-key-1", ai_api_key_2: "test-key-2", ai_api_key_3: "test-key-3", ...settingsState.values })) };
}

export async function pricingMock(importPublished: () => Promise<{ PUBLISHED_RATES: Record<string, { input: number; output: number; cached?: number }> }>) {
  const { PUBLISHED_RATES } = await importPublished();
  return {
    PUBLISHED_RATES,
    ratesFor: async () => null,
    costAtRates: (rates: { input: number; output: number }, usage: { promptTokens: number; completionTokens: number }) =>
      (usage.promptTokens * rates.input + usage.completionTokens * rates.output) / 1_000_000,
  };
}

export interface GeminiReply {
  status?: number;
  body?: unknown;
  json?: Record<string, unknown>;
  sources?: Array<[title: string, uri: string]>;
  queries?: string[];
  text?: string;
  delayError?: "timeout";
}

export const gemini = {
  queue: [] as GeminiReply[],
  calls: [] as Array<{ model: string; key: string; body: Record<string, unknown> }>,
};

/** What a grounded answer for one JSON object looks like on the wire. */
export function groundedReply(json: Record<string, unknown>, sources: Array<[string, string]> = [["isagha.com", "https://vertexaisearch.example/redirect/1"]], queries = ["gold price egypt"]): GeminiReply {
  return { json, sources, queries };
}

export function geminiResponse(reply: GeminiReply): Response {
  if (reply.status && reply.status !== 200) return new Response(JSON.stringify(reply.body ?? { error: { message: "refused" } }), { status: reply.status });
  const text = reply.text ?? JSON.stringify(reply.json ?? {});
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: { parts: [{ text }] },
          groundingMetadata: {
            groundingChunks: (reply.sources ?? []).map(([title, uri]) => ({ web: { title, uri } })),
            webSearchQueries: reply.queries ?? [],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 1_800, candidatesTokenCount: 120 },
    }),
    { status: 200 },
  );
}

export interface FetchWorld {
  /** The world gold price answer; null makes the source fail. */
  xau: { price: number; updatedAt: string } | null;
  rates: { time_last_update_unix: number; rates: Record<string, number> } | null;
}

export const world: FetchWorld = { xau: null, rates: null };

export function installFetch(): void {
  gemini.queue.length = 0;
  gemini.calls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const address = String(url);
      if (address.includes("api.gold-api.com")) {
        if (!world.xau) return new Response("{}", { status: 503 });
        return new Response(JSON.stringify({ price: world.xau.price, updatedAt: world.xau.updatedAt }));
      }
      if (address.includes("open.er-api.com")) {
        if (!world.rates) return new Response("{}", { status: 503 });
        return new Response(JSON.stringify({ result: "success", ...world.rates }));
      }
      if (address.includes("generativelanguage.googleapis.com")) {
        const model = address.match(/models\/([^:]+):/)![1];
        const headers = init?.headers as Record<string, string>;
        gemini.calls.push({ model, key: headers["x-goog-api-key"], body: JSON.parse(String(init?.body)) });
        const reply = gemini.queue.shift();
        if (!reply) throw new Error("no gemini reply queued");
        if (reply.delayError === "timeout") throw Object.assign(new Error("t"), { name: "TimeoutError" });
        return geminiResponse(reply);
      }
      throw new Error(`unexpected fetch ${address}`);
    }),
  );
}
