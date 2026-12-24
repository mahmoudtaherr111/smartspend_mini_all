/**
 * A card's or wallet's balance now: the last one known (typed by the person, given by the assistant or read from a
 * bank message, with its time in `balance_observed_at`), moved by every confirmed transaction on it after that time.
 *
 * Owner decision of 2026-12-08: a card that still read 100 after a 1,000 bill and a 50 transfer looked broken, and
 * nobody should have to retype a balance after each payment. A bank message that states the balance resets it
 * (`api/lib/capture/intake.ts` stores it with the message's time), so only what came after moves it; the message's
 * own payment, stamped with that same time, is not counted twice. A balance whose time is unknown (saved before times
 * were kept) is left as it is, since nothing tells which transactions came after it.
 *
 * Every reader of a balance goes through here (the wallet list, the AI Center, the voice assistant and the money left
 * before payday), so the app and the assistants never tell two different numbers.
 */
import { and, eq, gt, gte, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { EXCLUDED_KINDS } from "../../contracts/ledger-movement";
import { expenses } from "../../db/schema";
import { businessDateKey } from "../lib/app-time";
import { db } from "../queries/connection";

export interface WalletBalanceInput {
  id: number;
  balance: string | number | null;
  balanceObservedAt: Date | string | null;
}

export interface WalletBalanceNow {
  /** The balance now, rounded to piastres; null while no balance was ever given. */
  now: number | null;
  /** How far the transactions after the known balance moved it (signed). */
  moved: number;
}

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * The entries of one account ([column] says on which side of a move it is) that came after its balance was known. An
 * entry whose day alone is known is stored at noon UTC, so on the balance's own day the time it was recorded decides.
 * The first bound is the range the index is read by.
 */
export function entriesSinceBalance(column: typeof expenses.walletId | typeof expenses.counterWalletId, walletId: number, observedAt: Date): SQL {
  const noon = new Date(`${businessDateKey(observedAt)}T12:00:00.000Z`);
  return and(
    eq(column, walletId),
    gte(expenses.date, noon < observedAt ? noon : observedAt),
    or(and(eq(expenses.date, noon), gt(expenses.createdAt, observedAt)), and(ne(expenses.date, noon), gt(expenses.date, observedAt))),
  )!;
}

/** The balances now of [wallets], one owner's. */
export async function walletBalancesNow(
  owner: { userId: number; userType: string },
  wallets: WalletBalanceInput[],
): Promise<Map<number, WalletBalanceNow>> {
  const result = new Map<number, WalletBalanceNow>();
  const observed = new Map<number, Date>();
  for (const wallet of wallets) {
    const known = wallet.balance === null || wallet.balance === undefined || wallet.balance === "" ? null : Number(wallet.balance);
    result.set(wallet.id, { now: known === null || !Number.isFinite(known) ? null : round(known), moved: 0 });
    const at = wallet.balanceObservedAt ? new Date(wallet.balanceObservedAt) : null;
    if (known !== null && at && !Number.isNaN(at.getTime())) observed.set(wallet.id, at);
  }
  if (observed.size === 0) return result;

  const owned = and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType), eq(expenses.status, "confirmed"));
  // One range of an index for each account, from the time its balance was known.
  const after = (column: typeof expenses.walletId | typeof expenses.counterWalletId) =>
    or(...[...observed].map(([id, at]) => entriesSinceBalance(column, id, at)));
  const signed = sql<string>`SUM(CASE ${expenses.movement} WHEN 'in' THEN ABS(${expenses.amount}) WHEN 'out' THEN -ABS(${expenses.amount}) ELSE 0 END)`;
  // A move between two of the person's own accounts sits on the paying one; the receiving one is its counter wallet
  // and moves the other way.
  const [direct, counter] = await Promise.all([
    db.select({ walletId: expenses.walletId, moved: signed }).from(expenses).where(and(owned, after(expenses.walletId))).groupBy(expenses.walletId),
    db.select({ walletId: expenses.counterWalletId, moved: signed }).from(expenses)
      .where(and(owned, inArray(expenses.movementKind, [...EXCLUDED_KINDS]), after(expenses.counterWalletId), sql`NOT (${expenses.walletId} <=> ${expenses.counterWalletId})`))
      .groupBy(expenses.counterWalletId),
  ]);
  const add = (walletId: number | null, moved: number) => {
    const entry = walletId === null ? undefined : result.get(Number(walletId));
    if (!entry || entry.now === null || !Number.isFinite(moved) || moved === 0) return;
    entry.moved = round(entry.moved + moved);
    entry.now = round(entry.now + moved);
  };
  for (const row of direct) add(row.walletId, Number(row.moved));
  for (const row of counter) add(row.walletId, -Number(row.moved));
  return result;
}
