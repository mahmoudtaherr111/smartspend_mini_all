import { describe, expect, it } from "vitest";
import { resolveVoiceEntitlements, totalTokens, voiceEnabledSetting, type VoiceUsage } from "./voice";

const user = { id: 7, type: "local" as const, plan: "pro", role: "user" };
const none: VoiceUsage = { usedSecondsThisMonth: 0, spentTodayUsd: 0, spentMonthUsd: 0, tokensThisMonth: 0, callsToday: 0 };

describe("resolveVoiceEntitlements", () => {
  it("reads the registry defaults when nothing was saved: gemini-4-live at MINIMAL, Egyptian voices", () => {
    const e = resolveVoiceEntitlements(user, {}, none, "2026-12");
    expect(e.model).toBe("gemini-4-live");
    expect(e.thinkingLevel).toBe("minimal");
    expect(e.languageCode).toBe("ar-EG");
    expect(e.voices[0]).toMatch(/^ar-eg-/);
    expect(e.analysis).toEqual({ maxLevel: "high", perCall: 10 });
    expect(e.blockedReason).toBeNull();
  });

  it("uses a per-plan model when the admin set one", () => {
    expect(resolveVoiceEntitlements(user, { voice_model_pro: "gemini-4-live-x" }, none, "2026-12").model).toBe("gemini-4-live-x");
  });

  it("blocks on every limit the admin sets, in order", () => {
    const settings = {
      voice_call_limit_pro: "10",
      voice_calls_per_day_pro: "2",
      voice_daily_cost_cap_usd_pro: "0.5",
      voice_monthly_cost_cap_usd_pro: "3",
      voice_monthly_token_cap_pro: "1000",
    };
    expect(resolveVoiceEntitlements(user, { ...settings, voice_kill_switch: "true" }, none, "m").blockedReason).toBe("kill_switch");
    expect(resolveVoiceEntitlements(user, settings, { ...none, usedSecondsThisMonth: 600 }, "m").blockedReason).toBe("month_used");
    expect(resolveVoiceEntitlements(user, settings, { ...none, callsToday: 2 }, "m").blockedReason).toBe("daily_calls");
    expect(resolveVoiceEntitlements(user, settings, { ...none, spentTodayUsd: 0.5 }, "m").blockedReason).toBe("daily_cost_cap");
    expect(resolveVoiceEntitlements(user, settings, { ...none, spentMonthUsd: 3 }, "m").blockedReason).toBe("monthly_cost_cap");
    expect(resolveVoiceEntitlements(user, settings, { ...none, tokensThisMonth: 1000 }, "m").blockedReason).toBe("monthly_tokens");
  });

  it("gives the call the smallest money budget left under the day's and the month's caps", () => {
    const e = resolveVoiceEntitlements(
      user,
      { voice_daily_cost_cap_usd_pro: "1", voice_monthly_cost_cap_usd_pro: "5" },
      { ...none, spentTodayUsd: 0.2, spentMonthUsd: 4.7 },
      "m",
    );
    expect(e.costBudgetUsd).toBeCloseTo(0.3);
  });

  it("applies the admin's exception for one user over the plan", () => {
    const e = resolveVoiceEntitlements(
      { ...user, plan: "free" },
      { voice_call_enabled_free: "false", voice_call_limit_free: "10", voice_call_duration_free: "60" },
      none,
      "m",
      { enabled: true, extraMinutesMonth: 50, maxCallSeconds: 900, callsPerDay: null, dailyCostCapUsd: null, monthlyCostCapUsd: null, monthlyTokenCap: null, note: null },
    );
    expect(e.enabled).toBe(true);
    expect(e.minutesPerMonth).toBe(60);
    expect(e.maxCallSeconds).toBe(900);
  });

  it("caps deep analysis per plan and can turn it off", () => {
    const e = resolveVoiceEntitlements({ ...user, plan: "free" }, { voice_analysis_max_level_free: "off" }, none, "m");
    expect(e.analysis.maxLevel).toBe("off");
  });
});

describe("helpers", () => {
  it("reads `voice_call_enabled_<plan>` the same way everywhere: only an explicit true", () => {
    expect(voiceEnabledSetting("true")).toBe(true);
    expect(voiceEnabledSetting(" TRUE ")).toBe(true);
    expect(voiceEnabledSetting(undefined)).toBe(false);
    expect(voiceEnabledSetting("yes")).toBe(false);
  });

  it("counts every token of a call", () => {
    expect(totalTokens({ input: { text: 100, audio: 50 }, output: { audio: 30 }, thoughts: 20 })).toBe(200);
    expect(totalTokens(null)).toBe(0);
  });
});
