/**
 * `walletBalancesNow` against a real `expenses`: a card's balance is the last one known moved by the confirmed
 * transactions after it, only the owner's, a move between two own accounts counted on both, and a balance whose time
 * is unknown left alone.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { db, mysqlPool } from "../api/queries/connection";
import { walletBalanceSinceSql, walletBalancesNow } from "../api/services/wallet-balance-now";
import { createLedgerEntry } from "../api/services/ledger-writer";
import { captureMarkers, expenseDailyRollups, expenses, localUsers, userWallets } from "../db/schema";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");

const owner = { userId: 88_971, userType: "local" as const };
const stranger = { userId: 88_972, userType: "local" as const };
const CARD = 7_801;
const WALLET = 7_802;
const OBSERVED = new Date("2026-12-06T16:47:51Z");

async function clean() {
  for (const who of [owner, stranger]) {
    await db.delete(expenses).where(and(eq(expenses.userId, who.userId), eq(expenses.userType, who.userType)));
    await db.delete(expenseDailyRollups).where(and(eq(expenseDailyRollups.userId, who.userId), eq(expenseDailyRollups.userType, who.userType)));
    await db.delete(captureMarkers).where(and(eq(captureMarkers.userId, who.userId), eq(captureMarkers.userType, who.userType)));
    await db.delete(userWallets).where(and(eq(userWallets.userId, who.userId), eq(userWallets.userType, who.userType)));
  }
  await db.delete(localUsers).where(eq(localUsers.id, owner.userId));
}

async function row(
  values: { type: string; amount: number; date: string; createdAt?: string; walletId?: number | null; status?: string; metadata?: unknown },
  who: typeof owner = owner,
) {
  await db.insert(expenses).values({
    userId: who.userId,
    userType: who.userType,
    type: values.type,
    amount: values.amount.toFixed(2),
    category: "test",
    description: "test",
    rawText: "test",
    source: "manual",
    date: new Date(values.date),
    ...(values.createdAt ? { createdAt: new Date(values.createdAt) } : {}),
    walletId: values.walletId === undefined ? CARD : values.walletId,
    ...(values.status ? { status: values.status } : {}),
    ...(values.metadata ? { parsedMetadata: values.metadata } : {}),
  });
}

describe("a card's balance now", () => {
  beforeEach(async () => {
    if (process.env.RUN_DB_INTEGRATION !== "1") return;
    await clean();
  });
  afterAll(async () => {
    if (process.env.RUN_DB_INTEGRATION !== "1") return;
    await clean();
    await mysqlPool.end();
  });

  itWithDatabase("moves the last known balance by the confirmed transactions after it", async () => {
    await row({ type: "expense", amount: 1000, date: "2026-12-08T00:38:08Z" });
    await row({ type: "income", amount: 50, date: "2026-12-08T01:40:28Z" });
    // Before the balance was given: already inside it.
    await row({ type: "expense", amount: 60, date: "2026-12-06T16:43:04Z" });
    // Still waiting for the person: not money that moved.
    await row({ type: "expense", amount: 30, date: "2026-12-08T02:00:00Z", status: "pending" });
    // Another person's card with the same id never counts.
    await row({ type: "expense", amount: 500, date: "2026-12-08T02:00:00Z" }, stranger);

    const now = await walletBalancesNow(owner, [{ id: CARD, balance: "100.00", balanceObservedAt: OBSERVED }]);
    expect(now.get(CARD)).toEqual({ now: -850, moved: -950 });
  });

  itWithDatabase("counts a move between two own accounts out of one and into the other", async () => {
    await row({
      type: "transfer",
      amount: 200,
      date: "2026-12-07T10:00:00Z",
      metadata: { direction: "outgoing", financial: { version: 1, kind: "own_transfer", movement: "out", counterWalletId: WALLET } },
    });
    const now = await walletBalancesNow(owner, [
      { id: CARD, balance: "1000", balanceObservedAt: OBSERVED },
      { id: WALLET, balance: "0", balanceObservedAt: OBSERVED },
    ]);
    expect(now.get(CARD)?.now).toBe(800);
    expect(now.get(WALLET)?.now).toBe(200);
  });

  itWithDatabase("leaves a balance of unknown age, and no balance, as they are", async () => {
    await row({ type: "expense", amount: 40, date: "2026-12-08T00:00:00Z" });
    const now = await walletBalancesNow(owner, [
      { id: CARD, balance: "100", balanceObservedAt: null },
      { id: WALLET, balance: null, balanceObservedAt: OBSERVED },
    ]);
    expect(now.get(CARD)).toEqual({ now: 100, moved: 0 });
    expect(now.get(WALLET)).toEqual({ now: null, moved: 0 });
  });

  itWithDatabase("uses recording time for same-day noon-stamped entries in both morning and evening", async () => {
    // Morning: 200 recorded at 07:20 UTC with today's noon stamp, then balance typed as 800 at 07:26 UTC.
    await row({
      type: "expense",
      amount: 200,
      date: "2026-12-23T12:00:00Z",
      createdAt: "2026-12-23T07:20:00Z",
    });
    const morning = await walletBalancesNow(owner, [
      { id: CARD, balance: "800.00", balanceObservedAt: new Date("2026-12-23T07:26:00Z") },
    ]);
    expect(morning.get(CARD)).toEqual({ now: 800, moved: 0 });

    // Evening: balance typed as 1,000 at 18:00 UTC (20:00 Cairo), then 200 recorded at 19:00 UTC with today's noon stamp.
    await clean();
    await row({
      type: "expense",
      amount: 200,
      date: "2026-12-23T12:00:00Z",
      createdAt: "2026-12-23T19:00:00Z",
    });
    // A forgotten expense from yesterday entered in the evening must NOT subtract from today's balance.
    await row({
      type: "expense",
      amount: 150,
      date: "2026-12-22T12:00:00Z",
      createdAt: "2026-12-23T19:05:00Z",
    });
    const evening = await walletBalancesNow(owner, [
      { id: CARD, balance: "1000.00", balanceObservedAt: new Date("2026-12-23T18:00:00Z") },
    ]);
    expect(evening.get(CARD)).toEqual({ now: 800, moved: -200 });
  });

  itWithDatabase("defaults personal spending without a wallet or card evidence to the hand-cash account", async () => {
    await db.insert(localUsers).values({
      id: owner.userId,
      phone: "01099887766",
      password: "hash",
      name: "Cash Tester",
      role: "user",
      plan: "free",
    });
    const observedAt = new Date(Date.now() - 60_000);
    const [inserted] = await db.insert(userWallets).values({
      userId: owner.userId,
      userType: owner.userType,
      name: "كاش",
      provider: "Cash",
      balance: "1000.00",
      balanceObservedAt: observedAt,
      balanceSource: "user",
    });
    const cashId = Number((inserted as { insertId?: number }).insertId);
    await db.insert(captureMarkers).values({
      userId: owner.userId,
      userType: owner.userType,
      kind: "wallet_kind",
      value: `${cashId}:cash`,
    });

    const entryDate = new Date();
    const lunch = await createLedgerEntry(owner, {
      type: "expense",
      amount: 200,
      category: "أكل وشرب",
      description: "غداء",
      rawText: "غداء 200",
      source: "manual",
      date: entryDate,
      walletId: null,
    });
    const taxi = await createLedgerEntry(owner, {
      type: "expense",
      amount: 50,
      category: "مواصلات",
      description: "تاكسي",
      rawText: "تاكسي 50",
      source: "voice",
      date: entryDate,
      walletId: null,
    });
    const coffee = await createLedgerEntry(owner, {
      type: "expense",
      amount: 30,
      category: "أكل وشرب",
      description: "قهوة",
      rawText: "قهوة 30",
      source: "ai_parsed",
      date: entryDate,
      walletId: null,
    });
    const cardDinner = await createLedgerEntry(owner, {
      type: "expense",
      amount: 400,
      category: "أكل وشرب",
      description: "عشاء",
      rawText: "عشاء 400 بالكارت",
      source: "ai_parsed",
      date: entryDate,
      walletId: null,
    });
    const shopRow = await createLedgerEntry(owner, {
      type: "expense",
      amount: 100,
      category: "عمل",
      description: "بضاعة",
      rawText: "بضاعة 100",
      source: "manual",
      date: entryDate,
      businessId: 99,
      walletId: null,
    });

    const saved = await db
      .select({ id: expenses.id, walletId: expenses.walletId })
      .from(expenses)
      .where(and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType)));
    const byId = new Map(saved.map((r) => [r.id, r.walletId]));

    expect(byId.get(lunch.id)).toBe(cashId);
    expect(byId.get(taxi.id)).toBe(cashId);
    expect(byId.get(coffee.id)).toBe(cashId);
    expect(byId.get(cardDinner.id)).toBeNull();
    expect(byId.get(shopRow.id)).toBeNull();

    const balances = await walletBalancesNow(owner, [
      { id: cashId, balance: "1000.00", balanceObservedAt: observedAt },
    ]);
    expect(balances.get(cashId)).toEqual({ now: 720, moved: -280 });
  });

  itWithDatabase("debits hand-cash for recharge cards, Fawry bills, taxi to the bank, and buying a physical wallet", async () => {
    await db.insert(localUsers).values({
      id: owner.userId,
      phone: "01099887766",
      password: "hash",
      name: "Cash Tester",
      role: "user",
      plan: "free",
    });
    const observedAt = new Date(Date.now() - 60_000);
    const [inserted] = await db.insert(userWallets).values({
      userId: owner.userId,
      userType: owner.userType,
      name: "كاش",
      provider: "Cash",
      balance: "1000.00",
      balanceObservedAt: observedAt,
      balanceSource: "user",
    });
    const cashId = Number((inserted as { insertId?: number }).insertId);
    await db.insert(captureMarkers).values({
      userId: owner.userId,
      userType: owner.userType,
      kind: "wallet_kind",
      value: `${cashId}:cash`,
    });

    const entryDate = new Date();
    const recharge = await createLedgerEntry(owner, {
      type: "expense",
      amount: 50,
      category: "اتصالات",
      description: "كارت شحن",
      rawText: "كارت شحن 50",
      source: "manual",
      date: entryDate,
      walletId: null,
    });
    const fawry = await createLedgerEntry(owner, {
      type: "expense",
      amount: 200,
      category: "فواتير",
      description: "كهرباء فوري",
      rawText: "كهرباء فوري 200",
      source: "manual",
      date: entryDate,
      walletId: null,
    });
    const taxiBank = await createLedgerEntry(owner, {
      type: "expense",
      amount: 40,
      category: "مواصلات",
      description: "تاكسي للبنك",
      rawText: "تاكسي للبنك 40",
      source: "manual",
      date: entryDate,
      walletId: null,
    });
    const leatherWallet = await createLedgerEntry(owner, {
      type: "expense",
      amount: 300,
      category: "تسوق",
      description: "اشتريت محفظة جلد",
      rawText: "اشتريت محفظة جلد 300",
      source: "manual",
      date: entryDate,
      walletId: null,
    });
    const visa = await createLedgerEntry(owner, {
      type: "expense",
      amount: 120,
      category: "أكل وشرب",
      description: "عشاء بالفيزا",
      rawText: "عشاء بالفيزا 120",
      source: "manual",
      date: entryDate,
      walletId: null,
    });

    const saved = await db
      .select({ id: expenses.id, walletId: expenses.walletId })
      .from(expenses)
      .where(and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType)));
    const byId = new Map(saved.map((r) => [r.id, r.walletId]));

    expect(byId.get(recharge.id)).toBe(cashId);
    expect(byId.get(fawry.id)).toBe(cashId);
    expect(byId.get(taxiBank.id)).toBe(cashId);
    expect(byId.get(leatherWallet.id)).toBe(cashId);
    expect(byId.get(visa.id)).toBeNull();
  });

  it("compares same-day noon-UTC stamps with a bound Date parameter instead of TIME() = '12:00:00'", () => {
    const at = new Date("2026-12-23T22:30:00.000Z"); // 2026-12-24 00:30 Cairo
    const expr = walletBalanceSinceSql(expenses.walletId, new Map([[CARD, at]]));
    const { sql, params } = new MySqlDialect().sqlToQuery(expr);
    expect(sql).not.toContain("TIME(");
    expect(sql).not.toContain("12:00:00");
    expect(params).toContainEqual(new Date("2026-12-24T12:00:00.000Z"));
  });
});
