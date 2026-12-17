/**
 * Compact multimodal reply contract for Receipt Engine v2.
 *
 * Output tokens cost 5-6x input tokens, so keys are intentionally short and there is NO verbatim
 * `ocr_text` dump. No field is nullable so Gemini, OpenAI-compatible strict JSON Schema, and
 * Anthropic all honour the exact same schema.
 */
import {
  RECEIPT_DOC_TYPES,
  RECEIPT_PAYMENT_METHODS,
  type ReceiptDocType,
  type ReceiptPaymentMethod,
} from "../../../contracts/receipts";
import { TAXONOMY_CATEGORY_IDS } from "../../../contracts/taxonomy";
import { arabicIndicToAscii } from "../arabic-number-parser";
import type { StructuredSchema } from "../llm-router";
import { extractJson } from "../understanding/contract";

export const RECEIPT_CONTRACT_VERSION = "2";
export const MAX_RECEIPT_ITEMS = 60;

export const RECEIPT_STATUSES = ["ok", "not_receipt", "unreadable"] as const;
export type ReceiptModelStatus = (typeof RECEIPT_STATUSES)[number];

export const CURRENCY_SOURCES = ["explicit", "inferred", "none"] as const;
export type CurrencySource = (typeof CURRENCY_SOURCES)[number];

export const RECEIPT_TX_KINDS = ["spending", "income", "refund", "transfer"] as const;
export type ReceiptTxKind = (typeof RECEIPT_TX_KINDS)[number];

export const RECEIPT_DOUBTS = [
  "none",
  "blurry",
  "cropped",
  "handwritten",
  "total_unclear",
  "multi_receipt",
] as const;
export type ReceiptDoubt = (typeof RECEIPT_DOUBTS)[number];

export interface RawReceiptItem {
  name: string;
  quantity?: number;
  lineTotal: number;
  category: string;
  sub: string;
}

export interface ParsedReceiptModelReply {
  status: ReceiptModelStatus;
  docType: ReceiptDocType;
  merchant: string;
  date: string;
  currency: string;
  currencySource: CurrencySource;
  kind: ReceiptTxKind;
  total: number;
  totalInWords: string;
  subtotal: number;
  tax: number;
  serviceCharge: number;
  deliveryFee: number;
  discount: number;
  paymentMethod: ReceiptPaymentMethod | "";
  category: string;
  sub: string;
  description: string;
  items: RawReceiptItem[];
  moreItems: boolean;
  doubt: ReceiptDoubt;
}

const STRING = (extra: Record<string, unknown> = {}) => ({ type: "string", ...extra });
const ENUM = (values: readonly string[]) => ({ type: "string", format: "enum", enum: [...values] });

export const RECEIPT_SCHEMA: StructuredSchema = {
  type: "object",
  properties: {
    st: ENUM(RECEIPT_STATUSES),
    dt: ENUM(RECEIPT_DOC_TYPES),
    m: STRING(),
    d: STRING(),
    cur: STRING(),
    cur_s: ENUM(CURRENCY_SOURCES),
    k: ENUM(RECEIPT_TX_KINDS),
    tot: { type: "number" },
    tot_w: STRING(),
    sub: { type: "number" },
    tax: { type: "number" },
    srv: { type: "number" },
    del: { type: "number" },
    dsc: { type: "number" },
    pay: ENUM(["", ...RECEIPT_PAYMENT_METHODS]),
    c: ENUM(TAXONOMY_CATEGORY_IDS),
    s: STRING(),
    desc: STRING(),
    it: {
      type: "array",
      items: {
        type: "object",
        properties: {
          n: STRING(),
          q: { type: "number" },
          t: { type: "number" },
          c: ENUM(TAXONOMY_CATEGORY_IDS),
          s: STRING(),
        },
        required: ["n", "t", "c", "s"],
      },
    },
    more: { type: "boolean" },
    db: ENUM(RECEIPT_DOUBTS),
  },
  required: ["st", "dt", "m", "d", "cur", "cur_s", "k", "tot", "c", "s", "desc", "db"],
};

function cleanText(value: unknown, limit = 160): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).replace(/\s+/g, " ").trim().slice(0, limit);
}

function cleanNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : 0;
  if (typeof value !== "string") return 0;
  const normalized = arabicIndicToAscii(value)
    .replace(/٫/g, ".")
    .replace(/[,،٬](?=\d{3}(?:\D|$))/g, "")
    .replace(/,/g, ".");
  const match = normalized.match(/\d+(?:\.\d+)?/);
  const num = match ? Number(match[0]) : NaN;
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  const raw = cleanText(value, 40).toLowerCase().replace(/[\s-]+/g, "_");
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

const CURRENCY_ALIASES: Record<string, string> = {
  EGP: "EGP",
  LE: "EGP",
  "L.E": "EGP",
  "L.E.": "EGP",
  "جنيه": "EGP",
  "جنيها": "EGP",
  "ج.م": "EGP",
  "ج": "EGP",
  SAR: "SAR",
  SR: "SAR",
  "ريال": "SAR",
  AED: "AED",
  DHS: "AED",
  "درهم": "AED",
  KWD: "KWD",
  KD: "KWD",
  USD: "USD",
  $: "USD",
  "دولار": "USD",
  EUR: "EUR",
  "€": "EUR",
  "يورو": "EUR",
  GBP: "GBP",
  "£": "GBP",
  SYP: "SYP",
  "ليرة سورية": "SYP",
  LYD: "LYD",
  QAR: "QAR",
  JOD: "JOD",
  OMR: "OMR",
  BHD: "BHD",
  TRY: "TRY",
  UNKNOWN: "UNKNOWN",
  NONE: "UNKNOWN",
  "": "UNKNOWN",
};

