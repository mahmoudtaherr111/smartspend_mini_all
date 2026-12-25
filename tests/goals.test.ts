import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "../api/queries/connection";
import { expenses, financialGoals, userBudgets, userProfiles } from "../db/schema";
import { goalsRouter } from "../api/goals-router";
import { getGoalFeasibility, getGoalProgress } from "../api/services/finance-semantic-layer/resolvers";
import { getMoneyPicture } from "../api/services/finance-semantic-layer/money-picture";
import { bumpFinanceCacheGen } from "../api/services/finance-semantic-layer/cache";
import { businessDateKey } from "../api/lib/app-time";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");

const ID = 88_971;
const contextOf = (type: "local" | "oauth" = "local") => ({ user: { id: ID, type, role: "user", plan: "free", email: "o@example.com", name: "Owner" } });
const caller = goalsRouter.createCaller(contextOf() as never);
const sameIdOtherAccount = goalsRouter.createCaller(contextOf("oauth") as never);

async function clean() {
  if (process.env.RUN_DB_INTEGRATION !== "1") return;
  await db.delete(financialGoals).where(eq(financialGoals.userId, ID));
  await db.delete(userBudgets).where(eq(userBudgets.userId, ID));
}

const storedGoal = async (id: number) => (await db.select().from(financialGoals).where(eq(financialGoals.id, id)).limit(1))[0];

