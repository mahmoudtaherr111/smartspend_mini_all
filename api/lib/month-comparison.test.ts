import { describe, expect, it } from "vitest";
import { compareWithMonthBefore } from "./month-comparison";

const month = (prefix: string, days: number, expense: number) =>
  Array.from({ length: days }, (_, i) => ({ day: `${prefix}-${String(i + 1).padStart(2, "0")}`, expense }));

const december = { startDay: "2026-12-01", endDay: "2026-12-31" };
const november = { startDay: "2026-11-01", endDay: "2026-11-30" };
const at = (today: string) =>
  compareWithMonthBefore({
    today,
    period: december,
    before: november,
    currentDays: month("2026-12", 31, 90),
    beforeDays: month("2026-11", 30, 100),
  });

describe("the month so far against the same days of the month before", () => {
  it.each([1, 8, 22, 25])("on day %i compares that many days of both", (day) => {
    expect(at(`2026-12-${String(day).padStart(2, "0")}`)).toEqual({ days: day, current: 90 * day, previous: 100 * day, changePercent: -10 });
  });

  it("on day 31 ends the shorter month before at its last day", () => {
    expect(at("2026-12-31")).toMatchObject({ days: 31, current: 2790, previous: 3000 });
  });

  it("compares a finished month as a whole", () => {
    expect(at("2027-01-05")).toMatchObject({ days: null, current: 2790, previous: 3000, changePercent: -7 });
  });

  it("keeps the figures when the month before spent only after the days compared", () => {
    expect(
      compareWithMonthBefore({ today: "2026-12-10", period: december, before: november, currentDays: month("2026-12", 10, 5), beforeDays: [{ day: "2026-11-28", expense: 6000 }] }),
    ).toEqual({ days: 10, current: 50, previous: 0, changePercent: null });
  });

  it("has nothing to say without spending in the month before", () => {
    expect(
      compareWithMonthBefore({ today: "2026-12-10", period: december, before: november, currentDays: month("2026-12", 10, 5), beforeDays: [] })
        .changePercent,
    ).toBeNull();
  });
});
