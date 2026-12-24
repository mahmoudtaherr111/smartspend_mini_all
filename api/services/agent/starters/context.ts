/**
 * What the suggested questions are decided from: the month picture, the entries of this cycle and of the same days of
 * the one before, and a few facts about the account. Read by code, cached like every finance answer, and never a reason
 * for a turn to fail: when anything cannot be read the context is empty and only the basics are suggested.
 */
import { and, desc, eq, gte, isNull, like, lte, or } from "drizzle-orm";
import { expenses, localUsers, userBudgets, users } from "../../../../db/schema";
import { businessDateKey } from "../../../lib/app-time";
import { arabicDisplayName, canonicalCategoryId } from "../../../lib/category-registry";
import { createLogger } from "../../../lib/log";
import { db } from "../../../queries/connection";
import { financeCacheKey, withFinanceCache } from "../../finance-semantic-layer/cache";
import { financeRowCategoryName } from "../../finance-semantic-layer/category-matcher";
import { getMoneyPicture, type MoneyPicture } from "../../finance-semantic-layer/money-picture";
import { resolveFinancePeriod } from "../../finance-semantic-layer/period-resolver";
import { isSpendingRow } from "../../finance-semantic-layer/row-aggregators";
import { spendingRowSql } from "../../ledger-semantics";
import { comparableBefore } from "../../voice/brain/tools/money-query";

const log = createLogger("agent");

export interface StarterUser {
  userId: number;
  userType: "oauth" | "local";
}

/** One thing bought, as a suggestion's answer needs it. */
export interface StarterEntry {
  /** Cairo day, "2026-12-16". */
  day: string;
  amount: number;
  /** Registry id, the same grouping the month picture uses. */
  category: string;
  /** The entry's own words, without the bank's wording around the shop's name. */
  label: string;
  /** Recorded from a bank or wallet message, not typed or said by the person. */
  fromBank: boolean;
}

export interface StarterContext {
  user: StarterUser;
  today: string;
  picture: MoneyPicture | null;
  firstName: string | null;
  /** Spending entries of this cycle. */
  entries: StarterEntry[];
  /** Spending entries of the previous cycle over the same number of days. */
  before: StarterEntry[];
  /** Spending entries in all, counted up to five: whether the person has begun is all a suggestion asks. */
  totalEntries: number;
  /** Registry ids of the categories with an active budget over all of them (one for groceries alone leaves food open). */
  budgetCategories: string[];
  hasBankEntry: boolean;
}

const personalConfirmed = (user: StarterUser) => [
  eq(expenses.userId, user.userId),
  eq(expenses.userType, user.userType),
  or(isNull(expenses.businessId), eq(expenses.businessId, 0)),
  or(isNull(expenses.status), eq(expenses.status, "confirmed")),
];

/** «شراء · ANTHROPIC* CLAUDE SUB · QNB» is «ANTHROPIC* CLAUDE SUB» to the person who reads it. */
export function entryLabel(description: string | null | undefined, category: string, fromBank: boolean): string {
  const parts = String(description ?? "").split("·").map((part) => part.trim()).filter(Boolean);
  if (fromBank && parts.length > 1 && /^(?:شراء|دفع)/.test(parts[0])) parts.shift();
  return (fromBank ? parts[0] : parts.join(" · ")) || arabicDisplayName(category);
}

async function loadEntries(user: StarterUser, from: Date, to: Date): Promise<StarterEntry[]> {
  const key = financeCacheKey(user.userId, user.userType, "starter_entries", businessDateKey(from), businessDateKey(to));
  return withFinanceCache(key, 5 * 60, async () => {
    const rows = await db
      .select({
        type: expenses.type,
        amount: expenses.amount,
        category: expenses.category,
        subCategory: expenses.subCategory,
        purposeCategoryId: expenses.purposeCategoryId,
        purposeSubId: expenses.purposeSubId,
        purposeVersion: expenses.purposeVersion,
        movementKind: expenses.movementKind,
        movement: expenses.movement,
        description: expenses.description,
        source: expenses.source,
        date: expenses.date,
      })
      .from(expenses)
      .where(and(...personalConfirmed(user), gte(expenses.date, from), lte(expenses.date, to)))
      .orderBy(desc(expenses.date))
      .limit(10_000);
    return rows.filter(isSpendingRow).map((row): StarterEntry => {
      const category = canonicalCategoryId(financeRowCategoryName(row));
      const fromBank = row.source === "sms";
      return {
        day: businessDateKey(new Date(row.date)),
        amount: Number(row.amount) || 0,
        category,
        label: entryLabel(row.description, category, fromBank),
        fromBank,
      };
    });
  });
}

