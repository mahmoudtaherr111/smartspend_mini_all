/**
 * `walletBalancesNow` against a real `expenses`: a card's balance is the last one known moved by the confirmed
 * transactions after it, only the owner's, a move between two own accounts counted on both, and a balance whose time
 * is unknown left alone.
 */
import { movementColumns } from "../contracts/ledger-movement";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { db, mysqlPool } from "../api/queries/connection";
import { SETTLED_AFTER_DAYS, entriesSinceBalance, settleBalances, walletBalancesNow } from "../api/services/wallet-balance-now";
import { createLedgerEntry, deleteLedgerEntry, moveWalletEntriesInTx, updateLedgerEntry } from "../api/services/ledger-writer";
import type { Context } from "../api/context";
import { expenseRouter } from "../api/expense-router";
import { businessDateKey } from "../api/lib/app-time";
import { createCommitment, payDue } from "../api/services/coach/commitments";
import { captureMarkers, cashflowSettlements, expenseDailyRollups, expenses, localUsers, scheduledCashflows, userWallets } from "../db/schema";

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
  values: { type: string; amount: number; date: string; createdAt?: string; walletId?: number | null; status?: string; movement?: Partial<typeof expenses.$inferInsert> },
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
    ...movementColumns(values, null),
    ...values.movement,
  });
}

afterAll(async () => {
  if (process.env.RUN_DB_INTEGRATION !== "1") return;
  await clean();
  await mysqlPool.end();
});

