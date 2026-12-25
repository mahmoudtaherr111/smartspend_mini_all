import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { classificationLogs, expenseDailyRollups, expenses, localUsers, systemSettings, userPurposeCounts } from "../db/schema";
import { expenseRouter } from "../api/expense-router";
import { getSystemSettings, invalidateSettingsCache } from "../api/lib/settings-cache";
import { db } from "../api/queries/connection";
import { notifyAdmins } from "../api/services/admin-alerts";
import { autoSaveChanges, noteAutoSavedChange, watchAutoSave } from "../api/services/recording/auto-save-watch";

vi.mock("../api/services/admin-alerts", () => ({ notifyAdmins: vi.fn(async () => 1) }));

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const withDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");
const user = { userId: 88_961, userType: "local" };
const ledger = expenseRouter.createCaller({ user: { id: user.userId, type: "local", role: "user", plan: "free", name: "Watch Test", email: null } } as never);
const KEYS = ["understanding_auto_save", "understanding_auto_save_alert_percent", "understanding_auto_save_stop_percent", "capture_financial_version"];
const DAY_MS = 86_400_000;

async function clean() {
  if (process.env.RUN_DB_INTEGRATION !== "1") return;
  for (const table of [expenses, classificationLogs, expenseDailyRollups, userPurposeCounts] as const) {
    await db.delete(table).where(and(eq(table.userId, user.userId), eq(table.userType, user.userType)));
  }
  await db.delete(localUsers).where(eq(localUsers.id, user.userId));
  for (const key of KEYS) await db.delete(systemSettings).where(eq(systemSettings.key, key));
  invalidateSettingsCache();
}

const setting = async (key: string, value: string) => {
  await db.insert(systemSettings).values({ key, value }).onDuplicateKeyUpdate({ set: { value } });
  invalidateSettingsCache();
};
const reading = async (decision: string, createdAt = new Date(), trace: Record<string, unknown> = {}) => {
  const [log] = await db.insert(classificationLogs).values({ ...user, originalText: "دفعت 50 قهوة", parsedBy: "ai", decision, finalResult: [], reasoningTraceLight: { outcome: "save", ...trace }, createdAt });
  return Number(log.insertId);
};
const saved = async (logId: number) => (await ledger.create({
  amount: 50, category: "أكل وشرب", subCategory: "قهوة وكافيه", description: "قهوة", rawText: "دفعت 50 قهوة", type: "expense", source: "ai_parsed", classificationLogId: logId,
})).id;
const mark = async (logId: number) => {
  const [log] = await db.select().from(classificationLogs).where(eq(classificationLogs.id, logId));
  return (log.reasoningTraceLight as Record<string, unknown>).changedAfterSave;
};

beforeEach(async () => {
  await clean();
  vi.mocked(notifyAdmins).mockClear();
  if (process.env.RUN_DB_INTEGRATION === "1") await db.insert(localUsers).values({ id: user.userId, phone: "syn-watch", name: "Synthetic", password: "synthetic" });
});
afterAll(clean);

