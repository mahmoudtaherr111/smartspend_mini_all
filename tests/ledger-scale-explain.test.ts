import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db, mysqlPool } from "../api/queries/connection";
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
import { expenseRouter } from "../api/expense-router";
import { createLedgerEntry, deleteLedgerEntryInTx } from "../api/services/ledger-writer";
import { walletRouter } from "../api/wallet-router";
import { loadReadingContext } from "../api/lib/understanding/context";
import { getRecordingUsage, recordingKey, reserveRecording, settleRecording } from "../api/services/recording/admission";
import { businessDayRange } from "../api/lib/app-time";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");
const withDatabase = process.env.RUN_DB_INTEGRATION === "1";

const TEN_YEAR_USER = 88_971;
const BUSINESS_ONLY_USER = 88_972;
const TEN_YEAR_COUNT = 14_600;
const WALLET = 889_710;
const CONTACT = 889_711;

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

/** Every query with a fee join that `run` sends, as MySQL really executes it: what a page costs, not what a copy would. */
async function feeJoinPlans(run: () => Promise<unknown>): Promise<string[]> {
  const spy = vi.spyOn(mysqlPool, "query");
  let sent: Array<{ text: string; values: unknown[] }>;
  try {
    await run();
    sent = (spy.mock.calls as unknown as Array<[{ sql: string } | string, unknown[]?]>)
      .map(([query, values]) => ({ text: typeof query === "string" ? query : query.sql, values: values ?? [] }))
      .filter(({ text }) => text.includes("linked_ledger_fee"));
  } finally {
    spy.mockRestore();
  }
  const plans: string[] = [];
  for (const { text, values } of sent) {
    const [rows] = await mysqlPool.query(`EXPLAIN ANALYZE ${text}`, values);
    plans.push((rows as Array<Record<string, string>>).map((row) => Object.values(row).join("\n")).join("\n"));
  }
  return plans;
}

