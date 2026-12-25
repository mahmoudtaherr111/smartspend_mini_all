/**
 * The figures of one person's month as the monthly report shows them: worked out from the ledger every time they are
 * read, in the person's own month (payday to payday when they have one). The alerts and the category table are written
 * here, never by a model; `reportFactLines` is what the model may word, and the only figures it may repeat.
 */
import { createHash } from "node:crypto";
import type { AppLanguage } from "../../../contracts/app-language";
import { DISCRETIONARY_CATEGORIES } from "../../../contracts/categories";
import { financialBucket } from "../../../contracts/ledger-movement";
import { redactSensitiveData } from "../../lib/anonymizer";
import { businessDateKey, shiftMonthKey } from "../../lib/app-time";
import { createLogger } from "../../lib/log";
import { translateText } from "../../lib/messages/translate";
import { addDays, daysBetween } from "../coach/schedule";
import { reportPeriod } from "../financial-month";
import { financeRowCategoryId } from "./category-matcher";
import { firstRecordedDay, getMoneyPicture, incomeToCompare, isFixedCategory, repeatedFixedCharges, salaryAmong, type MoneyPicture } from "./money-picture";
import { resolveFinancePeriod } from "./period-resolver";
import { getFinanceSummary, getProfileSnapshot, loadRowsForPeriod, type ExpenseRow } from "./resolvers";
import type { FinanceContext } from "./types";

const log = createLogger("monthly-report");

/** What the ledger writes to one person's month: the rows, and what they are compared with. */
export interface MonthlyReportInput {
  month: string;
  period: { startDay: string; endDay: string; days: number; state: "running" | "closed" | "ahead"; elapsed: number };
  rows: ExpenseRow[];
  /** The whole period before this one. */
  previousRows: ExpenseRow[];
  previousStartDay: string;
  previousEndDay: string;
  firstRecordedDay: string | null;
  /** The monthly income the person stated, when they did. */
  statedIncome: number | null;
  /** The month's exact totals, for a month of more rows than one read takes. */
  totals?: { income: number; expense: number };
}

export interface ReportCategory {
  name: string;
  amount: number;
  percent: number;
  /** The same days of the period before; null when that period says nothing. */
  before: number | null;
}

export interface MonthlyReportFigures {
  month: string;
  period: MonthlyReportInput["period"];
  totalExpense: number;
  totalIncome: number;
  netFlow: number;
  transactionCount: number;
  dailyAverage: number;
  /** What was spent of the income, once the month is over and the income is known. */
  spentOfIncome: { percent: number; income: number; source: "recorded" | "expected" } | null;
  /** The period before over the same number of days; null when it was not recorded whole. */
  previous: { totalExpense: number; changePercent: number } | null;
  categories: ReportCategory[];
  subCategories: ReportCategory[];
  /** The two categories that moved most from the period before. */
  moved: ReportCategory[];
  newCharges: Array<{ label: string; amount: number }>;
  repeatedCharges: Array<{ label: string; amount: number; count: number }>;
  /** Bills and subscriptions of the period before with no entry like them in this one. */
  missingCharges: Array<{ label: string; amount: number }>;
  biggest: Array<{ label: string; category: string; amount: number }>;
  personality: "balanced" | "impulsive" | "conservative" | "stressed";
  /** Another value as soon as anything a text about this month may name changed in the records. */
  fingerprint: string;
}

/**
 * What the report may name, as one short value: the totals, both months by category, and the entries told by name. The
 * day the month has reached is left out, so a text does not look older than the records only because a day passed.
 */
function fingerprintOf(input: MonthlyReportInput, whole: boolean, figures: Omit<MonthlyReportFigures, "fingerprint">): string {
  const byCategory = (rows: ExpenseRow[]) =>
    grouped(rows.filter((row) => financialBucket(row) === "expense"), null, 0, (row) => `${row.category} > ${row.subCategory ?? ""}`)
      .map((item) => `${item.name}: ${item.amount}`)
      .sort();
  const told = [
    figures.totalExpense, figures.totalIncome, figures.spentOfIncome, input.statedIncome, byCategory(input.rows), whole ? byCategory(input.previousRows) : null,
    figures.newCharges, figures.repeatedCharges, figures.missingCharges, figures.biggest,
  ];
  return createHash("sha256").update(JSON.stringify(told)).digest("hex").slice(0, 16);
}

