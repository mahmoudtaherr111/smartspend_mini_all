/**
 * The ledger writer: how a row of `expenses` is added, changed or removed together with everything that has to move
 * with it (docs/decisions/0027-one-ledger-writer.md).
 *
 * A ledger write is more than the row. In the same transaction the daily rollup takes the row's delta
 * (`expense-rollups.ts`), the linked contact's transaction count follows it, a commitment the row paid toward is
 * reconciled or released (`coach/cashflows.ts`) and, for a save the user made, the streak moves. After the commit the
 * user's finance caches are invalidated, and new spending is checked against the budgets. Each procedure that
 * saved used to write these steps out itself; a new writer would have had to copy them and could miss one.
 *
 * What a row is (its kind, its direction and the other account of a move) is stored in columns this file writes and
 * nobody else (docs/decisions/0095): every statement that adds, changes or removes a row of `expenses` is here, which
 * `tests/ledger-one-writer.test.ts` holds. `parsed_metadata` keeps only details no total and no filter reads.
 *
 * Callers still decide what is written: the ownership of referenced wallets, businesses and contacts
 * (`assertEntityOwnership`), finding or creating the contact, and the category the taxonomy holds stay with them.
 */
import { kindForPurpose, TAXONOMY_VERSION } from "../../contracts/taxonomy";
import { purposeColumnsFor, selectPurpose, supersedeReading, withoutRepeatedReading, type SelectedPurpose } from "./recording/saved-reading";
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, isNull, not, sql, type SQL } from "drizzle-orm";
import { captureAiJobs, captureEvents, expenses, ledgerCommitmentJobs, localUsers, recordingActivityDaily, recordingSourceDaily, userContacts, userPurposeCounts, users, userWallets } from "../../db/schema";
import { resolveStoredPurposePair } from "../lib/understanding/reading-context";
import { idsOfNames, rememberFiling } from "../lib/capture/memory";
import { businessDateKey, businessDayRange } from "../lib/app-time";
import { CacheKeys } from "../lib/cache-keys";
import { createLogger } from "../lib/log";
import { cacheIncr } from "../lib/redis-client";
import { checkUserBudgetExceeded } from "../notification-engine";
import { db, getDb } from "../queries/connection";
import { reconcileSettlementsOf, releaseSettlementsOf } from "./coach/cashflows";
import { namesAccount, namesOtherPayment, statedPaymentMethod } from "./payment-evidence";
import { applyExpenseRollupDelta, expenseToRollupDelta, ledgerAmount, transferBusinessRollupsToPersonal } from "./expense-rollups";
import { invalidateFinanceUserCache } from "./finance-semantic-layer";
import { EXCLUDED_KINDS, financialBucket, financialMovement, movementColumns, movementOf, movementOfDirection, normalizeFinancialMovement, type MovementKind, type StoredMovement } from "../../contracts/ledger-movement";
import { addWalletDigits, atmCashSetting, cashAccountOf, setWalletSender, walletLinksOf } from "../lib/capture/wallet-links";
import { sameDigits } from "../lib/capture/wallet-choice";
import { getCaptureCatalog } from "../lib/capture/catalog";
import { isModelPromptVersion } from "../lib/capture/model-contract";
import { getSystemSettings } from "../lib/settings-cache";
import { dropSettled, forgetSettledBalances } from "./wallet-balance-now";
import { rememberIdentityContact } from "../lib/capture/identity-links";
import { closeSamePaymentOf, proposeSamePayments } from "../lib/capture/same-payment-question";
import { CATEGORIES } from "../../contracts/categories";
import { ExpenseInputLimits } from "../../contracts/constants";

const log = createLogger("ledger-writer");

export type LedgerTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type LedgerRow = typeof expenses.$inferSelect;

/** Whose ledger is written. */
export interface LedgerOwner {
  userId: number;
  userType: string;
}

/** One row to add. `amount` is a magnitude: the stored sign follows `type` and `direction` (`ledgerAmount`). */
export interface NewLedgerEntry {
  purpose?: SelectedPurpose;
  counterWalletId?: number | null;
  placeHint?: string | null;
  paymentMethod?: string | null;
  movementKind?: MovementKind;
  type: string;
  amount: number | string;
  direction?: "incoming" | "outgoing" | null;
  category: string;
  /** Empty means the category's general subcategory, "عام". */
  subCategory?: string | null;
  description: string;
  rawText?: string | null;
  source: string;
  date: Date;
  contactId?: number | null;
  classificationLogId?: number | null;
  /** Queue commitment matching in the same transaction as the payment. */
  matchCommitments?: boolean;
  businessId?: number | null;
  walletId?: number | null;
  /** The row is brought back as it was: without an account it stays without one, never moved to the hand cash. */
  keepWallet?: boolean;
  /** Principal entry id when this row is a linked bank fee. */
  parentExpenseId?: number | null;
  /** The caller's idempotency key, unique per user (`expenses_user_client_request_unique`). */
  clientRequestId?: string | null;
  /** Details of the entry. Its direction, kind and filing go to columns, so a client's `direction` or `financial` is not kept here. */
  parsedMetadata?: Record<string, unknown> | null;
}

/** What an edit changes; anything left undefined is kept. `amount` is a magnitude. */
export interface LedgerEntryChange {
  purpose?: SelectedPurpose;
  /** Internal post-save capture feedback; HTTP callers expose only the purpose-question contract. */
  capturePurpose?: string;
  captureCategoryResolved?: boolean;
  linkedFeeAmount?: number;
  counterWalletId?: number | null;
  direction?: "incoming" | "outgoing";
  movementKind?: MovementKind;
  type?: string;
  amount?: number;
  /** An expense whose money came back: stored negative (docs/decisions/0010-refunds-net-their-category.md). */
  refund?: boolean;
  category?: string;
  subCategory?: string;
  description?: string;
  rawText?: string;
  placeHint?: string | null;
  paymentMethod?: string | null;
  date?: Date;
  walletId?: number | null;
  businessId?: number | null;
  contactId?: number | null;
}

/** A write of a row that already exists under the same `clientRequestId`. */
export function isDuplicateEntryError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const errorObj = err as Record<string, unknown>;
  const cause = errorObj.cause as Record<string, unknown> | undefined;
  const code = errorObj.code || cause?.code;
  const errno = errorObj.errno || cause?.errno;
  const sqlState = String(errorObj.sqlState || cause?.sqlState || "");
  const message = String(errorObj.message || cause?.message || "");
  return (
    code === "ER_DUP_ENTRY" ||
    errno === 1062 ||
    sqlState === "23000" ||
    message.includes("ER_DUP_ENTRY") ||
    message.includes("Duplicate entry") ||
    message.includes("expenses_user_client_request_unique")
  );
}

