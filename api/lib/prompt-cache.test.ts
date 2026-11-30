import { beforeEach, describe, expect, it, vi } from "vitest";

const shared = vi.hoisted(() => {
  const values = new Map<string, string>();
  const windows = new Map<string, number>();
  return {
    values,
    windows,
    stateGet: vi.fn(async (key: string) => values.get(key) ?? null),
    stateSet: vi.fn(async (key: string, _ttl: number, value: string) => { values.set(key, value); }),
    stateDel: vi.fn(async (key: string) => { values.delete(key); }),
    stateClaim: vi.fn(async (key: string) => {
      if (values.has(key)) return false;
      values.set(key, "1");
      return true;
    }),
    executeSlidingWindowRateLimit: vi.fn(async (key: string, max: number) => {
      const seen = windows.get(key) ?? 0;
      if (seen < max) {
        windows.set(key, seen + 1);
        return { allowed: true, remaining: max - seen - 1, resetMs: 0 };
      }
      return { allowed: false, remaining: 0, resetMs: 3_600_000 };
    }),
  };
});
vi.mock("./redis-client", () => shared);

import { createPromptCacheStore, promptCacheId, PROMPT_CACHE_TTL_SECONDS } from "./prompt-cache";

const call = { apiKey: "key-1", model: "gemini-3.5-flash-lite", systemPrompt: "the instructions" };
const NOW = Date.parse("2026-11-30T10:00:00Z");

function store(create = vi.fn(async () => ({ name: "cachedContents/abc", expireTime: new Date(NOW + 3_600_000).toISOString(), tokens: 11_000 }))) {
  return { create, cache: createPromptCacheStore({ create, now: () => NOW }) };
}

beforeEach(() => {
  shared.values.clear();
  shared.windows.clear();
  vi.clearAllMocks();
});

describe("the prompt cache pays for itself before it exists", () => {
  it("sends the prompt itself until the last hour had enough calls, then creates one cache for the next calls", async () => {
    const { create, cache } = store();
    for (let i = 0; i < 3; i++) expect(await cache.nameFor({ ...call, minPerHour: 3 })).toBeNull();
    expect(create).not.toHaveBeenCalled();

    // The fourth call finds the hour full: it still goes without a cache, and one is created beside it.
    expect(await cache.nameFor({ ...call, minPerHour: 3 })).toBeNull();
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith({ ...call, ttlSeconds: PROMPT_CACHE_TTL_SECONDS });
    await vi.waitFor(async () => expect(await cache.nameFor({ ...call, minPerHour: 3 })).toBe("cachedContents/abc"));
    // Handed out until five minutes before Gemini deletes it.
    expect(shared.stateSet).toHaveBeenCalledWith(expect.stringContaining("llm:pcache:name:"), 3_300, "cachedContents/abc");
  });

  it("creates it on the first call when the admin set 0", async () => {
    const { create, cache } = store();
    expect(await cache.nameFor({ ...call, minPerHour: 0 })).toBeNull();
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });

  it("lets one server create it while the others go on without", async () => {
    const { create, cache } = store(vi.fn(() => new Promise<never>(() => {})));
    await Promise.all(Array.from({ length: 5 }, () => cache.nameFor({ ...call, minPerHour: 0 })));
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("leaves a key Gemini will not cache for alone for an hour", async () => {
    const refusal = Object.assign(new Error("[400 Bad Request] Cached content is not supported"), { status: 400 });
    const { create, cache } = store(vi.fn(async () => { throw refusal; }));
    await cache.nameFor({ ...call, minPerHour: 0 });
    await vi.waitFor(() => expect(shared.stateSet).toHaveBeenCalledWith(expect.stringContaining("llm:pcache:refused:"), 3600, "400"));
    shared.values.delete([...shared.values.keys()].find((key) => key.includes(":lock:"))!);
    expect(await cache.nameFor({ ...call, minPerHour: 0 })).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("tries again after a passing failure, once the creation lock lapses", async () => {
    const { create, cache } = store(vi.fn(async () => { throw Object.assign(new Error("503"), { status: 503 }); }));
    await cache.nameFor({ ...call, minPerHour: 0 });
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect([...shared.values.keys()].some((key) => key.includes(":refused:"))).toBe(false);
  });

  it("stops handing out a cache Gemini no longer knows", async () => {
    const { cache } = store();
    shared.values.set(`llm:pcache:name:${promptCacheId(call.apiKey, call.model, call.systemPrompt)}`, "cachedContents/old");
    expect(await cache.nameFor({ ...call, minPerHour: 10 })).toBe("cachedContents/old");
    await cache.forget(call);
    expect(await cache.nameFor({ ...call, minPerHour: 10 })).toBeNull();
  });

  it("keeps one cache per key, model and prompt, without either secret in its name", () => {
    const id = promptCacheId(call.apiKey, call.model, call.systemPrompt);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(id).not.toBe(promptCacheId("key-2", call.model, call.systemPrompt));
    expect(id).not.toBe(promptCacheId(call.apiKey, "gemini-3.1-flash-lite", call.systemPrompt));
    expect(id).not.toBe(promptCacheId(call.apiKey, call.model, "the instructions v2"));
  });
});

describe("how busy a prompt is", () => {
  it("is quiet until the last hour had the admin's count of calls, then busy", async () => {
    const { cache } = store();
    const seen: boolean[] = [];
    for (let i = 0; i < 4; i++) seen.push(await cache.busy({ ...call, minPerHour: 3 }));
    expect(seen).toEqual([false, false, false, true]);
    expect(await cache.busy({ ...call, minPerHour: 0 })).toBe(true);
  });
});
