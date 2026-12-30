import { describe, expect, it, vi } from "vitest";
vi.mock("./ssrf-guard", () => ({ assertSafePublicHttpsUrl: vi.fn(async () => undefined) }));
import { SETTING_KEYS, validateSettingValue } from "./system-settings-registry";
import { captureDailyCaps } from "./capture/model-reader";
import { dailyAiCapUsd, dailyVoiceCapUsd, freePlanShare } from "./feature-switches";
import { classifyHttpStatus, executeLlmChain, resetCircuitBreakers, setKeyErrorReporter } from "./llm-router";
import { classifyApiError } from "./error-logger";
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
    expect(validateSettingValue("capture_ai_daily_cost_cap_usd", "").ok).toBe(false);
    expect(validateSettingValue("capture_ai_daily_cost_cap_usd", "75")).toEqual({ ok: true, value: "75" });
    expect(validateSettingValue("capture_ai_concurrency", "0").ok).toBe(false);
    expect(validateSettingValue("capture_ai_concurrency", "").ok).toBe(false);
    expect(validateSettingValue("capture_ai_concurrency", "1001").ok).toBe(false);
    expect(validateSettingValue("capture_ai_concurrency", "64")).toEqual({ ok: true, value: "64" });
    expect(validateSettingValue("free_daily_limit", "999999999999999999999999999").ok).toBe(false);
    expect(validateSettingValue("free_daily_limit", "").ok).toBe(false);
    expect(validateSettingValue("capture_ai_tokens_free", "0").ok).toBe(false);
    expect(validateSettingValue("capture_ai_tokens_free", "").ok).toBe(false);
    expect(validateSettingValue("capture_ai_tokens_free", "2000000")).toEqual({ ok: true, value: "2000000" });
    expect(validateSettingValue("whatsapp_rate_usd_marketing", "")).toEqual({ ok: true, value: "" });
    expect(validateSettingValue("whatsapp_report_daily_limit", "")).toEqual({ ok: true, value: "" });
    expect(validateSettingValue("whatsapp_report_daily_limit", "abc").ok).toBe(false);
    expect(validateSettingValue("whatsapp_report_daily_limit", "-1").ok).toBe(false);
    expect(validateSettingValue("whatsapp_report_daily_limit", "0").ok).toBe(false);
    expect(validateSettingValue("whatsapp_report_daily_limit", "10.5").ok).toBe(false);
    expect(validateSettingValue("whatsapp_report_daily_limit", "250")).toEqual({ ok: true, value: "250" });
    expect(validateSettingValue("agent_monthly_budget_egp_free", "10.5").ok).toBe(false);
    expect(validateSettingValue("agent_monthly_budget_egp_free", "50")).toEqual({ ok: true, value: "50" });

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

    // Empty string falls back to safe defaults; non-empty corrupt values still return null to trigger alerts.
    expect(captureDailyCaps({ capture_ai_daily_cost_cap_usd: "" })).toEqual({ all: 50, free: 40 });
    expect(captureDailyCaps({ capture_ai_daily_cost_cap_usd: "corrupted" })).toBeNull();
    expect(captureDailyCaps({ capture_ai_daily_cost_cap_usd: "0" })).toBeNull();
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

      // 429 "Rate limit exceeded" and per-minute token rate limit -> NOT reported
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("Rate limit exceeded", { status: 429 }));
      await expect(
        executeLlmChain(
          [{ slug: "openai-test", protocol: "openai", baseUrl: "https://api.example.invalid/v1", apiKey: "k", model: "m5", priority: 1 }],
          { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 16 },
        ),
      ).rejects.toThrow();
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response("Number of request tokens has exceeded your per-minute rate limit", { status: 429 }),
      );
      await expect(
        executeLlmChain(
          [{ slug: "openai-test", protocol: "openai", baseUrl: "https://api.example.invalid/v1", apiKey: "k", model: "m6", priority: 1 }],
          { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 16 },
        ),
      ).rejects.toThrow();
      expect(reported).toHaveLength(3);

      // 429 real quota/billing failures -> reported
      for (const [model, body] of [
        ["m7", "insufficient_quota"],
        ["m8", "monthly spend limit exceeded"],
        ["m9", "credit balance exhausted"],
      ] as const) {
        globalThis.fetch = vi.fn().mockResolvedValue(new Response(body, { status: 429 }));
        await expect(
          executeLlmChain(
            [{ slug: "openai-test", protocol: "openai", baseUrl: "https://api.example.invalid/v1", apiKey: "k", model, priority: 1 }],
            { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 16 },
          ),
        ).rejects.toThrow();
      }
      expect(reported).toHaveLength(6);
      expect(reported.slice(3).map((r) => r.model)).toEqual(["m7", "m8", "m9"]);
    } finally {
      globalThis.fetch = origFetch;
      setKeyErrorReporter(() => {});
      resetCircuitBreakers();
    }
  });

  it("classifies invalid-key and unpaid-credit HTTP 400 replies as auth without retrying looser schemas", async () => {
    expect(classifyHttpStatus(400, "API key not valid. Please pass a valid API key.")).toBe("auth");
    expect(classifyHttpStatus(400, "Your credit balance is too low to access the Anthropic API.")).toBe("auth");
    expect(classifyHttpStatus(400, "insufficient balance")).toBe("auth");
    expect(classifyHttpStatus(402, "payment required")).toBe("auth");
    expect(classifyHttpStatus(400, "response_format json_schema unsupported")).toBe("unsupported_schema");
    expect(classifyApiError(400, "Your credit balance is too low to access the Anthropic API.")).toBe("insufficient_credit");
    expect(classifyApiError(400, "API key expired. Please renew the API key.")).toBe("invalid_key");
    expect(classifyApiError(400, "API_KEY_INVALID")).toBe("invalid_key");
    expect(classifyApiError(400, "API key revoked")).toBe("invalid_key");
    expect(classifyApiError(400, "API key is invalid")).toBe("invalid_key");
    expect(classifyApiError(429, "Rate limit exceeded")).toBe("rate_limited");
    expect(classifyApiError(429, "Number of request tokens has exceeded your per-minute rate limit")).toBe("rate_limited");
    expect(classifyApiError(429, "insufficient_quota")).toBe("quota_exceeded");
    expect(classifyApiError(429, "monthly spend limit exceeded")).toBe("quota_exceeded");
    expect(classifyApiError(429, "credit balance exhausted")).toBe("insufficient_credit");

    resetCircuitBreakers();
    const reported: Array<{ slug: string; model: string; kind: string; status?: number }> = [];
    setKeyErrorReporter((info) => reported.push({ slug: info.slug, model: info.model, kind: info.kind, status: info.status }));
    const origFetch = globalThis.fetch;
    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response("API key not valid. Please pass a valid API key.", { status: 400 }))
        .mockResolvedValueOnce(new Response("Your credit balance is too low to access the Anthropic API.", { status: 400 }));
      globalThis.fetch = fetchMock;

      await expect(
        executeLlmChain(
          [{ slug: "gem-test", protocol: "openai", baseUrl: "https://api.example.invalid/v1", apiKey: "bad", model: "g1", priority: 1 }],
          { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 16, schema: { type: "object", properties: {} } },
        ),
      ).rejects.toThrow();

      await expect(
        executeLlmChain(
          [{ slug: "ant-test", protocol: "openai", baseUrl: "https://api.example.invalid/v1", apiKey: "unpaid", model: "c1", priority: 1 }],
          { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 16, schema: { type: "object", properties: {} } },
        ),
      ).rejects.toThrow();

      // Exactly 1 fetch per failing key/billing route: no schema fallback retries.
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(reported).toEqual([
        { slug: "gem-test", model: "g1", kind: "auth", status: 400 },
        { slug: "ant-test", model: "c1", kind: "auth", status: 400 },
      ]);
    } finally {
      globalThis.fetch = origFetch;
      setKeyErrorReporter(() => {});
      resetCircuitBreakers();
    }
  });
});
