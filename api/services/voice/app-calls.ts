/**
 * The call's writes and parses go through the app's own tRPC procedures, as the signed-in user, so a spoken
 * expense is exactly a typed one: `ai.parseExpense` (plan and quota checks, Understanding, its log),
 * `expense.batchCreate` (ownership checks, idempotency by clientRequestId, rollups, streak, caches, budget alerts),
 * `expense.delete` and `budget.list`. The router is passed in by the server entry point, which keeps this module
 * out of the router's import graph.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, inArray } from "drizzle-orm";
import { expenses, localUsers, pendingClarifications, users } from "../../../db/schema";
import type { Context, UnifiedUser } from "../../context";
import { db } from "../../queries/connection";
import type { AppRouter } from "../../router";
import type { CallIdentity } from "./gateway/call-session";
import type { BudgetStatus, DebtStanding, InstallmentStanding, ParseOutcome, RemovedEntry, SeasonSpending, VoiceAppCalls } from "./brain/tools/types";
import { SEASON_IDS, type SeasonId } from "../../lib/seasons";
import { businessDateKey } from "../../lib/app-time";
import { costAtRates, PUBLISHED_RATES, ratesFor } from "../../lib/ai-pricing";
import { financeCacheKey, withFinanceCache } from "../finance-semantic-layer/cache";
import { directionToSave, personToSave } from "../../../contracts/expense-save";
import { financialMovement } from "../../../contracts/ledger-movement";
import { applyPurposeCountDeltasInTx, createLedgerEntry, invalidateLedgerCaches, ledgerEntriesByRequestId, ledgerRowKey } from "../ledger-writer";

type Caller = ReturnType<AppRouter["createCaller"]>;

export async function unifiedUser(
  identity: CallIdentity,
): Promise<UnifiedUser> {
  if (identity.userType === "oauth") {
    const [row] = await db.select().from(users).where(eq(users.id, identity.userId)).limit(1);
    if (!row) throw new Error("voice_user_missing");
    return { id: row.id, name: row.name, email: row.email, avatar: row.avatar, role: row.role as UnifiedUser["role"], plan: row.plan as UnifiedUser["plan"], type: "oauth" };
  }
  const [row] = await db.select().from(localUsers).where(eq(localUsers.id, identity.userId)).limit(1);
  if (!row) throw new Error("voice_user_missing");
  return {
    id: row.id, name: row.name, email: row.email, avatar: row.avatar,
    role: row.role as UnifiedUser["role"], plan: row.plan as UnifiedUser["plan"], type: "local", phone: row.phone,
  };
}

export function createVoiceAppCalls(router: {
  createCaller(ctx: Context): Caller;
}): VoiceAppCalls {
  const callerFor = async (identity: CallIdentity) =>
    router.createCaller({ user: await unifiedUser(identity), req: new Request("http://internal/voice-call"), ip: "voice-call" });

  return {
    async parseExpense(identity, text, scope): Promise<ParseOutcome> {
      const caller = await callerFor(identity);
      const isText = scope?.channel === "chat" || scope?.channel === "whatsapp";
      const result = await caller.ai.parseExpense({
        text,
        // A voice note's words are speech even in a text channel: the reader asks about a name it may have misheard.
        inputChannel: isText && !scope?.spoken ? "text" : "voice",
        skipRestatementClarification: true,
        ...(scope?.businessId ? { businessMode: true } : {}),
      });
      const trace = result.trace;
      let costUsd: number | undefined;
      if (trace?.model && trace.totalTokens > 0) {
        const completionTokens = Math.max(0, trace.totalTokens - trace.inputTokens);
        const rates = (await ratesFor(trace.provider || "gemini", trace.model).catch(() => null))
          ?? (() => {
            const pub = PUBLISHED_RATES[trace.model] ?? PUBLISHED_RATES["gemini-3.5-flash-lite"];
            return pub ? { input: pub.input, output: pub.output, cached: pub.cached ?? pub.input, source: "published" as const } : null;
          })();
        if (rates) {
          costUsd = costAtRates(rates, {
            promptTokens: trace.inputTokens,
            completionTokens,
            cachedTokens: trace.cachedTokens,
          });
        }
      }
      return {
        decision: result.decision,
        // The same fields the expense form saves (contracts/expense-save.ts): a refund keeps its direction, a
        // loan or gam3eya its way, a purpose its person.
        items: result.items.map((item) => ({
          amount: Number(item.amount),
          ...("readingItemId" in item && typeof item.readingItemId === "string" ? { readingItemId: item.readingItemId } : {}),
          type: String(item.type ?? "expense"),
          category: item.category,
          subCategory: item.subCategory,
          description: item.description,
          date: item.date,
          direction: directionToSave(item),
          ...personToSave(item),
        })),
        clarificationQuestion: result.clarificationQuestion,
        noticeOnly: result.noticeOnly,
        ...(result.restateSentence ? { restateSentence: true } : {}),
        clarificationId: result.clarificationId,
        classificationLogId: result.classificationLogId,
        ...(costUsd && costUsd > 0 ? { costUsd } : {}),
      };
    },

    async saveExpenses(identity, items, options) {
      const caller = await callerFor(identity);
      const isText = options?.channel === "chat" || options?.channel === "whatsapp";
      const businessIds = [
        ...new Set(
          items
            .map((item) => item.businessId)
            .filter((id): id is number => id !== undefined),
        ),
      ];
      if (businessIds.length) {
        const { business } = await caller.business.get();
        if (
          businessIds.length !== 1 ||
          !business ||
          business.isActive === false ||
          business.id !== businessIds[0]
        )
          throw new Error("voice_business_unavailable");
      }
      const result = await caller.expense.batchCreate(
        items.map((item) => ({
          amount: item.amount,
          type: item.type as "expense",
          category: item.category,
          subCategory: item.subCategory,
          description: item.description,
          rawText: item.rawText,
          source: isText ? ("ai_parsed" as const) : ("voice" as const),
          date: item.date,
          classificationLogId: item.classificationLogId,
          readingItemId: item.readingItemId,
          clientRequestId: item.clientRequestId,
          direction: item.direction,
          personName: item.personName,
          personRelationship: item.personRelationship,
          ...(item.businessId ? { businessId: item.businessId } : {}),
        })),
      );
      // Saved by an earlier try whose answer was lost: that try may have stopped before the cached figures were dropped.
      if ("duplicate" in result && result.duplicate) await invalidateLedgerCaches(identity.userId, identity.userType);
      // The procedure answers with a count; the ids are what "undo" needs, found by the request ids it stored, in the
      // order of the items (a receipt's line N is the entry with id N, so one line can be corrected alone).
      const rows = await db.select({ id: expenses.id, clientRequestId: expenses.clientRequestId }).from(expenses).where(and(
        eq(expenses.userId, identity.userId),
        eq(expenses.userType, identity.userType),
        inArray(expenses.clientRequestId, items.map((item) => item.clientRequestId)),
      ));
      const byRequest = new Map(rows.map((row) => [row.clientRequestId, row.id]));
      const ordered = items.map((item) => byRequest.get(item.clientRequestId)).filter((id): id is number => id !== undefined);
      return { ids: ordered.length === rows.length ? ordered : rows.map((row) => row.id) };
    },

    async updateExpense(identity, id, change) {
      const caller = await callerFor(identity);
      await caller.expense.update({
        id,
        ...(change.amount !== undefined ? { amount: change.amount } : {}),
        ...(change.date ? { date: change.date } : {}),
      });
    },

    async savedExpenses(identity, clientRequestIds) {
      const rows = await ledgerEntriesByRequestId({ userId: identity.userId, userType: identity.userType }, clientRequestIds);
      const byRequest = new Map(rows.map((row) => [row.clientRequestId, row.id]));
      const ids = clientRequestIds.map((key) => byRequest.get(key)).filter((id): id is number => id !== undefined);
      if (ids.length) await invalidateLedgerCaches(identity.userId, identity.userType);
      return ids;
    },

    async deleteExpenses(identity, ids) {
      const caller = await callerFor(identity);
      const rows = ids.length
        ? await db.select().from(expenses).where(and(
            eq(expenses.userId, identity.userId),
            eq(expenses.userType, identity.userType),
            inArray(expenses.id, ids),
          ))
        : [];
      let deleted = 0;
      for (const id of ids) {
        try {
          await caller.expense.delete({ id });
        } catch (error) {
          // Already gone (the same undo answered twice, or removed from the app meanwhile): what was asked for holds.
          if (!(error instanceof TRPCError && error.code === "NOT_FOUND")) throw error;
        }
        deleted += 1;
      }
      return { deleted, rows: rows as RemovedEntry[] };
    },

    async restoreExpense(identity, removed) {
      const owner = { userId: identity.userId, userType: identity.userType };
      const row = removed as unknown as Omit<typeof expenses.$inferSelect, "date"> & { date: string | Date };
      const metadata = (row.parsedMetadata ?? null) as Record<string, unknown> | null;
      const financial = financialMovement({ ...row, date: undefined } as Parameters<typeof financialMovement>[0]);
      const { id, existing } = await createLedgerEntry(owner, {
        type: row.type,
        amount: Math.abs(Number(row.amount)),
        direction: row.type === "expense" && Number(row.amount) < 0
          ? "incoming"
          : metadata?.direction === "incoming" || metadata?.direction === "outgoing" ? metadata.direction : undefined,
        movementKind: financial?.kind,
        counterWalletId: financial?.counterWalletId,
        category: row.category,
        subCategory: row.subCategory,
        description: row.description ?? "",
        rawText: row.rawText,
        placeHint: row.placeHint,
        paymentMethod: row.paymentMethod,
        source: row.source ?? "manual",
        date: new Date(row.date),
        contactId: row.contactId,
        classificationLogId: row.classificationLogId,
        businessId: row.businessId,
        walletId: row.walletId,
        keepWallet: true,
        parsedMetadata: metadata,
        matchCommitments: true,
        // One key per removed entry: the undo tapped twice brings it back once.
        clientRequestId: `undel:${row.id}`,
      }, { countsForStreak: false });
      if (!id) throw new Error("restore_failed");
      if (!existing) {
        // A purpose the person chose by hand is kept as it was, also where the category alone would not name it.
        await db.transaction(async (tx) => {
          const own = and(eq(expenses.id, id), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
          const [inserted] = await tx.select().from(expenses).where(own).limit(1).for("update");
          if (!inserted) return;
          if (
            inserted.purposeVersion === row.purposeVersion &&
            inserted.purposeCategoryId === row.purposeCategoryId &&
            inserted.purposeSubId === row.purposeSubId
          ) {
            return;
          }
          await tx
            .update(expenses)
            .set({ purposeVersion: row.purposeVersion, purposeCategoryId: row.purposeCategoryId, purposeSubId: row.purposeSubId })
            .where(ledgerRowKey(inserted));
          await applyPurposeCountDeltasInTx(tx, owner, [
            { row: inserted, delta: -1 },
            {
              row: {
                ...inserted,
                purposeVersion: row.purposeVersion,
                purposeCategoryId: row.purposeCategoryId,
                purposeSubId: row.purposeSubId,
              },
              delta: 1,
            },
          ]);
        });
      }
      return { id };
    },

    async listBudgets(identity): Promise<BudgetStatus[]> {
      // Cached like the finance layer's answers: any budget or expense write bumps the user's generation and drops it.
      const key = financeCacheKey(identity.userId, identity.userType, "voice_budgets", "now");
      return withFinanceCache(key, 60, async () => {
        const caller = await callerFor(identity);
        const { budgets } = await caller.budget.list();
        return budgets
          .filter((budget) => budget.status === "active" || budget.status === "paused")
          .map((budget) => ({
            id: Number(budget.id),
            status: budget.status === "paused" ? ("paused" as const) : ("active" as const),
            title: budget.title,
            category: budget.category,
            limit: Number(budget.monthlyLimit),
            spent: Number(budget.currentSpent),
            percent: Number(budget.percentage),
            exceeded: Boolean(budget.isExceeded),
          }));
      });
    },

    async debts(identity): Promise<DebtStanding> {
      const key = financeCacheKey(identity.userId, identity.userType, "voice_debts", "now");
      return withFinanceCache(key, 60, async () => {
        const caller = await callerFor(identity);
        const result = await caller.expense.getDebtBalances();
        return {
          people: result.balances.map((entry) => ({
            name: entry.name,
            contactId: entry.contactId,
            balance: entry.balance,
            lent: entry.lent,
            received: entry.received,
            count: entry.count,
            lastDate: businessDateKey(new Date(entry.lastDate)),
          })),
          owedToYou: result.owedToYou,
          youOwe: result.youOwe,
          gam3eya: result.gam3eya,
        };
      });
    },

    async installments(identity): Promise<InstallmentStanding[]> {
      const key = financeCacheKey(identity.userId, identity.userType, "voice_installments", "now");
      return withFinanceCache(key, 60, async () => {
        const caller = await callerFor(identity);
        const plans = await caller.expense.listInstallmentPlans();
        return plans.map((plan) => ({
          title: plan.title,
          keyword: plan.keyword,
          monthlyAmount: plan.monthlyAmount,
          totalInstallments: plan.totalInstallments,
          paid: plan.paid,
          remaining: plan.remaining,
          remainingAmount: plan.remainingAmount,
          countedBy: plan.countedBy,
        }));
      });
    },

    async updateBudget(identity, budgetId, change) {
      const caller = await callerFor(identity);
      await caller.budget.update({ budgetId, ...change });
    },

    async createBudget(identity, input) {
      const caller = await callerFor(identity);
      const result = await caller.budget.create({
        title: input.title,
        ...(input.category ? { category: input.category } : {}),
        monthlyLimit: input.monthlyLimit,
        ...(input.linkedGoalId ? { linkedGoalId: input.linkedGoalId } : {}),
      });
      return { budgetId: Number(result.budgetId) };
    },

    async createWallet(identity, input) {
      const caller = await callerFor(identity);
      const result = await caller.wallet.createWallet(input);
      return { walletId: Number(result.insertId) };
    },

    async updateWallet(identity, input) {
      const caller = await callerFor(identity);
      await caller.wallet.updateWallet(input);
    },

    async createCommitment(identity, input) {
      const caller = await callerFor(identity);
      const result = await caller.commitments.create(input as Parameters<Caller["commitments"]["create"]>[0]);
      return { id: Number((result as { id: number }).id) };
    },

    async business(identity) {
      const caller = await callerFor(identity);
      try {
        const { business } = await caller.business.get();
        return business && business.isActive !== false ? { id: business.id, name: business.name } : "none";
      } catch (error) {
        // The business screen's own gate: the plan has no businesses.
        if (error instanceof TRPCError && error.code === "FORBIDDEN") return "not_in_plan";
        throw error;
      }
    },

    async season(identity, season, year): Promise<SeasonSpending | null> {
      if (!(SEASON_IDS as readonly string[]).includes(season)) return null;
      const key = financeCacheKey(identity.userId, identity.userType, "voice_season", `${season}:${year ?? "latest"}`);
      return withFinanceCache(key, 120, async () => {
        const caller = await callerFor(identity);
        try {
          const result = await caller.expense.getSeasonSpending({ season: season as SeasonId, ...(year ? { year } : {}) });
          return {
            label: result.label,
            startDay: result.startDay,
            endDay: result.endDay,
            total: result.total,
            count: result.count,
            byCategory: result.byCategory.map((row) => ({ category: row.category, amount: row.amount })),
            previous: result.previous,
          };
        } catch (error) {
          // The procedure says NOT_FOUND for a season it has no dates for; anything else is a failure to say as one.
          if (error instanceof Error && "code" in error && (error as { code?: string }).code === "NOT_FOUND") return null;
          throw error;
        }
      });
    },

    async answerProfileQuestion(identity, key, value, skipped) {
      const caller = await callerFor(identity);
      await caller.profile.submitOnboardingAnswer({ key, value: skipped ? undefined : (value as never), skipped });
    },

    async dismissClarification(identity, clarificationId) {
      await db.update(pendingClarifications).set({ status: "resolved" }).where(and(
        eq(pendingClarifications.id, clarificationId),
        eq(pendingClarifications.userId, identity.userId),
        eq(pendingClarifications.userType, identity.userType),
        eq(pendingClarifications.status, "pending"),
      ));
    },

    async waitingEntry(identity, clarificationId) {
      const [row] = await db
        .select({ words: pendingClarifications.originalText, context: pendingClarifications.contextData })
        .from(pendingClarifications)
        .where(and(
          eq(pendingClarifications.id, clarificationId),
          eq(pendingClarifications.userId, identity.userId),
          eq(pendingClarifications.userType, identity.userType),
          eq(pendingClarifications.status, "pending"),
        ))
        .limit(1);
      if (!row) return null;
      const restate = (row.context as { restateSentence?: boolean } | null)?.restateSentence === true;
      return { words: String(row.words ?? ""), ...(restate ? { restateSentence: true as const } : {}) };
    },
  };
}
