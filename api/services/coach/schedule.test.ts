import { describe, expect, it } from "vitest";
import { cashPosition, dueDays, isCalendarDay, nextPayday, occurrenceOn, occurrences, planRepriceOverrides, wholeSchedule, type ScheduleRow } from "./schedule";

const row = (over: Partial<ScheduleRow>): ScheduleRow => ({
  id: 1, kind: "rent", direction: "out", title: "إيجار", amount: "4000.00", recurrence: "monthly",
  startDay: "2026-01-31", endDay: null, certainty: "confirmed", status: "active", ...over,
});

describe("dueDays", () => {
  it("rejects impossible days and legacy malformed anchors without normalizing them to another month", () => {
    expect(isCalendarDay("2028-02-29")).toBe(true);
    for (const bad of ["2026-02-29", "2026-02-30", "2026-13-01", "2026-00-01", "bad", "2026-1-01"]) {
      expect(isCalendarDay(bad)).toBe(false);
      expect(dueDays(row({ startDay: bad }), "2026-01-01", "2026-12-31")).toEqual([]);
    }
  });
  it("puts a monthly 31st on the last day of short months and back on the 31st after", () => {
    expect(dueDays(row({}), "2026-01-01", "2026-05-31")).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"]);
    expect(dueDays(row({ startDay: "2027-12-31" }), "2028-02-01", "2028-02-29")).toEqual(["2028-02-29"]);
  });

  it("keeps a yearly 29 February on the 28th in other years", () => {
    expect(dueDays(row({ recurrence: "yearly", startDay: "2024-02-29" }), "2024-01-01", "2028-12-31"))
      .toEqual(["2024-02-29", "2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29"]);
  });

  it("steps weekly from the start, once only on its day, and stops at the end day", () => {
    expect(dueDays(row({ recurrence: "weekly", startDay: "2026-09-03" }), "2026-09-10", "2026-09-30")).toEqual(["2026-09-10", "2026-09-17", "2026-09-24"]);
    expect(dueDays(row({ recurrence: "once", startDay: "2026-10-05" }), "2026-09-01", "2026-10-31")).toEqual(["2026-10-05"]);
    expect(dueDays(row({ recurrence: "monthly", startDay: "2026-09-05", endDay: "2026-11-05" }), "2026-09-01", "2027-12-31"))
      .toEqual(["2026-09-05", "2026-10-05", "2026-11-05"]);
  });

  it("has no dates for a schedule whose date is unknown, and none before it starts", () => {
    expect(dueDays(row({ startDay: null }), "2026-01-01", "2026-12-31")).toEqual([]);
    expect(dueDays(row({ startDay: "2026-09-10" }), "2026-08-01", "2026-09-09")).toEqual([]);
  });
});

describe("occurrences", () => {
  it("says paid, partly paid, due and overdue from what was paid toward each date", () => {
    const rows = [row({ id: 1, startDay: "2026-08-01" }), row({ id: 2, title: "قسط", amount: "800.00", startDay: "2026-08-20" })];
    const list = occurrences(rows, [
      { cashflowId: 1, dueDay: "2026-09-01", amount: "4000.00", expenseId: 11 },
      { cashflowId: 2, dueDay: "2026-09-20", amount: "300.00", expenseId: 12 },
    ], "2026-09-01", "2026-10-31", "2026-09-25");
    expect(list.map((o) => [o.cashflowId, o.dueDay, o.status, o.remaining])).toEqual([
      [1, "2026-09-01", "paid", 0],
      [2, "2026-09-20", "partial", 500],
      [1, "2026-10-01", "due", 4000],
      [2, "2026-10-20", "due", 800],
    ]);
    const late = occurrences(rows, [], "2026-09-01", "2026-09-30", "2026-09-25");
    expect(late.map((o) => o.status)).toEqual(["overdue", "overdue"]);
  });

  it("counts two payments toward one date together, without floating-point pennies", () => {
    const list = occurrences([row({ amount: "0.30", startDay: "2026-09-01" })], [
      { cashflowId: 1, dueDay: "2026-09-01", amount: "0.10", expenseId: 1 },
      { cashflowId: 1, dueDay: "2026-09-01", amount: "0.20", expenseId: 2 },
    ], "2026-09-01", "2026-09-01", "2026-09-02");
    expect(list[0]).toMatchObject({ paid: 0.3, remaining: 0, status: "paid" });
  });

  it("takes any payment toward an unknown amount as paying it", () => {
    const list = occurrences([row({ amount: null, startDay: "2026-09-01" })], [
      { cashflowId: 1, dueDay: "2026-09-01", amount: "120.00", expenseId: null },
    ], "2026-09-01", "2026-09-30", "2026-09-10");
    expect(list[0]).toMatchObject({ amount: null, remaining: null, status: "paid" });
  });
});

