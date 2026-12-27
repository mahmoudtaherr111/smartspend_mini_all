/**
 * Deterministic verification, math reconciliation, proportional allocation, and UX mode selection
 * for Receipt Engine v2.
 *
 * Pure module (no DB, no network, no LLM calls) so every edge case is verified by unit tests.
 */
import { foldArabic, foldArabicLetters } from "../../../contracts/arabic-text";
import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { ExpenseInputLimits } from "../../../contracts/constants";
import {
  RECEIPT_REST_ID,
  type ReceiptCategoryGroup,
  type ReceiptFailureCode,
  type ReceiptLineItem,
  type ReceiptMathStatus,
  type ReceiptMode,
  type ReceiptPurposeLabels,
  type ReceiptTotals,
  type ReceiptV2Payload,
  type ReceiptWarning,
} from "../../../contracts/receipts";
import { taxonomyCategory, taxonomySub } from "../../../contracts/taxonomy";
import { storedFiling, storedType } from "../understanding/bridge";
import type { ParsedReceiptModelReply } from "./contract";

const DAY_MS = 86_400_000;
const RECENT_RECEIPT_MAX_DAYS = 90;

const ARABIC_CURRENCY_NAMES: Record<string, string> = {
  SAR: "ريال سعودي",
  AED: "درهم إماراتي",
  KWD: "دينار كويتي",
  USD: "دولار أمريكي",
  EUR: "يورو",
  GBP: "جنيه إسترليني",
  SYP: "ليرة سورية",
  LYD: "دينار ليبي",
  QAR: "ريال قطري",
  JOD: "دينار أردني",
  OMR: "ريال عماني",
  BHD: "دينار بحريني",
  TRY: "ليرة تركية",
  LBP: "ليرة لبنانية",
  MAD: "درهم مغربي",
  TND: "دينار تونسي",
  DZD: "دينار جزائري",
  IQD: "دينار عراقي",
};

export function foreignCurrencyMessage(currency: string, amount: number): string {
  const label = ARABIC_CURRENCY_NAMES[currency] ?? currency;
  const formatted = amount > 0 ? `${amount.toLocaleString("en-US")} ${label}` : label;
  return `الفاتورة دي بعملة أجنبية (${formatted}). الحساب في التطبيق بالجنيه المصري بس — سجّل المبلغ اللي دفعته بالمصري يدوياً.`;
}

