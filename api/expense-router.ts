import { MOVEMENT_KINDS, movementOf, type MovementKind } from "../contracts/ledger-movement";
import { receiptMetaSchema } from "../contracts/receipts";
import { TAXONOMY, TAXONOMY_VERSION } from "../contracts/taxonomy";
import { economicKindSql, spendingRowSql, ledgerBucketSql, ledgerDateRange } from "./services/ledger-semantics";
import { LOAN_CATEGORY, LOAN_SUBCATEGORY } from "./services/debt-ledger";
import { beforeCursor, encodeExpenseCursor, ledgerBundle, ledgerEntryWithPurpose, linkedLedgerFee, parseExpenseCursor, selectLedgerBundles, standaloneLedgerRowSql } from "./services/ledger-bundles";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, authedProcedure } from "./middleware";
import { db, getDb } from "./queries/connection";
import {
  expenses,
  installmentPlans,
  expenseCategories,
  classificationLogs,
  pendingClarifications,
  userContacts,
  userBusinesses,
  businessCategories as bizCategoriesTable,
  expenseDailyRollups,
  scheduledCashflows,
  cashflowSettlements,
} from "../db/schema";
import { assertAiConsent } from "./lib/ai-consent";
import { getSystemSettings } from "./lib/settings-cache";
import { parseNameAndRelationship } from "./lib/relationship-normalizer";
import { eq, and, or, like, gte, lte, asc, desc, sql, lt, inArray, isNull } from "drizzle-orm";
import Decimal from "decimal.js";
import { ExpenseInputLimits } from "../contracts/constants";
import { recordCorrection } from "./lib/correction-rules";
import { cacheGet, executeSlidingWindowRateLimit, withCache } from "./lib/redis-client";
import { CacheKeys } from "./lib/cache-keys";
import { toDayString, yearMonths } from "./services/expense-rollups";
import { businessDateKey, businessRangeEnd, parseBusinessInstant, resolveRecordedAt } from "./lib/app-time";
import { installmentProgress, installmentProgressFromLinked, installmentProgressFromRecorded } from "./services/installments";
import { storedFiling } from "./lib/understanding/bridge";
import { normalizeV2 } from "./lib/normalizer-v2";
import { expandArabicSearchVariants } from "./lib/unified-normalizer";
import { SEASON_IDS, SEASON_LABELS, latestSeasonRange, seasonRange, type SeasonRange } from "./lib/seasons";
import { assertEntityOwnership } from "./lib/ownership-guard";
import { DISCRETIONARY_CATEGORIES } from "../contracts/categories";
import { CATEGORIES, normalizeCategoryName, normalizeSubCategoryName } from "./lib/category-registry";
import { calculateSpendingBehavior } from "./lib/spending-behavior";
import { createLogger } from "./lib/log";
import {
  afterLedgerWrite,
  bumpStreakInTx,
  createLedgerEntry,
  deleteLedgerEntry,
  insertLedgerEntriesInTx,
  lockLedgerOwner,
  ledgerEntriesByRequestId,
  updateLedgerEntry,
  type LedgerRow,
  type LedgerTx,
} from "./services/ledger-writer";
import { changesReading, noteAutoSavedChange } from "./services/recording/auto-save-watch";
import { isPlainAgreement } from "./services/recording/agreement";
import { loadReadingLogItems } from "./services/recording/reading-log";
import { readSentence } from "./services/recording/read-sentence";
import { recordingKey, recordingPayloadDigest } from "./services/recording/admission";
import { needsRecordingRestatement } from "./lib/understanding/policy";
import { labelsFromColumns, matchLogItem, movementKindFor, readingItemFor, storedReadingItemId, readingOf, savedAsRead, savedPurposeLabels, withReadingMetadata } from "./services/recording/saved-reading";
import type { PurposeLabels } from "./services/recording/types";

const reviewLog = createLogger("expense-review");
const readingLog = createLogger("expense-reading");

async function loadBusinessCategoriesForUser(
  userId: number,
  userType: string,
): Promise<
  | Array<{
      id: number;
      name: string;
      nameAr: string;
      type: string;
      keywords: string[];
      matchExamples: string[];
    }>
  | undefined
> {
  try {
    const biz = await db
      .select({ id: userBusinesses.id })
      .from(userBusinesses)
      .where(
        and(
          eq(userBusinesses.userId, userId),
          eq(userBusinesses.userType, userType),
          eq(userBusinesses.isActive, true),
        ),
      )
      .limit(1);

    if (biz.length === 0) return undefined;

    const cats = await db
      .select()
      .from(bizCategoriesTable)
      .where(
        and(
          eq(bizCategoriesTable.businessId, biz[0].id),
          eq(bizCategoriesTable.isActive, true),
        ),
      );

    return cats.map((c) => ({
      id: c.id,
      name: c.name,
      nameAr: c.nameAr,
      type: c.type,
      keywords: Array.isArray(c.keywords) ? (c.keywords as string[]) : [],
      matchExamples: Array.isArray(c.matchExamples)
        ? (c.matchExamples as string[])
        : [],
    }));
  } catch {
    return undefined;
  }
}

const transactionTypeSchema = z.enum([
  "income",
  "expense",
  "transfer",
  "investment",
]);

const expenseRawText = z.string().min(1).max(ExpenseInputLimits.rawTextMax);
const expenseCategory = z.string().min(1).max(ExpenseInputLimits.categoryMax);
const expenseAmount = z.number().positive().max(ExpenseInputLimits.amountMax);

/** The most items one month's statistics load: far above a real month, a guard against abuse. */
const MONTH_ITEMS_BOUND = 5000;

const PERSON_EXPENSE_CATEGORIES = new Set([
  "العائلة",
  "أصدقاء",
  "موظفين",
  "أخرى",
]);

type ExpenseReferenceInput = {
  category: string;
  subCategory?: string;
  contactId?: number;
  classificationLogId?: number;
  /** The person the sentence named, when the category is the purpose ("مصاريف مدرسة ابني"). */
  personName?: string;
  personRelationship?: string;
};

type ExpenseReferenceResult = {
  contactId: number | null;
  classificationLogId: number | null;
  newlyAddedContact: {
    isNew: boolean;
    name: string;
    totalContacts: number;
  } | null;
};

/**
 * Marks a clarification resolved inside the transaction that saves its items, only when it
 * was still pending. Two answers to one question used to save its items twice.
 */
async function claimClarification(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], id: number, userId: number, userType: string, previous?: { originalText: string; question: string }): Promise<void> {
  const [result] = await tx
    .update(pendingClarifications)
    .set({ status: "resolved" })
    .where(
      and(
        eq(pendingClarifications.id, id),
        eq(pendingClarifications.userId, userId),
        eq(pendingClarifications.userType, userType),
        eq(pendingClarifications.status, "pending"),
        previous && eq(pendingClarifications.originalText, previous.originalText),
        previous && eq(pendingClarifications.question, previous.question),
      ),
    );
  if (Number((result as { affectedRows?: number })?.affectedRows ?? 0) !== 1) {
    throw new TRPCError({ code: "CONFLICT", message: "السؤال ده اتجاوب قبل كده" });
  }
}

/** An item a clarification saves, as the pipeline or the stored question left it. */
type ClarifiedItem = {
  amount: number;
  category: string;
  subCategory?: string | null;
  type: string;
  description?: string;
  date?: string;
  direction?: "incoming" | "outgoing";
  businessId?: number | null;
  person_mentioned?: string;
  person_relationship?: string;
  /** What the understanding engine read, on items it produced. */
  reading?: unknown;
  reviewReasons?: string[];
  readingItemId?: string;
};

export type SavedEntry = {
  id: number;
  amount: number;
  category: string;
  subCategory: string | null;
  type: string;
  direction: "incoming" | "outgoing" | null;
  purposeLabels?: PurposeLabels;
};

/**
 * The date an answered item is saved on: the one the sentence named ("امبارح"), else the day
 * the question was asked, never the day it was answered.
 */
export function clarifiedItemDate(item: { date?: string }, askedAt: Date | null | undefined): Date {
  const named = item.date ? new Date(item.date) : null;
  if (named && !isNaN(named.getTime())) return named;
  return askedAt && !isNaN(new Date(askedAt).getTime()) ? new Date(askedAt) : new Date();
}

/** When the entry was made on the phone, as its reading or question keeps it (`readSentence`), else when the row was written. */
function madeAtOf(stored: Record<string, unknown> | null | undefined, writtenAt: Date | null): Date | null {
  const recorded = typeof stored?.recordedAt === "string" ? new Date(stored.recordedAt) : null;
  return recorded && !isNaN(recorded.getTime()) ? recorded : writtenAt;
}

/**
 * Saves the items of an answered clarification the way `expense.create` saves one: its date
 * and source, the rollup delta, the contact's count and the streak, all in the caller's
 * transaction (`api/services/ledger-writer.ts`). Returns what was saved so the app can show it
 * and offer undo.
 */
export async function saveClarifiedItems(
  tx: LedgerTx,
  items: ClarifiedItem[],
  options: {
    userId: number;
    userType: string;
    rawText: string;
    source: string;
    askedAt: Date | null | undefined;
    classificationLogId?: number;
    /**
     * The items were read by the understanding engine in this request (never sent by a client): each one is saved
     * with its reading's ledger kind, wallet and purpose.
     */
    fromReading?: boolean;
  },
): Promise<SavedEntry[]> {
  const owner = { userId: options.userId, userType: options.userType };
  if (options.fromReading && items.some(item =>
    needsRecordingRestatement([...(item.reviewReasons ?? []), ...(readingOf(item.reading)?.flags ?? [])]),
  )) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "التسجيل محتاج كلام جديد أوضح. اكتب العملية كاملة بالمبلغ." });
  }
  const saved: SavedEntry[] = [];
  for (const item of items) {
    const references = await resolveExpenseReferences(
      { category: item.category, subCategory: item.subCategory ?? undefined, classificationLogId: options.classificationLogId,
        personName: item.person_mentioned, personRelationship: item.person_relationship },
      options.userId,
      options.userType,
    );
    const reading = options.fromReading ? readingOf(item.reading) : null;
    const fromReading: ReadingEnrichment = reading
      ? {
        movementKind: movementKindFor(reading, item.type),
        parsedMetadata: withReadingMetadata(undefined, reading, items.length > 1 ? item.readingItemId : undefined),
        ...(reading.walletId ? { walletId: reading.walletId } : {}),
      }
      : {};
    const [id] = await insertLedgerEntriesInTx(tx, owner, [
      {
        type: item.type,
        amount: item.amount,
        direction: item.direction,
        category: item.category,
        subCategory: item.subCategory,
        description: item.description || options.rawText,
        rawText: options.rawText,
        source: options.source,
        date: clarifiedItemDate(item, options.askedAt),
        contactId: references.contactId,
        classificationLogId: references.classificationLogId,
        matchCommitments: true,
        businessId: item.businessId,
        ...fromReading,
      },
    ]);
    const purposeLabels = savedPurposeLabels({ ...item, parsedMetadata: fromReading.parsedMetadata });
    saved.push({
      id,
      amount: Math.abs(item.amount),
      category: item.category,
      subCategory: item.subCategory ?? null,
      type: item.type,
      direction: item.direction ?? null,
      ...(purposeLabels ? { purposeLabels } : {}),
    });
  }
  if (saved.length > 0) await bumpStreakInTx(tx, owner);
  return saved;
}

/** Adds the people an answered item named (with or without a relationship) to the user's contacts. */
async function addMentionedContacts(
  items: ClarifiedItem[],
  userId: number,
  userType: string,
): Promise<{ isNew: boolean; name: string; totalContacts: number } | null> {
  let added: { isNew: boolean; name: string; totalContacts: number } | null = null;
  const { addDynamicContact } = await import("./services/user-profile-service");
  for (const item of items) {
    const name = item.person_mentioned?.trim();
    const relationship = item.person_relationship?.trim();
    if (!name || name === "عام" || name === "شخص") continue;
    const result = await addDynamicContact(userId, userType, name, relationship || undefined);
    if (result?.isNew) added = result;
  }
  return added;
}

/**
 * What the user changed on the review card before saving, compared with what the parser
 * proposed. A multi-item sentence teaches only from the matched item's own clause.
 */
export function reviewCorrection(
  parsed: unknown,
  saved: { category: string; subCategory?: string | null; type: string; amount: number; readingItemId?: string },
): { previousCategory: string; previousSubCategory: string | null; clause?: string } | null {
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const proposed = matchLogItem(parsed, saved);
  if (parsed.length > 1 && (typeof proposed?.clause !== "string" || !proposed.clause.trim())) return null;
  if (!proposed?.category || (proposed.category === saved.category && (proposed.subCategory || "عام") === (saved.subCategory || "عام"))) return null;
  return {
    previousCategory: proposed.category,
    previousSubCategory: proposed.subCategory ?? null,
    ...(parsed.length > 1 ? { clause: String(proposed.clause) } : {}),
  };
}

type ReviewedSave = {
  category: string;
  subCategory?: string | null;
  type: string;
  amount: number;
  readingItemId?: string;
  purpose?: { category: string; sub: string } | null;
};

/**
 * What a review-card save is filed under. A chosen purpose is stored by its filing (`selectPurpose`),
 * whatever display names the client sent with it (the apps send the catalog's names), so the
 * correction is compared and learned in the same stored names the reading proposed.
 */
export function reviewedFiling<T extends ReviewedSave>(saved: T): T {
  if (!saved.purpose) return saved;
  const filing = storedFiling(saved.purpose.category, saved.purpose.sub);
  return { ...saved, category: filing.category, subCategory: filing.subCategory };
}

/**
 * Records a category the user changed on the review card as their correction, and marks
 * the parse corrected, so the same sentence is filed their way next time. Never throws.
 */
async function learnFromReview(
  userId: number,
  userType: string,
  logId: number | null | undefined,
  input: ReviewedSave,
): Promise<void> {
  if (!logId) return;
  const saved = reviewedFiling(input);
  try {
    const [log] = await getDb()
      .select({ id: classificationLogs.id, originalText: classificationLogs.originalText, finalResult: classificationLogs.finalResult })
      .from(classificationLogs)
      .where(and(eq(classificationLogs.id, logId), eq(classificationLogs.userId, userId), eq(classificationLogs.userType, userType)))
      .limit(1);
    const change = log ? reviewCorrection(log.finalResult, saved) : null;
    const learnedFrom = change?.clause ?? log?.originalText;
    if (!log || !change || !learnedFrom) return;
    await getDb()
      .update(classificationLogs)
      .set({
        wasCorrected: true,
        correction: {
          ...change,
          correctedCategory: saved.category,
          correctedSubCategory: saved.subCategory ?? null,
          correctedAt: new Date().toISOString(),
          on: "review",
        },
      })
      .where(and(eq(classificationLogs.id, log.id), eq(classificationLogs.userId, userId), eq(classificationLogs.userType, userType)));
    await recordCorrection({
      userId,
      userType,
      originalText: learnedFrom,
      category: saved.category,
      subCategory: saved.subCategory,
      type: saved.type,
      amount: saved.amount,
      sourceLogId: log.id,
      ...(saved.purpose ? { purpose: { ...saved.purpose, version: TAXONOMY_VERSION } } : {}),
    });
  } catch (error) {
    reviewLog.warn({ err: error, event: "review.learn_failed", userId }, "Learning from the review card failed");
  }
}

