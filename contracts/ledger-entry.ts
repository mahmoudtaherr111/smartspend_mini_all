/**
 * The single definition of a ledger entry shared across writers, readers and the mobile Dart catalog.
 *
 * - Writers (`expense.create`, `expense.batchCreate`, `expense.update`, `api/services/ledger-writer.ts`) share the
 *   create and update input schemas defined here.
 * - Readers (`expense.list`, `expense.getById`, `expense.searchTransactions`, `expense.byClientRequestIds`,
 *   `wallet.getWalletTransactions`, export, finance semantic layer, chat explore and voice) select the canonical
 *   `ENTRY_DOMAIN_COLUMN_KEYS` projection (`api/services/ledger-columns.ts`) and emit `ledgerEntryOutputSchema`.
 * - `scripts/atlas/emit/dart.ts` generates `LedgerEntryDto`, `LedgerPageDto` and `SearchPageDto` from these schemas
 *   into `mobile/packages/smartspend_api/lib/src/generated/contracts.g.dart`.
 */
import { z } from "zod";
import type { expenses } from "../db/schema";
import { ExpenseInputLimits } from "./constants";
import { MOVEMENT_KINDS } from "./ledger-movement";
import { receiptMetaSchema } from "./receipts";

/** A money figure computed as a finite JS number on the server; Dart decodes it via `requireAmount`. */
export const moneyNumberSchema = z.number().finite().describe("smartspend:money");

/** A money figure returned as a MySQL decimal string on the server; Dart decodes it via `requireAmount`. */
export const moneyDecimalSchema = z
  .string()
  .refine((value) => value.trim().length > 0 && Number.isFinite(Number(value)), {
    message: "Expected a finite numeric amount",
  })
  .describe("smartspend:money");

/** A money figure on the wire that may be either a finite number or a MySQL decimal string, never null or NaN. */
export const moneyValueSchema = z.union([moneyNumberSchema, moneyDecimalSchema]).describe("smartspend:money");

/** A timestamp on the wire: a server Date (serialized to ISO 8601 over JSON) or an ISO 8601 string. */
export const wireDateSchema = z.union([z.date(), z.string().min(1)]).describe("smartspend:wireDate");

export const ledgerEntryTypeSchema = z.enum(["income", "expense", "transfer", "investment"]);
export const ledgerEntrySourceSchema = z.enum(["voice", "manual", "ai_parsed", "image", "sms"]);
export const ledgerDirectionSchema = z.enum(["incoming", "outgoing"]);

export const selectedPurposeSchema = z.object({
  category: z.string().min(1).max(64),
  sub: z.string().min(1).max(64),
});

export const parsedPurposeLabelsSchema = z.object({
  categoryAr: z.string(),
  subAr: z.string(),
  categoryEn: z.string(),
  subEn: z.string(),
});

export const ledgerBundleSchema = z.object({
  principalAmount: moneyDecimalSchema,
  feeId: z.number().int().nullable(),
  feeAmount: moneyDecimalSchema,
  totalAmount: moneyDecimalSchema,
});

const expenseRawText = z.string().min(1).max(ExpenseInputLimits.rawTextMax);
const expenseCategory = z.string().min(1).max(ExpenseInputLimits.categoryMax);
const expenseAmount = z.number().positive().max(ExpenseInputLimits.amountMax);

/**
 * Shared input schema for creating a ledger entry (`expense.create` and `expense.batchCreate`).
 * Adding a new entry field here propagates automatically to both create endpoints.
 */