/**
 * One stored row by its whole primary key, for writing a row already read in the transaction. By `id` and owner alone
 * MySQL may walk the owner's range instead, which in a small ledger locks the gap after the owner's last row, and with
 * it the next account's saves.
 */
export function ledgerRowKey(row: Pick<LedgerRow, "id" | "userId" | "userType" | "date">) {
  return and(eq(expenses.userId, row.userId), eq(expenses.userType, row.userType), eq(expenses.date, row.date), eq(expenses.id, row.id));
}

/** Common parent lock for money and referenced-wallet lifecycle mutations. */
export async function lockLedgerOwner(tx: LedgerTx, owner: LedgerOwner, missing: "UNAUTHORIZED" | "NOT_FOUND" = "UNAUTHORIZED"): Promise<void> {
  if (!["oauth", "local"].includes(owner.userType)) throw new TRPCError({ code: missing, message: "الحساب مش متاح. ادخل تاني." });
  const table = owner.userType === "oauth" ? users : localUsers;
  const [alive] = await tx.select({ id: table.id }).from(table).where(eq(table.id, owner.userId)).for("update");
  if (!alive) throw new TRPCError({ code: missing, message: missing === "NOT_FOUND" ? "العملية مش موجودة." : "الحساب مش متاح. ادخل تاني." });
}

export async function assertWalletsInTx(tx: LedgerTx, owner: LedgerOwner, ids: Array<number | null | undefined>): Promise<void> {
  if (ids.some((id) => id != null && (!Number.isSafeInteger(id) || id <= 0))) throw new TRPCError({ code: "BAD_REQUEST", message: "المحفظة لازم تكون اختيار صحيح من حسابك." });
  const wanted = [...new Set(ids.filter((id): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0))];
  if (!wanted.length) return;
  const rows = await tx.select({ id: userWallets.id }).from(userWallets).where(and(eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType), inArray(userWallets.id, wanted)));
  if (rows.length !== wanted.length) throw new TRPCError({ code: "BAD_REQUEST", message: "المحفظة مش موجودة في حسابك." });
}

/** The rows the user already saved under these idempotency keys. */
export async function ledgerEntriesByRequestId(owner: LedgerOwner, clientRequestIds: string[]): Promise<LedgerRow[]> {
  if (clientRequestIds.length === 0) return [];
  return getDb()
    .select()
    .from(expenses)
    .where(
      and(
        eq(expenses.userId, owner.userId),
        eq(expenses.userType, owner.userType),
        inArray(expenses.clientRequestId, clientRequestIds),
      ),
    );
}

/** An entry with its three columns worked out, before its account is settled. */
type ReadyEntry = Omit<NewLedgerEntry, "movementKind"> & StoredMovement;

const BANK_CAPTURE_SOURCES = new Set(["sms", "bank_sms", "email", "capture", "notification", "ios_shortcut"]);

function hasCardOrBankEvidence(entry: ReadyEntry): boolean {
  if (BANK_CAPTURE_SOURCES.has(entry.source)) return true;
  if ((entry.parsedMetadata as { capture?: unknown } | null)?.capture != null) return true;
  const stated = statedPaymentMethod(entry);
  return stated ? stated === "other" : namesOtherPayment(wordsOf(entry));
}

const wordsOf = (entry: Pick<NewLedgerEntry, "rawText" | "description">) => `${entry.rawText ?? ""} ${entry.description ?? ""}`;

function defaultsToHandCash(entry: ReadyEntry): boolean {
  if (entry.walletId != null || entry.keepWallet) return false;
  if (entry.businessId != null && entry.businessId !== 0) return false;
  if (financialBucket(entry) !== "expense" || movementOf(entry) !== "out") return false;
  return !hasCardOrBankEvidence(entry);
}

/**
 * Adds rows inside the caller's transaction: the rows, each one's rollup delta and its contact's count. Returns the
 * new ids in order. The streak is the caller's call (`bumpStreakInTx`).
 */
