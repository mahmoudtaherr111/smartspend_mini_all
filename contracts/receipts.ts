/**
 * Shared contracts for receipt / invoice parsing (Receipt Engine v2).
 * Used by the server (`api/lib/receipts/`, `api/image-router.ts`, `api/expense-router.ts`)
 * and validated on save so structured receipt details live safely in `expenses.parsed_metadata.receipt`.
 */
import { z } from "zod";

export const RECEIPT_DOC_TYPES = [
  "utility_bill",
  "restaurant",
  "retail",
  "payment_slip",
  "service",
  "other",
] as const;
export type ReceiptDocType = (typeof RECEIPT_DOC_TYPES)[number];

export const RECEIPT_MODES = ["single", "by_category", "itemized"] as const;
export type ReceiptMode = (typeof RECEIPT_MODES)[number];

export const RECEIPT_MATH_STATUSES = [
  "verified",
  "verified_tax_inclusive",
  "total_only",
  "mismatch",
] as const;
export type ReceiptMathStatus = (typeof RECEIPT_MATH_STATUSES)[number];

export const RECEIPT_PAYMENT_METHODS = ["cash", "card", "wallet", "bank"] as const;
export type ReceiptPaymentMethod = (typeof RECEIPT_PAYMENT_METHODS)[number];

export const RECEIPT_WARNINGS = [
  "math_mismatch",
  "old_date",
  "blurry",
  "cropped",
  "handwritten",
  "total_unclear",
  "multi_receipt",
  "words_mismatch",
  "items_truncated",
] as const;
export type ReceiptWarning = (typeof RECEIPT_WARNINGS)[number];

export const RECEIPT_FAILURE_CODES = [
  "FOREIGN_CURRENCY",
  "NOT_A_RECEIPT",
  "UNREADABLE",
] as const;
export type ReceiptFailureCode = (typeof RECEIPT_FAILURE_CODES)[number];

export interface ReceiptPurposeLabels {
  categoryAr: string;
  subAr: string;
  categoryEn: string;
  subEn: string;
}

/** The line standing for what was paid beyond the lines that were read; the app names it in its own language. */
export const RECEIPT_REST_ID = "rest";

export interface ReceiptLineItem {
  id: string;
  name: string;
  quantity?: number;
  /** Line total as printed on the receipt before tax/service/discount allocation. */
  rawAmount: number;
  /**
   * What this line cost of the paid total: its printed price with its share of tax, service and discount. Lines that do
   * not add up to the total keep their printed price, and a `RECEIPT_REST_ID` line holds the difference.
   */
  allocatedAmount: number;
  /** Legacy stored Arabic category name (`contracts/categories.ts`). */
  category: string;
  /** Legacy stored Arabic subcategory name. */
  subCategory: string;
  /** Canonical Taxonomy v2 purpose ids. */
  purpose: { category: string; sub: string };
  purposeLabels: ReceiptPurposeLabels;
}

export interface ReceiptCategoryGroup {
  id: string;
  category: string;
  subCategory: string;
  purpose: { category: string; sub: string };
  purposeLabels: ReceiptPurposeLabels;
  description: string;
  rawAmount: number;
  allocatedAmount: number;
  itemCount: number;
  itemIds: string[];
}

export interface ReceiptTotals {
  subtotal: number | null;
  tax: number;
  serviceCharge: number;
  deliveryFee: number;
  discount: number;
  /** Tax, service, delivery and discount spread over the lines: finalTotal minus the sum of the lines (when lines exist). */
  adjustment: number;
  finalTotal: number;
}

export interface ReceiptV2Payload {
  version: 2;
  receiptGroupId: string;
  docType: ReceiptDocType;
  merchant: string | null;
  description: string;
  /** Printed receipt date (`YYYY-MM-DD`) when clearly legible, else null. */
  receiptDate: string | null;
  /** Suggested save date (`YYYY-MM-DD`) when recent (<= 90 days), else null (save as today). */
  dateSuggested: string | null;
  dateOld: boolean;
  currency: "EGP";
  currencyConfidence: "explicit" | "assumed_egp";
  paymentMethod: ReceiptPaymentMethod | null;
  totals: ReceiptTotals;
  mathStatus: ReceiptMathStatus;
  warnings: ReceiptWarning[];
  recommendedMode: ReceiptMode;
  availableModes: ReceiptMode[];
  items: ReceiptLineItem[];
  categoryGroups: ReceiptCategoryGroup[];
}

export const receiptMetaItemSchema = z.object({
  name: z.string().trim().min(1).max(160),
  quantity: z.number().positive().max(10_000).optional(),
  rawAmount: z.number().nonnegative().max(10_000_000),
  allocatedAmount: z.number().nonnegative().max(10_000_000).optional(),
  category: z.string().max(100).optional(),
  subCategory: z.string().max(100).optional(),
});

/** Bounded structured receipt metadata accepted by `expense.create` and `expense.batchCreate`. */
export const receiptMetaSchema = z.object({
  receiptGroupId: z.string().trim().min(1).max(64),
  mode: z.enum(RECEIPT_MODES),
  docType: z.enum(RECEIPT_DOC_TYPES),
  merchant: z.string().trim().max(120).nullable().optional(),
  receiptDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  paymentMethod: z.enum(RECEIPT_PAYMENT_METHODS).nullable().optional(),
  receiptTotal: z.number().positive().max(10_000_000),
  subtotal: z.number().nonnegative().max(10_000_000).nullable().optional(),
  tax: z.number().nonnegative().max(10_000_000).optional(),
  serviceCharge: z.number().nonnegative().max(10_000_000).optional(),
  deliveryFee: z.number().nonnegative().max(10_000_000).optional(),
  discount: z.number().nonnegative().max(10_000_000).optional(),
  mathStatus: z.enum(RECEIPT_MATH_STATUSES).optional(),
  items: z.array(receiptMetaItemSchema).max(60).optional(),
});

export type ReceiptMeta = z.infer<typeof receiptMetaSchema>;
