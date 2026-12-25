import { describe, expect, it } from "vitest";
import { sanitizeReportTextAgainstFacts } from "../ai-cost-policy";
import { buildMonthlyReportFigures, reportAlerts, reportFactLines, reportTable, type MonthlyReportInput } from "./monthly-report-facts";
import type { ExpenseRow } from "./resolvers";

const row = (day: string, amount: number, category: string, over: Partial<ExpenseRow> = {}): ExpenseRow =>
  ({ id: 1, type: "expense", amount: amount.toFixed(2), category, subCategory: "عام", description: category, movementKind: null, movement: "out", purposeCategoryId: null,
    purposeSubId: null, purposeVersion: null, rawText: null, placeHint: null, paymentMethod: null, contactId: null, date: new Date(`${day}T10:00:00Z`), ...over }) as ExpenseRow;
const income = (day: string, amount: number, category = "هدية") => row(day, amount, category, { type: "income", movement: "in" });

const closed = (over: Partial<MonthlyReportInput>): MonthlyReportInput => ({
  month: "2026-11",
  period: { startDay: "2026-11-01", endDay: "2026-11-30", days: 30, state: "closed", elapsed: 30 },
  rows: [],
  previousRows: [],
  previousStartDay: "2026-10-01",
  previousEndDay: "2026-10-31",
  firstRecordedDay: "2026-01-01",
  statedIncome: null,
  ...over,
});
const running = (elapsed: number, over: Partial<MonthlyReportInput>) => closed({ period: { ...closed({}).period, state: "running", elapsed }, ...over });

describe("the income a report measures spending against", () => {
  const gift = [income("2026-11-03", 200), row("2026-11-05", 4_000, "أكل وشرب"), row("2026-11-06", 3_000, "مواصلات"), row("2026-11-07", 1_000, "تسوق")];

  it("is never a small gift, with a stated income or without one", () => {
    const unknown = buildMonthlyReportFigures(closed({ rows: gift }));
    expect(unknown.spentOfIncome).toBeNull();
    expect(reportAlerts(unknown, "ar")).toEqual([]);

    const stated = buildMonthlyReportFigures(closed({ rows: gift, statedIncome: 15_000 }));
    expect(stated.spentOfIncome).toEqual({ percent: 53, income: 15_000, source: "expected" });
    expect(reportAlerts(stated, "ar")).toEqual([]);
  });

  it("is named, in both languages, once the month is over and it was passed", () => {
    const recorded = buildMonthlyReportFigures(closed({ rows: [income("2026-11-01", 5_000, "مرتب"), ...gift] }));
    expect(reportAlerts(recorded, "ar")).toEqual(["🚨 صرفت 154% من دخلك المسجّل في الشهر"]);
    const stated = buildMonthlyReportFigures(closed({ rows: gift, statedIncome: 6_000 }));
    expect(reportAlerts(stated, "ar")).toEqual(["🚨 صرفت 133% من الدخل الشهري اللي في ملفك الشخصي"]);
    for (const alert of [...reportAlerts(recorded, "en"), ...reportAlerts(stated, "en")]) expect(alert).not.toMatch(/[\u0600-\u06FF]/);
  });

  it("is not used before the month is over", () => {
    const figures = buildMonthlyReportFigures(running(10, { rows: [income("2026-11-01", 15_000, "مرتب"), row("2026-11-02", 500, "مواصلات"), row("2026-11-02", 500, "تسوق")] }));
    expect(figures.spentOfIncome).toBeNull();
    expect(reportAlerts(figures, "ar")).toEqual([]);
  });
});

