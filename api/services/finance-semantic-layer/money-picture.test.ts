import { describe, expect, it } from "vitest";
import { FactLedger } from "../voice/brain/facts";
import { addMoneyPictureFacts, arabicDay, buildMoneyPicture, repeatedChargeSay, repeatedFixedCharges, type MoneyPictureInput } from "./money-picture";

/** The test account on 2026-12-17: payday the 6th, recording since 22 November. */
function input(overrides: Partial<MoneyPictureInput> = {}): MoneyPictureInput {
  return {
    today: "2026-12-17",
    period: { start: "2026-12-06", end: "2027-01-05", daysElapsed: 12, daysTotal: 31, isSalaryCycle: true, salaryDay: 6 },
    income: { recorded: 21_680, expected: 12_000 },
    totalExpense: 13_030.5,
    categories: [
      { name: "اشتراكات", amount: 3_810 },
      { name: "فواتير", amount: 3_064 },
      { name: "أقساط وفوايد", amount: 1_001.5 },
      { name: "أكل وشرب", amount: 965 },
      { name: "بقالة وتموين", amount: 585 },
      { name: "تسوق", amount: 350 },
    ],
    dueTillPayday: [{ title: "Shahid", amount: 110, day: "2027-01-02" }],
    dueNextCycle: 3_410,
    wallets: [
      { name: "qnb", balance: -3_150, owedCredit: false, observedDay: "2026-12-09" },
      { name: "كارت الائتمان", balance: -2_000, owedCredit: true, observedDay: "2026-12-10" },
      { name: "فودافون كاش", balance: 830.25, owedCredit: false, observedDay: null },
    ],
    goals: [{ title: "عربية", target: 2_000_000 }],
    repeatedCharges: [],
    previous: { start: "2026-11-06", totalExpense: 1_415 },
    firstRecordedDay: "2026-11-22",
    ...overrides,
  };
}

