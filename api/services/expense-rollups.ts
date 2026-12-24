import { and, eq, gte, lte, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { expenseDailyRollups } from "../../db/schema";
import { db } from "../queries/connection";
import { getFinancialMonthDayRange } from "./financial-month";
import { businessDateKey } from "../lib/app-time";
import { financialBucket, type StoredMovement } from "../../contracts/ledger-movement";

export type ExpenseRollupDelta = {
  userId: number;
  userType: string;
  businessId?: number | null;
  day: string; // "YYYY-MM-DD"
  incomeDelta?: number | Decimal | string;
  expenseDelta?: number | Decimal | string;
  transferDelta?: number | Decimal | string;
  investmentDelta?: number | Decimal | string;
  automatedIncomeDelta?: number | Decimal | string;
  automatedExpenseDelta?: number | Decimal | string;
  txnCountDelta?: number;
};

/**
 * The amount a ledger row stores. An expense whose money came back (a refund,
 * direction "incoming") is stored negative in the category it was bought from, so
 * every total of spending nets it; every other row stores the amount as given
 * (docs/decisions/0010-refunds-net-their-category.md).
 */
export function ledgerAmount(
  type: string,
  direction: string | null | undefined,
  amount: number | string,
): number {
  const magnitude = Math.abs(Number(amount));
  return type === "expense" && direction === "incoming" ? -magnitude : magnitude;
}

/**
 * Returns YYYY-MM-DD in Cairo business timezone.
 */
export function toDayString(date: Date | string): string {
  if (typeof date === "string") {
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return date;
    }
    const parsed = new Date(date);
    if (!Number.isNaN(parsed.getTime())) {
      return businessDateKey(parsed);
    }
    return date.slice(0, 10);
  }
  return businessDateKey(date);
}

/**
 * Converts an expense row into a rollup delta.
 * Multiplier is +1 when adding an expense, or -1 when deleting or backing out the old state.
 * Only confirmed transactions contribute non-zero deltas.
 */
export function expenseToRollupDelta(
  expense: StoredMovement & {
    userId: number;
    userType: string;
    businessId?: number | null;
    date: Date | string;
    type: string;
    amount: number | string | Decimal;
    source?: string | null;
    status?: string | null;
  },
  multiplier: 1 | -1 = 1,
): ExpenseRollupDelta {
  const day = toDayString(expense.date);
  const status = expense.status ?? "confirmed";
  const isConfirmed = status === "confirmed";
  const amount = isConfirmed
    ? new Decimal(expense.amount || 0).times(multiplier).toFixed(2)
    : "0.00";
  const isSms = expense.source === "sms";

  let incomeDelta = "0.00";
  let expenseDelta = "0.00";
  let transferDelta = "0.00";
  let investmentDelta = "0.00";
  let automatedIncomeDelta = "0.00";
  let automatedExpenseDelta = "0.00";

  if (isConfirmed) {
    switch (financialBucket(expense)) {
      case "income":
        incomeDelta = amount;
        if (isSms) automatedIncomeDelta = amount;
        break;
      case "expense":
        expenseDelta = amount;
        if (isSms) automatedExpenseDelta = amount;
        break;
      case "transfer":
        transferDelta = amount;
        break;
      case "investment":
        investmentDelta = amount;
        break;
    }
  }

  return {
    userId: expense.userId,
    userType: expense.userType,
    businessId: expense.businessId ?? 0,
    day,
    incomeDelta,
    expenseDelta,
    transferDelta,
    investmentDelta,
    automatedIncomeDelta,
    automatedExpenseDelta,
    txnCountDelta: isConfirmed ? multiplier : 0,
  };
}

/**
 * Applies a rollup delta atomically inside any MySQL transaction or pool (§3.2), and leaves the day for the nightly
 * check. Signed values are kept as they come, so a discrepancy stays visible until that check repairs it.
 */
export async function applyExpenseRollupDelta(
  executor: any,
  delta: ExpenseRollupDelta,
): Promise<void> {
  const businessId = delta.businessId ?? 0;
  const inc = new Decimal(delta.incomeDelta || 0).toFixed(2);
  const exp = new Decimal(delta.expenseDelta || 0).toFixed(2);
  const trf = new Decimal(delta.transferDelta || 0).toFixed(2);
  const inv = new Decimal(delta.investmentDelta || 0).toFixed(2);
  const autoInc = new Decimal(delta.automatedIncomeDelta || 0).toFixed(2);
  const autoExp = new Decimal(delta.automatedExpenseDelta || 0).toFixed(2);
  const cnt = delta.txnCountDelta || 0;

  // Raw SQL query for guaranteed MySQL atomic ON DUPLICATE KEY UPDATE
  await executor.execute(sql`
    INSERT INTO expense_daily_rollups (
      user_id,
      user_type,
      business_id,
      day,
      income,
      expense,
      transfer,
      investment,
      automated_income,
      automated_expense,
      txn_count
    ) VALUES (
      ${delta.userId},
      ${delta.userType},
      ${businessId},
      ${delta.day},
      ${inc},
      ${exp},
      ${trf},
      ${inv},
      ${autoInc},
      ${autoExp},
      ${cnt}
    )
    ON DUPLICATE KEY UPDATE
      income = income + VALUES(income),
      expense = expense + VALUES(expense),
      transfer = transfer + VALUES(transfer),
      investment = investment + VALUES(investment),
      automated_income = automated_income + VALUES(automated_income),
      automated_expense = automated_expense + VALUES(automated_expense),
      txn_count = txn_count + VALUES(txn_count)
  `);

  await markDayForCheck(executor, delta);
}

