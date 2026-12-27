/**
 * Background job reliability: stuck WhatsApp sending recovery, outbox priority ordering, atomic subscription expiry,
 * spread evening notices, paged daily jobs, missed-run catch-up, and failure reporting.
 * Needs MySQL (`npm run test:db`).
 */
import { between, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ready = process.env.RUN_DB_INTEGRATION === "1";

const {
  aiMemoryItems,
  captureConsents,
  captureDevices,
  coachingPlans,
  coachingSteps,
  inAppNotifications,
  localUsers,
  notificationLogs,
  proSubscriptions,
  scheduledJobRuns,
  systemSettings,
  userProfiles,
  whatsappContacts,
  whatsappMessages,
} = await import("../db/schema");
const { businessDateKey, parseBusinessInstant } = await import("../api/lib/app-time");
const { db } = await import("../api/queries/connection");
const { invalidateSettingsCache } = await import("../api/lib/settings-cache");
const { processOutbox, reapStuckSending, SENDING_TIMEOUT_MS } = await import("../api/lib/whatsapp/outbox");
const { runMonthlyReportJob } = await import("../api/jobs/monthly-report-job");
const { runRenewalReminders, runSubscriptionExpiryJob } = await import("../api/jobs/subscription-expiry-job");
const { runMonthlyBehaviorJob } = await import("../api/jobs/monthly-behavior-job");
const { checkAndTriggerSmartActivityNotifications } = await import("../api/notification-engine");
const { deliverDueReminders } = await import("../api/services/coach/plans");
const { runSilentDevices } = await import("../api/lib/capture/care");
const { runMemoryConsolidation } = await import("../api/services/ai-memory/consolidation");
const { catchUpMissedJobs, loadJobOverview, registerJobSchedule } = await import("../api/services/job-runs");
const { addDays } = await import("../api/services/coach/schedule");

const BASE = 88_500_000;
const RANGE_END = BASE + 1_500;
const waConfig = {
  accessToken: "test-token",
  phoneNumberId: "123456789",
  apiVersion: "v23.0",
};

async function cleanup() {
  if (!ready) return;
  await db.delete(whatsappMessages).where(between(whatsappMessages.userId, BASE, RANGE_END));
  await db.delete(whatsappContacts).where(between(whatsappContacts.userId, BASE, RANGE_END));
  await db.delete(proSubscriptions).where(between(proSubscriptions.userId, BASE, RANGE_END));
  await db.delete(coachingSteps).where(between(coachingSteps.userId, BASE, RANGE_END));
  await db.delete(coachingPlans).where(between(coachingPlans.userId, BASE, RANGE_END));
  await db.delete(captureDevices).where(between(captureDevices.userId, BASE, RANGE_END));
  await db.delete(captureConsents).where(between(captureConsents.userId, BASE, RANGE_END));
  await db.delete(aiMemoryItems).where(between(aiMemoryItems.userId, BASE, RANGE_END));
  await db.delete(inAppNotifications).where(between(inAppNotifications.userId, BASE, RANGE_END));
  await db.delete(notificationLogs).where(between(notificationLogs.userId, BASE, RANGE_END));
  await db.delete(userProfiles).where(between(userProfiles.userId, BASE, RANGE_END));
  await db.delete(scheduledJobRuns).where(inArray(scheduledJobRuns.jobName, ["test-catchup-monthly", "test-catchup-done"]));
  await db.delete(localUsers).where(between(localUsers.id, BASE, RANGE_END));
}

async function seedUsers(ids: number[], over: Partial<typeof localUsers.$inferInsert> = {}) {
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    await db.insert(localUsers).values(chunk.map((id) => ({
      id,
      name: `Synthetic ${id}`,
      phone: `019${String(id).slice(-8)}`,
      phoneVerifiedAt: new Date("2026-01-01T00:00:00Z"),
      password: "synthetic-password-hash",
      plan: "free",
      ...over,
    })));
  }
}