describe("nextPayday", () => {
  it("is this month's salary day while it is ahead, else next month's, on the last day of a short month", () => {
    expect(nextPayday("2026-09-10", 25)).toBe("2026-09-25");
    expect(nextPayday("2026-09-25", 25)).toBe("2026-10-25");
    expect(nextPayday("2026-01-31", 30)).toBe("2026-02-28");
    expect(nextPayday("2026-12-28", 27)).toBe("2027-01-27");
    expect(nextPayday("2026-09-10", null)).toBeNull();
  });
});

describe("cashPosition", () => {
  const rows = [
    // Added on 1 September with start days in August: August's dates were never tracked.
    row({ id: 1, title: "إيجار", amount: "4000.00", startDay: "2026-08-01", trackedFrom: "2026-09-01" }),
    row({ id: 2, kind: "subscription", title: "نت", amount: "350.00", startDay: "2026-08-20", trackedFrom: "2026-09-01" }),
    row({ id: 3, kind: "school", title: "مدرسة", amount: null, startDay: "2026-09-22" }),
    row({ id: 4, kind: "freelance", direction: "in", title: "شغل حر", amount: "3000.00", startDay: "2026-09-21", recurrence: "once", certainty: "estimated" }),
    row({ id: 5, kind: "debt", direction: "in", title: "أحمد يرجع السلفة", amount: "1500.00", startDay: "2026-09-20", recurrence: "once" }),
    row({ id: 6, kind: "bill", title: "كهربا", amount: "400.00", startDay: null }),
  ];

  it("subtracts only what is due and unpaid before payday; lists unknowns; keeps expected income apart", () => {
    const position = cashPosition({
      today: "2026-09-15",
      salaryDay: 25,
      wallets: [
        { balance: "1800.00", observedAt: new Date("2026-09-10T09:00:00Z"), given: true },
        { balance: "6500.00", observedAt: null, given: true },
      ],
      rows,
      // The rent was already paid this month: it must not come off twice.
      settlements: [{ cashflowId: 1, dueDay: "2026-09-01", amount: "4000.00", expenseId: 9 }],
      });
    expect(position).toMatchObject({
      until: "2026-09-25",
      untilIsPayday: true,
      days: 10,
      wallets: { total: 8300, count: 2, oldestObservedDay: "2026-09-10", unknownAge: 1 },
      // The internet bill of 20 September; the rent of 1 October is after payday.
      duesKnown: 350,
      incomeConfirmed: 1500,
      incomeEstimated: 3000,
      freeBeforeIncome: 7950,
      freeWithConfirmedIncome: 9450,
    });
    expect(position.duesUnknownAmount.map((o) => o.title)).toEqual(["مدرسة"]);
    expect(position.undated).toEqual([{ title: "كهربا", amount: 400, direction: "out" }]);
  });

  it("never makes a debt of a due date from before the schedule was added: the recent one is unconfirmed", () => {
    const list = occurrences([row({ startDay: "2026-07-01", trackedFrom: "2026-09-12" })], [], "2026-07-01", "2026-10-31", "2026-09-15");
    expect(list.map((o) => [o.dueDay, o.status])).toEqual([["2026-09-01", "unconfirmed"], ["2026-10-01", "due"]]);
    const position = cashPosition({
      today: "2026-09-15", salaryDay: 25, wallets: [], rows: [row({ startDay: "2026-07-01", trackedFrom: "2026-09-12" })], settlements: [],
    });
    expect(position).toMatchObject({ duesKnown: 0, duesUnconfirmed: [{ dueDay: "2026-09-01" }] });
  });

  it("carries an overdue payment into what is owed, and ends at the next month without a payday", () => {
    const position = cashPosition({
      today: "2026-09-15", salaryDay: null, wallets: [], rows: [row({ id: 1, startDay: "2026-09-05" })], settlements: [],
    });
    expect(position).toMatchObject({ until: "2026-10-01", untilIsPayday: false, duesKnown: 4000, wallets: { count: 0, known: 0 }, freeBeforeIncome: null });
  });
});