export async function insertLedgerEntriesInTx(tx: LedgerTx, owner: LedgerOwner, entries: NewLedgerEntry[]): Promise<number[]> {
  if (entries.length === 0) return [];
  await lockLedgerOwner(tx, owner);
  await assertWalletsInTx(tx, owner, entries.flatMap((entry) => [entry.walletId, entry.counterWalletId]));
  const financialEnabled = (await getSystemSettings(tx, { keys: ["capture_financial_version"], lock: true })).capture_financial_version === "cashflow-v1";
  const normalized = entries.map((input) => {
    const details: Record<string, unknown> = { ...input.parsedMetadata };
    const metadataDirection = details.direction;
    delete details.direction;
    delete details.financial;
    const direction = input.direction ?? (metadataDirection === "incoming" || metadataDirection === "outgoing" ? metadataDirection : input.type === "investment" ? "outgoing" as const : undefined);
    const withDirection = { ...input, direction, parsedMetadata: details };
    const entry = withDirection.purpose ? { ...withDirection, ...selectPurpose(withDirection.purpose, withDirection, withDirection.movementKind) } : withDirection;
    if (!financialEnabled) {
      if (entry.counterWalletId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "التحويل بين المحافظ لسه بيتجهز." });
      const capture = entry.parsedMetadata.capture as { details?: { promptVersion?: string } } | undefined;
      if (isModelCapture(capture?.details?.promptVersion)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "تسجيل رسايل البنك لسه بيتجهز." });
      return { ...entry, ...movementColumns({ type: entry.type, amount: ledgerAmount(entry.type, direction, entry.amount), direction }, null) };
    }
    const financial = normalizeFinancialMovement({ type: entry.type, amount: entry.amount, category: entry.category, subCategory: entry.subCategory, parsedMetadata: details, direction }, entry.movementKind);
    if (!financial) throw new TRPCError({ code: "BAD_REQUEST", message: "حدد حركة الفلوس داخلة ولا خارجة." });
    if (entry.counterWalletId && financial.financial.excluded) financial.financial.counterWalletId = entry.counterWalletId;
    if (entry.counterWalletId === entry.walletId && entry.walletId) throw new TRPCError({ code: "BAD_REQUEST", message: "اختار محفظتين مختلفتين للتحويل." });
    return { ...entry, type: financial.type, direction: financial.financial.movement === "in" ? "incoming" as const : "outgoing" as const,
      ...movementColumns(entry, financial.financial) };
  });
  // Money taken out of a machine lands in the person's cash, when they asked for it (decision 0069): the row moves
  // between the card or account and their cash account, out of the totals either way.
  if (financialEnabled && normalized.some((entry) => withdrawalWithoutCash(entry))) {
    const first = new Date(Math.min(...normalized.filter(withdrawalWithoutCash).map((entry) => new Date(entry.date).getTime())));
    const cash = await atmCashSetting(owner, tx) ? await cashAccountOf(tx, owner, true, first) : null;
    if (cash) {
      for (const entry of normalized) {
        if (withdrawalWithoutCash(entry) && entry.walletId !== cash) entry.counterWalletId = cash;
      }
    }
  }
  // Personal spending recorded without naming a wallet or card/bank evidence comes out of the person's hand-cash
  // account when they already have one (shown on the entry and changeable on edit).
  if (normalized.some(defaultsToHandCash)) {
    const handCash = await cashAccountOf(tx, owner, false);
    if (handCash) {
      const others = (await tx.select({ id: userWallets.id, name: userWallets.name }).from(userWallets)
        .where(and(eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType)))).filter((wallet) => wallet.id !== handCash).map((wallet) => wallet.name);
      for (const entry of normalized) {
        if (defaultsToHandCash(entry) && (statedPaymentMethod(entry) === "cash" || !namesAccount(wordsOf(entry), others))) entry.walletId = handCash;
      }
    }
  }
  // The recording time comes from the same clock as the balance times it is compared with (`wallet-balance-now.ts`),
  // not from the database session's.
  const createdAt = new Date();
  const values = normalized.map((entry) => {
    const purpose = entry.purpose ? { purposeVersion: TAXONOMY_VERSION, purposeCategoryId: entry.purpose.category, purposeSubId: entry.purpose.sub } : purposeColumnsFor(entry);
    return {
      createdAt,
      userId: owner.userId,
      userType: owner.userType,
      type: entry.type,
      amount: ledgerAmount(entry.type, entry.direction, entry.amount).toString(),
      category: entry.category,
      subCategory: entry.subCategory || "عام",
      ...purpose,
      movementKind: entry.movementKind,
      movement: entry.movement,
      counterWalletId: entry.counterWalletId,
      description: entry.description,
      rawText: entry.rawText ?? null,
      placeHint: entry.placeHint ?? null,
      paymentMethod: entry.paymentMethod ?? null,
      source: entry.source,
      parsedMetadata: withoutRepeatedReading(entry.parsedMetadata, purpose),
      contactId: entry.contactId ?? null,
      classificationLogId: entry.classificationLogId ?? null,
      businessId: entry.businessId || null,
      walletId: entry.walletId || null,
      parentExpenseId: entry.parentExpenseId ?? null,
      clientRequestId: entry.clientRequestId || null,
      date: entry.date,
    };
  });

  const [result] = await tx.insert(expenses).values(values);
  await forgetSettledBalances(tx, owner, values);
  // One INSERT of several rows takes consecutive ids from the first.
  const raw = result as { insertId?: number } | Array<{ insertId?: number }> | undefined;
  const firstId = Number((Array.isArray(raw) ? raw[0]?.insertId : raw?.insertId) ?? 0);
  if (!firstId) throw new Error("Ledger insert did not return an id");
  const ids = values.map((_, index) => firstId + index);
  const followups = entries.flatMap((entry, index) => entry.matchCommitments ? [{ ...owner, expenseId: ids[index] }] : []);
  if (followups.length) await tx.insert(ledgerCommitmentJobs).values(followups);

  for (const value of values) {
    await applyExpenseRollupDelta(
      tx,
      expenseToRollupDelta(
        {
          userId: owner.userId,
          userType: owner.userType,
          businessId: value.businessId,
          date: value.date,
          type: value.type,
          amount: value.amount,
          source: value.source,
          movementKind: value.movementKind,
          movement: value.movement,
        },
        1,
      ),
    );
  }

  const perContact = new Map<number, number>();
  for (const value of values) {
    if (value.contactId) perContact.set(value.contactId, (perContact.get(value.contactId) ?? 0) + 1);
  }
  for (const [contactId, count] of perContact) {
    await tx
      .update(userContacts)
      .set({ transactionCount: sql`${userContacts.transactionCount} + ${count}` })
      .where(and(eq(userContacts.id, contactId), eq(userContacts.userId, owner.userId), eq(userContacts.userType, owner.userType)));
  }

  await applyPurposeCountDeltasInTx(tx, owner, values.map((value) => ({ row: value, delta: 1 as const })));
  // Record Cairo recording-day activity and source counts without scanning `expenses.created_at`.
  const recordedDay = businessDateKey(createdAt);
  await tx
    .insert(recordingActivityDaily)
    .values({ day: recordedDay, userType: owner.userType, userId: owner.userId })
    .onDuplicateKeyUpdate({ set: { userId: sql`${recordingActivityDaily.userId}` } });
  const sourceCounts = new Map<string, number>();
  for (const value of values) {
    const src = (value.source || "manual").slice(0, 50);
    sourceCounts.set(src, (sourceCounts.get(src) ?? 0) + 1);
  }
  if (sourceCounts.size > 0) {
    await tx
      .insert(recordingSourceDaily)
      .values([...sourceCounts.entries()].map(([source, cnt]) => ({ day: recordedDay, source, cnt })))
      .onDuplicateKeyUpdate({ set: { cnt: sql`${recordingSourceDaily.cnt} + VALUES(${recordingSourceDaily.cnt})` } });
  }
  // The bank's message, or the person, may have written this very payment already: ask once whether it is the same.
  await proposeSamePayments(tx, owner, ids);

  return ids;
}

export type PurposeCountInput = {
  category: string;
  subCategory?: string | null;
  businessId?: number | null;
  purposeCategoryId?: string | null;
  purposeSubId?: string | null;
  purposeVersion?: string | null;
};

/** Maintains per-owner familiar purpose counts inside the ledger transaction so recording avoids scanning `expenses`. */
export async function applyPurposeCountDeltasInTx(
  tx: LedgerTx,
  owner: LedgerOwner,
  changes: Array<{ row: PurposeCountInput; delta: 1 | -1 }>,
): Promise<void> {
  const aggregated = new Map<string, { scope: "personal" | "business"; category: string; sub: string; delta: number }>();
  for (const { row, delta } of changes) {
    const resolved = resolveStoredPurposePair({
      category: row.category,
      subCategory: row.subCategory ?? null,
      purpose: {
        category: row.purposeCategoryId ?? null,
        sub: row.purposeSubId ?? null,
        version: row.purposeVersion ?? null,
      },
    });
    if (!resolved) continue;
    const scope = row.businessId ? "business" : "personal";
    const key = `${scope}\0${resolved.category}\0${resolved.sub}`;
    const existing = aggregated.get(key);
    if (existing) existing.delta += delta;
    else aggregated.set(key, { scope, category: resolved.category, sub: resolved.sub, delta });
  }
  for (const item of aggregated.values()) {
    if (item.delta > 0) {
      await tx.execute(sql`
        INSERT INTO user_purpose_counts (user_id, user_type, scope, purpose_category_id, purpose_sub_id, save_count)
        VALUES (${owner.userId}, ${owner.userType}, ${item.scope}, ${item.category}, ${item.sub}, ${item.delta})
        ON DUPLICATE KEY UPDATE save_count = save_count + VALUES(save_count)
      `);
    } else if (item.delta < 0) {
      const dec = Math.abs(item.delta);
      await tx
        .update(userPurposeCounts)
        .set({ saveCount: sql`GREATEST(${userPurposeCounts.saveCount} - ${dec}, 0)` })
        .where(
          and(
            eq(userPurposeCounts.userId, owner.userId),
            eq(userPurposeCounts.userType, owner.userType),
            eq(userPurposeCounts.scope, item.scope),
            eq(userPurposeCounts.purposeCategoryId, item.category),
            eq(userPurposeCounts.purposeSubId, item.sub),
          ),
        );
    }
  }
}

