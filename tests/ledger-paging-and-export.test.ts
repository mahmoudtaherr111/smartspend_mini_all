import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, desc, eq, sql } from "drizzle-orm";
import ExcelJS from "exceljs";
import { Hono } from "hono";
import { db } from "../api/queries/connection";
import { adminAuditLogs, expenses, localUsers } from "../db/schema";
import { expenseRouter } from "../api/expense-router";
import { exportRouter, streamAdminUsersExport } from "../api/export-router";
import { getSmartProfile } from "../api/services/user-profile-service";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");
const withDatabase = process.env.RUN_DB_INTEGRATION === "1";

const LONG = 88_961;
const TODAY = 88_962;
const SEARCH = 88_963;
const STREAK = 88_964;
const ADMIN_EXPORT = 88_965;
const contextOf = (id: number, type: "local" | "oauth" = "local") => ({ user: { id, type, email: "o@example.com", name: "Owner" } });
const adminContextOf = (id: number) => ({
  user: { id, type: "local" as const, role: "admin" as const, plan: "free" as const, email: "a@example.com", name: "Admin", staffUntil: Date.now() + 3_600_000 },
  req: new Request("http://localhost/api/trpc"),
  ip: "127.0.0.1",
});

async function clean() {
  if (!withDatabase) return;
  for (const id of [LONG, TODAY, SEARCH, STREAK]) await db.delete(expenses).where(eq(expenses.userId, id));
  await db.delete(adminAuditLogs).where(eq(adminAuditLogs.adminId, ADMIN_EXPORT));
  await db.delete(localUsers).where(sql`${localUsers.id} BETWEEN 980000 AND 986000 OR ${localUsers.id} IN (${STREAK}, ${ADMIN_EXPORT})`);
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
    expect(workbook.worksheets[0].views[0]?.rightToLeft).toBe(true);

    const enCaller = exportRouter.createCaller({ ...contextOf(TODAY), language: "en" } as never);
    const enXlsx = await enCaller.myExpenses({ format: "xlsx" });
    const enWorkbook = new ExcelJS.Workbook();
    await enWorkbook.xlsx.load(Buffer.from(String(enXlsx.data), "base64") as unknown as ExcelJS.Buffer);
    expect(enWorkbook.worksheets[0].views[0]?.rightToLeft).toBeFalsy();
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

describe("search wildcards are treated literally", () => {
  beforeAll(async () => {
    if (!withDatabase) return;
    await db.insert(expenses).values([
      row(SEARCH, 50, new Date("2026-12-20T10:00:00Z"), { description: "قهوة الصبح", rawText: "قهوة 50" }),
      row(SEARCH, 200, new Date("2026-12-21T10:00:00Z"), { description: "خصم 50% على الطلب", rawText: "خصم 50%" }),
    ]);
  });
  afterAll(clean);

  itWithDatabase("matches literal percent and underscore instead of every row", async () => {
    const caller = expenseRouter.createCaller(contextOf(SEARCH));
    expect((await caller.searchTransactions({ query: "%%" })).items).toEqual([]);
    expect((await caller.searchTransactions({ query: "__" })).items).toEqual([]);
    const literal = await caller.searchTransactions({ query: "50%" });
    expect(literal.items.map((entry) => entry.description)).toEqual(["خصم 50% على الطلب"]);
  });
});

describe("streak liveness in getSmartProfile", () => {
  afterAll(clean);

  itWithDatabase("returns 0 when the last recorded day is older than yesterday in Cairo, and keeps active streaks", async () => {
    const staleDate = new Date(Date.now() - 5 * 86_400_000);
    await db.insert(localUsers).values({
      id: STREAK,
      name: "Streak tester",
      phone: "01000088964",
      password: "x",
      currentStreak: 7,
      highestStreak: 12,
      lastStreakAt: staleDate,
    } as never);

    const stale = await getSmartProfile(STREAK, "local");
    expect(stale.gamification.currentStreak).toBe(0);
    expect(stale.gamification.highestStreak).toBe(12);

    await db.update(localUsers).set({ lastStreakAt: new Date() }).where(eq(localUsers.id, STREAK));
    const active = await getSmartProfile(STREAK, "local");
    expect(active.gamification.currentStreak).toBe(7);
    expect(active.gamification.highestStreak).toBe(12);
  });
});

describe("admin user export streams past 5,000 rows", () => {
  beforeAll(async () => {
    if (!withDatabase) return;
    const rows = Array.from({ length: 5_001 }, (_, i) => ({
      id: 980_000 + i,
      name: `Export User ${i}`,
      phone: `0109${String(i).padStart(7, "0")}`,
      password: "x",
      role: "user" as const,
      plan: "free" as const,
    }));
    for (let i = 0; i < rows.length; i += 1_000) {
      await db.insert(localUsers).values(rows.slice(i, i + 1_000) as never);
    }
  }, 120_000);
  afterAll(clean);

  itWithDatabase("exports every local user without stopping at 5,000 and preserves phone numbers", async () => {
    const caller = exportRouter.createCaller(adminContextOf(ADMIN_EXPORT) as never);
    const json = await caller.allUsers({ format: "json" });
    if (json.format !== "json") throw new Error("json expected");
    const exported = json.data.filter((u) => String(u["الاسم"]).startsWith("Export User "));
    expect(exported).toHaveLength(5_001);
    expect(exported[0]["التليفون"]).toBe("01090000000");
    expect(exported[5_000]["التليفون"]).toBe("01090005000");
  }, 120_000);

  itWithDatabase("streams CSV and JSON over HTTP with headers, phone numbers, and audit logging", async () => {
    const app = new Hono();
    app.post("/api/admin/export/users", (c) => streamAdminUsersExport(c, adminContextOf(ADMIN_EXPORT) as never));

    const csvRes = await app.request("http://localhost/api/admin/export/users?format=csv", { method: "POST" });
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-disposition")).toContain("users_export.csv");
    const csvBuf = Buffer.from(await csvRes.arrayBuffer());
    expect(csvBuf.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
    const csvLinesList = csvBuf.subarray(3).toString("utf8").split("\r\n");
    expect(csvLinesList[0]).toContain('"التليفون"');
    const matchingCsv = csvLinesList.filter((line) => line.includes("Export User "));
    expect(matchingCsv).toHaveLength(5_001);
    expect(matchingCsv[0]).toContain("01090000000");
    expect(matchingCsv[5_000]).toContain("01090005000");

    const jsonRes = await app.request("http://localhost/api/admin/export/users?format=json", { method: "POST" });
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get("content-disposition")).toContain("users_export.json");
    const parsed = (await jsonRes.json()) as Record<string, string>[];
    const matchingJson = parsed.filter((u) => String(u["الاسم"]).startsWith("Export User "));
    expect(matchingJson).toHaveLength(5_001);
    expect(matchingJson[0]["التليفون"]).toBe("01090000000");
    expect(matchingJson[5_000]["التليفون"]).toBe("01090005000");

    const logs = await db
      .select()
      .from(adminAuditLogs)
      .where(and(eq(adminAuditLogs.adminId, ADMIN_EXPORT), eq(adminAuditLogs.action, "EXPORT_ALL_USERS")))
      .orderBy(desc(adminAuditLogs.id))
      .limit(5);
    expect(logs.some((log) => (log.details as { streaming?: boolean } | null)?.streaming === true)).toBe(true);
  }, 120_000);
});
