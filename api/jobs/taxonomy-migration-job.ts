/**
 * Moves stored rows to the current taxonomy (`contracts/categories.ts`).
 *
 * The 2026-09 taxonomy merged three categories (خدمات سيارات، خدمات رقمية، التزامات
 * وجمعيات), moved subcategories between categories, and retyped money movements that were
 * booked as spending or income — gam3eya payments, loans, ATM withdrawals — as transfers
 * (docs/decisions/0008-money-movements-and-taxonomy.md). `LEGACY_TAXONOMY` says where
 * each old pair lives now; this job applies it to what is already stored.
 *
 * It is application code rather than an SQL migration because a retyped row moves money
 * between the columns of `expense_daily_rollups`, and those are keyed by the Cairo
 * business day that `api/services/expense-rollups.ts` computes — SQL date functions on
 * the stored instant would bucket by UTC and corrupt the rollups.
 *
 * Each run handles a bounded batch and is safe to repeat. Once a run finds nothing, the scheduled job
 * stops reading the ledger until a rule changes (`runScheduledTaxonomyMigration`); new rows are filed
 * on the current taxonomy when they are written.
 * Every changed expense keeps its old values in `parsed_metadata.legacy_taxonomy`; the
 * rollback is to restore them from there (and reverse the rollup delta the same way).
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { financialMovement, normalizeFinancialMovement } from "../../contracts/ledger-movement";
import { purposeColumnsFor } from "../services/recording/saved-reading";
import { applyPurposeCountDeltasInTx, ledgerRowKey } from "../services/ledger-writer";
import { getSystemSettings, invalidateSettingsCache } from "../lib/settings-cache";
import { db } from "../queries/connection";
import {
  expenses,
  systemSettings,
  userBudgets,
  userCorrectionRules,
  userDictionaries,
} from "../../db/schema";
import {
  LEGACY_TAXONOMY,
  resolveLegacyTaxonomy,
  type LegacyTaxonomyResult,
} from "../../contracts/categories";
import { applyExpenseRollupDelta, expenseToRollupDelta, ledgerAmount } from "../services/expense-rollups";
import { bumpFinanceCacheGen } from "../services/finance-semantic-layer";
import { createLogger } from "../lib/log";

const log = createLogger("taxonomy-migration");

export interface StoredTaxonomyRow {
  parsedMetadata?: unknown;
  category: string;
  subCategory: string | null;
  type: string;
}

export interface TaxonomyRowChange {
  category: string;
  subCategory: string;
  type: string;
  /** Set when the row became a transfer, so the list shows which way it moved. */
  direction?: "incoming" | "outgoing";
}

/**
 * What a stored row becomes, or null when it is already current. Pure, so the mapping
 * can be tested without a database.
 */
export function planTaxonomyChange(row: StoredTaxonomyRow): TaxonomyRowChange | null {
  const resolved: LegacyTaxonomyResult | null = resolveLegacyTaxonomy(row.category, row.subCategory, row.type);
  if (!resolved) return null;
  const change: TaxonomyRowChange = {
    category: resolved.category,
    subCategory: resolved.subCategory,
    type: financialMovement(row) ? row.type : resolved.type ?? row.type,
    ...(resolved.direction ? { direction: resolved.direction } : {}),
  };
  const unchanged =
    change.category === row.category &&
    change.subCategory === (row.subCategory ?? "") &&
    change.type === row.type;
  return unchanged ? null : change;
}

/** A WHERE clause that finds the rows some legacy rule still applies to. */
function legacyRowFilter(
  categoryColumn: typeof expenses.category,
  subColumn: typeof expenses.subCategory,
  typeColumn?: typeof expenses.type,
  ledger = false,
): SQL {
  const clauses: SQL[] = [];
  for (const rule of LEGACY_TAXONOMY) {
    const parts: SQL[] = [eq(categoryColumn, rule.from.category)];
    if (rule.from.sub !== "*") parts.push(eq(subColumn, rule.from.sub));
    const identity =
      rule.from.category === rule.to.category && rule.from.sub === rule.to.sub;
    if (identity) {
      // A pair that stays where it is only changes when it was booked as spending or income.
      if (!typeColumn) continue;
      parts.push(inArray(typeColumn, ["expense", "income"]));
      if (ledger) parts.push(sql`COALESCE(JSON_EXTRACT(${expenses.parsedMetadata}, '$.financial.version'), 0) <> 1`);
    }
    clauses.push(and(...parts) as SQL);
  }
  return or(...clauses) as SQL;
}

