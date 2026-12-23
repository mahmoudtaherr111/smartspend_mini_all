import { describe, expect, it } from "vitest";
import { context, entry, rich, RICH_ENTRIES } from "./test-kit";
import { emptyStarterContext } from "./context";
import { markStarterUsed, pickStarters, startersUsedToday } from "./pick";

const ids = (ctx: Parameters<typeof pickStarters>[0], usedToday: string[] = []) =>
  pickStarters(ctx, "ar", { usedToday }).map((item) => item.id);

const few = [entry("food", 100), entry("transport", 50), entry("food", 70)];
const calm = { entries: RICH_ENTRIES, repeated: [] };

describe("the four of the opening", () => {
  it.each([
    ["a new user", context({ entries: [], income: 0 }), ["how_to_record", "what_can_you_do", "start_saving", "gold_dollar"]],
    ["three entries", context({ entries: few, income: 0 }), ["how_to_record", "what_can_you_do", "bank_messages", "start_saving"]],
    ["the first days of a cycle", context({ entries: few, elapsed: 3 }), ["per_day", "split_salary", "how_to_record", "what_can_you_do"]],
    ["the end of a cycle, short", rich({ elapsed: 25, income: 9000 }), ["till_payday", "repeated_charge", "save_amount", "due_soon"]],
    ["a rich account", rich(), ["due_soon", "repeated_charge", "save_amount", "compare"]],
    ["no income", context({ ...calm, income: 0 }), ["month_check", "where_money", "save_amount", "cut_category"]],
    ["no salary day", context({ ...calm, salaryCycle: false }), ["month_check", "where_money", "save_amount", "cut_category"]],
    ["a previous cycle only partly recorded", rich({ firstRecordedDay: "2026-11-22" }), ["due_soon", "repeated_charge", "save_amount", "month_check"]],
    ["a context that could not be read", emptyStarterContext({ userId: 1, userType: "local" }, new Date("2026-12-22T10:00:00Z")), ["how_to_record", "what_can_you_do", "start_saving", "gold_dollar"]],
  ])("%s", (_name, ctx, expected) => {
    expect(ids(ctx)).toEqual(expected);
  });

  it("is the same every time, in both languages, what is shown being what is asked", () => {
    const ctx = rich();
    expect(pickStarters(ctx, "ar", { usedToday: [] })).toEqual(pickStarters(ctx, "ar", { usedToday: [] }));
    const english = pickStarters(ctx, "en", { usedToday: [] });
    expect(english.map((item) => item.id)).toEqual(ids(ctx));
    for (const item of english) {
      expect(item.prompt).toBe(item.label);
      expect(item.label).toMatch(/^[A-Z]/);
    }
  });

  it("gives the place of one used today to another", () => {
    expect(ids(rich(), ["repeated_charge"])).not.toContain("repeated_charge");
    expect(ids(rich(), ["due_soon"])[0]).toBe("month_check");
  });

  it("remembers what was used today", async () => {
    // A person of this run alone: with a real Redis the answer of an earlier run is still there.
    const user = { userId: 1_000_000 + Math.floor(Math.random() * 1_000_000_000), userType: "local" as const };
    expect(await startersUsedToday(user)).toEqual([]);
    await markStarterUsed(user, "compare");
    await markStarterUsed(user, "compare");
    expect(await startersUsedToday(user)).toEqual(["compare"]);
    expect(await startersUsedToday({ ...user, userType: "oauth" })).toEqual([]);
  });
});