/**
 * The person a saved item names, to link to a contact. It is either the category
 * ("اديت ماما 1000" → العائلة/ماما والدتك) or, when the category is the purpose, named
 * beside it ("سلفت أحمد 680" → دين/سلفة, أحمد; "مصاريف مدرسة ابني" → تعليم, ابني).
 */
export function namedPersonOf(
  item: Pick<ExpenseReferenceInput, "category" | "subCategory" | "personName" | "personRelationship">,
): { name: string; relationship?: string } | null {
  if (PERSON_EXPENSE_CATEGORIES.has(item.category) && item.subCategory && item.subCategory !== "عام") {
    return parseNameAndRelationship(item.subCategory, item.category);
  }
  const name = item.personName?.trim();
  const relationship = item.personRelationship?.trim();
  if (!name || name === "عام" || name === "شخص") return null;
  return relationship ? { name, relationship } : { name };
}

async function resolveBatchExpenseReferences(
  items: ExpenseReferenceInput[],
  userId: number,
  userType: string,
): Promise<ExpenseReferenceResult[]> {
  if (items.length === 0) return [];
  const database = getDb();

  // 1. Batched Contact Validation
  const explicitContactIds = [
    ...new Set(
      items
        .map((item) => item.contactId)
        .filter((id): id is number => typeof id === "number" && id > 0),
    ),
  ];

  const validContactIds = new Set<number>();
  if (explicitContactIds.length > 0) {
    const foundContacts = await database
      .select({ id: userContacts.id })
      .from(userContacts)
      .where(
        and(
          inArray(userContacts.id, explicitContactIds),
          eq(userContacts.userId, userId),
          eq(userContacts.userType, userType),
        ),
      );
    for (const c of foundContacts) {
      validContactIds.add(c.id);
    }
    for (const requestedId of explicitContactIds) {
      if (!validContactIds.has(requestedId)) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "الشخص المختار غير موجود",
        });
      }
    }
  }

  // 2. Batched Classification Log Validation
  const explicitLogIds = [
    ...new Set(
      items
        .map((item) => item.classificationLogId)
        .filter((id): id is number => typeof id === "number" && id > 0),
    ),
  ];

  const validLogIds = new Set<number>();
  if (explicitLogIds.length > 0) {
    const foundLogs = await database
      .select({ id: classificationLogs.id })
      .from(classificationLogs)
      .where(
        and(
          inArray(classificationLogs.id, explicitLogIds),
          eq(classificationLogs.userId, userId),
          eq(classificationLogs.userType, userType),
        ),
      );
    for (const l of foundLogs) {
      validLogIds.add(l.id);
    }
    for (const requestedId of explicitLogIds) {
      if (!validLogIds.has(requestedId)) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "سجل التحليل غير موجود",
        });
      }
    }
  }

  // 3. Dynamic Contact Resolution (memoized per batch to avoid redundant insertions)
  const dynamicContactCache = new Map<
    string,
    {
      contactId: number | null;
      newlyAddedContact: ExpenseReferenceResult["newlyAddedContact"];
    }
  >();

  const results: ExpenseReferenceResult[] = [];

  for (const item of items) {
    let contactId = item.contactId || null;
    let newlyAddedContact: ExpenseReferenceResult["newlyAddedContact"] = null;

    const namedPerson = namedPersonOf(item);

    if (contactId) {
      contactId = item.contactId!;
    } else if (namedPerson) {
      const { name, relationship } = namedPerson;
      if (name && name !== "عام" && name !== "شخص") {
        const cacheKey = `${name}:::${relationship || ""}`;
        if (dynamicContactCache.has(cacheKey)) {
          const cached = dynamicContactCache.get(cacheKey)!;
          contactId = cached.contactId;
          newlyAddedContact = cached.newlyAddedContact;
        } else {
          const { addDynamicContact } = await import(
            "./services/user-profile-service"
          );
          const result = await addDynamicContact(
            userId,
            userType,
            name,
            relationship,
          );
          contactId = result?.contactId || null;
          if (result?.isNew) {
            newlyAddedContact = result;
          }
          dynamicContactCache.set(cacheKey, { contactId, newlyAddedContact });
        }
      }
    }

    const classificationLogId = item.classificationLogId || null;
    results.push({
      contactId,
      classificationLogId,
      newlyAddedContact,
    });
  }

  return results;
}

async function resolveExpenseReferences(
  input: ExpenseReferenceInput,
  userId: number,
  userType: string,
): Promise<ExpenseReferenceResult>;
async function resolveExpenseReferences(
  inputs: ExpenseReferenceInput[],
  userId: number,
  userType: string,
): Promise<ExpenseReferenceResult[]>;
async function resolveExpenseReferences(
  inputOrInputs: ExpenseReferenceInput | ExpenseReferenceInput[],
  userId: number,
  userType: string,
): Promise<ExpenseReferenceResult | ExpenseReferenceResult[]> {
  if (Array.isArray(inputOrInputs)) {
    return await resolveBatchExpenseReferences(inputOrInputs, userId, userType);
  }
  const [res] = await resolveBatchExpenseReferences(
    [inputOrInputs],
    userId,
    userType,
  );
  return res;
}

function isValidDate(value: unknown): value is Date {
  return value instanceof Date && !isNaN(value.getTime());
}

function safeDate(value: unknown, fallback: Date): Date {
  const date = value instanceof Date ? new Date(value) : new Date(value as any);
  return isValidDate(date) ? date : new Date(fallback);
}

function safeDateString(value: unknown, fallback = ""): string {
  const date = value instanceof Date ? value : new Date(value as any);
  return isValidDate(date) ? date.toISOString().split("T")[0] : fallback;
}

/**
 * The days a period's daily average divides by: from the period's start, or the user's first entry when that is
 * later, to today or the period's end. It used to count from the first entry ever, capped at 30, so an established
 * account divided the first days' spending by 30 and saw a fraction of what it spends a day.
 */
export function dailyAverageDays(periodStart: Date, periodEnd: Date, firstEntry: Date, now: Date): number {
  if (!isValidDate(periodStart) || !isValidDate(periodEnd)) return 1;
  const from = isValidDate(firstEntry) && firstEntry > periodStart ? firstEntry : periodStart;
  // The period's end is the first instant after it; today counts as a day already begun.
  const last = periodEnd > now ? now : new Date(periodEnd.getTime() - 1);
  // Cairo calendar days, not 24-hour blocks: a month with a clock change is not a day longer or shorter.
  const dayNumber = (value: Date) => Date.parse(`${businessDateKey(value)}T00:00:00Z`) / 86_400_000;
  const days = dayNumber(last) - dayNumber(from) + 1;
  return Number.isFinite(days) && days > 0 ? days : 1;
}

const CAIRO_HOUR_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "Africa/Cairo",
  hour: "numeric",
  hourCycle: "h23",
});

function getCairoHour(d: Date): number {
  const parts = CAIRO_HOUR_FORMATTER.formatToParts(d);
  const hourPart = parts.find((p) => p.type === "hour");
  return hourPart ? parseInt(hourPart.value, 10) % 24 : d.getUTCHours();
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildArabicNameRegex(name: string): RegExp {
  const escaped = escapeRegex(name);
  const looseName = escaped
    .replace(/[\u0627\u0623\u0625\u0622]/g, "[\u0627\u0623\u0625\u0622]")
    .replace(/[\u064A\u0649]/g, "[\u064A\u0649]")
    .replace(/[\u0647\u0629]/g, "[\u0647\u0629]");
  return new RegExp(`(?:^|\\s)(${looseName})(?:\\s|$)`);
}

function enrichTextWithNameRelation(
  text: string,
  name: string,
  relation: string,
): string {
  const nameRegex = buildArabicNameRegex(name);
  if (nameRegex.test(text)) {
    return text.replace(nameRegex, (match, p1) =>
      match.replace(p1, `${p1} (${relation})`),
    );
  }
  const looseRegex = new RegExp(
    `(${escapeRegex(name)
      .replace(/[\u0627\u0623\u0625\u0622]/g, "[\u0627\u0623\u0625\u0622]")
      .replace(/[\u064A\u0649]/g, "[\u064A\u0649]")
      .replace(/[\u0647\u0629]/g, "[\u0647\u0629]")})`,
  );
  if (looseRegex.test(text)) {
    return text.replace(looseRegex, (match, p1) =>
      match.replace(p1, `${p1} (${relation})`),
    );
  }
  return `${text} (${name} ${relation})`;
}

const statsCategoryDisplayNames: Record<string, string> = {
  food: "أكل وشرب",
  transport: "مواصلات",
  shopping: "تسوق",
  health: "صحة",
  bills: "فواتير",
  income: "دخل",
  saving: "ادخار",
  uncategorized: "غير مصنف",
};

function normalizeStatsCategory(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "غير مصنف";
  return statsCategoryDisplayNames[raw.toLowerCase()] ?? raw;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SEARCH_DEFAULT_DAYS = 180;
const SEARCH_MAX_SPAN_DAYS = 366;
const SEARCH_PAGE = 20;

/**
 * One ledger of the owner: a business, or (null) the personal one; nothing when both are asked for. The personal side is
 * written with `COALESCE` for the reason `standaloneLedgerRowSql` gives: MySQL stays on the clustered key.
 */
function ledgerScope(businessId: number | null | undefined) {
  if (businessId === undefined) return [];
  return [businessId === null ? sql`COALESCE(${expenses.businessId}, 0) = 0` : eq(expenses.businessId, businessId)];
}

function assertValidSearchDate(raw: string, parsed: Date): Date {
  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (dayMatch) {
    const y = Number(dayMatch[1]);
    const m = Number(dayMatch[2]);
    const d = Number(dayMatch[3]);
    const check = new Date(Date.UTC(y, m - 1, d));
    if (
      m < 1 ||
      m > 12 ||
      d < 1 ||
      check.getUTCFullYear() !== y ||
      check.getUTCMonth() !== m - 1 ||
      check.getUTCDate() !== d
    ) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "التاريخ غير صحيح" });
    }
  }
  if (Number.isNaN(parsed.getTime())) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "التاريخ غير صحيح" });
  }
  return parsed;
}

/** Bounds a search to at most one year (defaulting to the latest 180 days) so no search scans a whole history. */
export function resolveSearchDateWindow(
  startDate?: string,
  endDate?: string,
  now = new Date(),
): { start: Date; endExclusive?: Date } {
  if (!startDate && !endDate) {
    return { start: new Date(now.getTime() - SEARCH_DEFAULT_DAYS * DAY_MS) };
  }
  if (endDate && !startDate) {
    const endExclusive = assertValidSearchDate(endDate, businessRangeEnd(endDate));
    return {
      start: new Date(endExclusive.getTime() - SEARCH_DEFAULT_DAYS * DAY_MS),
      endExclusive,
    };
  }
  if (startDate && !endDate) {
    const start = assertValidSearchDate(startDate, parseBusinessInstant(startDate));
    return {
      start,
      endExclusive: new Date(start.getTime() + SEARCH_MAX_SPAN_DAYS * DAY_MS),
    };
  }
  const endExclusive = assertValidSearchDate(endDate!, businessRangeEnd(endDate!));
  const parsedStart = assertValidSearchDate(startDate!, parseBusinessInstant(startDate!));
  const earliestAllowed = new Date(endExclusive.getTime() - SEARCH_MAX_SPAN_DAYS * DAY_MS);
  return {
    start: parsedStart < earliestAllowed ? earliestAllowed : parsedStart,
    endExclusive,
  };
}

const statsPurposeColumns = {
  purposeCategoryId: expenses.purposeCategoryId,
  purposeSubId: expenses.purposeSubId,
  purposeVersion: expenses.purposeVersion,
};
const statsCategoryColumns = { category: expenses.category, subCategory: expenses.subCategory, ...statsPurposeColumns };
const statsCategoryGroup = Object.values(statsCategoryColumns);
const confirmedExpense = sql`(${expenses.status} IS NULL OR ${expenses.status} = 'confirmed')`;

const spendingCategorySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("purpose"), id: z.string().max(64) }),
  z.object({ kind: z.literal("legacy"), name: z.string().max(ExpenseInputLimits.categoryMax) }),
]);

function spendingCategoryFilter(category: z.infer<typeof spendingCategorySchema>) {
  const purposeMatches = (id: string, subs: readonly { id: string }[]) =>
    and(eq(expenses.purposeCategoryId, id), inArray(expenses.purposeSubId, subs.map(sub => sub.id)));
  if (category.kind === "purpose") {
    const purpose = TAXONOMY.find(item => item.id === category.id);
    return purpose ? and(eq(expenses.purposeVersion, TAXONOMY_VERSION), purposeMatches(purpose.id, purpose.subs)) : sql`FALSE`;
  }
  const knownPurpose = and(
    eq(expenses.purposeVersion, TAXONOMY_VERSION),
    or(...TAXONOMY.map(purpose => purposeMatches(purpose.id, purpose.subs))),
  );
  return and(eq(expenses.category, category.name), sql`NOT COALESCE(${knownPurpose}, 0)`);
}

type SpendingGroupRow = {
  category: string;
  subCategory: string | null;
  purposeCategoryId: string | null;
  purposeSubId: string | null;
  purposeVersion: string | null;
  totalAmount: string;
  count?: number;
};