/**
 * Moves a deleted business's saved purpose counts from `'business'` scope to `'personal'` scope inside the caller's
 * transaction (companion to `transferBusinessRollupsToPersonal`). Must run BEFORE `expenses.business_id` is nulled.
 */
async function transferBusinessPurposeCountsToPersonal(
  tx: LedgerTx,
  owner: LedgerOwner,
  businessId: number,
): Promise<void> {
  const rows = await tx
    .select({
      category: expenses.category,
      subCategory: expenses.subCategory,
      businessId: expenses.businessId,
      purposeCategoryId: expenses.purposeCategoryId,
      purposeSubId: expenses.purposeSubId,
      purposeVersion: expenses.purposeVersion,
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.userId, owner.userId),
        eq(expenses.userType, owner.userType),
        eq(expenses.businessId, businessId),
      ),
    );
  if (rows.length === 0) return;
  await applyPurposeCountDeltasInTx(
    tx,
    owner,
    rows.flatMap((row) => [
      { row, delta: -1 as const },
      { row: { ...row, businessId: null }, delta: 1 as const },
    ]),
  );
}

/**
 * Moves the user's streak for a save they made: the same Cairo day keeps it, the next day adds one, a gap restarts
 * it. One UPDATE with CASE, so two saves at once cannot both read the old value.
 */
export async function bumpStreakInTx(tx: LedgerTx, owner: LedgerOwner): Promise<void> {
  const now = new Date();
  const today = businessDayRange(now);
  const yesterday = businessDayRange(new Date(today.start.getTime() - 1));
  const table = owner.userType === "oauth" ? users : localUsers;
  await tx
    .update(table)
    .set({
      currentStreak: sql`CASE
        WHEN ${table.lastStreakAt} >= ${today.start} AND ${table.lastStreakAt} < ${today.endExclusive} THEN ${table.currentStreak}
        WHEN ${table.lastStreakAt} >= ${yesterday.start} AND ${table.lastStreakAt} < ${today.start} THEN COALESCE(${table.currentStreak}, 0) + 1
        ELSE 1
      END`,
      highestStreak: sql`GREATEST(
        COALESCE(${table.highestStreak}, 0),
        CASE
          WHEN ${table.lastStreakAt} >= ${today.start} AND ${table.lastStreakAt} < ${today.endExclusive} THEN COALESCE(${table.currentStreak}, 0)
          WHEN ${table.lastStreakAt} >= ${yesterday.start} AND ${table.lastStreakAt} < ${today.start} THEN COALESCE(${table.currentStreak}, 0) + 1
          ELSE 1
        END
      )`,
      lastStreakAt: sql`CASE
        WHEN ${table.lastStreakAt} >= ${today.start} AND ${table.lastStreakAt} < ${today.endExclusive} THEN ${table.lastStreakAt}
        ELSE ${now}
      END`,
    })
    .where(eq(table.id, owner.userId));
}

/** Drops what is cached from the user's ledger: the month summaries and statistics, and the AI Center's facts. */
export async function invalidateLedgerCaches(userId: number | string, userType: string): Promise<void> {
  try {
    await cacheIncr(CacheKeys.cacheGen(userType, userId));
    await invalidateFinanceUserCache(userId, userType);
  } catch (err) {
    log.warn({ err, event: "ledger.cache_invalidation.failed", userId }, "Ledger cache invalidation failed");
  }
}

/**
 * After a committed write: the ledger caches are invalidated, and new spending is checked against the
 * user's budgets (in the background).
 */
export async function afterLedgerWrite(owner: LedgerOwner, options: { spending?: boolean } = {}): Promise<void> {
  await invalidateLedgerCaches(owner.userId, owner.userType);
  if (options.spending) {
    checkUserBudgetExceeded(owner.userId, owner.userType).catch((err) => {
      log.error({ err, event: "ledger.budget_check.failed", userId: owner.userId }, "Budget check failed");
    });
  }
}

/**
 * Saves one row: in one transaction the row, its rollup delta, its contact's count and (unless `countsForStreak` is
 * false) the streak; then `afterCommit`, then the caches and the budget check. A row already saved under the same
 * `clientRequestId` comes back as `existing` and nothing is written. Callers that do work before saving (creating a
 * contact) look the key up first with `ledgerEntriesByRequestId`.
 */
export async function createLedgerEntry(
  owner: LedgerOwner,
  entry: NewLedgerEntry,
  options: { countsForStreak?: boolean; afterCommit?: () => Promise<void> } = {},
): Promise<{ id: number | undefined; existing: LedgerRow | null }> {
  let id: number | undefined;
  try {
    await getDb().transaction(async (tx) => {
      [id] = await insertLedgerEntriesInTx(tx, owner, [entry]);
      if (options.countsForStreak !== false) await bumpStreakInTx(tx, owner);
    });
  } catch (err) {
    if (entry.clientRequestId && isDuplicateEntryError(err)) {
      const [existing] = await ledgerEntriesByRequestId(owner, [entry.clientRequestId]);
      if (existing) return { id: existing.id, existing };
    }
    throw err;
  }
  await options.afterCommit?.();
  const financial = normalizeFinancialMovement(entry, entry.movementKind);
  await afterLedgerWrite(owner, { spending: !!financial && !financial.financial.excluded && financial.type === "expense" });
  return { id, existing: null };
}

/**
 * Changes one row: locks it, keeps its stored sign in line with its kind and refund, reconciles what it paid toward,
 * and moves the rollup from the old values to the new ones. Then `afterCommit` and the caches. Throws NOT_FOUND for a
 * row that is not the user's.
 */
