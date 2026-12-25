/**
 * The month picture: what an advisor needs before the first word, worked out by code from the ledger, never by a model.
 * The user's month is the salary cycle when there is a payday (the app's "الشهر ده"), named by its dates. Spending is
 * split into fixed (subscriptions, bills, instalments, home, education, fees) and variable, because a month's bills are
 * paid once: projecting them over every remaining day (the analyst's 21,874 for a 13,000 cycle, 2026-12-17) is wrong.
 * From the split come the projection to payday, what can still be spent a day, what a typical month leaves, how long a
 * goal takes at that pace, and what deserves a word unasked: a negative balance, a subscription recorded twice, a cycle
 * the records only partly cover.
 *
 * `buildMoneyPicture` is pure (tested without a database); `getMoneyPicture` reads its inputs, cached like every other
 * finance answer; `addMoneyPictureFacts` turns it into facts with refs and lines the chat, the call and the analyst read.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import { expenses } from "../../../db/schema";
import { businessDateKey, shiftMonthKey } from "../../lib/app-time";
import { arabicDisplayName, canonicalCategoryId } from "../../lib/category-registry";
import { goalFigures, savedByGoal } from "../goal-savings";
import { db } from "../../queries/connection";
import { listCashflows, listSettlements } from "../coach/cashflows";
import { addDays, daysBetween, occurrences } from "../coach/schedule";
import type { FactLedger } from "../voice/brain/facts";
import { financeCacheKey, withFinanceCache } from "./cache";
import { resolveFinancePeriod } from "./period-resolver";
import {
  getFinanceBreakdown,
  getFinanceSummary,
  getFinanceTransactions,
  getProfileSnapshot,
  getWalletSummary,
  loadGoals,
} from "./resolvers";
import type { FinanceContext } from "./types";

/** Paid once a month whatever the days: never projected per day. Legacy registry ids and taxonomy ids. */
const FIXED_CATEGORIES = new Set([
  "subscriptions",
  "bills",
  "installments",
  "home",
  "housing",
  "education",
  "financial_fees",
  "government",
]);

export function isFixedCategory(name: string): boolean {
  return FIXED_CATEGORIES.has(canonicalCategoryId(name));
}

export interface MoneyPictureInput {
  today: string;
  period: { start: string; end: string; daysElapsed: number; daysTotal: number; isSalaryCycle: boolean; salaryDay: number };
  income: { recorded: number; expected: number | null };
  totalExpense: number;
  categories: Array<{ name: string; amount: number }>;
  /** Unpaid outgoing commitments due from today to the day before payday, and over the next whole cycle. */
  dueTillPayday: Array<{ title: string; amount: number; day: string }>;
  dueNextCycle: number;
  wallets: Array<{ name: string; balance: number; owedCredit: boolean; observedDay: string | null }>;
  /** Active goals, each with what the person has put aside toward it. */
  goals: Array<{ title: string; target: number; saved?: number }>;
  /** Subscriptions recorded more than once with the same amount in this cycle, with the days they were recorded on. */
  repeatedCharges: Array<{ label: string; amount: number; count: number; days: string[] }>;
  previous: { start: string; totalExpense: number };
  firstRecordedDay: string | null;
  /** What each of the last whole recorded months left, income less spending (`wholeMonthsLeft`). */
  wholeMonthsLeft?: number[];
}

export interface MoneyPicture {
  period: MoneyPictureInput["period"] & { daysLeft: number; label: string };
  income: number;
  incomeSource: "recorded" | "expected" | "none";
  spent: number;
  fixed: number;
  variable: number;
  variablePerDay: number;
  /** Variable categories, each with its own amount a day so far (biggest first, at most five). */
  variableByCategory: Array<{ name: string; amount: number; perDay: number }>;
  dueTillPayday: number;
  dueItems: MoneyPictureInput["dueTillPayday"];
  dueNextCycle: number;
  /** Spent so far, plus the variable pace for the days left, plus what is due before payday. */
  projectedSpend: number;
  /** Income less the projection; null without an income. */
  projectedLeft: number | null;
  /** What can still be spent a day until payday once what is due is set aside; null without an income or days. */
  spendablePerDay: number | null;
  /**
   * What a month leaves: the average of the last whole recorded months. Without one, this month's own projection once
   * ten days of it have passed; null before that, when most of the salary is still there and the bills are not paid yet.
   */
  monthlyCapacity: number | null;
  capacityFrom: "whole_months" | "this_month" | null;
  /** `months` is how long what remains takes at what a month leaves: 0 once the target is put aside. */
  goals: Array<{ title: string; target: number; saved: number; remaining: number; months: number | null }>;
  negativeWallets: Array<{ name: string; balance: number; observedDay: string | null }>;
  repeatedCharges: MoneyPictureInput["repeatedCharges"];
  firstRecordedDay: string | null;
  /** The previous cycle began before the first record: its figures are not a whole month and are not compared. */
  previousPartial: boolean;
  previousSpent: number;
}

const MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];

/** «6 ديسمبر» for 2026-12-06. */
export function arabicDay(day: string): string {
  const [, month, date] = day.split("-").map(Number);
  return `${date} ${MONTHS[month - 1] ?? ""}`.trim();
}

const round = (value: number) => Math.round(value * 100) / 100;
const average = (values: number[]) => (values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length) : null);

/** Fewer days than these say nothing about what a whole month leaves. */
const DAYS_TO_PROJECT_FROM = 10;

export function buildMoneyPicture(input: MoneyPictureInput): MoneyPicture {
  const { period } = input;
  const daysLeft = Math.max(0, period.daysTotal - period.daysElapsed);
  const label = period.isSalaryCycle
    ? `من ${arabicDay(period.start)} (يوم القبض) لحد النهارده، وفاضل ${daysLeft} يوم على المرتب`
    : `من ${arabicDay(period.start)} لحد النهارده، وفاضل ${daysLeft} يوم على آخر الشهر`;
  let fixed = 0;
  // A breakdown may name one purpose twice («بقالة وتموين» and «أكل وشرب»): one line per category.
  const variableById = new Map<string, number>();
  for (const item of input.categories) {
    if (item.amount <= 0) continue;
    if (isFixedCategory(item.name)) fixed += item.amount;
    else {
      const id = canonicalCategoryId(item.name);
      variableById.set(id, (variableById.get(id) ?? 0) + item.amount);
    }
  }
  const variableItems = [...variableById].map(([id, amount]) => ({ name: arabicDisplayName(id) || id, amount }));
  fixed = round(fixed);
  const spent = round(input.totalExpense);
  const variable = round(Math.max(0, spent - fixed));
  const elapsed = Math.max(1, period.daysElapsed);
  const variablePerDay = round(variable / elapsed);
  const variableByCategory = variableItems
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5)
    .map((item) => ({
      name: item.name,
      amount: round(item.amount),
      perDay: round(item.amount / elapsed),
    }));
  const dueTillPayday = round(input.dueTillPayday.reduce((sum, item) => sum + item.amount, 0));
  const income = input.income.recorded > 0 ? input.income.recorded : (input.income.expected ?? 0);
  const incomeSource = input.income.recorded > 0 ? "recorded" : (input.income.expected ?? 0) > 0 ? "expected" : "none";
  const projectedSpend = round(spent + variablePerDay * daysLeft + dueTillPayday);
  const projectedLeft = income > 0 ? round(income - projectedSpend) : null;
  const spendablePerDay = income > 0 && daysLeft > 0 ? round(Math.max(0, income - spent - dueTillPayday) / daysLeft) : null;
  const typical = average(input.wholeMonthsLeft ?? []);
  const projectable = period.daysElapsed >= DAYS_TO_PROJECT_FROM || spent + dueTillPayday > income;
  const monthlyCapacity = typical ?? (projectable ? projectedLeft : null);
  const capacityFrom = typical !== null ? "whole_months" : monthlyCapacity !== null ? "this_month" : null;
  const goals = input.goals
    .filter((goal) => goal.target > 0)
    .map((goal) => {
      const saved = round(goal.saved ?? 0);
      const remaining = round(Math.max(0, goal.target - saved));
      // Whole months, a started one counting, as the goal's own figures say it (`getGoalProgress`).
      const months = remaining === 0 ? 0 : monthlyCapacity && monthlyCapacity > 0 ? Math.ceil(remaining / monthlyCapacity) : null;
      return { title: goal.title, target: goal.target, saved, remaining, months };
    });
  const negativeWallets = input.wallets
    .filter((wallet) => wallet.balance < 0 && !wallet.owedCredit)
    .map((wallet) => ({ name: wallet.name, balance: round(wallet.balance), observedDay: wallet.observedDay }));
  const previousPartial = !input.firstRecordedDay || input.firstRecordedDay > input.previous.start;
  return {
    period: { ...period, daysLeft, label },
    income: round(income),
    incomeSource,
    spent,
    fixed,
    variable,
    variablePerDay,
    variableByCategory,
    dueTillPayday,
    dueItems: input.dueTillPayday,
    dueNextCycle: round(input.dueNextCycle),
    projectedSpend,
    projectedLeft,
    spendablePerDay,
    monthlyCapacity,
    capacityFrom,
    goals,
    negativeWallets,
    repeatedCharges: input.repeatedCharges,
    firstRecordedDay: input.firstRecordedDay,
    previousPartial,
    previousSpent: round(input.previous.totalExpense),
  };
}

