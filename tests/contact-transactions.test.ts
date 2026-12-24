/**
 * Contact-scoped transaction listing and paging against MySQL:
 * - `expense.list({ contactId })` returns every entry linked to that contact, even older than 100 newer rows,
 *   and never returns unrelated unlinked rows whose text happens to share a word.
 * - Rows returned for a contact agree with `expense.getDebtBalances`.
 * - `expense.list({ contactId: null })` returns only unlinked entries.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Context } from "../api/context";
import { db } from "../api/queries/connection";
import { expenseRouter } from "../api/expense-router";
import { expenses, userContacts } from "../db/schema";

const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");

const user = { userId: 88_989, userType: "local" as const };

async function clean() {
  await db.delete(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType)));
  await db.delete(userContacts).where(and(eq(userContacts.userId, user.userId), eq(userContacts.userType, user.userType)));
}

function makeCaller() {
  return expenseRouter.createCaller({
    user: { id: user.userId, type: user.userType, plan: "free", role: "user", name: "Contact Tester" },
    req: new Request("http://localhost/api/trpc/expense.list"),
    resHeaders: new Headers(),
    ip: "127.0.0.1",
  } as unknown as Context);
}

describe("contact-scoped transaction listing", () => {
  beforeEach(clean);
  afterAll(clean);

  itWithDatabase("filters and pages by contactId so older loans match the debt balance and unlinked rows never leak in", async () => {
    const [aliInsert] = await db.insert(userContacts).values({
      userId: user.userId,
      userType: user.userType,
      name: "علي",
      relation: "صاحبي",
    });
    const aliId = Number((aliInsert as { insertId?: number }).insertId);

    const [mahmoudInsert] = await db.insert(userContacts).values({
      userId: user.userId,
      userType: user.userType,
      name: "محمود",
      relation: "صاحبي",
    });
    const mahmoudId = Number((mahmoudInsert as { insertId?: number }).insertId);

    // Older loans for Mahmoud (saved without his name in the text) and Ali
    await db.insert(expenses).values([
      {
        userId: user.userId,
        userType: user.userType,
        type: "transfer",
        amount: "500.00",
        category: "تحويل",
        subCategory: "دين/سلفة",
        description: "سلفة قديمة",
        rawText: "سلفة 500",
        source: "manual",
        date: new Date("2026-06-01T10:00:00Z"),
        contactId: mahmoudId,
        parsedMetadata: { direction: "outgoing" },
      },
      {
        userId: user.userId,
        userType: user.userType,
        type: "transfer",
        amount: "200.00",
        category: "تحويل",
        subCategory: "دين/سلفة",
        description: "رد جزء",
        rawText: "رد 200",
        source: "manual",
        date: new Date("2026-06-15T10:00:00Z"),
        contactId: mahmoudId,
        parsedMetadata: { direction: "incoming" },
      },
      {
        userId: user.userId,
        userType: user.userType,
        type: "transfer",
        amount: "150.00",
        category: "تحويل",
        subCategory: "دين/سلفة",
        description: "سلفة لعلي",
        rawText: "سلفة لعلي 150",
        source: "manual",
        date: new Date("2026-06-20T10:00:00Z"),
        contactId: aliId,
        parsedMetadata: { direction: "outgoing" },
      },
    ]);

    // 110 newer unrelated rows, including "قهوة على الصبح" (which matches "علي" in text search)
    const newer = Array.from({ length: 110 }, (_, idx) => ({
      userId: user.userId,
      userType: user.userType,
      type: "expense",
      amount: "25.00",
      category: "أكل وشرب",
      subCategory: "قهوة",
      description: idx === 0 ? "قهوة على الصبح" : `قهوة ${idx}`,
      rawText: idx === 0 ? "قهوة على الصبح 25" : `قهوة ${idx}`,
      source: "manual",
      date: new Date(Date.UTC(2026, 10, 1) + idx * 3600_000),
      contactId: null,
    }));
    await db.insert(expenses).values(newer);

    const caller = makeCaller();

    // 1. Ali's list contains only his linked entry, never "قهوة على الصبح"
    const aliPage = await caller.list({ contactId: aliId, limit: 50 });
    expect(aliPage.items).toHaveLength(1);
    expect(aliPage.items[0].contactId).toBe(aliId);
    expect(aliPage.items[0].description).toBe("سلفة لعلي");

    // 2. Mahmoud's list finds both June loans across pages despite 110 newer rows, matching his 300 balance
    const page1 = await caller.list({ contactId: mahmoudId, limit: 1 });
    expect(page1.items).toHaveLength(1);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await caller.list({ contactId: mahmoudId, limit: 1, cursor: page1.nextCursor ?? undefined });
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();

    const mahmoudRows = [...page1.items, ...page2.items];
    expect(mahmoudRows.every((r) => r.contactId === mahmoudId)).toBe(true);

    const debts = await caller.getDebtBalances();
    const mahmoudDebt = debts.balances.find((b) => b.contactId === mahmoudId);
    expect(mahmoudDebt?.balance).toBe(300);
    const netFromRows = mahmoudRows.reduce((sum, r) => {
      const dir = (r.parsedMetadata as { direction?: string } | null)?.direction;
      const amt = Math.abs(Number(r.amount));
      return sum + (dir === "incoming" ? -amt : amt);
    }, 0);
    expect(netFromRows).toBe(mahmoudDebt?.balance);

    // 3. contactId: null returns only unlinked rows
    const unlinkedPage = await caller.list({ contactId: null, limit: 20 });
    expect(unlinkedPage.items.length).toBe(20);
    expect(unlinkedPage.items.every((r) => r.contactId === null)).toBe(true);
  });

  itWithDatabase("filters unlinked cashflow-v1 loans with loanOnly instead of type transfer", async () => {
    await db.insert(expenses).values([
      {
        userId: user.userId,
        userType: user.userType,
        type: "expense",
        amount: "400.00",
        category: "تحويل",
        subCategory: "دين/سلفة",
        description: "سلفة من غير اسم",
        rawText: "سلفة 400",
        source: "manual",
        date: new Date("2026-08-01T10:00:00Z"),
        contactId: null,
        parsedMetadata: {
          direction: "outgoing",
          financial: { version: 1, kind: "loan", movement: "out", excluded: false },
        },
      },
      {
        userId: user.userId,
        userType: user.userType,
        type: "income",
        amount: "150.00",
        category: "تحويل",
        subCategory: "دين/سلفة",
        description: "رد سلفة من غير اسم",
        rawText: "رد سلفة 150",
        source: "manual",
        date: new Date("2026-08-10T10:00:00Z"),
        contactId: null,
        parsedMetadata: {
          direction: "incoming",
          financial: { version: 1, kind: "loan", movement: "in", excluded: false },
        },
      },
      {
        userId: user.userId,
        userType: user.userType,
        type: "expense",
        amount: "60.00",
        category: "أكل وشرب",
        subCategory: "عام",
        description: "غداء عادي",
        rawText: "غداء 60",
        source: "manual",
        date: new Date("2026-08-11T10:00:00Z"),
        contactId: null,
      },
    ]);

    const caller = makeCaller();
    const unlinkedLoans = await caller.list({ contactId: null, loanOnly: true, limit: 50 });
    expect(unlinkedLoans.items).toHaveLength(2);
    expect(unlinkedLoans.items.map((r) => r.description).sort()).toEqual(["رد سلفة من غير اسم", "سلفة من غير اسم"]);
  });
});