function spendingPurposeBreakdown(rows: SpendingGroupRow[], previousRows: SpendingGroupRow[]) {
  function group(period: SpendingGroupRow[]) {
    const result = new Map<string, {
      name: string;
      category: z.infer<typeof spendingCategorySchema>;
      value: number;
      count: number;
      children: Map<string, { id?: string; name: string; value: number; count: number }>;
    }>();
    for (const row of period) {
      const labels = labelsFromColumns(row);
      const category = labels
        ? { kind: "purpose" as const, id: row.purposeCategoryId! }
        : { kind: "legacy" as const, name: row.category };
      const key = labels ? `purpose:${row.purposeCategoryId}` : `legacy:${row.category}`;
      const entry = result.get(key) ?? {
        name: labels?.categoryAr ?? normalizeStatsCategory(row.category), category, value: 0, count: 0,
        children: new Map(),
      };
      const value = Number(row.totalAmount || 0);
      const count = Number(row.count || 0);
      entry.value += value;
      entry.count += count;
      result.set(key, entry);
      const childName = labels?.subAr ?? row.subCategory;
      if (!childName || (!labels && childName === "عام")) continue;
      const childKey = labels ? row.purposeSubId! : childName;
      const child = entry.children.get(childKey) ?? { ...(labels ? { id: childKey } : {}), name: childName, value: 0, count: 0 };
      child.value += value;
      child.count += count;
      entry.children.set(childKey, child);
    }
    return result;
  }
  const previous = group(previousRows);
  return [...group(rows)].map(([key, entry]) => ({
    ...entry,
    previous: previous.get(key)?.value ?? 0,
    children: [...entry.children].map(([childKey, child]) => ({
      ...child, previous: previous.get(key)?.children.get(childKey)?.value ?? 0,
    })).sort((a, b) => b.value - a.value),
  })).sort((a, b) => b.value - a.value);
}

/**
 * How long a month's or a year's figures may be served from Redis. Every write bumps the
 * user's generation, so a hit is normally current; but a bump lost to a Redis error would
 * leave the figures wrong for the whole TTL. A period that can still change (it holds
 * today, or the salary cycle that spills into it) is kept five minutes; a closed one a day.
 */