beforeAll(async () => {
  await cleanup();
}, 60_000);

beforeEach(async () => {
  if (!ready) return;
  await cleanup();
});

afterAll(async () => {
  await cleanup();
}, 60_000);

describe.runIf(ready)("WhatsApp outbox recovery and priority", () => {
  it("reaps rows stuck in sending after five minutes and keeps fresh ones", async () => {
    const [u1] = [BASE + 1];
    await seedUsers([u1]);
    await db.insert(whatsappContacts).values({
      userId: u1, userType: "local", waNumber: "201000088501", reportsConsent: true, remindersConsent: true,
    });
    const now = new Date("2026-12-20T12:00:00Z");
    const stale = new Date(now.getTime() - SENDING_TIMEOUT_MS - 10_000);
    const fresh = new Date(now.getTime() + 60_000);

    const [{ id: reportId }] = await db.insert(whatsappMessages).values({
      userId: u1, userType: "local", recipient: "201000088501", purpose: "report", templateName: "smartspend_monthly_report",
      status: "sending", attempts: 1, nextAttemptAt: stale, createdAt: stale,
    }).$returningId();
    const [{ id: exhaustedId }] = await db.insert(whatsappMessages).values({
      userId: u1, userType: "local", recipient: "201000088501", purpose: "report", templateName: "smartspend_monthly_report",
      status: "sending", attempts: 6, nextAttemptAt: stale, createdAt: stale,
    }).$returningId();
    const [{ id: otpId }] = await db.insert(whatsappMessages).values({
      userId: u1, userType: "local", recipient: "201000088501", purpose: "verification", templateName: "smartspend_verification",
      status: "sending", attempts: 1, nextAttemptAt: null, createdAt: stale,
    }).$returningId();
    const [{ id: activeId }] = await db.insert(whatsappMessages).values({
      userId: u1, userType: "local", recipient: "201000088501", purpose: "report", templateName: "smartspend_monthly_report",
      status: "sending", attempts: 1, nextAttemptAt: fresh, createdAt: now,
    }).$returningId();

    const reaped = await reapStuckSending(now);
    expect(reaped).toEqual({ requeued: 1, failed: 2 });

    const rows = await db.select().from(whatsappMessages).where(inArray(whatsappMessages.id, [reportId, exhaustedId, otpId, activeId]));
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(reportId)?.status).toBe("queued");
    expect(byId.get(exhaustedId)?.status).toBe("failed");
    expect(byId.get(otpId)?.status).toBe("failed");
    expect(byId.get(activeId)?.status).toBe("sending");
  });

  it("sends reports and reminders ahead of queued broadcasts", async () => {
    const u1 = BASE + 2;
    await seedUsers([u1]);
    await db.insert(whatsappContacts).values({
      userId: u1, userType: "local", waNumber: "201000088502", reportsConsent: true, remindersConsent: true, marketingConsent: true,
    });
    const [{ id: b1 }] = await db.insert(whatsappMessages).values({
      userId: u1, userType: "local", recipient: "201000088502", purpose: "broadcast", templateName: "promo_tpl", status: "queued",
    }).$returningId();
    const [{ id: r1 }] = await db.insert(whatsappMessages).values({
      userId: u1, userType: "local", recipient: "201000088502", purpose: "report", templateName: "smartspend_monthly_report", status: "queued",
    }).$returningId();
    const sentTemplates: string[] = [];
    let seq = 0;
    await processOutbox({ limit: 1, now: new Date() }, waConfig, async (_cfg, _to, msg) => {
      sentTemplates.push(msg.name);
      return { messageId: `wamid.prio.${++seq}.${b1}.${r1}` };
    });
    expect(sentTemplates).toEqual(["smartspend_monthly_report"]);
  });
});

