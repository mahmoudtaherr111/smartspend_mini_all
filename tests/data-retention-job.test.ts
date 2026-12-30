import { describe, it, expect } from "vitest";
import {
  runDataRetentionJob,
  RETENTION_POLICIES,
} from "../api/jobs/data-retention-job";
import { TABLE_CLASSES } from "../db/table-classes";
import { eq } from "drizzle-orm";
import { classificationLogs, whatsappMessages } from "../db/schema";
import { db } from "../api/queries/connection";

describe("Data Retention & Lifecycle (P4)", () => {
  it("defines explicit retention policies adhering to table classification rules", () => {
    expect(RETENTION_POLICIES.length).toBeGreaterThanOrEqual(10);

    for (const policy of RETENTION_POLICIES) {
      const assignedClass = TABLE_CLASSES[policy.tableName];
      expect(
        assignedClass,
        `Table ${policy.tableName} must have a valid class in db/table-classes.ts`,
      ).toBeDefined();

      // Ensure no Class A (Identity/Config) or Class B (Core Ledger) is pruned
      expect(assignedClass).not.toBe("A");
      expect(assignedClass).not.toBe("B");
      expect(["E", "G", "D"]).toContain(assignedClass);

      expect(policy.retainDays).toBeGreaterThanOrEqual(7);
      expect(policy.dateColumn).toBeTruthy();
    }
  });

  // Counting rows needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
  it.runIf(process.env.RUN_DB_INTEGRATION === "1")("runs in dry-run mode without modifying data and reports counts (P4 Gate)", async () => {
    const result = await runDataRetentionJob({ dryRun: true });

    expect(result.dryRun).toBe(true);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.results.length).toBe(RETENTION_POLICIES.length);

    for (const tableRes of result.results) {
      expect(tableRes.dryRun).toBe(true);
      expect(typeof tableRes.prunedCount).toBe("number");
      expect(tableRes.prunedCount).toBeGreaterThanOrEqual(0);
      expect(tableRes.durationMs).toBeGreaterThanOrEqual(0);
    }
  });

  it.runIf(process.env.RUN_DB_INTEGRATION === "1")("lightens every recording log past 30 days and deletes past 90, more than one chunk of them", async () => {
    const userId = 88_902;
    const at = (days: number) => new Date(Date.now() - days * 86_400_000);
    const row = (days: number) => ({ userId, userType: "local", originalText: "قهوة 50", parsedBy: "ai", reasoningTraceLight: { a: 1 }, aiResult: { b: 1 }, createdAt: at(days) });
    await db.delete(classificationLogs).where(eq(classificationLogs.userId, userId));
    for (let i = 0; i < 6; i++) await db.insert(classificationLogs).values(Array.from({ length: 1_000 }, () => row(40)));
    await db.insert(classificationLogs).values([row(5), row(100)]);

    await runDataRetentionJob();

    const left = await db.select().from(classificationLogs).where(eq(classificationLogs.userId, userId));
    expect(left).toHaveLength(6_001);
    expect(left.filter((log) => log.reasoningTraceLight !== null || log.aiResult !== null)).toHaveLength(1);
    await db.delete(classificationLogs).where(eq(classificationLogs.userId, userId));
  }, 60_000);

  it.runIf(process.env.RUN_DB_INTEGRATION === "1")("clears every WhatsApp message recipient past 30 days in a single run, beyond one chunk", async () => {
    const userId = 88_903;
    const at = (days: number) => new Date(Date.now() - days * 86_400_000);
    const row = (days: number, idx: number) => ({
      userId,
      userType: "local",
      purpose: "reply",
      recipient: `20100000${String(idx).padStart(4, "0")}`,
      status: "sent",
      createdAt: at(days),
    });
    await db.delete(whatsappMessages).where(eq(whatsappMessages.userId, userId));
    for (let batch = 0; batch < 12; batch++) {
      await db.insert(whatsappMessages).values(Array.from({ length: 1_000 }, (_, i) => row(40, batch * 1_000 + i)));
    }
    await db.insert(whatsappMessages).values([row(5, 9991), row(100, 9992)]);

    await runDataRetentionJob();

    const left = await db
      .select({ recipient: whatsappMessages.recipient, createdAt: whatsappMessages.createdAt })
      .from(whatsappMessages)
      .where(eq(whatsappMessages.userId, userId));
    expect(left).toHaveLength(12_001);
    expect(left.filter((msg) => msg.recipient !== null)).toHaveLength(1);
    await db.delete(whatsappMessages).where(eq(whatsappMessages.userId, userId));
  }, 120_000);
});