describe("shapes (docs/decisions/0051-commitments-ecosystem.md)", () => {
  it("stops a fixed installment plan after its installments, numbering them from those paid before", () => {
    const plan = row({ shape: "fixed", amount: "1500.00", startDay: "2026-11-05", occurrenceCount: 12, paidBeforeCount: 9 });
    expect(dueDays(plan, "2026-01-01", "2027-12-31")).toEqual(["2026-11-05", "2026-12-05", "2027-01-05"]);
    const list = occurrences([plan], [], "2026-01-01", "2027-12-31", "2026-11-01");
    expect(list.map((o) => [o.number, o.total])).toEqual([[10, 12], [11, 12], [12, 12]]);
    expect(dueDays(row({ shape: "fixed", startDay: "2026-11-05", occurrenceCount: 12, paidBeforeCount: 12 }), "2026-01-01", "2027-12-31")).toEqual([]);
  });

  it("steps every few months for a quarterly plan and keeps counting across a window", () => {
    const quarterly = row({ shape: "fixed", startDay: "2026-01-15", intervalCount: 3, occurrenceCount: 4 });
    expect(dueDays(quarterly, "2026-01-01", "2027-12-31")).toEqual(["2026-01-15", "2026-04-15", "2026-07-15", "2026-10-15"]);
    expect(dueDays(row({ startDay: "2026-01-15", intervalCount: 3 }), "2026-06-01", "2026-12-31")).toEqual(["2026-07-15", "2026-10-15"]);
  });

  it("uses a schedule's own dates and amounts, with their labels and numbers", () => {
    const school = row({
      shape: "schedule", startDay: null, amount: null,
      items: [
        { dueDay: "2026-09-01", amount: "5000.00", label: "القسط الأول" },
        { dueDay: "2027-01-15", amount: "4000.00", label: "القسط التاني" },
        { dueDay: "2026-10-01", amount: "1200.00", label: "الباص" },
      ],
    });
    const list = occurrences([school], [{ cashflowId: 1, dueDay: "2026-09-01", amount: "5000.00", expenseId: 9 }], "2026-08-01", "2027-06-30", "2026-10-05");
    expect(list.map((o) => [o.dueDay, o.amount, o.status, o.label, o.number, o.total])).toEqual([
      ["2026-09-01", 5000, "paid", "القسط الأول", 1, 3],
      ["2026-10-01", 1200, "overdue", "الباص", 2, 3],
      ["2027-01-15", 4000, "due", "القسط التاني", 3, 3],
    ]);
  });

  it("applies a skip, a move and another amount to one date, keyed by the computed date", () => {
    const rent = row({ startDay: "2026-09-01", amount: "4000.00", overrides: [
      { dueDay: "2026-10-01", action: "skip" },
      { dueDay: "2026-11-01", action: "move", newDay: "2026-11-10" },
      { dueDay: "2026-12-01", action: "amount", amount: "4500.00" },
    ] });
    const list = occurrences([rent], [], "2026-10-01", "2026-12-31", "2026-11-05");
    expect(list.map((o) => [o.dueDay, o.effectiveDay, o.status, o.amount])).toEqual([
      ["2026-10-01", "2026-10-01", "skipped", 4000],
      ["2026-11-01", "2026-11-10", "due", 4000],
      ["2026-12-01", "2026-12-01", "due", 4500],
    ]);
    // A date moved into the window from before it still shows.
    expect(occurrences([rent], [], "2026-11-05", "2026-11-30", "2026-11-05").map((o) => o.effectiveDay)).toEqual(["2026-11-10"]);
  });

  it("keeps a debt with no date open until paid, never overdue, and out of what is due before payday", () => {
    const debt = row({ shape: "balance", kind: "debt", startDay: null, amount: null, totalAmount: "1000.00", trackedFrom: "2026-09-01" });
    const list = occurrences([debt], [{ cashflowId: 1, dueDay: "2026-09-01", amount: "400.00", expenseId: 3 }], "2026-01-01", "2026-12-31", "2026-11-01");
    expect(list.map((o) => [o.status, o.remaining, o.undated])).toEqual([["partial", 600, true]]);
    const position = cashPosition({ today: "2026-11-01", salaryDay: 25, wallets: [], rows: [debt], settlements: [], overdueLookbackDays: 400 });
    expect(position.duesKnown).toBe(0);
  });

  it("stops a gam3eya after its months and estimates a varying bill from recent payments", () => {
    expect(dueDays(row({ shape: "gam3eya", startDay: "2026-01-10", occurrenceCount: 3 }), "2026-01-01", "2026-12-31"))
      .toEqual(["2026-01-10", "2026-02-10", "2026-03-10"]);
    const bill = row({ kind: "bill", amount: null, amountVaries: true, estimatedAmount: 420, startDay: "2026-10-05" });
    const [first] = occurrences([bill], [], "2026-10-01", "2026-10-31", "2026-10-01");
    expect([first.amount, first.estimated]).toEqual([420, true]);
  });

  it("subtracts the latest date nobody marked and every date said to be unpaid, and lists the older ones apart", () => {
    const rent = row({ startDay: "2026-01-01", amount: "1000.00", overrides: [{ dueDay: "2026-10-01", action: "skip" }] });
    const salary = row({ id: 2, kind: "salary", direction: "in", title: "المرتب", amount: "9000.00", startDay: "2026-01-25" });
    const ask = (over: object = {}) => cashPosition({ today: "2026-10-20", salaryDay: 25, wallets: [{ balance: "5000.00", observedAt: null, given: true }], rows: [rent], settlements: [], ...over });
    // 45 days back holds the skipped October only.
    expect(ask()).toMatchObject({ duesKnown: 0, unmarked: [] });
    const long = ask({ overdueLookbackDays: 400 });
    expect(long).toMatchObject({ duesKnown: 1000, freeBeforeIncome: 4000 });
    expect(long.unmarked.map((o) => o.dueDay)).toEqual(["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01", "2026-06-01", "2026-07-01", "2026-08-01"]);
    expect(long.occurrences.map((o) => o.dueDay)).toEqual(["2026-09-01"]);
    const said = ask({ overdueLookbackDays: 400, saidUnpaid: new Set(["1:2026-03-01"]) });
    expect([said.duesKnown, said.unmarked.length]).toEqual([2000, 7]);
    // A month partly paid is known to be owed; a salary nobody marked is not a year of salaries to come.
    const partly = ask({ overdueLookbackDays: 400, rows: [rent, salary], settlements: [{ cashflowId: 1, dueDay: "2026-02-01", amount: "400.00", expenseId: 5 }] });
    expect([partly.duesKnown, partly.incomeConfirmed]).toEqual([1600, 9000]);
  });

  it("leaves an old unmarked date alone once a later one was paid, and keeps one the person said is owed", () => {
    const rent = row({ startDay: "2026-06-01", amount: "1000.00" });
    const paid = ["2026-08-01", "2026-09-01", "2026-10-01"].map((dueDay) => ({ cashflowId: 1, dueDay, amount: "1000.00", expenseId: 5 }));
    const ask = (over: object = {}) => cashPosition({ today: "2026-10-20", salaryDay: 25, wallets: [], rows: [rent], settlements: paid, overdueLookbackDays: 400, ...over });
    expect(ask()).toMatchObject({ duesKnown: 0, unmarked: [{ dueDay: "2026-06-01" }, { dueDay: "2026-07-01" }] });
    expect(ask({ saidUnpaid: new Set(["1:2026-07-01"]) })).toMatchObject({ duesKnown: 1000, unmarked: [{ dueDay: "2026-06-01" }] });
    // Paid up to September: October is the latest and still counted.
    expect(ask({ settlements: paid.slice(0, 2) })).toMatchObject({ duesKnown: 1000, occurrences: [{ dueDay: "2026-10-01" }] });
  });

  it("does not know what is free while no wallet has a balance anybody gave", () => {
    const ask = (wallets: Array<{ balance: string | null; observedAt: Date | null; given: boolean }>) => cashPosition({ today: "2026-10-20", salaryDay: 25, wallets, rows: [row({ startDay: "2026-10-21" })], settlements: [] });
    for (const wallets of [[], [{ balance: null, observedAt: null, given: true }], [{ balance: "2000.00", observedAt: new Date("2026-10-20T08:00:00Z"), given: false }]]) {
      expect(ask(wallets)).toMatchObject({ duesKnown: 4000, freeBeforeIncome: null, freeWithConfirmedIncome: null });
    }
    // An empty wallet somebody counted is known to be empty.
    expect(ask([{ balance: "0.00", observedAt: new Date("2026-10-20T08:00:00Z"), given: true }]).freeBeforeIncome).toBe(-4000);
  });

  it("counts no date of a stopped rent as late since it stopped, and keeps an installment owed", () => {
    const stopped = { status: "paused", stoppedOn: "2026-09-10", startDay: "2026-08-01" };
    const status = (over: Partial<ScheduleRow>) => wholeSchedule(row({ ...stopped, ...over }), [], "2026-11-15").filter((o) => o.dueDay < "2026-11-15").map((o) => o.status);
    expect(status({})).toEqual(["overdue", "overdue", "skipped", "skipped"]);
    expect(status({ shape: "fixed", occurrenceCount: 12 })).toEqual(["overdue", "overdue", "overdue", "overdue"]);
  });
});