export function normalizeCurrencyCode(raw: unknown): string {
  const text = cleanText(raw, 30);
  if (!text) return "UNKNOWN";
  const upper = text.toUpperCase();
  if (CURRENCY_ALIASES[upper]) return CURRENCY_ALIASES[upper];
  if (CURRENCY_ALIASES[text]) return CURRENCY_ALIASES[text];
  if (/^[A-Z]{3}$/.test(upper)) return upper;
  return "UNKNOWN";
}

export function cleanIsoDate(value: unknown): string {
  const raw = cleanText(value, 24);
  if (!raw || /^(none|null|unknown|-)$/i.test(raw)) return "";
  const ascii = arabicIndicToAscii(raw);
  const match = ascii.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return "";
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 2000 || year > 2100) return "";
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
  return valid ? `${match[1]}-${match[2]}-${match[3]}` : "";
}

function field(obj: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) return obj[key];
  }
  return undefined;
}

export function parseReceiptReply(raw: unknown): ParsedReceiptModelReply | null {
  const value = typeof raw === "string" ? extractJson(raw) : raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;

  const rawStatus = field(body, "st", "status");
  if (rawStatus === undefined && field(body, "tot", "total", "amount") === undefined) {
    return null;
  }

  const status = oneOf<ReceiptModelStatus>(rawStatus, RECEIPT_STATUSES, "ok");
  const docType = oneOf<ReceiptDocType>(field(body, "dt", "doc_type", "docType"), RECEIPT_DOC_TYPES, "other");
  const merchant = cleanText(field(body, "m", "merchant"), 120);
  const date = cleanIsoDate(field(body, "d", "date", "receipt_date"));
  const currency = normalizeCurrencyCode(field(body, "cur", "currency"));
  const currencySource = oneOf<CurrencySource>(
    field(body, "cur_s", "currency_source"),
    CURRENCY_SOURCES,
    currency === "UNKNOWN" ? "none" : "explicit",
  );
  const kind = oneOf<ReceiptTxKind>(field(body, "k", "kind", "transaction_type"), RECEIPT_TX_KINDS, "spending");
  const total = cleanNumber(field(body, "tot", "total", "amount"));
  const totalInWords = cleanText(field(body, "tot_w", "total_in_words"), 200);
  const subtotal = cleanNumber(field(body, "sub", "subtotal"));
  const tax = cleanNumber(field(body, "tax", "vat"));
  const serviceCharge = cleanNumber(field(body, "srv", "service", "service_charge"));
  const deliveryFee = cleanNumber(field(body, "del", "delivery", "delivery_fee"));
  const discount = cleanNumber(field(body, "dsc", "discount"));
  const rawPay = cleanText(field(body, "pay", "payment_method"), 20).toLowerCase();
  const paymentMethod = (RECEIPT_PAYMENT_METHODS as readonly string[]).includes(rawPay)
    ? (rawPay as ReceiptPaymentMethod)
    : "";
  const category = cleanText(field(body, "c", "category"), 40).toLowerCase();
  const sub = cleanText(field(body, "s", "sub", "subcategory"), 40).toLowerCase();
  const description = cleanText(field(body, "desc", "description"), 160);
  const doubt = oneOf<ReceiptDoubt>(field(body, "db", "doubt"), RECEIPT_DOUBTS, "none");
  const moreItems = Boolean(field(body, "more", "more_items"));

  const rawItems = field(body, "it", "items");
  const items: RawReceiptItem[] = [];
  if (Array.isArray(rawItems)) {
    for (const entry of rawItems.slice(0, MAX_RECEIPT_ITEMS)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const row = entry as Record<string, unknown>;
      const name = cleanText(field(row, "n", "name"), 140);
      const lineTotal = cleanNumber(field(row, "t", "total", "amount", "price"));
      if (!name || !(lineTotal > 0)) continue;
      const rawQty = cleanNumber(field(row, "q", "qty", "quantity"));
      const quantity = rawQty > 0 && rawQty !== 1 ? rawQty : undefined;
      items.push({
        name,
        ...(quantity !== undefined ? { quantity } : {}),
        lineTotal,
        category: cleanText(field(row, "c", "category"), 40).toLowerCase(),
        sub: cleanText(field(row, "s", "sub", "subcategory"), 40).toLowerCase(),
      });
    }
  }

  return {
    status,
    docType,
    merchant: /^(none|null|-)$/i.test(merchant) ? "" : merchant,
    date,
    currency,
    currencySource,
    kind,
    total,
    totalInWords: /^(none|null|-)$/i.test(totalInWords) ? "" : totalInWords,
    subtotal,
    tax,
    serviceCharge,
    deliveryFee,
    discount,
    paymentMethod,
    category,
    sub,
    description,
    items,
    moreItems,
    doubt,
  };
}
