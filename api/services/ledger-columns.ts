/**
 * The single column projection of `expenses` shared by every domain reader: list, search, export, chat (finance
 * semantic layer and explore) and voice. Adding a domain column to `expenses` and `contracts/ledger-entry.ts` adds it
 * here once and makes it available across all readers.
 */
import type { AnyColumn, InferSelectModel } from "drizzle-orm";
import { expenses } from "../../db/schema";
import {
  ENTRY_DOMAIN_COLUMN_KEYS,
  ENTRY_EXPORT_COLUMN_KEYS,
  ENTRY_FREE_TEXT_COLUMNS,
  ENTRY_SEARCH_TEXT_COLUMNS,
  type EntryDomainColumnKey,
  type EntryExportColumnKey,
} from "../../contracts/ledger-entry";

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

/**
 * Compact projection derived from `entryColumns` for multi-year streaming exports: omits the off-page `TEXT` column
 * `rawText` while retaining every exported domain column (including `placeHint` and `paymentMethod`).
 */
export const entryExportColumns = {
  id: entryColumns.id,
  type: entryColumns.type,
  amount: entryColumns.amount,
  category: entryColumns.category,
  subCategory: entryColumns.subCategory,
  purposeCategoryId: entryColumns.purposeCategoryId,
  purposeSubId: entryColumns.purposeSubId,
  purposeVersion: entryColumns.purposeVersion,
  description: entryColumns.description,
  placeHint: entryColumns.placeHint,
  paymentMethod: entryColumns.paymentMethod,
  source: entryColumns.source,
  contactId: entryColumns.contactId,
  walletId: entryColumns.walletId,
  businessId: entryColumns.businessId,
  counterWalletId: entryColumns.counterWalletId,
  movementKind: entryColumns.movementKind,
  movement: entryColumns.movement,
  date: entryColumns.date,
} as const satisfies Record<EntryExportColumnKey, AnyColumn>;

/**
 * Compact projection derived from `entryColumns` for monthly statistics and the client's budget / electronic-payment
 * tabs: loads the full month without unused columns while reusing the single shared `entryColumns` definition.
 */
export const entryStatsColumns = {
  id: entryColumns.id,
  amount: entryColumns.amount,
  type: entryColumns.type,
  category: entryColumns.category,
  subCategory: entryColumns.subCategory,
  description: entryColumns.description,
  rawText: entryColumns.rawText,
  source: entryColumns.source,
  date: entryColumns.date,
  movementKind: entryColumns.movementKind,
  movement: entryColumns.movement,
} as const;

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

/** Verifies at runtime (and in tests) that `entryExportColumns` matches `ENTRY_EXPORT_COLUMN_KEYS` 1:1. */
export const ENTRY_EXPORT_COLUMN_KEY_LIST: readonly EntryExportColumnKey[] = ENTRY_EXPORT_COLUMN_KEYS;

/** Extracts the searchable text columns from `expenses` or a table alias (`linkedLedgerFee`). */
export function entrySearchColumnsOf<T extends Record<(typeof ENTRY_SEARCH_TEXT_COLUMNS)[number], AnyColumn>>(
  row: T,
): AnyColumn[] {
  return ENTRY_SEARCH_TEXT_COLUMNS.map((key) => row[key]);
}

/** Non-empty free-text values (`description`, `rawText`, `placeHint`) of a ledger row. */
export function entryFreeTextValues(
  row: Pick<EntryColumnRow, (typeof ENTRY_FREE_TEXT_COLUMNS)[number]>,
): string[] {
  return ENTRY_FREE_TEXT_COLUMNS
    .map((key) => row[key])
    .filter((value): value is string => typeof value === "string" && value.length > 0);
}

/** Non-empty searchable text values (category, subcategory, description, rawText, placeHint) of a ledger row. */
export function entrySearchTextValues(
  row: Pick<EntryColumnRow, (typeof ENTRY_SEARCH_TEXT_COLUMNS)[number]>,
): string[] {
  return ENTRY_SEARCH_TEXT_COLUMNS
    .map((key) => row[key])
    .filter((value): value is string => typeof value === "string" && value.length > 0);
}