describe("planRepriceOverrides", () => {
  it("never pins unpaid dates (overdue, today or future) when lowering or raising a repeating commitment price", () => {
    const plan = planRepriceOverrides({
      oldAmount: "1100.00",
      newAmount: "700.00",
      today: "2026-12-16",
      settledDays: new Set(),
      existingOverrides: [],
    });
    expect(plan.pinDays).toEqual([]);
    expect(plan.clearOverrideIds).toEqual([]);
    expect([...plan.pinnedSettledDays]).toEqual([]);
  });

  it("pins only settled dates (past, today or paid early) to the old price and skips dates already overridden", () => {
    const plan = planRepriceOverrides({
      oldAmount: "1100.00",
      newAmount: "700.00",
      today: "2026-12-16",
      settledDays: new Set(["2026-10-16", "2026-11-16", "2026-12-16", "2027-01-16"]),
      existingOverrides: [
        { id: 1, dueDay: "2026-10-16", action: "amount" },
        { id: 2, dueDay: "2026-11-16", action: "move" },
      ],
    });
    expect(plan.pinDays).toEqual(["2026-12-16", "2027-01-16"]);
    // A `move` override does not pin the amount, so it is not marked as amount-pinned.
    expect([...plan.pinnedSettledDays].sort()).toEqual(["2026-10-16", "2026-12-16", "2027-01-16"]);
    expect(plan.clearOverrideIds).toEqual([]);
  });

  it("clears stale unpaid amount overrides up to today while keeping future one-time overrides and paid pins", () => {
    const plan = planRepriceOverrides({
      oldAmount: "700.00",
      newAmount: "700.00",
      today: "2026-12-16",
      settledDays: new Set(["2026-11-16"]),
      existingOverrides: [
        { id: 10, dueDay: "2026-11-16", action: "amount" },
        { id: 11, dueDay: "2026-12-16", action: "amount" },
        { id: 12, dueDay: "2026-12-10", action: "move" },
        { id: 13, dueDay: "2027-01-16", action: "amount" },
      ],
    });
    expect(plan.pinDays).toEqual([]);
    expect([...plan.pinnedSettledDays]).toEqual(["2026-11-16"]);
    expect(plan.clearOverrideIds).toEqual([11]);
  });
});