/** The first day anything was recorded on the ledger read (the personal one, or a business's), or null when nothing was. */
export async function firstRecordedDay(ctx: FinanceContext): Promise<string | null> {
  const key = financeCacheKey(ctx.userId, ctx.userType, ctx.businessId ? `business_${ctx.businessId}.first_recorded_day` : "first_recorded_day");
  return withFinanceCache(key, 60 * 60, async () => {
    const [row] = await db
      .select({ first: expenses.date })
      .from(expenses)
      .where(
        and(
          eq(expenses.userId, ctx.userId),
          eq(expenses.userType, ctx.userType as "oauth" | "local"),
          ctx.businessId ? eq(expenses.businessId, ctx.businessId) : isNull(expenses.businessId),
        ),
      )
      .orderBy(asc(expenses.date))
      .limit(1);
    return row ? businessDateKey(row.first) : null;
  });
}

/**
 * Subscriptions recorded more than once with the same amount in the period: the same service often reaches the ledger
 * in two wordings («اشتراك كلاود» typed, «ANTHROPIC* CLAUDE SUB» from the bank message), so the amount alone groups them.
 */
export function repeatedFixedCharges(
  rows: Array<{ amount: number; category: string; description?: string | null; date?: string }>,
): MoneyPictureInput["repeatedCharges"] {
  const groups = new Map<string, { label: string; amount: number; count: number; days: string[] }>();
  for (const row of rows) {
    if (row.amount < 50 || canonicalCategoryId(row.category) !== "subscriptions") continue;
    const typed = String(row.description ?? "").trim();
    const label = (typed && !/^شراء\s*·/.test(typed) ? typed : typed.replace(/^شراء\s*·\s*/, "")) || arabicDisplayName("subscriptions");
    const key = String(row.amount);
    const group = groups.get(key) ?? { label, amount: row.amount, count: 0, days: [] };
    group.count += 1;
    if (row.date) group.days.push(businessDateKey(new Date(row.date)));
    groups.set(key, group);
  }
  return [...groups.values()].filter((group) => group.count >= 2).map((group) => ({ ...group, days: group.days.sort() }));
}

/**
 * What the records say about a repeated subscription, never that it was charged twice: one payment typed by hand and
 * read again from its bank message looks exactly the same (the chat told a user «اتخصم مرتين» for one payment).
 */
export function repeatedChargeSay(charge: MoneyPictureInput["repeatedCharges"][number]): string {
  const days = [...new Set(charge.days)];
  const when = days.length === 1 ? ` يوم ${arabicDay(days[0])}` : days.length ? ` (${days.map(arabicDay).join(" و")})` : "";
  return `«${charge.label}» متسجل ${charge.count === 2 ? "مرتين" : `${charge.count} مرات`} بنفس المبلغ${when}: ممكن تكون دفعة واحدة اتسجلت مرتين`;
}

/** How many whole months back a typical month is worked out from. */
const WHOLE_MONTHS = 3;

