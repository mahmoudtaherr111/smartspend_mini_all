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

  itWithDatabase("uses the projected monthly capacity rather than raw running-month cash left", async () => {
    // Day 2 of a 31-day month: 15,000 income and 900 variable spending in 2 days (450/day * 31 = 13,950 -> 1,050/mo surplus)
    const refDate = new Date("2026-12-02T12:00:00Z");
    await db.insert(expenses).values([
      {
        userId: FEAS_ID, userType: "local", type: "income", amount: "15000.00",
        category: "مرتب", description: "مرتب", rawText: "مرتب 15000", source: "manual",
        date: new Date("2026-12-01T10:00:00Z"), status: "confirmed",
      },
      {
        userId: FEAS_ID, userType: "local", type: "expense", amount: "450.00",
        category: "أكل وشرب", description: "أكل", rawText: "أكل 450", source: "manual",
        date: new Date("2026-12-01T12:00:00Z"), status: "confirmed",
      },
      {
        userId: FEAS_ID, userType: "local", type: "expense", amount: "450.00",
        category: "أكل وشرب", description: "أكل", rawText: "أكل 450", source: "manual",
        date: new Date("2026-12-02T10:00:00Z"), status: "confirmed",
      },
    ]);
    await db.insert(financialGoals).values({
      userId: FEAS_ID, userType: "local", title: "لابتوب", targetAmount: "30000.00", status: "active",
    });
    await bumpFinanceCacheGen(FEAS_ID, "local");

    const ctxWithRef = { ...feasCtx, referenceDate: refDate };
    const [picture, feasibility, progress] = await Promise.all([
      getMoneyPicture(feasCtx, refDate),
      getGoalFeasibility(ctxWithRef, { period: "current_month", targetAmount: 30_000 }),
      getGoalProgress(ctxWithRef),
    ]);

    expect(picture.monthlyCapacity).toBe(1050);
    expect(feasibility.monthlyCapacity).toBe(1050);
    expect(feasibility.estimatedMonths).toBe(29);
    expect(feasibility.feasibilityRating).toBe("challenging");
    expect(progress.goals[0]?.estimatedMonthlyCapacity).toBe(1050);
    expect(progress.goals[0]?.estimatedMonthsNeeded).toBe(29);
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