describe("every date of a commitment", () => {
  const plan = row({ shape: "fixed", kind: "property", startDay: "2024-01-10", amount: "10000.00", occurrenceCount: 96, trackedFrom: "2026-09-01" });

  it("lists a counted plan from its first installment to its last, however far either is", () => {
    const list = wholeSchedule(plan, [{ cashflowId: 1, dueDay: "2024-01-10", amount: "10000.00", expenseId: null }], "2026-12-22");
    expect([list.length, list[0].status, list[1].status, list.at(-1)!.dueDay]).toEqual([96, "paid", "overdue", "2031-12-10"]);
  });

  it("owes the past dates of a debt, a fee and a gam3eya, and not those of a rent", () => {
    const late = { startDay: "2026-08-10", trackedFrom: "2026-12-22" };
    const overdue = (over: Partial<ScheduleRow>) => wholeSchedule(row({ ...late, ...over }), [], "2026-12-22").filter((o) => o.status === "overdue").length;
    expect(overdue({ shape: "balance", kind: "debt", amount: "1000.00", totalAmount: "6000.00", occurrenceCount: 6 })).toBe(5);
    expect(overdue({ shape: "gam3eya", kind: "gam3eya", occurrenceCount: 10 })).toBe(5);
    expect(overdue({ shape: "recurring", kind: "gam3eya", parentId: 9, recurrence: "once", direction: "in" })).toBe(1);
    expect(overdue({ shape: "recurring", kind: "other", recurrence: "once" })).toBe(1);
    expect(overdue({ shape: "recurring" })).toBe(0);
  });

  it("shows an open-ended commitment as far ahead as asked, and always to its last payment and its next open date", () => {
    const today = "2026-12-22";
    const rent = row({ startDay: "2026-01-10", trackedFrom: "2026-01-10" });
    const paidTo = (months: number) => Array.from({ length: months }, (_, i) => ({ cashflowId: 1, dueDay: dueDays(rent, "2026-01-01", "2031-01-01")[i], amount: "4000.00", expenseId: null }));
    const last = (paid: number, ahead?: number) => wholeSchedule(rent, paidTo(paid), today, ahead).at(-1)!;
    expect(last(0).dueDay).toBe("2031-12-10");
    expect(last(0, 60).dueDay).toBe("2027-02-10");
    // Paid to the end of next year: every payment is in the list, and so is the date after them.
    expect(wholeSchedule(rent, paidTo(24), today, 60).filter((o) => o.status === "paid")).toHaveLength(24);
    expect(wholeSchedule(rent, paidTo(24), today, 60).find((o) => o.status === "due")?.dueDay).toBe("2028-01-10");
    // A payment moved beyond them is there too: on the day it was moved to.
    const moved = row({ startDay: "2026-01-10", trackedFrom: "2026-01-10", overrides: [{ dueDay: "2026-12-10", action: "move", newDay: "2027-06-15" }] });
    const list = wholeSchedule(moved, paidTo(12), today, 60);
    expect(list.filter((o) => o.status === "paid")).toHaveLength(12);
    expect(list.reduce((sum, o) => sum + o.paid, 0)).toBe(wholeSchedule(moved, paidTo(12), today).reduce((sum, o) => sum + o.paid, 0));
    const yearly = row({ recurrence: "yearly", startDay: "2024-06-01", trackedFrom: "2024-06-01" });
    const paid = ["2024-06-01", "2025-06-01", "2026-06-01"].map((dueDay) => ({ cashflowId: 1, dueDay, amount: "4000.00", expenseId: null }));
    expect(wholeSchedule(yearly, paid, today, 60).find((o) => o.status === "due")?.dueDay).toBe("2027-06-01");
  });

  it("makes the last installment of a debt what is left of it", () => {
    const debt = row({ shape: "balance", kind: "debt", startDay: "2026-08-10", amount: "1000.00", totalAmount: "5500.00", occurrenceCount: 6 });
    expect(wholeSchedule(debt, [], "2026-08-01").map((o) => o.amount)).toEqual([1000, 1000, 1000, 1000, 1000, 500]);
  });

  it("finds one date by its key after it was moved, or from before a rent was tracked", () => {
    const rent = row({ startDay: "2026-08-01", trackedFrom: "2026-12-22", overrides: [{ dueDay: "2026-12-01", action: "move", newDay: "2026-12-10" }] });
    expect(occurrenceOn(rent, [], "2026-12-01", "2026-12-22")).toMatchObject({ dueDay: "2026-12-01", effectiveDay: "2026-12-10", remaining: 4000 });
    expect(occurrenceOn(rent, [], "2026-08-01", "2026-12-22")).toMatchObject({ remaining: 4000 });
    expect(occurrenceOn(rent, [], "2026-12-10", "2026-12-22")).toBeNull();
  });

  it("says a paid date came to what was paid: a bill's guess gives way, and a late fee is part of the month", () => {
    const paid = (amount: string) => [{ cashflowId: 1, dueDay: "2026-12-01", amount, expenseId: 3 }];
    const bill = row({ kind: "bill", amount: "300.00", amountVaries: true, startDay: "2026-12-01" });
    expect(occurrenceOn(bill, paid("512.00"), "2026-12-01", "2026-12-22")).toMatchObject({ amount: 512, estimated: false, status: "paid" });
    expect(occurrenceOn(bill, paid("210.00"), "2026-12-01", "2026-12-22")).toMatchObject({ amount: 210, status: "paid" });
    expect(occurrenceOn(row({ startDay: "2026-12-01" }), paid("4200.00"), "2026-12-01", "2026-12-22")).toMatchObject({ amount: 4200, remaining: 0 });
    expect(occurrenceOn(row({ startDay: "2026-12-01" }), paid("3000.00"), "2026-12-01", "2026-12-22")).toMatchObject({ amount: 4000, remaining: 1000, status: "partial" });
    // The person said this payment was all of it.
    const whole = paid("3500.00").map((item) => ({ ...item, closesDue: true }));
    expect(occurrenceOn(row({ startDay: "2026-12-01" }), whole, "2026-12-01", "2026-12-22")).toMatchObject({ amount: 3500, remaining: 0, status: "paid" });
  });

  it("keeps paid historical dates before a moved start day and preserves installment counts", () => {
    // Rent moved from the 22nd to the 5th starting January, while December 22 stays settled.
    const movedRent = row({ startDay: "2027-01-05", trackedFrom: "2026-12-01" });
    const paidDec = [{ cashflowId: 1, dueDay: "2026-12-22", amount: "4000.00", expenseId: 10 }];
    const list = occurrences([movedRent], paidDec, "2026-12-01", "2027-02-28", "2026-12-25");
    expect(list.map((o) => [o.dueDay, o.status, o.paid])).toEqual([
      ["2026-12-22", "paid", 4000],
      ["2027-01-05", "due", 0],
      ["2027-02-05", "due", 0],
    ]);
    expect(occurrenceOn(movedRent, paidDec, "2026-12-22", "2026-12-25")).toMatchObject({ status: "paid", paid: 4000 });

    // A 6-installment plan with 2 paid on the 22nd now runs its remaining 4 on the 5th.
    const movedPlan = row({ shape: "fixed", startDay: "2027-01-05", amount: "1000.00", occurrenceCount: 6, paidBeforeCount: 0 });
    const paidTwo = [
      { cashflowId: 1, dueDay: "2026-11-22", amount: "1000.00", expenseId: 11 },
      { cashflowId: 1, dueDay: "2026-12-22", amount: "1000.00", expenseId: 12 },
    ];
    const all = wholeSchedule(movedPlan, paidTwo, "2026-12-25");
    expect(all.map((o) => [o.dueDay, o.number, o.total, o.status])).toEqual([
      ["2026-11-22", 1, 6, "paid"],
      ["2026-12-22", 2, 6, "paid"],
      ["2027-01-05", 3, 6, "due"],
      ["2027-02-05", 4, 6, "due"],
      ["2027-03-05", 5, 6, "due"],
      ["2027-04-05", 6, 6, "due"],
    ]);
  });
});
