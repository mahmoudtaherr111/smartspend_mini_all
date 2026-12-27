/**
 * A card's or wallet's balance now: the last one known (typed by the person, given by the assistant or read from a
 * bank message, with its time in `balance_observed_at`), moved by every confirmed transaction on it after that time.
 *
 * Owner decision of 2026-12-08: a card that still read 100 after a 1,000 bill and a 50 transfer looked broken, and
 * nobody should have to retype a balance after each payment. A bank message that states the balance resets it
 * (`api/lib/capture/intake.ts` stores it with the time the phone received the message), so only what came after
 * moves it; the message's own payment, dated no later than that, is not counted twice. A balance whose time is unknown (saved before times
 * were kept) is left as it is, since nothing tells which transactions came after it.
 *
 * A balance given once and never again is not added up from every entry since: what the entries up to some weeks ago
 * moved it by is kept on the account (`settled_moved`, up to `settled_to`), and only what came after is summed. No write
 * moves that figure. A write that touches an entry older than it drops it (`forgetSettledBalances`, called by
 * ledger-writer.ts), and the next reading works it out again. It holds for the time the balance was given that it was
 * worked out from, so a new balance needs nothing dropped.
 *
 * Every reader of a balance goes through here (the wallet list, the AI Center, the voice assistant and the money left
 * before payday), so the app and the assistants never tell two different numbers.
 */
import { and, eq, gt, gte, inArray, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { CAPTURE_SIGNAL_MAX_AGE_DAYS } from "../../contracts/capture-intake";
import { OPENED_AT_ZERO } from "../lib/capture/wallet-links";
import { EXCLUDED_KINDS } from "../../contracts/ledger-movement";
import { expenses, localUsers, userWallets, users } from "../../db/schema";
import { businessDateKey, startOfBusinessDay } from "../lib/app-time";
import { createLogger } from "../lib/log";
import { db } from "../queries/connection";

export interface WalletBalanceInput {
  id: number;
  balance: string | number | null;
  balanceObservedAt: Date | string | null;
  /** Who gave the balance (`user_wallets.balance_source`). */
  balanceSource?: string | null;
}

export interface WalletBalanceNow {
  /** The balance now, rounded to piastres; null while no balance was ever given. */
  now: number | null;
  /** How far the transactions after the known balance moved it (signed). */
  moved: number;
}

const log = createLogger("wallets");
const DAY = 24 * 3600 * 1000;
const round = (value: number) => Math.round(value * 100) / 100;
const isMessageBacked = (source: string | null | undefined) => source === "bank_message" || source === OPENED_AT_ZERO;

/**
 * The entries of one account ([column] says on which side of a move it is) that came after its balance was known. An
 * entry whose day alone is known is stored at noon UTC, so on the balance's own day the time it was recorded decides.
 * The first bound is the range the index is read by.
 */
export function entriesSinceBalance(column: Side, walletId: number, observedAt: Date): SQL {
  const noon = new Date(`${businessDateKey(observedAt)}T12:00:00.000Z`);
  return and(
    eq(column, walletId),
    gte(expenses.date, noon < observedAt ? noon : observedAt),
    or(and(eq(expenses.date, noon), gt(expenses.createdAt, observedAt)), and(ne(expenses.date, noon), gt(expenses.date, observedAt))),
  )!;
}

type Owner = { userId: number; userType: string };
/** When a balance was given, and by whom. */
interface GivenBalance { at: Date; source: string | null }
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Side = typeof expenses.walletId | typeof expenses.counterWalletId;

/** Entries younger than this are always summed: nearly every write is of these days, and drops nothing. */
export const SETTLED_AFTER_DAYS = 40;
/** The kept part is worked out again once the entries after it cover this many days. */
const SETTLE_AGAIN_DAYS = 90;

/**
 * Late bank-message payments dated before a message-backed balance but received after it: read by index over the
 * narrow capture window and filtered in memory on `parsedMetadata.capture.receivedAt` so SQL never reads row JSON
 * (decision 0095).
 */
async function lateCapturedMoved(
  reader: Pick<typeof db, "select">,
  owner: Owner,
  wallets: Array<{ id: number; at: Date }>,
  beforeTo?: Date,
): Promise<Map<number, number>> {
  if (!wallets.length) return new Map();
  const byId = new Map(wallets.map(({ id, at }) => [id, at]));
  const owned = and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType), eq(expenses.status, "confirmed"), eq(expenses.source, "sms"));
  const ranges = (column: Side) => or(...wallets.map(({ id, at }) => {
    const noon = new Date(`${businessDateKey(at)}T12:00:00.000Z`);
    const upper = beforeTo && beforeTo < at ? beforeTo : at;
    return and(
      eq(column, id),
      gte(expenses.date, new Date(at.getTime() - CAPTURE_SIGNAL_MAX_AGE_DAYS * DAY)),
      lt(expenses.date, upper),
      ne(expenses.date, noon),
      gt(expenses.createdAt, at),
    )!;
  }));
  const [direct, counter] = await Promise.all([
    reader.select({ walletId: expenses.walletId, amount: expenses.amount, movement: expenses.movement, parsedMetadata: expenses.parsedMetadata })
      .from(expenses, { forceIndex: "expenses_owner_wallet_idx" })
      .where(and(owned, ranges(expenses.walletId))),
    reader.select({ walletId: expenses.counterWalletId, amount: expenses.amount, movement: expenses.movement, parsedMetadata: expenses.parsedMetadata })
      .from(expenses, { forceIndex: "expenses_owner_movement_idx" })
      .where(and(owned, inArray(expenses.movementKind, [...EXCLUDED_KINDS]), ranges(expenses.counterWalletId), sql`NOT (${expenses.walletId} <=> ${expenses.counterWalletId})`)),
  ]);
  const moved = new Map<number, number>();
  for (const [rows, sign] of [[direct, 1], [counter, -1]] as const) {
    for (const row of rows) {
      const id = Number(row.walletId);
      const observedAt = byId.get(id);
      if (!observedAt) continue;
      const receivedAt = (row.parsedMetadata as { capture?: { receivedAt?: unknown } } | null)?.capture?.receivedAt;
      const receivedMs = typeof receivedAt === "string" ? Date.parse(receivedAt) : NaN;
      if (!Number.isFinite(receivedMs) || receivedMs <= observedAt.getTime()) continue;
      const delta = row.movement === "in" ? Math.abs(Number(row.amount)) : row.movement === "out" ? -Math.abs(Number(row.amount)) : 0;
      if (delta === 0) continue;
      moved.set(id, round((moved.get(id) ?? 0) + sign * delta));
    }
  }
  return moved;
}

