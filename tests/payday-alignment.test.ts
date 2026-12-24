/**
 * Payday cycle alignment across budgets, commitments, and yearly statistics against MySQL:
 * - New budgets default to the person's payday and follow payday changes.
 * - Commitments "this month" summary counts the running payday cycle, not just the calendar month.
 * - Yearly statistics accept `salaryDay` and match `getMonthlyStats` for every month point.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Context } from "../api/context";
import { db } from "../api/queries/connection";
import { budgetRouter } from "../api/budget-router";
import { expenseRouter } from "../api/expense-router";
import { aiRouter } from "../api/ai-router";
import { setAiConsent } from "../api/lib/ai-consent";
import { budgetCycle, listBudgetStatuses } from "../api/services/budget-status";
import { commitmentsOverview, createCommitment } from "../api/services/coach/commitments";
import { updateSmartProfile } from "../api/services/user-profile-service";
import {
  expenseDailyRollups,
  expenses,
  localUsers,
  scheduledCashflows,
  userBudgets,
  userProfiles,
} from "../db/schema";
import { businessDateKey, shiftMonthKey } from "../api/lib/app-time";
import { getFinancialMonthDayRange } from "../api/services/financial-month";
import { addDays } from "../api/services/coach/schedule";
import { invalidateLedgerCaches } from "../api/services/ledger-writer";

const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");

const user = { userId: 88_985, userType: "local" as const };

async function clean() {
  await db.delete(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType)));
  await db.delete(expenseDailyRollups).where(and(eq(expenseDailyRollups.userId, user.userId), eq(expenseDailyRollups.userType, user.userType)));
  await db.delete(userBudgets).where(and(eq(userBudgets.userId, user.userId), eq(userBudgets.userType, user.userType)));
  await db.delete(scheduledCashflows).where(and(eq(scheduledCashflows.userId, user.userId), eq(scheduledCashflows.userType, user.userType)));
  await db.delete(userProfiles).where(and(eq(userProfiles.userId, user.userId), eq(userProfiles.userType, user.userType)));
  await db.delete(localUsers).where(eq(localUsers.id, user.userId));
  await invalidateLedgerCaches(user.userId, user.userType);
}

async function seedUser() {
  await db.insert(localUsers).values({
    id: user.userId,
    phone: "01088985000",
    password: "hash",
    name: "Payday Tester",
    role: "user",
    plan: "pro",
  });
}

function makeBudgetCaller() {
  return budgetRouter.createCaller({
    user: { id: user.userId, type: user.userType, plan: "pro", role: "user", name: "Payday Tester" },
    req: new Request("http://localhost/api/trpc/budget.create"),
    resHeaders: new Headers(),
    ip: "127.0.0.1",
  } as unknown as Context);
}

function makeExpenseCaller() {
  return expenseRouter.createCaller({
    user: { id: user.userId, type: user.userType, plan: "pro", role: "user", name: "Payday Tester" },
    req: new Request("http://localhost/api/trpc/expense.getYearlyStats"),
    resHeaders: new Headers(),
    ip: "127.0.0.1",
  } as unknown as Context);
}

describe("payday alignment in budgets, commitments, and yearly stats", () => {
  beforeEach(async () => {
    if (process.env.RUN_DB_INTEGRATION !== "1") return;
    await clean();
    await seedUser();
    await setAiConsent({ id: user.userId, type: user.userType }, true);
  });
  afterAll(async () => {
    if (process.env.RUN_DB_INTEGRATION !== "1") return;
    await clean();
  });

  itWithDatabase("starts new budgets on the person's payday and moves them when payday changes", async () => {
    await updateSmartProfile(user.userId, user.userType, {
      financialInfo: { salaryDay: 25, hasFixedSalary: true },
    });

    const caller = makeBudgetCaller();
    const { budgetId } = await caller.create({
      title: "الميزانية العامة",
      monthlyLimit: 5000,
    });

    // Spending inside the 25 Oct – 24 Nov cycle: 3,500 on Oct 27 + 2,000 on Nov 5 = 5,500
    const expCaller = makeExpenseCaller();
    await expCaller.create({ amount: 3500, type: "expense", category: "أكل وشرب", rawText: "بقالة 3500", date: "2026-10-27T12:00:00Z" });
    await expCaller.create({ amount: 2000, type: "expense", category: "مواصلات", rawText: "بنزين 2000", date: "2026-11-05T12:00:00Z" });

    const statuses = await listBudgetStatuses(user.userId, user.userType, new Date("2026-11-10T10:00:00Z"));
    const overall = statuses.find((b) => b.id === budgetId);
    expect(overall?.periodStartDay).toBe(25);
    expect(overall?.currentSpent).toBe(5500);
    expect(overall?.isExceeded).toBe(true);

    // Changing payday to 10 updates the budget cycle to follow
    await updateSmartProfile(user.userId, user.userType, {
      financialInfo: { salaryDay: 10, hasFixedSalary: true },
    });
    const afterChange = await listBudgetStatuses(user.userId, user.userType, new Date("2026-11-15T10:00:00Z"));
    const updated = afterChange.find((b) => b.id === budgetId);
    expect(updated?.periodStartDay).toBe(10);
    expect(updated?.currentSpent).toBe(0);
  });

  itWithDatabase("counts commitments due this month across the running salary-day cycle", async () => {
    const today = businessDateKey();
    const todayNum = Number(today.slice(8, 10));
    // Pick a payday strictly greater than todayNum (or 25 if todayNum < 25, else if todayNum >= 25 pick 28 / test cycle spanning two calendar months)
    const salaryDay = todayNum < 25 ? 25 : 28;
    const cycleMonth = todayNum < salaryDay ? shiftMonthKey(today.slice(0, 7), -1) : today.slice(0, 7);
    const range = getFinancialMonthDayRange(cycleMonth, salaryDay);

    await updateSmartProfile(user.userId, user.userType, {
      financialInfo: { salaryDay, hasFixedSalary: true },
    });

    // Place one commitment right on range.startDay (in the previous calendar month when todayNum < salaryDay)
    // and one on range.endDay (in the next/current calendar month). Both belong to the running payday cycle.
    const startDue = addDays(range.startDay, 1);
    const endDue = addDays(range.endDay, -1);

    await createCommitment(user, {
      shape: "fixed",
      kind: "installment",
      direction: "out",
      title: "قسط الشقة",
      amount: 3000,
      recurrence: "once",
      occurrenceCount: 1,
      startDay: startDue,
    });
    await createCommitment(user, {
      shape: "fixed",
      kind: "installment",
      direction: "out",
      title: "قسط الموبايل",
      amount: 500,
      recurrence: "once",
      occurrenceCount: 1,
      startDay: endDue,
    });

    const overview = await commitmentsOverview(user);
    expect(overview.summary.dueThisMonth).toBe(3500);
  });

  itWithDatabase("matches yearly chart month points to getMonthlyStats when salaryDay is set", async () => {
    const expCaller = makeExpenseCaller();
    // Calendar October has 5000 (Oct 10) + 3000 (Oct 27) = 8000.
    // Payday-25 October cycle (Oct 25 – Nov 24) has 3000 (Oct 27) + 2000 (Nov 5) = 5000.
    await expCaller.create({ amount: 5000, type: "expense", category: "أكل وشرب", rawText: "مصاريف 5000", date: "2026-10-10T12:00:00Z" });
    await expCaller.create({ amount: 3000, type: "expense", category: "أكل وشرب", rawText: "مصاريف 3000", date: "2026-10-27T12:00:00Z" });
    await expCaller.create({ amount: 2000, type: "expense", category: "مواصلات", rawText: "مصاريف 2000", date: "2026-11-05T12:00:00Z" });
    await expCaller.create({ amount: 1000, type: "expense", category: "فواتير", rawText: "مصاريف 1000", date: "2026-11-27T12:00:00Z" });

    const octStats = await expCaller.getMonthlyStats({ month: "2026-10", salaryDay: 25 });
    const novStats = await expCaller.getMonthlyStats({ month: "2026-11", salaryDay: 25 });
    const yearly = await expCaller.getYearlyStats({ year: "2026", salaryDay: 25 });

    const octPoint = yearly.monthlyData.find((m) => m.monthKey === "2026-10");
    const novPoint = yearly.monthlyData.find((m) => m.monthKey === "2026-11");

    expect(octStats.totalExpense).toBe(5000);
    expect(octPoint?.amount).toBe(octStats.totalExpense);
    expect(novPoint?.amount).toBe(novStats.totalExpense);

    // The yearly analysis in the AI Center names the same months.
    await updateSmartProfile(user.userId, user.userType, { financialInfo: { salaryDay: 25, hasFixedSalary: true } });
    await expCaller.create({ amount: 700, type: "expense", category: "فواتير", rawText: "مصاريف 700", date: "2027-01-10T12:00:00Z" });
    const analysis = await aiRouter.createCaller({
      user: { id: user.userId, type: user.userType, plan: "pro", role: "user", name: "Payday Tester" }, language: "ar",
      req: new Request("http://localhost/api/trpc/ai.generateYearlyInsights"), resHeaders: new Headers(), ip: "127.0.0.1",
    } as unknown as Context).generateYearlyInsights({ year: "2026" });
    const after = await expCaller.getYearlyStats({ year: "2026", salaryDay: 25 });
    expect(analysis.data.monthlyPoints.map((point) => point.value)).toEqual(after.monthlyData.map((month) => month.amount));
    expect(analysis.total).toBe(after.totalExpense);
    expect(analysis.insights).toContain("أكتوبر: 5000");
    expect(analysis.insights).toContain("ديسمبر: 700");
    expect(analysis.insights).not.toContain("أكتوبر: 8000");
  });

  it("clamps month-end payday (31) in budgetCycle on Feb 28 and Apr 30", () => {
    const feb = budgetCycle(new Date("2026-02-28T10:00:00Z"), 31);
    expect(businessDateKey(feb.startDate)).toBe("2026-02-28");
    expect(businessDateKey(feb.endDate)).toBe("2026-03-31");

    const apr = budgetCycle(new Date("2026-04-30T10:00:00Z"), 31);
    expect(businessDateKey(apr.startDate)).toBe("2026-04-30");
    expect(businessDateKey(apr.endDate)).toBe("2026-05-31");
  });

  itWithDatabase("clamps month-end payday (31) in commitmentsOverview on Feb 28 and ignores salaryDay when hasFixedSalary is false", async () => {
    vi.useFakeTimers({ now: new Date("2026-02-28T10:00:00Z"), toFake: ["Date"] });
    try {
      await updateSmartProfile(user.userId, user.userType, {
        financialInfo: { salaryDay: 31, hasFixedSalary: true },
      });
      await createCommitment(user, {
        shape: "fixed",
        kind: "installment",
        direction: "out",
        title: "إيجار فبراير",
        amount: 4000,
        recurrence: "once",
        occurrenceCount: 1,
        startDay: "2026-02-28",
      });
      const overview = await commitmentsOverview(user);
      expect(overview.summary.dueThisMonth).toBe(4000);

      // When hasFixedSalary is false, salaryDay (31) must be ignored and calendar month (2026-02-01..28) used.
      await updateSmartProfile(user.userId, user.userType, {
        financialInfo: { salaryDay: 31, hasFixedSalary: false },
      });
      await createCommitment(user, {
        shape: "fixed",
        kind: "installment",
        direction: "out",
        title: "فاتورة بداية فبراير",
        amount: 500,
        recurrence: "once",
        occurrenceCount: 1,
        startDay: "2026-02-05",
      });
      const flexibleOverview = await commitmentsOverview(user);
      expect(flexibleOverview.summary.dueThisMonth).toBe(4500);
    } finally {
      vi.useRealTimers();
    }
  });
});
