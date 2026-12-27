import { beforeEach, describe, expect, it, vi } from "vitest";

const { adminRows, inserted } = vi.hoisted(() => ({
  adminRows: [] as Array<Record<string, unknown>>,
  inserted: [] as Array<Record<string, unknown>>,
}));

vi.mock("../queries/connection", () => ({
  db: {
    select: () => ({ from: () => ({ innerJoin: () => ({ where: async () => adminRows }) }) }),
    insert: () => ({ values: async (row: Record<string, unknown>) => { inserted.push(row); } }),
  },
}));
vi.mock("./settings-cache", () => ({ getSystemSettings: async () => ({ usd_to_egp_rate: "50" }) }));

import { aiCallCost, costAtRates, invalidateAiPricing, ratesFor } from "./ai-pricing";
import { providerSlugForBaseUrl, recordAiLedger, recordModelCalls } from "./ai-ledger";

beforeEach(() => {
  adminRows.length = 0;
  inserted.length = 0;
  invalidateAiPricing();
});

describe("ai pricing", () => {
  it("prices a call at the provider's published rates, thinking billed as output and cached input at its own rate", async () => {
    const cost = await aiCallCost("gemini", "gemini-3.5-flash-lite", {
      promptTokens: 1_000_000, completionTokens: 200_000, reasoningTokens: 100_000, cachedTokens: 500_000,
    });
    // 500k fresh input at 0.30, 500k cached at 0.03, 300k output at 2.50.
    expect(cost.usd).toBeCloseTo(0.15 + 0.015 + 0.75, 6);
    expect(cost).toMatchObject({ priced: true, rateSource: "published" });
    expect(cost.egp).toBeCloseTo(cost.usd * 50, 5);
  });

  it("takes the admin's price for a model over the published one, for any provider the admin adds", async () => {
    adminRows.push({ slug: "openrouter", modelId: "deepseek/deepseek-v4", input: "0.27", output: "1.10", cached: "0.07" });
    expect(await ratesFor("openrouter", "deepseek/deepseek-v4")).toMatchObject({ input: 0.27, output: 1.1, source: "admin" });
    const cost = await aiCallCost("openrouter", "deepseek/deepseek-v4", { promptTokens: 1_000_000, completionTokens: 1_000_000 });
    expect(cost.usd).toBeCloseTo(1.37, 6);
  });

  it("records a call to an unknown model as unpriced instead of guessing", async () => {
    expect(await aiCallCost("fireworks", "accounts/fireworks/models/unknown", { promptTokens: 10, completionTokens: 10 }))
      .toEqual({ usd: 0, egp: 0, priced: false, rateSource: null });
  });

  it("reads an old model name through the mapper", async () => {
    expect((await ratesFor(null, "gemini-3.1-pro"))?.input).toBe(0.75);
  });

  it("bills cached input at the input price when the admin entered no cached price", async () => {
    adminRows.push(
      { slug: "openrouter", modelId: "qwen/qwen3-32b", input: "0.40", output: "0.80", cached: "0" },
      { slug: "deepseek", modelId: "deepseek-chat", input: "0.28", output: "0.42", cached: "0.028" },
    );
    expect(await ratesFor("openrouter", "qwen/qwen3-32b")).toMatchObject({ input: 0.4, cached: 0.4, source: "admin" });
    expect(await ratesFor("deepseek", "deepseek-chat")).toMatchObject({ cached: 0.028 });
    const cost = await aiCallCost("openrouter", "qwen/qwen3-32b", { promptTokens: 1_000_000, completionTokens: 0, cachedTokens: 600_000 });
    expect(cost.usd).toBeCloseTo(0.4, 6);
  });

  it("bills input written to a cache at 1.25x input, cached input at the cached rate, the rest at input", () => {
    // 1,000 prompt tokens: 600 read from the cache, 300 written to it, 100 plain.
    expect(costAtRates({ input: 1, output: 0, cached: 0.1, source: "published" }, { promptTokens: 1_000, completionTokens: 0, cachedTokens: 600, cacheWriteTokens: 300 }))
      .toBeCloseTo((100 * 1 + 600 * 0.1 + 300 * 1.25) / 1_000_000, 10);
  });

  it("bills cached input at no more than the whole prompt", () => {
    expect(costAtRates({ input: 1, output: 0, cached: 0.1, source: "published" }, { promptTokens: 100, completionTokens: 0, cachedTokens: 500 }))
      .toBeCloseTo(0.00001, 8);
  });
});