/**
 * Leaves the day for the nightly check (`rollup-reconciliation.ts`). Read first, since only the day's first change adds
 * the mark, and an insert that meets an existing key would hold the gap where the account beside this one saves.
 */
async function markDayForCheck(executor: any, { userId, userType, day }: ExpenseRollupDelta): Promise<void> {
  const [marked] = await executor.execute(sql`SELECT 1 FROM ledger_day_checks WHERE user_id = ${userId} AND user_type = ${userType} AND day = ${day}`);
  if (!(marked as unknown[]).length) await executor.execute(sql`INSERT IGNORE INTO ledger_day_checks (user_id, user_type, day) VALUES (${userId}, ${userType}, ${day})`);
}

/**
 * Transfers all daily rollup aggregates from a business to personal (businessId = 0)
 * and purges the business rollup rows. Used when a business is deleted.
 */
export async function transferBusinessRollupsToPersonal(
  executor: any,
  userId: number,
  userType: string,
  businessId: number,
): Promise<void> {
  const [businessRollups] = await executor.execute(sql`
    SELECT day, income, expense, transfer, investment, automated_income, automated_expense, txn_count
    FROM expense_daily_rollups
    WHERE user_id = ${userId}
      AND user_type = ${userType}
      AND business_id = ${businessId}
  `);

  const rows = (businessRollups as unknown as Array<{
    day: string | Date;
    income: string | number;
    expense: string | number;
    transfer: string | number;
    investment: string | number;
    automated_income: string | number;
    automated_expense: string | number;
    txn_count: number;
  }>) || [];

  for (const row of rows) {
    const dayStr = toDayString(row.day);
    await executor.execute(sql`
      INSERT INTO expense_daily_rollups (
        user_id, user_type, business_id, day,
        income, expense, transfer, investment,
        automated_income, automated_expense, txn_count
      ) VALUES (
        ${userId}, ${userType}, 0, ${dayStr},
        ${row.income}, ${row.expense}, ${row.transfer}, ${row.investment},
        ${row.automated_income}, ${row.automated_expense}, ${row.txn_count}
      )
      ON DUPLICATE KEY UPDATE
        income = income + VALUES(income),
        expense = expense + VALUES(expense),
        transfer = transfer + VALUES(transfer),
        investment = investment + VALUES(investment),
        automated_income = automated_income + VALUES(automated_income),
        automated_expense = automated_expense + VALUES(automated_expense),
        txn_count = txn_count + VALUES(txn_count)
    `);
  }

  await executor.execute(sql`
    DELETE FROM expense_daily_rollups
    WHERE user_id = ${userId}
      AND user_type = ${userType}
      AND business_id = ${businessId}
  `);
}

/**
 * The twelve months of a year from the daily rollups, each from payday to the day before the next payday (calendar
 * months without one). The year chart and the yearly analysis both read it, so a month's name means the same days.
 */
export async function yearMonths(owner: { userId: number; userType: string }, year: number, salaryDay: number | null, businessId = 0) {
  const months = Array.from({ length: 12 }, (_, index) => {
    const monthKey = `${year}-${String(index + 1).padStart(2, "0")}`;
    const { startDay, endDay } = getFinancialMonthDayRange(monthKey, salaryDay);
    return { monthKey, startDay, endDay, expense: new Decimal(0), count: 0, hasData: false };
  });
  const startDay = months[0].startDay;
  const endDay = months[11].endDay;
  const rows = await db
    .select({
      day: expenseDailyRollups.day,
      income: expenseDailyRollups.income,
      expense: expenseDailyRollups.expense,
      txnCount: expenseDailyRollups.txnCount,
    })
    .from(expenseDailyRollups)
    .where(
      and(
        eq(expenseDailyRollups.userId, owner.userId),
        eq(expenseDailyRollups.userType, owner.userType),
        eq(expenseDailyRollups.businessId, businessId),
        gte(expenseDailyRollups.day, startDay),
        lte(expenseDailyRollups.day, endDay),
      ),
    );
  let totalExpense = new Decimal(0);
  let totalIncome = new Decimal(0);
  let count = 0;
  for (const row of rows) {
    const day = String(row.day);
    const month = months.find((item) => day >= item.startDay && day <= item.endDay);
    if (!month) continue;
    const expense = new Decimal(row.expense || 0);
    const income = new Decimal(row.income || 0);
    const entries = Number(row.txnCount || 0);
    totalExpense = totalExpense.plus(expense);
    totalIncome = totalIncome.plus(income);
    count += entries;
    month.expense = month.expense.plus(expense);
    month.count += entries;
    if (entries > 0 || !expense.isZero() || !income.isZero()) month.hasData = true;
  }
  return { startDay, endDay, totalExpense, totalIncome, count, months: months.map((month) => ({ ...month, expense: month.expense.toNumber() })) };
}
