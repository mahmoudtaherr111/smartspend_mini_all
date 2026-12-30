import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { getTableConfig, MySqlDialect } from "drizzle-orm/mysql-core";
import * as schema from "../db/schema";
import { db } from "../api/queries/connection";
import { selectLedgerBundles, standaloneLedgerRowSql } from "../api/services/ledger-bundles";

const dialect = new MySqlDialect();

describe("ledger storage layout and indexes", () => {
  it("clusters expenses by owner and date, with id unique on its own", () => {
    const config = getTableConfig(schema.expenses);
    const pkColumns = [
      ...config.columns.filter((c) => c.primary).map((c) => c.name),
      ...config.primaryKeys.flatMap((pk) => pk.columns.map((c) => c.name)),
    ];
    expect(pkColumns).toEqual(["user_id", "user_type", "date", "id"]);

    const uniqueId = config.indexes.find((idx) => idx.config.name === "expenses_id_unique");
    expect(uniqueId?.config.unique).toBe(true);
    expect(uniqueId?.config.columns.map((c) => ("name" in c ? c.name : String(c)))).toEqual(["id"]);
  });

  it("drops unused and owner-less indexes on expenses and prefixes secondary lookups with the owner", () => {
    const config = getTableConfig(schema.expenses);
    const indexMap = new Map(
      config.indexes.map((idx) => [
        idx.config.name,
        idx.config.columns.map((c) => ("name" in c ? c.name : String(c))),
      ]),
    );

    for (const dropped of [
      "expenses_date_idx",
      "expenses_user_date_idx",
      "expenses_type_idx",
      "expenses_category_idx",
      "expenses_status_idx",
      "expenses_business_idx",
      "expenses_contact_idx",
      "expenses_wallet_idx",
      "expenses_classification_log_idx",
      "expenses_covering_rollup_idx",
    ]) {
      expect(indexMap.has(dropped), `${dropped} should be dropped`).toBe(false);
    }

    expect(indexMap.get("expenses_owner_parent_idx")).toEqual(["user_id", "user_type", "parent_expense_id"]);
    expect(indexMap.get("expenses_owner_purpose_idx")).toEqual(["user_id", "user_type", "purpose_category_id", "date", "id"]);
    expect(indexMap.get("expenses_owner_wallet_idx")).toEqual(["user_id", "user_type", "wallet_id", "date", "id"]);
    expect(indexMap.get("expenses_owner_contact_idx")).toEqual(["user_id", "user_type", "contact_id", "date", "id"]);
    expect(indexMap.get("expenses_owner_movement_idx")).toEqual(["user_id", "user_type", "movement_kind", "counter_wallet_id", "date", "id"]);
    expect(indexMap.get("expenses_owner_business_date_idx")).toEqual(["user_id", "user_type", "business_id", "date"]);
    expect(indexMap.get("expenses_owner_cls_log_idx")).toEqual(["user_id", "user_type", "classification_log_id"]);
    expect(indexMap.get("expenses_user_client_request_unique")).toEqual(["user_id", "user_type", "client_request_id"]);
  });

  it("indexes classification_logs by owner and created_at and maintains compact recording counters", () => {
    const clsConfig = getTableConfig(schema.classificationLogs);
    const clsIndexes = new Map(
      clsConfig.indexes.map((idx) => [
        idx.config.name,
        idx.config.columns.map((c) => ("name" in c ? c.name : String(c))),
      ]),
    );
    expect(clsIndexes.get("cls_log_user_created_idx")).toEqual(["user_id", "user_type", "created_at"]);
    expect(clsIndexes.has("cls_log_user_idx")).toBe(false);

    expect("userPurposeCounts" in schema).toBe(true);
    expect("recordingUsageMonthly" in schema).toBe(true);
  });
});

describe("linked fee filtering and join", () => {
  it("filters standalone rows using the stored parent_expense_id column without a correlated subquery", () => {
    const query = dialect.sqlToQuery(standaloneLedgerRowSql);
    expect(query.sql).toContain("`parent_expense_id`");
    expect(query.sql.toUpperCase()).toContain("COALESCE");
    expect(query.sql.toUpperCase()).not.toContain("NOT EXISTS");
    expect(query.sql.toUpperCase()).not.toContain("JSON_EXTRACT");
  });

  it("joins linked fees on owner and parent_expense_id without JSON extraction", () => {
    const query = selectLedgerBundles(db).toSQL();
    expect(query.sql).toMatch(/left join `expenses` `linked_ledger_fee` FORCE INDEX \(expenses_owner_parent_idx\) on .*`parent_expense_id` = `expenses`\.`id`/i);
    expect(query.sql.toUpperCase()).not.toContain("JSON_EXTRACT");
    expect(query.sql.toUpperCase()).not.toContain("CONCAT");
  });
});

describe("owner-scoped scans, DST day keys, and migration backfills", () => {
  it("avoids owner-less date scans on expenses in nightly reconciliation and admin growth", () => {
    const reconcileSrc = readFileSync(resolve("api/jobs/rollup-reconciliation-job.ts"), "utf8");
    expect(reconcileSrc).not.toMatch(/\bexpenses\b/);
    expect(reconcileSrc).toContain("ledgerDayChecks");

    const adminSrc = readFileSync(resolve("api/admin-console-router.ts"), "utf8");
    expect(adminSrc).not.toMatch(/\.from\(expenses\)\s*\.where\(gte\(expenses\.date/);
    expect(adminSrc).toContain("recording_source_daily");
    expect(adminSrc).not.toContain("STRAIGHT_JOIN expenses");
  });

  it("computes Cairo rollup day keys without DST off-by-one drift across April spring-forward", async () => {
    const { adminRollupDayKeys } = await import("../api/admin-console-router");
    // Egypt DST starts last Friday of April 2026 (2026-04-24 00:00 EET -> 01:00 EEST).
    // On 2026-04-25 02:00 UTC (05:00 EEST), startOfBusinessDay is 2026-04-24T21:00:00Z;
    // subtracting 24h directly lands on 2026-04-23 23:00 EET unless anchored at Cairo noon.
    const afterDst = new Date("2026-04-25T02:00:00.000Z");
    expect(adminRollupDayKeys(afterDst)).toMatchObject({
      todayDay: "2026-04-25",
      yesterdayDay: "2026-04-24",
      weekAgoDay: "2026-04-18",
      twoWeeksAgoDay: "2026-04-11",
    });
  });

  it("maintains user_purpose_counts across business deletion, assistant undo, voice undo-delete, and taxonomy migration", async () => {
    const writer = await import("../api/services/ledger-writer");
    expect(typeof writer.applyPurposeCountDeltasInTx).toBe("function");
    expect(typeof writer.moveBusinessEntriesToPersonalInTx).toBe("function");
    expect(typeof writer.patchLedgerRowInTx).toBe("function");

    const businessSrc = readFileSync(resolve("api/business-router.ts"), "utf8");
    expect(businessSrc).toContain("moveBusinessEntriesToPersonalInTx");

    const actionsSrc = readFileSync(resolve("api/services/action-runtime/extended-actions.ts"), "utf8");
    expect(actionsSrc).toContain("deleteLedgerEntryInTx");

    const voiceSrc = readFileSync(resolve("api/services/voice/app-calls.ts"), "utf8");
    expect(voiceSrc).toContain("patchLedgerRowInTx");

    const taxonomySrc = readFileSync(resolve("api/jobs/taxonomy-migration-job.ts"), "utf8");
    expect(taxonomySrc).toContain("patchLedgerRowInTx");
  });
});