describe("a card's balance now", () => {
  beforeEach(async () => {
    if (process.env.RUN_DB_INTEGRATION !== "1") return;
    await clean();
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
      movement: { movementKind: "own_transfer", movement: "out", counterWalletId: WALLET },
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

  itWithDatabase("goes by the recording time of a day-stamped move on the account that received it too", async () => {
    const moved = { type: "expense", amount: 200, date: "2026-12-23T12:00:00Z", movement: { movementKind: "own_transfer" as const, movement: "out" as const, counterWalletId: WALLET } };
    await row({ ...moved, createdAt: "2026-12-23T07:20:00Z" });
    await row({ ...moved, amount: 50, createdAt: "2026-12-23T19:00:00Z" });
    const now = await walletBalancesNow(owner, [{ id: WALLET, balance: "800.00", balanceObservedAt: new Date("2026-12-23T18:00:00Z") }]);
    expect(now.get(WALLET)).toEqual({ now: 850, moved: 50 });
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

  /** A person with a cash account of 8,000 given a minute ago. */
  async function cashPerson(balanceObservedAt = new Date(Date.now() - 60_000)) {
    await db.insert(localUsers).values({ id: owner.userId, phone: "01099887766", password: "hash", name: "Cash Tester", role: "user", plan: "free" });
    const [inserted] = await db.insert(userWallets).values({
      userId: owner.userId, userType: owner.userType, name: "كاش", provider: "Cash", balance: "8000.00", balanceObservedAt, balanceSource: "user",
    });
    const id = Number((inserted as { insertId?: number }).insertId);
    await db.insert(captureMarkers).values({ userId: owner.userId, userType: owner.userType, kind: "wallet_kind", value: `${id}:cash` });
    return { id, now: async () => (await walletBalancesNow(owner, [{ id, balance: "8000.00", balanceObservedAt }])).get(id)?.now };
  }
  const expenseApi = () => expenseRouter.createCaller({
    user: { id: owner.userId, type: owner.userType, plan: "free", role: "user", name: "Cash Tester" },
    req: new Request("http://localhost/api/trpc/expense.batchCreate"), resHeaders: new Headers(), ip: "127.0.0.1",
  } as unknown as Context);

  itWithDatabase("takes a receipt from hand cash only when it was not paid another way", async () => {
    const cash = await cashPerson();
    const receipt = (paymentMethod: "card" | "wallet" | "bank" | "cash", amount: number) => ({
      amount, type: "expense" as const, category: "أكل وشرب", description: "كارفور", rawText: "[image] كارفور", source: "image" as const,
      receiptMeta: { receiptGroupId: `r-${paymentMethod}`, mode: "single" as const, docType: "retail" as const, receiptTotal: amount, paymentMethod },
    });
    await expenseApi().batchCreate([receipt("card", 1_200)]);
    await expenseApi().batchCreate([receipt("wallet", 300), receipt("bank", 400)]);
    expect(await cash.now()).toBe(8_000);
    await expenseApi().batchCreate([receipt("cash", 200)]);
    expect(await cash.now()).toBe(7_800);
  });

  itWithDatabase("never takes an automatic debit or a card subscription marked as paid from hand cash", async () => {
    const cash = await cashPerson();
    const today = businessDateKey();
    const commit = (title: string, amount: number, paymentMethod: "auto_debit" | "card" | null) => createCommitment(owner, {
      shape: "fixed", kind: "installment", direction: "out", title, amount, recurrence: "once", occurrenceCount: 1, startDay: today, paymentMethod,
    });
    const car = await commit("قسط العربية", 4_500, "auto_debit");
    const music = await commit("اشتراك مزيكا", 100, "card");
    const rent = await commit("إيجار الجراج", 600, null);
    await payDue(owner, { cashflowId: car.id, dueDay: today });
    await payDue(owner, { cashflowId: music.id, dueDay: today });
    expect(await cash.now()).toBe(8_000);
    await payDue(owner, { cashflowId: rent.id, dueDay: today });
    expect(await cash.now()).toBe(7_400);
    await db.delete(cashflowSettlements).where(and(eq(cashflowSettlements.userId, owner.userId), eq(cashflowSettlements.userType, owner.userType)));
    await db.delete(scheduledCashflows).where(and(eq(scheduledCashflows.userId, owner.userId), eq(scheduledCashflows.userType, owner.userType)));
  });

  itWithDatabase("leaves an entry that names another account, or is brought back without one, off the hand cash", async () => {
    const cash = await cashPerson();
    await db.insert(userWallets).values({ userId: owner.userId, userType: owner.userType, name: "كليفر", provider: "Klivvr", balance: "0.00" });
    const entry = (rawText: string, more = {}) => createLedgerEntry(owner, {
      type: "expense", amount: 100, category: "أكل وشرب", description: "غدا", rawText, source: "manual", date: new Date(), walletId: null, ...more,
    });
    await entry("غدا 100 من كليفر");
    await entry("غدا 100 من CIB");
    await entry("غدا 100", { keepWallet: true });
    expect(await cash.now()).toBe(8_000);
    await entry("غدا 100");
    expect(await cash.now()).toBe(7_900);
  });

  itWithDatabase("counts a day-stamped entry recorded after the balance on a server outside UTC", async () => {
    const zone = process.env.TZ;
    process.env.TZ = "Africa/Cairo";
    try {
      const cash = await cashPerson(new Date(Date.now() - 3_000));
      await createLedgerEntry(owner, {
        type: "expense", amount: 200, category: "أكل وشرب", description: "غدا", rawText: "غدا 200", source: "manual",
        date: new Date(`${businessDateKey()}T12:00:00Z`), walletId: null,
      });
      expect(new Date().getTimezoneOffset()).not.toBe(0);
      expect(await cash.now()).toBe(7_800);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it("compares same-day noon-UTC stamps with a bound Date parameter instead of TIME() = '12:00:00'", () => {
    const at = new Date("2026-12-23T22:30:00.000Z"); // 2026-12-24 00:30 Cairo
    const expr = entriesSinceBalance(expenses.walletId, CARD, at);
    const { sql, params } = new MySqlDialect().sqlToQuery(expr);
    expect(sql).not.toContain("TIME(");
    expect(sql).not.toContain("12:00:00");
    expect(params).toContain("2026-12-24 12:00:00.000");
  });
});

describe("a balance given long ago", () => {
  const DAY = 86_400_000;
  const [CASH, BANK] = [7_811, 7_812];
  const now = new Date();
  /** Noon UTC some days ago, or that day at another hour. */
  const ago = (days: number, hour = 12) => new Date(Math.floor(now.getTime() / DAY) * DAY - days * DAY + hour * 3_600_000);
  const given = ago(700, 15);

  /** The balance by the rule itself, worked out here from every entry. */
  async function byHand(id: number) {
    const rows = await db.select().from(expenses).where(and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType)));
    const day = businessDateKey(given);
    const after = rows.filter((e) => (e.date.getTime() === new Date(`${day}T12:00:00Z`).getTime() ? e.createdAt > given : e.date > given));
    const sum = (list: typeof rows) => list.reduce((total, e) => total + (e.movement === "in" ? 1 : -1) * Math.abs(Number(e.amount)), 0);
    return 1000 + sum(after.filter((e) => e.walletId === id)) - sum(after.filter((e) => e.counterWalletId === id && e.walletId !== id));
  }
  const both = async (at = given) => {
    const wallets = await walletBalancesNow(owner, [CASH, BANK].map((id) => ({ id, balance: "1000.00", balanceObservedAt: at })));
    return [CASH, BANK].map((id) => wallets.get(id)!.now);
  };
  const kept = async (id = CASH) => (await db.select().from(userWallets).where(eq(userWallets.id, id)))[0];
  const settle = () => settleBalances(owner, [CASH, BANK]);

  async function person() {
    await db.insert(localUsers).values({ id: owner.userId, phone: "01099887755", password: "hash", name: "Old Balance", role: "user", plan: "free" });
    await db.insert(userWallets).values([CASH, BANK].map((id) => ({ id, userId: owner.userId, userType: owner.userType, name: `w${id}`, provider: "Bank", balance: "1000.00", balanceObservedAt: given })));
    await db.insert(expenses).values(Array.from({ length: 710 }, (_, i) => {
      const move = i % 9 === 0;
      const bank = i % 3 === 0;
      return { ...owner, type: move ? "transfer" : "expense", amount: (1 + (i % 13)).toFixed(2), category: "test", source: "manual", date: ago(i, i % 5 === 0 ? 12 : 9),
        walletId: bank ? BANK : CASH, movementKind: move ? "own_transfer" as const : "spending" as const, movement: i % 7 === 0 ? "in" as const : "out" as const,
        counterWalletId: move ? (bank ? CASH : BANK) : null };
    }));
  }
  beforeEach(async () => {
    if (!process.env.RUN_DB_INTEGRATION) return;
    await clean();
    await person();
  });

  itWithDatabase("says the same with its older part kept, and keeps it once", async () => {
    const truth = [await byHand(CASH), await byHand(BANK)];
    expect(await both()).toEqual(truth);
    await settle();
    const wallet = await kept();
    expect(wallet.settledFrom).toEqual(given);
    expect(now.getTime() - wallet.settledTo!.getTime()).toBeGreaterThanOrEqual(SETTLED_AFTER_DAYS * DAY);
    expect(await both()).toEqual(truth);
    await settle();
    expect(await kept()).toEqual(wallet);
  });

  itWithDatabase("goes on from the part kept earlier", async () => {
    await settleBalances(owner, [CASH, BANK], ago(300));
    expect(now.getTime() - (await kept()).settledTo!.getTime()).toBeGreaterThan(330 * DAY);
    await settle();
    expect(await both()).toEqual([await byHand(CASH), await byHand(BANK)]);
  });

  itWithDatabase("does not hold for a balance given since", async () => {
    await settle();
    const later = ago(100, 15);
    await db.update(userWallets).set({ balanceObservedAt: later }).where(eq(userWallets.id, CASH));
    const rows = await db.select().from(expenses).where(and(eq(expenses.userId, owner.userId), eq(expenses.walletId, CASH)));
    expect(rows.length).toBeGreaterThan(0);
    const fresh = await walletBalancesNow(owner, [{ id: CASH, balance: "1000.00", balanceObservedAt: later }]);
    await db.update(userWallets).set({ settledFrom: null, settledTo: null, settledMoved: null }).where(eq(userWallets.id, CASH));
    expect(fresh).toEqual(await walletBalancesNow(owner, [{ id: CASH, balance: "1000.00", balanceObservedAt: later }]));
  });

  itWithDatabase("stays right through every change of an old entry", async () => {
    const same = async () => expect(await both()).toEqual([await byHand(CASH), await byHand(BANK)]);
    const old = async (walletId: number) => (await db.select().from(expenses).where(and(eq(expenses.userId, owner.userId), eq(expenses.walletId, walletId), eq(expenses.date, ago(walletId === CASH ? 500 : 501)))))[0]
      ?? (await db.select().from(expenses).where(and(eq(expenses.userId, owner.userId), eq(expenses.walletId, walletId)))).find((e) => e.date < ago(200))!;
    await settle();
    await createLedgerEntry(owner, { type: "expense", amount: 77, category: "test", description: "", source: "manual", date: ago(400), walletId: CASH });
    expect((await kept()).settledTo).toBeNull();
    // The other account's part did not change.
    expect((await kept(BANK)).settledTo).not.toBeNull();
    await same();
    await settle();
    await updateLedgerEntry(owner, (await old(CASH)).id, { amount: 500 });
    await same();
    await settle();
    await updateLedgerEntry(owner, (await old(CASH)).id, { walletId: BANK });
    await same();
    await settle();
    await updateLedgerEntry(owner, (await old(BANK)).id, { date: new Date() });
    await same();
    await settle();
    await deleteLedgerEntry(owner, (await old(BANK)).id);
    await same();
    await settle();
    await db.transaction((tx) => moveWalletEntriesInTx(tx, owner, BANK, CASH));
    await same();
  });

  itWithDatabase("asks nothing of the accounts for an entry of today", async () => {
    await settle();
    await createLedgerEntry(owner, { type: "expense", amount: 5, category: "test", description: "", source: "manual", date: new Date(), walletId: CASH });
    expect((await kept()).settledTo).not.toBeNull();
    expect(await both()).toEqual([await byHand(CASH), await byHand(BANK)]);
  });
});