const round = (value: number) => Math.round(value * 100) / 100;
const share = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
const amountOf = (row: ExpenseRow) => Number(row.amount) || 0;
const sum = (rows: ExpenseRow[]) => round(rows.reduce((total, row) => total + amountOf(row), 0));
const dayOf = (row: ExpenseRow) => businessDateKey(new Date(row.date));

function grouped(rows: ExpenseRow[], before: ExpenseRow[] | null, total: number, nameOf: (row: ExpenseRow) => string): ReportCategory[] {
  const add = (list: ExpenseRow[]) => {
    const amounts = new Map<string, number>();
    for (const row of list) amounts.set(nameOf(row), (amounts.get(nameOf(row)) ?? 0) + amountOf(row));
    return amounts;
  };
  const then = before && add(before);
  return [...add(rows)]
    .map(([name, amount]) => ({ name, amount: round(amount), percent: share(amount, total), before: then ? round(then.get(name) ?? 0) : null }))
    .sort((a, b) => b.amount - a.amount);
}

const labelOf = (row: ExpenseRow) => String(row.description ?? "").trim() || row.category;
const sameCharge = (a: ExpenseRow, b: ExpenseRow) =>
  a.category === b.category && (labelOf(a) === labelOf(b) || Math.abs(amountOf(a) - amountOf(b)) <= Math.max(amountOf(a), amountOf(b)) * 0.1);

function unlike(charges: ExpenseRow[], others: ExpenseRow[]): Array<{ label: string; amount: number }> {
  const found: ExpenseRow[] = [];
  for (const row of charges) if (![...others, ...found].some((other) => sameCharge(row, other))) found.push(row);
  return found.sort((a, b) => amountOf(b) - amountOf(a)).slice(0, 3).map((row) => ({ label: labelOf(row), amount: amountOf(row) }));
}

