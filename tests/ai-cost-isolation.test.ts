/**
 * Per-plan AI daily cost isolation, 50% early-warning alerts, global daily voice ceiling,
 * new-account ramp and verified-phone gating before AI calls.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  planUsd: { free: 0, pro: 0, ultra: 0, all: 0 } as Record<string, number>,
  voiceUsd: 0,
  alerts: [] as Array<{ title: string; body: string; key: string }>,
  localUser: { id: 10, phone: "01055551234", phoneVerifiedAt: null as Date | null, createdAt: new Date() },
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
      const row = [{ tokens: 0, count: 0, phoneVerifiedAt: state.localUser.phoneVerifiedAt, createdAt: state.localUser.createdAt }];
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

beforeEach(() => {
  state.planUsd = { free: 0, pro: 0, ultra: 0, all: 0 };
  state.voiceUsd = 0;
  state.alerts = [];
  state.localUser = { id: 10, phone: "01055551234", phoneVerifiedAt: null, createdAt: new Date() };
  featureSwitches.forgetDailyCostReading();
});

describe("per-plan daily AI cost ceilings", () => {
  it("isolates Free spending so exhausting Free's ceiling leaves Pro accounts working and writes alerts", async () => {
    state.planUsd = { free: 12, pro: 2, ultra: 0, all: 14 };
    const settings = {
      ai_daily_cost_cap_usd_free: "10",
      ai_daily_cost_cap_usd_pro: "30",
      ai_daily_cost_cap_usd: "50",
    };

    const check = featureSwitches.assertDailyAiCost as (cfg?: Record<string, string>, plan?: string) => Promise<void>;
    await expect(check(settings, "free")).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    await expect(check(settings, "pro")).resolves.toBeUndefined();
    await vi.waitFor(() => expect(state.alerts.some((a) => a.key.includes("free"))).toBe(true));
  });

  it("alerts admins at half of a plan's daily ceiling before stopping anyone", async () => {
    state.planUsd = { free: 5.5, pro: 0, ultra: 0, all: 5.5 };
    const settings = { ai_daily_cost_cap_usd_free: "10" };

    const check = featureSwitches.assertDailyAiCost as (cfg?: Record<string, string>, plan?: string) => Promise<void>;
    await expect(check(settings, "free")).resolves.toBeUndefined();
    await vi.waitFor(() =>
      expect(state.alerts.some((a) => a.key.includes("half") && a.key.includes("free"))).toBe(true),
    );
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

describe("new free account AI ramp and verified phone gate", () => {
  it("gives a brand-new free account a smaller token allowance during its first days", async () => {
    state.localUser.createdAt = new Date(); // brand-new account today
    state.localUser.phoneVerifiedAt = new Date();
    const budget = await getAiBudget(
      { id: 10, type: "local", plan: "free" },
      "parse",
      {
        free_token_limit: "50000",
        free_new_account_days: "3",
        free_new_account_token_limit: "10000",
      },
    );
    expect(budget.limit).toBe(10_000);
  });

  it("refuses AI calls from an unproved free phone account when verification is required", async () => {
    state.localUser.phoneVerifiedAt = null;
    await expect(
      assertAiBudget(
        { id: 10, type: "local", plan: "free" },
        "parse",
        100,
        { whatsapp_otp_enabled: "true", ai_daily_cost_cap_usd_free: "10" },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