function withLegacy(metadata: unknown, row: StoredTaxonomyRow, change: TaxonomyRowChange): Record<string, unknown> {
  const base = metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? { ...(metadata as Record<string, unknown>) }
    : {};
  // The first migration of a row keeps the original values; a later one does not overwrite them.
  if (!base.legacy_taxonomy) {
    base.legacy_taxonomy = { category: row.category, subCategory: row.subCategory, type: row.type };
  }
  if (change.direction && !base.direction) base.direction = change.direction;
  return base;
}

/** The setting that says every stored row was found current for this set of rules. */
const DONE_KEY = "taxonomy_migrated_rules";
/** Changes with any rule, so a new rule runs the job again until it finds nothing. */
const RULES = createHash("sha256").update(JSON.stringify(LEGACY_TAXONOMY)).digest("hex").slice(0, 16);

/**
 * The scheduled run. Finding nothing means reading every row of the ledger, so once a pass finds nothing the job
 * remembers it for this set of rules and reads the ledger no more.
 */
export async function runScheduledTaxonomyMigration(): Promise<"already_done" | "done" | "more"> {
  if ((await getSystemSettings())[DONE_KEY] === RULES) return "already_done";
  const moved = await runTaxonomyMigrationJob();
  if (moved.expenses + moved.dictionaries + moved.corrections + moved.budgets > 0) return "more";
  await db.insert(systemSettings).values({ key: DONE_KEY, value: RULES }).onDuplicateKeyUpdate({ set: { value: RULES } });
  await invalidateSettingsCache();
  log.info({ event: "taxonomy.migration_done", rules: RULES }, "Every stored row is on the current taxonomy");
  return "done";
}

export async function runTaxonomyMigrationJob(batchSize = 500): Promise<{
  expenses: number;
  dictionaries: number;
  corrections: number;
  budgets: number;
}> {
  const rows = await db
    .select({
      id: expenses.id,
      userId: expenses.userId,
      userType: expenses.userType,
      businessId: expenses.businessId,
      date: expenses.date,
      type: expenses.type,
      amount: expenses.amount,
      category: expenses.category,
      subCategory: expenses.subCategory,
      source: expenses.source,
      status: expenses.status,
      parsedMetadata: expenses.parsedMetadata,
    })
    .from(expenses)
    .where(legacyRowFilter(expenses.category, expenses.subCategory, expenses.type, true))
    .limit(batchSize);

  const touchedUsers = new Map<string, { userId: number; userType: string }>();
  let migratedExpenses = 0;

  for (const row of rows) {
    const changed = await db.transaction(async (tx) => {
      const own = and(eq(expenses.id, row.id), eq(expenses.userId, row.userId), eq(expenses.userType, row.userType));
      const [current] = await tx.select().from(expenses).where(own).for("update");
      if (!current) return false;
      const change = planTaxonomyChange(current);
      if (!change) return false;
      const metadata = withLegacy(current.parsedMetadata, current, change);
      const mode = (await getSystemSettings(tx, { keys: ["capture_financial_version"], lock: true })).capture_financial_version;
      const financial = mode === "cashflow-v1" || financialMovement(current)
        ? normalizeFinancialMovement({ ...current, ...change, parsedMetadata: metadata, direction: String(metadata.direction ?? change.direction ?? "") }) : null;
      if (financial) {
        metadata.financial = financial.financial;
        metadata.direction = financial.financial.movement === "in" ? "incoming" : "outgoing";
      }
      const after = { ...current, category: change.category, subCategory: change.subCategory,
        type: financial?.type ?? change.type,
        amount: financial ? ledgerAmount(financial.type, financial.financial.movement === "in" ? "incoming" : "outgoing", current.amount).toString() : current.amount,
        parsedMetadata: metadata };
      const nextPurpose = purposeColumnsFor(after);
      await tx.update(expenses).set({ ...nextPurpose, category: after.category, subCategory: after.subCategory, type: after.type, amount: after.amount, parsedMetadata: metadata }).where(ledgerRowKey(current));
      await applyExpenseRollupDelta(tx, expenseToRollupDelta(current, -1));
      await applyExpenseRollupDelta(tx, expenseToRollupDelta(after, 1));
      await applyPurposeCountDeltasInTx(tx, { userId: current.userId, userType: current.userType }, [
        { row: current, delta: -1 },
        { row: { ...after, ...nextPurpose }, delta: 1 },
      ]);
      return true;
    });
    if (!changed) continue;

    migratedExpenses++;
    touchedUsers.set(`${row.userType}:${row.userId}`, { userId: row.userId, userType: row.userType });
  }

  for (const user of touchedUsers.values()) {
    await bumpFinanceCacheGen(user.userId, user.userType as "oauth" | "local").catch(() => undefined);
  }

  const dictionaries = await migrateUserDictionaries(batchSize);
  const corrections = await migrateCorrectionRules(batchSize);
  const budgets = await migrateBudgets(batchSize);

  if (migratedExpenses + dictionaries + corrections + budgets > 0) {
    log.info(
      { event: "taxonomy.migrated", expenses: migratedExpenses, dictionaries, corrections, budgets },
      "Stored rows moved to the current taxonomy",
    );
  }
  return { expenses: migratedExpenses, dictionaries, corrections, budgets };
}