/**
 * What each of the last whole months before the one starting on `start` left. A month the records began inside is not
 * whole; one with no spending or no income says nothing. The profile's income stands in for an unrecorded salary only
 * in a month recorded day by day.
 */
async function wholeMonthsLeft(ctx: FinanceContext, start: string, expectedIncome: number | null, first: string | null): Promise<number[]> {
  if (!first) return [];
  const inputs = Array.from({ length: WHOLE_MONTHS }, (_, index) => ({ period: "current_month" as const, month: shiftMonthKey(start.slice(0, 7), -1 - index) }))
    .filter((input) => businessDateKey(resolveFinancePeriod(input, ctx).startDate) >= first);
  const months = await Promise.all(inputs.map((input) => getFinanceSummary(ctx, input)));
  return months.flatMap((month) => {
    const income = month.totalIncome > 0 ? month.totalIncome : month.expenseCount >= 10 ? (expectedIncome ?? 0) : 0;
    return income > 0 && month.totalExpense > 0 ? [round(income - month.totalExpense)] : [];
  });
}

/** What a month leaves on the ledger read, negative for a deficit; null when the records cannot tell yet. */
export async function getMonthlyCapacity(ctx: FinanceContext): Promise<number | null> {
  if (!ctx.businessId) return (await getMoneyPicture({ userId: ctx.userId, userType: ctx.userType }, ctx.referenceDate)).monthlyCapacity;
  const start = businessDateKey(resolveFinancePeriod({ period: "current_month" }, ctx).startDate);
  return average(await wholeMonthsLeft(ctx, start, null, await firstRecordedDay(ctx)));
}

/** The picture of the user's month today, from the finance layer (each read cached as it always is). */
export async function getMoneyPicture(
  user: { userId: number; userType: string },
  now = new Date(),
): Promise<MoneyPicture> {
  const today = businessDateKey(now);
  const profile = await getProfileSnapshot(user);
  const ctx: FinanceContext = { ...user, salaryDay: profile.salaryDay, referenceDate: now };
  const cycleInput = { period: "salary_cycle" as const };
  const [cycle, breakdown, previous, wallets, goals, cashflows, first, fixedRows] = await Promise.all([
    getFinanceSummary(ctx, cycleInput),
    getFinanceBreakdown(ctx, { ...cycleInput, granularity: "category", limit: 40 }),
    getFinanceSummary(ctx, { period: "previous_month" }),
    getWalletSummary(ctx).catch(() => null),
    loadGoals(ctx).catch(() => null),
    listCashflows(user).catch(() => null),
    firstRecordedDay(ctx).catch(() => null),
    getFinanceTransactions(ctx, { ...cycleInput, categories: [...FIXED_CATEGORIES], limit: 30 }).catch(() => null),
  ]);
  // A cached answer comes back from JSON with its dates as text.
  const start = businessDateKey(new Date(cycle.period.startDate));
  const end = businessDateKey(new Date(cycle.period.endDate));
  const payday = addDays(end, 1);
  const activeGoals = (goals ?? []).filter((goal) => goal.status === "active");
  const saved = await savedByGoal(user.userId, user.userType, activeGoals.map((goal) => goal.id));
  const wholeMonths = await wholeMonthsLeft(ctx, start, profile.monthlyIncome, first).catch(() => []);
  const nextEnd = addDays(payday, Math.max(27, daysBetween(start, end)));
  const settlements = cashflows ? await listSettlements(user, today, nextEnd).catch(() => []) : [];
  const due = cashflows ? occurrences(cashflows, settlements, today, nextEnd, today) : [];
  const unpaidOut = due.filter((item) => item.direction === "out" && item.status !== "paid" && item.status !== "skipped");
  const owed = (item: (typeof unpaidOut)[number]) => item.remaining ?? item.amount ?? 0;
  return buildMoneyPicture({
    today,
    period: {
      start,
      end,
      daysElapsed: cycle.period.daysElapsed,
      daysTotal: cycle.period.daysTotal,
      isSalaryCycle: cycle.period.isSalaryCycle,
      salaryDay: cycle.period.salaryDay,
    },
    income: { recorded: cycle.totalIncome, expected: profile.monthlyIncome },
    totalExpense: cycle.totalExpense,
    categories: breakdown.items.map((item) => ({ name: item.name, amount: item.amount })),
    dueTillPayday: unpaidOut
      .filter((item) => (item.effectiveDay ?? item.dueDay) < payday && owed(item) > 0)
      .map((item) => ({ title: item.title, amount: owed(item), day: item.effectiveDay ?? item.dueDay })),
    dueNextCycle: unpaidOut.filter((item) => (item.effectiveDay ?? item.dueDay) >= payday).reduce((sum, item) => sum + owed(item), 0),
    wallets: (wallets?.wallets ?? []).map((wallet) => ({
      name: wallet.name,
      balance: wallet.balance,
      owedCredit: wallet.creditMeaning === "owed" || wallet.creditMeaning === "available",
      observedDay: wallet.observedDay,
    })),
    goals: activeGoals.map((goal) => ({
      title: goal.title,
      target: Number(goal.targetAmount) || 0,
      saved: goalFigures(goal, saved.get(goal.id) ?? 0).savedAmount,
    })),
    repeatedCharges: repeatedFixedCharges(fixedRows?.transactions ?? []),
    previous: { start: businessDateKey(new Date(previous.period.startDate)), totalExpense: previous.totalExpense },
    firstRecordedDay: first,
    wholeMonthsLeft: wholeMonths,
  });
}

