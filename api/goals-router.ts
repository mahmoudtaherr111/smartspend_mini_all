import { z } from "zod";
import { router, authedProcedure, goalAnalysisProcedure } from "./middleware";
import { TRPCError } from "@trpc/server";
import { db } from "./queries/connection";
import { financialGoals, goalContributions, expenses, userBudgets } from "../db/schema";
import { goalFigures, savedByGoal } from "./services/goal-savings";
import { eq, and, desc, gte, lt, sql } from "drizzle-orm";
import { env } from "./lib/env";
import {
  assertAiBudget,
  clampOutputTokens,
  estimateTokensFromText,
  loadSystemConfig,
  trackAiTokens,
  asPlan,
  capRequestOutputTokens,
} from "./lib/ai-usage-policy";
import {
  getSmartProfile,
  summarizeProfileForAI,
} from "./services/user-profile-service";
import { invalidateFinanceUserCache } from "./services/finance-semantic-layer";
import { businessMonthRange } from "./lib/app-time";
import { ExpenseInputLimits } from "../contracts/constants";
import { getSystemSettings } from "./lib/settings-cache";
import { isPlanFeatureEnabled, planNumber } from "../contracts/plan-features";
import { recordModelCalls } from "./lib/ai-ledger";
import { resolveFeatureRoutes } from "./lib/feature-routes";
import { executeLlmChain, LlmChainError } from "./lib/llm-router";
import { spendingRowSql } from "./services/ledger-semantics";

const FREE_DESCRIPTION_MAX = 120;
/** The assistant saves longer notes than the form writes: editing such a goal keeps its note. */
const STORED_DESCRIPTION_MAX = 2_000;

type GoalOwner = { id: number; type: "oauth" | "local" };
const ownGoal = (user: GoalOwner, goalId: number) =>
  and(eq(financialGoals.id, goalId), eq(financialGoals.userId, user.id), eq(financialGoals.userType, user.type));

/** The newest contributions a goal's sheet lists; the saved total counts every one. */
const CONTRIBUTIONS_SHOWN = 200;
const ownContributions = (user: GoalOwner, goalId: number) =>
  and(eq(goalContributions.userId, user.id), eq(goalContributions.userType, user.type), eq(goalContributions.goalId, goalId));

const goalNotFound = () => new TRPCError({ code: "NOT_FOUND", message: "الهدف غير موجود" });

/** Whether the plan gets the AI goal analysis, which is what the upsell is about. */
async function hasGoalAnalysis(user: { plan?: string | null; role?: string | null }): Promise<boolean> {
  if (user.role === "admin") return true;
  const settings = await getSystemSettings().catch(() => ({} as Record<string, string>));
  return isPlanFeatureEnabled(settings, user.plan, "goal_analysis");
}

function isMissingGoalsTable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return (
    msg.includes("financial_goals") &&
    (msg.includes("doesn't exist") ||
      msg.includes("ER_NO_SUCH_TABLE") ||
      msg.includes("Failed query"))
  );
}

const PRO_UPSELL = {
  title: "أهداف أذكى مع SmartSpend Pro",
  bullets: [
    "خطة ادخار أسبوعية مولّدة بالذكاء الاصطناعي",
    "تنبيهات قبل تجاوز الهدف",
    "تحليل تقدم الهدف مقارنة بمصاريفك الفعلية",
  ],
  cta: "رقّي لـ Pro لفتح التحليل الكامل",
};

async function trackGoalTokens(
  userId: number,
  userType: "oauth" | "local",
  tokens: number,
  model?: string,
) {
  await trackAiTokens({ id: userId, type: userType }, tokens, "goal", model);
}

