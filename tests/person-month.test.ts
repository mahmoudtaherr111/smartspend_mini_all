/**
 * What is said about a person's month outside the report, against MySQL: the warning that spending passed the income,
 * the remark the chat and the call open with, the goal analysis, and the monthly inferences. All count the personal
 * ledger only, from payday to payday when there is a payday.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import type { Context } from "../api/context";
import { businessDateKey, shiftMonthKey } from "../api/lib/app-time";
import { setAiConsent } from "../api/lib/ai-consent";
import { goalsRouter } from "../api/goals-router";
import { checkUserBudgetExceeded } from "../api/notification-engine";
import { refreshMonthlyInferences } from "../api/profile-router";
import { db } from "../api/queries/connection";
import { getProactiveInsights } from "../api/services/finance-semantic-layer";
import { bumpFinanceCacheGen } from "../api/services/finance-semantic-layer/cache";
import { financialMonthKeyForDay, getFinancialMonthDayRange } from "../api/services/financial-month";
import { updateSmartProfile } from "../api/services/user-profile-service";
import { expenses, financialGoals, inAppNotifications, localUsers, monthlyBehaviorSnapshots, notificationLogs, notificationTemplates, userProfiles } from "../db/schema";

const asked = vi.hoisted(() => [] as string[]);
vi.mock("../api/lib/llm-router", async (original) => {
  const real = await original<typeof import("../api/lib/llm-router")>();
  return { ...real, executeLlmChain: (async (_routes: unknown, request: { userPrompt: string }) => {
    asked.push(request.userPrompt);
    const spent = { promptTokens: 10, completionTokens: 10, cachedTokens: 0, totalTokens: 20 };
    return { text: '{"plan":[],"insight":"تمام"}', ...spent, route: { slug: "test", model: "test-model" }, attempts: [], attemptTotals: spent };
  }) as unknown as typeof real.executeLlmChain };
});

const user = { userId: 88_982, userType: "local" as const };
const PAYDAY = 25;
const today = businessDateKey();
/** The cycle running now, and the two before it. */
const cycles = [0, -1, -2].map((back) => getFinancialMonthDayRange(shiftMonthKey(financialMonthKeyForDay(today, PAYDAY), back), PAYDAY));
const of = (table: typeof expenses | typeof userProfiles | typeof inAppNotifications | typeof notificationLogs | typeof monthlyBehaviorSnapshots | typeof financialGoals) =>
  and(eq(table.userId, user.userId), eq(table.userType, user.userType));

async function clean() {
  for (const table of [expenses, userProfiles, inAppNotifications, notificationLogs, monthlyBehaviorSnapshots, financialGoals]) await db.delete(table).where(of(table));
  await db.delete(localUsers).where(eq(localUsers.id, user.userId));
  await bumpFinanceCacheGen(user.userId, user.userType);
}

async function add(day: string, amount: number, over: Partial<typeof expenses.$inferInsert> = {}) {
  await db.insert(expenses).values({ ...user, type: "expense", amount: amount.toFixed(2), category: "أكل وشرب", subCategory: "عام", description: "تجربة", source: "manual",
    status: "confirmed", movement: over.type === "income" ? "in" : "out", date: new Date(`${day}T10:00:00Z`), ...over });
  await bumpFinanceCacheGen(user.userId, user.userType);
}

