import { describe, expect, it } from "vitest";
import { PLAN_IDS, type PlanId } from "../../contracts/plan-features";
import { buildPlanCatalog, buildPlanCatalogEntry, type PlanCosts } from "./plan-catalog";

/** The reserve of the reader's real prompt, a recording served from the cache, and the measured minute and message. */
const costs: PlanCosts = {
  readingReserve: { free: 13_911, pro: 13_911, ultra: 14_423 },
  recordingTokens: 1_600,
  callMinuteUsd: 0.074,
  chatMessageEgp: 0.2,
};
const value = (plan: PlanId, key: string, stored: Record<string, string> = {}, with_: Partial<PlanCosts> = {}, language: "ar" | "en" = "ar") =>
  buildPlanCatalogEntry(stored, plan, { ...costs, ...with_ }, language).find((row) => row.key === key)?.value;

describe("the plans page row for bank messages", () => {
  it("is not shown while capture is off", () => {
    expect(value("pro", "bank_messages", { capture_enabled: "false" })).toBeUndefined();
    expect(value("pro", "bank_messages")).toBeDefined();
  });

  it("gives the free month's limit, and tells Pro that what was missed is recorded on subscribing", () => {
    expect(value("free", "bank_messages")).toBe("50 عملية في الشهر");
    expect(value("pro", "bank_messages")).toBe("بدون حد، وأي عملية فاتتك في آخر شهرين بتتسجل أول ما تشترك");
    expect(value("free", "bank_messages", { capture_monthly_limit_free: "30" })).toBe("30 عملية في الشهر");
  });
});

describe("the plans page says the limit a person meets first", () => {
  it("counts recordings, not tokens", () => {
    expect(value("free", "daily_entries")).toBe("10 في اليوم، وحوالي 23 في الشهر");
    expect(value("pro", "daily_entries")).toBe("100 في اليوم، وحوالي 304 في الشهر");
    // The provider's cache is cold: a recording takes six times as much.
    expect(value("free", "daily_entries", {}, { recordingTokens: 9_710 })).toBe("10 في اليوم، وحوالي 4 في الشهر");
    // Tokens set above what the days allow: only the days are left to say.
    expect(value("free", "daily_entries", { recording_monthly_token_limit_free: "3000000" })).toBe("10 في اليوم");
    expect(value("free", "daily_entries", { recording_monthly_token_limit_free: "3000000", recording_monthly_request_limit_free: "100" })).toBe("10 في اليوم، ولحد 100 في الشهر");
    expect(value("free", "daily_entries", { recording_monthly_token_limit_free: "0" })).toBe(false);
  });

  it("promises the call minutes the dollar caps pay for", () => {
    expect(value("free", "voice_call")).toBe("حوالي 6 دقايق في الشهر، وبالكتير دقيقة واحدة في اليوم");
    expect(value("pro", "voice_call")).toBe("حوالي 81 دقيقة في الشهر، وبالكتير 10 دقايق في اليوم");
    expect(value("ultra", "voice_call")).toBe("حوالي 337 دقيقة في الشهر، وبالكتير 27 دقيقة في اليوم");
    // Calls on free projects cost nothing: the minutes are the limit.
    expect(value("pro", "voice_call", {}, { callMinuteUsd: null })).toBe("120 دقيقة في الشهر");
    expect(value("pro", "voice_call", { voice_monthly_cost_cap_usd_pro: "20", voice_daily_cost_cap_usd_pro: "20" })).toBe("120 دقيقة في الشهر");
  });

  it("gives the assistant's messages by what its budget pays for", () => {
    expect(value("free", "chat")).toBe("20 رسالة في اليوم، وحوالي 15 رسالة في الشهر");
    expect(value("ultra", "chat")).toBe("حوالي 350 رسالة في الشهر");
    // The assistant has its own money: the general credit says nothing of it.
    expect(value("free", "chat", { free_token_limit: "0" })).toBe("20 رسالة في اليوم، وحوالي 15 رسالة في الشهر");
    expect(value("free", "chat", { chatbot_enabled_free: "false" })).toBe(false);
  });

  it("says the credit of receipts, goals and reports next to the free plan's", () => {
    expect(value("free", "ai_tokens")).toBe("رصيد شهري");
    expect(value("pro", "ai_tokens")).toBe("10 أضعاف المجاني");
    expect(value("ultra", "ai_tokens")).toBe("40 ضعف المجاني");
    expect(value("free", "ai_tokens", { free_token_limit: "0" })).toBe(false);
  });

  it("never says there is no limit on what has one", () => {
    const catalog = buildPlanCatalog({}, costs);
    for (const plan of PLAN_IDS) {
      for (const key of ["daily_entries", "voice", "chat", "voice_call"]) {
        expect(String(catalog[plan].find((row) => row.key === key)?.value), `${plan} ${key}`).not.toMatch(/بدون|توكن/);
      }
    }
    expect(value("ultra", "voice")).toBe("من ضمن تسجيلاتك");
    expect(value("pro", "voice")).toBe("30 دقيقة في الشهر، من ضمن تسجيلاتك");
  });

  it("is whole in English", () => {
    for (const minutes of [0.074, 0.03, null]) {
      const catalog = buildPlanCatalog({}, { ...costs, callMinuteUsd: minutes }, "en");
      for (const plan of PLAN_IDS) for (const row of catalog[plan]) expect(`${row.label} ${row.value}`).not.toMatch(/[\u0600-\u06FF]/);
    }
    expect(value("free", "voice_call", {}, {}, "en")).toBe("About 6 minutes a month, at most 1 minute a day");
    expect(value("free", "chat", {}, {}, "en")).toBe("20 messages a day, about 15 messages a month");
  });
});
