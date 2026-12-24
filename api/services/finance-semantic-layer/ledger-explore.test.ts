import { describe, expect, it } from "vitest";

import { exploreRows, type ExploreQuery } from "./ledger-explore";
import type { ExpenseRow } from "./resolvers";

let next = 0;
function row(amount: number, at: string, description: string, over: Partial<ExpenseRow> = {}): ExpenseRow {
  next += 1;
  return {
    id: next,
    type: "expense",
    amount: amount.toFixed(2),
    category: "أكل وشرب",
    subCategory: null,
    purposeCategoryId: null,
    purposeSubId: null,
    purposeVersion: null,
    description,
    rawText: null,
    placeHint: null,
    paymentMethod: null,
    contactId: null,
    movementKind: null, movement: null,
    date: new Date(at),
    ...over,
  };
}

const rows = [
  row(3162, "2026-12-17T10:00:00Z", "South Cairo Electricity", { category: "فواتير" }),
  row(2396.8, "2026-12-17T12:00:00Z", "روح الشام"),
  row(1600, "2026-12-22T09:00:00Z", "لحمة"),
  // 23:30 UTC on Thursday the 17th is Friday the 18th in Cairo.
  row(200, "2026-12-17T23:30:00Z", "طلبات", { placeHint: "طلبات" }),
  row(100, "2026-12-11T10:00:00Z", "طلبات", { placeHint: "طلبات" }),
  row(-60, "2026-12-19T10:00:00Z", "طلبات", { placeHint: "طلبات" }),
  row(700, "2026-12-16T10:00:00Z", "شراء · ANTHROPIC* CLAUDE SUB · CIB", { category: "اشتراكات" }),
  row(1300, "2026-11-25T10:00:00Z", "اشتراك كلود", { category: "اشتراكات" }),
  row(10_000, "2026-12-11T10:00:00Z", "المرتب", { type: "income", category: "مرتب" }),
];

const ask = (query: Partial<ExploreQuery>) =>
  exploreRows(rows, { measure: "list", kind: "expense", from: "2026-11-22", to: "2026-12-22", limit: 5, ...query });

describe("exploreRows", () => {
  it("lists the newest first, and the largest and smallest without the refund", () => {
    expect(ask({ limit: 2 }).entries.map((entry) => entry.amount)).toEqual([1600, 60]);
    const largest = ask({ measure: "largest", limit: 3 });
    expect(largest.entries.map((entry) => entry.amount)).toEqual([3162, 2396.8, 1600]);
    expect(largest.entries[0]).toMatchObject({ label: "South Cairo Electricity", day: "2026-12-17", category: "فواتير", refund: false });
    expect(ask({ measure: "smallest", limit: 2 }).entries.map((entry) => entry.amount)).toEqual([100, 200]);
  });

  it("takes a refund off the sum and never counts it", () => {
    const orders = ask({ measure: "average", search: "طلبات" });
    expect(orders).toMatchObject({ matched: 3, count: 2, sum: 240, average: 150 });
    expect(orders.entries.find((entry) => entry.refund)).toMatchObject({ label: "مرتجع · طلبات", amount: 60 });
  });

  it("sums and counts all time, and averages a day over the days of the question", () => {
    const claude = ask({ measure: "sum", search: "claude", brandNames: (item) => String(item.description).includes("كلود") });
    expect(claude).toMatchObject({ sum: 2000, count: 2 });
    // A bank message's line is named by the shop alone.
    expect(claude.entries[0].label).toBe("ANTHROPIC* CLAUDE SUB");
    expect(ask({ measure: "sum", search: "طلبات", from: "2026-12-11", to: "2026-12-31", daysTo: "2026-12-22" }).perDay).toBe(20);
  });

  it("reads weekdays as Cairo days", () => {
    const fridays = ask({ measure: "count", weekdays: ["fri"] });
    expect(fridays).toMatchObject({ count: 2, sum: 300 });
    // Five Fridays from 22 November to 22 December: 27/11, 4, 11 and 18/12 are four.
    expect(fridays.perDay).toBe(75);
    expect(ask({ weekdays: ["thu"] }).entries.map((entry) => entry.amount)).toEqual([2396.8, 3162]);
  });

  it("filters by an amount range, by category and by category with words", () => {
    expect(ask({ minAmount: 1000, maxAmount: 2500 }).entries.map((entry) => entry.amount)).toEqual([1600, 2396.8, 1300]);
    expect(ask({ category: "الأكل" })).toMatchObject({ count: 4, sum: 4236.8 });
    expect(ask({ category: "الأكل", search: "لحمة" })).toMatchObject({ count: 1, sum: 1600 });
  });

  it("searches a shop sent as a category, and reads a category's name sent as words", () => {
    expect(ask({ category: "طلبات" })).toMatchObject({ count: 2, sum: 240 });
    expect(ask({ search: "اكل والشرب" })).toMatchObject({ count: 4, sum: 4236.8 });
  });

  it("groups with a sum and a count each, sorted by the measure", () => {
    const byCategory = ask({ measure: "sum", groupBy: "category" });
    expect(byCategory.groups.map((group) => [group.label, group.sum, group.count])).toEqual([
      ["أكل وشرب", 4236.8, 4],
      ["فواتير", 3162, 1],
      ["اشتراكات", 2000, 2],
    ]);
    expect(ask({ measure: "count", groupBy: "merchant", limit: 1 }).groups).toEqual([{ label: "طلبات", sum: 240, count: 2, average: 150 }]);
    expect(ask({ measure: "sum", groupBy: "weekday", limit: 1 }).groups[0]).toMatchObject({ label: "الخميس", sum: 5558.8 });
  });

  it("orders days, weeks and months by time and keeps the highest among those shown", () => {
    const byDay = ask({ measure: "largest", groupBy: "day", limit: 3 });
    expect(byDay.groups.map((group) => group.label)).toEqual(["17 ديسمبر", "19 ديسمبر", "22 ديسمبر"]);
    expect(byDay.peak).toMatchObject({ label: "17 ديسمبر", sum: 5558.8 });
    expect(ask({ groupBy: "month" }).groups.map((group) => [group.label, group.sum])).toEqual([
      ["نوفمبر 2026", 1300],
      ["ديسمبر 2026", 8098.8],
    ]);
    expect(ask({ groupBy: "week" }).groups.at(-1)?.label).toBe("أسبوع 21 ديسمبر");
  });

  it("reads income apart, and totals all kinds kind by kind", () => {
    expect(ask({ measure: "sum", kind: "income" })).toMatchObject({ sum: 10_000, count: 1 });
    expect(ask({ measure: "sum", kind: "all" }).groups.map((group) => [group.label, group.sum])).toEqual([
      ["دخل", 10_000],
      ["مصروف", 9398.8],
    ]);
  });

  it("matches nothing when nothing is recorded", () => {
    expect(ask({ search: "كارفور" })).toMatchObject({ matched: 0, count: 0, sum: 0, average: 0, entries: [], groups: [] });
  });
});