/** What one table of a plan was read by, the rows each loop gave, and the loops. */
function readOf(plan: string, table: string) {
  const line = plan.split("\n").find((text) => text.includes(` on ${table} `) && text.includes("actual "));
  const match = line?.match(/ on \S+ using (\S+).*\(actual [^)]*rows=([0-9.e+]+)\s+loops=(\d+)\)/);
  if (!match) throw new Error(`no read of ${table} in:\n${plan}`);
  return { index: match[1], rows: Number(match[2]), loops: Number(match[3]) };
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
  const withoutFees: Record<"list" | "person" | "search" | "wallet", string[]> = { list: [], person: [], search: [], wallet: [] };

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
      walletId: WALLET,
      contactId: i % 100 === 0 ? CONTACT : null,
      date: new Date(end - (TEN_YEAR_COUNT - 1 - i) * stepMs),
    }));
    for (let i = 0; i < rows.length; i += 1_000) {
      await db.insert(expenses).values(rows.slice(i, i + 1_000));
    }

    // Before any fee exists the statistics call the link no more selective than the owner: the state of a new ledger.
    await db.execute(sql`ANALYZE TABLE expenses`);
    const ledger = expenseRouter.createCaller(contextOf(TEN_YEAR_USER));
    withoutFees.list = await feeJoinPlans(() => ledger.list({ limit: 30, groupLinkedFees: true }));
    withoutFees.person = await feeJoinPlans(() => ledger.list({ limit: 100, groupLinkedFees: true, contactId: CONTACT }));
    withoutFees.search = await feeJoinPlans(() => ledger.searchTransactions({ query: "غدا", endDate: "2026-12-20" }));
    withoutFees.wallet = await feeJoinPlans(() => walletRouter.createCaller(contextOf(TEN_YEAR_USER)).getWalletTransactions({ walletId: WALLET, limit: 30, groupLinkedFees: true }));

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

    const [plan] = await feeJoinPlans(() => caller.list({ limit: 30, cursor: page1.nextCursor!, groupLinkedFees: true }));
    expect(plan).not.toMatch(/Sort:|DEPENDENT/);
    expect(readOf(plan, "expenses")).toMatchObject({ index: "PRIMARY", loops: 1 });
    expect(readOf(plan, "expenses").rows).toBeLessThanOrEqual(32);
    expect(readOf(plan, "linked_ledger_fee")).toMatchObject({ index: "expenses_owner_parent_idx" });
    expect(readOf(plan, "linked_ledger_fee").loops).toBeLessThanOrEqual(31);
  }, 60_000);

  itWithDatabase.each(["list", "person", "search", "wallet"] as const)("reads a page's fees by their own index while no fee exists in the table: %s", (name) => {
    expect(withoutFees[name]).toHaveLength(1);
    const fee = readOf(withoutFees[name][0], "linked_ledger_fee");
    expect(fee, withoutFees[name][0]).toMatchObject({ index: "expenses_owner_parent_idx", rows: 0 });
    // A page and the entry that tells whether another follows; the search also asks each entry of its window.
    expect(fee.loops).toBeLessThanOrEqual(name === "search" ? 800 : 101);
  });

  itWithDatabase("reads only its window of the history when a search finds nothing", async () => {
    const caller = expenseRouter.createCaller(contextOf(TEN_YEAR_USER));
    const [plan] = await feeJoinPlans(() => caller.searchTransactions({ query: "كلمة_غير_موجودة_اطلاقا", endDate: "2026-12-20" }));
    // 180 days of 14,600 entries over 10 years is about 720 rows.
    expect(readOf(plan, "expenses")).toMatchObject({ index: "PRIMARY" });
    expect(readOf(plan, "expenses").rows).toBeLessThan(800);
  }, 60_000);

  itWithDatabase("keeps the lists and the search of one ledger on an ordered read: the personal one on the clustered key, a person and a business on their own index", async () => {
    const personal = expenseRouter.createCaller(contextOf(TEN_YEAR_USER));
    const first = await personal.list({ limit: 30, groupLinkedFees: true, businessId: null });
    const [list] = await feeJoinPlans(() => personal.list({ limit: 30, groupLinkedFees: true, businessId: null, cursor: first.nextCursor! }));
    expect(list).not.toMatch(/Sort:/);
    expect(readOf(list, "expenses")).toMatchObject({ index: "PRIMARY", loops: 1 });
    expect(readOf(list, "expenses").rows).toBeLessThanOrEqual(32);

    const [search] = await feeJoinPlans(() => personal.searchTransactions({ query: "كلمة_غير_موجودة_اطلاقا", endDate: "2026-12-20", businessId: null }));
    expect(readOf(search, "expenses")).toMatchObject({ index: "PRIMARY" });
    expect(readOf(search, "expenses").rows).toBeLessThan(800);

    const [person] = await feeJoinPlans(() => personal.list({ limit: 100, groupLinkedFees: true, contactId: CONTACT, businessId: null }));
    expect(person).not.toMatch(/Sort:/);
    expect(readOf(person, "expenses")).toMatchObject({ index: "expenses_owner_contact_idx", loops: 1 });

    const business = expenseRouter.createCaller(contextOf(BUSINESS_ONLY_USER));
    const [work] = await feeJoinPlans(() => business.list({ limit: 30, groupLinkedFees: true, businessId: 77 }));
    expect(work).not.toMatch(/Sort:/);
    expect(readOf(work, "expenses").rows).toBeLessThanOrEqual(32);
    expect((await business.list({ limit: 30, businessId: null })).items).toEqual([]);
    expect(await business.searchTransactions({ query: "بضاعة", businessId: null })).toMatchObject({ items: [], nextCursor: null });
  }, 60_000);

  itWithDatabase("deletes a captured entry and its fee without reading the rest of the ledger", async () => {
    const owner = { userId: TEN_YEAR_USER, userType: "local" };
    const captured = (key: string, parentExpenseId?: number) => createLedgerEntry(owner, {
      type: "expense", amount: 20, category: "تسوق", subCategory: "عام", description: "شراء", source: "sms", date: new Date("2026-12-10T12:00:00.000Z"),
      clientRequestId: `cap:e999777:${key}`, parentExpenseId: parentExpenseId ?? null,
      parsedMetadata: { capture: parentExpenseId ? { feeOfEventId: 999777, parentExpenseId } : { eventId: 999777 } },
    }, { countsForStreak: false });
    const main = await captured("main");
    const fee = await captured("fee", main.id!);
    const read = await db.transaction(async (tx) => {
      const rowsRead = async () => {
        const [rows] = await tx.execute(sql`SHOW SESSION STATUS LIKE 'Handler_read%'`);
        return (rows as unknown as Array<{ Value: string }>).reduce((sum, row) => sum + Number(row.Value), 0);
      };
      const before = await rowsRead();
      await deleteLedgerEntryInTx(tx, owner, main.id!);
      return (await rowsRead()) - before;
    });
    const left = await db.select({ id: expenses.id }).from(expenses).where(and(eq(expenses.userId, TEN_YEAR_USER), eq(expenses.id, fee.id!)));
    expect(left).toEqual([]);
    expect(read).toBeLessThan(200);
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

  itWithDatabase("counts the purposes already saved when the counters are created", async () => {
    const text = readFileSync("db/migrations/0071_ledger_layout_and_scale.sql", "utf8");
    const statement = text.split("--> statement-breakpoint").find((part) => part.includes("INSERT INTO `user_purpose_counts`"))!;
    const id = BUSINESS_ONLY_USER;
    const mine = and(eq(expenses.userId, id), eq(expenses.userType, "local"));
    await db.delete(expenses).where(mine);
    const saved = (category: string, subCategory: string | null, extra: Partial<typeof expenses.$inferInsert> = {}) => ({
      userId: id, userType: "local", type: "expense", amount: "10.00", category, subCategory, description: "x", source: "manual", date: new Date("2026-12-01T10:00:00.000Z"), ...extra,
    });
    const salary = (sub: string | null, version = "2.1") => ({ type: "income", purposeCategoryId: "salary", purposeSubId: sub, purposeVersion: version });
    await db.insert(expenses).values([
      // By its ids, where several purposes share the names.
      saved("مرتب", "مرتب أساسي", salary("base")), saved("مرتب", "مرتب أساسي", salary("base")),
      // Names several purposes share, with no current ids, prove nothing.
      saved("مرتب", "مرتب أساسي", salary(null)), saved("مرتب", "مرتب أساسي", salary("base", "2.0")),
      // By names that stand for one purpose, whatever the row's version.
      saved("فواتير", "كهرباء"), saved("فواتير", "كهرباء", { purposeCategoryId: "bills", purposeSubId: "electricity", purposeVersion: "2.1" }),
      saved("تسوق", null), saved("كلام", "مش معروف"),
      saved("فواتير", "كهرباء", { businessId: 77 }),
    ]);
    // The migration's own statement, for this person's rows only.
    await db.execute(sql.raw(statement.replace("WHERE `purpose_category_id` IS NOT NULL", `WHERE \`user_id\` = ${id} AND \`purpose_category_id\` IS NOT NULL`)));
    const counts = await db.select().from(userPurposeCounts).where(and(eq(userPurposeCounts.userId, id), eq(userPurposeCounts.userType, "local")));
    expect(counts.map((row) => `${row.scope} ${row.purposeCategoryId}/${row.purposeSubId} ${row.saveCount}`).sort()).toEqual([
      "business bills/electricity 1", "personal bills/electricity 2", "personal salary/base 2", "personal shopping/other 1",
    ]);
  }, 60_000);

  itWithDatabase("finds an entry by the words of its bank fee, and pages to the first entry without losing one", async () => {
    const owner = { userId: BUSINESS_ONLY_USER, userType: "local" };
    const mine = and(eq(expenses.userId, owner.userId), eq(expenses.userType, "local"));
    await db.delete(expenses).where(mine);
    const caller = expenseRouter.createCaller(contextOf(BUSINESS_ONLY_USER));
    const date = new Date(Date.now() - 86_400_000);
    const main = await createLedgerEntry(owner, { type: "expense", amount: 500, category: "تحويل", subCategory: "سحب ATM", description: "سحب", source: "sms", date }, { countsForStreak: false });
    await createLedgerEntry(owner, { type: "expense", amount: 5, category: "أقساط وفوايد", subCategory: "رسوم بنكية", description: "رسوم بنكية", source: "sms", date, parentExpenseId: main.id! }, { countsForStreak: false });
    expect((await caller.searchTransactions({ query: "رسوم" })).items.map((item) => item.id)).toEqual([main.id]);

    // Fifty coffees in the last months, several in one second, and three from years before.
    const days = [...Array.from({ length: 50 }, (_, i) => 1 + Math.floor(i / 4) * 5), 900, 901, 2_000];
    const today = Math.floor(Date.now() / 1_000) * 1_000;
    await db.insert(expenses).values(days.map((day) => ({ userId: owner.userId, userType: "local", type: "expense", amount: "40.00", category: "أكل وشرب", subCategory: "قهوة وكافيه", description: "قهوة الصبح", source: "manual", date: new Date(today - day * 86_400_000) })));
    const seen: number[] = [];
    const sizes: number[] = [];
    let cursor: string | undefined;
    do {
      const page = await caller.searchTransactions({ query: "قهوة", cursor });
      seen.push(...page.items.map((item) => item.id));
      sizes.push(page.items.length);
      cursor = page.nextCursor ?? undefined;
    } while (cursor && sizes.length < 20);
    const all = await db.select({ id: expenses.id }).from(expenses).where(and(mine, eq(expenses.description, "قهوة الصبح"))).orderBy(sql`date DESC, id DESC`);
    expect(seen).toEqual(all.map((row) => row.id));
    // Two full pages and the rest, then straight to the entries of years before.
    expect(sizes).toEqual([20, 20, 10, 2, 1]);
  }, 60_000);
});
