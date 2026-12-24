/** Shared financial behavior exercised against a migrated disposable MySQL. All identities are synthetic. */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../api/queries/connection";
import { expenses, expenseDailyRollups, localUsers, userWallets, userContacts, systemSettings, captureMarkers, cashflowSettlements, scheduledCashflows } from "../db/schema";
import { createLedgerEntry, updateLedgerEntry, type NewLedgerEntry } from "../api/services/ledger-writer";
import { getFinanceSummary, getWalletSummary } from "../api/services/finance-semantic-layer/resolvers";
import { position } from "../api/services/coach/cashflows";
import { createCommitment, payDue } from "../api/services/coach/commitments";
import { listDebtBalances, getGam3eyaStanding } from "../api/services/debt-ledger";
import { reconcileRollupsForRange } from "../api/services/rollup-reconciliation";
import { invalidateSettingsCache } from "../api/lib/settings-cache";
import { walletRouter } from "../api/wallet-router";
import { MOVEMENT_KINDS, countsInTotals, financialBucket } from "../contracts/ledger-movement";
import { ledgerBucketSql } from "../api/services/ledger-semantics";
import { setWalletBalanceKind, walletBalanceKind } from "../api/lib/capture/markers";

const owner = { userId: 900100, userType: "local" };
const stranger = { userId: 900101, userType: "local" };
const date = new Date("2026-10-20T10:00:00Z");
const period = { period: "custom" as const, startDate: "2026-10-01", endDate: "2026-10-31" };
let bank: number, cash: number, foreign: number, person: number;
const own = <T extends { userId: unknown; userType: unknown }>(table: T) => and(eq(table.userId as never, owner.userId), eq(table.userType as never, owner.userType));
const wallets = walletRouter.createCaller({ user: { id: owner.userId, type: owner.userType, role: "user", plan: "free" }, req: new Request("http://localhost"), ip: "127.0.0.1" } as never);
const entry = (patch: Partial<NewLedgerEntry>): NewLedgerEntry => ({ type: "expense", amount: 1, category: "متنوعات", subCategory: "عام", description: "Synthetic", source: "manual", date, ...patch });
async function add(patch: Partial<NewLedgerEntry>) { const result = await createLedgerEntry(owner, entry(patch), { countsForStreak: false }); return result.id!; }
async function clean() {
  for (const table of [expenses, expenseDailyRollups, userWallets, userContacts, captureMarkers, cashflowSettlements, scheduledCashflows]) await db.delete(table).where(own(table));
  await db.delete(userWallets).where(and(eq(userWallets.userId, stranger.userId), eq(userWallets.userType, stranger.userType)));
  await db.delete(localUsers).where(inArray(localUsers.id, [owner.userId, stranger.userId]));
  await db.delete(systemSettings).where(eq(systemSettings.key, "capture_financial_version")); invalidateSettingsCache();
}
describe.runIf(process.env.RUN_DB_INTEGRATION === "1")("cashflow-v1 ledger", () => {
  it("keeps known credit availability out of cash totals and refreshes cached policy changes", async () => {
    await db.update(userWallets).set({ balance: "1000", balanceObservedAt: new Date() }).where(eq(userWallets.id, bank));
    await db.update(userWallets).set({ balance: "5000", balanceObservedAt: new Date() }).where(eq(userWallets.id, cash));
    await setWalletBalanceKind(owner, bank, "bank"); await setWalletBalanceKind(owner, cash, "credit");
    expect((await wallets.getWallets()).find((wallet) => wallet.id === cash)).toMatchObject({ balanceKind: "credit", cashBalanceIncluded: false });
    expect(await getWalletSummary(owner)).toMatchObject({ totalBalance: 1000 });
    expect((await position(owner)).wallets).toMatchObject({ total: 1000, count: 1 });
    await setWalletBalanceKind(owner, cash, "debit");
    expect(await getWalletSummary(owner)).toMatchObject({ totalBalance: 6000 });
  });
  beforeEach(async () => {
    await clean();
    await db.insert(localUsers).values([{ id: owner.userId, name: "Synthetic", phone: "synthetic-finance-01", password: "synthetic" }, { id: stranger.userId, name: "Synthetic Other", phone: "synthetic-finance-02", password: "synthetic" }]);
    await db.insert(systemSettings).values({ key: "capture_financial_version", value: "cashflow-v1" }); invalidateSettingsCache();
    const created = await db.insert(userWallets).values([{ ...owner, name: "Bank", provider: "Synthetic" }, { ...owner, name: "Cash", provider: "Cash" }, { ...stranger, name: "Other", provider: "Synthetic" }]).$returningId();
    [bank, cash, foreign] = created.map((row) => row.id);
    [person] = (await db.insert(userContacts).values({ ...owner, name: "Synthetic Person" }).$returningId()).map((row) => row.id);
  });
  afterAll(clean);
  it("counts rent, loans and repayments while own cash movements leave month totals unchanged", async () => {
    await add({ type: "income", amount: 10000, category: "مرتب", walletId: bank });
    await add({ amount: 5000, category: "البيت", subCategory: "إيجار", walletId: bank });
    await add({ type: "transfer", direction: "outgoing", amount: 1000, category: "تحويل", subCategory: "دين/سلفة", contactId: person, walletId: bank });
    await add({ type: "transfer", direction: "incoming", amount: 1000, category: "تحويل", subCategory: "دين/سلفة", contactId: person, walletId: bank });
    const internal = await add({ type: "transfer", direction: "outgoing", amount: 2000, category: "تحويل", subCategory: "سحب ATM", walletId: bank, counterWalletId: cash });
    await add({ amount: 300, category: "أكل وشرب", walletId: cash });
    await add({ amount: 5, category: "أقساط وفوايد", subCategory: "رسوم بنكية", walletId: bank });
    await add({ amount: 100, direction: "incoming", category: "أكل وشرب", walletId: cash });
    const summary = await getFinanceSummary(owner, period);
    expect(summary).toMatchObject({ totalIncome: 11000, totalExpense: 6205, netFlow: 4795 });
    expect(await listDebtBalances(owner.userId, owner.userType)).toHaveLength(0);
    expect(await wallets.getWalletMonth({ walletId: bank, month: "2026-10" })).toMatchObject({ moneyIn: 11000, moneyOut: 8005 });
    expect(await wallets.getWalletMonth({ walletId: cash, month: "2026-10" })).toMatchObject({ moneyIn: 2100, moneyOut: 300 });
    expect((await wallets.getWalletTransactions({ walletId: cash, limit: 20 })).items.find((row) => row.id === internal)?.type).toBe("income");
    const [rollup] = await db.select().from(expenseDailyRollups).where(own(expenseDailyRollups));
    expect(Number(rollup.income)).toBe(11000); expect(Number(rollup.expense)).toBe(6205);
    const reconciled = await reconcileRollupsForRange(owner.userId, owner.userType, "2026-10-01", "2026-10-31");
    expect(reconciled.driftDetected).toBe(false);
    const rows = await db.select().from(expenses).where(own(expenses));
    expect(rows.every((row) => ["income", "expense"].includes(row.type))).toBe(true);
    expect(countsInTotals(rows.find((row) => row.id === internal)!)).toBe(false);
  });
  it("keeps gam3eya standing while its payments and payouts enter cashflow totals", async () => {
    await add({ type: "transfer", amount: 1000, direction: "outgoing", category: "تحويل", subCategory: "جمعية" });
    await add({ type: "transfer", amount: 500, direction: "incoming", category: "تحويل", subCategory: "جمعية" });
    expect(await getGam3eyaStanding(owner.userId, owner.userType)).toMatchObject({ paid: 1000, received: 500, held: 500 });
    expect(await getFinanceSummary(owner, period)).toMatchObject({ totalIncome: 500, totalExpense: 1000 });
  });
  it("counts a debt kept as a commitment for the person and never as income, and its repayment as the loan it is", async () => {
    const { id } = await createCommitment(owner, { shape: "balance", kind: "debt", direction: "out", contactId: person, totalAmount: 6000, repayment: "once", startDay: "2026-10-20" });
    expect(await getFinanceSummary(owner, period)).toMatchObject({ totalIncome: 0, totalExpense: 0 });
    await payDue(owner, { cashflowId: id, dueDay: "2026-10-20", amount: 2000, date: "2026-10-20", walletId: bank });
    expect(await listDebtBalances(owner.userId, owner.userType)).toEqual([expect.objectContaining({ contactId: person, balance: -4000 })]);
    expect(await getFinanceSummary(owner, period)).toMatchObject({ totalIncome: 0, totalExpense: 2000 });
    // A loan and its repayment beside the debt leave it as it was.
    await add({ type: "transfer", direction: "outgoing", amount: 900, category: "تحويل", subCategory: "دين/سلفة", contactId: person });
    await add({ type: "transfer", direction: "incoming", amount: 900, category: "تحويل", subCategory: "دين/سلفة", contactId: person });
    expect(await listDebtBalances(owner.userId, owner.userType)).toEqual([expect.objectContaining({ balance: -4000 })]);
  });
  it("preserves loan and gam3eya nature through a category-only edit and honors an explicit nature correction", async () => {
    const loan = await add({ type: "transfer", direction: "outgoing", amount: 100, category: "تحويل", subCategory: "دين/سلفة", contactId: person });
    await updateLedgerEntry(owner, loan, { category: "متنوعات", subCategory: "عام" });
    expect(await listDebtBalances(owner.userId, owner.userType)).toEqual([expect.objectContaining({ contactId: person, balance: 100 })]);
    await updateLedgerEntry(owner, loan, { movementKind: "spending" });
    expect(await listDebtBalances(owner.userId, owner.userType)).toEqual([]);
    const gam3eya = await add({ type: "transfer", direction: "outgoing", amount: 200, category: "تحويل", subCategory: "جمعية" });
    await updateLedgerEntry(owner, gam3eya, { category: "متنوعات", subCategory: "عام" });
    expect(await getGam3eyaStanding(owner.userId, owner.userType)).toMatchObject({ paid: 200, held: 200 });
    await add({ type: "transfer", direction: "outgoing", movementKind: "own_transfer", amount: 300, category: "تحويل", subCategory: "دين/سلفة", contactId: person });
    expect(await listDebtBalances(owner.userId, owner.userType)).toEqual([]);
  });
  it("does not turn an incoming own-account transfer into income when an older editor submits refund=false", async () => {
    const id = await add({ type: "transfer", direction: "incoming", amount: 100, category: "تحويل", subCategory: "بين حساباتي", walletId: bank, counterWalletId: cash });
    await updateLedgerEntry(owner, id, { amount: 100, refund: false });
    const [row] = await db.select().from(expenses).where(eq(expenses.id, id));
    expect(countsInTotals(row)).toBe(false);
    expect(await getFinanceSummary(owner, period)).toMatchObject({ totalIncome: 0, totalExpense: 0 });
  });
  it("validates both wallets on the owner pair, and takes no kind and no account from a client's metadata", async () => {
    await expect(add({ type: "transfer", direction: "outgoing", amount: 100, category: "تحويل", subCategory: "بين حساباتي", walletId: bank, counterWalletId: foreign })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await db.select().from(expenses).where(own(expenses))).toHaveLength(0);
    await add({ amount: 100, walletId: bank, parsedMetadata: { note: "kept", financial: { version: 1, kind: "own_transfer", movement: "out", counterWalletId: foreign } } });
    expect((await db.select().from(expenses).where(own(expenses)))[0]).toMatchObject({ movementKind: "spending", movement: "out", counterWalletId: null, parsedMetadata: { note: "kept" } });
  });
  it("removes a destination link on wallet deletion and keeps its transaction in the source wallet", async () => {
    await add({ type: "transfer", direction: "outgoing", amount: 100, category: "تحويل", subCategory: "بين حساباتي", walletId: bank, counterWalletId: cash });
    await setWalletBalanceKind(owner, cash, "cash");
    await wallets.deleteWallet({ id: cash });
    expect(await walletBalanceKind(owner, cash)).toBe("unknown");
    expect(await wallets.getWalletMonth({ walletId: cash, month: "2026-10" })).toMatchObject({ moneyIn: 0, count: 0 });
    expect(await wallets.getWalletMonth({ walletId: bank, month: "2026-10" })).toMatchObject({ moneyOut: 100 });
  });
  it("puts a row of any kind in the same bucket in SQL and in code", async () => {
    await db.insert(expenses).values([null, ...MOVEMENT_KINDS].flatMap((movementKind) => ["expense", "transfer"].map((type) => (
      { ...owner, type, amount: "10", category: "متنوعات", source: "manual", date, movementKind, movement: "out" as const }))));
    const rows = await db.select({ bucket: ledgerBucketSql, type: expenses.type, movementKind: expenses.movementKind, movement: expenses.movement }).from(expenses).where(own(expenses));
    for (const row of rows) expect(row.bucket).toBe(financialBucket(row));
  });
});