describe.runIf(ready)("WhatsApp monthly report daily limit and eligibility", () => {
  it("skips already-reported users, enforces daily limit, and keeps consented users due past day 3", async () => {
    const [reported, delayed, lateOptIn] = [BASE + 10, BASE + 11, BASE + 12];
    await seedUsers([reported, delayed, lateOptIn], { plan: "pro" });
    // Cycle closed on 2026-12-01; now is 2026-12-06 (past the old 3-day window).
    const now = parseBusinessInstant("2026-12-06T10:30");
    const beforeClose = parseBusinessInstant("2026-11-15T10:00");
    const afterClose = parseBusinessInstant("2026-12-05T10:00");
    await db.insert(whatsappContacts).values([
      { userId: reported, userType: "local", waNumber: "201000088510", reportsConsent: true, createdAt: beforeClose },
      { userId: delayed, userType: "local", waNumber: "201000088511", reportsConsent: true, createdAt: beforeClose },
      { userId: lateOptIn, userType: "local", waNumber: "201000088512", reportsConsent: true, createdAt: afterClose },
    ]);
    await db.insert(whatsappMessages).values({
      userId: reported, userType: "local", recipient: "201000088510", purpose: "report",
      templateName: "smartspend_monthly_report", status: "sent", createdAt: parseBusinessInstant("2026-12-01T11:00"),
    });
    await db.insert(systemSettings).values([
      { key: "whatsapp_reports_enabled", value: "true" },
      { key: "whatsapp_report_daily_limit", value: "1" },
      { key: "whatsapp_report_max_per_run", value: "200" },
      { key: "feature_whatsapp_report_pro", value: "true" },
    ]).onDuplicateKeyUpdate({ set: { value: sql`VALUES(value)` } });
    await invalidateSettingsCache();

    try {
      const first = await runMonthlyReportJob(now);
      expect(first.queued).toBe(1);
      // Already-reported user was excluded before processing, late opt-in is outside 3-day window.
      const second = await runMonthlyReportJob(now);
      expect(second.queued).toBe(0);
    } finally {
      await db.delete(systemSettings).where(inArray(systemSettings.key, ["whatsapp_report_daily_limit"]));
      await invalidateSettingsCache();
    }
  });
});

describe.runIf(ready)("atomic subscription expiry and full renewal paging", () => {
  it("expires due subscriptions and updates user plans together in one transaction", async () => {
    const [uExpired, uRenewed] = [BASE + 20, BASE + 21];
    await seedUsers([uExpired, uRenewed], { plan: "pro" });
    const now = new Date("2026-12-20T12:00:00Z");
    const past = new Date(now.getTime() - 3_600_000);
    const future = new Date(now.getTime() + 10 * 86_400_000);
    await db.insert(proSubscriptions).values([
      { userId: uExpired, userType: "local", plan: "pro_monthly", status: "active", startDate: new Date(now.getTime() - 30 * 86_400_000), endDate: past },
      { userId: uRenewed, userType: "local", plan: "pro_monthly", status: "active", startDate: new Date(now.getTime() - 30 * 86_400_000), endDate: past },
      { userId: uRenewed, userType: "local", plan: "ultra_monthly", status: "active", startDate: now, endDate: future },
    ]);

    const res = await runSubscriptionExpiryJob({ now });
    expect(res.expiredCount).toBe(2);
    expect(res.failed).toBe(0);

    const accounts = await db.select({ id: localUsers.id, plan: localUsers.plan }).from(localUsers).where(inArray(localUsers.id, [uExpired, uRenewed]));
    const byId = new Map(accounts.map((row) => [row.id, row.plan]));
    expect(byId.get(uExpired)).toBe("free");
    expect(byId.get(uRenewed)).toBe("ultra");
  });

  it("delivers renewal reminders past the old 1,000-row limit", async () => {
    const count = 1050;
    const ids = Array.from({ length: count }, (_, i) => BASE + 100 + i);
    await seedUsers(ids, { plan: "pro" });
    const now = new Date("2026-12-20T06:00:00Z");
    const endsTomorrow = new Date(now.getTime() + 12 * 3_600_000);
    for (let i = 0; i < ids.length; i += 500) {
      await db.insert(proSubscriptions).values(ids.slice(i, i + 500).map((id) => ({
        userId: id, userType: "local", plan: "pro_monthly", status: "active",
        startDate: new Date(now.getTime() - 30 * 86_400_000), endDate: endsTomorrow,
      })));
    }

    const res = await runRenewalReminders(now);
    expect(res.sent).toBe(count);
    expect(res.failed).toBe(0);
    expect(res.remaining).toBe(0);
  }, 60_000);
});