export function buildMonthlyReportFigures(input: MonthlyReportInput): MonthlyReportFigures {
  const { period } = input;
  const spending = input.rows.filter((row) => financialBucket(row) === "expense");
  const incomes = input.rows.filter((row) => financialBucket(row) === "income");
  const totalExpense = round(input.totals?.expense ?? sum(spending));
  const totalIncome = round(input.totals?.income ?? sum(incomes));

  // A running month is compared with the same number of days, and with nothing the records began inside.
  const whole = Boolean(input.firstRecordedDay && input.firstRecordedDay <= input.previousStartDay);
  const previousSpending = input.previousRows.filter((row) => financialBucket(row) === "expense");
  const cutoff = period.state === "running" ? addDays(input.previousStartDay, period.elapsed - 1) : input.previousEndDay;
  const comparable = whole ? previousSpending.filter((row) => dayOf(row) <= cutoff) : null;
  const previousTotal = comparable ? sum(comparable) : 0;
  const previous = previousTotal > 0 ? { totalExpense: previousTotal, changePercent: Math.round(((totalExpense - previousTotal) / previousTotal) * 100) } : null;
  const before = previous ? comparable : null;

  const categories = grouped(spending, before, totalExpense, (row) => row.category);
  const gone = before ? grouped(before, null, previousTotal, (row) => row.category).filter((item) => !categories.some((now) => now.name === item.name)) : [];
  const moved = previous
    ? [...categories, ...gone.map((item) => ({ name: item.name, amount: 0, percent: 0, before: item.amount }))]
        .filter((item) => Math.abs(item.amount - item.before!) >= 1)
        .sort((a, b) => Math.abs(b.amount - b.before!) - Math.abs(a.amount - a.before!))
        .slice(0, 2)
    : [];

  const salaryIn = salaryAmong(incomes.map((row) => ({ category: financeRowCategoryId(row), amount: amountOf(row) })), input.statedIncome);
  const income = period.state === "closed" ? incomeToCompare({ recorded: totalIncome, expected: input.statedIncome, salaryIn, spent: totalExpense }) : null;

  const fixed = (rows: ExpenseRow[]) => rows.filter((row) => isFixedCategory(financeRowCategoryId(row)));
  const flexible = share(categories.filter((item) => DISCRETIONARY_CATEGORIES.includes(item.name)).reduce((total, item) => total + item.amount, 0), totalExpense);

  const figures: Omit<MonthlyReportFigures, "fingerprint"> = {
    month: input.month,
    period,
    totalExpense,
    totalIncome,
    netFlow: round(totalIncome - totalExpense),
    transactionCount: input.rows.length,
    dailyAverage: Math.round(totalExpense / Math.max(1, period.elapsed || period.days)),
    spentOfIncome: income && { percent: share(totalExpense, income.amount), income: round(income.amount), source: income.source },
    previous,
    categories,
    subCategories: grouped(spending.filter((row) => row.subCategory && row.subCategory !== "عام"), null, totalExpense, (row) => `${row.category} > ${row.subCategory}`),
    moved,
    newCharges: previous ? unlike(fixed(spending), fixed(previousSpending)) : [],
    repeatedCharges: repeatedFixedCharges(
      spending.map((row) => ({ amount: amountOf(row), category: financeRowCategoryId(row), description: row.description, date: new Date(row.date).toISOString() })),
    ).map(({ label, amount, count }) => ({ label, amount, count })),
    missingCharges: whole ? unlike(fixed(previousSpending), fixed(spending)) : [],
    biggest: [...spending].sort((a, b) => amountOf(b) - amountOf(a)).slice(0, 4).map((row) => ({ label: labelOf(row), category: row.category, amount: amountOf(row) })),
    personality:
      previous && previous.changePercent > 30 ? "stressed" : flexible > 45 ? "impulsive" : flexible < 15 && totalExpense > 0 ? "conservative" : "balanced",
  };
  return { ...figures, fingerprint: fingerprintOf(input, whole, figures) };
}

/** Reads one month of the personal ledger, with the period before it. The rows come back for the behaviour snapshot. */
export async function loadMonthlyReportFigures(
  user: { userId: number; userType: string; salaryDay: number },
  month: string,
  now = new Date(),
): Promise<{ figures: MonthlyReportFigures; rows: ExpenseRow[]; previousRows: ExpenseRow[] }> {
  const ctx: FinanceContext = { ...user, referenceDate: now };
  const { current, previous, days } = reportPeriod(month, user.salaryDay);
  const today = businessDateKey(now);
  const state = today > current.endDay ? "closed" : today >= current.startDay ? "running" : "ahead";
  const input = { period: "current_month" as const, month };
  const [rows, previousRows, summary, first, profile] = await Promise.all([
    loadRowsForPeriod(ctx, resolveFinancePeriod(input, ctx)),
    loadRowsForPeriod(ctx, resolveFinancePeriod({ ...input, month: shiftMonthKey(month, -1) }, ctx)),
    getFinanceSummary(ctx, input),
    firstRecordedDay(ctx),
    getProfileSnapshot(ctx),
  ]);
  const figures = buildMonthlyReportFigures({
    month,
    period: {
      startDay: current.startDay,
      endDay: current.endDay,
      days,
      state,
      elapsed: state === "closed" ? days : state === "running" ? daysBetween(current.startDay, today) + 1 : 0,
    },
    rows,
    previousRows,
    previousStartDay: previous.startDay,
    previousEndDay: previous.endDay,
    firstRecordedDay: first,
    statedIncome: profile.monthlyIncome,
    totals: { income: summary.totalIncome, expense: summary.totalExpense },
  });
  return { figures, rows, previousRows };
}

/** What is still ahead in the person's month, and their goals; null when it cannot be read. */
export async function loadReportOutlook(user: { userId: number; userType: string }, now = new Date()): Promise<MoneyPicture | null> {
  return getMoneyPicture(user, now).catch((err: unknown) => {
    log.warn({ err, event: "monthly_report.outlook_failed", userId: user.userId }, "The month's outlook could not be read");
    return null;
  });
}

