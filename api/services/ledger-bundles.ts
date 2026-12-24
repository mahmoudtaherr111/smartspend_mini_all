/** Display a fee bundle from one SQL snapshot, keeping the stored principal and fee separate. */
import { and, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import Decimal from "decimal.js";
import { expenses } from "../../db/schema";
import { movementOf } from "../../contracts/ledger-movement";
import type { db } from "../queries/connection";
import type { LedgerRow } from "./ledger-writer";
import { labelsFromColumns, savedPurposeLabels, type PurposeColumns } from "./recording/saved-reading";

export const linkedLedgerFee = alias(expenses, "linked_ledger_fee");
/** What a bundle takes from its fee row; every field is null for an entry without one. */
type LinkedFee = { id: number | null; amount: string | null; walletId: number | null };
const ledgerBundleColumns = {
  entry: expenses,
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
export function ledgerEntryWithPurpose<T extends Pick<LedgerRow, "type" | "category" | "subCategory" | "parsedMetadata"> & PurposeColumns>(row: T) {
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

export function ledgerBundle<T extends Pick<LedgerRow, "id" | "type" | "amount" | "walletId" | "parsedMetadata" | "category" | "subCategory"> & PurposeColumns>(row: T, child: LinkedFee, contextWalletId?: number) {
  const event = (row.parsedMetadata as { capture?: { eventId?: unknown } } | null)?.capture?.eventId;
  const eligible = typeof event === "number" && Number.isSafeInteger(event) && event > 0;
  const feeRow = child.id !== null && child.amount !== null && (contextWalletId === undefined || child.walletId === contextWalletId) ? { id: child.id, amount: child.amount } : null;
  const principal = new Decimal(row.amount).abs();
  const fee = feeRow ? new Decimal(feeRow.amount).abs() : new Decimal(0);
  return { ...ledgerEntryWithPurpose(row), bundle: eligible ? { principalAmount: principal.toFixed(2), feeId: feeRow?.id ?? null, feeAmount: fee.toFixed(2),
    totalAmount: (movementOf(row) === "in" ? principal : principal.plus(fee)).toFixed(2) } : null };
}
