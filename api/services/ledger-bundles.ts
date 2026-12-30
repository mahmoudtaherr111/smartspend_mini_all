/** Reading pages of the ledger: a fee bundle from one SQL snapshot with the stored principal and fee separate, the cursor of a page, and a wallet's page. */
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import Decimal from "decimal.js";
import { expenses } from "../../db/schema";
import { EXCLUDED_KINDS, movementOf } from "../../contracts/ledger-movement";
import type { db } from "../queries/connection";
import { entryFullColumns } from "./ledger-columns";
import type { LedgerRow } from "./ledger-writer";
import { labelsFromColumns, savedPurposeLabels, type PurposeColumns } from "./recording/saved-reading";

export const linkedLedgerFee = alias(expenses, "linked_ledger_fee");
/** What a bundle takes from its fee row; every field is null for an entry without one. */
type LinkedFee = { id: number | null; amount: string | null; walletId: number | null };
const ledgerBundleColumns = {
  entry: entryFullColumns,
  fee: {
    id: sql<number | null>`${linkedLedgerFee.id}`,
    amount: sql<string | null>`${linkedLedgerFee.amount}`,
    walletId: sql<number | null>`${linkedLedgerFee.walletId}`,
  },
};
const ledgerBundleJoin = and(
  eq(linkedLedgerFee.userId, expenses.userId),
  eq(linkedLedgerFee.userType, expenses.userType),
  eq(linkedLedgerFee.parentExpenseId, expenses.id),
);

/**
 * Entries, each with its linked fee: the one way to read a bundle. The index is named because few entries have a fee,
 * so the table's statistics call `parent_expense_id` no more selective than the owner alone, and MySQL would read the
 * person's whole ledger once for every entry of the page.
 */
export function selectLedgerBundles(database: Pick<typeof db, "select">) {
  return database
    .select(ledgerBundleColumns)
    .from(expenses)
    // Written out: Drizzle's own `forceIndex` puts the hint before the alias, which MySQL refuses. The fee's columns are
    // written out above for the same reason, since Drizzle selects a column only from a table it joined itself.
    .leftJoin(sql`${expenses} ${sql.identifier("linked_ledger_fee")} FORCE INDEX (expenses_owner_parent_idx)`, ledgerBundleJoin);
}

/**
 * Linked fee rows carry `parent_expense_id` pointing to their principal entry; standalone rows leave it null.
 * Wrapping in `COALESCE(..., 0) = 0` keeps MySQL on the clustered `PRIMARY (user_id, user_type, date, id)` key
 * instead of picking `expenses_owner_parent_idx` (which matches every standalone row and forces a filesort).
 */
export const standaloneLedgerRowSql = sql`COALESCE(${expenses.parentExpenseId}, 0) = 0`;

/**
 * A row as the apps list it: its purpose ids and labels when the stored filing agrees with them, and `needsPurpose`
 * when a captured payment was saved without knowing what it was for, so the app can mark it without reading metadata.
 */
export function ledgerEntryWithPurpose<T extends Pick<LedgerRow, "type" | "category" | "subCategory" | "parsedMetadata" | "movementKind" | "movement"> & PurposeColumns>(row: T) {
  const known = !!labelsFromColumns(row);
  const reportPurposeCategoryId = known ? row.purposeCategoryId : null;
  const reportPurposeSubId = known ? row.purposeSubId : null;
  const purposeLabels = savedPurposeLabels(row);
  const details = (row.parsedMetadata as { capture?: { details?: { categoryPending?: unknown; walletPending?: unknown; ownPairPending?: unknown } } } | null)?.capture?.details;
  const needsPurpose = details?.categoryPending === true;
  // A captured payment whose wallet could not be told (decision 0063): the app asks «من أنهي حساب؟» once.
  const needsWallet = details?.walletPending === true;
  // It may be one leg of a move between the person's own accounts: «ده تحويل بين حساباتك؟» (`capture.answerOwnPair`).
  const needsOwnPair = details?.ownPairPending === true;
  // The bank's message of a payment the person had typed: «دي نفس العملية؟» (`capture.answerSamePayment`), on both rows.
  const typedFlag = (row.parsedMetadata as { samePending?: unknown } | null)?.samePending;
  const needsSameCheck = (details as { samePending?: unknown } | undefined)?.samePending === true || typedFlag === true;
  // The first withdrawal from a machine: «عايز السحب يزوّد الكاش اللي معاك؟» (`capture.answerAtmCash`, decision 0069).
  const needsAtmChoice = (details as { atmChoicePending?: unknown } | undefined)?.atmChoicePending === true;
  return { ...row, reportPurposeCategoryId, reportPurposeSubId, needsPurpose, needsWallet, needsOwnPair, needsSameCheck, needsAtmChoice, ...(purposeLabels ? { purposeLabels } : {}) };
}

