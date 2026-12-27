import { describe, expect, it, vi } from "vitest";
vi.mock("./ssrf-guard", () => ({ assertSafePublicHttpsUrl: vi.fn(async () => undefined) }));
import { SETTING_KEYS, validateSettingValue } from "./system-settings-registry";
import { dailyAiCapUsd, dailyVoiceCapUsd, freePlanShare } from "./feature-switches";
import { executeLlmChain, resetCircuitBreakers, setKeyErrorReporter } from "./llm-router";
import { assertSentenceAllowed } from "../services/recording/read-sentence";

describe("settings validation and fail-closed caps", () => {
  it("normalizes Arabic-Indic digits and refuses unreadable or out-of-range numeric settings", () => {
    expect(validateSettingValue("ai_daily_cost_cap_usd", "٥٠")).toEqual({ ok: true, value: "50" });
    expect(validateSettingValue("ai_daily_cost_cap_usd", "0")).toEqual({ ok: true, value: "0" });
    expect(validateSettingValue("ai_daily_cost_cap_usd", "12.5")).toEqual({ ok: true, value: "12.5" });
    expect(validateSettingValue("ai_daily_cost_cap_usd", "$50").ok).toBe(false);
    expect(validateSettingValue("ai_daily_cost_cap_usd", "-5").ok).toBe(false);
    expect(validateSettingValue("ai_daily_cost_cap_usd", "abc").ok).toBe(false);

    expect(validateSettingValue("free_daily_limit", "abc").ok).toBe(false);
    expect(validateSettingValue("free_daily_limit", "10.5").ok).toBe(false);
    expect(validateSettingValue("free_daily_limit", "٢٥")).toEqual({ ok: true, value: "25" });

    expect(validateSettingValue("usd_to_egp_rate", "xx").ok).toBe(false);
    expect(validateSettingValue("usd_to_egp_rate", "0").ok).toBe(false);
    expect(validateSettingValue("usd_to_egp_rate", "49.25")).toEqual({ ok: true, value: "49.25" });

    expect(validateSettingValue("capture_ai_daily_cost_cap_usd", "0").ok).toBe(false);
    expect(validateSettingValue("capture_ai_daily_cost_cap_usd", "75")).toEqual({ ok: true, value: "75" });

    expect(validateSettingValue("ai_daily_free_share_percent", "0").ok).toBe(false);
    expect(validateSettingValue("ai_daily_free_share_percent", "101").ok).toBe(false);
    expect(validateSettingValue("ai_daily_free_share_percent", "80")).toEqual({ ok: true, value: "80" });

    expect(validateSettingValue("commitments_remind_hour_default", "24").ok).toBe(false);
    expect(validateSettingValue("commitments_remind_hour_default", "23")).toEqual({ ok: true, value: "23" });

    expect(validateSettingValue("free_ai_parse", "yes").ok).toBe(false);
    expect(validateSettingValue("free_ai_parse", "false")).toEqual({ ok: true, value: "false" });
  });

  it("fails closed to registry defaults when a cost cap is unreadable or empty", () => {
    expect(dailyAiCapUsd({ ai_daily_cost_cap_usd: "$50" })).toBe(50);
    expect(dailyAiCapUsd({ ai_daily_cost_cap_usd: "abc" })).toBe(50);
    expect(dailyAiCapUsd({ ai_daily_cost_cap_usd: "" })).toBe(50);
    expect(dailyAiCapUsd({ ai_daily_cost_cap_usd: "٥٠" })).toBe(50);
    expect(dailyAiCapUsd({ ai_daily_cost_cap_usd: "0" })).toBe(0);

    expect(dailyVoiceCapUsd({ voice_daily_global_cost_cap_usd: "$25" })).toBe(25);
    expect(dailyVoiceCapUsd({ voice_daily_global_cost_cap_usd: "" })).toBe(25);
    expect(dailyVoiceCapUsd({ voice_daily_global_cost_cap_usd: "0" })).toBe(0);

    expect(freePlanShare({ ai_daily_free_share_percent: "bad" })).toBe(0.8);
    expect(freePlanShare({ ai_daily_free_share_percent: "٦٠" })).toBe(0.6);
  });

  it("removes retired ai_kernel_enabled key from the registry", () => {
    expect(SETTING_KEYS.has("ai_kernel_enabled")).toBe(false);
  });

  it("refuses sentence recording when the plan parse switch is off", () => {
    expect(() =>
      assertSentenceAllowed({ id: 1, type: "local", plan: "free" }, { free_ai_parse: "false" }),
    ).toThrow(/غير متاح في خطتك الحالية/);
    expect(() =>
      assertSentenceAllowed({ id: 1, type: "local", plan: "pro" }, { free_ai_parse: "false", pro_ai_parse: "true" }),
    ).not.toThrow();
  });
});

describe("llm-router key error reporting", () => {
  it("reports auth (401) and billing/quota (402 / quota 429) failures without reporting transient 429 bursts", async () => {
    resetCircuitBreakers();
    const reported: Array<{ slug: string; model: string; kind: string; status?: number }> = [];
    setKeyErrorReporter((info) => reported.push({ slug: info.slug, model: info.model, kind: info.kind, status: info.status }));

    const origFetch = globalThis.fetch;
    try {
      // 401 auth failure -> reported
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("invalid api key", { status: 401 }));
      await expect(
        executeLlmChain(
          [{ slug: "openai-test", protocol: "openai", baseUrl: "https://api.example.invalid/v1", apiKey: "bad", model: "m1", priority: 1 }],
          { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 16 },
        ),
      ).rejects.toThrow();
      expect(reported).toEqual([{ slug: "openai-test", model: "m1", kind: "auth", status: 401 }]);

      // 402 insufficient credit -> reported
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("payment required", { status: 402 }));
      await expect(
        executeLlmChain(
          [{ slug: "openai-test", protocol: "openai", baseUrl: "https://api.example.invalid/v1", apiKey: "unpaid", model: "m2", priority: 1 }],
          { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 16 },
        ),
      ).rejects.toThrow();
      expect(reported).toHaveLength(2);
      expect(reported[1]).toMatchObject({ slug: "openai-test", model: "m2", status: 402 });

      // 429 quota exceeded -> reported
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("quota exceeded for project", { status: 429 }));
      await expect(
        executeLlmChain(
          [{ slug: "openai-test", protocol: "openai", baseUrl: "https://api.example.invalid/v1", apiKey: "k", model: "m3", priority: 1 }],
          { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 16 },
        ),
      ).rejects.toThrow();
      expect(reported).toHaveLength(3);
      expect(reported[2]).toMatchObject({ slug: "openai-test", model: "m3", kind: "rate_limited", status: 429 });

      // 429 transient burst rate limit (no quota/billing wording) -> NOT reported
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("too many requests per second", { status: 429 }));
      await expect(
        executeLlmChain(
          [{ slug: "openai-test", protocol: "openai", baseUrl: "https://api.example.invalid/v1", apiKey: "k", model: "m4", priority: 1 }],
          { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 16 },
        ),
      ).rejects.toThrow();
      expect(reported).toHaveLength(3);
    } finally {
      globalThis.fetch = origFetch;
      setKeyErrorReporter(() => {});
      resetCircuitBreakers();
    }
  });
});
