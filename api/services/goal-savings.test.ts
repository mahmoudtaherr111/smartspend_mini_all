import { describe, expect, it } from "vitest";
import { goalFigures } from "./goal-savings";

const goal = (targetAmount: string | null, due: string | null) => ({ targetAmount, targetDate: due ? new Date(`${due}T12:00:00Z`) : null });

describe("what is left of a saving goal", () => {
  it("spreads what remains over the months to its date", () => {
    expect(goalFigures(goal("40000.00", "2027-10-24"), 4000, "2026-12-24")).toEqual({ savedAmount: 4000, remainingAmount: 36000, monthlyNeeded: 3600 });
    // A day past the month boundary is a month more to save in.
    expect(goalFigures(goal("1000", "2027-02-25"), 0, "2026-12-24").monthlyNeeded).toBe(334);
    expect(goalFigures(goal("1000", "2026-12-30"), 0, "2026-12-24").monthlyNeeded).toBe(1000);
  });

  it("asks for nothing without a date ahead, without a target, or once it is reached", () => {
    expect(goalFigures(goal("1000", null), 100, "2026-12-24")).toEqual({ savedAmount: 100, remainingAmount: 900, monthlyNeeded: null });
    expect(goalFigures(goal("1000", "2026-01-01"), 100, "2026-12-24").monthlyNeeded).toBeNull();
    expect(goalFigures(goal(null, "2027-01-01"), 100, "2026-12-24").remainingAmount).toBeNull();
    expect(goalFigures(goal("1000", "2027-06-01"), 1200, "2026-12-24")).toMatchObject({ remainingAmount: 0, monthlyNeeded: null });
  });
});
