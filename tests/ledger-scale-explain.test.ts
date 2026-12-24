import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../api/queries/connection";
import {
  classificationLogs,
  expenseDailyRollups,
  expenses,
  localUsers,
  recordingRequests,
  recordingUsageMonthly,
  userPurposeCounts,
} from "../db/schema";
import { adminGrowthSourcesQuery } from "../api/admin-console-router";
import { expenseRouter, parseExpenseCursor, resolveSearchDateWindow } from "../api/expense-router";
import { standaloneLedgerRowSql } from "../api/services/ledger-bundles";
import { createLedgerEntry } from "../api/services/ledger-writer";
import { loadReadingContext } from "../api/lib/understanding/context";
import { getRecordingUsage, recordingKey, reserveRecording, settleRecording } from "../api/services/recording/admission";
import { businessDayRange } from "../api/lib/app-time";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");
const withDatabase = process.env.RUN_DB_INTEGRATION === "1";

const TEN_YEAR_USER = 88_971;
const BUSINESS_ONLY_USER = 88_972;
const TEN_YEAR_COUNT = 14_600;

const contextOf = (id: number) => ({
  user: { id, type: "local" as const, email: "scale@example.com", name: "Scale Owner", plan: "pro" },
});

type ExplainRow = {
  table: string | null;
  select_type: string | null;
  type: string | null;
  key: string | null;
  rows: number | null;
  Extra: string | null;
};

async function explainRows(query: ReturnType<typeof sql>): Promise<ExplainRow[]> {
  const [rows] = await db.execute(query);
  return rows as unknown as ExplainRow[];
}

async function clean() {
  if (!withDatabase) return;
  for (const id of [TEN_YEAR_USER, BUSINESS_ONLY_USER]) {
    const scope = <T extends { userId: typeof expenses.userId; userType: typeof expenses.userType }>(table: T) =>
      and(eq(table.userId, id), eq(table.userType, "local"));
    await db.delete(userPurposeCounts).where(scope(userPurposeCounts));
    await db.delete(expenses).where(scope(expenses));
    await db.delete(expenseDailyRollups).where(scope(expenseDailyRollups));
    await db.delete(recordingUsageMonthly).where(scope(recordingUsageMonthly));
    await db.delete(recordingRequests).where(scope(recordingRequests));
    await db.delete(classificationLogs).where(scope(classificationLogs));
    await db.delete(localUsers).where(eq(localUsers.id, id));
  }
}