export async function updateLedgerEntry(
  owner: LedgerOwner,
  id: number,
  change: LedgerEntryChange,
  options: { afterCommit?: (before: LedgerRow) => Promise<void>; internal?: boolean } = {},
): Promise<LedgerRow> {
  const before = await getDb().transaction((tx) => updateLedgerEntryInTx(tx, owner, id, change, { internal: options.internal }));
  await options.afterCommit?.(before);
  await afterLedgerWrite(owner);
  return before;
}

/** Shared edit inside an existing owner transaction; the caller invalidates caches after commit. */
export async function updateLedgerEntryInTx(
  tx: LedgerTx,
  owner: LedgerOwner,
  id: number,
  change: LedgerEntryChange,
  options: { internal?: boolean } = {},
): Promise<LedgerRow> {
  const set: Partial<typeof expenses.$inferInsert> = {};
  if (change.type !== undefined) set.type = change.type;
  if (change.category !== undefined) set.category = change.category;
  if (change.subCategory !== undefined) set.subCategory = change.subCategory;
  if (change.description !== undefined) set.description = change.description;
  if (change.rawText !== undefined) set.rawText = change.rawText;
  if (change.placeHint !== undefined) set.placeHint = change.placeHint;
  if (change.paymentMethod !== undefined) set.paymentMethod = change.paymentMethod;
  if (change.date !== undefined) set.date = change.date;
  if (change.walletId !== undefined) set.walletId = change.walletId;
  if (change.businessId !== undefined) set.businessId = change.businessId;
  if (change.contactId !== undefined) set.contactId = change.contactId;

  const own = and(eq(expenses.id, id), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
  await lockLedgerOwner(tx, owner, "NOT_FOUND");
  const [row] = await tx.select().from(expenses).where(own).limit(1).for("update");
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "المصروف غير موجود" });
  await assertWalletsInTx(tx, owner, [change.walletId, change.counterWalletId]);
  if (change.contactId) {
    const [contact] = await tx.select({ id: userContacts.id }).from(userContacts).where(and(eq(userContacts.id, change.contactId), eq(userContacts.userId, owner.userId), eq(userContacts.userType, owner.userType)));
    if (!contact) throw new TRPCError({ code: "BAD_REQUEST", message: "الشخص مش موجود في حسابك." });
  }

  // The stored sign follows the kind and whether the money came back: a refund is a negative expense, anything
  // else is positive.
  if (change.amount !== undefined || change.type !== undefined || change.refund !== undefined) {
    const type = change.type ?? row.type;
    const wasRefund = row.type === "expense" && Number(row.amount) < 0;
    const refund = change.refund ?? wasRefund;
    set.amount = ledgerAmount(type, refund ? "incoming" : null, change.amount ?? Math.abs(Number(row.amount))).toString();
  }

  const financialEnabled = (await getSystemSettings(tx, { keys: ["capture_financial_version"], lock: true })).capture_financial_version === "cashflow-v1" || row.movementKind !== null;
  const wasRefundMovement = row.type === "expense" && Number(row.amount) < 0;
  const refundChanged = change.refund === true || (change.refund === false && wasRefundMovement);
  const sentKind = change.movementKind ?? (!refundChanged ? undefined : change.refund ? "refund" : (change.type ?? row.type) === "income" ? "income" : "spending");
  const direction = change.direction ?? (refundChanged ? (change.refund || change.type === "income" ? "incoming" : "outgoing")
    : change.type === "income" ? "incoming" : change.type === "expense" ? (Number(set.amount ?? row.amount) < 0 ? "incoming" : "outgoing")
      : change.type ? (movementOf(row) === "in" ? "incoming" : movementOf(row) === "out" ? "outgoing" : undefined) : undefined);
  // A chosen purpose decides the kind with the same rule everywhere (`kindForPurpose`): a transfer to a person filed
  // under groceries becomes spending, and groceries filed under "between my accounts" leaves the totals.
  const movement = direction === "incoming" ? "in" : direction === "outgoing" ? "out" : movementOf({ ...row, ...set });
  const kind = change.purpose
    ? kindForPurpose(change.purpose.category, change.purpose.sub, sentKind ?? financialMovement(row)?.kind, movement) ?? sentKind
    : sentKind;
  const financial = financialEnabled ? normalizeFinancialMovement({ ...row, ...set, direction }, kind) : null;
  if (financial) {
    if (change.counterWalletId !== undefined) {
      if (change.counterWalletId && financial.financial.excluded) financial.financial.counterWalletId = change.counterWalletId;
      else delete financial.financial.counterWalletId;
    }
    if (financial.financial.counterWalletId && financial.financial.counterWalletId === (change.walletId ?? row.walletId)) throw new TRPCError({ code: "BAD_REQUEST", message: "اختار محفظتين مختلفتين للتحويل." });
    set.type = financial.type;
    set.amount = ledgerAmount(financial.type, financial.financial.movement === "in" ? "incoming" : "outgoing", set.amount ?? row.amount).toString();
    Object.assign(set, movementColumns(financial, financial.financial));
  } else if (financialEnabled && (change.amount !== undefined || change.type !== undefined || change.direction !== undefined || change.movementKind !== undefined)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "حدد حركة الفلوس داخلة ولا خارجة." });
  }
  // A ledger whose kinds are not kept yet follows its type, sign and direction.
  if (!financialEnabled) set.movement = movementOf({ type: set.type ?? row.type, amount: set.amount ?? row.amount, movement: movementOfDirection(direction) ?? row.movement });

  const capturedMetadata = row.parsedMetadata as { capture?: { details?: Record<string, unknown> } } | null;
  // The person said which wallet a captured payment was from: the question is answered, and that wallet learns the
  // payment's source and digits, so the next payment of that card or wallet lands there on its own (decision 0063).
  const walletAnswered = !!change.walletId && capturedMetadata?.capture?.details?.walletPending === true;
  if (walletAnswered) {
    set.parsedMetadata = { ...(set.parsedMetadata as Record<string, unknown> | undefined ?? row.parsedMetadata as Record<string, unknown> | null),
      capture: { ...capturedMetadata!.capture, details: { ...capturedMetadata!.capture!.details, walletPending: false } } };
    await teachWalletSource(tx, owner, change.walletId!, capturedMetadata!.capture as { source?: unknown; details?: Record<string, unknown> });
  }
  if (change.purpose) Object.assign(set, selectPurpose(change.purpose, { ...row, ...set, direction }, financial?.financial.kind ?? kind));
  const purposeChanged = !!change.purpose && (set.purposeCategoryId !== row.purposeCategoryId || set.purposeSubId !== row.purposeSubId);
  const filingChanged = purposeChanged || (change.category !== undefined && change.category !== row.category) || (change.subCategory !== undefined && change.subCategory !== row.subCategory);
  if (capturedMetadata?.capture && (change.captureCategoryResolved || change.capturePurpose || filingChanged)) {
    set.parsedMetadata = { ...(set.parsedMetadata as Record<string, unknown> | undefined ?? row.parsedMetadata as Record<string, unknown> | null),
      capture: { ...capturedMetadata.capture, provisional: false, details: { ...capturedMetadata.capture.details,
        ...(walletAnswered ? { walletPending: false } : {}), categoryPending: false,
        ...(change.capturePurpose ? { purpose: change.capturePurpose.trim().slice(0, 200) } : {}) } } };
  }

  // Once the person refiles a row its reading speaks for it no more, even if the row is eventually filed back under
  // the same legacy pair. The reading itself stays with its recording log.
  const meaningChanged = financial && (financialMovement(row)?.kind !== financial.financial.kind ||
    financialMovement(row)?.movement !== financial.financial.movement);
  if (filingChanged || meaningChanged || (set.type !== undefined && set.type !== row.type)) {
    set.parsedMetadata = supersedeReading(set.parsedMetadata ?? row.parsedMetadata);
    if (!change.purpose) Object.assign(set, purposeColumnsFor({ ...row, ...set }));
  }
  await tx.update(expenses).set(set).where(ledgerRowKey(row));
  await forgetSettledBalances(tx, owner, [row, { ...row, ...set } as LedgerRow]);
  if (change.contactId !== undefined && change.contactId !== row.contactId) {
    if (row.contactId) await tx.update(userContacts).set({ transactionCount: sql`GREATEST(COALESCE(${userContacts.transactionCount}, 1) - 1, 0)` }).where(and(eq(userContacts.id, row.contactId), eq(userContacts.userId, owner.userId), eq(userContacts.userType, owner.userType)));
    if (change.contactId) await tx.update(userContacts).set({ transactionCount: sql`COALESCE(${userContacts.transactionCount}, 0) + 1` }).where(and(eq(userContacts.id, change.contactId), eq(userContacts.userId, owner.userId), eq(userContacts.userType, owner.userType)));
    await rememberIdentityContact(tx, owner, capturedMetadata?.capture?.details?.memoryKey, capturedMetadata?.capture?.details?.identityKind, change.contactId);
  }
  const feeChanged = await updateLinkedFeeInTx(tx, owner, row, change);
  await reconcileSettlementsOf(tx, owner, id);

  await applyExpenseRollupDelta(tx, expenseToRollupDelta(row, -1));
  const after = {
    ...row,
    ...set,
    amount: set.amount ?? row.amount,
    date: set.date ?? row.date,
    type: set.type ?? row.type,
  };
  await applyExpenseRollupDelta(tx, expenseToRollupDelta(after, 1));
  await applyPurposeCountDeltasInTx(tx, owner, [{ row, delta: -1 }, { row: after, delta: 1 }]);

  // A row recorded from a bank message that the user files elsewhere teaches where that merchant goes next time
  // (decision 0030). An edit that changes what the message read (amount, type, date, description, wallet, or a
  // non-pending category) marks the captured payment (and any adopted linked fee or parent) as user-corrected so bulk
  // undo leaves the bundle intact and the breaker counts it as a mistake.
  const captured = (row.parsedMetadata as { capture?: { eventId?: unknown } } | null)?.capture?.eventId;
  if (typeof captured === "number") {
    await tx.update(captureAiJobs).set({ notice: null }).where(and(eq(captureAiJobs.userId, owner.userId), eq(captureAiJobs.userType, owner.userType), eq(captureAiJobs.eventId, captured), isNull(captureAiJobs.noticeDeliveredAt)));
    if (!options.internal) {
      const details = capturedMetadata?.capture?.details;
      const amountChanged = set.amount !== undefined && Number(set.amount) !== Number(row.amount);
      const typeChanged = set.type !== undefined && set.type !== row.type;
      const dateChanged = set.date !== undefined && set.date.getTime() !== row.date.getTime();
      const descChanged = set.description !== undefined && set.description !== row.description;
      const walletChanged = set.walletId !== undefined && set.walletId !== row.walletId && details?.walletPending !== true;
      const nonPendingFilingChanged = filingChanged && details?.categoryPending !== true;
      if (amountChanged || typeChanged || dateChanged || meaningChanged || descChanged || walletChanged || nonPendingFilingChanged || feeChanged) {
        const [ev] = await tx
          .select({ kind: captureEvents.kind, linkedEventId: captureEvents.linkedEventId })
          .from(captureEvents)
          .where(and(
            eq(captureEvents.id, captured),
            eq(captureEvents.userId, owner.userId),
            eq(captureEvents.userType, owner.userType),
          ))
          .limit(1);
        const now = new Date();
        // `linked_event_id` is also used by refunds pointing at an earlier purchase; only adopted fee events share
        // `corrected_at` with their parent payment so purchases and refunds stay independent in the breaker and undo.
        const parentEventId = ev?.kind === "fee" && typeof ev.linkedEventId === "number" ? ev.linkedEventId : captured;
        const directIds = parentEventId === captured ? [captured] : [captured, parentEventId];
        await tx
          .update(captureEvents)
          .set({ correctedAt: now })
          .where(and(
            eq(captureEvents.userId, owner.userId),
            eq(captureEvents.userType, owner.userType),
            inArray(captureEvents.id, directIds),
            isNull(captureEvents.correctedAt),
          ));
        await tx
          .update(captureEvents)
          .set({ correctedAt: now })
          .where(and(
            eq(captureEvents.userId, owner.userId),
            eq(captureEvents.userType, owner.userType),
            eq(captureEvents.linkedEventId, parentEventId),
            eq(captureEvents.kind, "fee"),
            isNull(captureEvents.correctedAt),
          ));
      }
    }
  }
  if (typeof captured === "number" && ((set.category !== undefined && set.category !== row.category) || (set.subCategory !== undefined && set.subCategory !== row.subCategory))) {
    const [event] = await tx
      .select({ merchantKey: captureEvents.merchantKey })
      .from(captureEvents)
      .where(and(eq(captureEvents.id, captured), eq(captureEvents.userId, owner.userId), eq(captureEvents.userType, owner.userType)));
    const filing = idsOfNames(set.category ?? row.category, set.subCategory ?? row.subCategory);
    const privateKey = capturedMetadata?.capture?.details?.memoryKey;
    const memoryKey = typeof privateKey === "string" && /^[mp]:.{1,138}$/.test(privateKey) ? privateKey : event?.merchantKey ? `m:${event.merchantKey}`.slice(0, 140) : null;
    if (memoryKey && filing) await rememberFiling(tx, owner, memoryKey, filing);
  }
  return row;
}

