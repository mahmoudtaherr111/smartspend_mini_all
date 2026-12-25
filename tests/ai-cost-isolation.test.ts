/**
 * The day's AI cost: one ceiling for everybody, the free plan's share of it, the calls' own, the alerts at half and at
 * the end, and what a new free account may use.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  planUsd: { free: 0, all: 0 } as Record<string, number>,
  voiceUsd: 0,
  alerts: [] as Array<{ title: string; body: string; key: string }>,
  createdAt: new Date(),
}));

vi.mock("../api/lib/ai-ledger", () => ({
  generalCostUsdSince: vi.fn(async (_since: Date, plan?: string) => (plan ? state.planUsd[plan] ?? 0 : state.planUsd.all)),
  voiceCostUsdSince: vi.fn(async () => state.voiceUsd),
}));

vi.mock("../api/services/admin-alerts", () => ({
  notifyAdmins: vi.fn(async (title: string, body: string, key: string) => {
    state.alerts.push({ title, body, key });
  }),
}));

vi.mock("../api/lib/settings-cache", () => ({
  getSystemSettings: vi.fn(async () => ({})),
}));

vi.mock("../api/queries/connection", () => ({
  db: {
    select: () => {
      const row = [{ tokens: 0, count: 0, createdAt: state.createdAt }];
      const chain = {
        from: () => chain,
        where: () => chain,
        limit: async () => row,
        then: (resolve: (v: unknown) => unknown) => resolve(row),
      };
      return chain;
    },
  },
}));

import * as featureSwitches from "../api/lib/feature-switches";
import { assertAiBudget, getAiBudget } from "../api/lib/ai-usage-policy";
import { settingDefaults } from "../api/lib/system-settings-registry";

beforeEach(() => {
  state.planUsd = { free: 0, all: 0 };
  state.voiceUsd = 0;
  state.alerts = [];
  state.createdAt = new Date();
  featureSwitches.forgetDailyCostReading();
});

describe("the daily AI cost ceiling", () => {
  const settings = { ai_daily_cost_cap_usd: "50", ai_daily_free_share_percent: "20" };

  it("stops free use at the free plan's share while Pro goes on, and tells the admins", async () => {
    state.planUsd = { free: 10, all: 14 };
    await expect(featureSwitches.assertDailyAiCost(settings, "free")).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    await expect(featureSwitches.assertDailyAiCost(settings, "pro")).resolves.toBeUndefined();
    await vi.waitFor(() => expect(state.alerts.some((a) => a.key.startsWith("ai-daily-cap:free"))).toBe(true));
  });

  it("stops everybody, on every plan, at the one number the console shows", async () => {
    state.planUsd = { free: 1, all: 5 };
    const emergency = { ...settings, ai_daily_cost_cap_usd: "1" };
    for (const plan of ["free", "pro", "ultra"]) {
      await expect(assertAiBudget({ id: 10, type: "local", plan }, "parse", 10, emergency)).rejects.toMatchObject({
        code: "SERVICE_UNAVAILABLE",
      });
    }
  });

  it("alerts admins at half of the free share before stopping anyone", async () => {
    state.planUsd = { free: 6.5, all: 6.5 };
    await expect(featureSwitches.assertDailyAiCost(settings, "free")).resolves.toBeUndefined();
    await vi.waitFor(() => expect(state.alerts.some((a) => a.key.startsWith("ai-daily-half:free"))).toBe(true));
  });

  it("tells the admins again at 80%, once each", async () => {
    for (const all of [26, 27, 41, 42]) {
      state.planUsd = { free: 0, all };
      featureSwitches.forgetDailyCostReading();
      await featureSwitches.assertDailyAiCost(settings, "pro");
    }
    await vi.waitFor(() => expect(new Set(state.alerts.map((a) => a.key.split(":")[0]))).toEqual(new Set(["ai-daily-half", "ai-daily-high"])));
    expect(state.alerts.find((a) => a.key.startsWith("ai-daily-high"))?.title).toContain("80%");
  });

  it("says what the day needs at this pace", async () => {
    featureSwitches.forgetDailyCostReading();
    // Noon in Cairo: 6 dollars of 10 in half a day.
    featureSwitches.warnOfDailyCost("capture", 10, 6, new Date("2026-12-25T10:00:00Z"));
    await vi.waitFor(() => expect(state.alerts.find((a) => a.key.startsWith("ai-daily-half:capture"))?.body).toContain("محتاج حوالي 12 دولار"));
  });

  it("lets calls sent together take no more than what is left of the day", async () => {
    state.planUsd = { free: 0, all: 49 };
    const results = await Promise.allSettled(Array.from({ length: 30 }, () => featureSwitches.reserveDailyAiCost(settings, "pro", 0.3)));
    const taken = results.filter((r) => r.status === "fulfilled");
    expect(taken).toHaveLength(3);
    // One came back cheaper: there is room for another.
    (taken[0] as PromiseFulfilledResult<(usd: number) => void>).value(0.01);
    await expect(featureSwitches.reserveDailyAiCost(settings, "pro", 0.3)).resolves.toBeTypeOf("function");
    await expect(featureSwitches.reserveDailyAiCost(settings, "pro", 0.3)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  it("holds free calls sent together to the free plan's share", async () => {
    state.planUsd = { free: 9.5, all: 9.5 };
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => featureSwitches.reserveDailyAiCost(settings, "free", 0.3)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(featureSwitches.reserveDailyAiCost(settings, "pro", 0.3)).resolves.toBeTypeOf("function");
  });

  it("reads a missing or unreadable share as the default, never as nothing", () => {
    expect(featureSwitches.freePlanShare({})).toBe(0.8);
    expect(featureSwitches.freePlanShare({ ai_daily_free_share_percent: "x" })).toBe(0.8);
    expect(featureSwitches.freePlanShare({ ai_daily_free_share_percent: "0" })).toBe(0.8);
    expect(featureSwitches.freePlanShare({ ai_daily_free_share_percent: "250" })).toBe(1);
  });

  it("enforces a global daily ceiling for live voice calls and alerts admins at half and full", async () => {
    const checkVoice = (featureSwitches as Record<string, unknown>).assertDailyVoiceCost as
      | ((cfg?: Record<string, string>) => Promise<void>)
      | undefined;
    expect(typeof checkVoice).toBe("function");

    const settings = { voice_daily_global_cost_cap_usd: "20" };
    state.voiceUsd = 11;
    await expect(checkVoice!(settings)).resolves.toBeUndefined();
    await vi.waitFor(() =>
      expect(state.alerts.some((a) => a.key.includes("voice") && a.key.includes("half"))).toBe(true),
    );

    featureSwitches.forgetDailyCostReading();
    state.voiceUsd = 21;
    await expect(checkVoice!(settings)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    await vi.waitFor(() =>
      expect(state.alerts.some((a) => a.key.includes("voice") && a.key.includes("cap"))).toBe(true),
    );
  });
});

describe("a new free account", () => {
  const free = { id: 10, type: "local" as const, plan: "free" };

  it("has the free plan's whole allowance from its first day", async () => {
    expect((await getAiBudget(free, "parse", settingDefaults())).limit).toBe(50_000);
  });

  it("starts with less only when an admin says so", async () => {
    const budget = await getAiBudget(free, "parse", {
      free_token_limit: "50000",
      free_new_account_days: "3",
      free_new_account_token_limit: "10000",
    });
    expect(budget.limit).toBe(10_000);
  });

  it("keeps its AI when sign-up verification is switched on after it was made", async () => {
    await expect(assertAiBudget(free, "parse", 100, { whatsapp_otp_enabled: "true" })).resolves.toMatchObject({ plan: "free" });
  });
});