describe("what the report's model is told", () => {
  const rows = [row("2026-11-02", 2_500, "أكل وشرب"), row("2026-11-03", 400, "اشتراكات", { description: "Netflix" }), row("2026-11-04", 100, "تسوق")];
  const previousRows = [row("2026-10-02", 1_000, "أكل وشرب"), row("2026-10-03", 900, "تسوق"), row("2026-10-25", 5_000, "صحة"), row("2026-10-04", 300, "فواتير", { description: "فاتورة كهربا" })];

  it("holds the month before, what moved most, and new and missing bills", () => {
    const text = reportFactLines(buildMonthlyReportFigures(closed({ rows, previousRows })), null).join("\n");
    expect(text).toContain("الشهر اللي قبله كان 7200 جنيه، يعني المصروف قل 4200 جنيه (58%)");
    expect(text).toContain("صحة كان 5000 جنيه وبقى 0 جنيه (قل 5000 جنيه) | أكل وشرب كان 1000 جنيه وبقى 2500 جنيه (زاد 1500 جنيه)");
    expect(text).toMatch(/جديدة.*Netflix 400 جنيه/);
    expect(text).toMatch(/ما اتسجلتش.*فاتورة كهربا 300 جنيه/);
    expect(text).toContain("الشهر خلص");
  });

  it("compares a running month with the same days", () => {
    const figures = buildMonthlyReportFigures(running(10, { rows, previousRows }));
    expect(figures.previous).toEqual({ totalExpense: 2_200, changePercent: 36 });
    expect(reportFactLines(figures, null).join("\n")).toContain("أول 10 يوم من الشهر اللي قبله كان 2200 جنيه");
    expect(reportAlerts(figures, "ar")).toContain("📈 مصاريفك زادت 36% عن نفس الأيام من الشهر اللي فات");
  });

  it("compares with nothing when the records began inside the month before", () => {
    const figures = buildMonthlyReportFigures(closed({ rows, previousRows, firstRecordedDay: "2026-10-02" }));
    expect(figures.previous).toBeNull();
    expect(reportTable(figures, "ar").map((item) => item.change)).toEqual(["-", "-", "-"]);
    expect(reportFactLines(figures, null).join("\n")).toContain("ماتقارنش بأي شهر");
  });

  it("says nothing rose when both months are the same", () => {
    const same = [row("2026-10-02", 2_500, "أكل وشرب"), row("2026-10-04", 500, "صحة")];
    const text = reportFactLines(buildMonthlyReportFigures(closed({ rows, previousRows: same })), null).join("\n");
    expect(text).toContain("الشهر اللي قبله كان 3000 جنيه، يعني المصروف زي ما هو من غير تغيير.");
    expect(text).not.toContain("زاد 0 جنيه");
  });

  it("backs every figure it gives, so a text made of them is kept whole", () => {
    const lines = reportFactLines(buildMonthlyReportFigures(closed({ rows, previousRows })), null);
    const text = "صرفت 3,000 جنيه، أقل من الشهر اللي قبله بـ 4,200 جنيه (58%). الأكل زاد 1,500 جنيه.";
    expect(sanitizeReportTextAgainstFacts(text, { lines })).toMatchObject({ droppedSentences: 0, replaced: false });
    expect(sanitizeReportTextAgainstFacts(`${text} وفّر 777 جنيه.`, { lines }).text).toBe(text);
  });
});

describe("the fingerprint of the figures a text was written on", () => {
  const rows = [row("2026-11-02", 4_000, "أكل وشرب"), row("2026-11-03", 1_000, "مواصلات")];
  const previousRows = [row("2026-10-02", 1_000, "أكل وشرب"), row("2026-10-20", 900, "تسوق")];
  const print = (over: Partial<MonthlyReportInput>, elapsed = 10) => buildMonthlyReportFigures(running(elapsed, { rows, previousRows, ...over })).fingerprint;

  it("moves with a category, an edit that keeps the total, and the month before", () => {
    const before = print({});
    expect(print({ rows: [row("2026-11-02", 4_000, "تسوق"), rows[1]] })).not.toBe(before);
    expect(print({ rows: [row("2026-11-02", 3_500, "أكل وشرب"), row("2026-11-03", 1_500, "مواصلات")] })).not.toBe(before);
    expect(print({ previousRows: [previousRows[0]] })).not.toBe(before);
  });

  it("stays when only the day or the order of the entries changed", () => {
    expect(print({}, 25)).toBe(print({}));
    expect(print({ rows: [...rows].reverse() })).toBe(print({}));
  });
});