function round2(value: number | Decimal): number {
  return new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

function purposeLabelsOf(categoryId: string, subId: string): ReceiptPurposeLabels {
  const cat = taxonomyCategory(categoryId);
  const sub = taxonomySub(categoryId, subId);
  return {
    categoryAr: cat?.nameAr ?? "حاجات تانية",
    subAr: sub?.nameAr ?? "أخرى",
    categoryEn: cat?.nameEn ?? "Other spending",
    subEn: sub?.nameEn ?? "Other",
  };
}

function resolvePurpose(
  rawCat: string,
  rawSub: string,
  fallbackKind: ParsedReceiptModelReply["kind"],
): { category: string; sub: string } {
  const cat = taxonomyCategory(rawCat);
  if (cat) {
    const sub = taxonomySub(cat.id, rawSub);
    return { category: cat.id, sub: sub ? sub.id : "other" };
  }
  if (fallbackKind === "income") return { category: "other_income", sub: "other" };
  if (fallbackKind === "transfer") return { category: "people_transfer", sub: "other" };
  return { category: "misc", sub: "other" };
}

/**
 * Proportionally allocates `targetTotal` across `rawAmounts` using Largest Remainder in piastres
 * so `sum(allocated) === round2(targetTotal)` with ZERO rounding drift.
 */
export function allocateAmounts(rawAmounts: readonly number[], targetTotal: number): number[] {
  if (rawAmounts.length === 0) return [];
  const targetPiastres = Math.round(round2(targetTotal) * 100);
  if (targetPiastres <= 0) return rawAmounts.map(() => 0);

  const sumRaw = rawAmounts.reduce((acc, v) => acc.plus(Math.max(0, v)), new Decimal(0));
  if (sumRaw.lte(0)) {
    const base = Math.floor(targetPiastres / rawAmounts.length);
    let rem = targetPiastres - base * rawAmounts.length;
    return rawAmounts.map(() => {
      const add = rem > 0 ? 1 : 0;
      if (rem > 0) rem--;
      return (base + add) / 100;
    });
  }

  const exact = rawAmounts.map((v, index) => {
    const share = new Decimal(Math.max(0, v)).div(sumRaw).mul(targetPiastres);
    const floored = share.floor().toNumber();
    const frac = share.minus(floored).toNumber();
    return { index, floored, frac };
  });

  const flooredSum = exact.reduce((acc, e) => acc + e.floored, 0);
  const remainder = targetPiastres - flooredSum;

  const sorted = [...exact].sort((a, b) => b.frac - a.frac || a.index - b.index);
  const out = new Array<number>(rawAmounts.length);
  for (let i = 0; i < sorted.length; i++) {
    const bonus = i < remainder ? 1 : 0;
    out[sorted[i].index] = (sorted[i].floored + bonus) / 100;
  }
  return out;
}

const TAFQEET_ONES: Record<string, number> = {
  واحد: 1, واحده: 1, احد: 1, احدي: 1,
  اثنان: 2, اثنين: 2, اتنين: 2, اثنتان: 2, اثنتين: 2,
  ثلاثه: 3, ثلاث: 3, تلاته: 3,
  اربعه: 4, اربع: 4,
  خمسه: 5, خمس: 5,
  سته: 6, ست: 6,
  سبعه: 7, سبع: 7,
  ثمانيه: 8, ثماني: 8, ثمان: 8, تمانيه: 8,
  تسعه: 9, تسع: 9,
  عشره: 10, عشر: 10,
  احدي_عشر: 11, احد_عشر: 11, اثنا_عشر: 12, اثني_عشر: 12,
};

const TAFQEET_TENS: Record<string, number> = {
  عشرون: 20, عشرين: 20,
  ثلاثون: 30, ثلاثين: 30, تلاتين: 30,
  اربعون: 40, اربعين: 40,
  خمسون: 50, خمسين: 50,
  ستون: 60, ستين: 60,
  سبعون: 70, سبعين: 70,
  ثمانون: 80, ثمانين: 80, تمانين: 80,
  تسعون: 90, تسعين: 90,
};

/** The words of a table as `foldArabicWord` reads them, so «مئه» and «مائه» match however their hamza is typed. */
function foldedKeys(table: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(table).map(([word, value]) => [foldArabicLetters(word), value]));
}

const TAFQEET_HUNDREDS: Record<string, number> = foldedKeys({
  مائه: 100, ميه: 100, مئه: 100,
  مائتان: 200, مئتان: 200, مئتين: 200, مائتين: 200, ميتين: 200,
  ثلاثمائه: 300, ثلاثمئه: 300, ثلثمائه: 300, تلتميه: 300,
  اربعمائه: 400, اربعمئه: 400, ربعميه: 400,
  خمسمائه: 500, خمسمئه: 500, خمسميه: 500,
  ستمائه: 600, ستمئه: 600, ستميه: 600,
  سبعمائه: 700, سبعمئه: 700, سبعميه: 700,
  ثمانمائه: 800, ثمانمئه: 800, ثمانيه_مائه: 800, تمنميه: 800,
  تسعمائه: 900, تسعمئه: 900, تسعميه: 900,
});

const TAFQEET_SCALES: Record<string, number> = {
  الف: 1_000, الاف: 1_000, الفا: 1_000,
  الفان: 2_000, الفين: 2_000,
  مليون: 1_000_000, ملايين: 1_000_000,
};

const TAFQEET_STOPWORDS = new Set([
  "فقط", "لا", "غير", "جنيه", "جنيها", "جنيهات", "مصري", "مصريا", "جم", "ج", "م", "و",
]);

function foldArabicWord(raw: string): string {
  return foldArabic(raw.normalize("NFKC")).replace(/[^\u0621-\u064A]/g, "");
}

