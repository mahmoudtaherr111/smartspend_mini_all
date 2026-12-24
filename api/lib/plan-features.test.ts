import { describe, expect, it } from "vitest";
import {
  PLAN_IDS,
  isPlanFeatureEnabled,
  planFeatureKey,
  planNumber,
  planSettingDefinitions,
} from "../../contracts/plan-features";
import { SETTING_KEYS, settingDefaults } from "./system-settings-registry";
import { buildPlanCatalog, type PlanCosts } from "./plan-catalog";

describe("plan features as admin settings", () => {
  it("keeps the behaviour that was hard-coded before, until an admin changes it", () => {
    const none = {};
    for (const feature of ["business", "receipts", "pro_report", "goal_analysis"] as const) {
      expect(isPlanFeatureEnabled(none, "free", feature)).toBe(false);
      expect(isPlanFeatureEnabled(none, "pro", feature)).toBe(true);
      expect(isPlanFeatureEnabled(none, "ultra", feature)).toBe(true);
    }
    expect(isPlanFeatureEnabled(none, "pro", "whatsapp_report")).toBe(true);
    expect(isPlanFeatureEnabled(none, "ultra", "whatsapp_report")).toBe(true);
    expect(isPlanFeatureEnabled(none, "free", "ads")).toBe(true);
    expect(isPlanFeatureEnabled(none, "pro", "ads")).toBe(false);
    expect(isPlanFeatureEnabled(none, "ultra", "ads")).toBe(false);
    expect(planNumber(none, "free", "goals_active_limit")).toBe(3);
    expect(planNumber(none, "pro", "goals_active_limit")).toBe(0);
    expect(planNumber(none, "free", "burst_limit_per_minute")).toBe(20);
    expect(planNumber(none, "ultra", "offline_limit")).toBe(30);
    expect(planNumber(none, "pro", "business_max_tokens")).toBe(2048);
  });

  it("obeys the admin's switch and number", () => {
    const settings = { [planFeatureKey("receipts", "free")]: "true", goals_active_limit_free: "5" };
    expect(isPlanFeatureEnabled(settings, "free", "receipts")).toBe(true);
    expect(planNumber(settings, "free", "goals_active_limit")).toBe(5);
    // An unknown plan is treated as free, never as paid.
    expect(isPlanFeatureEnabled({}, "gold", "business")).toBe(false);
  });

  it("makes every per-plan key saveable from the console", () => {
    for (const { key } of planSettingDefinitions()) {
      expect(SETTING_KEYS.has(key), `${key} must be in the registry`).toBe(true);
    }
    // The chat switches and limits were rendered per plan and silently dropped on save.
    for (const plan of PLAN_IDS) {
      for (const key of [`chatbot_enabled_${plan}`, `chatbot_daily_limit_${plan}`, `chatbot_max_tokens_${plan}`]) {
        expect(SETTING_KEYS.has(key), `${key} must be saveable`).toBe(true);
      }
      for (const key of [`${plan}_daily_limit`, `${plan}_token_limit`, `voice_limit_${plan}`,
        `offline_limit_${plan}`, `report_limit_${plan}`]) {
        expect(SETTING_KEYS.has(key), `${key} must be saveable for ${plan}`).toBe(true);
      }
    }
  });
});

const COSTS: PlanCosts = {
  readingReserve: { free: 13_911, pro: 13_911, ultra: 14_423 },
  recordingTokens: 1_600,
  callMinuteUsd: 0.074,
  chatMessage: { tokens: 15_000, egp: 0.2 },
};

describe("the plans screen", () => {
  it("shows the limits the server enforces, not fixed text", () => {
    const catalog = buildPlanCatalog({}, COSTS);
    const value = (plan: "free" | "pro" | "ultra", key: string) =>
      catalog[plan].find((row) => row.key === key)?.value;
    expect(value("free", "daily_entries")).toContain(`${settingDefaults().free_daily_limit} في اليوم`);
    expect(value("pro", "daily_entries")).toContain("100 في اليوم");
    expect(value("free", "receipts")).toBe(false);
    expect(value("pro", "receipts")).toBe(true);
    expect(value("free", "no_ads")).toBe(false);
    expect(value("pro", "no_ads")).toBe(true);
    expect(value("free", "bank_messages")).toBe("50 عملية في الشهر");
    expect(buildPlanCatalog({ capture_enabled: "false" }, COSTS).free.find((row) => row.key === "bank_messages")).toBeUndefined();
  });

  it("follows an admin change", () => {
    const catalog = buildPlanCatalog({ free_daily_limit: "25", feature_business_free: "true" }, COSTS);
    expect(catalog.free.find((row) => row.key === "daily_entries")?.value).toContain("25 في اليوم");
    expect(catalog.free.find((row) => row.key === "business")?.value).toBe(true);
  });
});