/** A move of cash in or out of an account that names no cash account yet. */
function withdrawalWithoutCash(entry: { movementKind?: string | null; counterWalletId?: number | null }): boolean {
  return entry.movementKind === "cash_transfer" && !entry.counterWalletId;
}

/** What a rule or a repair may change of a stored row; an edit by the person goes through `updateLedgerEntry`. */
export type LedgerRowPatch = Partial<Pick<typeof expenses.$inferInsert,
  "type" | "amount" | "category" | "subCategory" | "purposeCategoryId" | "purposeSubId" | "purposeVersion"
  | "movementKind" | "movement" | "counterWalletId" | "date" | "parentExpenseId" | "clientRequestId" | "parsedMetadata">>;

/**
 * Writes a patch on a row already read under its owner's lock, and moves the daily totals and the familiar purposes
 * from the old values to the new ones. Returns the row as it is now.
 */
export async function patchLedgerRowInTx(tx: LedgerTx, row: LedgerRow, patch: LedgerRowPatch): Promise<LedgerRow> {
  const after: LedgerRow = { ...row, ...patch };
  await tx.update(expenses).set(patch).where(ledgerRowKey(row));
  await forgetSettledBalances(tx, row, [row, after]);
  if (after.type !== row.type || Number(after.amount) !== Number(row.amount) || after.movementKind !== row.movementKind || after.date.getTime() !== row.date.getTime()) {
    await applyExpenseRollupDelta(tx, expenseToRollupDelta(row, -1));
    await applyExpenseRollupDelta(tx, expenseToRollupDelta(after, 1));
  }
  await applyPurposeCountDeltasInTx(tx, row, [{ row, delta: -1 }, { row: after, delta: 1 }]);
  return after;
}

