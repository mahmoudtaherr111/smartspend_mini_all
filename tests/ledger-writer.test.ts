import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { expenseDailyRollups, expenses, localUsers, systemSettings, userContacts, userPurposeCounts } from "../db/schema";
import { invalidateSettingsCache } from "../api/lib/settings-cache";
import { db } from "../api/queries/connection";
import {
  createLedgerEntry,
  deleteLedgerEntry,
  insertLedgerEntriesInTx,
  transferBusinessPurposeCountsToPersonal,
  updateLedgerEntry,
  type NewLedgerEntry,
} from "../api/services/ledger-writer";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

describeWithDatabase("the ledger writer", () => {
  const owner = { userId: 88811, userType: "local" };
  const phone = "+201000088811";

  const entry = (overrides: Partial<NewLedgerEntry> = {}): NewLedgerEntry => ({
    type: "expense",
    amount: 120,
    category: "طعام",
    description: "غدا",
    rawText: "غدا 120",
    source: "manual",
    date: new Date("2026-10-20T10:00:00.000Z"),
    ...overrides,
  });

  const rowsOf = (userType = owner.userType) =>
    db.select().from(expenses).where(and(eq(expenses.userId, owner.userId), eq(expenses.userType, userType)));

  const spentOn = async (day: string) => {
    const [rollup] = await db
      .select()
      .from(expenseDailyRollups)
      .where(
        and(
          eq(expenseDailyRollups.userId, owner.userId),
          eq(expenseDailyRollups.userType, owner.userType),
          eq(expenseDailyRollups.day, day),
        ),
      );
    return Number(rollup?.expense ?? 0);
  };

  const cleanUp = async () => {
    for (const userType of ["local", "oauth"]) {
      await db.delete(expenseDailyRollups).where(and(eq(expenseDailyRollups.userId, owner.userId), eq(expenseDailyRollups.userType, userType)));
      await db.delete(userPurposeCounts).where(and(eq(userPurposeCounts.userId, owner.userId), eq(userPurposeCounts.userType, userType)));
      await db.delete(expenses).where(and(eq(expenses.userId, owner.userId), eq(expenses.userType, userType)));
      await db.delete(userContacts).where(and(eq(userContacts.userId, owner.userId), eq(userContacts.userType, userType)));
    }
    await db.delete(localUsers).where(eq(localUsers.id, owner.userId));
  };

  beforeEach(async () => {
    await cleanUp();
    await db.insert(localUsers).values({ id: owner.userId, name: "Ledger Writer Test", phone, password: "x" });
  });
  afterAll(cleanUp);

  it("saves the row with its rollup and gives back the saved row when the request is retried", async () => {
    const first = await createLedgerEntry(owner, entry({ clientRequestId: "ledger-writer-retry" }));
    const retry = await createLedgerEntry(owner, entry({ clientRequestId: "ledger-writer-retry" }));

    expect(first.existing).toBeNull();
    expect(retry.existing?.id).toBe(first.id);
    expect(await rowsOf()).toHaveLength(1);
    expect(await spentOn("2026-10-20")).toBe(120);
  });

  it("moves the streak only for a save that counts for it", async () => {
    const streak = async () =>
      (await db.select({ current: localUsers.currentStreak }).from(localUsers).where(eq(localUsers.id, owner.userId)))[0]?.current ?? 0;

    await createLedgerEntry(owner, entry(), { countsForStreak: false });
    expect(await streak()).toBe(0);
    await createLedgerEntry(owner, entry());
    expect(await streak()).toBe(1);
  });

  it("stores a refund negative, in the category it was bought from", async () => {
    const { id } = await createLedgerEntry(owner, entry({ amount: 40, direction: "incoming" }));
    const [row] = await db.select().from(expenses).where(eq(expenses.id, id!));

    expect(Number(row.amount)).toBe(-40);
    expect(row.category).toBe("طعام");
    expect(await spentOn("2026-10-20")).toBe(-40);
  });

  it("adds several rows with consecutive ids and counts each row for its contact", async () => {
    const [contact] = await db.insert(userContacts).values({ userId: owner.userId, userType: owner.userType, name: "أحمد" });
    const contactId = Number((contact as { insertId?: number }).insertId);

    const ids = await db.transaction((tx) =>
      insertLedgerEntriesInTx(tx, owner, [entry({ contactId }), entry({ amount: 30, contactId })]),
    );

    const saved = await rowsOf();
    expect(ids).toEqual(saved.map((row) => row.id).sort((a, b) => a - b));
    expect(ids[1]).toBe(ids[0] + 1);
    const [counted] = await db.select().from(userContacts).where(eq(userContacts.id, contactId));
    expect(counted.transactionCount).toBe(2);
    expect(await spentOn("2026-10-20")).toBe(150);
  });

  it("moves the rollup on an edit and backs it out on a delete", async () => {
    const { id } = await createLedgerEntry(owner, entry());

    await updateLedgerEntry(owner, id!, { amount: 200, date: new Date("2026-10-21T10:00:00.000Z") });
    expect(await spentOn("2026-10-20")).toBe(0);
    expect(await spentOn("2026-10-21")).toBe(200);

    const removed = await deleteLedgerEntry(owner, id!);
    expect(Number(removed.amount)).toBe(200);
    expect(await rowsOf()).toHaveLength(0);
    expect(await spentOn("2026-10-21")).toBe(0);
  });

  it("re-files a transfer to a person under a spending or own-money purpose, and the totals follow", async () => {
    // A bank transfer the capture read as "to a person": out of the person's account, counted as spending.
    await db.insert(systemSettings).values({ key: "capture_financial_version", value: "cashflow-v1" }).onDuplicateKeyUpdate({ set: { value: "cashflow-v1" } });
    invalidateSettingsCache();
    onTestFinished(async () => {
      await db.delete(systemSettings).where(eq(systemSettings.key, "capture_financial_version"));
      invalidateSettingsCache();
    });
    const { id } = await createLedgerEntry(owner, entry({ amount: 300, category: "تحويل", direction: "outgoing", movementKind: "personal_transfer" }));

    await updateLedgerEntry(owner, id!, { purpose: { category: "groceries", sub: "bakery" } });
    let [row] = await rowsOf();
    expect(row).toMatchObject({ type: "expense", purposeCategoryId: "groceries", purposeSubId: "bakery" });
    expect((row.parsedMetadata as { financial: { kind: string; excluded: boolean } }).financial).toMatchObject({ kind: "spending", excluded: false });
    expect(await spentOn("2026-10-20")).toBe(300);

    // The same row was really the credit card's repayment: it leaves the totals.
    await updateLedgerEntry(owner, id!, { purpose: { category: "own_money", sub: "card_payment" } });
    [row] = await rowsOf();
    expect((row.parsedMetadata as { financial: { kind: string; excluded: boolean } }).financial).toMatchObject({ kind: "card_payment", excluded: true });
    expect(await spentOn("2026-10-20")).toBe(0);

    // An income purpose cannot describe money that went out.
    await expect(updateLedgerEntry(owner, id!, { purpose: { category: "salary", sub: "base" } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("refuses a row of another user, including a Google user with the same id", async () => {
    const { id } = await createLedgerEntry(owner, entry());
    const sameIdOtherKind = { userId: owner.userId, userType: "oauth" };

    await expect(updateLedgerEntry(sameIdOtherKind, id!, { amount: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(deleteLedgerEntry(sameIdOtherKind, id!)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await rowsOf()).toHaveLength(1);
    expect(await spentOn("2026-10-20")).toBe(120);
  });

  it("transfers business purpose counts to personal scope before clearing business_id", async () => {
    await createLedgerEntry(
      owner,
      entry({
        businessId: 77,
        purpose: { category: "groceries", sub: "bakery" },
      }),
    );
    await db.transaction(async (tx) => {
      await transferBusinessPurposeCountsToPersonal(tx, owner, 77);
      await tx
        .update(expenses)
        .set({ businessId: null })
        .where(and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType), eq(expenses.businessId, 77)));
    });
    const counts = await db
      .select()
      .from(userPurposeCounts)
      .where(and(eq(userPurposeCounts.userId, owner.userId), eq(userPurposeCounts.userType, owner.userType)));
    const businessCount = counts.find((c) => c.scope === "business" && c.purposeCategoryId === "groceries" && c.purposeSubId === "bakery");
    const personalCount = counts.find((c) => c.scope === "personal" && c.purposeCategoryId === "groceries" && c.purposeSubId === "bakery");
    expect(businessCount?.saveCount ?? 0).toBe(0);
    expect(personalCount?.saveCount).toBe(1);
  });

  it("saves manual transfers with direction and investments with a purpose (defaulting to outgoing)", async () => {
    await db.insert(systemSettings).values({ key: "capture_financial_version", value: "cashflow-v1" }).onDuplicateKeyUpdate({ set: { value: "cashflow-v1" } });
    invalidateSettingsCache();
    onTestFinished(async () => {
      await db.delete(systemSettings).where(eq(systemSettings.key, "capture_financial_version"));
      invalidateSettingsCache();
    });

    // Investment with a purpose and no explicit direction defaults to outgoing before the purpose check.
    const invOut = await createLedgerEntry(owner, entry({
      type: "investment",
      amount: 5000,
      category: "استثمار",
      subCategory: "دهب",
      purpose: { category: "investment", sub: "gold" },
    }));
    expect(invOut.id).toBeGreaterThan(0);

    // Investment with incoming direction (selling an asset) is accepted too.
    const invIn = await createLedgerEntry(owner, entry({
      type: "investment",
      amount: 2000,
      direction: "incoming",
      category: "استثمار",
      subCategory: "دهب",
      purpose: { category: "investment", sub: "gold" },
    }));
    expect(invIn.id).toBeGreaterThan(0);

    // Transfer with explicit outgoing or incoming direction saves under cashflow-v1.
    const xferOut = await createLedgerEntry(owner, entry({
      type: "transfer",
      amount: 400,
      direction: "outgoing",
      category: "تحويل",
      subCategory: "دين/سلفة",
    }));
    const xferIn = await createLedgerEntry(owner, entry({
      type: "transfer",
      amount: 300,
      direction: "incoming",
      category: "تحويل",
      subCategory: "دين/سلفة",
    }));
    expect(xferOut.id).toBeGreaterThan(0);
    expect(xferIn.id).toBeGreaterThan(0);

    const rows = await rowsOf();
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect((byId.get(invOut.id!)!.parsedMetadata as { financial: { kind: string; movement: string } }).financial).toMatchObject({ kind: "investment", movement: "out" });
    expect((byId.get(invIn.id!)!.parsedMetadata as { financial: { kind: string; movement: string } }).financial).toMatchObject({ kind: "investment", movement: "in" });
    expect((byId.get(xferOut.id!)!.parsedMetadata as { financial: { kind: string; movement: string } }).financial).toMatchObject({ kind: "loan", movement: "out" });
    expect((byId.get(xferIn.id!)!.parsedMetadata as { financial: { kind: string; movement: string } }).financial).toMatchObject({ kind: "loan", movement: "in" });
  });
});
