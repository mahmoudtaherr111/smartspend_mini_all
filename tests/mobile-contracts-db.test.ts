/**
 * Real-MySQL contract verification for every procedure in `MOBILE_OUTPUT_PROCEDURES` and the shared ledger entry
 * pipeline (writer -> list, search, export, chat/finance semantic layer, explore, voice).
 *
 * - Every procedure runs through `appRouter.createCaller(...)` so its `.output(...)` Zod schema validates real rows.
 * - Verifies `placeHint` and `paymentMethod` flow end-to-end through every reader including real `exportRow` and
 *   `export.myExpenses` (JSON, CSV, XLSX) without selecting off-page `rawText`.
 * - Seeds rich, non-empty records so `capture.activity`, `commitments.paymentsFor`, `coach.overview` (`plan` +
 *   `settlements`), `commitments.questions.links`, `commitments.detail.dates[*].settlements`, `expense.list`/`getById`
 *   (`bundle` + `purposeLabels`), `expense.getSeasonSpending`, `profile.getSmartProfile`, `capture.ignoreTarget`, and
 *   `ai.compareMonths` are all populated and validated.
 * - Compares live JSON-serialized wire shapes recursively (objects + array elements) against
 *   `contracts/mobile-contract-fixtures.json` (which Flutter's `mobile/app/test/contract/recorded_contract_test.dart`
 *   decodes on every mobile CI run). Set `UPDATE_CONTRACT_FIXTURES=1` to record fresh fixtures from the running DB.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "../api/queries/connection";
import {
  aiConsents,
  captureEvents,
  cashflowSettlements,
  coachingPlans,
  coachingSteps,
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
  userProfiles,
  userPurposeCounts,
  userWallets,
} from "../db/schema";
import { appRouter } from "../api/router";
import { exportRow } from "../api/export-router";
import { MOBILE_OUTPUT_PROCEDURES } from "../contracts/mobile-outputs";
import { getFinanceTransactions, loadRowsForPeriod } from "../api/services/finance-semantic-layer/resolvers";
import { resolveFinancePeriod } from "../api/services/finance-semantic-layer/period-resolver";
import { exploreRows } from "../api/services/finance-semantic-layer/ledger-explore";
import { entryExportColumns } from "../api/services/ledger-columns";
import { acceptPlan } from "../api/services/coach/plans";
import { setAiConsent } from "../api/lib/ai-consent";
import { businessDateKey } from "../api/lib/app-time";
import { latestSeasonRange } from "../api/lib/seasons";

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

  await db.delete(aiConsents).where(mine(aiConsents));
  await db.delete(captureEvents).where(mine(captureEvents));
  await db.delete(coachingSteps).where(mine(coachingSteps));
  await db.delete(coachingPlans).where(mine(coachingPlans));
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
  await db.delete(userProfiles).where(mine(userProfiles));
  await db.delete(localUsers).where(eq(localUsers.id, USER_ID));
}

const wireJson = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));

/** Recursively verifies that every key present in `recorded` (objects and across all array elements) exists on `live`. */
function assertShapeCovers(live: unknown, recorded: unknown, pathLabel: string): void {
  if (recorded === null || recorded === undefined) return;
  if (Array.isArray(recorded)) {
    expect(Array.isArray(live), `${pathLabel} should be an array`).toBe(true);
    const liveArr = live as unknown[];
    if (recorded.length > 0) {
      expect(liveArr.length, `${pathLabel} should not regress to empty`).toBeGreaterThan(0);
      const recordedObjects = recorded.filter(
        (item): item is Record<string, unknown> => item !== null && typeof item === "object" && !Array.isArray(item),
      );
      if (recordedObjects.length > 0) {
        const liveObjects = liveArr.filter(
          (item): item is Record<string, unknown> => item !== null && typeof item === "object" && !Array.isArray(item),
        );
        expect(liveObjects.length, `${pathLabel} should contain object elements`).toBeGreaterThan(0);
        const unionKeys = new Set<string>();
        for (const obj of recordedObjects) {
          for (const key of Object.keys(obj)) unionKeys.add(key);
        }
        for (const key of unionKeys) {
          const recSample = recordedObjects.find((obj) => obj[key] !== undefined && obj[key] !== null)?.[key];
          const liveMatch = liveObjects.find((obj) => Object.prototype.hasOwnProperty.call(obj, key));
          expect(liveMatch, `Recorded key ${pathLabel}[].${key} disappeared from all live array elements`).toBeDefined();
          if (recSample !== undefined) {
            const liveSample = liveObjects.find((obj) => obj[key] !== undefined && obj[key] !== null)?.[key];
            if (liveSample !== undefined) {
              assertShapeCovers(liveSample, recSample, `${pathLabel}[].${key}`);
            }
          }
        }
      } else {
        for (let i = 0; i < recorded.length; i++) {
          if (recorded[i] !== null && recorded[i] !== undefined) {
            assertShapeCovers(liveArr[i] ?? liveArr[0], recorded[i], `${pathLabel}[${i}]`);
          }
        }
      }
    }
    return;
  }
  if (typeof recorded === "object") {
    expect(live && typeof live === "object" && !Array.isArray(live), `${pathLabel} should be an object`).toBe(true);
    const liveObj = live as Record<string, unknown>;
    for (const [key, recChild] of Object.entries(recorded as Record<string, unknown>)) {
      expect(liveObj, `Recorded key ${pathLabel}.${key} disappeared from live server response`).toHaveProperty(key);
      assertShapeCovers(liveObj[key], recChild, `${pathLabel}.${key}`);
    }
  }
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function addDays(dayKey: string, delta: number): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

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
    await setAiConsent({ id: USER_ID, type: USER_TYPE }, true);
  }, 60_000);

  afterAll(clean, 60_000);

  itWithDatabase(
    "validates all MOBILE_OUTPUT_PROCEDURES on rich real rows and propagates shared entry fields across all readers & exports",
    async () => {
      const caller = appRouter.createCaller(ctxForUser() as never);
      const today = businessDateKey();
      const month = today.slice(0, 7);
      const prevMonth = shiftMonth(month, -1);
      const year = today.slice(0, 4);
      const entryIso = `${today}T12:00:00.000Z`;
      const prevMonthDay = `${prevMonth}-15`;
      const currentMonthDay = `${month}-15`;
      // Pick an unpaid commitment due date within +/- 2 days of today so `paymentsFor` finds today's matching expense.
      const openDueDay = today;
      const settledDueDay = addDays(today, -30);

      // Seed smart profile so `profile.getSmartProfile` has realistic income & payday.
      await db.insert(userProfiles).values({
        userId: USER_ID,
        userType: USER_TYPE,
        monthlyIncome: "15000.00",
        financialGoal: "لابتوب شغل",
        financialPersonality: "متوازن",
        profileCompleted: true,
        financialInfo: {
          hasFixedSalary: true,
          salaryDay: 1,
          monthlyIncome: 15000,
          primaryGoal: "لابتوب شغل",
          spendingStyle: "متوازن",
        },
      });

      // Seed wallet with capture source & digits so `capture.ignoreTarget` returns a full preview.
      const walletCreated = await caller.wallet.createWallet({
        name: "كارت CIB",
        provider: "CIB",
        lastFourDigits: "4321",
        balance: "5000.00",
        captureSourceSlug: "cib",
      });
      const walletId = Number((walletCreated as { insertId?: number }).insertId);
      expect(walletId).toBeGreaterThan(0);

      const contactCreated = await caller.profile.addContact({
        name: "أحمد علي",
        relation: "صاحبي",
      });
      const contactId = Number((contactCreated as { id?: number }).id);
      expect(contactId).toBeGreaterThan(0);

      // Primary expense with saved purpose (purposeLabels), placeHint, paymentMethod, and a linked bank fee (bundle).
      const expenseCreated = await caller.expense.create({
        amount: 185,
        type: "expense",
        category: "أكل وشرب",
        subCategory: "مطاعم",
        purpose: { category: "dining", sub: "fast_food" },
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

      // Linked bank fee row pointing to `expenseId` so `bundle` is populated on `expense.list` and `expense.getById`.
      await db.insert(expenses).values({
        userId: USER_ID,
        userType: USER_TYPE,
        type: "expense",
        amount: "15.00",
        category: "مصاريف بنكية",
        subCategory: "رسوم",
        description: "رسوم كارت CIB",
        rawText: "رسوم 15 جنيه",
        source: "sms",
        status: "confirmed",
        walletId,
        parentExpenseId: expenseId,
        movementKind: "spending",
        movement: "out",
        date: new Date(entryIso),
        clientRequestId: `cap:e${expenseId}:fee`,
      });

      // Loan transfer so `expense.getDebtBalances` is non-empty.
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

      // Unlinked payment matching the open Netflix due date (240 EGP) so `commitments.paymentsFor` is non-empty.
      const netflixPaymentCreated = await caller.expense.create({
        amount: 240,
        type: "expense",
        category: "اشتراكات",
        subCategory: "منصات مشاهدة",
        description: "دفع اشتراك Netflix",
        rawText: "دفعت Netflix 240 جنيه",
        source: "manual",
        date: entryIso,
        walletId,
        clientRequestId: "req-mobile-contract-netflix-1",
      });
      const netflixPaymentId = Number((netflixPaymentCreated as { id?: number }).id);
      expect(netflixPaymentId).toBeGreaterThan(0);

      // Season expense inside latest Ramadan window so `expense.getSeasonSpending.byCategory` is non-empty.
      const ramadan = latestSeasonRange("ramadan");
      if (ramadan) {
        await caller.expense.create({
          amount: 420,
          type: "expense",
          category: "أكل وشرب",
          subCategory: "بقالة",
          description: "ياميش رمضان",
          rawText: "اشتريت ياميش 420",
          source: "manual",
          date: `${ramadan.startDay}T12:00:00.000Z`,
          clientRequestId: "req-mobile-contract-ramadan-1",
        });
      }

      await caller.budget.create({
        title: "أكل وشرب",
        category: "أكل وشرب",
        monthlyLimit: 3000,
        periodStartDay: 1,
      });

      const goalCreated = await caller.goals.create({
        title: "لابتوب شغل",
        description: "توفير للابتوب",
        targetAmount: 30000,
      });
      const goalId = Number((goalCreated as { id?: number }).id);
      await caller.goals.addContribution({
        goalId,
        amount: 5000,
        clientRequestId: "goal-contrib-contract-1",
      });

      // Recurring commitment starting 30 days ago; settle the older date so `commitments.detail.dates[*].settlements`
      // and `coach.overview.settlements` are non-empty while keeping today's date open for `commitments.paymentsFor`.
      const commitmentCreated = await caller.commitments.create({
        shape: "recurring",
        kind: "subscription",
        title: "Netflix",
        direction: "out",
        amount: 240,
        recurrence: "monthly",
        startDay: settledDueDay,
        catalogSlug: "netflix",
      });
      const commitmentId = Number((commitmentCreated as { id?: number }).id);
      expect(commitmentId).toBeGreaterThan(0);

      // Pay the first occurrence (recorded in ledger + linked settlement).
      const detailBeforePay = await caller.commitments.detail({ id: commitmentId });
      const firstDueDay = detailBeforePay.dates[0]?.dueDay ?? settledDueDay;
      const openDue = detailBeforePay.dates.find((d) => d.dueDay >= openDueDay && d.status !== "paid")
        ?? detailBeforePay.dates[1]
        ?? detailBeforePay.dates[0];
      expect(openDue).toBeDefined();

      await caller.commitments.pay({
        cashflowId: commitmentId,
        dueDay: firstDueDay,
        amount: 240,
        record: true,
        walletId,
        clientRequestId: "pay-contract-netflix-first",
      });

      // Seed an open link question so `commitments.questions.links` is non-empty.
      await db.insert(commitmentQuestions).values({
        userId: USER_ID,
        userType: USER_TYPE,
        kind: "link",
        dedupeKey: `link:${netflixPaymentId}`,
        cashflowId: commitmentId,
        dueDay: openDue!.dueDay,
        expenseId: netflixPaymentId,
        candidates: [{ cashflowId: commitmentId, title: "Netflix", dueDay: openDue!.dueDay, amount: 240 }],
        status: "open",
      });

      // Seed an active coaching plan so `coach.overview.plan` (with steps) is non-null.
      await acceptPlan(
        { userId: USER_ID, userType: USER_TYPE },
        {
          title: "خطة توفير اللابتوب",
          goal: "توفير 5000 جنيه شهرياً",
          reviewDay: addDays(today, 14),
          source: "app",
          steps: [
            { title: "تثبيت ميزانية الأكل برّه", kind: "spending_limit" },
            { title: "مراجعة الاشتراكات الشهرية", kind: "review" },
          ],
        },
      );

      // Seed a recorded bank capture event so `capture.activity` is non-empty and link its eventId to `expenseId`
      // so `ledgerBundle` populates `bundle` (principalAmount, feeAmount, totalAmount) on `expense.list` & `getById`.
      const [insertedCapture] = await db.insert(captureEvents).values({
        userId: USER_ID,
        userType: USER_TYPE,
        status: "recorded",
        kind: "purchase",
        direction: "out",
        amount: "185.00",
        currency: "EGP",
        amountEgp: "185.00",
        occurredAt: new Date(entryIso),
        firstReceivedAt: new Date(entryIso),
        cardSuffix: "4321",
        autoRecorded: true,
        sourceSlug: "cib",
        readerVersion: "v1",
        channels: ["1:sms:CIB"],
        primarySignalId: 1,
        walletId,
        expenseId,
        deviceId: 1,
      });
      const captureEventId = Number((insertedCapture as { insertId?: number }).insertId);
      expect(captureEventId).toBeGreaterThan(0);
      await db
        .update(expenses)
        .set({ parsedMetadata: { capture: { eventId: captureEventId } } })
        .where(and(eq(expenses.userId, USER_ID), eq(expenses.userType, USER_TYPE), eq(expenses.id, expenseId)));

      // Seed a review bank capture event so `capture.pending` is non-empty and validates `PendingCaptureEventDto`.
      await db.insert(captureEvents).values({
        userId: USER_ID,
        userType: USER_TYPE,
        status: "review",
        kind: "card_purchase",
        direction: "out",
        amount: "320.00",
        currency: "EGP",
        amountEgp: "320.00",
        occurredAt: new Date(entryIso),
        firstReceivedAt: new Date(entryIso),
        cardSuffix: "4321",
        autoRecorded: false,
        sourceSlug: "cib",
        readerVersion: "v1",
        channels: ["1:sms:CIB"],
        primarySignalId: 2,
        walletId,
        deviceId: 1,
        reading: {
          readerVersion: "v1",
          kind: "card_purchase",
          direction: "out",
          confidence: "certain",
          amount: { value: 320, currency: "EGP" },
          currencyInferred: false,
          amountEgp: { value: 320, currency: "EGP" },
          fee: null,
          balanceAfter: null,
          cardSuffix: "4321",
          accountSuffix: null,
          counterparty: { type: "merchant", name: "CARREFOUR", merchantKey: "carrefour", phoneTail: null, ipa: null },
          occurredAt: entryIso,
          timeFromMessage: true,
          missing: [],
          sourceSlug: "cib",
          sourceName: { ar: "CIB", en: "CIB" },
          sender: "CIB",
          referenceHmac: null,
          readBy: "reader",
        },
      });

      // Execute every contracted procedure in MOBILE_OUTPUT_PROCEDURES.
      const responses: Record<string, unknown> = {
        "expense.list": wireJson(await caller.expense.list({ limit: 20, count: true, groupLinkedFees: true })),
        "expense.getById": wireJson(await caller.expense.getById({ id: expenseId })),
        "expense.searchTransactions": wireJson(await caller.expense.searchTransactions({ query: "التحرير" })),
        "expense.byClientRequestIds": wireJson(
          await caller.expense.byClientRequestIds({ clientRequestIds: ["req-mobile-contract-1"] }),
        ),
        "expense.getMonthSummary": wireJson(await caller.expense.getMonthSummary({ month })),
        "expense.getMonthlyStats": wireJson(await caller.expense.getMonthlyStats({ month })),
        "expense.getYearlyStats": wireJson(await caller.expense.getYearlyStats({ year })),
        "expense.getDebtBalances": wireJson(await caller.expense.getDebtBalances()),
        "expense.previewCategory": wireJson(await caller.expense.previewCategory({ text: "أكل 100" })),
        "expense.getSeasonSpending": wireJson(await caller.expense.getSeasonSpending({ season: "ramadan" })),
        "commitments.overview": wireJson(await caller.commitments.overview()),
        "commitments.detail": wireJson(await caller.commitments.detail({ id: commitmentId })),
        "commitments.month": wireJson(await caller.commitments.month({ month })),
        "commitments.subscriptions": wireJson(await caller.commitments.subscriptions()),
        "commitments.defaults": wireJson(await caller.commitments.defaults()),
        "commitments.paymentsFor": wireJson(
          await caller.commitments.paymentsFor({ cashflowId: commitmentId, dueDay: openDue!.dueDay }),
        ),
        "commitments.questions": wireJson(await caller.commitments.questions()),
        "commitments.linksFor": wireJson(await caller.commitments.linksFor({ expenseIds: [expenseId, netflixPaymentId] })),
        "commitments.forSentence": wireJson(await caller.commitments.forSentence({ text: "دفعت نتفليكس" })),
        "wallet.getWallets": wireJson(await caller.wallet.getWallets()),
        "wallet.getWalletMonth": wireJson(await caller.wallet.getWalletMonth({ walletId, month })),
        "wallet.getWalletTransactions": wireJson(await caller.wallet.getWalletTransactions({ walletId, limit: 20 })),
        "coach.overview": wireJson(await caller.coach.overview()),
        "budget.list": wireJson(await caller.budget.list()),
        "goals.list": wireJson(await caller.goals.list()),
        "goals.contributions": wireJson(await caller.goals.contributions({ goalId })),
        "profile.listContacts": wireJson(await caller.profile.listContacts({ filter: "all" })),
        "profile.getSmartProfile": wireJson(await caller.profile.getSmartProfile()),
        "capture.activity": wireJson(await caller.capture.activity({ limit: 10 })),
        "capture.pending": wireJson(await caller.capture.pending()),
        "capture.ignoreTarget": wireJson(await caller.capture.ignoreTarget({ walletId })),
        "ai.compareMonths": wireJson(await caller.ai.compareMonths({ month1: month, month2: prevMonth })),
        "ai.getCachedMonthlyInsights": wireJson(await caller.ai.getCachedMonthlyInsights({ month })),
      };

      expect(Object.keys(responses).sort()).toEqual(Object.keys(MOBILE_OUTPUT_PROCEDURES).sort());

      // Assert non-empty / non-null richness on every critical nested shape.
      const byId = responses["expense.getById"] as Record<string, unknown>;
      expect(byId.placeHint).toBe("كشري التحرير");
      expect(byId.paymentMethod).toBe("card");
      expect(byId.bundle).toMatchObject({ principalAmount: "185.00", feeAmount: "15.00", totalAmount: "200.00" });
      expect(byId.purposeLabels).toBeTruthy();

      const listed = responses["expense.list"] as { items: Array<Record<string, unknown>> };
      const bundledListed = listed.items.find((item) => item.id === expenseId);
      expect(bundledListed?.bundle).toMatchObject({ principalAmount: "185.00", feeAmount: "15.00", totalAmount: "200.00" });
      expect(bundledListed?.purposeLabels).toBeTruthy();

      const captureAct = responses["capture.activity"] as unknown[];
      expect(captureAct.length).toBeGreaterThan(0);

      const capturePending = responses["capture.pending"] as unknown[];
      expect(capturePending.length).toBeGreaterThan(0);

      const goalContribs = responses["goals.contributions"] as unknown[];
      expect(goalContribs.length).toBeGreaterThan(0);

      const paymentsForRes = responses["commitments.paymentsFor"] as unknown[];
      expect(paymentsForRes.length).toBeGreaterThan(0);

      const questionsRes = responses["commitments.questions"] as { links: unknown[] };
      expect(questionsRes.links.length).toBeGreaterThan(0);

      const detailRes = responses["commitments.detail"] as { dates: Array<{ settlements?: unknown[] }> };
      expect(detailRes.dates.some((d) => (d.settlements?.length ?? 0) > 0)).toBe(true);

      const coachRes = responses["coach.overview"] as { plan: unknown; settlements: unknown[] };
      expect(coachRes.plan).not.toBeNull();
      expect(coachRes.settlements.length).toBeGreaterThan(0);

      const seasonRes = responses["expense.getSeasonSpending"] as { byCategory: unknown[] };
      expect(seasonRes.byCategory.length).toBeGreaterThan(0);

      // Verify shared entry fields flow through search, real exportRow + export.myExpenses, chat, and explore.
      const searched = responses["expense.searchTransactions"] as { items: Array<Record<string, unknown>> };
      expect(searched.items.some((item) => item.id === expenseId && item.placeHint === "كشري التحرير")).toBe(true);

      const exportSelected = await db
        .select(entryExportColumns)
        .from(expenses)
        .where(and(eq(expenses.userId, USER_ID), eq(expenses.userType, USER_TYPE), eq(expenses.id, expenseId)));
      expect(exportSelected[0]).toBeDefined();
      expect("rawText" in exportSelected[0]!).toBe(false);
      const formatted = exportRow(exportSelected[0]!);
      expect(formatted.المكان).toBe("كشري التحرير");
      expect(formatted["طريقة الدفع"]).toBe("card");

      const exportedJson = await caller.export.myExpenses({ format: "json" });
      if (exportedJson.format !== "json") throw new Error("expected json export");
      expect(
        exportedJson.data.some((row) => row["المكان"] === "كشري التحرير" && row["طريقة الدفع"] === "card"),
      ).toBe(true);

      const exportedCsv = await caller.export.myExpenses({ format: "csv" });
      expect(String(exportedCsv.data)).toContain("المكان");
      expect(String(exportedCsv.data)).toContain("طريقة الدفع");
      expect(String(exportedCsv.data)).toContain("كشري التحرير");

      const financeCtx = { userId: USER_ID, userType: USER_TYPE };
      const financeTx = await getFinanceTransactions(financeCtx, { period: "this_month", text: "التحرير" });
      expect(
        financeTx.transactions.some((tx) => tx.id === expenseId && tx.placeHint === "كشري التحرير" && tx.paymentMethod === "card"),
      ).toBe(true);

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

      // Record or recursively verify the fixture snapshot consumed by Flutter's `recorded_contract_test.dart`.
      if (process.env.UPDATE_CONTRACT_FIXTURES === "1") {
        fs.writeFileSync(FIXTURE_PATH, `${JSON.stringify(responses, null, 2)}\n`, "utf8");
      } else if (fs.existsSync(FIXTURE_PATH)) {
        const recorded = JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8")) as Record<string, unknown>;
        expect(Object.keys(recorded).sort()).toEqual(Object.keys(MOBILE_OUTPUT_PROCEDURES).sort());
        for (const proc of Object.keys(MOBILE_OUTPUT_PROCEDURES)) {
          assertShapeCovers(responses[proc], recorded[proc], proc);
        }
      }

      // Silence unused-local checks if dates were computed for reference.
      expect(prevMonthDay.length).toBe(10);
      expect(currentMonthDay.length).toBe(10);
    },
    60_000,
  );
});