/**
 * Moves what is filed on one account, and the moves whose other side it is, to another account, or to none. A move
 * between the two is inside one account now, so it keeps no other side. Amounts and totals stay as they are.
 */
export async function moveWalletEntriesInTx(tx: LedgerTx, owner: LedgerOwner, fromId: number, intoId: number | null): Promise<void> {
  const mine = and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
  const otherSide = (walletId: number) => and(mine, inArray(expenses.movementKind, [...EXCLUDED_KINDS]), eq(expenses.counterWalletId, walletId));
  if (intoId !== null) await tx.update(expenses).set({ counterWalletId: null }).where(and(otherSide(intoId), eq(expenses.walletId, fromId)));
  await tx.update(expenses).set({ counterWalletId: intoId === null ? null : sql`IF(${expenses.walletId} <=> ${intoId}, NULL, ${intoId})` }).where(otherSide(fromId));
  await tx.update(expenses).set({ walletId: intoId }).where(and(mine, eq(expenses.walletId, fromId)));
  await dropSettled(tx, owner, intoId === null ? [fromId] : [fromId, intoId]);
}

/** Names another person, or nobody, on one person's entries; with `except`, the entries it matches keep theirs. */
export async function moveContactEntriesInTx(tx: LedgerTx, owner: LedgerOwner, fromId: number, intoId: number | null, except?: SQL): Promise<void> {
  await tx.update(expenses).set({ contactId: intoId })
    .where(and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType), eq(expenses.contactId, fromId), ...(except ? [not(except)] : [])));
}

/** A deleted business's entries become personal, with their daily totals and familiar purposes. */
export async function moveBusinessEntriesToPersonalInTx(tx: LedgerTx, owner: LedgerOwner, businessId: number): Promise<void> {
  await transferBusinessRollupsToPersonal(tx, owner.userId, owner.userType, businessId);
  await transferBusinessPurposeCountsToPersonal(tx, owner, businessId);
  await tx.update(expenses).set({ businessId: null })
    .where(and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType), eq(expenses.businessId, businessId)));
}

/**
 * The wallet takes the captured payment's sender and digits (decisions 0063 and 0069): the catalog source, or the
 * sender id the catalog does not know, where it has neither; the digits where it has none, else as one more card or
 * account of the same wallet (a debit card on its account, a renewed card).
 */
async function teachWalletSource(tx: LedgerTx, owner: LedgerOwner, walletId: number, capture: { source?: unknown; details?: Record<string, unknown> }): Promise<void> {
  const named = typeof capture.source === "string" && /^[a-z0-9_-]{1,60}$/.test(capture.source) ? capture.source : null;
  // A way to pay (InstaPay, Fawry) is never an account's sender: the account learns only the digits.
  const rail = named ? (await getCaptureCatalog()).sources.find((item) => item.slug === named)?.kind === "payment_network" : false;
  const source = rail ? null : named;
  const sender = !named && typeof capture.details?.sender === "string" ? capture.details.sender : null;
  // An account number may come with up to eight digits; accounts keep the last four.
  const digits = [capture.details?.cardSuffix, capture.details?.accountSuffix]
    .map((value) => (typeof value === "string" ? value.slice(-4) : null))
    .find((value): value is string => !!value && /^\d{3,4}$/.test(value)) ?? null;
  const own = and(eq(userWallets.id, walletId), eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType));
  const [wallet] = await tx.select({ source: userWallets.captureSourceSlug, digits: userWallets.lastFourDigits }).from(userWallets).where(own).limit(1);
  if (!wallet) return;
  if (source && !wallet.source) await tx.update(userWallets).set({ captureSourceSlug: source }).where(own);
  if (sender && !wallet.source && !(await walletLinksOf(owner, tx)).get(walletId)?.sender) await setWalletSender(tx, owner, walletId, sender);
  if (!digits) return;
  if (!wallet.digits) await tx.update(userWallets).set({ lastFourDigits: digits }).where(own);
  else if (!sameDigits(wallet.digits, digits)) await addWalletDigits(tx, owner, walletId, digits);
}

/** A row the capture model wrote (sms-v4 and later): its fee is a linked row and its kind is canonical. */
function isModelCapture(version: string | undefined): boolean {
  return isModelPromptVersion(version);
}