withDatabase("changes to entries saved without asking", () => {
  it("counts an edit of the amount and a deletion once, and no new description", async () => {
    const [edited, deleted, described, reviewed] = [await reading("auto_save"), await reading("auto_save"), await reading("auto_save"), await reading("review")];
    const editedId = await saved(edited);
    await ledger.update({ id: editedId, amount: 60 });
    await ledger.update({ id: editedId, amount: 70 });
    await ledger.delete({ id: await saved(deleted) });
    await ledger.update({ id: await saved(described), amount: 50, category: "أكل وشرب", subCategory: "قهوة وكافيه", description: "قهوة الصبح" });
    await ledger.update({ id: await saved(reviewed), amount: 60 });

    expect(await Promise.all([edited, deleted, described, reviewed].map(mark))).toEqual(["edited", "deleted", undefined, undefined]);
    expect(await autoSaveChanges(new Date(Date.now() - DAY_MS))).toMatchObject({ changed: 2 });
  });

  it("counts a direction turned around, whether kinds are kept or not", async () => {
    for (const version of ["", "cashflow-v1"]) {
      await setting("capture_financial_version", version);
      const [turned, same] = [await reading("auto_save"), await reading("auto_save")];
      const transfer = async (logId: number) => (await ledger.create({
        amount: 1000, category: "تحويلات", subCategory: "بين حساباتي", description: "شحن", rawText: "شحنت المحفظة ب 1000", type: "transfer", direction: "incoming",
        source: "ai_parsed", classificationLogId: logId,
      })).id;
      await ledger.update({ id: await transfer(turned), direction: "outgoing" });
      await ledger.update({ id: await transfer(same), direction: "incoming" });
      expect([await mark(turned), await mark(same)], version).toEqual(["edited", undefined]);
    }
  });

  it("counts no reading whose entry waited for a yes", async () => {
    const call = await reading("auto_save", new Date(), { asksBeforeSaving: true });
    const trial = await reading("auto_save", new Date(), { clarificationSuppressed: true });
    const { saved: before } = await autoSaveChanges(new Date(Date.now() - DAY_MS));
    await ledger.update({ id: await saved(call), amount: 60 });
    expect([await mark(call), await mark(trial)]).toEqual([undefined, undefined]);
    await reading("auto_save");
    expect((await autoSaveChanges(new Date(Date.now() - DAY_MS))).saved).toBe(before + 1);
    expect(before).toBe(0);
  });

  it("leaves out an edit made after the first day, and another person's reading", async () => {
    const old = await reading("auto_save", new Date(Date.now() - 2 * DAY_MS));
    const fresh = await reading("auto_save");
    await noteAutoSavedChange(user, old, "edited");
    await noteAutoSavedChange({ ...user, userType: "oauth" }, fresh, "edited");
    expect([await mark(old), await mark(fresh)]).toEqual([undefined, undefined]);
  });

  it("tells the admins at their first number and turns automatic saving off at the second", async () => {
    await setting("understanding_auto_save", "true");
    await setting("understanding_auto_save_alert_percent", "5");
    await setting("understanding_auto_save_stop_percent", "0");
    expect(await watchAutoSave()).toBe("few");
    const now = new Date();
    await db.insert(classificationLogs).values(Array.from({ length: 200 }, (_, index) => ({
      ...user, originalText: "x", parsedBy: "ai", decision: "auto_save", createdAt: now,
      reasoningTraceLight: index < 20 ? { changedAfterSave: "edited" } : {},
    })));
    expect(await watchAutoSave()).toBe("alerted");
    expect((await getSystemSettings()).understanding_auto_save).toBe("true");

    await setting("understanding_auto_save_stop_percent", "8");
    expect(await watchAutoSave()).toBe("stopped");
    expect((await getSystemSettings()).understanding_auto_save).toBe("false");
    expect(await watchAutoSave()).toBe("off");
    expect(notifyAdmins).toHaveBeenCalledTimes(2);

    // Turned on again an hour later: the readings that led to the stop are not counted twice, new ones are.
    await db.update(classificationLogs).set({ createdAt: new Date(now.getTime() - 3_600_000) }).where(eq(classificationLogs.userId, user.userId));
    await setting("understanding_auto_save", "true");
    expect(await watchAutoSave()).toBe("few");
    expect((await getSystemSettings()).understanding_auto_save).toBe("true");
    const later = new Date(Date.now() + 60_000);
    await db.insert(classificationLogs).values(Array.from({ length: 100 }, () => ({
      ...user, originalText: "x", parsedBy: "ai", decision: "auto_save", createdAt: later, reasoningTraceLight: { changedAfterSave: "edited" },
    })));
    expect(await watchAutoSave(later)).toBe("stopped");
  });
});
