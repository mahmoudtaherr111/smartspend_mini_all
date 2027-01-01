/**
 * Contract checks for the shared ledger entry definition and declared mobile tRPC output schemas:
 * - Every domain column in `ENTRY_DOMAIN_COLUMN_KEYS` lives in `entryColumns`, `ledgerEntryOutputSchema` and the
 *   generated Dart `LedgerEntryDto`.
 * - Every searchable text column in `ENTRY_SEARCH_TEXT_COLUMNS` (including `placeHint`) feeds both SQL ledger search
 *   and finance-semantic-layer / chat / voice text lookup.
 * - Every procedure in `MOBILE_OUTPUT_PROCEDURES` is mounted on `appRouter` with a runtime `.output(...)` schema so a
 *   renamed or missing money field fails both `tsc -b` and runtime validation.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ENTRY_DOMAIN_COLUMN_KEYS,
  ENTRY_SEARCH_TEXT_COLUMNS,
  ledgerEntryCreateInputSchema,
  ledgerEntryOutputSchema,
  ledgerEntryUpdateInputSchema,
  ledgerPageOutputSchema,
} from "../contracts/ledger-entry";
import {
  MOBILE_AI_OUTPUT_PROCEDURES,
  MOBILE_DTO_SCHEMAS,
  MOBILE_OUTPUT_PROCEDURES,
  budgetListOutputSchema,
  coachOverviewOutputSchema,
  commitmentsOverviewOutputSchema,
  debtsSummaryOutputSchema,
  goalsListOutputSchema,
  monthStatsOutputSchema,
  monthSummaryOutputSchema,
  walletMonthOutputSchema,
  walletOutputSchema,
  yearlyStatsOutputSchema,
} from "../contracts/mobile-outputs";
import {
  entryColumns,
  entryExportColumns,
  entryFullColumns,
  entrySearchColumnsOf,
  type EntryColumnRow,
} from "../api/services/ledger-columns";
import { rowText } from "../api/services/finance-semantic-layer/resolvers";
import { expenses } from "../db/schema";
import { appRouter } from "../api/router";

const ROOT = path.resolve(import.meta.dirname, "..");
const DART_CONTRACTS_PATH = path.join(ROOT, "mobile/packages/smartspend_api/lib/src/generated/contracts.g.dart");

function getRouterProcedure(dotPath: string): { _def?: { output?: unknown } } | undefined {
  const [routerKey, procKey] = dotPath.split(".");
  const record = (appRouter as unknown as { _def: { procedures: Record<string, { _def?: { output?: unknown } }> } })._def.procedures;
  return record[`${routerKey}.${procKey}`];
}

describe("shared ledger entry contract", () => {
  it("keeps ENTRY_DOMAIN_COLUMN_KEYS in 1:1 sync with entryColumns, entryFullColumns, ledgerEntryOutputSchema and Dart LedgerEntryDto", () => {
    const columnKeys = Object.keys(entryColumns).sort();
    const expectedKeys = [...ENTRY_DOMAIN_COLUMN_KEYS].sort();
    expect(columnKeys).toEqual(expectedKeys);

    for (const key of ENTRY_DOMAIN_COLUMN_KEYS) {
      expect(entryFullColumns).toHaveProperty(key);
      expect(ledgerEntryOutputSchema.shape).toHaveProperty(key);
    }

    const dart = fs.readFileSync(DART_CONTRACTS_PATH, "utf8");
    const entryBlock = dart.slice(dart.indexOf("final class LedgerEntryDto"), dart.indexOf("final class LedgerPageDto"));
    for (const key of ENTRY_DOMAIN_COLUMN_KEYS) {
      expect(entryBlock).toContain(`'${key}'`);
    }
  });

  it("propagates every ENTRY_SEARCH_TEXT_COLUMNS field (including placeHint) to both SQL search and chat/voice rowText", () => {
    expect(ENTRY_SEARCH_TEXT_COLUMNS).toContain("placeHint");
    const sqlCols = entrySearchColumnsOf(expenses);
    expect(sqlCols).toHaveLength(ENTRY_SEARCH_TEXT_COLUMNS.length);
    expect(sqlCols).toContain(expenses.placeHint);

    const row: EntryColumnRow = {
      id: 1,
      type: "expense",
      amount: "185.00",
      category: "أكل وشرب",
      subCategory: "عام",
      purposeCategoryId: null,
      purposeSubId: null,
      purposeVersion: null,
      description: "غدا",
      rawText: "دفعت 185",
      placeHint: "كشري التحرير",
      paymentMethod: "cash",
      source: "manual",
      contactId: null,
      walletId: null,
      businessId: null,
      counterWalletId: null,
      movementKind: "spending",
      movement: "out",
      date: new Date("2026-10-19T12:00:00Z"),
    };
    expect(rowText(row)).toContain("كشريالتحرير");
  });

  it("accepts shared entry fields in create and update input schemas", () => {
    const created = ledgerEntryCreateInputSchema.parse({
      amount: 120,
      type: "expense",
      category: "أكل وشرب",
      rawText: "أكل من كشري التحرير 120",
      placeHint: "كشري التحرير",
      paymentMethod: "cash",
    });
    expect(created.placeHint).toBe("كشري التحرير");
    expect(created.paymentMethod).toBe("cash");

    const updated = ledgerEntryUpdateInputSchema.parse({
      id: 7,
      placeHint: "أبو طارق",
      paymentMethod: "card",
    });
    expect(updated.placeHint).toBe("أبو طارق");
    expect(updated.paymentMethod).toBe("card");
  });

  it("reads expenses through the shared projection in list/bundles, export, and finance semantic layer", () => {
    const bundlesSrc = fs.readFileSync(path.join(ROOT, "api/services/ledger-bundles.ts"), "utf8");
    const exportSrc = fs.readFileSync(path.join(ROOT, "api/export-router.ts"), "utf8");
    const resolversSrc = fs.readFileSync(path.join(ROOT, "api/services/finance-semantic-layer/resolvers.ts"), "utf8");
    const searchSrc = fs.readFileSync(path.join(ROOT, "api/lib/ledger-search.ts"), "utf8");

    expect(bundlesSrc).toContain("entryFullColumns");
    expect(exportSrc).toContain(".select(entryExportColumns)");
    expect(entryExportColumns).not.toHaveProperty("rawText");
    expect(entryExportColumns).toHaveProperty("placeHint");
    expect(entryExportColumns).toHaveProperty("paymentMethod");
    expect(resolversSrc).toContain(".select(entryColumns)");
    expect(resolversSrc).toContain("ENTRY_SEARCH_TEXT_COLUMNS");
    expect(resolversSrc).toContain("entryFreeTextValues");
    expect(resolversSrc).toContain("entrySearchTextValues");
    expect(searchSrc).toContain("entrySearchColumnsOf");
  });
});

describe("mobile tRPC output contracts", () => {
  it("mounts every MOBILE_OUTPUT_PROCEDURES and MOBILE_AI_OUTPUT_PROCEDURES entry on appRouter with a runtime .output() validator", () => {
    const dart = fs.readFileSync(DART_CONTRACTS_PATH, "utf8");
    for (const [procPath, dtoName] of Object.entries(MOBILE_OUTPUT_PROCEDURES)) {
      const proc = getRouterProcedure(procPath);
      expect(proc, `Missing procedure ${procPath} on appRouter`).toBeDefined();
      expect(proc?._def?.output, `Procedure ${procPath} must attach .output(...)`).toBeDefined();
      expect(dart).toContain(`'${procPath}': '${dtoName}'`);
    }
    for (const procPath of Object.keys(MOBILE_AI_OUTPUT_PROCEDURES)) {
      const proc = getRouterProcedure(procPath);
      expect(proc, `Missing AI procedure ${procPath} on appRouter`).toBeDefined();
      expect(proc?._def?.output, `Procedure ${procPath} must attach .output(...)`).toBeDefined();
    }
    for (const dtoName of Object.keys(MOBILE_DTO_SCHEMAS)) {
      expect(dart).toContain(`final class ${dtoName}`);
    }
  });

  it("rejects renamed or missing money fields at the contract boundary", () => {
    // CommitmentsOverview with leftThisMonth renamed
    const badOverview = commitmentsOverviewOutputSchema.safeParse({
      today: "2026-11-09",
      items: [],
      due: [],
      summary: {
        dueThisMonth: 3200,
        paidThisMonth: 1000,
        remainingThisMonth: 2200,
        overdue: 0,
        installmentsLeft: 24000,
      },
    });
    expect(badOverview.success).toBe(false);

    // LedgerPage with amount renamed
    const badLedger = ledgerPageOutputSchema.safeParse({
      items: [
        {
          id: 1,
          value: "185.00",
          type: "expense",
          category: "أكل وشرب",
          subCategory: null,
          description: null,
          rawText: null,
          placeHint: null,
          paymentMethod: null,
          source: "manual",
          walletId: null,
          contactId: null,
          businessId: null,
          parentExpenseId: null,
          counterWalletId: null,
          classificationLogId: null,
          movementKind: null,
          movement: null,
          status: "confirmed",
          clientRequestId: null,
          date: "2026-10-19T14:20:00Z",
          createdAt: null,
          updatedAt: null,
          purposeCategoryId: null,
          purposeSubId: null,
          purposeVersion: null,
          reportPurposeCategoryId: null,
          reportPurposeSubId: null,
        },
      ],
      nextCursor: null,
    });
    expect(badLedger.success).toBe(false);

    // MonthSummary with totalExpense renamed
    expect(monthSummaryOutputSchema.safeParse({ totalIncome: 15000, spent: 4250, count: 10 }).success).toBe(false);

    // Wallet with balance renamed
    expect(walletOutputSchema.safeParse({ id: 1, name: "CIB", provider: "CIB", amount: "5000.00" }).success).toBe(false);

    // WalletMonth with moneyOut renamed
    expect(walletMonthOutputSchema.safeParse({ moneyIn: 15000, spent: 185, count: 2 }).success).toBe(false);

    // CoachOverview with duesKnown renamed
    expect(
      coachOverviewOutputSchema.safeParse({
        today: "2026-11-09",
        position: {
          untilIsPayday: true,
          until: "2026-11-25",
          days: 16,
          wallets: { total: 5000, count: 1, unknownAge: 0 },
          knownDues: 1200,
          freeBeforeIncome: 3800,
          unmarked: [],
          duesUnknownAmount: [],
          undated: [],
          incomeConfirmed: 0,
          incomeEstimated: 0,
        },
        due: [],
        settlements: [],
        plan: null,
      }).success,
    ).toBe(false);

    // DebtsSummary with owedToYou renamed
    expect(
      debtsSummaryOutputSchema.safeParse({
        balances: [],
        gam3eya: { paid: 0, received: 0, held: 0, installments: 0 },
        totalLent: 500,
        youOwe: 0,
      }).success,
    ).toBe(false);

    // MonthStats, YearlyStats, BudgetList, GoalsList reject renamed totals
    expect(monthStatsOutputSchema.safeParse({ spent: 500, totalIncome: 1000, dailyAverage: 50, categoryBreakdown: [], dayTrend: [], dayOfWeekTrend: [] }).success).toBe(false);
    expect(yearlyStatsOutputSchema.safeParse({ spent: 500, totalIncome: 1000, netFlow: 500, count: 1, monthlyData: [] }).success).toBe(false);
    expect(budgetListOutputSchema.safeParse({ budgets: [{ id: 1, title: "عام", category: null, purposeCategoryId: null, purposeCategory: null, limit: "5000.00", periodStartDay: 1, linkedGoalId: null, alertThresholdPercent: 80, status: "active", currentSpent: 100, percentage: 2, isExceeded: false, isNearLimit: false, cycleStart: "2026-10-01", cycleEnd: "2026-11-01" }] }).success).toBe(false);
    expect(goalsListOutputSchema.safeParse({ goals: [{ id: 1, title: "هدف", description: null, targetAmount: "10000.00", targetDate: null, status: "active", saved: 500, remainingAmount: 9500, monthlyNeeded: null }], isPro: false }).success).toBe(false);
  });

  it("keeps contracts/mobile-contract-fixtures.json covering every procedure in MOBILE_OUTPUT_PROCEDURES", () => {
    const fixturePath = path.join(ROOT, "contracts/mobile-contract-fixtures.json");
    const recorded = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
    expect(Object.keys(recorded).sort()).toEqual(Object.keys(MOBILE_OUTPUT_PROCEDURES).sort());
  });

  it("strips unread legacy fields from monthStatsOutputSchema", () => {
    const parsed = monthStatsOutputSchema.parse({
      totalExpense: 100,
      totalIncome: 500,
      dailyAverage: 10,
      totalTxnCount: 2,
      count: 2,
      automatedExpense: 0,
      automatedIncome: 0,
      netFlow: 400,
      firstEntryMonth: "2026-10",
      categoryBreakdown: [],
      purposeBreakdown: [],
      dayTrend: [],
      dayOfWeekTrend: [],
      behavioralInsights: {
        topSpendingDay: null,
        mostRecurringExpense: null,
        expenseChangePercent: null,
        incomeChangePercent: null,
        spendingIncreased: null,
        comparison: { days: null, current: 100, previous: 0 },
      },
      comparativeAnalysis: {
        previousMonth: { totalIncome: 0, totalExpense: 0, netFlow: 0 },
        trend: "new",
        categoryChanges: [],
        subCategoryChanges: [],
      },
      items: [{ id: 1 }],
      familyBreakdown: [{ person: "x" }],
      subCategoryBreakdown: [],
      hierarchicalBreakdown: [],
      weekBreakdown: [],
      hourTrend: [],
      recurringBreakdown: [],
      structuredMonthlyBreakdown: {},
      purposePeriod: {},
      topCategories: [],
      highestDay: null,
    });
    for (const removed of [
      "items",
      "familyBreakdown",
      "subCategoryBreakdown",
      "hierarchicalBreakdown",
      "weekBreakdown",
      "hourTrend",
      "recurringBreakdown",
      "structuredMonthlyBreakdown",
      "purposePeriod",
      "topCategories",
      "highestDay",
    ]) {
      expect(parsed).not.toHaveProperty(removed);
    }
    expect(parsed.comparativeAnalysis).not.toHaveProperty("categoryChanges");
    expect(parsed.comparativeAnalysis).not.toHaveProperty("subCategoryChanges");
  });
});