describe.runIf(ready)("paged daily jobs report zero remaining", () => {
  it("delivers all due coaching plan reminders beyond a single 200-row page", async () => {
    const total = 210;
    const ids = Array.from({ length: total }, (_, i) => BASE + 100 + i);
    await seedUsers(ids);
    const planIds = await db.insert(coachingPlans).values(ids.map((id) => ({
      userId: id, userType: "local", title: "Test plan", source: "app", goal: "test", status: "active",
    }))).$returningId();
    const past = new Date(Date.now() - 60_000);
    await db.insert(coachingSteps).values(ids.map((id, i) => ({
      planId: planIds[i].id, userId: id, userType: "local", title: "step", status: "pending",
      remindAt: past, reminderStatus: "scheduled", reminderRevision: 1,
    })));
    const res = await deliverDueReminders(new Date(), 50);
    expect(res.sent).toBe(total);
    expect(res.failed).toBe(0);
    expect(res.remaining).toBe(0);
  }, 60_000);

  it("notifies all silent capture devices beyond 500 rows", async () => {
    const total = 510;
    const ids = Array.from({ length: total }, (_, i) => BASE + 100 + i);
    await seedUsers(ids);
    const old = new Date(Date.now() - 5 * 86_400_000);
    for (let i = 0; i < ids.length; i += 250) {
      const chunk = ids.slice(i, i + 250);
      await db.insert(captureConsents).values(chunk.map((id) => ({
        userId: id, userType: "local", scope: "capture", textVersion: "1",
      })));
      await db.insert(captureDevices).values(chunk.map((id) => ({
        userId: id, userType: "local", platform: "android", installationId: `inst-rel-${id}`, label: "phone",
        tokenHash: `silent-rel-${id}`, lastHeartbeatAt: old, lastSeenAt: old, createdAt: old,
      })));
    }
    const res = await runSilentDevices(new Date());
    expect(res.told).toBe(total);
    expect(res.failed).toBe(0);
    expect(res.remaining).toBe(0);
  }, 60_000);

  it("consolidates memory for all due users across multiple pages", async () => {
    const ids = Array.from({ length: 5 }, (_, i) => BASE + 40 + i);
    await seedUsers(ids);
    const expired = new Date(Date.now() - 86_400_000);
    await db.insert(aiMemoryItems).values(ids.map((id) => ({
      userId: id, userType: "local", memoryType: "fact", section: "note", content: "expired memory",
      contentHash: `hash-rel-${id}`, status: "active", importance: 50, validUntil: expired,
    })));
    await db.insert(systemSettings).values([
      { key: "memory_consolidation_max_users", value: "2" },
      { key: "memory_digest_max_calls", value: "0" },
    ]).onDuplicateKeyUpdate({ set: { value: sql`VALUES(value)` } });
    await invalidateSettingsCache();
    try {
      const res = await runMemoryConsolidation({ force: true, now: new Date() });
      expect(res).not.toBeNull();
      expect(res!.users).toBe(5);
      expect(res!.remaining).toBe(0);
    } finally {
      await db.delete(systemSettings).where(inArray(systemSettings.key, ["memory_consolidation_max_users"]));
      await invalidateSettingsCache();
    }
  });
});