/**
 * The picture as facts the guard backs and lines the model reads, each figure by its ref. `show` writes a figure for
 * the reader of the lines (a ref for text channels, words for the call).
 */
export function addMoneyPictureFacts(
  picture: MoneyPicture,
  ledger: FactLedger,
  show: (fact: { ref: string; value: number; say: string; unit: string }) => string,
  batch?: number,
): string[] {
  // Read from the records as they are (snapshot), or worked out from them (computed: said rounded, still record-backed).
  const fact = (worked: boolean) => (id: string, label: string, value: number, unit: "EGP" | "EGP/day" | "EGP/month" | "months" = "EGP") =>
    show(
      ledger.add({
        id: `picture_${id}`,
        label,
        value,
        unit,
        source: worked ? "computed" : "snapshot",
        ...(worked ? { recordBacked: true } : {}),
        ...(batch !== undefined ? { batch } : {}),
      }),
    );
  const read = fact(false);
  const add = fact(true);
  const lines: string[] = [`صورة الشهر (محسوبة من حساباتك، ${picture.period.label}):`];
  lines.push(
    `- اتصرف ${read("spent", "مصروف الشهر لحد النهارده", picture.spent)}: ثابت (اشتراكات وفواتير وأقساط وسكن) ${read("fixed", "المصروف الثابت", picture.fixed)}، ومتغير ${read("variable", "المصروف المتغير", picture.variable)} بمعدل ${add("variable_day", "المصروف المتغير في اليوم", picture.variablePerDay, "EGP/day")}.`,
  );
  if (picture.variableByCategory.length) {
    lines.push(
      `- المتغير بالبند (في اليوم): ${picture.variableByCategory
        .map((item, index) => `${item.name} ${add(`cat_${index}_day`, `${item.name} في اليوم`, item.perDay, "EGP/day")}`)
        .join("، ")}.`,
    );
  }
  if (picture.incomeSource !== "none") {
    lines.push(
      `- الدخل ${picture.incomeSource === "recorded" ? "المسجّل الشهر ده" : "المتوقع من البروفايل (مفيش دخل متسجّل الشهر ده)"}: ${read("income", "دخل الشهر", picture.income)}.`,
    );
  }
  if (picture.dueTillPayday > 0) {
    lines.push(
      `- عليك لحد القبض ولسه مادفعتوش ${read("due", "الالتزامات لحد القبض", picture.dueTillPayday)} (${picture.dueItems
        .slice(0, 4)
        .map((item) => item.title)
        .join("، ")}).`,
    );
  }
  if (picture.incomeSource !== "none") {
    // «فاضل معاك» is not «الشهر بيفضّل»: the first is before the rest of the month is spent (8,650 was said as a
    // month's saving on 2026-12-17, while the month leaves 377).
    lines.push(
      `- فاضل من الدخل بعد اللي اتصرف لحد النهارده ${add("left_now", "فاضل من الدخل لحد النهارده (قبل باقي الشهر)", Math.max(0, picture.income - picture.spent))}، بس ده قبل باقي أيام الشهر: مش ده اللي الشهر بيفضّله.`,
    );
  }
  if (picture.projectedLeft !== null) {
    // A shortfall is said as one, never as «يفضل -5,838».
    const end =
      picture.projectedLeft < 0
        ? `والشهر يقفل ناقص ${add("projected_short", "العجز المتوقع يوم القبض", -picture.projectedLeft)}`
        : `ويفضل ${add("projected_left", "المتوقع يفضل يوم القبض", picture.projectedLeft)}`;
    lines.push(`- لو كمّلت بنفس المعدل، هتصرف لآخر الشهر حوالي ${add("projected", "المصروف المتوقع لآخر الشهر", picture.projectedSpend)}، ${end}.`);
  }
  if (picture.spendablePerDay !== null) {
    lines.push(`- تقدر تصرف لحد القبض حوالي ${add("spendable_day", "المتاح تصرفه في اليوم لحد القبض", picture.spendablePerDay, "EGP/day")} بعد الالتزامات.`);
  }
  if (picture.monthlyCapacity !== null) {
    lines.push(`- ${picture.capacityFrom === "whole_months" ? "الشهر الكامل عندك (متوسط آخر الشهور المتسجلة كلها)" : "الشهر العادي بالمعدل ده"} بيفضّل حوالي ${add("capacity", "اللي بيفضل في الشهر بالمعدل ده", picture.monthlyCapacity, "EGP/month")}.`);
  }
  for (const [index, goal] of picture.goals.slice(0, 3).entries()) {
    let target = read(`goal_${index}`, `هدف ${goal.title}`, goal.target);
    if (goal.saved > 0) {
      target += `، متحوش منه ${read(`goal_${index}_saved`, `المتحوش لهدف ${goal.title}`, goal.saved)} وفاضل ${add(`goal_${index}_remaining`, `الباقي على هدف ${goal.title}`, goal.remaining)}`;
    }
    lines.push(
      goal.remaining === 0
        ? `- هدف «${goal.title}» (${target}): مبلغه متحوش كله.`
        : goal.months !== null
        ? `- هدف «${goal.title}» (${target}): بالمعدل ده محتاج ${add(`goal_${index}_months`, `شهور هدف ${goal.title}`, goal.months, "months")}.`
        : picture.monthlyCapacity === null
          ? `- هدف «${goal.title}» (${target}): مدته لسه مش معروفة، السجل مش كفاية نعرف منه الشهر بيفضّل كام.`
          : `- هدف «${goal.title}» (${target}): المعدل الحالي مش بيفضّل حاجة توصله.`,
    );
  }
  if (picture.dueNextCycle > 0) lines.push(`- متسجّل عليك للشهر الجاي ${read("due_next", "الالتزامات المتسجلة للشهر الجاي", picture.dueNextCycle)}.`);
  const alerts: string[] = [];
  for (const [index, wallet] of picture.negativeWallets.entries()) {
    alerts.push(
      `رصيد «${wallet.name}» بالسالب ${read(`neg_${index}`, `رصيد ${wallet.name}`, Math.abs(wallet.balance))}${wallet.observedDay ? ` (آخر رصيد متسجل ${arabicDay(wallet.observedDay)})` : ""}: غالباً عملية ناقصة أو الرصيد محتاج يتحدّث، مش عجز`,
    );
  }
  for (const [index, charge] of picture.repeatedCharges.entries()) {
    alerts.push(`${repeatedChargeSay(charge)} (${read(`repeat_${index}`, `تسجيل مكرر ${charge.label}`, charge.amount)})`);
  }
  if (picture.previousPartial && picture.firstRecordedDay) {
    alerts.push(`التسجيل بدأ يوم ${arabicDay(picture.firstRecordedDay)}، فالشهر اللي فات مش متسجّل كله: متقارنش بيه كأنه شهر كامل`);
  }
  if (alerts.length) lines.push(`- تنبيهات (تتقال بس لما السؤال يخصها): ${alerts.join("؛ ")}.`);
  return lines;
}