describe("editing a saving goal", () => {
  beforeEach(clean);
  afterAll(clean);

  itWithDatabase("changes it in place, whatever the plan's limit of active goals", async () => {
    const [{ insertId: finished }] = await db.insert(financialGoals).values({
      userId: ID, userType: "local", title: "عمرة", description: "ن".repeat(139), targetAmount: "40000", status: "completed",
      aiPlan: { insight: "كمل" }, createdAt: new Date("2025-01-01T00:00:00Z"),
    });
    for (const title of ["لابتوب", "فرش", "سفر"]) await caller.create({ title, targetAmount: 1_000 });
    await db.insert(userBudgets).values({
      userId: ID, userType: "local", title: "أكل", monthlyLimit: "500", periodType: "monthly", linkedGoalId: finished, status: "active",
    } as typeof userBudgets.$inferInsert);

    const { goal } = await caller.update({
      goalId: finished, title: " عمرة رمضان ", description: "ن".repeat(139), targetAmount: 45_000, targetDate: "2027-02-01T00:00:00.000Z",
    });

    expect(goal).toMatchObject({ id: finished, title: "عمرة رمضان", targetAmount: "45000.00", status: "completed" });
    const kept = await storedGoal(finished);
    expect(kept.description).toHaveLength(139);
    expect(kept.aiPlan).toEqual({ insight: "كمل" });
    expect(kept.createdAt.toISOString()).toBe("2025-01-01T00:00:00.000Z");
    const [budget] = await db.select().from(userBudgets).where(and(eq(userBudgets.userId, ID), eq(userBudgets.userType, "local")));
    expect(budget.linkedGoalId).toBe(finished);
    expect((await caller.list()).goals).toHaveLength(4);

    // Saving with nothing changed is not an error, and a cleared note and date are cleared.
    await caller.update({ goalId: finished, title: "عمرة رمضان", description: null, targetAmount: 45_000, targetDate: null });
    await caller.update({ goalId: finished, title: "عمرة رمضان", description: null, targetAmount: 45_000, targetDate: null });
    expect(await storedGoal(finished)).toMatchObject({ description: null, targetDate: null });
    expect((await caller.setStatus({ goalId: finished, status: "completed" })).success).toBe(true);
  });

  itWithDatabase("answers an edit with what was put aside, and the month picture counts it", async () => {
    const { id } = await caller.create({ title: "لابتوب", targetAmount: 40_000 });
    await caller.addContribution({ goalId: id, amount: 36_000, clientRequestId: `edit-keeps-${id}` });

    const { goal } = await caller.update({ goalId: id, title: "لابتوب جديد", description: null, targetAmount: 45_000, targetDate: null });
    expect(goal).toMatchObject({ savedAmount: 36_000, remainingAmount: 9_000, monthlyNeeded: null });

    await bumpFinanceCacheGen(ID, "local");
    const picture = await getMoneyPicture({ userId: ID, userType: "local" });
    expect(picture.goals[0]).toMatchObject({ target: 45_000, saved: 36_000, remaining: 9_000 });
  });

  itWithDatabase("says so when the goal is gone or belongs to someone else", async () => {
    const { id } = await caller.create({ title: "عمرة", targetAmount: 1_000 });
    const change = { goalId: id, title: "x", description: null, targetAmount: 5, targetDate: null };
    for (const attempt of [
      () => sameIdOtherAccount.update(change),
      () => sameIdOtherAccount.setStatus({ goalId: id, status: "completed" }),
      () => sameIdOtherAccount.delete({ goalId: id }),
    ]) await expect(attempt()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await storedGoal(id)).toMatchObject({ title: "عمرة", status: "active" });

    await caller.delete({ goalId: id });
    for (const attempt of [
      () => caller.update(change),
      () => caller.setStatus({ goalId: id, status: "completed" }),
      () => caller.delete({ goalId: id }),
    ]) await expect(attempt()).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("goal feasibility and monthly surplus", () => {
  const FEAS_ID = 88_987;
  const feasCtx = { userId: FEAS_ID, userType: "local" as const };

  async function cleanFeas() {
    if (process.env.RUN_DB_INTEGRATION !== "1") return;
    await db.delete(expenses).where(and(eq(expenses.userId, FEAS_ID), eq(expenses.userType, "local")));
    await db.delete(financialGoals).where(and(eq(financialGoals.userId, FEAS_ID), eq(financialGoals.userType, "local")));
    await db.delete(userProfiles).where(and(eq(userProfiles.userId, FEAS_ID), eq(userProfiles.userType, "local")));
    await bumpFinanceCacheGen(FEAS_ID, "local");
  }

  beforeEach(cleanFeas);
  afterAll(cleanFeas);

  const add = (type: "income" | "expense", amount: number, date: string, businessId: number | null = null) => db.insert(expenses).values({
    userId: FEAS_ID, userType: "local", type, amount: amount.toFixed(2), category: type === "income" ? "مرتب" : "أكل وشرب",
    description: "بند", rawText: "بند", source: "manual", date: new Date(date), status: "confirmed", businessId,
  });
  /** Payday is the 21st, 15,000 comes in and two whole months left 1,000 each. */
  async function twoWholeMonths(businessId: number | null = null) {
    await db.insert(userProfiles).values({ userId: FEAS_ID, userType: "local", financialInfo: { hasFixedSalary: true, salaryDay: 21 } } as typeof userProfiles.$inferInsert);
    for (const [payday, spent] of [["2026-10-21", "2026-11-05"], ["2026-11-21", "2026-12-05"]]) {
      await add("income", 15_000, `${payday}T10:00:00Z`, businessId);
      await add("expense", 14_000, `${spent}T12:00:00Z`, businessId);
    }
    await add("income", 15_000, "2026-12-21T10:00:00Z", businessId);
  }
  const answers = async (day: string, businessId?: number) => {
    await bumpFinanceCacheGen(FEAS_ID, "local");
    const now = new Date(`${day}T12:00:00Z`);
    const ctx = { ...feasCtx, salaryDay: 21, referenceDate: now, ...(businessId ? { businessId } : {}) };
    return Promise.all([getGoalFeasibility(ctx, { period: "current_month", targetAmount: 30_000 }), getGoalProgress(ctx), getMoneyPicture(feasCtx, now)]);
  };

  itWithDatabase.each([
    ["on payday, with nothing spent", "2026-12-21", 0],
    ["the day after payday", "2026-12-22", 100],
    ["eight days in", "2026-12-28", 1_500],
  ])("says what whole months leave %s", async (_when, day, spent) => {
    await twoWholeMonths();
    await db.insert(financialGoals).values({ userId: FEAS_ID, userType: "local", title: "لابتوب", targetAmount: "30000.00", status: "active" });
    if (spent) await add("expense", spent, `${day}T10:00:00Z`);
    const [feasibility, progress, picture] = await answers(day);
    expect(feasibility).toMatchObject({ monthlyCapacity: 1_000, estimatedMonths: 30, feasibilityRating: "challenging" });
    expect(progress.goals[0]).toMatchObject({ estimatedMonthlyCapacity: 1_000, estimatedMonthsNeeded: 30 });
    expect(picture).toMatchObject({ monthlyCapacity: 1_000, capacityFrom: "whole_months" });
    expect(picture.goals[0].months).toBe(30);
  });

  itWithDatabase("says a business's whole months, not what is left of the running one", async () => {
    await twoWholeMonths(7_001);
    expect((await answers("2026-12-22", 7_001))[0]).toMatchObject({ monthlyCapacity: 1_000, estimatedMonths: 30 });
  });

  itWithDatabase("does not guess before a month is known, then projects the running one with its unpaid bills", async () => {
    await add("income", 15_000, "2026-12-01T10:00:00Z");
    await add("expense", 100, "2026-12-01T12:00:00Z");
    const [early] = await answers("2026-12-02");
    expect(early).toMatchObject({ monthlyCapacity: null, estimatedMonths: null, feasibilityRating: "unknown" });
    await db.insert(userProfiles).values({ userId: FEAS_ID, userType: "local", financialInfo: { hasFixedSalary: false } } as typeof userProfiles.$inferInsert);
    await add("expense", 4_400, "2026-12-09T12:00:00Z");
    // Ten days of 450 a day over 31 days: 13,950.
    const [feasibility, , picture] = await answers("2026-12-10");
    expect(feasibility).toMatchObject({ monthlyCapacity: 1_050, estimatedMonths: 29, feasibilityRating: "challenging" });
    expect(picture.capacityFrom).toBe("this_month");
  });

  itWithDatabase("keeps monthly capacity negative on a deficit and rates it challenging", async () => {
    const todayKey = businessDateKey(new Date("2026-12-20T12:00:00Z"));
    const refDate = new Date(`${todayKey}T12:00:00Z`);
    await db.insert(expenses).values([
      {
        userId: FEAS_ID, userType: "local", type: "income", amount: "5000.00",
        category: "مرتب", description: "مرتب", rawText: "مرتب 5000", source: "manual",
        date: new Date("2026-12-01T10:00:00Z"), status: "confirmed",
      },
      {
        userId: FEAS_ID, userType: "local", type: "expense", amount: "8000.00",
        category: "سكن", description: "إيجار", rawText: "إيجار 8000", source: "manual",
        date: new Date("2026-12-02T10:00:00Z"), status: "confirmed",
      },
    ]);
    await bumpFinanceCacheGen(FEAS_ID, "local");

    const feasibility = await getGoalFeasibility(
      { ...feasCtx, referenceDate: refDate },
      { period: "current_month", targetAmount: 10_000 },
    );

    expect(feasibility.monthlyCapacity).toBeLessThan(0);
    expect(feasibility.monthlyCapacity).toBe(-3000);
    expect(feasibility.estimatedMonths).toBeNull();
    expect(feasibility.feasibilityRating).toBe("challenging");
  });
});