describe("ai ledger", () => {
  it("writes one row with the price, the Cairo billing month and whether it was priced", async () => {
    await recordAiLedger({
      userId: 7, userType: "local", channel: "chat", providerSlug: "gemini", modelId: "gemini-3.1-flash-lite",
      promptTokens: 1_000, completionTokens: 500, at: new Date("2026-09-30T22:30:00Z"),
    });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ billingPeriod: "2026-10", channel: "chat", totalTokens: 1_500, metadata: { priced: true, rateSource: "published" } });
  });

  it("keeps a cost the caller priced itself, such as a live call's audio", async () => {
    await recordAiLedger({ userId: 7, userType: "local", channel: "voice_call", providerSlug: "gemini", modelId: "gemini-3.8-live", promptTokens: 1, completionTokens: 1, costUsd: 0.06 });
    expect(inserted[0]).toMatchObject({ metadata: { priced: true, rateSource: "caller" } });
  });

  it("writes a model call's thinking apart from its answer, and prices the output once", async () => {
    adminRows.push({ slug: "openai", modelId: "gpt-5-mini", input: "1", output: "10", cached: "0.1" });
    recordModelCalls({ id: 7, type: "local" }, "parse", [
      { slug: "openai", model: "gpt-5-mini", ok: true, latencyMs: 5, promptTokens: 1_000_000, completionTokens: 500_000, reasoningTokens: 300_000, totalTokens: 1_500_000 },
    ], { tokens: 1_500_000 });
    await vi.waitFor(() => expect(inserted).toHaveLength(1));
    expect(inserted[0]).toMatchObject({ promptTokens: 1_000_000, completionTokens: 200_000, reasoningTokens: 300_000, totalTokens: 1_500_000 });
    // 1M input at 1 USD and 500k output, thinking included, at 10 USD: 6 USD, not the 9 of thinking counted twice.
    const written = (inserted[0].costUsd as { queryChunks: unknown[] }).queryChunks.find((chunk) => typeof chunk === "string");
    expect(Number(written)).toBeCloseTo(6, 6);
  });

  it("records zero-token refused and timed-out attempts with their failure outcome", async () => {
    recordModelCalls({ id: 7, type: "local" }, "business", [
      { slug: "gemini", model: "gemini-3.5-flash-lite", ok: false, latencyMs: 200, failure: "rate_limited", status: 429, promptTokens: 0, completionTokens: 0 },
      { slug: "gemini", model: "gemini-3.5-flash-lite", ok: false, latencyMs: 300, failure: "server", status: 503, promptTokens: 0, completionTokens: 0 },
      { slug: "gemini", model: "gemini-3.5-flash-lite", ok: false, latencyMs: 8000, failure: "timeout", promptTokens: 0, completionTokens: 0 },
      { slug: "groq", model: "llama", ok: false, latencyMs: 0, failure: "timeout", message: "skipped: 50ms left of the 8000ms budget" },
    ], { model: null, tokens: 0 });
    await vi.waitFor(() => expect(inserted).toHaveLength(3));
    expect(inserted.map((row) => ({ httpStatus: row.httpStatus, outcome: row.outcome }))).toEqual([
      { httpStatus: 429, outcome: "rate_limited" },
      { httpStatus: 503, outcome: "server" },
      { httpStatus: 0, outcome: "timeout" },
    ]);
  });

  it("names the provider behind a base URL", () => {
    expect(providerSlugForBaseUrl("https://api.fireworks.ai/inference/v1")).toBe("fireworks");
    expect(providerSlugForBaseUrl("https://openrouter.ai/api/v1")).toBe("openrouter");
    expect(providerSlugForBaseUrl("https://generativelanguage.googleapis.com/v1beta/openai")).toBe("gemini");
  });
});