export const ledgerEntryCreateInputSchema = z.object({
  amount: expenseAmount,
  type: ledgerEntryTypeSchema.default("expense"),
  category: expenseCategory,
  purpose: selectedPurposeSchema.optional(),
  subCategory: z.string().max(ExpenseInputLimits.subCategoryMax).optional(),
  description: z.string().max(ExpenseInputLimits.descriptionMax).optional(),
  rawText: expenseRawText,
  placeHint: z.string().max(150).nullable().optional(),
  paymentMethod: z.string().max(50).nullable().optional(),
  source: ledgerEntrySourceSchema.default("manual"),
  date: z.string().optional(),
  recordedAt: z.string().max(40).optional(),
  contactId: z.number().int().positive().optional(),
  classificationLogId: z.number().int().positive().optional(),
  readingItemId: z.string().uuid().optional(),
  businessId: z.number().int().positive().optional(),
  counterWalletId: z.number().int().positive().optional(),
  movementKind: z.enum(MOVEMENT_KINDS).optional(),
  walletId: z.number().int().positive().optional(),
  clientRequestId: z.string().min(1).max(64).optional(),
  /** Which way a transfer moved (a loan given or received, a gam3eya payment or payout), or incoming for a refund. */
  direction: ledgerDirectionSchema.optional(),
  /** The person named beside a purpose category, linked to a contact on save. */
  personName: z.string().max(60).optional(),
  personRelationship: z.string().max(40).optional(),
  receiptMeta: receiptMetaSchema.optional(),
  parsedMetadata: z.record(z.string(), z.unknown()).optional(),
});

/**
 * Shared input schema for updating a ledger entry (`expense.update`).
 */
export const ledgerEntryUpdateInputSchema = z.object({
  id: z.number(),
  amount: expenseAmount.optional(),
  linkedFeeAmount: z.number().finite().min(0).max(ExpenseInputLimits.amountMax).optional(),
  type: ledgerEntryTypeSchema.optional(),
  /** An expense whose money came back; stored negative (`ledgerAmount`). */
  refund: z.boolean().optional(),
  category: expenseCategory.optional(),
  purpose: selectedPurposeSchema.optional(),
  subCategory: z.string().max(ExpenseInputLimits.subCategoryMax || 100).optional(),
  description: z.string().max(ExpenseInputLimits.descriptionMax).optional(),
  rawText: expenseRawText.optional(),
  placeHint: z.string().max(150).nullable().optional(),
  paymentMethod: z.string().max(50).nullable().optional(),
  date: z.string().optional(),
  counterWalletId: z.number().int().positive().nullable().optional(),
  movementKind: z.enum(MOVEMENT_KINDS).optional(),
  direction: ledgerDirectionSchema.optional(),
  walletId: z.number().int().positive().nullable().optional(),
  businessId: z.number().int().positive().nullable().optional(),
  contactId: z.number().int().positive().nullable().optional(),
  /** Links the person the entry now names, or nobody, the way `expense.create` does. */
  relinkPerson: z.boolean().optional(),
  personName: z.string().max(60).optional(),
  personRelationship: z.string().max(40).optional(),
});

/**
 * Canonical column keys selected by every domain reader of `expenses` (list, search, export, chat/finance semantic
 * layer, explore and voice). Checked against `typeof expenses.$inferSelect` so a renamed or removed column fails
 * type-checking immediately.
 */
export const ENTRY_DOMAIN_COLUMN_KEYS = [
  "id",
  "type",
  "amount",
  "category",
  "subCategory",
  "purposeCategoryId",
  "purposeSubId",
  "purposeVersion",
  "description",
  "rawText",
  "placeHint",
  "paymentMethod",
  "source",
  "contactId",
  "walletId",
  "businessId",
  "counterWalletId",
  "movementKind",
  "movement",
  "date",
] as const satisfies ReadonlyArray<keyof typeof expenses.$inferSelect>;

export type EntryDomainColumnKey = (typeof ENTRY_DOMAIN_COLUMN_KEYS)[number];

/** Compact domain columns selected for multi-year streaming exports (omits off-page `TEXT` `rawText`). */
export const ENTRY_EXPORT_COLUMN_KEYS = [
  "id",
  "type",
  "amount",
  "category",
  "subCategory",
  "purposeCategoryId",
  "purposeSubId",
  "purposeVersion",
  "description",
  "placeHint",
  "paymentMethod",
  "source",
  "contactId",
  "walletId",
  "businessId",
  "counterWalletId",
  "movementKind",
  "movement",
  "date",
] as const satisfies ReadonlyArray<EntryDomainColumnKey>;