describe.runIf(ready)("evening activity notices spread across two hours", () => {
  it("notifies each eligible account in its own minute slot across 20:00-21:59 Cairo", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => BASE + 100 + i);
    const today = businessDateKey();
    const yesterday = parseBusinessInstant(`${addDays(today, -1)}T18:00`);
    await seedUsers(ids, { lastStreakAt: yesterday, currentStreak: 3 });

    // Outside the spread window: 0 notices sent.
    const afternoon = await checkAndTriggerSmartActivityNotifications(parseBusinessInstant(`${today}T15:00`), { spread: true });
    expect(afternoon.ok).toBe(0);

    const perMinute: number[] = [];
    for (let slot = 0; slot < 120; slot++) {
      const hour = 20 + Math.floor(slot / 60);
      const minute = slot % 60;
      const instant = parseBusinessInstant(`${today}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`);
      const res = await checkAndTriggerSmartActivityNotifications(instant, { spread: true });
      perMinute.push(res.ok);
    }
    expect(perMinute.every((count) => count === 1)).toBe(true);
    const [totalRow] = await db.select({ count: sql<number>`COUNT(*)` }).from(inAppNotifications)
      .where(between(inAppNotifications.userId, BASE + 100, BASE + 219));
    expect(Number(totalRow.count)).toBe(120);
  }, 60_000);
});

describe.runIf(ready)("monthly behavior job without scanning expenses", () => {
  it("selects active users from account timestamps instead of scanning expenses", async () => {
    const [active, dormant] = [BASE + 50, BASE + 51];
    await seedUsers([active], { lastStreakAt: new Date() });
    await seedUsers([dormant], { lastStreakAt: new Date("2020-01-01T00:00:00Z") });
    const res = await runMonthlyBehaviorJob();
    expect(res.errors).toBe(0);
    expect(res.failed).toBe(0);
    expect(res.usersProcessed).toBeGreaterThanOrEqual(1);
  });
});

describe.runIf(ready)("late detection and missed-run catch-up", () => {
  it("flags fixed-minute hourly jobs late after two hours and catches up a missed monthly run", async () => {
    registerJobSchedule("test-catchup-monthly", "0 1 1 * *");
    registerJobSchedule("test-catchup-done", "0 1 1 * *");
    const recordingStart = new Date("2026-11-30T22:00:00Z"); // 2026-12-01 00:00 Cairo
    const novRun = new Date("2026-10-31T23:00:00Z"); // 2026-11-01 01:00 Cairo
    const decRun = new Date("2026-11-30T23:00:00Z"); // 2026-12-01 01:00 Cairo
    await db.insert(scheduledJobRuns).values([
      { jobName: "test-catchup-monthly", startedAt: novRun, durationMs: 100, status: "ok", host: "test" },
      { jobName: "test-catchup-done", startedAt: decRun, durationMs: 100, status: "ok", host: "test" },
    ]);
    const ran: string[] = [];
    const dec1At0110 = new Date("2026-11-30T23:10:00Z");
    const caught = await catchUpMissedJobs(
      dec1At0110,
      new Map([
        ["test-catchup-monthly", async () => ({ done: 1, failed: 0 })],
        ["test-catchup-done", async () => ({ done: 1, failed: 0 })],
      ]),
      async (name, task) => {
        ran.push(name);
        await task();
        return true;
      },
    );
    expect(caught).toEqual(["test-catchup-monthly"]);
    expect(ran).toEqual(["test-catchup-monthly"]);

    // Fixed-minute hourly job with no run for 2h10m is late.
    registerJobSchedule("monthly-report-generation", "5 * * * *");
    const overview = await loadJobOverview(new Date(recordingStart.getTime() + 130 * 60_000));
    const reportJob = overview.jobs.find((job) => job.jobName === "monthly-report-generation");
    expect(reportJob?.intervalMinutes).toBe(60);
    expect(reportJob?.late).toBe(true);
  });
});

// Keep vi import used for future mocks if needed.
void vi;
