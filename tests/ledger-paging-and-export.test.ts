import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import ExcelJS from "exceljs";
import { db } from "../api/queries/connection";
import { expenses } from "../db/schema";
import { expenseRouter } from "../api/expense-router";
import { exportRouter } from "../api/export-router";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");
const withDatabase = process.env.RUN_DB_INTEGRATION === "1";

const LONG = 88_961;
const TODAY = 88_962;
const contextOf = (id: number, type: "local" | "oauth" = "local") => ({ user: { id, type, email: "o@example.com", name: "Owner" } });

async function clean() {
  if (!withDatabase) return;
  for (const id of [LONG, TODAY]) await db.delete(expenses).where(eq(expenses.userId, id));
}

const row = (userId: number, amount: number, date: Date, extra: Partial<typeof expenses.$inferInsert> = {}) => ({
  userId, userType: "local", type: "expense" as const, amount: amount.toFixed(2), category: "أكل وشرب", subCategory: "مطاعم",
  description: "غدا", rawText: "غدا", source: "manual" as const, date, ...extra,
});

/** Several entries of one day share the same second, so a page can end between two of them. */
const COUNT = 12_345;

describe("a long ledger", () => {
  beforeAll(async () => {
    await clean();
    if (!withDatabase) return;
    const start = Date.UTC(2016, 11, 24, 10);
    const rows = Array.from({ length: COUNT }, (_, i) => row(LONG, (i % 500) + 0.25, new Date(start + Math.floor(i / 7) * 86_400_000)));
    for (let i = 0; i < rows.length; i += 1_000) await db.insert(expenses).values(rows.slice(i, i + 1_000));
    // The database plans by its own counts of the table, which still say it is empty.
    await db.execute(sql`ANALYZE TABLE expenses`);
    // The same number in the other kind of account is another person.
    await db.insert(expenses).values(row(LONG, 9_999, new Date(start), { userType: "oauth" }));
  }, 120_000);
  afterAll(clean);

  itWithDatabase("is exported whole, in every format, and adds up to the ledger", async () => {
    const caller = exportRouter.createCaller(contextOf(LONG));
    const [{ total }] = await db.select({ total: sql<string>`SUM(${expenses.amount})` }).from(expenses).where(and(eq(expenses.userId, LONG), eq(expenses.userType, "local")));

    const json = await caller.myExpenses({ format: "json" });
    if (json.format !== "json") throw new Error("json expected");
    expect(json.data).toHaveLength(COUNT);
    expect(json.data.reduce((sum, entry) => sum + Number(entry["المبلغ"]), 0)).toBeCloseTo(Number(total), 2);
    expect(json.data[json.data.length - 1]["التاريخ"]).toBe("2016-12-24");

    const csv = await caller.myExpenses({ format: "csv" });
    expect(String(csv.data).split("\r\n")).toHaveLength(COUNT + 1);

    const xlsx = await caller.myExpenses({ format: "xlsx" });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(String(xlsx.data), "base64") as unknown as ExcelJS.Buffer);
    expect(workbook.worksheets[0].rowCount).toBe(COUNT + 1);
  }, 120_000);

  itWithDatabase("is read to its first entry, a page at a time", async () => {
    const caller = expenseRouter.createCaller(contextOf(LONG));
    const ids = new Set<number>();
    let cursor: string | undefined;
    do {
      const page = await caller.list({ limit: 100, cursor, groupLinkedFees: true });
      expect(page.total).toBeNull();
      for (const entry of page.items) ids.add(entry.id);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(ids.size).toBe(COUNT);
  }, 120_000);
});

describe("a range that ends today", () => {
  beforeAll(async () => {
    if (!withDatabase) return;
    // Cairo is two hours ahead of UTC in December: the day runs from 22:00 to 22:00.
    await db.insert(expenses).values([
      row(TODAY, 1, new Date("2026-12-21T21:59:59Z")),
      row(TODAY, 10, new Date("2026-12-21T22:01:00Z")),
      row(TODAY, 100, new Date("2026-12-22T21:59:00Z")),
      row(TODAY, 1_000, new Date("2026-12-22T22:00:00Z")),
    ]);
  });
  afterAll(clean);

  itWithDatabase("includes the whole day in Cairo, in an export and in the list", async () => {
    const range = { startDate: "2026-12-22", endDate: "2026-12-22" };
    const file = await exportRouter.createCaller(contextOf(TODAY)).myExpenses({ format: "json", ...range });
    if (file.format !== "json") throw new Error("json expected");
    expect(file.data.map((entry) => entry["المبلغ"])).toEqual([100, 10]);
    const page = await expenseRouter.createCaller(contextOf(TODAY)).list({ ...range, count: true });
    expect(page.items.map((entry) => Number(entry.amount))).toEqual([100, 10]);
    expect(page.total).toBe(2);
    expect(page.nextCursor).toBeNull();
  });
});