export function ledgerBundle<T extends Pick<LedgerRow, "id" | "type" | "amount" | "walletId" | "parsedMetadata" | "category" | "subCategory" | "movementKind" | "movement"> & PurposeColumns>(row: T, child: LinkedFee, contextWalletId?: number) {
  const event = (row.parsedMetadata as { capture?: { eventId?: unknown } } | null)?.capture?.eventId;
  const eligible = typeof event === "number" && Number.isSafeInteger(event) && event > 0;
  const feeRow = child.id !== null && child.amount !== null && (contextWalletId === undefined || child.walletId === contextWalletId) ? { id: child.id, amount: child.amount } : null;
  const principal = new Decimal(row.amount).abs();
  const fee = feeRow ? new Decimal(feeRow.amount).abs() : new Decimal(0);
  return { ...ledgerEntryWithPurpose(row), bundle: eligible ? { principalAmount: principal.toFixed(2), feeId: feeRow?.id ?? null, feeAmount: fee.toFixed(2),
    totalAmount: (movementOf(row) === "in" ? principal : principal.plus(fee)).toFixed(2) } : null };
}

/** Encodes a keyset cursor for `(date DESC, id DESC)` paging over the owner's clustered ledger. */
export function encodeExpenseCursor(date: Date | string, id: number): string {
  const instant = date instanceof Date ? date : new Date(date);
  return `${instant.toISOString()}|${id}`;
}

/** Parses a keyset cursor ("<iso>|<id>") returned with a page. */
export function parseExpenseCursor(raw: string): { date: Date; id: number } {
  const sep = raw.lastIndexOf("|");
  if (sep <= 0 || sep >= raw.length - 1) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "مؤشر الصفحة مش صحيح." });
  }
  const datePart = raw.slice(0, sep);
  const idPart = raw.slice(sep + 1);
  if (!/^\d+$/.test(idPart)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "مؤشر الصفحة مش صحيح." });
  }
  const id = Number(idPart);
  const date = new Date(datePart);
  if (!Number.isSafeInteger(id) || id <= 0 || Number.isNaN(date.getTime())) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "مؤشر الصفحة مش صحيح." });
  }
  return { date, id };
}

/** The entries after a cursor in `(date DESC, id DESC)` order. The first bound is the one the clustered key reads by. */
export function beforeCursor(cursor: { date: Date; id: number }): SQL {
  return and(
    lte(expenses.date, cursor.date),
    or(lt(expenses.date, cursor.date), lt(expenses.id, cursor.id)),
  )!;
}

/**
 * A page of one account's entries, newest first: what is filed on it, and the moves between the person's own accounts
 * whose other side it is. Each side, and each kind of move, is a range of an index in the page's own order, so a page
 * reads about as many entries as it shows, however long the history is and however rarely the account is used.
 */
export async function walletEntryPage(
  database: Pick<typeof db, "select" | "execute">,
  owner: { userId: number; userType: string },
  walletId: number,
  page: { limit: number; cursor?: { date: Date; id: number } | null; standalone: boolean },
) {
  const mine = and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
  const branch = (index: string, side: SQL) => sql`(SELECT ${expenses.date} AS page_date, ${expenses.id} AS page_id FROM ${expenses} FORCE INDEX (${sql.identifier(index)})
    WHERE ${and(mine, side, ...(page.cursor ? [beforeCursor(page.cursor)] : []))} ORDER BY ${expenses.date} DESC, ${expenses.id} DESC LIMIT ${page.limit + 1})`;
  const [keys] = (await database.execute(sql`${sql.join([
    branch("expenses_owner_wallet_idx", and(eq(expenses.walletId, walletId), ...(page.standalone ? [standaloneLedgerRowSql] : []))!),
    ...EXCLUDED_KINDS.map((kind) => branch("expenses_owner_movement_idx", and(eq(expenses.movementKind, kind), eq(expenses.counterWalletId, walletId))!)),
  ], sql` UNION `)} ORDER BY page_date DESC, page_id DESC LIMIT ${page.limit + 1}`)) as unknown as [Array<{ page_id: number }>];
  const ids = keys.slice(0, page.limit).map((key) => Number(key.page_id));
  const rows = ids.length ? await selectLedgerBundles(database).where(and(mine, inArray(expenses.id, ids))) : [];
  rows.sort((a, b) => b.entry.date.getTime() - a.entry.date.getTime() || b.entry.id - a.entry.id);
  const last = rows.at(-1)?.entry;
  return { rows, nextCursor: keys.length > page.limit && last ? encodeExpenseCursor(last.date, last.id) : null };
}
