/**
 * The single column projection of `expenses` shared by every domain reader: list, search, export, chat (finance
 * semantic layer and explore) and voice. Adding a domain column to `expenses` and `contracts/ledger-entry.ts` adds it
 * here once and makes it available across all readers.
 */
import type { AnyColumn, InferSelectModel } from "drizzle-orm";
import { expenses } from "../../db/schema";
import { ENTRY_DOMAIN_COLUMN_KEYS, ENTRY_SEARCH_TEXT_COLUMNS, type EntryDomainColumnKey } from "../../contracts/ledger-entry";

/** Every domain column of a ledger entry, checked against `ENTRY_DOMAIN_COLUMN_KEYS`. */
export const entryColumns = {
  id: expenses.id,
  type: expenses.type,
  amount: expenses.amount,
  category: expenses.category,
  subCategory: expenses.subCategory,
  purposeCategoryId: expenses.purposeCategoryId,
  purposeSubId: expenses.purposeSubId,
  purposeVersion: expenses.purposeVersion,
  description: expenses.description,
  rawText: expenses.rawText,
  placeHint: expenses.placeHint,
  paymentMethod: expenses.paymentMethod,
  source: expenses.source,
  contactId: expenses.contactId,
  walletId: expenses.walletId,
  businessId: expenses.businessId,
  counterWalletId: expenses.counterWalletId,
  movementKind: expenses.movementKind,
  movement: expenses.movement,
  date: expenses.date,
} as const satisfies Record<EntryDomainColumnKey, AnyColumn>;

/** Bookkeeping and metadata columns selected alongside `entryColumns` by full ledger page readers. */
export const entryBookkeepingColumns = {
  userId: expenses.userId,
  userType: expenses.userType,
  classificationLogId: expenses.classificationLogId,
  parentExpenseId: expenses.parentExpenseId,
  clientRequestId: expenses.clientRequestId,
  status: expenses.status,
  parsedMetadata: expenses.parsedMetadata,
  createdAt: expenses.createdAt,
  updatedAt: expenses.updatedAt,
} as const;

/** Complete row projection of `expenses`, composed from `entryColumns` plus bookkeeping columns. */
export const entryFullColumns = {
  ...entryColumns,
  ...entryBookkeepingColumns,
} as const;

/** The typed row shape returned by any query selecting `entryColumns`. */
export type EntryColumnRow = Pick<InferSelectModel<typeof expenses>, keyof typeof entryColumns>;

/** Verifies at runtime (and in tests) that `entryColumns` matches `ENTRY_DOMAIN_COLUMN_KEYS` 1:1. */
export const ENTRY_COLUMN_KEY_LIST: readonly EntryDomainColumnKey[] = ENTRY_DOMAIN_COLUMN_KEYS;

/** Extracts the searchable text columns from `expenses` or a table alias (`linkedLedgerFee`). */
export function entrySearchColumnsOf<T extends Record<(typeof ENTRY_SEARCH_TEXT_COLUMNS)[number], AnyColumn>>(
  row: T,
): AnyColumn[] {
  return ENTRY_SEARCH_TEXT_COLUMNS.map((key) => row[key]);
}