async function migrateUserDictionaries(batchSize: number): Promise<number> {
  const rows = await db
    .select({
      id: userDictionaries.id,
      category: userDictionaries.category,
      subCategory: userDictionaries.subCategory,
    })
    .from(userDictionaries)
    .where(legacyRowFilter(userDictionaries.category as never, userDictionaries.subCategory as never))
    .limit(batchSize);
  let count = 0;
  for (const row of rows) {
    // A taught word has no type of its own; the retype rules do not apply to it.
    const change = planTaxonomyChange({ ...row, type: "transfer" });
    if (!change) continue;
    await db
      .update(userDictionaries)
      .set({ category: change.category, subCategory: change.subCategory })
      .where(eq(userDictionaries.id, row.id));
    count++;
  }
  return count;
}

async function migrateCorrectionRules(batchSize: number): Promise<number> {
  const rows = await db
    .select({
      id: userCorrectionRules.id,
      category: userCorrectionRules.category,
      subCategory: userCorrectionRules.subCategory,
      type: userCorrectionRules.type,
    })
    .from(userCorrectionRules)
    .where(
      legacyRowFilter(
        userCorrectionRules.category as never,
        userCorrectionRules.subCategory as never,
        userCorrectionRules.type as never,
      ),
    )
    .limit(batchSize);
  let count = 0;
  for (const row of rows) {
    const change = planTaxonomyChange(row);
    if (!change) continue;
    await db
      .update(userCorrectionRules)
      .set({ category: change.category, subCategory: change.subCategory, type: change.type })
      .where(eq(userCorrectionRules.id, row.id));
    count++;
  }
  return count;
}

async function migrateBudgets(batchSize: number): Promise<number> {
  // A budget names a category only; a retired category moves to where most of it went.
  const retired = LEGACY_TAXONOMY.filter((rule) => rule.from.sub === "*");
  const names = retired.map((rule) => rule.from.category);
  if (names.length === 0) return 0;
  const rows = await db
    .select({ id: userBudgets.id, category: userBudgets.category })
    .from(userBudgets)
    .where(inArray(userBudgets.category, names))
    .limit(batchSize);
  let count = 0;
  for (const row of rows) {
    const rule = retired.find((candidate) => candidate.from.category === row.category);
    if (!rule) continue;
    await db.update(userBudgets).set({ category: rule.to.category }).where(eq(userBudgets.id, row.id));
    count++;
  }
  return count;
}