export const goalsRouter = router({
  list: authedProcedure.query(async ({ ctx }) => {
    try {
      const goals = await db
        .select()
        .from(financialGoals)
        .where(
          and(
            eq(financialGoals.userId, ctx.user.id),
            eq(financialGoals.userType, ctx.user.type),
          ),
        )
        .orderBy(desc(financialGoals.createdAt));

      const isPro = await hasGoalAnalysis(ctx.user);

      const saved = await savedByGoal(ctx.user.id, ctx.user.type, goals.map((goal) => goal.id));

      return {
        goals: goals.map((goal) => ({ ...goal, ...goalFigures(goal, saved.get(goal.id) ?? 0) })),
        isPro,
        upsell: isPro ? null : PRO_UPSELL,
      };
    } catch (err) {
      if (isMissingGoalsTable(err)) {
        const isPro = await hasGoalAnalysis(ctx.user);
        return {
          goals: [],
          isPro,
          upsell: isPro ? null : PRO_UPSELL,
        };
      }
      throw err;
    }
  }),

  create: authedProcedure
    .input(
      z.object({
        title: z.string().min(1).max(200),
        description: z.string().max(FREE_DESCRIPTION_MAX).optional(),
        targetAmount: z
          .number()
          .positive()
          .max(ExpenseInputLimits.amountMax)
          .optional(),
        targetDate: z.string().or(z.date()).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Active goals allowed on this plan (goals_active_limit_<plan>; 0 = no limit).
      const settings = await getSystemSettings().catch(() => ({} as Record<string, string>));
      const goalsLimit = ctx.user.role === "admin" ? 0 : planNumber(settings, ctx.user.plan, "goals_active_limit");

      if (goalsLimit > 0) {
        const existing = await db
          .select({ count: sql<number>`COUNT(*)` })
          .from(financialGoals)
          .where(
            and(
              eq(financialGoals.userId, ctx.user.id),
              eq(financialGoals.userType, ctx.user.type),
              eq(financialGoals.status, "active"),
            ),
          );
        const count = Number(existing[0]?.count || 0);
        if (count >= goalsLimit) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: `باقتك الحالية بتسمح بـ ${goalsLimit} أهداف نشطة بس. خلّص هدف أو غيّر باقتك عشان تضيف أهداف أكتر.`,
          });
        }
      }

      const [inserted] = await db.insert(financialGoals).values({
        userId: ctx.user.id,
        userType: ctx.user.type,
        title: input.title.trim(),
        description: input.description?.trim() || null,
        targetAmount: input.targetAmount ? String(input.targetAmount) : null,
        targetDate: input.targetDate ? new Date(input.targetDate) : null,
        status: "active",
      });

      await invalidateFinanceUserCache(ctx.user.id, ctx.user.type);

      return {
        id: Number((inserted as any)?.insertId || 0),
        success: true,
      };
    }),

  /** Changes a goal in place: its id, status, analysis, creation date and the budgets linked to it stay as they are. */
  update: authedProcedure
    .input(
      z.object({
        goalId: z.number().int().positive(),
        title: z.string().trim().min(1).max(200),
        description: z.string().max(STORED_DESCRIPTION_MAX).nullable(),
        targetAmount: z.number().positive().max(ExpenseInputLimits.amountMax).nullable(),
        targetDate: z.string().or(z.date()).nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const goal = await db.transaction(async (tx) => {
        const [found] = await tx.select({ id: financialGoals.id }).from(financialGoals).where(ownGoal(ctx.user, input.goalId)).limit(1).for("update");
        if (!found) throw goalNotFound();
        await tx
          .update(financialGoals)
          .set({
            title: input.title,
            description: input.description?.trim() || null,
            targetAmount: input.targetAmount === null ? null : String(input.targetAmount),
            targetDate: input.targetDate === null ? null : new Date(input.targetDate),
          })
          .where(ownGoal(ctx.user, input.goalId));
        const [changed] = await tx.select().from(financialGoals).where(ownGoal(ctx.user, input.goalId)).limit(1);
        return changed;
      });
      await invalidateFinanceUserCache(ctx.user.id, ctx.user.type);
      const saved = (await savedByGoal(ctx.user.id, ctx.user.type, [input.goalId])).get(input.goalId) ?? 0;
      return { success: true, goal: { ...goal, ...goalFigures(goal, saved) } };
    }),

  contributions: authedProcedure
    .input(z.object({ goalId: z.number().int().positive() }))
    .query(async ({ ctx, input }) =>
      db
        .select({ id: goalContributions.id, amount: goalContributions.amount, createdAt: goalContributions.createdAt })
        .from(goalContributions)
        .where(ownContributions(ctx.user, input.goalId))
        .orderBy(desc(goalContributions.id))
        .limit(CONTRIBUTIONS_SHOWN),
    ),

  /** Records money put aside. A request sent again with its id is stored once. */
  addContribution: authedProcedure
    .input(
      z.object({
        goalId: z.number().int().positive(),
        amount: z.number().positive().max(ExpenseInputLimits.amountMax),
        clientRequestId: z.string().min(8).max(64),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await db.transaction(async (tx) => {
        // The goal is held, so it is not deleted between the check and the write.
        const [goal] = await tx.select({ id: financialGoals.id }).from(financialGoals).where(ownGoal(ctx.user, input.goalId)).limit(1).for("update");
        if (!goal) throw goalNotFound();
        await tx
          .insert(goalContributions)
          .values({
            userId: ctx.user.id,
            userType: ctx.user.type,
            goalId: input.goalId,
            amount: input.amount.toFixed(2),
            clientRequestId: input.clientRequestId,
          })
          .onDuplicateKeyUpdate({ set: { clientRequestId: input.clientRequestId } });
      });
      await invalidateFinanceUserCache(ctx.user.id, ctx.user.type);
      return { success: true };
    }),

  removeContribution: authedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await db
        .delete(goalContributions)
        .where(
          and(
            eq(goalContributions.id, input.id),
            eq(goalContributions.userId, ctx.user.id),
            eq(goalContributions.userType, ctx.user.type),
          ),
        );
      await invalidateFinanceUserCache(ctx.user.id, ctx.user.type);
      return { success: true };
    }),

  analyze: goalAnalysisProcedure
    .input(z.object({ goalId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const [goal] = await db
        .select()
        .from(financialGoals)
        .where(
          and(
            eq(financialGoals.id, input.goalId),
            eq(financialGoals.userId, ctx.user.id),
            eq(financialGoals.userType, ctx.user.type),
          ),
        )
        .limit(1);

      if (!goal) throw goalNotFound();

      const profile = await getSmartProfile(ctx.user.id, ctx.user.type);
      const monthRange = businessMonthRange();
      const monthExpense = await db
        .select({ total: sql<number>`COALESCE(SUM(amount),0)` })
        .from(expenses)
        .where(
          and(
            eq(expenses.userId, ctx.user.id),
            eq(expenses.userType, ctx.user.type),
            spendingRowSql,
            gte(expenses.date, monthRange.start),
            lt(expenses.date, monthRange.endExclusive),
          ),
        );

      const saved = (await savedByGoal(ctx.user.id, ctx.user.type, [goal.id])).get(goal.id) ?? 0;
      const promptText = `هدف: ${goal.title}
وصف: ${goal.description || ""}
مبلغ مستهدف: ${goal.targetAmount || "غير محدد"}
تاريخ مستهدف: ${goal.targetDate || "غير محدد"}
المبلغ المحوّش لحد دلوقتي: ${saved}
مصاريف الشهر الحالي: ${monthExpense[0]?.total || 0}
ملف المستخدم: ${summarizeProfileForAI(profile)}`;

      const estimated = estimateTokensFromText(promptText) + 600;
      const budget = await assertAiBudget(ctx.user, "goal", estimated);
      const cfg = await loadSystemConfig();
      // The console's models for «تحليل الأهداف», then the server's Gemini key with the default model.
      const routes = await resolveFeatureRoutes("goal", ctx.user.plan, cfg.ai_model_pro || env.GEMINI_MODEL_PRO, cfg);
      const maxOut = clampOutputTokens(
        capRequestOutputTokens(
          asPlan(ctx.user.plan),
          "goal",
          budget.perRequestMax,
        ),
        budget.remaining,
        estimated,
      );

      const result = await executeLlmChain(routes, {
        systemPrompt: `أنت مستشار أهداف مالية Pro في SmartSpend.
أعد JSON فقط: plan (خطة 4-6 خطوات), weekly_actions (مصفوفة), alerts (تنبيهات), progress_percent (0-100), insight (فقرة واحدة).`,
        userPrompt: promptText,
        temperature: 0.5,
        maxOutputTokens: maxOut,
      }).catch((err: unknown) => {
        if (err instanceof LlmChainError) recordModelCalls(ctx.user, "goal", err.attempts, { tokens: 0 });
        throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "مش قادرين نحلل الهدف دلوقتي. جرّب كمان شوية.", cause: err });
      });
      const raw = result.text;
      const tokens = result.attemptTotals.totalTokens;
      await trackGoalTokens(ctx.user.id, ctx.user.type, tokens, result.route.model);
      recordModelCalls(ctx.user, "goal", result.attempts, { model: result.route.model, tokens, providerSlug: result.route.slug });

      let aiPlan: Record<string, unknown> = {};
      try {
        aiPlan = JSON.parse(
          raw
            .replace(/```json?/g, "")
            .replace(/```/g, "")
            .trim(),
        );
      } catch {
        aiPlan = { insight: raw.slice(0, 800), plan: [] };
      }

      await db
        .update(financialGoals)
        .set({
          aiPlan,
          lastAnalyzedAt: new Date(),
        })
        .where(
          and(
            eq(financialGoals.id, goal.id),
            eq(financialGoals.userId, ctx.user.id),
            eq(financialGoals.userType, ctx.user.type),
          ),
        );
      await invalidateFinanceUserCache(ctx.user.id, ctx.user.type);

      return { goalId: goal.id, analysis: aiPlan, tokensUsed: tokens };
    }),

  setStatus: authedProcedure
    .input(
      z.object({
        goalId: z.number(),
        status: z.enum(["active", "completed", "paused"]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [goal] = await db.select({ id: financialGoals.id }).from(financialGoals).where(ownGoal(ctx.user, input.goalId)).limit(1);
      if (!goal) throw goalNotFound();
      await db.update(financialGoals).set({ status: input.status }).where(ownGoal(ctx.user, input.goalId));
      await invalidateFinanceUserCache(ctx.user.id, ctx.user.type);
      return { success: true };
    }),

  delete: authedProcedure
    .input(z.object({ goalId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await db.transaction(async (tx) => {
        await tx
          .update(userBudgets)
          .set({ linkedGoalId: null })
          .where(
            and(
              eq(userBudgets.linkedGoalId, input.goalId),
              eq(userBudgets.userId, ctx.user.id),
              eq(userBudgets.userType, ctx.user.type),
            ),
          );
        const [removed] = await tx.delete(financialGoals).where(ownGoal(ctx.user, input.goalId));
        if (removed.affectedRows === 0) throw goalNotFound();
        await tx.delete(goalContributions).where(ownContributions(ctx.user, input.goalId));
      });
      await invalidateFinanceUserCache(ctx.user.id, ctx.user.type);
      return { success: true };
    }),
});