/** Parses formal Egyptian/MSA written-out totals (`تفقيط`), returning null when ambiguous or partial. */
export function parseArabicTafqeet(phrase: string): number | null {
  const cleaned = phrase.replace(/\b(?:قرش|قرشا|قروش)\b.*$/u, "").trim();
  if (!cleaned) return null;
  const rawTokens = cleaned.split(/\s+/).map(foldArabicWord).filter(Boolean);
  // Strip leading conjunction "و" when attached to a number word.
  const tokens: string[] = [];
  for (const tok of rawTokens) {
    if (tok === "و") continue;
    if (tok.startsWith("و") && tok.length > 2) {
      const bare = tok.slice(1);
      if (
        bare in TAFQEET_ONES ||
        bare in TAFQEET_TENS ||
        bare in TAFQEET_HUNDREDS ||
        bare in TAFQEET_SCALES ||
        TAFQEET_STOPWORDS.has(bare)
      ) {
        tokens.push(bare);
        continue;
      }
    }
    tokens.push(tok);
  }

  let total = 0;
  let group = 0;
  let seenNumber = false;

  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i];
    if (TAFQEET_STOPWORDS.has(w)) continue;
    // Compound "ثمان مائة" / "ثلاث مائة"
    if (w in TAFQEET_ONES && i + 1 < tokens.length && tokens[i + 1] in TAFQEET_HUNDREDS && TAFQEET_HUNDREDS[tokens[i + 1]] === 100) {
      group += TAFQEET_ONES[w] * 100;
      seenNumber = true;
      i++;
      continue;
    }
    if (w in TAFQEET_HUNDREDS) {
      group += TAFQEET_HUNDREDS[w];
      seenNumber = true;
    } else if (w in TAFQEET_TENS) {
      group += TAFQEET_TENS[w];
      seenNumber = true;
    } else if (w in TAFQEET_ONES) {
      group += TAFQEET_ONES[w];
      seenNumber = true;
    } else if (w in TAFQEET_SCALES) {
      const scale = TAFQEET_SCALES[w];
      if (scale === 2_000) {
        total += 2_000;
      } else {
        total += (group || 1) * scale;
      }
      group = 0;
      seenNumber = true;
    } else {
      // Unrecognized non-stopword (e.g. piastres/fractions or another currency): bail safely without false positive.
      return null;
    }
  }

  if (!seenNumber) return null;
  return total + group;
}

/** Checks Arabic written-out words (`تفقيط`) against the numeric total using the deterministic parser. */
export function writtenWordsDisagree(totalInWords: string, numericTotal: number): boolean {
  const trimmed = totalInWords.trim();
  if (!trimmed) return false;
  const parsed = parseArabicTafqeet(trimmed);
  if (parsed === null) return false;
  return Math.abs(parsed - Math.floor(numericTotal)) > 1;
}

export interface MathReconciliation {
  mathStatus: ReceiptMathStatus;
  adjustment: number;
  rawItemsSum: number;
}

export function reconcileReceiptMath(
  rawItems: readonly { lineTotal: number }[],
  totals: { total: number; tax: number; serviceCharge: number; deliveryFee: number; discount: number },
): MathReconciliation {
  if (rawItems.length === 0) {
    return { mathStatus: "total_only", adjustment: 0, rawItemsSum: 0 };
  }
  const itemsSum = rawItems.reduce((acc, item) => acc.plus(item.lineTotal), new Decimal(0));
  const finalTotal = new Decimal(totals.total);
  const extras = new Decimal(totals.tax)
    .plus(totals.serviceCharge)
    .plus(totals.deliveryFee)
    .minus(totals.discount);
  const expected = itemsSum.plus(extras);

  const diffExpected = expected.minus(finalTotal).abs();
  const diffDirect = itemsSum.minus(finalTotal).abs();
  const roundingTolerance = Decimal.max(new Decimal("0.05"), finalTotal.mul("0.002").clamp(0, 1));

  if (diffDirect.lte("0.05") && extras.abs().gt("0.05")) {
    // Line item totals already include tax (e.g., VAT-inclusive receipts).
    return {
      mathStatus: "verified_tax_inclusive",
      adjustment: 0,
      rawItemsSum: round2(itemsSum),
    };
  }
  if (diffExpected.lte(roundingTolerance)) {
    return {
      mathStatus: "verified",
      adjustment: round2(finalTotal.minus(itemsSum)),
      rawItemsSum: round2(itemsSum),
    };
  }
  if (diffDirect.lte("0.05")) {
    return {
      mathStatus: "verified",
      adjustment: 0,
      rawItemsSum: round2(itemsSum),
    };
  }
  return {
    mathStatus: "mismatch",
    adjustment: round2(finalTotal.minus(itemsSum)),
    rawItemsSum: round2(itemsSum),
  };
}

