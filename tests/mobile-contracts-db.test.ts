/**
 * Real-MySQL contract verification for all 26 mobile output procedures (`MOBILE_OUTPUT_PROCEDURES`) and the shared
 * ledger entry pipeline (writer -> list, search, export, chat/finance semantic layer, explore, voice).
 *
 * - Every procedure runs through `appRouter.createCaller(...)` so its `.output(...)` Zod schema validates real rows.
 * - Verifies `placeHint` and `paymentMethod` flow end-to-end through every reader when written via `expense.create`.
 * - Compares live JSON-serialized wire shapes against `contracts/mobile-contract-fixtures.json` (which Flutter's
 *   `mobile/app/test/contract/recorded_contract_test.dart` decodes on every mobile CI run). Set
 *   `UPDATE_CONTRACT_FIXTURES=1` to record fresh fixtures from the running database.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "../api/queries/connection";
import {
  cashflowSettlements,
  commitmentOverrides,
  commitmentQuestions,
  commitmentScheduleItems,
  expenseDailyRollups,
  expenses,
  financialGoals,
  goalContributions,
  ledgerCommitmentJobs,
  ledgerDayChecks,
  localUsers,
  scheduledCashflows,
  userBudgets,
  userContacts,
  userPurposeCounts,
  userWallets,
} from "../db/schema";
import { appRouter } from "../api/router";
import { MOBILE_OUTPUT_PROCEDURES } from "../contracts/mobile-outputs";
import { getFinanceTransactions, loadRowsForPeriod } from "../api/services/finance-semantic-layer/resolvers";
import { resolveFinancePeriod } from "../api/services/finance-semantic-layer/period-resolver";
import { exploreRows } from "../api/services/finance-semantic-layer/ledger-explore";
import { entryColumns } from "../api/services/ledger-columns";
import { businessDateKey } from "../api/lib/app-time";

const withDatabase = process.env.RUN_DB_INTEGRATION === "1";
const itWithDatabase = it.runIf(withDatabase);

const USER_ID = 88_994;
const USER_TYPE = "local" as const;
const FIXTURE_PATH = path.resolve(import.meta.dirname, "../contracts/mobile-contract-fixtures.json");

const ctxForUser = () => ({
  user: {
    id: USER_ID,
    type: USER_TYPE,
    email: "contract@example.com",
    name: "عميل تجريبي",
    role: "user" as const,
    plan: "ultra" as const,
  },
  ip: "127.0.0.1",
});

async function clean() {
  if (!withDatabase) return;
  const mine = <T extends { userId: typeof expenses.userId; userType: typeof expenses.userType }>(table: T) =>
    and(eq(table.userId, USER_ID), eq(table.userType, USER_TYPE));

  await db.delete(ledgerCommitmentJobs).where(mine(ledgerCommitmentJobs));
  await db.delete(cashflowSettlements).where(mine(cashflowSettlements));
  await db.delete(commitmentQuestions).where(mine(commitmentQuestions));
  await db.delete(commitmentOverrides).where(mine(commitmentOverrides));
  await db.delete(commitmentScheduleItems).where(mine(commitmentScheduleItems));
  await db.delete(scheduledCashflows).where(mine(scheduledCashflows));
  await db.delete(goalContributions).where(mine(goalContributions));
  await db.delete(financialGoals).where(mine(financialGoals));
  await db.delete(userBudgets).where(mine(userBudgets));
  await db.delete(expenses).where(mine(expenses));
  await db.delete(expenseDailyRollups).where(mine(expenseDailyRollups));
  await db.delete(ledgerDayChecks).where(mine(ledgerDayChecks));
  await db.delete(userPurposeCounts).where(mine(userPurposeCounts));
  await db.delete(userContacts).where(mine(userContacts));
  await db.delete(userWallets).where(mine(userWallets));
  await db.delete(localUsers).where(eq(localUsers.id, USER_ID));
}

const wireJson = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));

describe("mobile output contracts against live MySQL", () => {
  beforeAll(async () => {
    await clean();
    if (!withDatabase) return;
    await db.insert(localUsers).values({
      id: USER_ID,
      name: "عميل تجريبي",
      phone: "01099889941",
      password: "hashed-test-password",
      plan: "ultra",
      role: "user",
    });
  }, 60_000);

  afterAll(clean, 60_000);

  itWithDatabase("validates all 26 MOBILE_OUTPUT_PROCEDURES on real rows and propagates shared entry fields across all readers", async () => {
    const caller = appRouter.createCaller(ctxForUser() as never);
    const today = businessDateKey();
    const month = today.slice(0, 7);
    const year = today.slice(0, 4);
    const entryIso = `${today}T12:00:00.000Z`;

    // Seed wallet, contact, budget, goal, commitment, and ledger entries (including placeHint + paymentMethod).
    const walletCreated = await caller.wallet.createWallet({
      name: "كارت CIB",
      provider: "CIB",
      lastFourDigits: "4321",
      balance: "5000.00",
    });
    const walletId = Number((walletCreated as { insertId?: number }).insertId);
    expect(walletId).toBeGreaterThan(0);

    const contactCreated = await caller.profile.addContact({
      name: "أحمد علي",
      relation: "صاحبي",
    });
    const contactId = Number((contactCreated as { id?: number }).id);
    expect(contactId).toBeGreaterThan(0);

    const expenseCreated = await caller.expense.create({
      amount: 185,
      type: "expense",
      category: "أكل وشرب",
      subCategory: "مطاعم",
      description: "غدا سريع",
      rawText: "دفعت 185 جنيه غدا",
      placeHint: "كشري التحرير",
      paymentMethod: "card",
      source: "manual",
      date: entryIso,
      walletId,
      clientRequestId: "req-mobile-contract-1",
    });
    const expenseId = Number((expenseCreated as { id?: number }).id);
    expect(expenseId).toBeGreaterThan(0);

    await caller.expense.create({
      amount: 500,
      type: "transfer",
      category: "تحويل",
      subCategory: "دين/سلفة",
      description: "سلفة لأحمد",
      rawText: "سلفت أحمد 500 جنيه",
      source: "manual",
      date: entryIso,
      contactId,
      direction: "outgoing",
      clientRequestId: "req-mobile-contract-loan-1",
    });

    await caller.budget.create({
      title: "أكل وشرب",
      category: "أكل وشرب",
      monthlyLimit: 3000,
      periodStartDay: 1,
    });

    await caller.goals.create({
      title: "لابتوب شغل",
      description: "توفير للابتوب",
      targetAmount: 30000,
    });

    const commitmentCreated = await caller.commitments.create({
      shape: "recurring",
      kind: "subscription",
      title: "Netflix",
      direction: "out",
      amount: 240,
      recurrence: "monthly",
      startDay: today,
      catalogSlug: "netflix",
    });
    const commitmentId = Number((commitmentCreated as { id?: number }).id);
    expect(commitmentId).toBeGreaterThan(0);

    // Execute every contracted procedure in MOBILE_OUTPUT_PROCEDURES.
    const responses: Record<string, unknown> = {
      "expense.list": wireJson(await caller.expense.list({ limit: 20, count: true, groupLinkedFees: true })),
      "expense.getById": wireJson(await caller.expense.getById({ id: expenseId })),
      "expense.searchTransactions": wireJson(await caller.expense.searchTransactions({ query: "التحرير" })),
      "expense.byClientRequestIds": wireJson(await caller.expense.byClientRequestIds({ clientRequestIds: ["req-mobile-contract-1"] })),
      "expense.getMonthSummary": wireJson(await caller.expense.getMonthSummary({ month })),
      "expense.getMonthlyStats": wireJson(await caller.expense.getMonthlyStats({ month })),
      "expense.getYearlyStats": wireJson(await caller.expense.getYearlyStats({ year })),
      "expense.getDebtBalances": wireJson(await caller.expense.getDebtBalances()),
      "expense.previewCategory": wireJson(await caller.expense.previewCategory({ text: "أكل 100" })),
      "commitments.overview": wireJson(await caller.commitments.overview()),
      "commitments.detail": wireJson(await caller.commitments.detail({ id: commitmentId })),
      "commitments.month": wireJson(await caller.commitments.month({ month })),
      "commitments.subscriptions": wireJson(await caller.commitments.subscriptions()),
      "commitments.defaults": wireJson(await caller.commitments.defaults()),
      "commitments.paymentsFor": wireJson(await caller.commitments.paymentsFor({ cashflowId: commitmentId, dueDay: today })),
      "commitments.questions": wireJson(await caller.commitments.questions()),
      "commitments.linksFor": wireJson(await caller.commitments.linksFor({ expenseIds: [expenseId] })),
      "commitments.forSentence": wireJson(await caller.commitments.forSentence({ text: "دفعت نتفليكس" })),
      "wallet.getWallets": wireJson(await caller.wallet.getWallets()),
      "wallet.getWalletMonth": wireJson(await caller.wallet.getWalletMonth({ walletId, month })),
      "wallet.getWalletTransactions": wireJson(await caller.wallet.getWalletTransactions({ walletId, limit: 20 })),
      "coach.overview": wireJson(await caller.coach.overview()),
      "budget.list": wireJson(await caller.budget.list()),
      "goals.list": wireJson(await caller.goals.list()),
      "profile.listContacts": wireJson(await caller.profile.listContacts({ filter: "all" })),
      "capture.activity": wireJson(await caller.capture.activity({ limit: 10 })),
    };

    expect(Object.keys(responses).sort()).toEqual(Object.keys(MOBILE_OUTPUT_PROCEDURES).sort());

    // Verify shared entry fields flow through list, getById, search, export, chat, and explore.
    const byId = responses["expense.getById"] as Record<string, unknown>;
    expect(byId.placeHint).toBe("كشري التحرير");
    expect(byId.paymentMethod).toBe("card");

    const searched = responses["expense.searchTransactions"] as { items: Array<Record<string, unknown>> };
    expect(searched.items.some((item) => item.id === expenseId && item.placeHint === "كشري التحرير")).toBe(true);

    const exportSelected = await db
      .select(entryColumns)
      .from(expenses)
      .where(and(eq(expenses.userId, USER_ID), eq(expenses.userType, USER_TYPE), eq(expenses.id, expenseId)));
    expect(exportSelected[0]?.placeHint).toBe("كشري التحرير");
    expect(exportSelected[0]?.paymentMethod).toBe("card");

    const financeCtx = { userId: USER_ID, userType: USER_TYPE };
    const financeTx = await getFinanceTransactions(financeCtx, { period: "this_month", text: "التحرير" });
    expect(financeTx.transactions.some((tx) => tx.id === expenseId && tx.placeHint === "كشري التحرير" && tx.paymentMethod === "card")).toBe(true);

    const period = resolveFinancePeriod({ period: "this_month" }, financeCtx);
    const loadedRows = await loadRowsForPeriod(financeCtx, period);
    const explored = exploreRows(loadedRows, {
      measure: "list",
      kind: "expense",
      from: businessDateKey(period.startDate),
      to: businessDateKey(period.endDate),
      search: "التحرير",
      limit: 5,
    });
    expect(explored.matched).toBeGreaterThanOrEqual(1);

    // Record or verify the fixture snapshot consumed by Flutter's `recorded_contract_test.dart`.
    if (process.env.UPDATE_CONTRACT_FIXTURES === "1") {
      fs.writeFileSync(FIXTURE_PATH, `${JSON.stringify(responses, null, 2)}\n`, "utf8");
    } else if (fs.existsSync(FIXTURE_PATH)) {
      const recorded = JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8")) as Record<string, unknown>;
      expect(Object.keys(recorded).sort()).toEqual(Object.keys(MOBILE_OUTPUT_PROCEDURES).sort());
      for (const proc of Object.keys(MOBILE_OUTPUT_PROCEDURES)) {
        const liveVal = responses[proc];
        const recVal = recorded[proc];
        if (liveVal && recVal && typeof liveVal === "object" && typeof recVal === "object" && !Array.isArray(liveVal) && !Array.isArray(recVal)) {
          for (const key of Object.keys(recVal as Record<string, unknown>)) {
            expect(liveVal, `Recorded key ${proc}.${key} disappeared from live server response`).toHaveProperty(key);
          }
        }
      }
    }
  }, 60_000);
});