function ledgerCacheTtl(period: { month?: string; year?: string }): number {
  const today = businessDateKey();
  const thisMonth = today.slice(0, 7);
  const [y, m] = thisMonth.split("-").map(Number);
  const lastMonth = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, "0")}`;
  const open = period.month
    ? period.month >= lastMonth
    : period.year
      ? period.year >= today.slice(0, 4)
      : true;
  return open ? 5 * 60 : 60 * 60 * 24;
}

/** Links what was just saved to the commitment it pays, when certain (docs/decisions/0051-commitments-ecosystem.md). */
export async function commitmentLinksFor(owner: { userId: number; userType: string }, ids: Array<number | undefined>) {
  const { matchSavedExpenses } = await import("./services/coach/commitments");
  return matchSavedExpenses(owner, ids.filter((id): id is number => typeof id === "number" && id > 0));
}

/** An item about to be saved, as far as its reading is concerned. */
type ReadableSave = {
  amount: number;
  type: string;
  category: string;
  subCategory?: string;
  classificationLogId?: number;
  readingItemId?: string;
  movementKind?: MovementKind;
  walletId?: number;
  direction?: "incoming" | "outgoing";
  parsedMetadata?: Record<string, unknown>;
};

/** What a save takes from its reading: set only where the client sent nothing. */
type ReadingEnrichment = { movementKind?: MovementKind; walletId?: number; parsedMetadata?: Record<string, unknown> };

/**
 * Under the understanding engine: each saved item's reading, from the user's own log row (loaded once for the
 * request), never from the client. An item saved as it was read takes the reading's ledger kind and wallet when the
 * client sent none, and carries the reading to the ledger writer. A `reading` the client put in its metadata is
 * dropped. A wallet that is no longer the user's is left out rather than failing the save.
 */
async function enrichFromReadings(owner: { userId: number; userType: string }, items: ReadableSave[]): Promise<ReadingEnrichment[]> {
  const logs = await loadReadingLogItems(owner, items.map((item) => item.classificationLogId));
  const matched = items.map((item) => {
    const found = item.classificationLogId && logs.has(item.classificationLogId)
      ? readingItemFor(logs.get(item.classificationLogId), item)
      : null;
    if (item.readingItemId && !found) throw new TRPCError({ code: "BAD_REQUEST", message: "البند مش موجود في التسجيل ده." });
    return found;
  });
  const wanted = [...new Set(matched.flatMap((reading, index) => (reading?.reading.walletId && !items[index].walletId ? [reading.reading.walletId] : [])))];
  const owned = new Set<number>();
  for (const walletId of wanted) {
    try {
      await assertEntityOwnership({ userId: owner.userId, userType: owner.userType, walletId });
      owned.add(walletId);
    } catch {
      readingLog.info({ event: "reading.wallet_not_owned", userId: owner.userId, walletId }, "A read wallet is no longer the user's");
    }
  }
  return items.map((item, index) => {
    const found = matched[index];
    const reading = found && savedAsRead(found, item) ? found.reading : null;
    const clientReading = Boolean(item.parsedMetadata && ["reading", "asRead", "readingItemId"].some((key) => key in item.parsedMetadata!));
    const several = item.classificationLogId !== undefined && item.classificationLogId !== null && (logs.get(item.classificationLogId) as unknown[] | undefined)?.length !== 1;
    const enrichment: ReadingEnrichment = {};
    if (reading || found?.readingItemId || clientReading) enrichment.parsedMetadata = withReadingMetadata(item.parsedMetadata, reading, several ? found?.readingItemId : undefined);
    if (reading && !item.movementKind) enrichment.movementKind = movementKindFor(reading, item.type);
    if (reading?.walletId && !item.walletId && owned.has(reading.walletId)) enrichment.walletId = reading.walletId;
    return enrichment;
  });
}

/** Questions asked again after the first; past this a reading that still asks saves what it can. */
const MAX_FOLLOW_UPS = 2;
const NOT_ENOUGH_ANSWER = "التوضيح لسه مش كافي لتسجيل العملية بدقة.";
type ReadingAnswer = {
  success: boolean;
  savedCount: number;
  saved: SavedEntry[];
  needsClarification: boolean;
  clarificationQuestion?: string;
  clarificationId?: number;
  /** The entries the question asks to confirm: agreement saves exactly these. */
  reviewItems?: ClarifiedItem[];
  /** The reply held no entry, so nothing changed and the same question stands. */
  noEntryInAnswer?: true;
  /** What the reader asked about that reply, when something other than a missing amount kept it from being an entry. */
  answerQuestion?: string;
  enrichedText?: string;
  newlyAddedContact: null;
};

/**
 * The answer completes one pending recording. The answer is added to the sentence and
 * the sentence is read again through the recording service, which writes its own log row and opens no second
 * question. A clean reading can be saved. A reading that needs review becomes an explicit confirmation of the
 * displayed entries: any plain agreement saves the stored proposal without a second model call.
 */
export async function prepareReadingAnswer(
  user: { id: number; type: "oauth" | "local"; plan?: string },
  input: { clarificationId: number; answer: string },
  clarification: typeof pendingClarifications.$inferSelect,
  ctxData: Record<string, unknown>,
  options: { requireReview?: boolean } = {},
) {
  const owner = { userId: user.id, userType: user.type };
  const answer = input.answer.trim();
  const source = ctxData.source === "voice" ? "voice" : ctxData.source === "ai_parsed" ? "ai_parsed" : "manual";
  const asked = Number(ctxData.followUps);
  const followUps = Number.isInteger(asked) && asked > 0 ? asked : 0;

  // "تخطي" on a question about a person stops asking about them, as it always has.
  if (answer === "تخطي" || answer.toLowerCase() === "skip") {
    const nameMatch = clarification.question?.match(/مين\s+(.*?)؟/);
    if (nameMatch?.[1]) {
      try {
        const { silenceContact } = await import("./services/user-profile-service");
        await silenceContact(user.id, user.type, nameMatch[1].trim());
      } catch (err) {
        readingLog.warn({ err, event: "clarification.silence_failed", userId: user.id }, "Silencing a contact failed");
      }
    }
  }

  const partialBusinessId = typeof ctxData.partialBusinessId === "number" ? ctxData.partialBusinessId : undefined;
  if (partialBusinessId) await assertEntityOwnership({ ...owner, businessId: partialBusinessId });
  const awaitingReview = ctxData.awaitingReadingReview === true;
  const confirmed = awaitingReview && isPlainAgreement(answer);
  const storedRelations = ctxData.resolvedAnswers;
  const originalText = storedRelations && typeof storedRelations === "object" && !Array.isArray(storedRelations)
    ? Object.entries(storedRelations).reduce((text, [name, relation]) =>
        name && typeof relation === "string" && relation
          ? enrichTextWithNameRelation(text, name, relation)
          : text, clarification.originalText)
    : clarification.originalText;
  // A sentence written afresh names its days from today; an answer completes the sentence of the day it was asked about.
  const freshSentence = awaitingReview || ctxData.restateSentence === true;
  const text = confirmed ? clarification.originalText
    : freshSentence ? answer : `${originalText} (${answer})`;
  const madeAt = madeAtOf(ctxData, clarification.createdAt);
  if (!confirmed) await assertAiConsent(user);
  const read = confirmed ? null : await readSentence({
    user,
    text,
    ...(madeAt && !freshSentence ? { asOf: madeAt } : {}),
    requestKey: recordingKey(`clarification:${input.clarificationId}`, text),
    channel: source === "voice" ? "voice" : "text",
    businessMode: ctxData.businessMode === true,
    skipClarification: false,
    openClarification: false,
    chatRecording: Boolean(ctxData.chatConversationId),
    businessIdForContinuation: partialBusinessId,
    continuationItemId: typeof ctxData.continuationItemId === "string" ? ctxData.continuationItemId : undefined,
    asksBeforeSaving: options.requireReview,
  });
  const classificationLogId = confirmed
    ? (typeof ctxData.classificationLogId === "number" ? ctxData.classificationLogId : undefined)
    : read?.classificationLogId;
  const items: ClarifiedItem[] = read?.items ?? (confirmed && Array.isArray(ctxData.items) ? ctxData.items : []);
  const savable = items.filter(item => item.amount > 0);

  // A reply that holds no entry replaces nothing: the sentence, its entries and its question stay as they were.
  if (read && read.decision !== "auto_save" && savable.length === 0 && (awaitingReview || (freshSentence && read.noticeOnly))) {
    const answerQuestion = read.noticeOnly || (read.askAbout === "amount" && !read.restateSentence) ? undefined : read.clarificationQuestion;
    const apply = async (): Promise<ReadingAnswer> => ({
      success: false,
      savedCount: 0,
      saved: [],
      needsClarification: true,
      // The app says it from `noEntryInAnswer` and `answerQuestion`; a chat has only the text.
      clarificationQuestion: ctxData.chatConversationId
        ? `${answerQuestion ?? "الرد ده مفيهوش عملية كاملة بمبلغها."}\n${clarification.question}`
        : clarification.question,
      clarificationId: input.clarificationId,
      noEntryInAnswer: true,
      ...(answerQuestion ? { answerQuestion } : {}),
      ...(awaitingReview && Array.isArray(ctxData.items) ? { reviewItems: ctxData.items as ClarifiedItem[] } : {}),
      enrichedText: clarification.originalText,
      newlyAddedContact: null,
    });
    return { savable, apply };
  }

  if (read && (read.decision !== "auto_save" || options.requireReview)) {
    const review = read.decision !== "clarify" && savable.length > 0;
    const question = review
      ? `${savable.map(item => {
        const incoming = item.type === "income" || item.direction === "incoming";
        const purpose = [item.category, item.subCategory].filter(Boolean).join("/");
        const day = item.date ? `، ${businessDateKey(new Date(item.date))}` : "";
        return `${incoming ? "داخل" : "خارج"} ${item.amount} جنيه، ${purpose}${day}`;
      }).join("\n")}\nلو التفاصيل صح ابعت «احفظ»، أو اكتب العملية كاملة بعد التعديل.`
      : read.clarificationQuestion || "ممكن تكتب العملية تاني بالغرض والمبلغ؟";
    const apply = async (tx: LedgerTx): Promise<ReadingAnswer> => {
      const [updated] = await tx
      .update(pendingClarifications)
      .set({
        originalText: text,
        question,
        contextData: {
          recordingEngine: "understanding",
          ...(madeAt ? { recordedAt: madeAt.toISOString() } : {}),
          ...(ctxData.chatConversationId ? { chatConversationId: ctxData.chatConversationId } : {}),
          ...(ctxData.requireReview === true ? { requireReview: true } : {}),
          ...(review ? { awaitingReadingReview: true } : {}),
          ...(typeof ctxData.continuationItemId === "string" ? { continuationItemId: ctxData.continuationItemId, partialBusinessId } : {}),
          ...(read.restateSentence ? { restateSentence: true } : {}),
          items,
          classificationLogId,
          source,
          followUps: Math.min(followUps + 1, MAX_FOLLOW_UPS),
          ...(ctxData.businessMode === true ? { businessMode: true } : {}),
        },
      })
      .where(and(
        eq(pendingClarifications.id, input.clarificationId),
        eq(pendingClarifications.userId, user.id),
        eq(pendingClarifications.userType, user.type),
        eq(pendingClarifications.status, "pending"),
        eq(pendingClarifications.originalText, clarification.originalText),
        eq(pendingClarifications.question, clarification.question),
      ));
      if (updated.affectedRows !== 1) throw new TRPCError({ code: "CONFLICT", message: "السؤال اتغيّر. افتحه تاني." });
      return {
        success: false,
        savedCount: 0,
        saved: [] as SavedEntry[],
        needsClarification: true,
        clarificationQuestion: question,
        clarificationId: input.clarificationId,
        ...(review ? { reviewItems: savable } : {}),
        enrichedText: text,
        newlyAddedContact: null,
      };
    };
    return { savable, apply };
  }

  if (savable.length === 0) throw new TRPCError({ code: "BAD_REQUEST", message: NOT_ENOUGH_ANSWER });

  const apply = async (tx: LedgerTx): Promise<ReadingAnswer> => {
    // The answer is taken once: a second tap, or a retry, finds it resolved and saves nothing.
    await claimClarification(tx, input.clarificationId, user.id, user.type, clarification);
    const saved = await saveClarifiedItems(tx, savable, {
      userId: user.id,
      userType: user.type,
      rawText: text,
      source,
      askedAt: madeAt,
      classificationLogId,
      fromReading: true,
    });
    return {
      success: true,
      savedCount: saved.length,
      saved,
      needsClarification: false,
      clarificationQuestion: undefined,
      clarificationId: undefined,
      enrichedText: undefined,
      newlyAddedContact: null,
    };
  };
  return { savable, apply };
}

function clarificationContext(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function replayClarification(ctxData: Record<string, unknown>, answer: string): ReadingAnswer {
  const replay = clarificationContext(ctxData.answerReplay);
  if (ctxData.chatConversationId || typeof replay.digest !== "string" || !Array.isArray(replay.saved)) {
    throw new TRPCError({ code: "NOT_FOUND", message: "طلب التوضيح غير موجود أو تمت معالجته بالفعل" });
  }
  if (replay.digest !== recordingPayloadDigest("clarification-answer", answer.trim())) {
    throw new TRPCError({ code: "CONFLICT", message: "السؤال اتجاوب. عدّل العملية من تفاصيلها." });
  }
  return { success: true, savedCount: replay.saved.length, saved: replay.saved as SavedEntry[], needsClarification: false, newlyAddedContact: null };
}

async function answerByReading(
  user: Parameters<typeof prepareReadingAnswer>[0],
  input: Parameters<typeof prepareReadingAnswer>[1],
  clarification: Parameters<typeof prepareReadingAnswer>[2],
  ctxData: Record<string, unknown>,
) {
  if (ctxData.chatConversationId) throw new TRPCError({ code: "NOT_FOUND", message: "كمّل التسجيل من المحادثة." });
  const owner = { userId: user.id, userType: user.type };
  const { apply, savable } = await prepareReadingAnswer(user, input, clarification, ctxData);
  const { result, replayed } = await getDb().transaction(async tx => {
    await lockLedgerOwner(tx, owner);
    const own = and(eq(pendingClarifications.id, input.clarificationId),
      eq(pendingClarifications.userId, user.id), eq(pendingClarifications.userType, user.type));
    const [latest] = await tx.select({ status: pendingClarifications.status, context: pendingClarifications.contextData })
      .from(pendingClarifications).where(own).for("update");
    const context = clarificationContext(latest?.context);
    if (latest?.status === "resolved") {
      return { result: replayClarification(context, input.answer), replayed: true };
    }
    const result = await apply(tx);
    if (result.saved.length) {
      await tx.update(pendingClarifications).set({ contextData: {
        ...context,
        answerReplay: { digest: recordingPayloadDigest("clarification-answer", input.answer.trim()), saved: result.saved },
      } }).where(own);
    }
    return { result, replayed: false };
  });
  if (replayed || !result.saved.length) return result;
  const newlyAddedContact = await addMentionedContacts(savable, user.id, user.type);
  await afterLedgerWrite(owner, { spending: savable.some(item => item.type === "expense") });
  return { ...result, newlyAddedContact, commitmentLinks: await commitmentLinksFor(owner, result.saved.map(entry => entry.id)) };
}

/** The category installment payments are filed under, read from the registry. */
const INSTALLMENTS_CATEGORY = CATEGORIES.find((category) => category.id === "installments")!.name_ar;

// Only the server writes this plan to the owner's reading log. The log row is the
// durable idempotency key for one submission, including its follow-up questions.
const selectedPurposeSchema = z.object({ category: z.string().min(1).max(64), sub: z.string().min(1).max(64) });

const partialPlanSchema = z.object({
  missing: z.array(z.object({ clause: z.string().min(1), itemId: z.string().uuid() })).min(1),
  businessId: z.number().int().positive().nullable(),
  booked: z.object({
    ids: z.array(z.number().int().positive()),
    questionIds: z.array(z.number().int().positive()).min(1),
  }).optional(),
});

export async function commitPartialReadingInTx(
  tx: LedgerTx,
  owner: { userId: number; userType: string },
  classificationLogId: number,
  chatConversationId?: number,
) {
  await lockLedgerOwner(tx, owner);
  const own = and(eq(classificationLogs.id, classificationLogId),
    eq(classificationLogs.userId, owner.userId), eq(classificationLogs.userType, owner.userType));
  const [log] = await tx.select().from(classificationLogs).where(own).for("update");
  if (!log) throw new TRPCError({ code: "NOT_FOUND", message: "التسجيل مش موجود." });
  const trace = log.reasoningTraceLight as Record<string, unknown> | null;
  if (Boolean(trace?.chatRecording) !== Boolean(chatConversationId)) {
    throw new TRPCError({ code: "NOT_FOUND", message: "التسجيل مش موجود." });
  }
  const plan = partialPlanSchema.safeParse(trace?.partialBooking);
  if (!plan.success || !Array.isArray(log.finalResult) || !log.finalResult.length) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "التسجيل ده محتاج مراجعة كاملة." });
  }
  const { booked, missing, businessId } = plan.data;
  if (booked) return { ...booked, replay: true };
  const settings = await getSystemSettings();
  if (settings.understanding_auto_save !== "true") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "الحفظ التلقائي متوقف. راجع التسجيل من جديد." });
  }
  if (businessId) await assertEntityOwnership({ ...owner, businessId });
  const source = log.inputChannel === "voice" ? "voice" : "ai_parsed";
  const items = log.finalResult as ClarifiedItem[];
  const madeAt = madeAtOf(trace, log.createdAt);
  const saved = await saveClarifiedItems(tx, items, { ...owner, source, rawText: log.originalText,
    classificationLogId: log.id, askedAt: madeAt, fromReading: true });
  const ids = saved.map(item => item.id);
  const questionIds: number[] = [];
  for (const { clause, itemId } of missing) {
    const [row] = await tx.insert(pendingClarifications).values({
      ...owner, originalText: clause, question: `«${clause}» كان بكام؟`,
      contextData: { recordingEngine: "understanding", continuationItemId: itemId, source, businessMode: !!businessId, partialBusinessId: businessId,
        ...(madeAt ? { recordedAt: madeAt.toISOString() } : {}),
        ...(chatConversationId ? { chatConversationId } : {}) },
    });
    questionIds.push(Number(row.insertId));
  }
  await tx.update(classificationLogs).set({ reasoningTraceLight: { ...trace,
    partialBooking: { ...plan.data, booked: { ids, questionIds } } } }).where(own);
  return { ids, questionIds, replay: false };
}

/** The rows `commitPartialReading` saved for one reading of the owner's, those since deleted left out. */
async function partlyBookedEntries(owner: { userId: number; userType: string }, classificationLogId: number): Promise<LedgerRow[]> {
  const [log] = await getDb().select({ trace: classificationLogs.reasoningTraceLight }).from(classificationLogs)
    .where(and(eq(classificationLogs.id, classificationLogId), eq(classificationLogs.userId, owner.userId),
      eq(classificationLogs.userType, owner.userType))).limit(1);
  const plan = partialPlanSchema.safeParse((log?.trace as Record<string, unknown> | null)?.partialBooking);
  const ids = plan.success ? plan.data.booked?.ids ?? [] : [];
  if (!ids.length) return [];
  return getDb().select().from(expenses)
    .where(and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType), inArray(expenses.id, ids)));
}

const SAVE_CONFLICT_MESSAGE = "العملية دي اتحفظت بالفعل بتفاصيل تانية. عدّلها من قايمة العمليات.";

type SavePayloadCheck = {
  amount: number;
  type: string;
  category: string;
  subCategory?: string;
  purpose?: { category: string; sub: string };
  description?: string;
  date?: string;
  recordedAt?: string;
  direction?: "incoming" | "outgoing";
  walletId?: number;
  contactId?: number;
};

function sameSavedPayload(existing: LedgerRow, input: SavePayloadCheck): boolean {
  if (Math.round(Math.abs(Number(existing.amount)) * 100) !== Math.round(Math.abs(input.amount) * 100)) {
    return false;
  }
  const incomingMovement =
    input.type === "income"
      ? "in"
      : input.type === "expense"
        ? input.direction === "incoming" ? "in" : "out"
        : input.direction === "incoming"
          ? "in"
          : input.direction === "outgoing"
            ? "out"
            : input.type === "investment"
              ? "out"
              : null;
  const existingMovement = movementOf(existing);
  if (incomingMovement && existingMovement && incomingMovement !== existingMovement) {
    return false;
  }
  if (input.purpose) {
    if (existing.purposeCategoryId || existing.purposeSubId) {
      if (existing.purposeCategoryId !== input.purpose.category || existing.purposeSubId !== input.purpose.sub) {
        return false;
      }
    } else {
      const filing = storedFiling(input.purpose.category, input.purpose.sub);
      if (existing.category !== filing.category || (existing.subCategory || "عام") !== (filing.subCategory || "عام")) {
        return false;
      }
    }
  } else {
    if (existing.category !== input.category) return false;
    if (input.subCategory !== undefined && (existing.subCategory || "عام") !== (input.subCategory || "عام")) {
      return false;
    }
  }
  if (input.date) {
    const parsed = new Date(input.date);
    if (!isNaN(parsed.getTime()) && businessDateKey(parsed) !== businessDateKey(existing.date)) {
      return false;
    }
  } else if (input.recordedAt) {
    const resolved = resolveRecordedAt(input.recordedAt);
    if (businessDateKey(resolved) !== businessDateKey(existing.date)) {
      return false;
    }
  }
  if (input.walletId !== undefined && existing.walletId !== input.walletId) return false;
  if (input.contactId !== undefined && existing.contactId !== input.contactId) return false;
  if ((input.description || "") !== (existing.description || "")) return false;
  return true;
}

function assertSameSavedPayload(existing: LedgerRow, input: SavePayloadCheck): void {
  if (!sameSavedPayload(existing, input)) {
    throw new TRPCError({ code: "CONFLICT", message: SAVE_CONFLICT_MESSAGE });
  }
}

export const expenseRouter = router({
  commitPartialReading: authedProcedure
    .input(z.object({ classificationLogId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const owner = { userId: ctx.user.id, userType: ctx.user.type };
      const result = await getDb().transaction(tx => commitPartialReadingInTx(tx, owner, input.classificationLogId));
      if (!result.replay) {
        await afterLedgerWrite(owner, { spending: true });
        await commitmentLinksFor(owner, result.ids);
      }
      const pending = await getDb().select({ id: pendingClarifications.id, question: pendingClarifications.question })
        .from(pendingClarifications).where(and(eq(pendingClarifications.userId, owner.userId),
          eq(pendingClarifications.userType, owner.userType), eq(pendingClarifications.status, "pending"),
          inArray(pendingClarifications.id, result.questionIds))).orderBy(pendingClarifications.id);
      return { savedIds: result.ids, questions: pending };
    }),

  create: authedProcedure
    .input(
      z.object({
        amount: expenseAmount,
        type: transactionTypeSchema.default("expense"),
        category: expenseCategory,
        purpose: selectedPurposeSchema.optional(),
        subCategory: z
          .string()
          .max(ExpenseInputLimits.subCategoryMax)
          .optional(),
        description: z
          .string()
          .max(ExpenseInputLimits.descriptionMax)
          .optional(),
        rawText: expenseRawText,
        source: z
          .enum(["voice", "manual", "ai_parsed", "image", "sms"])
          .default("manual"),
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
        direction: z.enum(["incoming", "outgoing"]).optional(),
        personName: z.string().max(60).optional(),
        personRelationship: z.string().max(40).optional(),
        receiptMeta: receiptMetaSchema.optional(),
        parsedMetadata: z.record(z.string(), z.any()).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.user!.id;
      const requestUserType = ctx.user!.type;
      const owner = { userId, userType: requestUserType };

      // 1. Idempotency pre-check, before a contact is created for a retry: the saved row comes back only when it matches.
      if (input.clientRequestId) {
        const [existing] = await ledgerEntriesByRequestId(owner, [input.clientRequestId]);
        if (existing) {
          assertSameSavedPayload(existing, input);
          return {
            success: true,
            id: existing.id,
            duplicate: true,
            expense: existing,
            newlyAddedContact: null,
          };
        }
      }

      const expenseDate = input.date ? new Date(input.date) : resolveRecordedAt(input.recordedAt);
      if (isNaN(expenseDate.getTime())) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "التاريخ غير صحيح",
        });
      }

      // Enforce BOLA / IDOR ownership validation
      await assertEntityOwnership({
        userId,
        userType: requestUserType,
        walletId: input.walletId,
        businessId: input.businessId,
        contactId: input.contactId,
      });

      const references = await resolveExpenseReferences(input, userId, requestUserType);

      // Enrich only from the owner's saved reading, when one exists.
      const [fromReading] = await enrichFromReadings(owner, [input]);

      // The row, its rollup delta, the contact's count and the streak in one transaction; then the review's
      // correction is learned before the caches forget (api/services/ledger-writer.ts).
      const { id, existing } = await createLedgerEntry(
        owner,
        {
          type: input.type,
          amount: input.amount,
          direction: input.direction,
          category: input.category,
          subCategory: input.subCategory,
          description: input.description || "",
          rawText: input.rawText,
          source: input.source,
          date: expenseDate,
          contactId: references.contactId,
          classificationLogId: references.classificationLogId,
          matchCommitments: true,
          businessId: input.businessId,
          walletId: input.walletId,
          counterWalletId: input.counterWalletId,
          movementKind: input.movementKind,
          clientRequestId: input.clientRequestId,
          purpose: input.purpose,
          parsedMetadata: input.receiptMeta
            ? { ...(input.parsedMetadata ?? {}), receipt: input.receiptMeta }
            : input.parsedMetadata,
          ...fromReading,
        },
        { afterCommit: () => learnFromReview(userId, requestUserType, input.classificationLogId, input) },
      );
      if (existing) {
        assertSameSavedPayload(existing, input);
        return {
          success: true,
          id: existing.id,
          duplicate: true,
          expense: existing,
          newlyAddedContact: references.newlyAddedContact,
        };
      }

      return { success: true, id, newlyAddedContact: references.newlyAddedContact, commitmentLinks: await commitmentLinksFor(owner, [id]) };
    }),

  batchCreate: authedProcedure
    .input(
      z.array(
        z.object({
          amount: expenseAmount,
          type: transactionTypeSchema.default("expense"),
          category: expenseCategory,
          purpose: selectedPurposeSchema.optional(),
          subCategory: z.string().max(ExpenseInputLimits.subCategoryMax).optional(),
          description: z.string().max(ExpenseInputLimits.descriptionMax).optional(),
          rawText: expenseRawText,
          source: z.enum(["voice", "manual", "ai_parsed", "image", "sms"]).default("manual"),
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
          // Which way a transfer moved (a loan given or received, a gam3eya payment or payout).
          direction: z.enum(["incoming", "outgoing"]).optional(),
          // The person named beside a purpose category, linked to a contact on save.
          personName: z.string().max(60).optional(),
          personRelationship: z.string().max(40).optional(),
          receiptMeta: receiptMetaSchema.optional(),
        })
      ).max(100, "حد أقصى 100 عملية في الطلب الواحد")
    )
    .mutation(async ({ ctx, input }) => {
      const db = getDb();
      const userId = ctx.user!.id;
      const requestUserType = ctx.user!.type;
      const owner = { userId, userType: requestUserType };

      if (input.length === 0) return { success: true, count: 0, newlyAddedContact: null };

      // Enforce BOLA / IDOR ownership validation across all batch items
      for (const item of input) {
        await assertEntityOwnership({
          userId,
          userType: requestUserType,
          walletId: item.walletId,
          businessId: item.businessId,
          contactId: item.contactId,
        });
      }

      // Deduplicate clientRequestIds if any already exist
      const clientRequestIds = input
        .map((i) => i.clientRequestId)
        .filter((id): id is string => typeof id === "string" && id.length > 0);

      if (new Set(clientRequestIds).size !== clientRequestIds.length) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "كل بند محتاج معرّف طلب مستقل." });
      }
      const existingClientMap = new Map<string, typeof expenses.$inferSelect>();
      for (const row of await ledgerEntriesByRequestId(owner, clientRequestIds)) {
        if (row.clientRequestId) {
          existingClientMap.set(row.clientRequestId, row);
        }
      }
      for (const item of input) {
        if (item.clientRequestId) {
          const existing = existingClientMap.get(item.clientRequestId);
          if (existing) assertSameSavedPayload(existing, item);
        }
      }

      // Filter out already existing items to ensure idempotency
      const itemsToInsert = input.filter(
        (item) => !item.clientRequestId || !existingClientMap.has(item.clientRequestId),
      );

      if (itemsToInsert.length === 0) {
        return {
          success: true,
          count: existingClientMap.size,
          ids: input.map(item => existingClientMap.get(item.clientRequestId!)!.id),
          duplicate: true,
          newlyAddedContact: null,
        };
      }

      const references = await resolveExpenseReferences(itemsToInsert, userId, requestUserType);

      const fromReadings = await enrichFromReadings(owner, itemsToInsert);

      const entries = itemsToInsert.map((item, index) => ({
        type: item.type,
        amount: item.amount,
        direction: item.direction,
        category: item.category,
        subCategory: item.subCategory,
        description: item.description || "",
        rawText: item.rawText,
        source: item.source,
        date: item.date ? new Date(item.date) : resolveRecordedAt(item.recordedAt),
        contactId: references[index].contactId,
        classificationLogId: references[index].classificationLogId,
        matchCommitments: true,
        businessId: item.businessId,
        walletId: item.walletId,
        counterWalletId: item.counterWalletId,
        movementKind: item.movementKind,
        clientRequestId: item.clientRequestId,
        purpose: item.purpose,
        ...(item.receiptMeta ? { parsedMetadata: { receipt: item.receiptMeta } } : {}),
        ...fromReadings[index],
      }));

      // ─── ACID Transaction: batch insert + rollups + contact counts + streak (api/services/ledger-writer.ts) ───
      // The ids let the app offer "undo" for exactly what it just saved.
      const { inserted, ids } = await db.transaction(async (tx) => {
        await lockLedgerOwner(tx, owner);
        const seen = new Map<string, LedgerRow>();
        // Nobody else writes this ledger while its owner is locked, so a plain read is enough. A locking one would hold
        // the gap where a key is missing, and two new accounts saving at once would wait for each other.
        if (clientRequestIds.length) {
          const rows = await tx.select().from(expenses)
            .where(and(eq(expenses.userId, userId), eq(expenses.userType, requestUserType),
              inArray(expenses.clientRequestId, clientRequestIds)));
          for (const row of rows) if (row.clientRequestId) seen.set(row.clientRequestId, row);
        }
        for (const item of input) {
          if (item.clientRequestId) {
            const existing = seen.get(item.clientRequestId);
            if (existing) assertSameSavedPayload(existing, item);
          }
        }
        const pending = entries.flatMap((entry, index) => entry.clientRequestId && seen.has(entry.clientRequestId) ? [] : [index]);
        const newIds = await insertLedgerEntriesInTx(tx, owner, pending.map(i => entries[i]));
        if (newIds.length) await bumpStreakInTx(tx, owner);
        const saved = new Map<(typeof input)[number], number>();
        pending.forEach((index, n) => saved.set(itemsToInsert[index], newIds[n]));
        const ids = input.map(item => {
          const id = saved.get(item) ?? (item.clientRequestId ? seen.get(item.clientRequestId)?.id : undefined);
          if (!id) throw new TRPCError({ code: "CONFLICT", message: "القائمة اتغيّرت. جرّب تحفظها تاني." });
          return id;
        });
        return { inserted: pending, ids };
      });

      for (const index of inserted) {
        const item = itemsToInsert[index];
        await learnFromReview(userId, requestUserType, item.classificationLogId, item);
      }
      if (inserted.length) await afterLedgerWrite(owner, { spending: inserted.some(i => itemsToInsert[i].type === "expense") });
      const insertedIds = inserted.map(i => ids[input.indexOf(itemsToInsert[i])]);
      return {
        success: true,
        count: ids.length,
        ids,
        ...(inserted.length ? {} : { duplicate: true }),
        newlyAddedContact: references.find((reference) => reference.newlyAddedContact)?.newlyAddedContact || null,
        commitmentLinks: await commitmentLinksFor(owner, insertedIds),
      };
    }),

  byClientRequestIds: authedProcedure
    .input(
      z.object({
        clientRequestIds: z.array(z.string().min(1).max(64)).min(1).max(100),
        /** A partly booked reading: the rows it saved come back too, since they carry no request id. */
        partialLogId: z.number().int().positive().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const owner = { userId: ctx.user!.id, userType: ctx.user!.type };
      const rows = await ledgerEntriesByRequestId(owner, [...new Set(input.clientRequestIds)]);
      if (input.partialLogId) rows.push(...await partlyBookedEntries(owner, input.partialLogId));
      return rows.map((row) => ({
        ...ledgerEntryWithPurpose(row),
        clientRequestId: row.clientRequestId,
      }));
    }),

  list: authedProcedure
    .input(
      z
        .object({
          startDate: z.string().optional(),
          endDate: z.string().optional(),
          category: z.string().max(ExpenseInputLimits.categoryMax).optional(),
          spendingCategory: spendingCategorySchema.optional(),
          /** A business, null for the personal ledger alone, or nothing for both. */
          businessId: z.number().int().positive().nullable().optional(),
          /** A person, or null for the entries linked to nobody. */
          contactId: z.number().int().positive().nullable().optional(),
          /** Keep only loans (both legacy transfers and cashflow-v1 loan rows). */
          loanOnly: z.boolean().optional(),
          type: transactionTypeSchema.optional(),
          limit: z.number().min(1).max(100).default(50),
          cursor: z.string().min(3).max(64).optional(),
          offset: z.number().min(0).optional(),
          groupLinkedFees: z.boolean().default(false),
          /** Asks for `total`, how many entries match across every page. */
          count: z.boolean().default(false),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      const db = getDb();
      const userId = ctx.user!.id;
      const userType = ctx.user!.type;

      try {
        const conditions = [
          eq(expenses.userId, userId),
          eq(expenses.userType, userType),
          ...ledgerDateRange(input),
        ];
        if (input?.category)
          conditions.push(eq(expenses.category, input.category));
        // Spending by category is always one ledger's: the personal one unless a business is named.
        conditions.push(...ledgerScope(input?.spendingCategory ? input.businessId ?? null : input?.businessId));
        if (input?.spendingCategory)
          conditions.push(confirmedExpense, spendingRowSql, spendingCategoryFilter(input.spendingCategory)!);
        if (input?.contactId === null)
          conditions.push(sql`COALESCE(${expenses.contactId}, 0) = 0`);
        else if (input?.contactId !== undefined)
          conditions.push(eq(expenses.contactId, input.contactId));
        if (input?.loanOnly)
          conditions.push(economicKindSql("loan", LOAN_CATEGORY, LOAN_SUBCATEGORY));
        if (input?.type) conditions.push(eq(ledgerBucketSql, input.type));
        if (input?.groupLinkedFees) conditions.push(standaloneLedgerRowSql);

        const parsedCursor = input?.cursor ? parseExpenseCursor(input.cursor) : null;
        const pageConditions = parsedCursor
          ? [
              ...conditions,
              beforeCursor(parsedCursor),
            ]
          : conditions;

        const limit = input?.limit || 50;
        // One entry more than the page tells whether another page follows.
        const found = await selectLedgerBundles(db)
          .where(and(...pageConditions))
          .orderBy(desc(expenses.date), desc(expenses.id))
          .limit(limit + 1)
          .offset(input?.offset || 0);
        const items = found.slice(0, limit);

        const [counted] = input?.count
          ? await db.select({ count: sql`count(*)` }).from(expenses).where(and(...conditions))
          : [];

        const lastEntry = items.length > 0 ? items[items.length - 1].entry : null;
        return {
          items: items.map(({ entry, fee }) => input?.groupLinkedFees ? ledgerBundle(entry, fee) : ({ ...ledgerEntryWithPurpose(entry), bundle: null })),
          /** The `cursor` ("<iso>|<id>") of the next page, or null when this one ends the list. */
          nextCursor: found.length > limit && lastEntry ? encodeExpenseCursor(lastEntry.date, lastEntry.id) : null,
          total: counted ? Number(counted.count) : null,
        };
      } catch (err) {
        console.error("Expense list error:", err);
        throw err;
      }
    }),

  searchTransactions: authedProcedure
    .input(
      z.object({
        query: z.string().min(2).max(100),
        /** A business, null for the personal ledger alone, or nothing for both. */
        businessId: z.number().int().positive().nullable().optional(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        /** The `nextCursor` of the page before. */
        cursor: z.string().min(3).max(64).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const db = getDb();
      const userId = ctx.user!.id;
      const userType = ctx.user!.type;

      const rate = await executeSlidingWindowRateLimit(`rl:search:${userType}:${userId}`, 30, 60_000);
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "بتبحث بسرعة شوية. استنى ثواني وجرّب تاني.",
        });
      }

      // Without a start date the window ends where the page before stopped, so every request reads a bounded slice
      // and the pages together reach the first entry.
      const cursor = input.cursor ? parseExpenseCursor(input.cursor) : null;
      const window = resolveSearchDateWindow(input.startDate, input.endDate);
      const start = cursor && !input.startDate ? resolveSearchDateWindow(undefined, undefined, cursor.date).start : window.start;
      const { endExclusive } = window;
      const mine = and(eq(expenses.userId, userId), eq(expenses.userType, userType), standaloneLedgerRowSql, ...ledgerScope(input.businessId));

      // Search across category, subCategory, description, and rawText within a bounded date window
      // over the owner's clustered (user_id, user_type, date, id) primary key. The words of a linked fee
      // find the entry it belongs to.
      //
      // The text matches go through or(), which parenthesizes them. and() does not wrap a
      // raw fragment, so the bare `a LIKE ? OR b LIKE ?` this used to pass bound tighter
      // to the user filter than to the other matches and returned other users' rows.
      const variants = expandArabicSearchVariants(input.query);
      const textConditions = variants.flatMap((v) => {
        const q = `%${v}%`;
        return [expenses, linkedLedgerFee].flatMap((row) => [
          like(row.category, q),
          like(row.subCategory, q),
          like(row.description, q),
          like(row.rawText, q),
        ]);
      });
      const found = await selectLedgerBundles(db)
        .where(and(
          mine,
          gte(expenses.date, start),
          ...(endExclusive ? [lt(expenses.date, endExclusive)] : []),
          ...(cursor ? [beforeCursor(cursor)] : []),
          or(...textConditions),
        ))
        .orderBy(desc(expenses.date), desc(expenses.id))
        .limit(SEARCH_PAGE + 1);
      const page = found.slice(0, SEARCH_PAGE);

      // The window is finished: the search goes on from the person's newest entry before it, over any months without
      // entries, and ends at their first one.
      let nextCursor: string | null = null;
      let searchedFrom = start;
      if (found.length > SEARCH_PAGE) {
        const last = page[page.length - 1].entry;
        nextCursor = encodeExpenseCursor(last.date, last.id);
        searchedFrom = last.date;
      } else if (!input.startDate) {
        const [older] = await db
          .select({ id: expenses.id, date: expenses.date })
          .from(expenses)
          .where(and(mine, lt(expenses.date, start)))
          .orderBy(desc(expenses.date), desc(expenses.id))
          .limit(1);
        if (older) nextCursor = encodeExpenseCursor(older.date, older.id + 1);
      }

      return {
        items: page.map(({ entry, fee }) => ledgerBundle(entry, fee)),
        /** Where the search goes on, or null when nothing older is left in the ledger or the asked dates. */
        nextCursor,
        /** The oldest moment this page looked at. */
        searchedFrom: searchedFrom.toISOString(),
      };
    }),

  getById: authedProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = getDb();
      const userId = ctx.user!.id;
      const userType = ctx.user!.type;
      const result = await selectLedgerBundles(db)
        .where(
          and(
            eq(expenses.id, input.id),
            eq(expenses.userId, userId),
            eq(expenses.userType, userType),
          ),
        );
      return result[0] ? ledgerBundle(result[0].entry, result[0].fee) : null;
    }),

  update: authedProcedure
    .input(
      z.object({
        id: z.number(),
        amount: expenseAmount.optional(),
        linkedFeeAmount: z.number().finite().min(0).max(ExpenseInputLimits.amountMax).optional(),
        type: transactionTypeSchema.optional(),
        /** An expense whose money came back; stored negative (ledgerAmount). */
        refund: z.boolean().optional(),
        category: expenseCategory.optional(),
        purpose: selectedPurposeSchema.optional(),
        subCategory: z
          .string()
          .max(ExpenseInputLimits.subCategoryMax || 100)
          .optional(),
        description: z
          .string()
          .max(ExpenseInputLimits.descriptionMax)
          .optional(),
        rawText: expenseRawText.optional(),
        date: z.string().optional(),
        counterWalletId: z.number().int().positive().nullable().optional(),
        movementKind: z.enum(MOVEMENT_KINDS).optional(),
        direction: z.enum(["incoming", "outgoing"]).optional(),
        walletId: z.number().int().positive().nullable().optional(),
        businessId: z.number().int().positive().nullable().optional(),
        contactId: z.number().int().positive().nullable().optional(),
        /** Links the person the entry now names, or nobody, the way `expense.create` does. */
        relinkPerson: z.boolean().optional(),
        personName: z.string().max(60).optional(),
        personRelationship: z.string().max(40).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = getDb();
      const userId = ctx.user!.id;
      const userType = ctx.user!.type;

      // Enforce BOLA / IDOR ownership validation on newly supplied entity references
      await assertEntityOwnership({
        userId,
        userType,
        walletId: input.walletId,
        businessId: input.businessId,
        contactId: input.contactId,
      });

      // An edit stores a category the taxonomy holds, as every other write does: free text
      // and old names are resolved against the registry (a person category keeps its name).
      const selectedFiling = input.purpose && storedFiling(input.purpose.category, input.purpose.sub);
      const category = selectedFiling?.category ?? (input.category !== undefined ? normalizeCategoryName(input.category) : undefined);
      const subCategory = selectedFiling?.subCategory ?? (input.subCategory !== undefined
        ? normalizeSubCategoryName(category ?? input.category ?? "", input.subCategory) : undefined);

      const contactId = input.relinkPerson && input.contactId === undefined && category !== undefined
        ? (await resolveExpenseReferences(
          { category, subCategory, personName: input.personName, personRelationship: input.personRelationship }, userId, userType)).contactId
        : input.contactId;

      // The row, its stored sign, what it paid toward and its rollup move in one transaction; then muscle
      // memory and the ledger caches forget it (api/services/ledger-writer.ts). A correction has to clear every
      // layer that could replay the old answer, not only the one that learns from it.
      const originalExpense = await updateLedgerEntry({ userId, userType }, input.id, {
        purpose: input.purpose,
        linkedFeeAmount: input.linkedFeeAmount,
        type: input.type,
        amount: input.amount,
        refund: input.refund,
        direction: input.direction,
        movementKind: input.movementKind,
        counterWalletId: input.counterWalletId,
        category,
        subCategory,
        description: input.description,
        rawText: input.rawText,
        date: input.date !== undefined ? new Date(input.date) : undefined,
        walletId: input.walletId,
        businessId: input.businessId,
        contactId,
      });
      if (changesReading(originalExpense, { ...input, category, subCategory, date: input.date !== undefined ? new Date(input.date) : undefined })) {
        await noteAutoSavedChange({ userId, userType }, originalExpense.classificationLogId, "edited");
      }

      let newlyAddedContact: { isNew: boolean; name: string; totalContacts: number } | null = null;
      // Phase 2.5: Auto-learn dynamic contacts from manually edited expenses
      const personCategories = [
        "العائلة",
        "أصدقاء",
        "موظفين",
        "أخرى",
      ];
      if (
        category &&
        personCategories.includes(category) &&
        subCategory &&
        subCategory !== "عام"
      ) {
        const { name, relationship } = parseNameAndRelationship(
          subCategory,
          category,
        );
        if (name && name !== "عام" && name !== "شخص") {
          const { addDynamicContact } =
            await import("./services/user-profile-service");
          const res = await addDynamicContact(
            userId as number,
            userType,
            name,
            relationship,
          );
          if (res && res.isNew) newlyAddedContact = res;
        }
      }
      // ── Strategy 6: Auto-Learning Muscle Memory ──
      // When user corrects a category, extract keywords from rawText
      // and auto-save them to user_dictionaries for instant future matching.
      const purposeChanged = input.purpose && (originalExpense.purposeCategoryId !== input.purpose.category || originalExpense.purposeSubId !== input.purpose.sub);
      const filingChanged = originalExpense && (purposeChanged ||
        (category !== undefined && originalExpense.category !== category) ||
        (subCategory !== undefined && originalExpense.subCategory !== subCategory)
      );
      if (filingChanged && originalExpense.rawText) {
        try {
          const newCategory = category ?? originalExpense.category;
          const newSubCategory = subCategory ?? originalExpense.subCategory ?? "عام";
          const [linkedLog] = originalExpense.classificationLogId ? await db
            .select({ id: classificationLogs.id, finalResult: classificationLogs.finalResult })
            .from(classificationLogs)
            .where(and(
              eq(classificationLogs.id, originalExpense.classificationLogId),
              eq(classificationLogs.userId, userId), eq(classificationLogs.userType, userType),
            )).limit(1) : [];
          const parsed = linkedLog?.finalResult;
          const multiItem = Array.isArray(parsed) && parsed.length > 1;
          const change = reviewCorrection(parsed, {
            readingItemId: storedReadingItemId(originalExpense.parsedMetadata),
            category: newCategory, subCategory: newSubCategory, amount: Math.abs(Number(originalExpense.amount)), type: originalExpense.type,
          });

          if (linkedLog) {
            await db
              .update(classificationLogs)
              .set({
                wasCorrected: true,
                correction: {
                  expenseId: input.id,
                  previousCategory: originalExpense.category,
                  previousSubCategory: originalExpense.subCategory,
                  correctedCategory: newCategory,
                  correctedSubCategory: newSubCategory,
                  correctedAt: new Date().toISOString(),
                },
              })
              .where(and(eq(classificationLogs.id, linkedLog.id), eq(classificationLogs.userId, userId), eq(classificationLogs.userType, userType)));
          }

          // Store what the user told us as an explicit correction rule.
          //
          // This replaces a write into `userDictionaries.word` that could never be read:
          // it stored a MULTI-WORD phrase ("دفعت على القهوة"), while `rule-engine.ts`
          // looks the dictionary up one token at a time. Any key containing a space was
          // guaranteed to miss, so every correction made here vanished on write — which,
          // together with muscle memory skipping corrected rows outright, is why
          // correcting a category never changed anything.
          const sameFilingClause = purposeChanged ? matchLogItem(parsed, {
            amount: Math.abs(Number(originalExpense.amount)), readingItemId: storedReadingItemId(originalExpense.parsedMetadata),
          })?.clause : undefined;
          const clause = change?.clause ?? (typeof sameFilingClause === "string" ? sameFilingClause : undefined);
          if (multiItem && !clause) return { success: true, newlyAddedContact };
          await recordCorrection({
            userId,
            userType,
            purpose: input.purpose && { ...input.purpose, version: TAXONOMY_VERSION },
            originalText: clause ?? originalExpense.rawText,
            category: newCategory,
            subCategory: newSubCategory,
            type: input.type ?? originalExpense.type,
            amount: Math.abs(Number(input.amount ?? originalExpense.amount)) || 0,
            sourceLogId: linkedLog?.id ?? null,
          });
        } catch (learnErr) {
          reviewLog.warn({ err: learnErr, event: "expense.correction_failed", userId }, "Expense correction could not be learned");
        }
      }

      return { success: true, newlyAddedContact };
    }),

  delete: authedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      // Locks the row, deletes it, releases what it paid toward, backs out its rollup and lowers its contact's
      // count; then muscle memory and the caches forget it, so a removed row stops teaching
      // (api/services/ledger-writer.ts).
      const owner = { userId: ctx.user!.id, userType: ctx.user!.type };
      const removed = await deleteLedgerEntry(owner, input.id);
      await noteAutoSavedChange(owner, removed.classificationLogId, "deleted");
      return { success: true };
    }),

  /** Old clients may query while typing. Reading only runs on a submitted sentence. */
  previewCategory: authedProcedure
    .input(z.object({ text: z.string().trim().min(1).max(ExpenseInputLimits.rawTextMax) }))
    .query((): { amount: number; category: string; subCategory: string; itemCount: number } | null => null),

  /** Installment plans with «فاضل كام قسط» for each. */
  listInstallmentPlans: authedProcedure.query(async ({ ctx }) => {
    const db = getDb();
    const userId = ctx.user!.id;
    const userType = ctx.user!.type;
    const plans = await db
      .select()
      .from(installmentPlans)
      .where(and(eq(installmentPlans.userId, userId), eq(installmentPlans.userType, userType), eq(installmentPlans.status, "active")))
      .orderBy(desc(installmentPlans.createdAt));
    // A plan with a schedule of due dates is counted from the payments linked to them (api/services/coach).
    const schedules = plans.length
      ? await db
          .select({ planId: scheduledCashflows.installmentPlanId, dueDay: cashflowSettlements.dueDay, linked: sql<string>`COALESCE(SUM(${cashflowSettlements.amount}), 0)` })
          .from(scheduledCashflows)
          .leftJoin(cashflowSettlements, and(
            eq(cashflowSettlements.cashflowId, scheduledCashflows.id),
            eq(cashflowSettlements.userId, userId),
            eq(cashflowSettlements.userType, userType),
          ))
          .where(and(
            eq(scheduledCashflows.userId, userId),
            eq(scheduledCashflows.userType, userType),
            or(isNull(scheduledCashflows.businessId), eq(scheduledCashflows.businessId, 0)),
            inArray(scheduledCashflows.installmentPlanId, plans.map((plan) => plan.id)),
          ))
          .groupBy(scheduledCashflows.installmentPlanId, cashflowSettlements.dueDay)
      : [];
    const linkedByPlan = new Map<number, string[]>();
    for (const row of schedules) {
      const amounts = linkedByPlan.get(Number(row.planId)) ?? [];
      amounts.push(row.linked);
      linkedByPlan.set(Number(row.planId), amounts);
    }
    const ambiguous = new Set(plans.filter((plan) => plans.some((other) => other.id !== plan.id &&
      (normalizeV2(plan.keyword).forAI.includes(normalizeV2(other.keyword).forAI) || normalizeV2(other.keyword).forAI.includes(normalizeV2(plan.keyword).forAI)))).map((plan) => plan.id));
    const counts = await Promise.all(
      plans.map(async (plan) => {
        if (linkedByPlan.has(plan.id)) return 0;
        if (ambiguous.has(plan.id)) return 0;
        const pattern = `%${plan.keyword.replace(/[%_]/g, "")}%`;
        const [row] = await db
          .select({ amount: sql<string>`COALESCE(SUM(${expenses.amount}), 0)` })
          .from(expenses)
          .where(
            and(
              eq(expenses.userId, userId),
              eq(expenses.userType, userType),
              spendingRowSql,
              eq(expenses.category, INSTALLMENTS_CATEGORY),
              or(isNull(expenses.businessId), eq(expenses.businessId, 0)),
              gte(expenses.date, plan.createdAt),
              or(like(expenses.description, pattern), like(expenses.subCategory, pattern)),
            ),
          );
        return Number(row?.amount || 0);
      }),
    );
    return plans.map((plan, index) => {
      const monthlyAmount = Number(plan.monthlyAmount);
      return {
        id: plan.id,
        title: plan.title,
        keyword: plan.keyword,
        monthlyAmount,
        totalInstallments: plan.totalInstallments,
        ...(linkedByPlan.has(plan.id)
          ? installmentProgressFromLinked({ monthlyAmount, totalInstallments: plan.totalInstallments, paidBefore: plan.paidBefore }, linkedByPlan.get(plan.id)!)
          : ambiguous.has(plan.id)
            ? { ...installmentProgress({ monthlyAmount, totalInstallments: plan.totalInstallments, paidBefore: plan.paidBefore }, 0), countedBy: "ambiguous" as const }
            : installmentProgressFromRecorded({ monthlyAmount, totalInstallments: plan.totalInstallments, paidBefore: plan.paidBefore }, counts[index])),
      };
    });
  }),

  createInstallmentPlan: authedProcedure
    .input(
      z.object({
        title: z.string().trim().min(2).max(120),
        keyword: z.string().trim().min(2).max(60),
        monthlyAmount: z.number().positive().max(10_000_000),
        totalInstallments: z.number().int().min(1).max(600),
        paidBefore: z.number().int().min(0).max(600).default(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.paidBefore > input.totalInstallments) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "الأقساط المدفوعة أكتر من عدد الأقساط كله" });
      }
      await getDb().insert(installmentPlans).values({
        userId: ctx.user!.id,
        userType: ctx.user!.type,
        title: input.title,
        keyword: input.keyword,
        monthlyAmount: String(input.monthlyAmount),
        totalInstallments: input.totalInstallments,
        paidBefore: input.paidBefore,
      });
      return { success: true };
    }),

  deleteInstallmentPlan: authedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await getDb()
        .update(installmentPlans)
        .set({ status: "archived" })
        .where(
          and(
            eq(installmentPlans.id, input.id),
            eq(installmentPlans.userId, ctx.user!.id),
            eq(installmentPlans.userType, ctx.user!.type),
          ),
        );
      return { success: true };
    }),

  /**
   * "رمضان كلفني كام": personal spending between a season's dates, by category, with the
   * same season a year earlier. Refunds are stored negative, so they net here too.
   */
  getSeasonSpending: authedProcedure
    .input(z.object({ season: z.enum(SEASON_IDS), year: z.number().int().min(2000).max(2100).optional() }))
    .query(async ({ ctx, input }) => {
      const db = getDb();
      const userId = ctx.user!.id;
      const userType = ctx.user!.type;
      const range = input.year ? seasonRange(input.season, input.year) : latestSeasonRange(input.season);
      if (!range) {
        throw new TRPCError({ code: "NOT_FOUND", message: `مش لاقيين ${SEASON_LABELS[input.season]} في السنة دي` });
      }
      const spentIn = async (window: SeasonRange) =>
        db
          .select({
            category: expenses.category,
            amount: sql<string>`COALESCE(SUM(${expenses.amount}), 0)`,
            count: sql<number>`COUNT(*)`,
          })
          .from(expenses)
          .where(
            and(
              eq(expenses.userId, userId),
              eq(expenses.userType, userType),
              spendingRowSql,
              isNull(expenses.businessId),
              gte(expenses.date, window.start),
              lt(expenses.date, window.endExclusive),
            ),
          )
          .groupBy(expenses.category);

      const previousRange = seasonRange(input.season, Number(range.startDay.slice(0, 4)) - 1);
      const [rows, previousRows] = await Promise.all([
        spentIn(range),
        previousRange ? spentIn(previousRange) : Promise.resolve([]),
      ]);
      const byCategory = rows
        .map((row) => ({ category: row.category, amount: Number(row.amount), count: Number(row.count) }))
        .sort((a, b) => b.amount - a.amount);
      const netAmount = (groups: typeof rows) => groups.reduce((sum, row) => sum.plus(row.amount), new Decimal(0)).toNumber();
      const total = netAmount(rows);
      const previousTotal = netAmount(previousRows);
      return {
        season: range.season,
        label: range.label,
        startDay: range.startDay,
        endDay: range.endDay,
        total,
        count: byCategory.reduce((sum, row) => sum + row.count, 0),
        byCategory,
        previous: previousRange ? { startDay: previousRange.startDay, endDay: previousRange.endDay, total: previousTotal } : null,
      };
    }),

  getMonthSummary: authedProcedure
    .input(
      z.object({
        month: z.string().regex(/^\d{4}-\d{2}$/),
        salaryDay: z.number().min(1).max(31).optional().nullable(),
        /** The business in business mode; personal totals (rollup business 0) without it. */
        businessId: z.number().int().positive().nullable().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const db = getDb();
      const userId = ctx.user!.id;
      const userType = ctx.user!.type;
      // Rollups are read for this user only, so another user's business id finds nothing.
      const rollupBusiness = input.businessId ?? 0;

      const genRaw = await cacheGet(CacheKeys.cacheGen(userType, userId));
      const gen = genRaw ? parseInt(genRaw, 10) : 0;
      const cacheKey = `v2:summary:g${gen}:${userId}:${userType}:${input.month}:${input.salaryDay || 0}:b${rollupBusiness}`;

      return withCache(cacheKey, ledgerCacheTtl({ month: input.month }), async () => {
        const { getFinancialMonthDayRange } =
          await import("./services/financial-month");
        const period = getFinancialMonthDayRange(
          input.month,
          input.salaryDay,
        );

        const [summary] = await db
          .select({
            totalIncome: sql<string>`COALESCE(SUM(${expenseDailyRollups.income}), 0)`,
            totalExpense: sql<string>`COALESCE(SUM(${expenseDailyRollups.expense}), 0)`,
            totalTransfers: sql<string>`COALESCE(SUM(${expenseDailyRollups.transfer}), 0)`,
            totalInvestments: sql<string>`COALESCE(SUM(${expenseDailyRollups.investment}), 0)`,
            count: sql<number>`COALESCE(SUM(${expenseDailyRollups.txnCount}), 0)`,
          })
          .from(expenseDailyRollups)
          .where(
            and(
              eq(expenseDailyRollups.userId, userId),
              eq(expenseDailyRollups.userType, userType),
              eq(expenseDailyRollups.businessId, rollupBusiness),
              gte(expenseDailyRollups.day, period.startDay),
              lte(expenseDailyRollups.day, period.endDay),
            ),
          );

        const totalIncome = Number(summary?.totalIncome || 0);
        const totalExpense = Number(summary?.totalExpense || 0);

        return {
          totalIncome,
          totalExpense,
          totalTransfers: Number(summary?.totalTransfers || 0),
          totalInvestments: Number(summary?.totalInvestments || 0),
          netFlow: totalIncome - totalExpense,
          count: Number(summary?.count || 0),
        };
      });
    }),

  getMonthlyStats: authedProcedure
    .input(
      z.object({
        month: z.string().regex(/^\d{4}-\d{2}$/, "الشهر لازم يكون بصيغة YYYY-MM"),
        salaryDay: z.number().min(1).max(31).optional().nullable(),
        businessId: z.number().nullable().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const db = getDb();
      const userId = ctx.user!.id;
      const userType = ctx.user!.type;
      
      const bizFilter = input.businessId !== undefined ? input.businessId : null;
      const genRaw = await cacheGet(CacheKeys.cacheGen(userType, userId));
      const gen = genRaw ? parseInt(genRaw, 10) : 0;
      const cacheKey = CacheKeys.expenseStats(
        gen,
        userType,
        userId,
        input.month,
        input.salaryDay || 0,
        bizFilter ?? "all",
      ) + `:purpose:v2:${TAXONOMY_VERSION}`;
      
      return withCache(cacheKey, ledgerCacheTtl({ month: input.month }), async () => {
        const { getFinancialMonthDayRange, financialMonthKeyForDay } =
          await import("./services/financial-month");
        const currentPeriod = getFinancialMonthDayRange(
          input.month,
          input.salaryDay,
        );
        const startDate = currentPeriod.startUtc;
        const endDate = currentPeriod.endUtc;

        // Get user's first expense ever for date-aware analytics (uses expenses_owner_business_date_idx)
        const firstExpense = await db
          .select({ date: expenses.date })
          .from(expenses)
          .where(
            and(
              eq(expenses.userId, userId),
              eq(expenses.userType, userType),
              bizFilter === null
                ? isNull(expenses.businessId)
                : eq(expenses.businessId, bizFilter),
            ),
          )
          .orderBy(asc(expenses.date))
          .limit(1);

        const firstEntryMonth = firstExpense[0]?.date
          ? financialMonthKeyForDay(businessDateKey(firstExpense[0].date), input.salaryDay)
          : null;
        const userStartDate = safeDate(firstExpense[0]?.date, currentPeriod.startUtc);

        const startDay = currentPeriod.startDay;
        const endDay = currentPeriod.endDay;

        // 1. Rollups for current month
        const currentRollups = await db
          .select({
            day: expenseDailyRollups.day,
            income: expenseDailyRollups.income,
            expense: expenseDailyRollups.expense,
            automatedIncome: expenseDailyRollups.automatedIncome,
            automatedExpense: expenseDailyRollups.automatedExpense,
            txnCount: expenseDailyRollups.txnCount,
          })
          .from(expenseDailyRollups)
          .where(
            and(
              eq(expenseDailyRollups.userId, userId),
              eq(expenseDailyRollups.userType, userType),
              bizFilter === null
                ? eq(expenseDailyRollups.businessId, 0)
                : eq(expenseDailyRollups.businessId, bizFilter),
              gte(expenseDailyRollups.day, startDay),
              lte(expenseDailyRollups.day, endDay),
            ),
          );

        // Calculate previous period for trends
        const [currY, currM] = input.month.split("-").map(Number);
        const prevYear = currM === 1 ? currY - 1 : currY;
        const prevMonthNum = currM === 1 ? 12 : currM - 1;
        const prevMonthStr = `${prevYear}-${String(prevMonthNum).padStart(2, "0")}`;
        const prevPeriod = getFinancialMonthDayRange(prevMonthStr, input.salaryDay);
        const prevStartDate = prevPeriod.startUtc;
        const prevEndDate = prevPeriod.endUtc;

        // 2. Rollups for previous month
        const [prevSummary] = await db
          .select({
            prevIncome: sql<string>`COALESCE(SUM(${expenseDailyRollups.income}), 0)`,
            prevExpense: sql<string>`COALESCE(SUM(${expenseDailyRollups.expense}), 0)`,
          })
          .from(expenseDailyRollups)
          .where(
            and(
              eq(expenseDailyRollups.userId, userId),
              eq(expenseDailyRollups.userType, userType),
              bizFilter === null
                ? eq(expenseDailyRollups.businessId, 0)
                : eq(expenseDailyRollups.businessId, bizFilter),
              gte(expenseDailyRollups.day, prevPeriod.startDay),
              lte(expenseDailyRollups.day, prevPeriod.endDay),
            ),
          );

        let totalExpense = 0;
        let totalIncome = 0;
        let automatedExpense = 0;
        let automatedIncome = 0;
        let totalTxnCount = 0;

        const dayMap: Record<string, number> = {};
        const weekMap: Record<string, number> = {};
        const hourMap: Record<number, number> = {};
        const dayOfWeekMap: Record<string, number> = {};

        const dayNames = [
          "الأحد",
          "الإثنين",
          "الثلاثاء",
          "الأربعاء",
          "الخميس",
          "الجمعة",
          "السبت",
        ];

        for (const row of currentRollups) {
          const exp = Number(row.expense || 0);
          const inc = Number(row.income || 0);
          const aExp = Number(row.automatedExpense || 0);
          const aInc = Number(row.automatedIncome || 0);
          const cnt = Number(row.txnCount || 0);

          totalExpense += exp;
          totalIncome += inc;
          automatedExpense += aExp;
          automatedIncome += aInc;
          totalTxnCount += cnt;

          const dayStr = String(row.day);
          dayMap[dayStr] = (dayMap[dayStr] || 0) + exp;

          const d = new Date(dayStr);
          if (isValidDate(d)) {
            const weekNum = Math.ceil(d.getDate() / 7);
            const weekKey = `الأسبوع ${weekNum}`;
            weekMap[weekKey] = (weekMap[weekKey] || 0) + exp;

            const dow = dayNames[d.getDay()];
            dayOfWeekMap[dow] = (dayOfWeekMap[dow] || 0) + exp;
          }
        }

        const previousTotalExpense = Number(prevSummary?.prevExpense || 0);
        const previousTotalIncome = Number(prevSummary?.prevIncome || 0);

        const highestDay = Object.entries(dayMap).sort((a, b) => b[1] - a[1])[0];

        // 3. Category & subCategory breakdown using covering composite index
        const categoryRows = await db
          .select({
            ...statsCategoryColumns,
            totalAmount: sql<string>`COALESCE(SUM(${expenses.amount}), 0)`,
            count: sql<number>`COUNT(*)`,
          })
          .from(expenses)
          .where(
            and(
              eq(expenses.userId, userId),
              eq(expenses.userType, userType),
              gte(expenses.date, currentPeriod.startUtc),
              lt(expenses.date, currentPeriod.endUtc),
              bizFilter === null
                ? sql`(${expenses.businessId} IS NULL OR ${expenses.businessId} = 0)`
                : eq(expenses.businessId, bizFilter),
              sql`(${expenses.status} IS NULL OR ${expenses.status} = 'confirmed')`,
              spendingRowSql,
            ),
          )
          .groupBy(...statsCategoryGroup);

        const categoryMap: Record<string, { value: number; count: number }> = {};
        const subCategoryMap: Record<string, { value: number; count: number }> = {};

        for (const row of categoryRows) {
          const amt = Number(row.totalAmount || 0);
          const count = Number(row.count || 0);
          const categoryName = normalizeStatsCategory(row.category);

          if (!categoryMap[categoryName]) {
            categoryMap[categoryName] = { value: 0, count: 0 };
          }
          categoryMap[categoryName].value += amt;
          categoryMap[categoryName].count += count;

          if (row.subCategory && row.subCategory !== "عام") {
            if (!subCategoryMap[row.subCategory]) {
              subCategoryMap[row.subCategory] = { value: 0, count: 0 };
            }
            subCategoryMap[row.subCategory].value += amt;
            subCategoryMap[row.subCategory].count += count;
          }
        }

        // The month's items, for the hour heatmap here and the budget and electronic-payment
        // tabs on the client. Only the columns they read are loaded, so the whole month fits:
        // the latest 200 used to be taken, which under-counted any busy month. The bound is
        // a safety net far above a real month.
        const items = await db
          .select({
            id: expenses.id,
            amount: expenses.amount,
            type: expenses.type,
            category: expenses.category,
            subCategory: expenses.subCategory,
            description: expenses.description,
            rawText: expenses.rawText,
            source: expenses.source,
            date: expenses.date,
            movementKind: expenses.movementKind,
            movement: expenses.movement,
          })
          .from(expenses)
          .where(
            and(
              eq(expenses.userId, userId),
              eq(expenses.userType, userType),
              gte(expenses.date, currentPeriod.startUtc),
              lt(expenses.date, currentPeriod.endUtc),
              bizFilter === null
                ? sql`(${expenses.businessId} IS NULL OR ${expenses.businessId} = 0)`
                : eq(expenses.businessId, bizFilter),
              sql`(${expenses.status} IS NULL OR ${expenses.status} = 'confirmed')`,
            ),
          )
          .orderBy(desc(expenses.date))
          .limit(MONTH_ITEMS_BOUND);

        items.forEach((item) => {
          const d = safeDate(item.date, currentPeriod.startUtc);
          if (isValidDate(d)) {
            const hour = getCairoHour(d);
            hourMap[hour] = (hourMap[hour] || 0) + Number(item.amount);
          }
        });

      const categoryBreakdown = Object.entries(categoryMap).map(
        ([name, data]) => ({
          name,
          value: data.value,
          count: data.count,
          avg: data.count > 0 ? Math.round(data.value / data.count) : 0,
          percentage:
            totalExpense > 0
              ? Math.round((data.value / totalExpense) * 100)
              : 0,
        }),
      );

      const subCategoryBreakdown = Object.entries(subCategoryMap)
        .map(([name, data]) => ({
          name,
          value: data.value,
          count: data.count,
          avg: data.count > 0 ? Math.round(data.value / data.count) : 0,
          percentage:
            totalExpense > 0
              ? Math.round((data.value / totalExpense) * 100)
              : 0,
        }))
        .sort((a, b) => b.value - a.value);

      // Build children directly from SQL-aggregated categoryRows (§3.2 / Requirement 7)
      const categoryToChildren = new Map<string, Map<string, { value: number; count: number }>>();
      for (const row of categoryRows) {
        if (!row.subCategory || row.subCategory === "عام") continue;
        const catName = normalizeStatsCategory(row.category);
        const children = categoryToChildren.get(catName) ?? new Map();
        const child = children.get(row.subCategory) ?? { value: 0, count: 0 };
        child.value += Number(row.totalAmount || 0);
        child.count += Number(row.count || 0);
        children.set(row.subCategory, child);
        categoryToChildren.set(catName, children);
      }

      const sortedCategories = [...categoryBreakdown].sort(
        (a, b) => b.value - a.value,
      );
      const hierarchicalBreakdown = sortedCategories.map((main) => ({
        name: main.name,
        value: main.value,
        count: main.count,
        children: [...(categoryToChildren.get(main.name) ?? [])].map(([name, { value, count }]) => ({
          name, value, count,
          avg: count > 0 ? Math.round(value / count) : 0,
          percentage: totalExpense > 0 ? Math.round((value / totalExpense) * 100) : 0,
        })).sort((a, b) => b.value - a.value),
      }));

      const recurringHints = subCategoryBreakdown
        .filter(
          (s) =>
            s.count >= 2 &&
            ["اشتراك", "باقات", "قسط", "إنترنت", "كهرباء"].some((k) =>
              s.name.includes(k),
            ),
        )
        .slice(0, 8);

      // Day trend (Income vs Expense) from daily rollups
      const cashFlowMap: Record<string, { expense: number; income: number }> = {};
      for (const row of currentRollups) {
        const dateStr = String(row.day);
        cashFlowMap[dateStr] = {
          expense: Number(row.expense || 0),
          income: Number(row.income || 0),
        };
      }

      const dayTrend = Object.entries(cashFlowMap)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, data]) => ({
          date: date.slice(5),
          amount: data.expense,
          income: data.income,
        }));

      const today = new Date();
      const dailyAverage =
        totalExpense / dailyAverageDays(startDate, endDate, userStartDate, today);
      const previousNetFlow = previousTotalIncome - previousTotalExpense;
      // Day-matched weekly vs monthly comparison logic
      const getDayOfFinancialMonth = (d: Date, start: Date) => {
        return Math.max(1, Math.ceil((d.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)));
      };

      const currentDayNumber = Math.max(1, getDayOfFinancialMonth(today, startDate));
      let comparisonType: "weekly" | "monthly" = "monthly";
      let weekNumber = 1;
      let expenseChangePercent: number | null = null;

      if (currentDayNumber > 24) {
        comparisonType = "monthly";
        expenseChangePercent =
          previousTotalExpense > 0
            ? Math.round(
                ((totalExpense - previousTotalExpense) / previousTotalExpense) *
                  100,
              )
            : null;
      } else {
        comparisonType = "weekly";
        let startDay = 1;
        let endDay = 7;

        if (currentDayNumber > 21) {
          weekNumber = 4;
          startDay = 22;
          endDay = 28;
        } else if (currentDayNumber > 14) {
          weekNumber = 3;
          startDay = 15;
          endDay = 21;
        } else if (currentDayNumber > 7) {
          weekNumber = 2;
          startDay = 8;
          endDay = 14;
        } else {
          weekNumber = 1;
          startDay = 1;
          endDay = 7;
        }

        const currWeekStart = new Date(startDate);
        currWeekStart.setDate(currWeekStart.getDate() + (startDay - 1));
        const currWeekEnd = new Date(startDate);
        currWeekEnd.setDate(currWeekEnd.getDate() + (Math.min(endDay, currentDayNumber) - 1));
        const currWeekStartDay = toDayString(currWeekStart);
        const currWeekEndDay = toDayString(currWeekEnd);

        const currentWeekSum = currentRollups
          .filter((r) => {
            const dayStr = toDayString(r.day);
            return dayStr >= currWeekStartDay && dayStr <= currWeekEndDay;
          })
          .reduce((sum, r) => sum + Number(r.expense || 0), 0);

        // Previous week sum from rollups
        const prevWeekStart = new Date(prevStartDate);
        prevWeekStart.setDate(prevWeekStart.getDate() + (startDay - 1));
        const prevWeekEnd = new Date(prevStartDate);
        prevWeekEnd.setDate(prevWeekEnd.getDate() + (Math.min(endDay, currentDayNumber) - 1));

        const [prevWeekRollup] = await db
          .select({
            expense: sql<string>`COALESCE(SUM(${expenseDailyRollups.expense}), 0)`,
          })
          .from(expenseDailyRollups)
          .where(
            and(
              eq(expenseDailyRollups.userId, userId),
              eq(expenseDailyRollups.userType, userType),
              bizFilter === null
                ? eq(expenseDailyRollups.businessId, 0)
                : eq(expenseDailyRollups.businessId, bizFilter),
              gte(expenseDailyRollups.day, toDayString(prevWeekStart)),
              lte(expenseDailyRollups.day, toDayString(prevWeekEnd)),
            ),
          );

        const prevWeekSum = Number(prevWeekRollup?.expense || 0);

        expenseChangePercent = prevWeekSum > 0 ? Math.round(((currentWeekSum - prevWeekSum) / prevWeekSum) * 100) : null;
      }
      const incomeChangePercent =
        previousTotalIncome > 0
          ? Math.round(
              ((totalIncome - previousTotalIncome) / previousTotalIncome) * 100,
            )
          : null;

      const prevCategoryRows = await db
        .select({
          ...statsCategoryColumns,
          totalAmount: sql<string>`COALESCE(SUM(${expenses.amount}), 0)`,
        })
        .from(expenses)
        .where(
          and(
            eq(expenses.userId, userId),
            eq(expenses.userType, userType),
            gte(expenses.date, prevStartDate),
            lt(expenses.date, prevEndDate),
            bizFilter === null
              ? sql`(${expenses.businessId} IS NULL OR ${expenses.businessId} = 0)`
              : eq(expenses.businessId, bizFilter),
            sql`(${expenses.status} IS NULL OR ${expenses.status} = 'confirmed')`,
            spendingRowSql,
          ),
        )
        .groupBy(...statsCategoryGroup);

      const previousCategoryMap: Record<string, number> = {};
      const previousSubCategoryMap: Record<string, number> = {};
      for (const row of prevCategoryRows) {
        const amt = Number(row.totalAmount || 0);
        const categoryName = normalizeStatsCategory(row.category);
        previousCategoryMap[categoryName] =
          (previousCategoryMap[categoryName] || 0) + amt;
        if (row.subCategory) {
          previousSubCategoryMap[row.subCategory] =
            (previousSubCategoryMap[row.subCategory] || 0) + amt;
        }
      }
      const categoryChanges = sortedCategories.map((cat) => {
        const previous = previousCategoryMap[cat.name] || 0;
        return {
          name: cat.name,
          current: cat.value,
          previous,
          changePercent:
            previous > 0
              ? Math.round(((cat.value - previous) / previous) * 100)
              : null,
        };
      });
      const subCategoryChanges = subCategoryBreakdown.map((sub) => {
        const previous = previousSubCategoryMap[sub.name] || 0;
        return {
          name: sub.name,
          current: sub.value,
          previous,
          changePercent:
            previous > 0
              ? Math.round(((sub.value - previous) / previous) * 100)
              : null,
        };
      });
      const mostRecurringExpense =
        subCategoryBreakdown.slice().sort((a, b) => b.count - a.count)[0] ||
        null;

      // Calculate family/friends peer-to-peer tracking (both incoming and outgoing)
      const familyItems = await db
        .select()
        .from(expenses)
        .where(
          and(
            eq(expenses.userId, userId),
            eq(expenses.userType, userType),
            gte(expenses.date, currentPeriod.startUtc),
            lt(expenses.date, currentPeriod.endUtc),
            bizFilter === null
              ? sql`(${expenses.businessId} IS NULL OR ${expenses.businessId} = 0)`
              : eq(expenses.businessId, bizFilter),
            sql`(${expenses.status} IS NULL OR ${expenses.status} = 'confirmed')`,
            eq(expenses.category, "العائلة"),
          ),
        )
        .orderBy(desc(expenses.date));

      const familyMap: Record<
        string,
        { spent: number; received: number; transactions: any[] }
      > = {};
      familyItems.forEach((item) => {
        const person =
          item.subCategory && item.subCategory !== "عام"
            ? item.subCategory
            : "شخص آخر";
        if (!familyMap[person])
          familyMap[person] = { spent: 0, received: 0, transactions: [] };

        const amt = Number(item.amount);
        if (item.type === "expense") {
          familyMap[person].spent += amt;
        } else if (item.type === "income") {
          familyMap[person].received += amt;
        }
        familyMap[person].transactions.push(item);
      });

      const familyBreakdown = Object.entries(familyMap)
        .map(([person, data]) => ({
          person,
          spent: data.spent,
          received: data.received,
          netBalance: data.received - data.spent, // Positive means they owe us / we received more. Negative means we owe them / we spent more.
          transactions: data.transactions.sort(
            (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
          ),
        }))
        .sort((a, b) => Math.abs(b.netBalance) - Math.abs(a.netBalance));

      const flexCategories = new Set(DISCRETIONARY_CATEGORIES);
      const flexSpend = sortedCategories
        .filter((cat) => flexCategories.has(cat.name))
        .reduce((sum, cat) => sum + cat.value, 0);
      const flexPercent =
        totalExpense > 0 ? (flexSpend / totalExpense) * 100 : 0;
      const dailyAverageSpike =
        dayTrend.length > 0 ? totalExpense / dayTrend.length : 0;
      const hasSpike = dayTrend.some(
        (d) => d.amount > Math.max(500, dailyAverageSpike * 2.5),
      );

      const behaviorResult = calculateSpendingBehavior({
        totalExpense,
        totalIncome,
        flexPercent,
        hasSpike,
        categoryCount: sortedCategories.length,
      });
      const spendingBehavior = behaviorResult.behavior;

      return {
        structuredMonthlyBreakdown: {
          totalIncome,
          totalExpense,
          netFlow: totalIncome - totalExpense,
          previousTotalIncome,
          previousTotalExpense,
          previousNetFlow,
        },
        totalExpense,
        totalIncome,
        automatedExpense,
        automatedIncome,
        netFlow: totalIncome - totalExpense,
        totalTxnCount,
        count: items.length,
        dailyAverage,
        firstEntryMonth,
        categoryBreakdown: sortedCategories,
        purposeBreakdown: spendingPurposeBreakdown(categoryRows, prevCategoryRows),
        purposePeriod: {
          startDate: startDate.toISOString(),
          endDate: new Date(endDate.getTime() - 1).toISOString(),
          businessId: bizFilter ?? undefined,
        },
        subCategoryBreakdown,
        topCategories: sortedCategories.slice(0, 5),
        highestDay: highestDay
          ? { date: highestDay[0], amount: highestDay[1] }
          : null,
        weekBreakdown: Object.entries(weekMap).map(([name, amount]) => ({
          name,
          amount,
        })),
        dayTrend,
        hourTrend: Object.entries(hourMap)
          .map(([hour, amount]) => ({ hour: parseInt(hour), amount }))
          .sort((a, b) => a.hour - b.hour),
        dayOfWeekTrend: Object.entries(dayOfWeekMap).map(([name, amount]) => ({
          name,
          amount,
        })),
        hierarchicalBreakdown,
        familyBreakdown,
        recurringBreakdown: recurringHints,
        behavioralInsights: {
          topSpendingDay: highestDay
            ? { date: highestDay[0], amount: highestDay[1] }
            : null,
          mostRecurringExpense,
          expenseChangePercent,
          incomeChangePercent,
          spendingIncreased:
            expenseChangePercent === null ? null : expenseChangePercent > 0,
          spendingBehavior,
          spendingBehaviorLabelAr: behaviorResult.labelAr,
          spendingBehaviorLabelEn: behaviorResult.labelEn,
          comparisonType,
          weekNumber,
        },
        comparativeAnalysis: {
          previousMonth: {
            totalIncome: previousTotalIncome,
            totalExpense: previousTotalExpense,
            netFlow: previousNetFlow,
          },
          categoryChanges,
          subCategoryChanges,
          trend:
            expenseChangePercent === null
              ? "new"
              : expenseChangePercent > 0
                ? "up"
                : expenseChangePercent < 0
                  ? "down"
                  : "flat",
        },
        items,
      };
      });
    }),

  getYearlyStats: authedProcedure
    .input(
      z.object({
        year: z.string().regex(/^\d{4}$/, "السنة لازم تكون 4 أرقام"),
        salaryDay: z.number().int().min(1).max(31).optional().nullable(),
        businessId: z.number().int().positive().nullable().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const userId = ctx.user!.id;
      const userType = ctx.user!.type;
      const salaryDay = input.salaryDay && input.salaryDay > 1 ? input.salaryDay : null;
      const rollupBusiness = input.businessId ?? 0;

      const genRaw = await cacheGet(CacheKeys.cacheGen(userType, userId));
      const gen = genRaw ? parseInt(genRaw, 10) : 0;
      const cacheKey = `v2:yearly:g${gen}:${userType}:${userId}:${input.year}:sd${salaryDay ?? 0}:b${rollupBusiness}`;

      return withCache(cacheKey, ledgerCacheTtl({ year: input.year }), async () => {
        const { months, totalExpense, totalIncome, count } = await yearMonths({ userId, userType }, Number(input.year), salaryDay, rollupBusiness);

        const monthNames = [
          "يناير",
          "فبراير",
          "مارس",
          "إبريل",
          "مايو",
          "يونيو",
          "يوليو",
          "أغسطس",
          "سبتمبر",
          "أكتوبر",
          "نوفمبر",
          "ديسمبر",
        ];
        const monthlyData = months.map((month, index) => ({ month: monthNames[index], monthKey: month.monthKey, amount: month.expense, hasData: month.hasData }));

        return {
          totalExpense: totalExpense.toNumber(),
          totalIncome: totalIncome.toNumber(),
          netFlow: totalIncome.minus(totalExpense).toNumber(),
          count,
          monthlyData,
        };
      });
    }),

  getCategoryList: authedProcedure.query(async ({ ctx }) => {
    const db = getDb();
    const userId = ctx.user!.id;
    const userType = ctx.user!.type;
    return await db
      .select()
      .from(expenseCategories)
      .where(
        and(
          eq(expenseCategories.userId, userId),
          eq(expenseCategories.userType, userType),
        ),
      );
  }),

  createCategory: authedProcedure
    .input(
      z.object({
        name: z.string().min(1),
        icon: z.string().default("receipt"),
        color: z.string().default("#3b82f6"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = getDb();
      await db.insert(expenseCategories).values({
        userId: ctx.user!.id,
        userType: ctx.user!.type,
        name: input.name,
        icon: input.icon,
        color: input.color,
        isDefault: false,
      });
      return { success: true };
    }),

  getPendingClarifications: authedProcedure
    .query(async ({ ctx }) => {
      const db = getDb();
      const userId = ctx.user!.id;
      const userType = ctx.user!.type;

      const items = await db
        .select()
        .from(pendingClarifications)
        .where(
          and(
            eq(pendingClarifications.userId, userId),
            eq(pendingClarifications.userType, userType),
            eq(pendingClarifications.status, "pending"),
            sql`JSON_EXTRACT(${pendingClarifications.contextData}, '$.chatConversationId') IS NULL`,
          ),
        )
        .orderBy(desc(pendingClarifications.createdAt));

      return items;
    }),

  /** Drops a question the user does not want to answer; its entry stays unrecorded. */
  dismissClarification: authedProcedure
    .input(z.object({ clarificationId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const [result] = await getDb()
        .update(pendingClarifications)
        .set({ status: "ignored" })
        .where(
          and(
            eq(pendingClarifications.id, input.clarificationId),
            eq(pendingClarifications.userId, ctx.user!.id),
            eq(pendingClarifications.userType, ctx.user!.type),
            eq(pendingClarifications.status, "pending"),
            sql`JSON_EXTRACT(${pendingClarifications.contextData}, '$.chatConversationId') IS NULL`,
          ),
        );
      return { success: Number((result as { affectedRows?: number })?.affectedRows ?? 0) === 1 };
    }),

  /** "ليك وعليك": what each person owes the user and what the user owes them, from loans. */
  getDebtBalances: authedProcedure.query(async ({ ctx }) => {
    const { getDebtAndGam3eyaStanding } = await import("./services/debt-ledger");
    const { balances, gam3eya } = await getDebtAndGam3eyaStanding(ctx.user!.id, ctx.user!.type);
    return {
      balances,
      gam3eya,
      owedToYou: balances.filter((b) => b.balance > 0).reduce((sum, b) => sum + b.balance, 0),
      youOwe: balances.filter((b) => b.balance < 0).reduce((sum, b) => sum - b.balance, 0),
    };
  }),

  answerClarification: authedProcedure
    .input(
      z.object({
        clarificationId: z.number(),
        answer: z.string().min(1).max(200),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = getDb();
      const userId = ctx.user!.id;
      const userType = ctx.user!.type;

      // Ensure it belongs to user
      const [clarification] = await db
        .select()
        .from(pendingClarifications)
        .where(
          and(
            eq(pendingClarifications.id, input.clarificationId),
            eq(pendingClarifications.userId, userId),
            eq(pendingClarifications.userType, userType),
            inArray(pendingClarifications.status, ["pending", "resolved"]),
          ),
        );

      if (!clarification) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "طلب التوضيح غير موجود أو تمت معالجته بالفعل",
        });
      }

      const context = clarificationContext(clarification.contextData);
      if (clarification.status === "resolved") return replayClarification(context, input.answer);
      return answerByReading({ id: userId, type: userType as "oauth" | "local", plan: ctx.user!.plan ?? undefined }, input, clarification, context);
    }),
});