function dominantSubForCategory(categoryId: string, items: readonly ReceiptLineItem[]): string {
  const subs = new Set(items.map((item) => item.purpose.sub));
  if (subs.size === 1) return items[0].purpose.sub;
  if (categoryId === "groceries") return "supermarket";
  if (categoryId === "dining") return "restaurant";
  // Pick the subcategory with the highest total raw spend in this category.
  const totalsBySub = new Map<string, number>();
  for (const item of items) {
    totalsBySub.set(item.purpose.sub, (totalsBySub.get(item.purpose.sub) ?? 0) + item.rawAmount);
  }
  let best = "other";
  let bestAmount = -1;
  for (const [subId, amount] of totalsBySub) {
    if (amount > bestAmount) {
      bestAmount = amount;
      best = subId;
    }
  }
  return best;
}

function buildCategoryGroups(
  items: readonly ReceiptLineItem[],
  merchant: string | null,
): ReceiptCategoryGroup[] {
  if (items.length === 0) return [];
  const buckets = new Map<string, ReceiptLineItem[]>();
  for (const item of items) {
    const key = item.purpose.category;
    const list = buckets.get(key) ?? [];
    list.push(item);
    buckets.set(key, list);
  }

  const groups: ReceiptCategoryGroup[] = [];
  for (const [categoryId, groupItems] of buckets) {
    const subId = dominantSubForCategory(categoryId, groupItems);
    const filing = storedFiling(categoryId, subId);
    const labels = purposeLabelsOf(categoryId, subId);
    const rawAmount = round2(groupItems.reduce((acc, i) => acc.plus(i.rawAmount), new Decimal(0)));
    const allocatedAmount = round2(groupItems.reduce((acc, i) => acc.plus(i.allocatedAmount), new Decimal(0)));
    const baseName = groupItems.length === 1 ? groupItems[0].name : labels.categoryAr;
    const description = merchant ? `${baseName} — ${merchant}` : baseName;
    groups.push({
      id: `grp:${categoryId}`,
      category: filing.category,
      subCategory: filing.subCategory,
      purpose: { category: categoryId, sub: subId },
      purposeLabels: labels,
      description: description.slice(0, 140),
      rawAmount,
      allocatedAmount,
      itemCount: groupItems.length,
      itemIds: groupItems.map((i) => i.id),
    });
  }
  return groups;
}

export interface VerifiedReceiptSuccess {
  ok: true;
  /** Top-level legacy-compatible summary fields for existing mobile/web/WhatsApp callers. */
  amount: number;
  description: string;
  category: string;
  subCategory: string;
  type: "income" | "expense" | "transfer" | "investment";
  direction?: "incoming" | "outgoing";
  purpose: { category: string; sub: string };
  purposeLabels: ReceiptPurposeLabels;
  merchant: string | null;
  confidence: number;
  requiresReview: boolean;
  receiptV2: ReceiptV2Payload;
}

export interface VerifiedReceiptFailure {
  ok: false;
  code: ReceiptFailureCode;
  message: string;
  currency?: string;
  originalAmount?: number;
}

export type VerifyReceiptResult = VerifiedReceiptSuccess | VerifiedReceiptFailure;