/** Bundle edits stay atomic. Bank-declared fee metadata remains immutable evidence for late-signal deduplication. Returns whether the fee amount changed. */
async function updateLinkedFeeInTx(tx: LedgerTx, owner: LedgerOwner, row: LedgerRow, change: LedgerEntryChange): Promise<boolean> {
  if (change.linkedFeeAmount === undefined && change.walletId === undefined && change.date === undefined) return false;
  const capture = (row.parsedMetadata as { capture?: { eventId?: unknown; parentExpenseId?: unknown; details?: { promptVersion?: string } } } | null)?.capture;
  if (change.linkedFeeAmount !== undefined && (!Number.isFinite(change.linkedFeeAmount) || change.linkedFeeAmount < 0 || change.linkedFeeAmount > ExpenseInputLimits.amountMax)) throw new TRPCError({ code: "BAD_REQUEST", message: "الرسوم لازم تكون مبلغ صحيح أو صفر." });
  if (typeof capture?.eventId !== "number" || capture.parentExpenseId || !isModelCapture(capture.details?.promptVersion)) {
    if (change.linkedFeeAmount !== undefined) throw new TRPCError({ code: "BAD_REQUEST", message: "عدّل الرسوم من العملية الأصلية." });
    return false;
  }
  const scope = and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType), eq(expenses.clientRequestId, `cap:e${capture.eventId}:fee`));
  const [child] = await tx.select().from(expenses).where(scope).for("update");
  if (child) {
    if (change.linkedFeeAmount === 0) {
      await deleteLedgerEntryInTx(tx, owner, child.id);
      return true;
    } else {
      const feeAmountChanged = change.linkedFeeAmount !== undefined && Number(change.linkedFeeAmount) !== Number(child.amount);
      await applyExpenseRollupDelta(tx, expenseToRollupDelta(child, -1));
      const after = { ...child, amount: change.linkedFeeAmount === undefined ? child.amount : String(change.linkedFeeAmount),
        date: change.date ?? child.date, walletId: change.walletId === undefined ? child.walletId : change.walletId };
      await tx.update(expenses).set({ amount: after.amount, date: after.date, walletId: after.walletId }).where(ledgerRowKey(child));
      await forgetSettledBalances(tx, owner, [child, after]);
      await reconcileSettlementsOf(tx, owner, child.id);
      await applyExpenseRollupDelta(tx, expenseToRollupDelta(after, 1));
      return feeAmountChanged;
    }
  } else if (change.linkedFeeAmount && change.linkedFeeAmount > 0) {
    const main = CATEGORIES.find((category) => category.id === "installments")!;
    const sub = main.subcategories.find((item) => item.id === "bank_fees")!;
    await insertLedgerEntriesInTx(tx, owner, [{ type: "expense", amount: change.linkedFeeAmount, category: main.name_ar, subCategory: sub.name_ar,
      description: sub.name_ar, source: "sms", date: change.date ?? row.date, walletId: change.walletId === undefined ? row.walletId : change.walletId,
      parentExpenseId: row.id,
      clientRequestId: `cap:e${capture.eventId}:fee`, parsedMetadata: { capture: { feeOfEventId: capture.eventId, parentExpenseId: row.id } } }]);
    return true;
  }
  return false;
}

/**
 * Removes one row: locks it, deletes it, makes what it paid toward unpaid again, backs out its rollup delta and lowers
 * its contact's count. Then `afterCommit` and the caches. Returns the removed row; throws NOT_FOUND for a row that is
 * not the user's.
 */
export async function deleteLedgerEntry(
  owner: LedgerOwner,
  id: number,
  options: { afterCommit?: (removed: LedgerRow) => Promise<void> } = {},
): Promise<LedgerRow> {
  const removed = await getDb().transaction((tx) => deleteLedgerEntryInTx(tx, owner, id));
  await options.afterCommit?.(removed);
  await afterLedgerWrite(owner);
  return removed;
}

/**
 * The fee rows of an entry: by the stored link, and by the key of its bank message. One lookup per index, since an OR of
 * the two reads the person's whole ledger. Plain reads: the owner is locked, so nobody else writes this ledger, and a
 * locking read that finds nothing would hold the gap the next account saves into.
 */
async function linkedFeeIdsInTx(tx: LedgerTx, owner: LedgerOwner, id: number, captureEventId: number | null): Promise<Set<number>> {
  const mine = and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
  const linked = await tx.select({ id: expenses.id }).from(expenses, { forceIndex: "expenses_owner_parent_idx" }).where(and(mine, eq(expenses.parentExpenseId, id)));
  const keyed = captureEventId === null ? [] : await tx.select({ id: expenses.id }).from(expenses, { forceIndex: "expenses_user_client_request_unique" })
    .where(and(mine, eq(expenses.clientRequestId, `cap:e${captureEventId}:fee`)));
  return new Set([...linked, ...keyed].map((fee) => fee.id));
}

/** Deletes with rollup/fee/tombstone effects inside the caller's transaction; invalidate caches after commit. */
export async function deleteLedgerEntryInTx(tx: LedgerTx, owner: LedgerOwner, id: number): Promise<LedgerRow> {
  const own = and(eq(expenses.id, id), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
  await lockLedgerOwner(tx, owner, "NOT_FOUND");
  const [row] = await tx.select().from(expenses).where(own).limit(1).for("update");
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "المصروف غير موجود" });

  await tx.delete(expenses).where(ledgerRowKey(row));
  await forgetSettledBalances(tx, owner, [row]);
  await closeSamePaymentOf(tx, owner, row);
  // A row recorded from a bank message leaves its event as a tombstone, so a late signal of the same payment does
  // not bring it back (decision 0029).
  const captured = (row.parsedMetadata as { capture?: { eventId?: unknown } } | null)?.capture?.eventId;
  for (const childId of await linkedFeeIdsInTx(tx, owner, row.id, typeof captured === "number" ? captured : null)) {
    await deleteLedgerEntryInTx(tx, owner, childId);
  }
  if (typeof captured === "number") {
    await tx.update(captureAiJobs).set({ notice: null }).where(and(eq(captureAiJobs.userId, owner.userId), eq(captureAiJobs.userType, owner.userType), eq(captureAiJobs.eventId, captured), isNull(captureAiJobs.noticeDeliveredAt)));
    await tx
      .update(captureEvents)
      .set({ status: "deleted", expenseId: null, resolvedAt: new Date() })
      .where(and(eq(captureEvents.id, captured), eq(captureEvents.userId, owner.userId), eq(captureEvents.userType, owner.userType)));
  }
  // What it paid toward a commitment is unpaid again (api/services/coach/cashflows.ts).
  await tx.delete(ledgerCommitmentJobs).where(and(eq(ledgerCommitmentJobs.expenseId, row.id),
    eq(ledgerCommitmentJobs.userId, owner.userId), eq(ledgerCommitmentJobs.userType, owner.userType)));
  await releaseSettlementsOf(tx, owner, [row.id]);
  await applyExpenseRollupDelta(tx, expenseToRollupDelta(row, -1));
  await applyPurposeCountDeltasInTx(tx, owner, [{ row, delta: -1 }]);

  if (row.contactId) {
    await tx
      .update(userContacts)
      .set({ transactionCount: sql`GREATEST(COALESCE(${userContacts.transactionCount}, 1) - 1, 0)` })
      .where(and(eq(userContacts.id, row.contactId), eq(userContacts.userId, owner.userId), eq(userContacts.userType, owner.userType)));
  }
  return row;
}
