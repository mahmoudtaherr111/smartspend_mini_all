/** Display a fee bundle from one SQL snapshot, keeping the stored principal and fee separate. */
import { and, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import Decimal from "decimal.js";
import { expenses } from "../../db/schema";
import { movementOf } from "../../contracts/ledger-movement";
import type { LedgerRow } from "./ledger-writer";
import { labelsFromColumns, savedPurposeLabels, type PurposeColumns } from "./recording/saved-reading";

export const linkedLedgerFee = alias(expenses, "linked_ledger_fee");
export const ledgerBundleColumns = { entry: expenses, fee: { id: linkedLedgerFee.id, amount: linkedLedgerFee.amount, walletId: linkedLedgerFee.walletId } };
export const ledgerBundleJoin = and(eq(linkedLedgerFee.userId, expenses.userId), eq(linkedLedgerFee.userType, expenses.userType),
  eq(linkedLedgerFee.clientRequestId, sql`CONCAT('cap:e', JSON_UNQUOTE(JSON_EXTRACT(${expenses.parsedMetadata}, '$.capture.eventId')), ':fee')`),
  sql`JSON_EXTRACT(${linkedLedgerFee.parsedMetadata}, '$.capture.parentExpenseId') = ${expenses.id}`);

/** Orphan fees stay visible: an owner-scoped parent and exact server linkage are required for grouping. */
export const standaloneLedgerRowSql = sql`NOT EXISTS (SELECT 1 FROM expenses AS bundle_parent
  WHERE bundle_parent.user_id = ${expenses.userId} AND bundle_parent.user_type = ${expenses.userType}
  AND bundle_parent.id = JSON_EXTRACT(${expenses.parsedMetadata}, '$.capture.parentExpenseId')
  AND ${expenses.clientRequestId} = CONCAT('cap:e', JSON_UNQUOTE(JSON_EXTRACT(bundle_parent.parsed_metadata, '$.capture.eventId')), ':fee'))`;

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

export function ledgerBundle<T extends Pick<LedgerRow, "id" | "type" | "amount" | "walletId" | "parsedMetadata" | "category" | "subCategory"> & PurposeColumns>(row: T, child: { id: number; amount: string; walletId: number | null } | null, contextWalletId?: number) {
  const event = (row.parsedMetadata as { capture?: { eventId?: unknown } } | null)?.capture?.eventId;
  const eligible = typeof event === "number" && Number.isSafeInteger(event) && event > 0;
  const feeRow = child && (contextWalletId === undefined || child.walletId === contextWalletId) ? child : null;
  const principal = new Decimal(row.amount).abs();
  const fee = feeRow ? new Decimal(feeRow.amount).abs() : new Decimal(0);
  return { ...ledgerEntryWithPurpose(row), bundle: eligible ? { principalAmount: principal.toFixed(2), feeId: feeRow?.id ?? null, feeAmount: fee.toFixed(2),
    totalAmount: (movementOf(row) === "in" ? principal : principal.plus(fee)).toFixed(2) } : null };
}
