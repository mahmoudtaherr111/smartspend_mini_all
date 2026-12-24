import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { TAXONOMY_VERSION } from "../contracts/taxonomy";
import { db } from "../api/queries/connection";
import { expenseDailyRollups, expenses, systemSettings, userPurposeCounts } from "../db/schema";
import { invalidateSettingsCache } from "../api/lib/settings-cache";
import { applyExpenseRollupDelta, expenseToRollupDelta, toDayString } from "../api/services/expense-rollups";
import { runScheduledTaxonomyMigration, runTaxonomyMigrationJob } from "../api/jobs/taxonomy-migration-job";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");

describe("taxonomy migration job against MySQL", () => {
  const userId = 88811;
  const userType = "local";
  const when = new Date("2026-09-10T10:00:00.000Z");

  async function seed(row: { type: string; category: string; subCategory: string; amount: string }) {
    const values = { userId, userType, date: when, source: "manual", status: "confirmed", ...row };
    const [result] = await db.insert(expenses).values(values);
    await applyExpenseRollupDelta(db, expenseToRollupDelta(values, 1));
    return Number((result as { insertId?: number }).insertId);
  }

  async function rollup() {
    const [row] = await db
      .select()
      .from(expenseDailyRollups)
      .where(and(
        eq(expenseDailyRollups.userId, userId),
        eq(expenseDailyRollups.userType, userType),
        eq(expenseDailyRollups.day, toDayString(when) as never),
      ));
    return row;
  }

  beforeEach(async () => {
    // Another file may have left the kinds on; these rows are from before them.
    await db.delete(systemSettings).where(eq(systemSettings.key, "capture_financial_version"));
    invalidateSettingsCache();
    await db.delete(expenseDailyRollups).where(and(eq(expenseDailyRollups.userId, userId), eq(expenseDailyRollups.userType, userType)));
    await db.delete(userPurposeCounts).where(and(eq(userPurposeCounts.userId, userId), eq(userPurposeCounts.userType, userType)));
    await db.delete(expenses).where(and(eq(expenses.userId, userId), eq(expenses.userType, userType)));
  });

  itWithDatabase("moves rows, keeps the old values and moves retyped money between rollup columns", async () => {
    const gam3eya = await seed({ type: "expense", category: "التزامات وجمعيات", subCategory: "قسط جمعية", amount: "1000.00" });
    const oil = await seed({ type: "expense", category: "خدمات سيارات", subCategory: "تغيير زيت", amount: "600.00" });
    const before = await rollup();
    expect(Number(before?.expense)).toBe(1600);

    await runTaxonomyMigrationJob();

    const [paid] = await db.select().from(expenses).where(eq(expenses.id, gam3eya));
    expect(paid).toMatchObject({ category: "تحويل", subCategory: "جمعية", type: "transfer" });
    expect((paid.parsedMetadata as Record<string, unknown>).legacy_taxonomy).toMatchObject({
      category: "التزامات وجمعيات",
      subCategory: "قسط جمعية",
      type: "expense",
    });
    const [car] = await db.select().from(expenses).where(eq(expenses.id, oil));
    expect(car).toMatchObject({ category: "مواصلات", subCategory: "صيانة عربية", type: "expense" });

    const after = await rollup();
    expect(Number(after?.expense)).toBe(600);
    expect(Number(after?.transfer)).toBe(1000);
    expect(after?.txnCount).toBe(before?.txnCount);

    const purposeCounts = await db
      .select()
      .from(userPurposeCounts)
      .where(and(eq(userPurposeCounts.userId, userId), eq(userPurposeCounts.userType, userType)));
    // "تحويل / جمعية" is an unambiguous v2 pair (gam3eya/other), while "مواصلات / صيانة عربية" is shared
    // by car/maintenance and car/other so it intentionally leaves purpose columns null and adds no count.
    expect(car.purposeCategoryId).toBeNull();
    expect(purposeCounts).toContainEqual(expect.objectContaining({
      purposeCategoryId: "gam3eya",
      purposeSubId: "other",
      saveCount: 1,
    }));

    // A second run finds nothing to do.
    const again = await runTaxonomyMigrationJob();
    expect(again.expenses).toBe(0);
  });

  itWithDatabase("moves user_purpose_counts from old to new purpose for unambiguous migrated spending rows", async () => {
    const [inserted] = await db.insert(expenses).values({
      userId,
      userType,
      date: when,
      source: "manual",
      status: "confirmed",
      type: "expense",
      category: "ترفيه",
      subCategory: "كافيه",
      amount: "85.00",
      purposeCategoryId: "entertainment",
      purposeSubId: "outing",
      purposeVersion: TAXONOMY_VERSION,
    });
    const cafeId = Number((inserted as { insertId?: number }).insertId);
    await db.insert(userPurposeCounts).values({
      userId,
      userType,
      scope: "personal",
      purposeCategoryId: "entertainment",
      purposeSubId: "outing",
      saveCount: 1,
    });

    await runTaxonomyMigrationJob();

    const [cafe] = await db.select().from(expenses).where(eq(expenses.id, cafeId));
    expect(cafe).toMatchObject({
      category: "أكل وشرب",
      subCategory: "قهوة وكافيه",
      purposeCategoryId: "dining",
      purposeSubId: "cafe",
    });

    const purposeCounts = await db
      .select()
      .from(userPurposeCounts)
      .where(and(eq(userPurposeCounts.userId, userId), eq(userPurposeCounts.userType, userType)));
    expect(purposeCounts).toContainEqual(expect.objectContaining({
      purposeCategoryId: "entertainment",
      purposeSubId: "outing",
      saveCount: 0,
    }));
    expect(purposeCounts).toContainEqual(expect.objectContaining({
      purposeCategoryId: "dining",
      purposeSubId: "cafe",
      saveCount: 1,
    }));
  });

  itWithDatabase("stops reading the ledger once a scheduled run finds nothing", async () => {
    await db.delete(systemSettings).where(eq(systemSettings.key, "taxonomy_migrated_rules"));
    await invalidateSettingsCache();
    const id = await seed({ type: "expense", category: "خدمات سيارات", subCategory: "تغيير زيت", amount: "600.00" });
    expect(await runScheduledTaxonomyMigration()).toBe("more");
    expect(await runScheduledTaxonomyMigration()).toBe("done");
    // A row written the old way after that is not looked for: the writer files new rows on the current taxonomy.
    await db.update(expenses).set({ category: "خدمات سيارات" }).where(eq(expenses.id, id));
    expect(await runScheduledTaxonomyMigration()).toBe("already_done");
  });
});