/**
 * How much the entries of these accounts moved each: the entries [after] an account's own bound, on both sides of a move.
 * One range of an index for each account: MySQL is told which, since for a long range it may read the whole ledger.
 */
async function movedBy(
  reader: Pick<typeof db, "select">,
  owner: Owner,
  ids: number[],
  after: (column: Side, id: number) => SQL,
  lateWallets: Array<{ id: number; at: Date }> = [],
  beforeTo?: Date,
): Promise<Map<number, number>> {
  const owned = and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType), eq(expenses.status, "confirmed"));
  const ranges = (column: Side) => or(...ids.map((id) => after(column, id)));
  const signed = sql<string>`SUM(CASE ${expenses.movement} WHEN 'in' THEN ABS(${expenses.amount}) WHEN 'out' THEN -ABS(${expenses.amount}) ELSE 0 END)`;
  // A move between two of the person's own accounts sits on the paying one; the receiving one is its counter wallet
  // and moves the other way.
  const [direct, counter, late] = await Promise.all([
    reader.select({ walletId: expenses.walletId, moved: signed }).from(expenses, { forceIndex: "expenses_owner_wallet_idx" })
      .where(and(owned, ranges(expenses.walletId))).groupBy(expenses.walletId),
    reader.select({ walletId: expenses.counterWalletId, moved: signed }).from(expenses, { forceIndex: "expenses_owner_movement_idx" })
      .where(and(owned, inArray(expenses.movementKind, [...EXCLUDED_KINDS]), ranges(expenses.counterWalletId), sql`NOT (${expenses.walletId} <=> ${expenses.counterWalletId})`))
      .groupBy(expenses.counterWalletId),
    lateCapturedMoved(reader, owner, lateWallets, beforeTo),
  ]);
  const moved = new Map<number, number>();
  for (const [rows, sign] of [[direct, 1], [counter, -1]] as const) {
    for (const row of rows) moved.set(Number(row.walletId), round((moved.get(Number(row.walletId)) ?? 0) + sign * (Number(row.moved) || 0)));
  }
  for (const [id, delta] of late) moved.set(id, round((moved.get(id) ?? 0) + delta));
  return moved;
}

/** The balances now of [wallets], one owner's. */
export async function walletBalancesNow(owner: Owner, wallets: WalletBalanceInput[], now = new Date()): Promise<Map<number, WalletBalanceNow>> {
  const result = new Map<number, WalletBalanceNow>();
  const observed = new Map<number, GivenBalance>();
  for (const wallet of wallets) {
    const known = wallet.balance === null || wallet.balance === undefined || wallet.balance === "" ? null : Number(wallet.balance);
    result.set(wallet.id, { now: known === null || !Number.isFinite(known) ? null : round(known), moved: 0 });
    const at = wallet.balanceObservedAt ? new Date(wallet.balanceObservedAt) : null;
    if (known !== null && at && !Number.isNaN(at.getTime())) observed.set(wallet.id, { at, source: wallet.balanceSource ?? null });
  }
  if (observed.size === 0) return result;

  const old = [...observed].filter(([, { at }]) => at.getTime() < now.getTime() - SETTLED_AFTER_DAYS * DAY).map(([id]) => id);
  const settled = await settledOf(db, owner, old, observed);
  const lateWallets = [...observed].flatMap(([id, { at, source }]) => (!settled.has(id) && isMessageBacked(source) ? [{ id, at }] : []));
  const moved = await movedBy(db, owner, [...observed.keys()], (column, id) => {
    const part = settled.get(id);
    return part ? and(eq(column, id), gte(expenses.date, part.to))! : entriesSinceBalance(column, id, observed.get(id)!.at);
  }, lateWallets);
  for (const [id, entry] of result) {
    if (entry.now === null || !observed.has(id)) continue;
    entry.moved = round((settled.get(id)?.moved ?? 0) + (moved.get(id) ?? 0));
    entry.now = round(entry.now + entry.moved);
  }
  const due = old.filter((id) => (settled.get(id)?.to ?? observed.get(id)!.at).getTime() < now.getTime() - SETTLE_AGAIN_DAYS * DAY);
  if (due.length) {
    void settleBalances(owner, due, now).catch((err) => log.warn({ err, event: "wallet.settle_failed", userId: owner.userId }, "A balance's older part was not kept"));
  }
  return result;
}

