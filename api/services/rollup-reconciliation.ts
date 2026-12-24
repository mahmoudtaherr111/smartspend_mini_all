/**
 * The daily totals against the ledger, for one person and a span of Cairo days. The person is locked as every ledger
 * write locks them, so a save waits for the check or the check for the save, and what is compared and repaired is one
 * state of the ledger. The days compared are cleared from `ledger_day_checks` in the same transaction.
 */
import Decimal from "decimal.js";
import { and, eq, gte, lt, lte } from "drizzle-orm";
import { expenseDailyRollups, expenses, ledgerDayChecks } from "../../db/schema";
import { financialBucket } from "../../contracts/ledger-movement";
import { businessRangeEnd, parseBusinessInstant } from "../lib/app-time";
import { getDb } from "../queries/connection";
import { toDayString } from "./expense-rollups";
import { invalidateLedgerCaches, lockLedgerOwner } from "./ledger-writer";

const AMOUNTS = ["income", "expense", "transfer", "investment", "automatedIncome", "automatedExpense"] as const;
type DayTotals = Record<(typeof AMOUNTS)[number], Decimal> & { txnCount: number };

const emptyTotals = (): DayTotals => ({
  income: new Decimal(0), expense: new Decimal(0), transfer: new Decimal(0), investment: new Decimal(0),
  automatedIncome: new Decimal(0), automatedExpense: new Decimal(0), txnCount: 0,
});

/** Compares the days `startDate` to `endDate` ("YYYY-MM-DD") and rewrites the totals that differ. Throws for an account that is gone. */
export async function reconcileRollupsForRange(
  userId: number,
  userType: string,
  startDate: string,
  endDate: string,
): Promise<{ repairedDays: number; driftDetected: boolean }> {
  const repairedDays = await getDb().transaction(async (tx) => {
    await lockLedgerOwner(tx, { userId, userType });
    const rows = await tx
      .select({ businessId: expenses.businessId, date: expenses.date, type: expenses.type, movementKind: expenses.movementKind, movement: expenses.movement, amount: expenses.amount, source: expenses.source })
      .from(expenses)
      .where(and(eq(expenses.userId, userId), eq(expenses.userType, userType), eq(expenses.status, "confirmed"),
        gte(expenses.date, parseBusinessInstant(startDate)), lt(expenses.date, businessRangeEnd(endDate))));
    const truth = new Map<string, DayTotals>();
    for (const row of rows) {
      const key = `${toDayString(row.date)}_${row.businessId ?? 0}`;
      const day = truth.get(key) ?? emptyTotals();
      truth.set(key, day);
      const bucket = financialBucket(row);
      if (bucket !== "unknown") day[bucket] = day[bucket].plus(row.amount);
      if (row.source === "sms" && bucket === "income") day.automatedIncome = day.automatedIncome.plus(row.amount);
      if (row.source === "sms" && bucket === "expense") day.automatedExpense = day.automatedExpense.plus(row.amount);
      day.txnCount++;
    }

    const mine = and(eq(expenseDailyRollups.userId, userId), eq(expenseDailyRollups.userType, userType));
    const kept = await tx.select().from(expenseDailyRollups).where(and(mine, gte(expenseDailyRollups.day, startDate), lte(expenseDailyRollups.day, endDate)));
    const stored = new Map(kept.map((row) => [`${toDayString(row.day)}_${row.businessId}`, row]));

    let repaired = 0;
    for (const key of new Set([...truth.keys(), ...stored.keys()])) {
      const [day, business] = key.split("_");
      const businessId = Number(business);
      const was = stored.get(key);
      // A day the ledger no longer has keeps no totals.
      const is = truth.get(key) ?? emptyTotals();
      const same = AMOUNTS.every((name) => is[name].equals(was?.[name] ?? 0)) && is.txnCount === (was?.txnCount ?? 0);
      if (!same) repaired++;
      const row = and(mine, eq(expenseDailyRollups.businessId, businessId), eq(expenseDailyRollups.day, day));
      if (!truth.has(key)) {
        await tx.delete(expenseDailyRollups).where(row);
      } else if (!was || !same) {
        const totals = { ...Object.fromEntries(AMOUNTS.map((name) => [name, is[name].toFixed(2)])), txnCount: is.txnCount };
        if (was) await tx.update(expenseDailyRollups).set(totals).where(row);
        else await tx.insert(expenseDailyRollups).values({ userId, userType, businessId, day, ...totals });
      }
    }
    await tx.delete(ledgerDayChecks).where(and(eq(ledgerDayChecks.userId, userId), eq(ledgerDayChecks.userType, userType),
      gte(ledgerDayChecks.day, startDate), lte(ledgerDayChecks.day, endDate)));
    return repaired;
  });
  if (repairedDays > 0) await invalidateLedgerCaches(userId, userType);
  return { repairedDays, driftDetected: repairedDays > 0 };
}
