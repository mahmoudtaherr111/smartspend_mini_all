/**
 * «فاضل كام قسط»: where an installment plan stands. Payments already made before the plan
 * was added are the user's own count; later ones are, when the plan has a schedule of due dates,
 * the payments the user linked to them (partial ones included), else their recorded installment
 * expenses that name the plan (a word two plans share, or a partial payment, miscounts there).
 */
import Decimal from "decimal.js";
import { and, desc, eq, gte, inArray, isNull, like, or, sql } from "drizzle-orm";
import { cashflowSettlements, expenses, installmentPlans, scheduledCashflows } from "../../db/schema";
import { getDb } from "../queries/connection";
import { normalizeV2 } from "../lib/normalizer-v2";
import { spendingRowSql } from "./ledger-semantics";

const INSTALLMENTS_CATEGORY = "أقساط وفوايد";

export interface InstallmentProgress {
  paid: number;
  remaining: number;
  remainingAmount: number;
  done: boolean;
  /** How later payments were counted: linked to due dates, or found by the plan's word. */
  countedBy: "linked" | "keyword" | "ambiguous";
}

export function installmentProgress(
  plan: { monthlyAmount: number; totalInstallments: number; paidBefore: number },
  paymentsRecorded: number,
): InstallmentProgress {
  const paid = Math.min(plan.totalInstallments, Math.max(0, plan.paidBefore) + Math.max(0, paymentsRecorded));
  const remaining = Math.max(0, plan.totalInstallments - paid);
  return {
    paid,
    remaining,
    remainingAmount: Math.round(remaining * plan.monthlyAmount * 100) / 100,
    done: remaining === 0,
    countedBy: "keyword",
  };
}

/**
 * Progress from what was linked to the plan's due dates: the amount left is exact (a partial payment counts for
 * what it paid), and an installment counts as paid once its whole amount is in.
 */
export function installmentProgressFromLinked(
  plan: { monthlyAmount: number; totalInstallments: number; paidBefore: number },
  linkedTotal: number | string | Array<number | string>,
): InstallmentProgress {
  const monthly = new Decimal(plan.monthlyAmount);
  const owedAfterBefore = monthly.times(Math.max(0, plan.totalInstallments - Math.max(0, plan.paidBefore)));
  const amounts = Array.isArray(linkedTotal) ? linkedTotal.map((value) => Decimal.max(new Decimal(value || 0), 0)) : null;
  const total = amounts ? amounts.reduce((sum, value) => sum.plus(value), new Decimal(0)) : new Decimal(linkedTotal as number | string || 0);
  const linked = Decimal.min(Decimal.max(total, 0), owedAfterBefore);
  const whole = monthly.gt(0) ? amounts ? amounts.filter((amount) => amount.gte(monthly)).length : linked.div(monthly).floor().toNumber() : 0;
  const paid = Math.min(plan.totalInstallments, Math.max(0, plan.paidBefore) + whole);
  const remainingAmount = owedAfterBefore.minus(linked).toDecimalPlaces(2).toNumber();
  return {
    paid,
    remaining: Math.max(0, plan.totalInstallments - paid),
    remainingAmount,
    done: remainingAmount <= 0,
    countedBy: "linked",
  };
}

/** Keyword matches are estimates by money paid, never by number of rows (a row can be a partial payment). */
export function installmentProgressFromRecorded(
  plan: { monthlyAmount: number; totalInstallments: number; paidBefore: number },
  amount: number | string,
): InstallmentProgress {
  return { ...installmentProgressFromLinked(plan, amount), countedBy: "keyword" };
}

/** Active installment plans with «فاضل كام قسط» for one account. */
export async function listInstallmentPlansForUser(userId: number, userType: string) {
  const db = getDb();
  const plans = await db
    .select()
    .from(installmentPlans)
    .where(and(eq(installmentPlans.userId, userId), eq(installmentPlans.userType, userType), eq(installmentPlans.status, "active")))
    .orderBy(desc(installmentPlans.createdAt));
  // A plan with a schedule of due dates is counted from the payments linked to them (api/services/coach).
  const schedules = plans.length
    ? await db
        .select({
          planId: scheduledCashflows.installmentPlanId,
          dueDay: cashflowSettlements.dueDay,
          linked: sql<string>`COALESCE(SUM(${cashflowSettlements.amount}), 0)`,
        })
        .from(scheduledCashflows)
        .leftJoin(
          cashflowSettlements,
          and(
            eq(cashflowSettlements.cashflowId, scheduledCashflows.id),
            eq(cashflowSettlements.userId, userId),
            eq(cashflowSettlements.userType, userType),
          ),
        )
        .where(
          and(
            eq(scheduledCashflows.userId, userId),
            eq(scheduledCashflows.userType, userType),
            or(isNull(scheduledCashflows.businessId), eq(scheduledCashflows.businessId, 0)),
            inArray(
              scheduledCashflows.installmentPlanId,
              plans.map((plan) => plan.id),
            ),
          ),
        )
        .groupBy(scheduledCashflows.installmentPlanId, cashflowSettlements.dueDay)
    : [];
  const linkedByPlan = new Map<number, string[]>();
  for (const row of schedules) {
    const amounts = linkedByPlan.get(Number(row.planId)) ?? [];
    amounts.push(row.linked);
    linkedByPlan.set(Number(row.planId), amounts);
  }
  const ambiguous = new Set(
    plans
      .filter((plan) =>
        plans.some(
          (other) =>
            other.id !== plan.id &&
            (normalizeV2(plan.keyword).forAI.includes(normalizeV2(other.keyword).forAI) ||
              normalizeV2(other.keyword).forAI.includes(normalizeV2(plan.keyword).forAI)),
        ),
      )
      .map((plan) => plan.id),
  );
  const counts = await Promise.all(
    plans.map(async (plan) => {
      if (linkedByPlan.has(plan.id)) return 0;
      if (ambiguous.has(plan.id)) return 0;
      const pattern = `%${plan.keyword.replace(/[%_]/g, "")}%`;
      const [row] = await db
        .select({ amount: sql<string>`COALESCE(SUM(${expenses.amount}), 0)` })
        .from(expenses)
        .where(
          and(
            eq(expenses.userId, userId),
            eq(expenses.userType, userType),
            spendingRowSql,
            eq(expenses.category, INSTALLMENTS_CATEGORY),
            or(isNull(expenses.businessId), eq(expenses.businessId, 0)),
            gte(expenses.date, plan.createdAt),
            or(like(expenses.description, pattern), like(expenses.subCategory, pattern)),
          ),
        );
      return Number(row?.amount || 0);
    }),
  );
  return plans.map((plan, index) => {
    const monthlyAmount = Number(plan.monthlyAmount);
    return {
      id: plan.id,
      title: plan.title,
      keyword: plan.keyword,
      monthlyAmount,
      totalInstallments: plan.totalInstallments,
      ...(linkedByPlan.has(plan.id)
        ? installmentProgressFromLinked(
            { monthlyAmount, totalInstallments: plan.totalInstallments, paidBefore: plan.paidBefore },
            linkedByPlan.get(plan.id)!,
          )
        : ambiguous.has(plan.id)
          ? {
              ...installmentProgress(
                { monthlyAmount, totalInstallments: plan.totalInstallments, paidBefore: plan.paidBefore },
                0,
              ),
              countedBy: "ambiguous" as const,
            }
          : installmentProgressFromRecorded(
              { monthlyAmount, totalInstallments: plan.totalInstallments, paidBefore: plan.paidBefore },
              counts[index],
            )),
    };
  });
}