/** The kept part of each account's balance, where it was worked out from the time its balance was given. */
async function settledOf(reader: Pick<typeof db, "select">, owner: Owner, ids: number[], observed: Map<number, GivenBalance>): Promise<Map<number, { to: Date; moved: number }>> {
  if (!ids.length) return new Map();
  const rows = await reader.select({ id: userWallets.id, from: userWallets.settledFrom, to: userWallets.settledTo, moved: userWallets.settledMoved })
    .from(userWallets).where(and(eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType), inArray(userWallets.id, ids)));
  return new Map(rows.flatMap(({ id, from, to, moved }) =>
    from && to && moved !== null && from.getTime() === observed.get(id)!.at.getTime() ? [[id, { to, moved: Number(moved) }] as const] : []));
}

/**
 * Keeps what the entries older than `SETTLED_AFTER_DAYS` moved these accounts by. Under the owner's lock, which every
 * write of the ledger takes: no entry comes or goes between the sum and its being kept.
 */
export async function settleBalances(owner: Owner, ids: number[], now = new Date()): Promise<void> {
  const to = startOfBusinessDay(new Date(now.getTime() - SETTLED_AFTER_DAYS * DAY));
  await db.transaction(async (tx) => {
    const account = owner.userType === "oauth" ? users : localUsers;
    const [alive] = await tx.select({ id: account.id }).from(account).where(eq(account.id, owner.userId)).for("update");
    if (!alive) return;
    const mine = and(eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType));
    const rows = await tx.select({ id: userWallets.id, at: userWallets.balanceObservedAt, source: userWallets.balanceSource }).from(userWallets).where(and(mine, inArray(userWallets.id, ids)));
    // Before the day of the bound: the balance's own day is told apart by the time of recording.
    const observed = new Map(rows.flatMap(({ id, at, source }) => (at && at.getTime() < to.getTime() - DAY ? [[id, { at, source }] as const] : [])));
    if (!observed.size) return;
    const before = await settledOf(tx, owner, [...observed.keys()], observed);
    const lateWallets = [...observed].flatMap(([id, { at, source }]) => (!before.has(id) && isMessageBacked(source) ? [{ id, at }] : []));
    const moved = await movedBy(tx, owner, [...observed.keys()], (column, id) => {
      const part = before.get(id);
      return and(part ? and(eq(column, id), gte(expenses.date, part.to)) : entriesSinceBalance(column, id, observed.get(id)!.at), lt(expenses.date, to))!;
    }, lateWallets, to);
    for (const [id, { at }] of observed) {
      const part = before.get(id);
      if (part && part.to >= to) continue;
      await tx.update(userWallets).set({ settledFrom: at, settledTo: to, settledMoved: round((part?.moved ?? 0) + (moved.get(id) ?? 0)).toFixed(2) })
        .where(and(mine, eq(userWallets.id, id)));
    }
  });
}

/** An entry as far as a balance is concerned: its day and the accounts on its two sides. */
export interface BalanceEntry {
  date: Date | string;
  walletId?: number | null;
  counterWalletId?: number | null;
}

/**
 * Drops the kept part of the balances these entries belong to, when they are older than it. Called with each entry as it
 * was and as it is, inside the write's transaction, under the owner's lock. An entry of the last weeks asks nothing.
 */
export async function forgetSettledBalances(tx: Tx, owner: Owner, entries: BalanceEntry[]): Promise<void> {
  const oldest = new Map<number, number>();
  const settledUpTo = Date.now() - (SETTLED_AFTER_DAYS - 1) * DAY;
  for (const entry of entries) {
    const at = new Date(entry.date).getTime();
    if (at >= settledUpTo) continue;
    for (const id of [entry.walletId, entry.counterWalletId]) {
      if (id) oldest.set(id, Math.min(oldest.get(id) ?? at, at));
    }
  }
  if (oldest.size) await dropSettled(tx, owner, [...oldest.keys()], new Date(Math.min(...oldest.values())));
}

/** Drops the kept part of these accounts whatever its day: entries moved between accounts are of any age. */
export async function dropSettled(tx: Tx, owner: Owner, ids: number[], since?: Date): Promise<void> {
  await tx.update(userWallets).set({ settledFrom: null, settledTo: null, settledMoved: null }).where(and(
    eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType), inArray(userWallets.id, ids), since ? gt(userWallets.settledTo, since) : undefined,
  ));
}