/** Two probes that stop at the first rows they need. Every entry recorded from a bank message carries its event's key. */
async function loadTotals(user: StarterUser): Promise<{ spending: number; bank: number }> {
  return withFinanceCache(financeCacheKey(user.userId, user.userType, "starter_totals"), 5 * 60, async () => {
    const mine = and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType));
    const [spending, bank] = await Promise.all([
      db.select({ id: expenses.id }).from(expenses).where(and(mine, isNull(expenses.businessId), eq(expenses.status, "confirmed"), spendingRowSql)).limit(5),
      db.select({ id: expenses.id }).from(expenses, { forceIndex: "expenses_user_client_request_unique" }).where(and(mine, like(expenses.clientRequestId, "cap:e%"))).limit(1),
    ]);
    return { spending: spending.length, bank: bank.length };
  });
}

/** A budget is not a ledger write, so this is not cached: one just made must stop the offer to make it. */
async function loadBudgetCategories(user: StarterUser): Promise<string[]> {
  const rows = await db
    .select({ category: userBudgets.category, metadata: userBudgets.metadata })
    .from(userBudgets)
    .where(and(eq(userBudgets.userId, user.userId), eq(userBudgets.userType, user.userType), eq(userBudgets.status, "active")));
  return rows.flatMap((row) => {
    const part = (row.metadata as { purposeCategoryId?: unknown } | null)?.purposeCategoryId;
    return row.category && !part ? [canonicalCategoryId(row.category)] : [];
  });
}

async function loadFirstName(user: StarterUser): Promise<string | null> {
  return withFinanceCache(financeCacheKey(user.userId, user.userType, "starter_name"), 60 * 60, async () => {
    const table = user.userType === "oauth" ? users : localUsers;
    const [row] = await db.select({ name: table.name }).from(table).where(eq(table.id, user.userId)).limit(1);
    const first = String(row?.name ?? "").trim().split(/\s+/)[0];
    return first && first.length <= 30 ? first : null;
  });
}

export function emptyStarterContext(user: StarterUser, now: Date): StarterContext {
  return {
    user,
    today: businessDateKey(now),
    picture: null,
    firstName: null,
    entries: [],
    before: [],
    totalEntries: 0,
    budgetCategories: [],
    hasBankEntry: false,
  };
}

export async function loadStarterContext(user: StarterUser, now = new Date()): Promise<StarterContext> {
  try {
    const picture = await getMoneyPicture(user, now);
    const finance = { ...user, salaryDay: picture.period.salaryDay, referenceDate: now };
    const previous = comparableBefore({ period: "salary_cycle" }, finance).input;
    const earlier = resolveFinancePeriod(previous, finance);
    const cycle = resolveFinancePeriod({ period: "custom", startDate: picture.period.start, endDate: picture.period.end }, finance);
    const [rows, totals, budgetCategories, firstName] = await Promise.all([
      loadEntries(user, earlier.startDate, cycle.endDate),
      loadTotals(user),
      loadBudgetCategories(user),
      loadFirstName(user),
    ]);
    const beforeEnd = businessDateKey(earlier.endDate);
    return {
      ...emptyStarterContext(user, now),
      picture,
      firstName,
      entries: rows.filter((row) => row.day >= picture.period.start),
      before: rows.filter((row) => row.day <= beforeEnd && row.day < picture.period.start),
      totalEntries: totals.spending,
      budgetCategories,
      hasBankEntry: totals.bank > 0,
    };
  } catch (error) {
    log.warn({ err: error, event: "agent.starter_context_failed" }, "The suggestions' facts could not be loaded");
    return emptyStarterContext(user, now);
  }
}