describe("the month picture", () => {
  it("splits fixed from variable and projects only the variable pace over the days left", () => {
    const picture = buildMoneyPicture(input());
    expect(picture.fixed).toBe(7_875.5);
    expect(picture.variable).toBe(5_155);
    expect(picture.variablePerDay).toBe(429.58);
    // 13,030.5 + 429.58 × 19 + 110: the bills are not paid again every day.
    expect(picture.projectedSpend).toBe(21_302.52);
    expect(picture.projectedLeft).toBe(377.48);
    expect(picture.spendablePerDay).toBe(449.45);
    expect(picture.period).toMatchObject({ daysLeft: 19, label: expect.stringContaining("من 6 ديسمبر (يوم القبض)") });
  });

  it("joins two names of one purpose into one line", () => {
    const picture = buildMoneyPicture(input());
    const food = picture.variableByCategory.filter((item) => item.name === "أكل وشرب");
    expect(food).toEqual([{ name: "أكل وشرب", amount: 1_550, perDay: 129.17 }]);
  });

  it("flags a negative cash balance but not a credit card's, and a previous month the records only partly cover", () => {
    const picture = buildMoneyPicture(input());
    expect(picture.negativeWallets).toEqual([{ name: "qnb", balance: -3_150, observedDay: "2026-12-09" }]);
    expect(picture.previousPartial).toBe(true);
    expect(buildMoneyPicture(input({ firstRecordedDay: "2026-10-01" })).previousPartial).toBe(false);
  });

  it("uses the profile's income when none is recorded, and says nothing it cannot work out without one", () => {
    expect(buildMoneyPicture(input({ income: { recorded: 0, expected: 12_000 } }))).toMatchObject({ income: 12_000, incomeSource: "expected" });
    const none = buildMoneyPicture(input({ income: { recorded: 0, expected: null } }));
    expect(none).toMatchObject({ incomeSource: "none", projectedLeft: null, spendablePerDay: null, monthlyCapacity: null });
    expect(none.goals[0].months).toBeNull();
  });

  it("works a goal's months out from what remains after what was put aside", () => {
    const goals = [
      { title: "لابتوب", target: 40_000, saved: 36_000 },
      { title: "عمرة", target: 1_000, saved: 1_200 },
    ];
    const picture = buildMoneyPicture(input({ goals, wholeMonthsLeft: [4_000] }));
    expect(picture.goals).toEqual([
      { title: "لابتوب", target: 40_000, saved: 36_000, remaining: 4_000, months: 1 },
      { title: "عمرة", target: 1_000, saved: 1_200, remaining: 0, months: 0 },
    ]);
    const ledger = new FactLedger();
    ledger.nextBatch();
    const lines = addMoneyPictureFacts(picture, ledger, (fact) => `[${fact.ref}]`).join("\n");
    expect(lines).toContain("مبلغه متحوش كله");
    expect(ledger.all().find((fact) => fact.id === "picture_goal_0_remaining")).toMatchObject({ value: 4_000 });
  });

  it("finds a subscription recorded twice under two wordings, with its days", () => {
    expect(
      repeatedFixedCharges([
        { amount: 700, category: "subscriptions", description: "اشتراك كلاود", date: "2026-12-16T12:00:00Z" },
        { amount: 700, category: "subscriptions", description: "شراء · ANTHROPIC* CLAUDE SUB", date: "2026-12-16T09:00:00Z" },
        { amount: 1_000, category: "subscriptions", description: "شراء · OPENAI" },
        { amount: 700, category: "bills", description: "دفع فاتورة" },
      ]),
    ).toEqual([{ label: "اشتراك كلاود", amount: 700, count: 2, days: ["2026-12-16", "2026-12-16"] }]);
  });

  it("says a repeated subscription is recorded twice, never that it was charged twice", () => {
    const same = repeatedChargeSay({ label: "اشتراك كلاود", amount: 700, count: 2, days: ["2026-12-16", "2026-12-16"] });
    expect(same).toBe("«اشتراك كلاود» متسجل مرتين بنفس المبلغ يوم 16 ديسمبر: ممكن تكون دفعة واحدة اتسجلت مرتين");
    expect(repeatedChargeSay({ label: "نتفليكس", amount: 200, count: 3, days: ["2026-12-01", "2026-12-08", "2026-12-15"] })).toContain(
      "متسجل 3 مرات بنفس المبلغ (1 ديسمبر و8 ديسمبر و15 ديسمبر)",
    );
  });

  it("writes facts the guard backs, worked-out ones said rounded, with the alerts in words", () => {
    const ledger = new FactLedger();
    ledger.nextBatch();
    const picture = buildMoneyPicture(input({ repeatedCharges: [{ label: "اشتراك كلاود", amount: 700, count: 2, days: ["2026-12-16", "2026-12-16"] }] }));
    const lines = addMoneyPictureFacts(picture, ledger, (fact) => `[${fact.ref}]`).join("\n");
    expect(lines).toContain("صورة الشهر");
    expect(lines).toContain("متسجل مرتين");
    expect(lines).toContain("رصيد «qnb» بالسالب");
    expect(lines).toContain("التسجيل بدأ يوم 22 نوفمبر");
    const projected = ledger.all().find((fact) => fact.id === "picture_projected");
    expect(projected).toMatchObject({ source: "computed", recordBacked: true, value: 21_302.52 });
    expect(ledger.all().find((fact) => fact.id === "picture_spent")).toMatchObject({ source: "snapshot", value: 13_030.5 });
    expect(ledger.allows(3_150, false)).toBe(true);
  });

  it("takes what a month leaves from whole months first, and never from a month's first days", () => {
    expect(buildMoneyPicture(input())).toMatchObject({ monthlyCapacity: 377.48, capacityFrom: "this_month" });
    expect(buildMoneyPicture(input({ wholeMonthsLeft: [1_000, -400, 900] }))).toMatchObject({ monthlyCapacity: 500, capacityFrom: "whole_months" });
    const early = { ...input().period, daysElapsed: 2 };
    const young = buildMoneyPicture(input({ period: early }));
    expect(young).toMatchObject({ monthlyCapacity: null, capacityFrom: null });
    expect(young.goals[0].months).toBeNull();
    const lines = addMoneyPictureFacts(young, new FactLedger(), (fact) => `[${fact.ref}]`).join("\n");
    expect(lines).toContain("مدته لسه مش معروفة");
    // Already more spent than came in: the shortfall is known from the first day.
    expect(buildMoneyPicture(input({ period: early, income: { recorded: 5_000, expected: null } })).monthlyCapacity).toBeLessThan(0);
  });

  it("names a day in Arabic", () => {
    expect(arabicDay("2026-12-06")).toBe("6 ديسمبر");
  });
});
