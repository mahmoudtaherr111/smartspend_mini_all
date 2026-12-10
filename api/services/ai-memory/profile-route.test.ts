import { describe, expect, it } from "vitest";
import { buildDefaultSmartProfile } from "../user-profile-service";
import { applyOnboardingAnswer } from "../adaptive-question-engine";
import {
  compareWithProfile,
  numbersIn,
  PROFILE_ROUTES,
  profileRouteOf,
  routedValue,
} from "./profile-route";

const NOW = new Date("2026-12-10T10:00:00Z");
const profile = () => buildDefaultSmartProfile({ id: 1, type: "local" }, null);

describe("numbersIn", () => {
  it("reads digits, Arabic-Indic digits and number words", () => {
    expect(numbersIn("بيقبض يوم 25")).toEqual([25]);
    expect(numbersIn("بيقبض يوم ٢٧")).toEqual([27]);
    expect(numbersIn("مرتبه خمستاشر الف")).toContain(15000);
    expect(numbersIn("مرتبه 15,000 جنيه")).toEqual([15000]);
  });
});

describe("which slots the profile owns", () => {
  it("routes payday and income, and not rent (the profile has no field for it)", () => {
    expect(profileRouteOf("income.payday")?.key).toBe("salary_day");
    expect(profileRouteOf("income.monthly")?.key).toBe("income_level");
    expect(profileRouteOf("housing.rent")).toBeNull();
    expect(profileRouteOf("work.type")).toBeNull();
    expect(profileRouteOf(null)).toBeNull();
    expect(Object.keys(PROFILE_ROUTES).sort()).toEqual(["income.monthly", "income.payday"]);
  });
});

describe("routedValue", () => {
  it("takes the day of the month for payday", () => {
    expect(routedValue("income.payday", "بيقبض يوم 25 من كل شهر")?.value).toBe(25);
    expect(routedValue("income.payday", "قبضه بقى يوم 27")?.value).toBe(27);
  });

  it("does not guess when there is no day, or two", () => {
    expect(routedValue("income.payday", "بيقبض آخر الشهر")).toBeNull();
    expect(routedValue("income.payday", "بيقبض يوم 5 ولا 20")).toBeNull();
    expect(routedValue("income.payday", "بيقبض يوم 45")).toBeNull();
  });

  it("takes an amount for income, and not a day of the month beside it", () => {
    expect(routedValue("income.monthly", "مرتبه 15000 جنيه ويقبض يوم 27")?.value).toBe(15000);
    expect(routedValue("income.monthly", "دخله حوالي 12 الف")?.value).toBe(12000);
    expect(routedValue("income.monthly", "دخله كويس")).toBeNull();
  });

  it("is null for a slot that is not routed", () => {
    expect(routedValue("housing.rent", "بيدفع إيجار 4000")).toBeNull();
  });
});

describe("compareWithProfile", () => {
  const payday = PROFILE_ROUTES["income.payday"];

  it("says the profile is empty when it has no value", () => {
    expect(compareWithProfile(profile(), payday, 25, NOW)).toBe("empty");
  });

  it("says same when it already holds the value", () => {
    const filled = applyOnboardingAnswer(profile(), "salary_day", 25, false, new Date("2026-11-01T00:00:00Z"));
    expect(compareWithProfile(filled, payday, 25, NOW)).toBe("same");
  });

  it("lets the newer statement win by time", () => {
    const filled = applyOnboardingAnswer(profile(), "salary_day", 1, false, new Date("2026-11-01T00:00:00Z"));
    expect(compareWithProfile(filled, payday, 25, NOW)).toBe("memory_newer");
    expect(compareWithProfile(filled, payday, 25, new Date("2026-10-01T00:00:00Z"))).toBe("profile_newer");
  });

  it("reports a conflict when the profile cannot say when", () => {
    const filled = profile();
    filled.financialInfo.salaryDay = 1;
    expect(compareWithProfile(filled, payday, 25, NOW)).toBe("unknown");
  });
});
