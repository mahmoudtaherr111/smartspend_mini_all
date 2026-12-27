/**
 * Every id a commitment keeps is the caller's own, against a migrated MySQL (npm run test:db): a business, a person or
 * an entry of somebody else is refused, on a new commitment and on a change, for both kinds of account.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { expenseDailyRollups, expenses, localUsers, scheduledCashflows, userBusinesses, userContacts, users } from "../db/schema";
import { db } from "../api/queries/connection";
import { appRouter } from "../api/router";
import { createLedgerEntry } from "../api/services/ledger-writer";

const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const OWNER = 97_101;
const OTHER = 97_102;
const ids = [OWNER, OTHER];
const caller = (type: "local" | "oauth") =>
  appRouter.createCaller({
    user: { id: OTHER, name: "Somebody else", type, role: "user", plan: "ultra" },
    req: new Request("http://localhost/api/trpc"),
    ip: "127.0.0.1",
  } as never);

async function clean() {
  for (const table of [scheduledCashflows, userContacts, userBusinesses, expenses, expenseDailyRollups]) {
    await db.delete(table).where(inArray(table.userId, ids));
  }
  await db.delete(localUsers).where(inArray(localUsers.id, ids));
  await db.delete(users).where(inArray(users.id, ids));
}

describeWithDatabase("the ids a commitment keeps", () => {
  let business: number;
  let contact: number;
  let entry: number;

  beforeAll(async () => {
    await clean();
    await db.insert(localUsers).values(ids.map((id) => ({ id, name: `Commitments ${id}`, phone: `010000${id}`, password: "x" })) as never);
    await db.insert(users).values({ id: OTHER, unionId: `commitments-${OTHER}`, name: "Commitments google", email: "commitments_google@example.invalid" } as never);
    const [b] = await db.insert(userBusinesses).values({ userId: OWNER, userType: "local", name: "Shop", type: "retail" } as never);
    const [c] = await db.insert(userContacts).values({ userId: OWNER, userType: "local", name: "Mona" } as never);
    business = b.insertId;
    contact = c.insertId;
    entry = (await createLedgerEntry({ userId: OWNER, userType: "local" }, { amount: 500, type: "expense", category: "سكن", subCategory: "إيجار", date: new Date() } as never)).id;
  });
  afterAll(clean);

  describe.each(["local", "oauth"] as const)("a %s account", (type) => {
    const rent = { shape: "recurring" as const, kind: "rent" as const, title: "الإيجار", amount: 500, startDay: "2027-01-05" };
    const kept = () => db.select().from(scheduledCashflows).where(and(eq(scheduledCashflows.userId, OTHER), eq(scheduledCashflows.userType, type)));

    it("is refused somebody else's person or entry on a new commitment", async () => {
      await expect(caller(type).commitments.create({ ...rent, beneficiaryContactId: contact })).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(caller(type).commitments.create({ ...rent, contactId: contact })).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(caller(type).commitments.create({ ...rent, originExpenseId: entry })).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(caller(type).commitments.create({ ...rent, amount: undefined, shape: "balance", kind: "debt", contactName: "كريم", totalAmount: 500, originExpenseId: entry })).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await kept()).toEqual([]);
    });

    it("is refused somebody else's business or person on a change", async () => {
      const { id } = await caller(type).commitments.create(rent);
      await expect(caller(type).coach.updateCashflow({ id, businessId: business })).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(caller(type).coach.updateCashflow({ id, contactId: contact })).rejects.toMatchObject({ code: "NOT_FOUND" });
      const [row] = await kept();
      expect([row.businessId, row.contactId]).toEqual([null, null]);
    });

    it("keeps its own business", async () => {
      const [mine] = await db.insert(userBusinesses).values({ userId: OTHER, userType: type, name: "Mine", type: "retail" } as never);
      const { id } = await caller(type).commitments.create(rent);
      await caller(type).coach.updateCashflow({ id, businessId: mine.insertId });
      await caller(type).coach.updateCashflow({ id, businessId: null });
      await caller(type).coach.updateCashflow({ id, businessId: mine.insertId });
      expect((await kept()).find((row) => row.id === id)?.businessId).toBe(mine.insertId);
    });
  });
});