describe.runIf(process.env.RUN_DB_INTEGRATION === "1")("a person's month", () => {
  let template: number | null = null;
  beforeEach(async () => {
    await clean();
    asked.length = 0;
    await db.insert(localUsers).values({ id: user.userId, phone: "01088982000", password: "hash", name: "Month Tester" });
    await updateSmartProfile(user.userId, user.userType, { financialInfo: { averageMonthlyIncome: 5_000, salaryDay: PAYDAY, hasFixedSalary: true } });
    const [existing] = await db.select({ id: notificationTemplates.id }).from(notificationTemplates)
      .where(and(eq(notificationTemplates.eventType, "budget_exceeded"), eq(notificationTemplates.isActive, true))).limit(1);
    if (!existing) {
      const [made] = await db.insert(notificationTemplates).values({ name: "الصرف عدّى الدخل", eventType: "budget_exceeded", titleTemplateAr: "صرفك عدّى دخلك الشهر ده",
        bodyTemplateAr: "صرفت {{totalSpent}} جنيه، ودخلك المسجّل {{budgetLimit}}.", isActive: true });
      template = made.insertId;
    }
  });
  afterAll(async () => {
    await clean();
    if (template) await db.delete(notificationTemplates).where(inArray(notificationTemplates.id, [template]));
  });

  const warnings = () => db.select({ body: inAppNotifications.body }).from(inAppNotifications).where(of(inAppNotifications));

  it("warns that spending passed the income over the personal ledger and the person's own month only", async () => {
    await add(cycles[0].startDay, 1_000);
    await add(cycles[0].startDay, 9_000.5, { businessId: 77 });
    await add(cycles[1].endDay, 4_500);
    await checkUserBudgetExceeded(user.userId, user.userType);
    expect(await warnings()).toEqual([]);

    // The salary recorded this month is higher than the one stated.
    await add(cycles[0].startDay, 8_000, { type: "income", category: "مرتب" });
    await add(cycles[0].startDay, 6_000.5);
    await checkUserBudgetExceeded(user.userId, user.userType);
    expect(await warnings()).toEqual([]);

    await add(cycles[0].startDay, 3_000);
    await checkUserBudgetExceeded(user.userId, user.userType);
    await checkUserBudgetExceeded(user.userId, user.userType);
    const sent = await warnings();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toContain((10_000.5).toLocaleString("ar-EG"));
    expect(sent[0].body).toContain((8_000).toLocaleString("ar-EG"));
    expect(sent[0].body).not.toMatch(/\d/);
  });

  it("does not take a one-off sum for the month's income while the salary is still to come", async () => {
    await add(cycles[2].startDay, 5_600);
    for (const cycle of [cycles[1], cycles[0]]) {
      await add(cycle.startDay, 3_000, { type: "income", category: "هدية" });
      await add(cycle.startDay, 3_100);
    }
    await checkUserBudgetExceeded(user.userId, user.userType);
    expect(await warnings()).toEqual([]);
    expect((await getProactiveInsights(user)).map((item) => item.id)).toEqual(["expense_improved"]);

    // Everything that came in is near the stated income: it is the month's income.
    await add(cycles[1].endDay, 1_000, { type: "income", category: "هدية" });
    await add(cycles[1].endDay, 900);
    expect((await getProactiveInsights(user)).map((item) => item.id)).toEqual(["expense_improved", "income_burn_rate"]);
  });

  it("gives the goal analysis what Home shows for the month", async () => {
    await setAiConsent({ id: user.userId, type: user.userType }, true);
    await add(cycles[0].startDay, 1_000);
    await add(cycles[0].startDay, 8_000, { businessId: 77 });
    await add(cycles[1].endDay, 700);
    const [goal] = await db.insert(financialGoals).values({ ...user, title: "لابتوب", targetAmount: "20000", status: "active" });
    const caller = goalsRouter.createCaller({ user: { id: user.userId, type: user.userType, plan: "pro", role: "user", name: "Month Tester" }, language: "ar", ip: "127.0.0.1",
      req: new Request("http://localhost/api/trpc/goals.analyze"), resHeaders: new Headers() } as unknown as Context);
    await caller.analyze({ goalId: goal.insertId });
    expect(asked[0]).toContain("مصاريف الشهر الحالي: 1000\n");
  });

  it("opens with a remark about the last closed month only when its own figures say so", async () => {
    await add(cycles[2].startDay, 3_000);
    await add(cycles[1].startDay, 3_000);
    // A card payment, the shop's money and a gift change nothing about how the month was spent.
    await add(cycles[1].startDay, 11_000, { movementKind: "own_transfer", category: "تحويل" });
    await add(cycles[1].startDay, 9_000, { businessId: 77 });
    await add(cycles[1].startDay, 200, { type: "income", category: "هدية" });
    expect(await getProactiveInsights(user)).toEqual([]);

    await add(cycles[1].endDay, 1_500);
    const [first] = await getProactiveInsights(user);
    expect(first.id).toBe("expense_spike");
    expect(first.facts.map((fact) => fact.value)).toEqual([4_500, 3_000, 50]);
  });

  it("learns from the last whole month between two paydays", async () => {
    await add(cycles[2].startDay, 2_000);
    await add(cycles[1].startDay, 3_000);
    await add(cycles[1].endDay, 500);
    await add(cycles[0].startDay, 900);
    const { snapshot } = await refreshMonthlyInferences(user.userId, user.userType);
    expect(snapshot.totalExpense).toBe(3_500);
    expect(snapshot.inferredAttributes).toMatchObject({ expenseIncomeRatio: 70, monthOverMonthChange: 75 });
    const [row] = await db.select().from(monthlyBehaviorSnapshots).where(of(monthlyBehaviorSnapshots));
    expect([row.month, Number(row.totalExpense)]).toEqual([cycles[1].startDay.slice(0, 7), 3_500]);
  });
});
