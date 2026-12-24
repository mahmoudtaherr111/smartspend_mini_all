/**
 * Finds the one payment written twice, by the person and by their bank's message, whichever came first, and leaves
 * the question «دي نفس العملية؟» on both rows (decision 0064). Called where rows are written, inside the writing
 * transaction: `recordEventInTx` for a bank's row, `insertLedgerEntriesInTx` for a row the person wrote. The answer is
 * `same-payment.ts`.
 */
import Decimal from "decimal.js";
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { expenses } from "../../../db/schema";
import { financialMovement, movementOf } from "../../../contracts/ledger-movement";
import type { getDb } from "../../queries/connection";
import { businessDateKey } from "../app-time";
import type { CaptureOwner } from "./devices";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
type Row = typeof expenses.$inferSelect;

const WINDOW_MS = 3 * 86_400_000;
/** Rows the person wrote: typed, spoken, photographed, or a commitment's «دفعته». */
const TYPED = ["manual", "voice", "ai_parsed", "image"];
/** What a bank's row may be to repeat a typed one: spending or income, a card's payment; never cash or an own move. */
const NOT_ASKED = new Set(["cash_transfer", "own_transfer", "refund"]);

type Details = Record<string, unknown>;
type Metadata = { capture?: { details?: Details; eventId?: unknown } & Record<string, unknown> } & Record<string, unknown>;
type Flags = { samePaymentOf?: unknown; samePending?: unknown; sameDeclined?: unknown };

export const metadataOf = (row: { parsedMetadata: unknown }) => (row.parsedMetadata ?? {}) as Metadata;

/** The question's state: in the capture details of a bank's row, beside the metadata of a typed one. */
export function samePaymentFlags(row: { parsedMetadata: unknown }): Flags {
  const metadata = metadataOf(row);
  return (metadata.capture ? metadata.capture.details ?? {} : metadata) as Flags;
}

export async function markSamePayment(tx: Tx, row: Row, patch: Flags): Promise<void> {
  const metadata = metadataOf(row);
  const next = metadata.capture
    ? { ...metadata, capture: { ...metadata.capture, details: { ...metadata.capture.details, ...patch } } }
    : { ...metadata, ...patch };
  await tx.update(expenses).set({ parsedMetadata: next })
    .where(and(eq(expenses.userId, row.userId), eq(expenses.userType, row.userType), eq(expenses.date, row.date), eq(expenses.id, row.id)));
}

const open = (row: Row) => {
  const flags = samePaymentFlags(row);
  return flags.samePaymentOf == null && flags.sameDeclined !== true;
};
const isTyped = (row: Row) => TYPED.includes(row.source ?? "") && !row.businessId && !metadataOf(row).capture;
const isBankPayment = (row: Row) => typeof metadataOf(row).capture?.eventId === "number" && !row.parentExpenseId
  && !NOT_ASKED.has(financialMovement(row)?.kind ?? "");

/** A bank's row whose message was given up first: the person was told to type it, and typed it dated any day since. */
const isReadAgain = (row: Row) => metadataOf(row).capture?.details?.readAgain === true;

/**
 * The only candidate, or among several (the same fare every day) the nearest in time of that Cairo day; for a message
 * read again, else the row written last, since the person typed it after the message was given up.
 */
function theOne(rows: Row[], row: Row): Row | null {
  if (rows.length <= 1) return rows[0] ?? null;
  const gap = (other: Row) => Math.abs(other.date.getTime() - row.date.getTime());
  const sameDay = rows.filter((other) => businessDateKey(other.date) === businessDateKey(row.date)).sort((a, b) => gap(a) - gap(b) || b.id - a.id)[0];
  return sameDay ?? (isReadAgain(row) ? [...rows].sort((a, b) => b.id - a.id)[0] : null);
}

/** For each written row, the row of the other kind that may be the same payment; both then carry the question. */
export async function proposeSamePayments(tx: Tx, owner: CaptureOwner, ids: number[]): Promise<void> {
  if (!ids.length) return;
  const mine = and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
  const written = (await tx.select().from(expenses).where(and(mine, inArray(expenses.id, ids)))).filter((row) => movementOf(row) && open(row));
  for (const typed of [true, false]) {
    const rows = written.filter(typed ? isTyped : isBankPayment);
    if (!rows.length) continue;
    const times = rows.map((row) => row.date.getTime());
    const until = (row: Row) => Math.max(row.date.getTime(), isReadAgain(row) ? Date.now() : 0) + WINDOW_MS;
    const sizes = [...new Set(rows.flatMap((row) => { const size = new Decimal(row.amount).abs(); return [size.toFixed(2), size.negated().toFixed(2)]; }))];
    const others = (await tx.select().from(expenses).where(and(
      mine, gte(expenses.date, new Date(Math.min(...times) - WINDOW_MS)), lte(expenses.date, new Date(Math.max(...rows.map(until)))),
      inArray(expenses.amount, sizes), ...(typed ? [isNull(expenses.parentExpenseId), sql`JSON_EXTRACT(${expenses.parsedMetadata}, '$.capture.eventId') IS NOT NULL`] : [inArray(expenses.source, TYPED), isNull(expenses.businessId)]),
    )).limit(200)).filter((row) => open(row) && (typed ? isBankPayment(row) : isTyped(row)));
    const taken = new Set<number>();
    for (const row of rows) {
      const found = theOne(others.filter((other) => !taken.has(other.id) && movementOf(other) === movementOf(row)
        && new Decimal(other.amount).abs().equals(new Decimal(row.amount).abs()) && other.date.getTime() >= row.date.getTime() - WINDOW_MS && other.date.getTime() <= until(row)), row);
      if (!found) continue;
      taken.add(found.id);
      await markSamePayment(tx, row, { samePaymentOf: found.id, samePending: true });
      await markSamePayment(tx, found, { samePaymentOf: row.id, samePending: true });
    }
  }
}

/** One of the two rows was deleted: the other has nothing left to be asked about. */
export async function closeSamePaymentOf(tx: Tx, owner: CaptureOwner, removed: Row): Promise<void> {
  const flags = samePaymentFlags(removed);
  if (flags.samePending !== true || typeof flags.samePaymentOf !== "number") return;
  const [other] = await tx.select().from(expenses)
    .where(and(eq(expenses.id, flags.samePaymentOf), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType))).limit(1);
  if (other && samePaymentFlags(other).samePaymentOf === removed.id) await markSamePayment(tx, other, { samePaymentOf: null, samePending: false });
}
