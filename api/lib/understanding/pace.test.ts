import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../redis-client", () => ({ getRedisClient: vi.fn(async () => null) }));

import { LlmChainError, type LlmRequest, type LlmResponse, type LlmRoute } from "../llm-router";
import { allowanceOf, MAX_WAIT_MS, pacedChain, paceOf, parsePaceLimits, resetPace } from "./pace";

const route = (slug: string, priority: number): LlmRoute => ({ slug, protocol: "openai", baseUrl: "", apiKey: "k", model: "m", priority });
const TOKENS = 9_081;
/** About the size of a real recording: the instructions, the sentence and room for the answer. */
const request = { systemPrompt: "x".repeat((TOKENS - 200) * 4), userPrompt: "", maxOutputTokens: 200, schema: { type: "object" } } as unknown as LlmRequest;

/** Simulated time: sleepers wake in order as the clock moves. */
function clock() {
  let at = 1_000_000;
  const waiting: Array<{ until: number; wake: () => void }> = [];
  return {
    now: () => at,
    sleep: (ms: number) => new Promise<void>((wake) => void waiting.push({ until: at + ms, wake })),
    async advance(ms: number) {
      for (const end = at + ms; at < end; ) {
        at = Math.min(end, at + 50);
        for (const sleeper of waiting.filter((entry) => entry.until <= at)) {
          waiting.splice(waiting.indexOf(sleeper), 1);
          sleeper.wake();
        }
        for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      }
    },
  };
}

/** Providers that refuse what goes over their minute, as the real ones do. */
function providers(limits: Record<string, number>, now: () => number) {
  const taken: Record<string, Array<{ at: number; tokens: number }>> = {};
  let refusals = 0;
  const execute = vi.fn(async (routes: LlmRoute[]): Promise<LlmResponse> => {
    const attempts: LlmResponse["attempts"] = [];
    for (const target of [...routes].sort((a, b) => a.priority - b.priority)) {
      const minute = (taken[target.slug] ??= []).filter((entry) => entry.at > now() - 60_000);
      const used = minute.reduce((sum, entry) => sum + entry.tokens, 0);
      if (used + TOKENS > limits[target.slug]) {
        refusals += 1;
        attempts.push({ slug: target.slug, model: target.model, ok: false, latencyMs: 1, failure: "rate_limited", status: 429 });
        continue;
      }
      taken[target.slug].push({ at: now(), tokens: TOKENS });
      attempts.push({ slug: target.slug, model: target.model, ok: true, latencyMs: 1, totalTokens: TOKENS });
      return { route: target, attempts } as unknown as LlmResponse;
    }
    throw new LlmChainError("all refused", attempts);
  });
  return { execute, served: (slug: string) => taken[slug]?.length ?? 0, refusals: () => refusals };
}

beforeEach(resetPace);

describe("the allowances the admin wrote", () => {
  it("reads each provider's number and leaves out what it cannot read", () => {
    expect([...parsePaceLimits("gemini=4000000, groq = 300_000,openai=abc, =5, nvidia=0")]).toEqual([["gemini", 4_000_000], ["groq", 300_000]]);
    expect(parsePaceLimits(undefined).size).toBe(0);
  });

  it("counts another Gemini key as the same project unless it has its own number", () => {
    const one = parsePaceLimits("gemini=100");
    expect(allowanceOf({ slug: "gemini-secondary", model: "m" }, one)).toEqual(allowanceOf({ slug: "gemini", model: "m" }, one));
    const two = parsePaceLimits("gemini=100, gemini-secondary=50");
    expect(allowanceOf({ slug: "gemini-secondary", model: "m" }, two)).toMatchObject({ limit: 50 });
    expect(allowanceOf({ slug: "groq", model: "m" }, two)).toBeNull();
  });
});

describe("the evening peak", () => {
  async function run(count: number, overMs: number, limits: Record<string, number>, setting: string, slugs: string[]) {
    const time = clock();
    const fake = providers(limits, time.now);
    const chain = pacedChain({ understanding_tokens_per_minute: setting }, { execute: fake.execute, sleep: time.sleep, now: time.now });
    let failed = 0;
    const all: Array<Promise<unknown>> = [];
    for (let index = 0; index < count; index++) {
      all.push(chain(slugs.map((slug, order) => route(slug, order)), request).catch(() => void (failed += 1)));
      await time.advance(overMs / count);
    }
    await time.advance(MAX_WAIT_MS + 1_000);
    await Promise.all(all);
    return { ...fake, failed };
  }

  it("carries 714 recordings a minute over two providers without one refusal", async () => {
    const result = await run(714, 60_000, { first: 4_000_000, second: 4_000_000 }, "first=4000000, second=4000000", ["first", "second"]);
    expect(result.failed).toBe(0);
    expect(result.refusals()).toBe(0);
    expect(result.served("first") + result.served("second")).toBe(714);
    expect(result.served("first")).toBeGreaterThan(400);
  }, 30_000);

  it("holds a recording for a few seconds when room is about to open", async () => {
    const time = clock();
    const fake = providers({ first: TOKENS * 2.5 }, time.now);
    const chain = pacedChain({ understanding_tokens_per_minute: `first=${TOKENS * 2.5}` }, { execute: fake.execute, sleep: time.sleep, now: time.now });
    await chain([route("first", 0)], request);
    await chain([route("first", 0)], request);
    await time.advance(57_000);
    const held = chain([route("first", 0)], request);
    await time.advance(1_000);
    expect(fake.execute).toHaveBeenCalledTimes(2);
    await time.advance(6_000);
    await held;
    expect(fake.refusals()).toBe(0);
    expect(fake.served("first")).toBe(3);
  });

  it("goes on to a provider with no written number when nowhere has room", async () => {
    const time = clock();
    const fake = providers({ first: TOKENS, spare: Infinity }, time.now);
    const chain = pacedChain({ understanding_tokens_per_minute: `first=${TOKENS}` }, { execute: fake.execute, sleep: time.sleep, now: time.now });
    const routes = [route("first", 0), route("spare", 1)];
    await chain(routes, request);
    const second = chain(routes, request);
    await time.advance(MAX_WAIT_MS + 1_000);
    await second;
    expect(fake.served("spare")).toBe(1);
    expect(fake.refusals()).toBe(0);
    expect(await paceOf(routes, { understanding_tokens_per_minute: `first=${TOKENS}` }, time.now())).toEqual([
      { slug: "first", model: "m", limit: TOKENS, lastMinute: TOKENS },
      { slug: "spare", model: "m", limit: null, lastMinute: null },
    ]);
  });

  it("changes nothing while no number is written", () => {
    const execute = vi.fn();
    expect(pacedChain({}, { execute })).toBe(execute);
  });
});