export type EntryExportColumnKey = (typeof ENTRY_EXPORT_COLUMN_KEYS)[number];

/** Free-text columns scanned for brand lookup and closest-word suggestions. */
export const ENTRY_FREE_TEXT_COLUMNS = [
  "description",
  "rawText",
  "placeHint",
] as const satisfies ReadonlyArray<EntryDomainColumnKey>;

/** Text columns of a ledger entry scanned by search and chat lookups. */
export const ENTRY_SEARCH_TEXT_COLUMNS = [
  "category",
  "subCategory",
  ...ENTRY_FREE_TEXT_COLUMNS,
] as const satisfies ReadonlyArray<EntryDomainColumnKey>;

/**
 * Canonical wire output shape of a ledger entry returned by `expense.list`, `expense.getById`,
 * `expense.searchTransactions`, `expense.byClientRequestIds` and `wallet.getWalletTransactions`.
 */
export const ledgerEntryOutputSchema = z.object({
  id: z.number().int(),
  userId: z.number().int().optional().describe("smartspend:webOnly"),
  userType: z.string().optional().describe("smartspend:webOnly"),
  amount: moneyDecimalSchema,
  type: z.string(),
  category: z.string(),
  subCategory: z.string().nullable(),
  description: z.string().nullable(),
  rawText: z.string().nullable(),
  placeHint: z.string().nullable(),
  paymentMethod: z.string().nullable(),
  source: z.string().describe("smartspend:dartOptional"),
  walletId: z.number().int().nullable(),
  contactId: z.number().int().nullable(),
  businessId: z.number().int().nullable(),
  parentExpenseId: z.number().int().nullable(),
  counterWalletId: z.number().int().nullable().describe("smartspend:dartOptional"),
  classificationLogId: z.number().int().nullable().describe("smartspend:dartOptional"),
  movementKind: z.string().nullable(),
  movement: z.string().nullable(),
  status: z.string().nullable(),
  clientRequestId: z.string().nullable(),
  date: wireDateSchema,
  createdAt: wireDateSchema.nullable().describe("smartspend:dartOptional"),
  updatedAt: wireDateSchema.nullable().describe("smartspend:dartOptional"),
  purposeCategoryId: z.string().nullable().describe("smartspend:dartOptional"),
  purposeSubId: z.string().nullable().describe("smartspend:dartOptional"),
  purposeVersion: z.string().nullable().describe("smartspend:dartOptional"),
  parsedMetadata: z.unknown().nullable().optional(),
  reportPurposeCategoryId: z.string().nullable().optional(),
  reportPurposeSubId: z.string().nullable().optional(),
  purposeLabels: parsedPurposeLabelsSchema.nullable().optional(),
  needsPurpose: z.boolean().optional(),
  needsWallet: z.boolean().optional(),
  needsOwnPair: z.boolean().optional(),
  needsSameCheck: z.boolean().optional(),
  needsAtmChoice: z.boolean().optional(),
  bundle: ledgerBundleSchema.nullable().optional(),
});

export const ledgerPageOutputSchema = z.object({
  items: z.array(ledgerEntryOutputSchema),
  nextCursor: z.string().nullable(),
  total: z.number().int().nullable().optional(),
});

export const searchPageOutputSchema = z.object({
  items: z.array(ledgerEntryOutputSchema),
  nextCursor: z.string().nullable(),
  searchedFrom: z.string().nullable(),
});

export type LedgerEntryCreateInput = z.infer<typeof ledgerEntryCreateInputSchema>;
export type LedgerEntryUpdateInput = z.infer<typeof ledgerEntryUpdateInputSchema>;
export type LedgerEntryOutput = z.infer<typeof ledgerEntryOutputSchema>;
export type LedgerPageOutput = z.infer<typeof ledgerPageOutputSchema>;
export type SearchPageOutput = z.infer<typeof searchPageOutputSchema>;