describe("ten-year ledger layout and EXPLAIN bounds", () => {
  let backdatedId = 0;
  let principalId = 0;
  let feeId = 0;

  beforeAll(async () => {
    await clean();
    if (!withDatabase) return;

    await db.insert(localUsers).values([
      { id: TEN_YEAR_USER, phone: "syn-scale-10y", name: "Ten Year", password: "synthetic" },
      { id: BUSINESS_ONLY_USER, phone: "syn-scale-biz", name: "Biz Only", password: "synthetic" },
    ]);

    // 14,600 entries over 10 years (~4/day) ending today.
    const end = Date.UTC(2026, 11, 20, 12, 0, 0);
    const stepMs = Math.floor((3650 * 86_400_000) / TEN_YEAR_COUNT);
    const rows = Array.from({ length: TEN_YEAR_COUNT }, (_, i) => ({
      userId: TEN_YEAR_USER,
      userType: "local" as const,
      type: "expense" as const,
      amount: ((i % 250) + 10.5).toFixed(2),
      category: "أكل وشرب",
      subCategory: "مطاعم",
      purposeCategoryId: "dining",
      purposeSubId: "restaurant",
      purposeVersion: "2",
      description: `غدا يومي ${i}`,
      rawText: `غدا يومي ${i}`,
      source: "manual" as const,
      date: new Date(end - (TEN_YEAR_COUNT - 1 - i) * stepMs),
    }));
    for (let i = 0; i < rows.length; i += 1_000) {
      await db.insert(expenses).values(rows.slice(i, i + 1_000));
    }

    // Backdated entry inserted last (highest id, old date).
    const backdated = await createLedgerEntry(
      { userId: TEN_YEAR_USER, userType: "local" },
      {
        type: "expense",
        amount: 450,
        category: "فواتير",
        subCategory: "إنترنت",
        description: "فاتورة قديمة",
        source: "manual",
        date: new Date("2020-05-15T10:00:00.000Z"),
      },
      { countsForStreak: false },
    );
    backdatedId = backdated.id!;

    // Principal + linked fee pair on the latest day.
    const principal = await createLedgerEntry(
      { userId: TEN_YEAR_USER, userType: "local" },
      {
        type: "expense",
        amount: 200,
        category: "تسوق",
        subCategory: "عام",
        description: "شراء بالكارت",
        source: "sms",
        date: new Date("2026-12-21T12:00:00.000Z"),
        clientRequestId: "cap:e999001:main",
        parsedMetadata: { capture: { eventId: 999001 } },
      },
      { countsForStreak: false },
    );
    principalId = principal.id!;
    const fee = await createLedgerEntry(
      { userId: TEN_YEAR_USER, userType: "local" },
      {
        type: "expense",
        amount: 5,
        category: "أقساط وفوايد",
        subCategory: "رسوم بنكية",
        description: "رسوم بنكية",
        source: "sms",
        date: new Date("2026-12-21T12:00:00.000Z"),
        parentExpenseId: principalId,
        clientRequestId: "cap:e999001:fee",
        parsedMetadata: { capture: { feeOfEventId: 999001, parentExpenseId: principalId } },
      },
      { countsForStreak: false },
    );
    feeId = fee.id!;

    // Seed a second user whose entries are all business entries.
    const bizRows = Array.from({ length: 2_000 }, (_, i) => ({
      userId: BUSINESS_ONLY_USER,
      userType: "local" as const,
      businessId: 77,
      type: "expense" as const,
      amount: "100.00",
      category: "تسوق",
      subCategory: "عام",
      description: `بضاعة ${i}`,
      source: "manual" as const,
      date: new Date(end - i * 3_600_000),
    }));
    for (let i = 0; i < bizRows.length; i += 1_000) {
      await db.insert(expenses).values(bizRows.slice(i, i + 1_000));
    }

    await db.execute(sql`ANALYZE TABLE expenses, user_purpose_counts, recording_usage_monthly, classification_logs`);
  }, 120_000);

  afterAll(clean);

  itWithDatabase("orders list by date then id with keyset cursor and bundles linked fees via parent_expense_id", async () => {
    const caller = expenseRouter.createCaller(contextOf(TEN_YEAR_USER));
    const page1 = await caller.list({ limit: 30, groupLinkedFees: true });
    expect(page1.items).toHaveLength(30);
    expect(page1.total).toBeNull();
    expect(page1.nextCursor).toBeTruthy();

    // Backdated entry (higher id than seeded rows, older date) does not jump to the top.
    expect(page1.items.some((item) => item.id === backdatedId)).toBe(false);
    // Principal bundles its linked fee and hides the standalone fee row.
    expect(page1.items[0].id).toBe(principalId);
    expect(page1.items[0].bundle).toMatchObject({ feeId, feeAmount: "5.00", totalAmount: "205.00" });
    expect(page1.items.some((item) => item.id === feeId)).toBe(false);

    // Next page continues cleanly with no overlap and strictly descending (date, id).
    const page2 = await caller.list({ limit: 30, cursor: page1.nextCursor!, groupLinkedFees: true });
    expect(page2.items).toHaveLength(30);
    const last1 = page1.items[page1.items.length - 1];
    const first2 = page2.items[0];
    const cmp =
      new Date(first2.date).getTime() - new Date(last1.date).getTime() ||
      first2.id - last1.id;
    expect(cmp).toBeLessThan(0);

    // EXPLAIN proves PRIMARY backward index scan and O(1) ref join on linked fees with no NOT EXISTS subquery.
    const parsed = parseExpenseCursor(page1.nextCursor!);
    const plan = await explainRows(sql`
      EXPLAIN
      SELECT expenses.id, linked_ledger_fee.id
      FROM expenses
      LEFT JOIN expenses AS linked_ledger_fee
        ON linked_ledger_fee.user_id = expenses.user_id
        AND linked_ledger_fee.user_type = expenses.user_type
        AND linked_ledger_fee.parent_expense_id = expenses.id
      WHERE expenses.user_id = ${TEN_YEAR_USER}
        AND expenses.user_type = 'local'
        AND ${standaloneLedgerRowSql}
        AND expenses.date <= ${parsed.date}
        AND (expenses.date < ${parsed.date} OR expenses.id < ${parsed.id})
      ORDER BY expenses.date DESC, expenses.id DESC
      LIMIT 31
    `);

    expect(plan.some((row) => row.select_type === "DEPENDENT SUBQUERY")).toBe(false);
    const outer = plan.find((row) => row.table === "expenses")!;
    expect(outer.key).toBe("PRIMARY");
    expect(outer.Extra ?? "").not.toContain("Using filesort");
    const feeJoin = plan.find((row) => row.table === "linked_ledger_fee")!;
    expect(feeJoin.key).toBe("expenses_owner_parent_idx");
    expect(feeJoin.type).toBe("ref");

    // EXPLAIN ANALYZE proves actual inner loops and rows read are bounded by the page size (not 14,600).
    const [analyzedRows] = await db.execute(sql`
      EXPLAIN ANALYZE
      SELECT expenses.id, linked_ledger_fee.id
      FROM expenses
      LEFT JOIN expenses AS linked_ledger_fee
        ON linked_ledger_fee.user_id = expenses.user_id
        AND linked_ledger_fee.user_type = expenses.user_type
        AND linked_ledger_fee.parent_expense_id = expenses.id
      WHERE expenses.user_id = ${TEN_YEAR_USER}
        AND expenses.user_type = 'local'
        AND ${standaloneLedgerRowSql}
        AND expenses.date <= ${parsed.date}
        AND (expenses.date < ${parsed.date} OR expenses.id < ${parsed.id})
      ORDER BY expenses.date DESC, expenses.id DESC
      LIMIT 31
    `);
    const analyzedText = (analyzedRows as unknown as Array<Record<string, string>>)
      .map((r) => Object.values(r).join("\n"))
      .join("\n");
    const feeLine = analyzedText.split("\n").find((line) => line.includes("linked_ledger_fee"));
    const feeLoopMatch = feeLine?.match(/\(actual [^)]*rows=([0-9.]+)\s+loops=(\d+)\)/);
    expect(feeLoopMatch, analyzedText).not.toBeNull();
    expect(Number(feeLoopMatch![1])).toBeLessThanOrEqual(2);
    expect(Number(feeLoopMatch![2])).toBeLessThanOrEqual(31);
  }, 60_000);

  itWithDatabase("bounds search to the owner's clustered primary key and date window without scanning whole history", async () => {
    const { start } = resolveSearchDateWindow(undefined, undefined, new Date("2026-12-21T12:00:00.000Z"));
    const plan = await explainRows(sql`
      EXPLAIN
      SELECT expenses.id
      FROM expenses
      LEFT JOIN expenses AS linked_ledger_fee
        ON linked_ledger_fee.user_id = expenses.user_id
        AND linked_ledger_fee.user_type = expenses.user_type
        AND linked_ledger_fee.parent_expense_id = expenses.id
      WHERE expenses.user_id = ${TEN_YEAR_USER}
        AND expenses.user_type = 'local'
        AND expenses.date >= ${start}
        AND ${standaloneLedgerRowSql}
        AND (expenses.description LIKE '%كلمة_غير_موجودة_اطلاقا%')
      ORDER BY expenses.date DESC, expenses.id DESC
      LIMIT 20
    `);

    const outer = plan.find((row) => row.table === "expenses")!;
    expect(outer.key).toBe("PRIMARY");
    expect(outer.Extra ?? "").not.toContain("Using filesort");
    // 180 days of 14,600 entries over 10 years is ~720 rows, far below the 14,600 history.
    expect(Number(outer.rows ?? 0)).toBeLessThan(2_500);
  }, 60_000);

  itWithDatabase("finds the first personal entry via owner+business+date index without scanning business entries", async () => {
    const planBizOnly = await explainRows(sql`
      EXPLAIN
      SELECT date FROM expenses
      WHERE user_id = ${BUSINESS_ONLY_USER} AND user_type = 'local' AND business_id IS NULL
      ORDER BY date ASC
      LIMIT 1
    `);
    expect(planBizOnly[0].key).toBe("expenses_owner_business_date_idx");
    expect(planBizOnly[0].Extra ?? "").not.toContain("Using filesort");
    expect(Number(planBizOnly[0].rows ?? 0)).toBeLessThanOrEqual(2);

    const caller = expenseRouter.createCaller(contextOf(TEN_YEAR_USER));
    const stats = await caller.getMonthlyStats({ month: "2026-12" });
    expect(stats.firstEntryMonth).toBe("2016-12");
  }, 60_000);

  itWithDatabase("serves recording familiarity and monthly usage from compact counter tables", async () => {
    const owner = { id: TEN_YEAR_USER, type: "local" as const, plan: "pro" };
    // Save one more shopping/general entry via ledger writer so user_purpose_counts reaches 2.
    await createLedgerEntry(
      { userId: TEN_YEAR_USER, userType: "local" },
      {
        type: "expense",
        amount: 50,
        category: "تسوق",
        subCategory: "عام",
        description: "شراء تاني",
        source: "manual",
        date: new Date("2026-12-21T13:00:00.000Z"),
      },
      { countsForStreak: false },
    );

    const ctx = await loadReadingContext(owner);
    expect(ctx.isFamiliar("shopping", "other")).toBe(true);

    const purposePlan = await explainRows(sql`
      EXPLAIN
      SELECT purpose_category_id, purpose_sub_id, save_count
      FROM user_purpose_counts
      WHERE user_id = ${TEN_YEAR_USER} AND user_type = 'local' AND scope = 'personal'
      LIMIT 400
    `);
    expect(purposePlan[0].key).toBe("PRIMARY");
    expect(Number(purposePlan[0].rows ?? 0)).toBeLessThanOrEqual(50);

    // Reserve and settle one recording request, then verify recording_usage_monthly lookup is const (1 row).
    const now = new Date("2026-12-21T14:00:00.000Z");
    const leased = await reserveRecording(
      owner,
      recordingKey("typed", "scale-check"),
      { pro_daily_limit: "100", recording_monthly_request_limit_pro: "3000", recording_monthly_token_limit_pro: "100000" },
      () => ({ reservedTokens: 200, plan: null }),
      now,
    );
    await settleRecording(leased.lease!, 120);
    expect(await getRecordingUsage(owner, now)).toMatchObject({ requests: 1, daily: 1, chargedTokens: 120, reservedTokens: 0 });

    const usagePlan = await explainRows(sql`
      EXPLAIN
      SELECT requests, charged_tokens, reserved_tokens, current_day, daily_requests
      FROM recording_usage_monthly
      WHERE user_id = ${TEN_YEAR_USER} AND user_type = 'local' AND month = '2026-12'
      LIMIT 1
    `);
    expect(usagePlan[0].key).toBe("PRIMARY");
    expect(Number(usagePlan[0].rows ?? 0)).toBe(1);

    const { start, endExclusive } = businessDayRange(now);
    const clsPlan = await explainRows(sql`
      EXPLAIN
      SELECT COUNT(*) FROM classification_logs
      WHERE user_id = ${TEN_YEAR_USER} AND user_type = 'local'
        AND created_at >= ${start} AND created_at < ${endExclusive}
    `);
    expect(clsPlan[0].key).toBe("cls_log_user_created_idx");

    // Contact-scoped list uses expenses_owner_contact_idx so older rows for a person never drop out.
    const contactPlan = await explainRows(sql`
      EXPLAIN
      SELECT expenses.id
      FROM expenses
      WHERE expenses.user_id = ${TEN_YEAR_USER}
        AND expenses.user_type = 'local'
        AND expenses.contact_id = 42
      ORDER BY expenses.date DESC, expenses.id DESC
      LIMIT 100
    `);
    const contactOuter = contactPlan.find((row) => row.table === "expenses")!;
    expect(contactOuter.key).toBe("expenses_owner_contact_idx");

    // Admin growth source breakdown drives from daily rollups into each active user's clustered PRIMARY range.
    const growthFromDay = "2026-11-21";
    const growthFrom = new Date("2026-11-21T00:00:00.000Z");
    const growthQuery = adminGrowthSourcesQuery(growthFromDay, growthFrom);
    const growthPlan = await explainRows(sql`EXPLAIN ${growthQuery}`);
    const growthExpensesRow = growthPlan.find((row) => row.table === "e")!;
    expect(growthExpensesRow.Extra ?? "").toContain("Range checked for each record (index map: 0x1)");

    // EXPLAIN ANALYZE proves the per-user PRIMARY range only reads the recent 30-day slice (~123 rows),
    // never the full 14,600-entry ten-year history or any secondary index.
    const [growthAnalyzedRows] = await db.execute(sql`EXPLAIN ANALYZE ${growthQuery}`);
    const growthAnalyzedText = (growthAnalyzedRows as unknown as Array<Record<string, string>>)
      .map((r) => Object.values(r).join("\n"))
      .join("\n");
    const rangeLine = growthAnalyzedText
      .split("\n")
      .find((line) => line.includes(" on e ") && line.includes("actual "));
    expect(rangeLine, growthAnalyzedText).toBeDefined();
    const rangeMatch = rangeLine!.match(/\(actual [^)]*rows=([0-9.]+)\s+loops=(\d+)\)/);
    expect(rangeMatch, growthAnalyzedText).not.toBeNull();
    expect(Number(rangeMatch![1])).toBeLessThan(500);
    // Also verify the query returns the expected source counts for the 30-day window.
    const [sourceResult] = await db.execute(growthQuery);
    const sourceRows = sourceResult as unknown as Array<{ source: string; count: number | string }>;
    expect(sourceRows.some((r) => r.source === "manual" && Number(r.count) > 0)).toBe(true);
    expect(sourceRows.some((r) => r.source === "sms" && Number(r.count) >= 2)).toBe(true);
  }, 60_000);
});
