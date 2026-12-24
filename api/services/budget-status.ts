import { spendingRowSql } from "./ledger-semantics";
/**
 * Where each of a user's budgets stands in its current cycle, and the alerts it owes.
 *
 * A budget is a monthly limit, optionally for one category, whose cycle starts on its own
 * day of the month in Cairo business time. Spending is expense rows only, as on Home.
 * Each budget warns once per cycle when it reaches its alert threshold and once when it
 * passes its limit; the cycles already warned are kept in the budget's metadata.
 */
import { and, eq, gte, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "../queries/connection";
import { expenses, userBudgets, userProfiles } from "../../db/schema";
import { businessDateKey, startOfBusinessDay } from "../lib/app-time";
import { taxonomyCategory } from "../../contracts/taxonomy";
import { labelsFromColumns, type PurposeColumns } from "./recording/saved-reading";

/** The cycle of a budget that contains `reference`, in Cairo business days. */
export function budgetCycle(reference: Date, periodStartDay: number): { startDate: Date; endDate: Date } {
  const [year, month, currentDay] = businessDateKey(reference).split("-").map(Number);
  const daysInCurrentMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const effectiveStart = Math.min(Math.max(1, periodStartDay), daysInCurrentMonth);
  let startYear = year;
  let startMonthIndex = month - 1;
  if (currentDay < effectiveStart) {
    startMonthIndex -= 1;
    if (startMonthIndex < 0) {
      startMonthIndex = 11;
      startYear -= 1;
    }
  }
  const startDay = Math.min(periodStartDay, new Date(Date.UTC(startYear, startMonthIndex + 1, 0)).getUTCDate());
  let endYear = startYear;
  let endMonthIndex = startMonthIndex + 1;
  if (endMonthIndex > 11) {
    endMonthIndex = 0;
    endYear += 1;
  }
  const endDay = Math.min(periodStartDay, new Date(Date.UTC(endYear, endMonthIndex + 1, 0)).getUTCDate());
  return {
    startDate: startOfBusinessDay(new Date(Date.UTC(startYear, startMonthIndex, startDay, 12))),
    endDate: startOfBusinessDay(new Date(Date.UTC(endYear, endMonthIndex, endDay, 12))),
  };
}

export type BudgetRow = typeof userBudgets.$inferSelect;

export interface BudgetStatus extends BudgetRow {
  purposeCategoryId: string | null;
  purposeCategory: string | null;
  currentSpent: number;
  percentage: number;
  isExceeded: boolean;
  isNearLimit: boolean;
  cycleStart: Date;
  cycleEnd: Date;
}

/** Pure: a budget's standing given the expense rows of its cycle. */
export function budgetStanding(
  budget: BudgetRow,
  rows: Array<PurposeColumns & { category: string; amount: string | number; date: Date }>,
  cycle: { startDate: Date; endDate: Date },
): BudgetStatus {
  const purposeId = (budget.metadata as { purposeCategoryId?: unknown } | null)?.purposeCategoryId;
  const purpose = typeof purposeId === "string" ? taxonomyCategory(purposeId) : undefined;
  const spent = rows
    .filter((row) => row.date >= cycle.startDate && row.date < cycle.endDate)
    .filter((row) => purpose
      ? row.purposeCategoryId === purpose.id && labelsFromColumns(row)
      : !budget.category || row.category === budget.category)
    .reduce((total, row) => total + Number(row.amount), 0);
  const limit = Number(budget.monthlyLimit) || 1;
  const percentage = Math.round((spent / limit) * 100);
  return {
    ...budget,
    purposeCategoryId: purpose?.id ?? null,
    purposeCategory: purpose?.nameAr ?? null,
    currentSpent: spent,
    percentage,
    isExceeded: spent > limit,
    isNearLimit: percentage >= (budget.alertThresholdPercent ?? 80),
    cycleStart: cycle.startDate,
    cycleEnd: cycle.endDate,
  };
}

/** Every budget of the user with what was spent in its current cycle. */
export async function listBudgetStatuses(userId: number, userType: string, now = new Date()): Promise<BudgetStatus[]> {
  const [budgets, profileRows] = await Promise.all([
    db
      .select()
      .from(userBudgets)
      .where(and(eq(userBudgets.userId, userId), eq(userBudgets.userType, userType))),
    db
      .select({ financialInfo: userProfiles.financialInfo, preferences: userProfiles.preferences })
      .from(userProfiles)
      .where(and(eq(userProfiles.userId, userId), eq(userProfiles.userType, userType)))
      .limit(1),
  ]);
  if (budgets.length === 0) return [];

  const profileSalaryDay = (() => {
    const raw = profileRows[0];
    if (!raw) return null;
    const parseJson = (val: unknown): Record<string, unknown> => {
      if (!val) return {};
      if (typeof val === "string") {
        try { return JSON.parse(val) as Record<string, unknown>; } catch { return {}; }
      }
      return typeof val === "object" ? (val as Record<string, unknown>) : {};
    };
    const fi = parseJson(raw.financialInfo);
    const prefs = parseJson(raw.preferences);
    if (fi.hasFixedSalary === false) return null;
    const day = Number(fi.salaryDay ?? prefs.salaryDay);
    return Number.isInteger(day) && day >= 1 && day <= 31 ? day : null;
  })();

  const alignedBudgets = budgets.map((budget) => {
    const startDay = profileSalaryDay ?? (budget.periodStartDay || 1);
    return startDay === budget.periodStartDay ? budget : { ...budget, periodStartDay: startDay };
  });

  const cycles = new Map(alignedBudgets.map((budget) => [budget.id, budgetCycle(now, budget.periodStartDay || 1)]));
  const starts = [...cycles.values()].map((cycle) => cycle.startDate.getTime());
  const ends = [...cycles.values()].map((cycle) => cycle.endDate.getTime());
  const rows = await db
    .select({
      category: expenses.category, amount: expenses.amount, date: expenses.date,
      purposeCategoryId: expenses.purposeCategoryId, purposeSubId: expenses.purposeSubId, purposeVersion: expenses.purposeVersion,
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.userId, userId),
        eq(expenses.userType, userType),
        or(isNull(expenses.businessId), eq(expenses.businessId, 0)),
        or(isNull(expenses.status), eq(expenses.status, "confirmed")),
        spendingRowSql,
        gte(expenses.date, new Date(Math.min(...starts))),
        lt(expenses.date, new Date(Math.max(...ends))),
      ),
    );

  return alignedBudgets
    .map((budget) => budgetStanding(budget, rows, cycles.get(budget.id)!))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

export type BudgetAlert = "near_limit" | "exceeded";

/**
 * The alerts a budget owes now, given the ones already sent this cycle: exceeded once,
 * and near-limit once unless the budget went straight past its limit.
 */
export function dueBudgetAlerts(status: BudgetStatus, sent: BudgetAlert[]): BudgetAlert[] {
  if (status.status && status.status !== "active") return [];
  if (status.isExceeded) return sent.includes("exceeded") ? [] : ["exceeded"];
  if (status.isNearLimit && !sent.includes("near_limit")) return ["near_limit"];
  return [];
}

/** The key under which a cycle's sent alerts are kept in the budget's metadata. */
export function cycleKey(status: Pick<BudgetStatus, "cycleStart">): string {
  return businessDateKey(status.cycleStart);
}

/**
 * Sends the alerts each active budget in `statuses` (`listBudgetStatuses`) owes and records them, so each is sent once
 * per cycle. Returns how many were sent.
 */
export async function checkBudgetAlerts(
  userId: number,
  userType: string,
  statuses: BudgetStatus[],
  notify: (alert: BudgetAlert, status: BudgetStatus) => Promise<void>,
): Promise<number> {
  let sentCount = 0;
  for (const status of statuses) {
    const metadata = (status.metadata ?? {}) as { alerts?: Record<string, BudgetAlert[]> } & Record<string, unknown>;
    const key = cycleKey(status);
    const sent = metadata.alerts?.[key] ?? [];
    const due = dueBudgetAlerts(status, sent);
    if (due.length === 0) continue;
    for (const alert of due) await notify(alert, status);
    // Only the current cycle is kept: older ones can never be sent again.
    await db
      .update(userBudgets)
      .set({ metadata: sql`JSON_SET(COALESCE(${userBudgets.metadata}, JSON_OBJECT()), '$.alerts', CAST(${JSON.stringify({ [key]: [...sent, ...due] })} AS JSON))` })
      .where(and(eq(userBudgets.id, status.id), eq(userBudgets.userId, userId), eq(userBudgets.userType, userType)));
    sentCount += due.length;
  }
  return sentCount;
}