/** The report's alerts, from the figures alone. */
export function reportAlerts(figures: MonthlyReportFigures, language: AppLanguage): string[] {
  const alerts: string[] = [];
  const top = figures.categories[0];
  const change = figures.previous?.changePercent ?? 0;
  const running = figures.period.state === "running";
  if (top && top.percent > 60) alerts.push(translateText(`⚠️ ${top.name} واخد ${top.percent}% من مصاريفك الشهر ده: بند واحد شايل أغلب الصرف`, language));
  if (change > 20) alerts.push(translateText(running ? `📈 مصاريفك زادت ${change}% عن نفس الأيام من الشهر اللي فات` : `📈 مصاريفك زادت ${change}% عن الشهر اللي فات`, language));
  if (change < -15) {
    alerts.push(translateText(running ? `✅ أحسنت! مصاريفك قلت ${Math.abs(change)}% عن نفس الأيام من الشهر اللي فات` : `✅ أحسنت! مصاريفك قلت ${Math.abs(change)}% عن الشهر اللي فات`, language));
  }
  const income = figures.spentOfIncome;
  if (income && income.percent > 90) {
    alerts.push(translateText(
      income.source === "recorded" ? `🚨 صرفت ${income.percent}% من دخلك المسجّل في الشهر` : `🚨 صرفت ${income.percent}% من الدخل الشهري اللي في ملفك الشخصي`,
      language,
    ));
  }
  if (income?.source === "recorded" && income.percent < 50 && figures.totalExpense > 0) alerts.push(translateText("💰 فاض معاك أكتر من نص دخلك المسجّل في الشهر.", language));
  return alerts;
}

export interface ReportTableRow {
  category: string;
  amount: number;
  percent: number;
  change: string;
}

/** The biggest categories, as the report's table shows them. */
export function reportTable(figures: MonthlyReportFigures, language: AppLanguage): ReportTableRow[] {
  return figures.categories.slice(0, 5).map(({ name, amount, percent, before }) => ({
    category: name,
    amount,
    percent,
    change: before === null ? "-" : before > 0 ? `${Math.round(((amount - before) / before) * 100)}%` : translateText("جديد", language),
  }));
}

const pounds = (value: number) => `${round(value)} جنيه`;
const safe = (text: string) => redactSensitiveData(text).slice(0, 60);
const difference = (now: number, then: number) =>
  round(now - then) === 0 ? "زي ما هو من غير تغيير" : now > then ? `زاد ${pounds(now - then)}` : `قل ${pounds(then - now)}`;

