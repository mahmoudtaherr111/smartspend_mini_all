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
import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { expenses } from "../../db/schema";
import { businessDateKey, businessDayRange } from "../lib/app-time";
import { db } from "../queries/connection";
import { counterWalletSql, ledgerMovementSql } from "./ledger-semantics";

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

export function walletBalanceSinceSql(column: SQL | typeof expenses.walletId, observed: Map<number, Date>): SQL {
  // Bound as the columns store their times (UTC); a bare Date would be written in the server process's own zone.
  const time = (value: Date) => sql.param(value, expenses.date);
  const cases = [...observed].map(([id, observedAt]) => {
    const day = businessDayRange(observedAt);
    const [at, start, endExclusive] = [observedAt, day.start, day.endExclusive].map(time);
    const noonUtc = time(new Date(`${businessDateKey(observedAt)}T12:00:00.000Z`));
    return sql`WHEN ${id} THEN (${expenses.date} >= ${endExclusive} OR (${expenses.date} >= ${start} AND ${expenses.date} < ${endExclusive} AND ((${expenses.date} = ${noonUtc} AND ${expenses.createdAt} > ${at}) OR (${expenses.date} <> ${noonUtc} AND ${expenses.date} > ${at}))))`;
  });
  return sql`(CASE ${column} ${sql.join(cases, sql` `)} ELSE FALSE END)`;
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

  const ids = [...observed.keys()];
  const owned = and(
    eq(expenses.userId, owner.userId),
    eq(expenses.userType, owner.userType),
    sql`(${expenses.status} IS NULL OR ${expenses.status} = 'confirmed')`,
  );
  const signed = sql<string>`COALESCE(SUM(CASE WHEN ${ledgerMovementSql} = 'in' THEN ABS(${expenses.amount})
    WHEN ${ledgerMovementSql} = 'out' THEN -ABS(${expenses.amount}) ELSE 0 END), 0)`;
  // A move between two of the person's own accounts sits on the paying one; the receiving one is its counter wallet
  // and moves the other way.
  const [direct, counter] = await Promise.all([
    db
      .select({ walletId: expenses.walletId, moved: signed })
      .from(expenses)
      .where(and(owned, inArray(expenses.walletId, ids), walletBalanceSinceSql(expenses.walletId, observed)))
      .groupBy(expenses.walletId),
    db
      .select({ walletId: counterWalletSql, moved: signed })
      .from(expenses)
      .where(and(
        owned,
        sql`${counterWalletSql} IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`,
        or(sql`${expenses.walletId} IS NULL`, sql`${expenses.walletId} <> ${counterWalletSql}`),
        walletBalanceSinceSql(counterWalletSql, observed),
      ))
      .groupBy(counterWalletSql),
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
