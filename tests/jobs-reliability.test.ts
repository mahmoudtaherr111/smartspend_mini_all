/**
 * Background job reliability: stuck WhatsApp sending recovery, outbox priority ordering, atomic subscription expiry,
 * spread evening notices, paged daily jobs, missed-run catch-up, and failure reporting.
 * Needs MySQL (`npm run test:db`).
 */
import { and, between, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ready = process.env.RUN_DB_INTEGRATION === "1";

const {
  aiMemoryItems,
  captureConsents,
  captureDevices,
  coachingPlans,
  coachingSteps,
  expenseDailyRollups,
  expenses,
  inAppNotifications,
  ledgerDayChecks,
  localUsers,
  monthlyBehaviorSnapshots,
  notificationLogs,
  proSubscriptions,
  scheduledJobRuns,
  systemSettings,
  userProfiles,
  whatsappContacts,
  whatsappMessages,
} = await import("../db/schema");
const { businessDateKey, parseBusinessInstant, previousBusinessMonth } = await import("../api/lib/app-time");
const { db } = await import("../api/queries/connection");
const { invalidateSettingsCache } = await import("../api/lib/settings-cache");
const { stateDel, stateGet } = await import("../api/lib/redis-client");
const { processOutbox, reapStuckSending, SENDING_TIMEOUT_MS } = await import("../api/lib/whatsapp/outbox");
const { runMonthlyReportJob } = await import("../api/jobs/monthly-report-job");
const { runRenewalReminders, runSubscriptionExpiryJob } = await import("../api/jobs/subscription-expiry-job");
const { runMonthlyBehaviorJob } = await import("../api/jobs/monthly-behavior-job");
const { RETENTION_POLICIES } = await import("../api/jobs/data-retention-job");
const { checkAndTriggerSmartActivityNotifications, seedDefaultTemplates, smartActivitySlotStateKey } = await import("../api/notification-engine");
const { deliverDueReminders } = await import("../api/services/coach/plans");
const { runSilentDevices } = await import("../api/lib/capture/care");
const { candidateUsers, runMemoryConsolidation } = await import("../api/services/ai-memory/consolidation");
const { catchUpMissedJobs, loadJobOverview, registerJobSchedule } = await import("../api/services/job-runs");
const { withScheduledJobLock } = await import("../api/services/scheduler-lock");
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
  await db.delete(monthlyBehaviorSnapshots).where(between(monthlyBehaviorSnapshots.userId, BASE, RANGE_END));
  await db.delete(expenseDailyRollups).where(between(expenseDailyRollups.userId, BASE, RANGE_END));
  await db.delete(ledgerDayChecks).where(between(ledgerDayChecks.userId, BASE, RANGE_END));
  await db.delete(expenses).where(between(expenses.userId, BASE, RANGE_END));
  await db.delete(userProfiles).where(between(userProfiles.userId, BASE, RANGE_END));
  await db.delete(scheduledJobRuns).where(inArray(scheduledJobRuns.jobName, [
    "test-catchup-monthly",
    "test-catchup-done",
    "test-catchup-backoff",
    "test-catchup-late-monthly",
    "test-behavior-interrupt",
  ]));
  await db.delete(localUsers).where(between(localUsers.id, BASE, RANGE_END));
  await stateDel(smartActivitySlotStateKey(businessDateKey()));
  await stateDel(`job:monthly-behavior:cursor:${previousBusinessMonth()}`);
  await stateDel("job:monthly-behavior:cursor:2026-11");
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

  it("delivers next month's report on day 1 even when the previous month's report was delayed past day 11", async () => {
    const delayedPrev = BASE + 13;
    await seedUsers([delayedPrev], { plan: "pro" });
    await db.insert(whatsappContacts).values({
      userId: delayedPrev,
      userType: "local",
      waNumber: "201000088513",
      reportsConsent: true,
      createdAt: parseBusinessInstant("2026-10-15T10:00"),
    });
    // November's report was delayed by a cap and sent on Dec 15 (17 days before Jan 1).
    await db.insert(whatsappMessages).values({
      userId: delayedPrev,
      userType: "local",
      recipient: "201000088513",
      purpose: "report",
      templateName: "smartspend_monthly_report",
      status: "sent",
      createdAt: parseBusinessInstant("2026-12-15T11:00"),
    });
    await db.insert(systemSettings).values([
      { key: "whatsapp_reports_enabled", value: "true" },
      { key: "whatsapp_report_max_per_run", value: "200" },
      { key: "feature_whatsapp_report_pro", value: "true" },
    ]).onDuplicateKeyUpdate({ set: { value: sql`VALUES(value)` } });
    await invalidateSettingsCache();

    // On Jan 1, December's report must be queued right away (not delayed by a 20-day rolling cutoff).
    const jan1 = parseBusinessInstant("2027-01-01T10:30");
    const run = await runMonthlyReportJob(jan1);
    expect(run.queued).toBe(1);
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

  it("does not duplicate renewal reminders when retried on the same Cairo business day", async () => {
    await seedDefaultTemplates();
    const u1 = BASE + 25;
    await seedUsers([u1], { plan: "pro" });
    const day1 = parseBusinessInstant("2026-12-20T06:00");
    const endsOn23 = new Date(day1.getTime() + 2.5 * 86_400_000); // 3-day window on Dec 20, 1-day window on Dec 22
    await db.insert(proSubscriptions).values({
      userId: u1,
      userType: "local",
      plan: "pro_monthly",
      status: "active",
      startDate: new Date(day1.getTime() - 28 * 86_400_000),
      endDate: endsOn23,
    });

    const first = await runRenewalReminders(day1);
    expect(first.sent).toBe(1);
    expect(first.failed).toBe(0);

    // Same Cairo day catch-up retry 2 hours later: skipped via notification_logs check.
    const retry = await runRenewalReminders(new Date(day1.getTime() + 2 * 3_600_000));
    expect(retry.sent).toBe(0);
    expect(retry.failed).toBe(0);

    const [notifsAfterRetry] = await db
      .select({ count: sql<number>`COUNT(*)` })
      .from(inAppNotifications)
      .where(eq(inAppNotifications.userId, u1));
    expect(Number(notifsAfterRetry.count)).toBe(1);

    // Two Cairo days later (1-day window): reminder sends normally.
    const day3 = new Date(day1.getTime() + 2 * 86_400_000);
    const secondWindow = await runRenewalReminders(day3);
    expect(secondWindow.sent).toBe(1);
  });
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

  it("consolidates memory deterministically with cursor paging and accurate remaining on early stop", async () => {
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
      // Deterministic cursor paging across candidateUsers without overlapping or dropping owners.
      const now = new Date();
      const limits = { profile: 25, boundary: 25, thread: 25, episode: 25, note: 25, inactiveRetentionDays: 30 };
      const page1 = await candidateUsers(now, limits, 2);
      expect(page1).toHaveLength(2);
      const page2 = await candidateUsers(now, limits, 2, page1[1]);
      expect(page2).toHaveLength(2);
      const page3 = await candidateUsers(now, limits, 2, page2[1]);
      expect(page3).toHaveLength(1);
      expect([...page1, ...page2, ...page3].map((o) => o.userId)).toEqual(ids);

      // Early stop after finishing a full batchCap page (before fetching page 2) reports remaining >= 1.
      let fullPageChecks = 0;
      const stoppedAtPageBoundary = await runMemoryConsolidation({
        force: true,
        now,
        batchCap: 2,
        isStopping: () => ++fullPageChecks > 3, // outer check (1) + 2 items in page 1 (2, 3), stop at outer check before page 2 (4)
      });
      expect(stoppedAtPageBoundary).not.toBeNull();
      expect(stoppedAtPageBoundary!.users).toBe(2);
      expect(stoppedAtPageBoundary!.remaining).toBeGreaterThanOrEqual(1);

      // Early stop mid-page (1 of 3 remaining) reports exact remaining = 2.
      let midPageChecks = 0;
      const stoppedMidPage = await runMemoryConsolidation({
        force: true,
        now,
        isStopping: () => ++midPageChecks > 2, // outer check (1) + 1st user (2), stop before 2nd user (3)
      });
      expect(stoppedMidPage).not.toBeNull();
      expect(stoppedMidPage!.users).toBe(1);
      expect(stoppedMidPage!.remaining).toBe(2);

      // Resuming finishes the remaining 2 users with remaining = 0.
      const res = await runMemoryConsolidation({ force: true, now });
      expect(res).not.toBeNull();
      expect(res!.users).toBe(2);
      expect(res!.remaining).toBe(0);
    } finally {
      await db.delete(systemSettings).where(inArray(systemSettings.key, ["memory_consolidation_max_users", "memory_digest_max_calls"]));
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

  it("catches up missed minute slots within the evening window after a brief outage", async () => {
    // Pick 4 accounts whose MOD(id, 120) are 13, 14, 15, 16.
    const alignedBase = BASE + 240 - ((BASE + 240) % 120); // MOD 120 === 0
    const ids = [alignedBase + 13, alignedBase + 14, alignedBase + 15, alignedBase + 16];
    const today = businessDateKey();
    const yesterday = parseBusinessInstant(`${addDays(today, -1)}T18:00`);
    await seedUsers(ids, { lastStreakAt: yesterday, currentStreak: 2 });

    // Start at slot 13 (20:13): catches up 0..13 (only our slot-13 user exists).
    const at13 = await checkAndTriggerSmartActivityNotifications(parseBusinessInstant(`${today}T20:13`), { spread: true });
    expect(at13.ok).toBe(1);
    expect(at13.templatesFailed).toBe(0);

    // Simulate outage during 20:14 and 20:15 (slots 14 and 15 skipped). Next tick at 20:16 catches up slots 14, 15, 16.
    const at16 = await checkAndTriggerSmartActivityNotifications(parseBusinessInstant(`${today}T20:16`), { spread: true });
    expect(at16.ok).toBe(3);
    expect(at16.templatesFailed).toBe(0);

    // Backward clock skew to 20:15 (slot 15 < lastCompleted 16): must not re-run or regress the Redis marker.
    const skewed = await checkAndTriggerSmartActivityNotifications(parseBusinessInstant(`${today}T20:15`), { spread: true });
    expect(skewed.ok).toBe(0);
    expect(await stateGet(smartActivitySlotStateKey(today))).toBe("16");

    const [totalRow] = await db.select({ count: sql<number>`COUNT(*)` }).from(inAppNotifications)
      .where(inArray(inAppNotifications.userId, ids));
    expect(Number(totalRow.count)).toBe(4);
  });
});

describe.runIf(ready)("monthly behavior job without scanning expenses", () => {
  it("includes auto-capture-only users via daily rollups and skips dormant accounts", async () => {
    const [streakUser, autoCaptureUser, dormant] = [BASE + 50, BASE + 51, BASE + 52];
    const month = "2026-11";
    await seedUsers([streakUser], { lastStreakAt: new Date("2026-11-15T12:00:00Z") });
    // Auto-capture / chat-action user: last_streak_at is NULL, confirmed spend recorded in rollups + expenses.
    await seedUsers([autoCaptureUser], { lastStreakAt: null });
    await seedUsers([dormant], { lastStreakAt: new Date("2020-01-01T00:00:00Z") });

    await db.insert(expenses).values({
      userId: autoCaptureUser,
      userType: "local",
      type: "expense",
      amount: "450.00",
      category: "أكل وشرب",
      subCategory: "عام",
      description: "auto bank purchase",
      source: "capture",
      date: new Date("2026-11-12T10:00:00Z"),
      status: "confirmed",
      movement: "out",
    });
    await db.insert(expenseDailyRollups).values({
      userId: autoCaptureUser,
      userType: "local",
      businessId: 0,
      day: "2026-11-12",
      expense: "450.00",
      txnCount: 1,
    });

    const res = await runMonthlyBehaviorJob({ month, ignoreCursor: true });
    expect(res.errors).toBe(0);
    expect(res.failed).toBe(0);
    expect(res.interrupted).toBe(false);
    expect(res.usersProcessed).toBeGreaterThanOrEqual(2);

    const snapshots = await db
      .select({ userId: monthlyBehaviorSnapshots.userId, totalExpense: monthlyBehaviorSnapshots.totalExpense })
      .from(monthlyBehaviorSnapshots)
      .where(and(inArray(monthlyBehaviorSnapshots.userId, [autoCaptureUser, dormant]), eq(monthlyBehaviorSnapshots.month, month)));
    expect(snapshots.map((row) => row.userId)).toEqual([autoCaptureUser]);
    expect(Number(snapshots[0].totalExpense)).toBe(450);
  });

  it("records interrupted status on shutdown and resumes remaining users on catch-up", async () => {
    const [u1, u2] = [BASE + 55, BASE + 56];
    const month = "2026-11";
    await seedUsers([u1, u2], { lastStreakAt: new Date("2026-11-15T12:00:00Z") });
    await db.insert(expenses).values([
      {
        userId: u1, userType: "local", type: "expense", amount: "200.00", category: "أكل وشرب",
        subCategory: "عام", description: "first", source: "manual", date: new Date("2026-11-10T10:00:00Z"),
        status: "confirmed", movement: "out",
      },
      {
        userId: u2, userType: "local", type: "expense", amount: "300.00", category: "مواصلات",
        subCategory: "عام", description: "second", source: "manual", date: new Date("2026-11-11T10:00:00Z"),
        status: "confirmed", movement: "out",
      },
    ]);

    registerJobSchedule("test-behavior-interrupt", "0 1 1 * *");
    // Seed a prior ok run from October so recordingSince predates Dec 1.
    await db.insert(scheduledJobRuns).values({
      jobName: "test-behavior-interrupt",
      startedAt: new Date("2026-10-31T23:00:00Z"),
      durationMs: 100,
      status: "ok",
      host: "test",
    });

    // First run stops after processing 1 user (simulating SIGTERM mid-run).
    let stopChecks = 0;
    await withScheduledJobLock("test-behavior-interrupt", () =>
      runMonthlyBehaviorJob({ month, isStopping: () => ++stopChecks > 3 }), // outer check + u1 check, stop before u2
    );

    const afterInterrupt = await db
      .select({ status: scheduledJobRuns.status })
      .from(scheduledJobRuns)
      .where(eq(scheduledJobRuns.jobName, "test-behavior-interrupt"));
    expect(afterInterrupt.some((r) => r.status === "interrupted")).toBe(true);

    const snapsMid = await db
      .select({ userId: monthlyBehaviorSnapshots.userId })
      .from(monthlyBehaviorSnapshots)
      .where(and(inArray(monthlyBehaviorSnapshots.userId, [u1, u2]), eq(monthlyBehaviorSnapshots.month, month)));
    expect(snapsMid.map((r) => r.userId)).toEqual([u1]);

    // After restart, catchUpMissedJobs immediately resumes (no failure backoff for interrupted runs) and finishes u2.
    const dec1At0110 = new Date("2026-11-30T23:10:00Z");
    const caught = await catchUpMissedJobs(
      dec1At0110,
      new Map([["test-behavior-interrupt", () => runMonthlyBehaviorJob({ month })]]),
      withScheduledJobLock,
    );
    expect(caught).toEqual(["test-behavior-interrupt"]);

    const snapsDone = await db
      .select({ userId: monthlyBehaviorSnapshots.userId })
      .from(monthlyBehaviorSnapshots)
      .where(and(inArray(monthlyBehaviorSnapshots.userId, [u1, u2]), eq(monthlyBehaviorSnapshots.month, month)));
    expect(snapsDone.map((r) => r.userId).sort((a, b) => a - b)).toEqual([u1, u2]);
  });
});

describe.runIf(ready)("late detection and missed-run catch-up", () => {
  it("keeps job history long enough to flag monthly jobs late past 32 days and catches up missed runs", async () => {
    const retention = RETENTION_POLICIES.find((p) => p.tableName === "scheduled_job_runs");
    expect(retention?.retainDays).toBeGreaterThanOrEqual(40);

    registerJobSchedule("test-catchup-monthly", "0 1 1 * *");
    registerJobSchedule("test-catchup-done", "0 1 1 * *");
    registerJobSchedule("test-catchup-late-monthly", "0 1 1 * *");
    const recordingStart = new Date("2026-10-25T00:00:00Z"); // 36+ days before Dec 1
    const novRun = new Date("2026-10-31T23:00:00Z"); // 2026-11-01 01:00 Cairo
    const decRun = new Date("2026-11-30T23:00:00Z"); // 2026-12-01 01:00 Cairo
    await db.insert(scheduledJobRuns).values([
      { jobName: "test-catchup-late-monthly", startedAt: recordingStart, durationMs: 100, status: "ok", host: "test" },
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

    // Monthly job whose last ok run was 36 days ago (> 32d allowedGap) is flagged late,
    // and a fixed-minute hourly job with no run for 2h10m is late too.
    registerJobSchedule("monthly-report-generation", "5 * * * *");
    const overview = await loadJobOverview(dec1At0110);
    const lateMonthly = overview.jobs.find((job) => job.jobName === "test-catchup-late-monthly");
    expect(lateMonthly?.late).toBe(true);

    const reportJob = overview.jobs.find((job) => job.jobName === "monthly-report-generation");
    expect(reportJob?.intervalMinutes).toBe(60);
    expect(reportJob?.late).toBe(true);
  });

  it("backs off failing catch-up jobs for 6 hours and stops after 3 failures for the same fire", async () => {
    registerJobSchedule("test-catchup-backoff", "0 1 1 * *");
    const novRun = new Date("2026-10-31T23:00:00Z"); // prior ok run
    const fail1 = new Date("2026-11-30T23:07:00Z"); // failed at 01:07 Cairo on Dec 1
    await db.insert(scheduledJobRuns).values([
      { jobName: "test-catchup-backoff", startedAt: novRun, durationMs: 100, status: "ok", host: "test" },
      { jobName: "test-catchup-backoff", startedAt: fail1, durationMs: 50, status: "failed", errorName: "Error", host: "test" },
    ]);

    const runners = new Map([["test-catchup-backoff", async () => ({ done: 1, failed: 0 })]]);
    const runSpy = vi.fn(async () => true);

    // 1 hour after failure (< 6h cooldown): skipped.
    const after1h = await catchUpMissedJobs(new Date(fail1.getTime() + 60 * 60_000), runners, runSpy);
    expect(after1h).toEqual([]);
    expect(runSpy).not.toHaveBeenCalled();

    // 6h05m after failure (>= 6h cooldown, only 1 failure < 3): retried.
    const after6h = await catchUpMissedJobs(new Date(fail1.getTime() + 365 * 60_000), runners, runSpy);
    expect(after6h).toEqual(["test-catchup-backoff"]);
    expect(runSpy).toHaveBeenCalledTimes(1);

    // Record 2 more failures (total 3 for this Dec 1 fire): even 12 hours later it must not auto-retry again.
    const fail2 = new Date(fail1.getTime() + 365 * 60_000);
    const fail3 = new Date(fail2.getTime() + 365 * 60_000);
    await db.insert(scheduledJobRuns).values([
      { jobName: "test-catchup-backoff", startedAt: fail2, durationMs: 50, status: "failed", errorName: "Error", host: "test" },
      { jobName: "test-catchup-backoff", startedAt: fail3, durationMs: 50, status: "failed", errorName: "Error", host: "test" },
    ]);
    runSpy.mockClear();
    const afterCap = await catchUpMissedJobs(new Date(fail3.getTime() + 12 * 3_600_000), runners, runSpy);
    expect(afterCap).toEqual([]);
    expect(runSpy).not.toHaveBeenCalled();
  });
});

// Keep vi import used for future mocks if needed.
void vi;