/** The month in lines a model can word: every figure already worked out, with what may be said about it. */
export function reportFactLines(figures: MonthlyReportFigures, outlook: MoneyPicture | null, options: { subCategories?: number; biggest?: number } = {}): string[] {
  const { period, previous, spentOfIncome } = figures;
  const running = period.state === "running";
  const charge = (item: { label: string; amount: number }) => `${safe(item.label)} ${pounds(item.amount)}`;
  const lines = [
    `الفترة: من ${period.startDay} لحد ${period.endDay}. ${running ? `لسه ماشية: عدّى ${period.elapsed} يوم من ${period.days}، فماتتكلمش عن الشهر كأنه خلص.` : "الشهر خلص."}`,
    `إجمالي المصروف: ${pounds(figures.totalExpense)}. متوسط اليوم: ${pounds(figures.dailyAverage)}. عدد العمليات: ${figures.transactionCount}.`,
    figures.totalIncome > 0
      ? `الدخل المسجّل: ${pounds(figures.totalIncome)}. الفرق بين الدخل المسجّل والمصروف: ${pounds(figures.netFlow)}.`
      : "مفيش دخل متسجّل في الفترة: ماتقولش إن الشخص مالوش دخل.",
  ];
  if (spentOfIncome) {
    lines.push(`المصروف ${spentOfIncome.percent}% من ${spentOfIncome.source === "recorded" ? "الدخل المسجّل" : "الدخل الشهري اللي كتبه في ملفه"} (${pounds(spentOfIncome.income)}).`);
  } else if (figures.totalIncome > 0) {
    lines.push(running ? "ماتحسبش نسبة من الدخل: الشهر لسه ماخلصش." : "الدخل المسجّل مش كل الدخل غالبا: ماتحسبش نسبة منه.");
  }
  lines.push(
    previous
      ? `المقارنة: ${running ? `أول ${period.elapsed} يوم من الشهر اللي قبله` : "الشهر اللي قبله"} كان ${pounds(previous.totalExpense)}، يعني المصروف ${difference(figures.totalExpense, previous.totalExpense)}${figures.totalExpense === previous.totalExpense ? "" : ` (${Math.abs(previous.changePercent)}%)`}.`
      : "مفيش شهر كامل قبله متسجّل: ماتقارنش بأي شهر.",
  );
  if (figures.moved.length) lines.push(`أكتر بنود اتغيرت: ${figures.moved.map((item) => `${item.name} كان ${pounds(item.before!)} وبقى ${pounds(item.amount)} (${difference(item.amount, item.before!)})`).join(" | ")}`);
  lines.push(`أكبر البنود: ${figures.categories.slice(0, 5).map((item) => `${item.name} ${pounds(item.amount)} (${item.percent}%)`).join(" | ")}`);
  const subs = figures.subCategories.slice(0, options.subCategories ?? 5);
  if (subs.length) lines.push(`جواها: ${subs.map((item) => `${item.name} ${pounds(item.amount)}`).join(" | ")}`);
  const biggest = figures.biggest.slice(0, options.biggest ?? 0);
  if (biggest.length) lines.push(`أكبر عمليات: ${biggest.map(charge).join(" | ")}`);
  if (figures.newCharges.length) lines.push(`مصاريف ثابتة جديدة ماكانتش الشهر اللي قبله: ${figures.newCharges.map(charge).join(" | ")}`);
  if (figures.repeatedCharges.length) {
    lines.push(`اشتراك متسجّل أكتر من مرة بنفس المبلغ (ممكن يكون دفعة واحدة اتسجلت مرتين): ${figures.repeatedCharges.slice(0, 3).map((item) => `${charge(item)} × ${item.count}`).join(" | ")}`);
  }
  if (figures.missingCharges.length) lines.push(`مصاريف ثابتة كانت الشهر اللي قبله و${running ? "لسه " : ""}ما اتسجلتش: ${figures.missingCharges.map(charge).join(" | ")}`);
  if (outlook && running) {
    if (outlook.dueTillPayday > 0) lines.push(`التزامات لسه عليه لحد آخر الفترة: ${pounds(outlook.dueTillPayday)} (${outlook.dueItems.slice(0, 4).map((item) => `${charge({ label: item.title, amount: item.amount })} يوم ${item.day}`).join(" | ")})`);
    if (!outlook.early) {
      lines.push(`التوقع بنفس المعدل: المصروف لآخر الفترة حوالي ${pounds(Math.round(outlook.projectedSpend))}.`);
      if (outlook.projectedLeft !== null) {
        lines.push(`مقابل دخل ${pounds(outlook.income)} (${outlook.incomeSource === "recorded" ? "مسجّل" : "متوقع من ملفه، لسه ما اتسجلش"}): ${outlook.projectedLeft >= 0 ? "هيفضل" : "هينقص"} حوالي ${pounds(Math.abs(Math.round(outlook.projectedLeft)))}.`);
      }
      if (outlook.spendablePerDay) lines.push(`المتاح في اليوم لحد آخر الفترة بعد الالتزامات: ${pounds(Math.round(outlook.spendablePerDay))}.`);
    }
  }
  for (const goal of outlook?.goals.slice(0, 2) ?? []) {
    lines.push(`هدف «${safe(goal.title)}»: ${goal.remaining === 0 ? "كمل" : `فاضل ${pounds(goal.remaining)}${goal.months ? `، حوالي ${goal.months} شهر باللي بيفضل في الشهر` : ""}`}.`);
  }
  return lines;
}