export function verifyReceiptReply(
  reply: ParsedReceiptModelReply,
  options: { today: string; receiptGroupId?: string },
): VerifyReceiptResult {
  if (reply.status === "not_receipt") {
    return {
      ok: false,
      code: "NOT_A_RECEIPT",
      message: "الصورة دي مش باين إنها فاتورة أو إيصال. صوّر الفاتورة أو سجّل العملية يدوياً.",
    };
  }

  // User decision: reject foreign-currency receipts cleanly instead of trying to convert them.
  if (reply.currency !== "EGP" && reply.currency !== "UNKNOWN") {
    return {
      ok: false,
      code: "FOREIGN_CURRENCY",
      currency: reply.currency,
      originalAmount: reply.total,
      message: foreignCurrencyMessage(reply.currency, reply.total),
    };
  }

  if (
    reply.status === "unreadable" ||
    !Number.isFinite(reply.total) ||
    reply.total < 0.01 ||
    reply.total > ExpenseInputLimits.amountMax
  ) {
    return {
      ok: false,
      code: "UNREADABLE",
      message: "الصورة مش واضحة كفاية عشان نقرا الإجمالي. جرّب تصوّرها في نور أحسن أو سجّلها يدوياً.",
    };
  }

  const finalTotal = round2(reply.total);
  const warnings: ReceiptWarning[] = [];

  if (reply.doubt !== "none") {
    warnings.push(reply.doubt);
  }
  if (reply.moreItems) {
    warnings.push("items_truncated");
  }
  if (reply.totalInWords && writtenWordsDisagree(reply.totalInWords, finalTotal)) {
    warnings.push("words_mismatch");
  }

  // Utility bills & payment slips are NEVER split into fee rows.
  const allowItems = reply.docType !== "utility_bill" && reply.docType !== "payment_slip";
  const effectiveRawItems = allowItems ? reply.items : [];

  const math = reconcileReceiptMath(effectiveRawItems, {
    total: finalTotal,
    tax: reply.tax,
    serviceCharge: reply.serviceCharge,
    deliveryFee: reply.deliveryFee,
    discount: reply.discount,
  });
  if (math.mathStatus === "mismatch") {
    warnings.push("math_mismatch");
  }

  // Tax, service and discount belong to the lines, so they are spread over them. A difference nothing on the receipt
  // explains is lines that are missing or misread: the lines that were read keep the price printed beside them.
  const reconciled = math.mathStatus !== "mismatch";
  const allocated = reconciled
    ? allocateAmounts(effectiveRawItems.map((i) => i.lineTotal), finalTotal)
    : effectiveRawItems.map((i) => round2(i.lineTotal));

  const items: ReceiptLineItem[] = effectiveRawItems.map((item, idx) => {
    const purpose = resolvePurpose(item.category, item.sub, reply.kind);
    const filing = storedFiling(purpose.category, purpose.sub);
    return {
      id: `i${idx + 1}`,
      name: item.name,
      ...(item.quantity !== undefined ? { quantity: item.quantity } : {}),
      rawAmount: round2(item.lineTotal),
      allocatedAmount: allocated[idx] ?? round2(item.lineTotal),
      category: filing.category,
      subCategory: filing.subCategory,
      purpose,
      purposeLabels: purposeLabelsOf(purpose.category, purpose.sub),
    };
  });

  const merchant = reply.merchant || null;
  const readGroups = buildCategoryGroups(items, merchant);

  // Determine overall receipt purpose.
  let overallPurpose = resolvePurpose(reply.category, reply.sub, reply.kind);
  if (readGroups.length === 1 && overallPurpose.category === "misc") {
    overallPurpose = readGroups[0].purpose;
  } else if (readGroups.length > 1 && reply.docType === "retail" && overallPurpose.category === "misc") {
    overallPurpose = { category: "groceries", sub: "supermarket" };
  }

  const overallFiling = storedFiling(overallPurpose.category, overallPurpose.sub);
  const overallLabels = purposeLabelsOf(overallPurpose.category, overallPurpose.sub);

  // What was paid beyond the lines that were read is a line of its own, under the receipt's own purpose.
  const rest = reconciled ? 0 : math.adjustment;
  const categoryGroups = [...readGroups];
  if (rest > 0) {
    const line: ReceiptLineItem = {
      id: RECEIPT_REST_ID,
      name: "باقي الفاتورة",
      rawAmount: rest,
      allocatedAmount: rest,
      category: overallFiling.category,
      subCategory: overallFiling.subCategory,
      purpose: overallPurpose,
      purposeLabels: overallLabels,
    };
    items.push(line);
    categoryGroups.push({
      id: `grp:${RECEIPT_REST_ID}`,
      category: line.category,
      subCategory: line.subCategory,
      purpose: line.purpose,
      purposeLabels: line.purposeLabels,
      description: merchant ? `${line.name} — ${merchant}`.slice(0, 140) : line.name,
      rawAmount: rest,
      allocatedAmount: rest,
      itemCount: 1,
      itemIds: [line.id],
    });
  }

  // Mode selection (per approved UX design):
  // - Lines that do not add up to the total -> the total, with a split offered only when the lines fit inside it
  // - Utility bills, payment slips, 0-1 items -> ["single"]
  // - Multi-item same main category (restaurant, cosmetics, produce) -> recommended "single", toggle "itemized"
  // - Multi-item across 2+ main categories (supermarket/mixed) -> recommended "by_category", toggle "single" | "itemized"
  let availableModes: ReceiptMode[];
  let recommendedMode: ReceiptMode;
  if (items.length <= 1) {
    availableModes = ["single"];
    recommendedMode = "single";
  } else if (!reconciled) {
    availableModes = rest > 0 ? ["single", "by_category", "itemized"] : ["single"];
    recommendedMode = "single";
  } else if (categoryGroups.length >= 2) {
    availableModes = ["by_category", "single", "itemized"];
    recommendedMode = "by_category";
  } else {
    availableModes = ["single", "itemized"];
    recommendedMode = "single";
  }

  // Date evaluation: never fail a receipt for an old/ambiguous date; suggest recent dates and flag old ones.
  let receiptDate: string | null = null;
  let dateSuggested: string | null = null;
  let dateOld = false;
  if (reply.date) {
    const todayMs = Date.parse(`${options.today}T12:00:00Z`);
    const parsedMs = Date.parse(`${reply.date}T12:00:00Z`);
    if (Number.isFinite(todayMs) && Number.isFinite(parsedMs) && parsedMs <= todayMs + DAY_MS) {
      receiptDate = reply.date;
      const daysAgo = Math.round((todayMs - parsedMs) / DAY_MS);
      if (daysAgo <= RECENT_RECEIPT_MAX_DAYS) {
        dateSuggested = reply.date;
      } else {
        dateOld = true;
        warnings.push("old_date");
      }
    }
  }

  const flow = reply.kind === "income" || reply.kind === "refund" ? "in" : "out";
  const movementKind =
    reply.kind === "income"
      ? "income"
      : reply.kind === "refund"
        ? "refund"
        : reply.kind === "transfer"
          ? "own_transfer"
          : "spending";
  const rowShape = storedType(movementKind, flow);

  const description =
    reply.description ||
    (merchant ? `${overallLabels.categoryAr} — ${merchant}` : overallLabels.categoryAr);

  const totals: ReceiptTotals = {
    subtotal: reply.subtotal > 0 ? round2(reply.subtotal) : items.length > 0 ? math.rawItemsSum : null,
    tax: round2(reply.tax),
    serviceCharge: round2(reply.serviceCharge),
    deliveryFee: round2(reply.deliveryFee),
    discount: round2(reply.discount),
    adjustment: reconciled ? math.adjustment : 0,
    finalTotal,
  };

  const currencyConfidence = reply.currency === "EGP" && reply.currencySource === "explicit"
    ? "explicit"
    : "assumed_egp";

  // Clean single-category Egyptian receipt with verified math and no material doubt can auto-save (for WhatsApp);
  // Flutter always opens ReceiptReviewSheet before saving.
  const hasSeriousWarning = warnings.some(
    (w) => w !== "old_date" && w !== "items_truncated",
  );
  const canAutoSave =
    recommendedMode === "single" &&
    !hasSeriousWarning &&
    (math.mathStatus === "verified" || math.mathStatus === "verified_tax_inclusive" || math.mathStatus === "total_only");

  const confidence = hasSeriousWarning
    ? 65
    : math.mathStatus === "verified" || math.mathStatus === "verified_tax_inclusive"
      ? 96
      : 88;

  const receiptV2: ReceiptV2Payload = {
    version: 2,
    receiptGroupId: options.receiptGroupId ?? randomUUID(),
    docType: reply.docType,
    merchant,
    description,
    receiptDate,
    dateSuggested,
    dateOld,
    currency: "EGP",
    currencyConfidence,
    paymentMethod: reply.paymentMethod || null,
    totals,
    mathStatus: math.mathStatus,
    warnings: [...new Set(warnings)],
    recommendedMode,
    availableModes,
    items,
    categoryGroups,
  };

  return {
    ok: true,
    amount: finalTotal,
    description,
    category: overallFiling.category,
    subCategory: overallFiling.subCategory,
    type: rowShape.type,
    ...(rowShape.direction ? { direction: rowShape.direction } : {}),
    purpose: overallPurpose,
    purposeLabels: overallLabels,
    merchant,
    confidence,
    requiresReview: !canAutoSave,
    receiptV2,
  };
}
