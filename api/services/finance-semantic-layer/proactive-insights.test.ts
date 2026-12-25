import { describe, expect, it } from "vitest";
import { buildProactiveInsights } from "./proactive-insights";

const month = (key: string, totalIncome: number, totalExpense: number, salaryIn = true) => ({ month: key, totalIncome, totalExpense, salaryIn });
const ids = (...args: Parameters<typeof buildProactiveInsights>) => buildProactiveInsights(...args).map((item) => item.id);

describe("proactive insights", () => {
  it("says a rise and a high share of the income", () => {
    const insights = buildProactiveInsights(month("2026-06", 10_000, 9_000), month("2026-05", 10_000, 6_000), null);
    expect(insights.map((item) => item.id)).toEqual(["expense_spike", "income_burn_rate"]);
    expect(insights[0].artifact.type).toBe("text_block");
    expect(insights[0].facts.map((fact) => fact.value)).toEqual([9_000, 6_000, 50]);
  });

  it("says a fall and what was left", () => {
    expect(ids(month("2026-06", 10_000, 5_000), month("2026-05", 10_000, 7_000), null)).toEqual(["expense_improved", "positive_net_flow"]);
  });

  it("compares with nothing when the month before was not recorded whole", () => {
    expect(ids(month("2026-06", 0, 9_000), null, null)).toEqual([]);
  });

  it("does not take a gift for the month's income", () => {
    expect(ids(month("2026-06", 200, 4_000, false), null, 15_000)).toEqual([]);
    expect(ids(month("2026-06", 200, 4_000, false), null, null)).toEqual([]);
    expect(ids(month("2026-06", 5_500, 5_600, false), null, 10_000)).toEqual([]);
  });
});
