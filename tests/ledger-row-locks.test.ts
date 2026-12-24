import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { expenseDailyRollups, expenses, ledgerCommitmentJobs, localUsers, userPurposeCounts } from "../db/schema";
import { db } from "../api/queries/connection";
import { expenseRouter } from "../api/expense-router";
import { createLedgerEntry, deleteLedgerEntryInTx, insertLedgerEntriesInTx, updateLedgerEntryInTx, type LedgerTx, type NewLedgerEntry } from "../api/services/ledger-writer";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

// `expenses` is stored by owner, so accounts with neighbouring ids are neighbours on disk. These ids are above every
// other test's: nothing follows the last one, as nothing follows the newest account of the app.
const [BEFORE, OWNER, AFTER] = [98_901, 98_902, 98_903];
const NEW_ACCOUNTS = Array.from({ length: 8 }, (_, i) => 98_911 + i);

const entry = (minute: number, extra: Partial<NewLedgerEntry> = {}): NewLedgerEntry => ({
  type: "expense", amount: 10 + minute, category: "أكل وشرب", subCategory: "مطعم", description: "غدا", source: "manual",
  date: new Date(Date.UTC(2026, 11, 1, 10, minute)), ...extra,
});

async function cleanUp() {
  for (const id of [BEFORE, OWNER, AFTER, ...NEW_ACCOUNTS]) {
    for (const table of [expenses, expenseDailyRollups, userPurposeCounts, ledgerCommitmentJobs]) await db.delete(table).where(eq(table.userId, id));
    await db.delete(localUsers).where(eq(localUsers.id, id));
  }
}

describeWithDatabase("one person's write and the accounts stored beside them", () => {
  beforeEach(async () => {
    await cleanUp();
    await db.insert(localUsers).values([BEFORE, OWNER, AFTER, ...NEW_ACCOUNTS].map((id) => ({ id, phone: `syn-locks-${id}`, name: "Synthetic", password: "synthetic" })));
  });
  afterAll(async () => {
    if (process.env.RUN_DB_INTEGRATION === "1") await cleanUp();
  });

  const owner = { userId: OWNER, userType: "local" };

  /** While `write` is still uncommitted, both neighbours save their first entry. */
  async function neighboursSaveDuring(write: (tx: LedgerTx) => Promise<unknown>) {
    await db.transaction(async (tx) => {
      await write(tx);
      for (const userId of [BEFORE, AFTER]) {
        await db.transaction(async (other) => {
          await other.execute(sql`SET SESSION innodb_lock_wait_timeout = 2`);
          try {
            await insertLedgerEntriesInTx(other, { userId, userType: "local" }, [entry(1)]);
          } finally {
            await other.execute(sql`SET SESSION innodb_lock_wait_timeout = DEFAULT`);
          }
        });
      }
    });
  }

  it.each([1, 3, 40])("lets both save while an entry is deleted from a ledger of %i", async (count) => {
    const ids: number[] = [];
    for (let i = 0; i < count; i++) ids.push((await createLedgerEntry(owner, entry(i), { countsForStreak: false })).id!);
    await neighboursSaveDuring((tx) => deleteLedgerEntryInTx(tx, owner, ids[count - 1]));
  }, 30_000);

  it.each([1, 3, 40])("lets both save while an entry is corrected in a ledger of %i", async (count) => {
    const ids: number[] = [];
    for (let i = 0; i < count; i++) ids.push((await createLedgerEntry(owner, entry(i), { countsForStreak: false })).id!);
    await neighboursSaveDuring((tx) => updateLedgerEntryInTx(tx, owner, ids[count - 1], { amount: 99 }));
  }, 30_000);

  it("saves the first list of several new accounts at the same moment", async () => {
    const saved = await Promise.all(NEW_ACCOUNTS.map((id) =>
      expenseRouter.createCaller({ user: { id, type: "local", email: "locks@example.com", name: "Synthetic" } } as never).batchCreate([1, 2].map((n) => ({
        type: "expense" as const, amount: n * 10, category: "أكل وشرب", subCategory: "مطعم", description: "غدا", rawText: "غدا", source: "manual", clientRequestId: `locks-${id}-${n}`,
      })) as never)));
    expect(saved.map((result) => result.count)).toEqual(NEW_ACCOUNTS.map(() => 2));
  }, 30_000);
});
