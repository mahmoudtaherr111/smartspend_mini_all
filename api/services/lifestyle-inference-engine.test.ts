import { describe, expect, it } from "vitest";
import { buildBehaviorSnapshot } from "./lifestyle-inference-engine";
import { buildDefaultSmartProfile } from "./user-profile-service";

describe("lifestyle inference engine", () => {
  it("builds monthly behavior snapshot and detects spikes", () => {
    const profile = buildDefaultSmartProfile(
      { id: 1, type: "local" },
      { monthlyIncome: "10000" },
    );
    const snapshot = buildBehaviorSnapshot(
      [
        {
          amount: 10000,
          type: "income",
          category: "salary",
          date: "2026-05-01",
        },
        {
          amount: 200,
          type: "expense",
          category: "food",
          subCategory: "coffee",
          date: "2026-05-02",
        },
        {
          amount: 200,
          type: "expense",
          category: "transport",
          subCategory: "metro",
          date: "2026-05-04",
        },
        {
          amount: 3000,
          type: "expense",
          category: "shopping",
          subCategory: "electronics",
          date: "2026-05-03",
        },
      ],
      [],
      profile,
    );

    expect(snapshot.totalIncome).toBe(10000);
    expect(snapshot.totalExpense).toBe(3400);
    expect(snapshot.topCategories[0].name).toBe("shopping");
    expect(snapshot.behaviorFlags.hasSpikeSpending).toBe(true);
    expect(snapshot.inferredAttributes.financialStability).toBe("watch");
  });
});

describe("the days of a behaviour snapshot", () => {
  it("are Cairo days and weekdays, not UTC ones", () => {
    const snapshot = buildBehaviorSnapshot([
      // 00:30 on Sunday November 1st in Cairo; Saturday October 31st in UTC.
      { amount: 300, type: "expense", category: "food", date: "2026-10-31T22:30:00.000Z" },
      // 23:30 on Saturday October 31st in Cairo.
      { amount: 100, type: "expense", category: "food", date: "2026-10-31T21:30:00.000Z" },
    ]);
    expect(snapshot.spendingByDay).toEqual(
      expect.arrayContaining([
        { date: "2026-11-01", amount: 300 },
        { date: "2026-10-31", amount: 100 },
      ]),
    );
    expect(snapshot.spendingByWeekday).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ weekday: "0", amount: 300 }),
        expect.objectContaining({ weekday: "6", amount: 100 }),
      ]),
    );
  });

  it("excludes non-spending movements, business rows, and unconfirmed rows from totals", () => {
    const snapshot = buildBehaviorSnapshot(
      [
        { amount: 15000, type: "income", category: "مرتب", date: "2026-11-01" },
        { amount: 3000, type: "expense", category: "أكل وشرب", date: "2026-11-02" },
        // Excluded cashflow-v1 movements stored as type "expense"
        {
          amount: 11000,
          type: "expense",
          category: "تحويل",
          date: "2026-11-03",
          parsedMetadata: { financial: { version: 1, kind: "own_transfer", movement: "out", excluded: true } },
        },
        {
          amount: 2000,
          type: "expense",
          category: "تحويل",
          date: "2026-11-04",
          parsedMetadata: { financial: { version: 1, kind: "cash_transfer", movement: "out", excluded: true } },
        },
        {
          amount: 5000,
          type: "expense",
          category: "فواتير",
          date: "2026-11-05",
          parsedMetadata: { financial: { version: 1, kind: "card_payment", movement: "out", excluded: true } },
        },
        {
          amount: 10000,
          type: "expense",
          category: "استثمار",
          date: "2026-11-06",
          parsedMetadata: { financial: { version: 1, kind: "investment", movement: "out", excluded: true } },
        },
        // Business and pending rows
        { amount: 4000, type: "expense", category: "تسوق", date: "2026-11-07", businessId: 42 },
        { amount: 1000, type: "income", category: "مبيعات", date: "2026-11-07", businessId: 42 },
        { amount: 500, type: "expense", category: "أكل وشرب", date: "2026-11-08", status: "pending" },
      ],
      [],
    );

    expect(snapshot.totalExpense).toBe(3000);
    expect(snapshot.totalIncome).toBe(15000);
    expect(snapshot.netFlow).toBe(12000);
    expect(snapshot.topCategories.map((c) => c.name)).toEqual(["أكل وشرب"]);
  });

  it("omits month-over-month change when the previous period is partial", () => {
    const snapshot = buildBehaviorSnapshot(
      [{ amount: 3000, type: "expense", category: "أكل وشرب", date: "2026-11-10" }],
      [{ amount: 600, type: "expense", category: "أكل وشرب", date: "2026-10-28" }],
      undefined,
      { comparePrevious: false },
    );

    expect(snapshot.inferredAttributes.monthOverMonthChange).toBeNull();
    expect(snapshot.behaviorFlags.monthOverMonthChange).toBeNull();
  });
});
