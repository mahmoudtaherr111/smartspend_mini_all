import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const pushed: Array<{ token: string; title: string; type: string }> = [];
const fcmState = {
  errorCode: null as string | null,
  respond: null as null | ((messages: Array<{ token: string; notification: { title: string }; data: { type: string } }>) => Array<{ success: boolean; error?: { code: string; message: string } }>),
};
vi.mock("../api/services/firebase", () => ({
  isFirebaseInitialized: true,
  messaging: {
    sendEach: async (messages: Array<{ token: string; notification: { title: string }; data: { type: string } }>) => {
      if (fcmState.respond) {
        const responses = fcmState.respond(messages);
        responses.forEach((response, index) => {
          if (response.success) {
            const message = messages[index]!;
            pushed.push({ token: message.token, title: message.notification.title, type: message.data.type });
          }
        });
        return { responses };
      }
      if (fcmState.errorCode) {
        return {
          responses: messages.map(() => ({
            success: false,
            error: { code: fcmState.errorCode!, message: "temporary outage" },
          })),
        };
      }
      for (const message of messages) {
        pushed.push({ token: message.token, title: message.notification.title, type: message.data.type });
      }
      return { responses: messages.map(() => ({ success: true })) };
    },
  },
}));

const { isDailyCappedReminderType, isUrgentNotificationType } = await import("../contracts/notification-types");
const {
  DAILY_REMINDER_PUSH_CAP,
  dailyReminderCapKey,
  flushDeferredQuietPushes,
  isQuietHours,
  nextQuietHoursEnd,
  QUIET_PUSH_QUEUE_KEY,
  sendPushBatch,
} = await import("../api/notification-engine");
const { processNotificationSends, queueSend, runSend } = await import("../api/services/notification-sends");
const { appConfigRouter } = await import("../api/app-config-router");
const redisModule = await import("../api/lib/redis-client");
const { getRedisClient } = redisModule;
const { db } = await import("../api/queries/connection");
const { inAppNotifications, localUsers, notificationLogs, notificationSends, pushSubscriptions } = await import("../db/schema");

const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");
const person = { userId: 88_491, userType: "local" as const };
const mine = <T extends { userId: unknown; userType: unknown }>(table: T) =>
  and(eq(table.userId as never, person.userId), eq(table.userType as never, person.userType));

async function clean() {
  pushed.length = 0;
  fcmState.errorCode = null;
  fcmState.respond = null;
  const redis = await getRedisClient();
  if (redis) {
    await redis.del(QUIET_PUSH_QUEUE_KEY);
    for (const key of await redis.keys(`push:daily_reminders:*:${person.userType}:${person.userId}`)) {
      await redis.del(key);
    }
  }
  await db.delete(notificationLogs).where(mine(notificationLogs));
  await db.delete(inAppNotifications).where(mine(inAppNotifications));
  await db.delete(notificationSends).where(eq(notificationSends.requestKey, "quiet-hours-broadcast-test"));
  await db.delete(notificationSends).where(eq(notificationSends.requestKey, "quiet-hours-runsend-log-test"));
  await db.delete(pushSubscriptions).where(mine(pushSubscriptions));
  await db.delete(localUsers).where(eq(localUsers.id, person.userId));
}

describe("quiet hours (Cairo time)", () => {
  it("marks 22:00 through 08:59 Cairo as quiet hours and 09:00 through 21:59 as active", () => {
    // Standard time (UTC+2) in December.
    expect(isQuietHours(new Date("2026-12-30T19:59:00Z"))).toBe(false); // 21:59 Cairo
    expect(isQuietHours(new Date("2026-12-30T20:00:00Z"))).toBe(true); // 22:00 Cairo
    expect(isQuietHours(new Date("2026-12-30T01:00:00Z"))).toBe(true); // 03:00 Cairo
    expect(isQuietHours(new Date("2026-12-30T06:59:00Z"))).toBe(true); // 08:59 Cairo
    expect(isQuietHours(new Date("2026-12-30T07:00:00Z"))).toBe(false); // 09:00 Cairo

    // Summer time (UTC+3) in July.
    expect(isQuietHours(new Date("2026-07-15T18:59:00Z"))).toBe(false); // 21:59 Cairo
    expect(isQuietHours(new Date("2026-07-15T19:00:00Z"))).toBe(true); // 22:00 Cairo
    expect(isQuietHours(new Date("2026-07-15T05:59:00Z"))).toBe(true); // 08:59 Cairo
    expect(isQuietHours(new Date("2026-07-15T06:00:00Z"))).toBe(false); // 09:00 Cairo
  });

  it("computes the next 09:00 Cairo release instant", () => {
    expect(nextQuietHoursEnd(new Date("2026-12-30T01:00:00Z")).toISOString()).toBe("2026-12-30T07:00:00.000Z");
    expect(nextQuietHoursEnd(new Date("2026-12-30T21:00:00Z")).toISOString()).toBe("2026-12-31T07:00:00.000Z");
    expect(nextQuietHoursEnd(new Date("2026-07-15T01:00:00Z")).toISOString()).toBe("2026-07-15T06:00:00.000Z");
  });

  it("classifies urgent vs non-urgent and daily-capped reminder notifications", () => {
    expect(isUrgentNotificationType("service_notice")).toBe(true);
    expect(isUrgentNotificationType("account_security")).toBe(true);
    expect(isUrgentNotificationType("biometric_suggestion")).toBe(true);
    expect(isUrgentNotificationType("expense_receipt")).toBe(true);
    expect(isUrgentNotificationType("voice_line_free")).toBe(true);
    expect(isUrgentNotificationType("support_reply")).toBe(true);

    expect(isUrgentNotificationType("general")).toBe(false);
    expect(isUrgentNotificationType("budget_exceeded")).toBe(false);
    expect(isUrgentNotificationType("subscription_ending")).toBe(false);
    expect(isUrgentNotificationType("commitment_due")).toBe(false);
    expect(isUrgentNotificationType("admin_broadcast")).toBe(false);

    expect(isDailyCappedReminderType("inactivity_reminder")).toBe(true);
    expect(isDailyCappedReminderType("dormant_reactivation")).toBe(true);
    expect(isDailyCappedReminderType("commitment_due")).toBe(true);
    expect(isDailyCappedReminderType("service_notice")).toBe(false);
    expect(isDailyCappedReminderType("account_security")).toBe(false);
    expect(isDailyCappedReminderType("subscription_ending")).toBe(false);
    expect(isDailyCappedReminderType("bank_capture_stopped")).toBe(false);
  });

  it("schedules renewal reminders after quiet hours end", () => {
    const boot = readFileSync("api/boot.ts", "utf8");
    expect(boot).toContain('scheduleProtectedJob("0 9 * * *", "renewal-reminders"');
    expect(boot).not.toContain('scheduleProtectedJob("0 6 * * *", "renewal-reminders"');
  });

  describe("delivery deferral", () => {
    beforeEach(async () => {
      if (process.env.RUN_DB_INTEGRATION !== "1") return;
      await clean();
      await db.insert(localUsers).values({ id: person.userId, name: "QUIET TEST", phone: "01099988877", password: "x", plan: "free", role: "user" } as never);
    });
    afterAll(async () => {
      if (process.env.RUN_DB_INTEGRATION !== "1") return;
      await clean();
    });

    itWithDatabase("holds a 03:00 Cairo non-urgent push and delivers it once at 09:00 Cairo", async () => {
      const [sub] = await db
        .insert(pushSubscriptions)
        .values({ ...person, fcmToken: "quiet-token-1", tokenHash: "q".repeat(64), deviceType: "android" } as never)
        .$returningId();
      const device = { id: sub.id, ...person, fcmToken: "quiet-token-1", endpoint: null, p256dh: null, auth: null };
      const at0300 = new Date("2026-12-30T01:00:00Z"); // 03:00 Cairo
      const at0859 = new Date("2026-12-30T06:59:00Z"); // 08:59 Cairo
      const at0900 = new Date("2026-12-30T07:00:00Z"); // 09:00 Cairo

      const budgetReport = await sendPushBatch(
        [{ sub: device, title: "ميزانية عدّت", body: "نص", actionUrl: "/budgets", type: "budget_exceeded", lang: "ar" }],
        { now: at0300 },
      );
      expect(budgetReport.deferred).toBe(1);
      expect(budgetReport.sent).toBe(0);
      expect(pushed).toEqual([]);

      const urgentReport = await sendPushBatch(
        [{ sub: device, title: "صيانة عاجلة", body: "نص", actionUrl: "/notifications", type: "service_notice", lang: "ar" }],
        { now: at0300 },
      );
      expect(urgentReport.sent).toBe(1);
      expect(pushed.map((p) => p.type)).toEqual(["service_notice"]);

      // Still inside quiet hours at 08:59 Cairo.
      expect(await flushDeferredQuietPushes(at0859)).toEqual({ flushed: 0, sent: 0 });
      expect(pushed).toHaveLength(1);

      // Released at 09:00 Cairo, exactly once.
      const flushed = await flushDeferredQuietPushes(at0900);
      expect(flushed).toEqual({ flushed: 1, sent: 1 });
      expect(pushed.map((p) => p.type)).toEqual(["service_notice", "budget_exceeded"]);

      expect(await flushDeferredQuietPushes(at0900)).toEqual({ flushed: 0, sent: 0 });
    });

    itWithDatabase("holds a queued non-urgent broadcast during quiet hours and sends it at 09:00 Cairo", async () => {
      const sendId = await queueSend({
        requestKey: "quiet-hours-broadcast-test",
        type: "admin_broadcast",
        titleAr: "خبر",
        bodyAr: "تفاصيل",
        actionUrl: "/notifications",
        audience: { person },
      });

      await processNotificationSends(new Date("2026-12-30T01:00:00Z"), { pauseMs: 0 });
      let [row] = await db.select().from(notificationSends).where(eq(notificationSends.id, sendId));
      expect(row.status).toBe("queued");

      await processNotificationSends(new Date("2026-12-30T07:00:00Z"), { pauseMs: 0 });
      [row] = await db.select().from(notificationSends).where(eq(notificationSends.id, sendId));
      expect(row.status).toBe("done");
    });

    itWithDatabase("writes status queued (not failed) to notification_logs when runSend defers during quiet hours, then marks sent on morning flush", async () => {
      await db
        .insert(pushSubscriptions)
        .values({ ...person, fcmToken: "quiet-token-log", tokenHash: "l".repeat(64), deviceType: "android" } as never);
      const sendId = await queueSend({
        requestKey: "quiet-hours-runsend-log-test",
        type: "budget_exceeded",
        titleAr: "تنبيه",
        bodyAr: "تفاصيل",
        actionUrl: "/budgets",
        audience: { person },
      });

      const at0300 = new Date("2026-12-30T01:00:00Z"); // 03:00 Cairo
      const at0900 = new Date("2026-12-30T07:00:00Z"); // 09:00 Cairo
      await runSend(sendId, { pauseMs: 0, now: at0300 });
      expect(pushed).toEqual([]);

      let [logRow] = await db.select().from(notificationLogs).where(eq(notificationLogs.sendId, sendId));
      expect(logRow.status).toBe("queued");

      const flushed = await flushDeferredQuietPushes(at0900);
      expect(flushed).toEqual({ flushed: 1, sent: 1 });
      expect(pushed).toHaveLength(1);

      [logRow] = await db.select().from(notificationLogs).where(eq(notificationLogs.sendId, sendId));
      expect(logRow.status).toBe("sent");
    });

    itWithDatabase("retries transient flush failures with bounded attempts and skips non-urgent pushes if Redis is down during quiet hours", async () => {
      const [sub] = await db
        .insert(pushSubscriptions)
        .values({ ...person, fcmToken: "quiet-token-retry", tokenHash: "r".repeat(64), deviceType: "android" } as never)
        .$returningId();
      const device = { id: sub.id, ...person, fcmToken: "quiet-token-retry", endpoint: null, p256dh: null, auth: null };
      const at0300 = new Date("2026-12-30T01:00:00Z");
      const at0900 = new Date("2026-12-30T07:00:00Z");
      const at0905 = new Date("2026-12-30T07:05:00Z");

      // Defer one item at 03:00 Cairo.
      const deferred = await sendPushBatch(
        [{ sub: device, title: "إشعار مؤجل", body: "نص", actionUrl: "/budgets", type: "budget_exceeded", lang: "ar" }],
        { now: at0300 },
      );
      expect(deferred.deferred).toBe(1);

      // Transient FCM failure at 09:00 keeps the item queued for backoff retry (not dropped).
      fcmState.errorCode = "messaging/server-unavailable";
      expect(await flushDeferredQuietPushes(at0900)).toEqual({ flushed: 0, sent: 0 });
      expect(pushed).toEqual([]);

      // Succeeds on retry at 09:05.
      fcmState.errorCode = null;
      expect(await flushDeferredQuietPushes(at0905)).toEqual({ flushed: 1, sent: 1 });
      expect(pushed).toHaveLength(1);

      // When Redis is unavailable during quiet hours, never wake the user at 03:00.
      const spy = vi.spyOn(redisModule, "getRedisClient").mockResolvedValueOnce(null);
      const report = await sendPushBatch(
        [{ sub: device, title: "لا تصحي المستخدم", body: "نص", actionUrl: "/budgets", type: "budget_exceeded", lang: "ar" }],
        { now: at0300 },
      );
      spy.mockRestore();
      expect(report.sent).toBe(0);
      expect(report.deferred).toBe(0);
      expect(report.failed).toBe(1);
      expect(report.errors["quiet_hours/redis_unavailable"]).toBe(1);
      expect(pushed).toHaveLength(1);
    });

    itWithDatabase("caps non-urgent reminder pushes at 2 per Cairo day while keeping urgent and subscription notices uncapped", async () => {
      const [sub] = await db
        .insert(pushSubscriptions)
        .values({ ...person, fcmToken: "cap-token-1", tokenHash: "p".repeat(64), deviceType: "android" } as never)
        .$returningId();
      const device = { id: sub.id, ...person, fcmToken: "cap-token-1", endpoint: null, p256dh: null, auth: null };
      const dayOneNoon = new Date("2026-12-30T10:00:00Z"); // 12:00 Cairo
      const dayTwoNoon = new Date("2026-12-31T10:00:00Z"); // next Cairo day

      expect(DAILY_REMINDER_PUSH_CAP).toBe(2);
      const r1 = await sendPushBatch(
        [{ sub: device, title: "تذكير 1", body: "نص", actionUrl: "/dashboard?tab=record", type: "inactivity_reminder", lang: "ar" }],
        { now: dayOneNoon },
      );
      const r2 = await sendPushBatch(
        [{ sub: device, title: "تذكير 2", body: "نص", actionUrl: "/commitments", type: "commitment_due", lang: "ar" }],
        { now: dayOneNoon },
      );
      const r3 = await sendPushBatch(
        [{ sub: device, title: "تذكير 3", body: "نص", actionUrl: "/dashboard?tab=record", type: "dormant_reactivation", lang: "ar" }],
        { now: dayOneNoon },
      );
      expect(r1.sent).toBe(1);
      expect(r2.sent).toBe(1);
      expect(r3.sent).toBe(0);
      expect(r3.capped).toBe(1);
      expect([...r3.cappedUsers]).toEqual([`${person.userType}:${person.userId}`]);

      // Urgent and subscription alerts are never capped.
      const urgent = await sendPushBatch(
        [{ sub: device, title: "أمان الحساب", body: "نص", actionUrl: "/settings/security", type: "account_security", lang: "ar" }],
        { now: dayOneNoon },
      );
      const subNotice = await sendPushBatch(
        [{ sub: device, title: "تجديد", body: "نص", actionUrl: "/pro", type: "subscription_ending", lang: "ar" }],
        { now: dayOneNoon },
      );
      expect(urgent.sent).toBe(1);
      expect(subNotice.sent).toBe(1);

      // Next Cairo day gets a fresh allowance.
      const nextDay = await sendPushBatch(
        [{ sub: device, title: "تذكير بكره", body: "نص", actionUrl: "/dashboard?tab=record", type: "inactivity_reminder", lang: "ar" }],
        { now: dayTwoNoon },
      );
      expect(nextDay.sent).toBe(1);
      expect(dailyReminderCapKey(person.userType, person.userId, "2026-12-30")).toBe(
        `push:daily_reminders:2026-12-30:${person.userType}:${person.userId}`,
      );
    });

    itWithDatabase("caps appConfig.get unreadNotifications to the same 50-item inbox window as getInAppNotifications", async () => {
      const base = Date.now() - 120_000;
      await db.insert(inAppNotifications).values(
        Array.from({ length: 55 }, (_, index) => ({
          ...person,
          title: `إشعار ${index}`,
          body: "نص",
          actionUrl: "/notifications",
          isRead: false,
          createdAt: new Date(base + index * 1000),
        })),
      );
      const caller = appConfigRouter.createCaller({
        user: { id: person.userId, type: person.userType, role: "user" },
      } as never);

      const whenAllUnread = await caller.get();
      expect(whenAllUnread.unreadNotifications).toBe(50);

      // Mark the newest 50 read, leaving only 5 older unread outside the 50-row inbox window.
      const newest50 = await db
        .select({ id: inAppNotifications.id })
        .from(inAppNotifications)
        .where(mine(inAppNotifications));
      const sortedIds = newest50.map((r) => r.id).sort((a, b) => b - a).slice(0, 50);
      for (const id of sortedIds) {
        await db.update(inAppNotifications).set({ isRead: true }).where(eq(inAppNotifications.id, id));
      }

      const whenLatest50Read = await caller.get();
      expect(whenLatest50Read.unreadNotifications).toBe(0);
    });

    itWithDatabase("tracks per-item outcomes on the same device so only transient failures requeue and groups reconcile independently", async () => {
      const [sub] = await db
        .insert(pushSubscriptions)
        .values({ ...person, fcmToken: "per-item-token", tokenHash: "i".repeat(64), deviceType: "android" } as never)
        .$returningId();
      const at0900 = new Date("2026-12-30T07:00:00Z");
      const redis = (await getRedisClient())!;

      await db.insert(notificationLogs).values([
        { templateId: 1, ...person, sentVia: "push", status: "queued" },
        { templateId: 2, ...person, sentVia: "push", status: "queued" },
      ]);

      await redis.zAdd(QUIET_PUSH_QUEUE_KEY, [
        {
          score: at0900.getTime() - 2,
          value: JSON.stringify({
            subId: sub.id,
            ...person,
            title: "إشعار 1",
            body: "نص 1",
            actionUrl: "/budgets",
            type: "budget_exceeded",
            lang: "ar",
            templateId: 1,
          }),
        },
        {
          score: at0900.getTime() - 1,
          value: JSON.stringify({
            subId: sub.id,
            ...person,
            title: "إشعار 2",
            body: "نص 2",
            actionUrl: "/budgets",
            type: "budget_exceeded",
            lang: "ar",
            templateId: 2,
          }),
        },
      ]);

      fcmState.respond = (messages) =>
        messages.map((message) =>
          message.notification.title === "إشعار 1"
            ? { success: true }
            : { success: false, error: { code: "messaging/server-unavailable", message: "temporary outage" } },
        );

      const firstFlush = await flushDeferredQuietPushes(at0900);
      expect(firstFlush).toEqual({ flushed: 1, sent: 1 });
      expect(pushed.map((item) => item.title)).toEqual(["إشعار 1"]);

      const remaining = await redis.zRange(QUIET_PUSH_QUEUE_KEY, 0, -1);
      expect(remaining).toHaveLength(1);
      expect(JSON.parse(remaining[0]!)).toMatchObject({ templateId: 2, title: "إشعار 2", attempts: 1 });

      let [log1] = await db.select().from(notificationLogs).where(and(mine(notificationLogs), eq(notificationLogs.templateId, 1)));
      let [log2] = await db.select().from(notificationLogs).where(and(mine(notificationLogs), eq(notificationLogs.templateId, 2)));
      expect(log1.status).toBe("sent");
      expect(log2.status).toBe("queued");

      // Exhausted transient failure for template 2 marks template 2 failed without affecting template 1.
      await db.update(notificationLogs).set({ status: "queued" }).where(and(mine(notificationLogs), eq(notificationLogs.templateId, 1)));
      await redis.del(QUIET_PUSH_QUEUE_KEY);
      await redis.zAdd(QUIET_PUSH_QUEUE_KEY, [
        {
          score: at0900.getTime() - 2,
          value: JSON.stringify({
            subId: sub.id,
            ...person,
            title: "إشعار 1",
            body: "نص 1",
            actionUrl: "/budgets",
            type: "budget_exceeded",
            lang: "ar",
            templateId: 1,
          }),
        },
        {
          score: at0900.getTime() - 1,
          value: JSON.stringify({
            subId: sub.id,
            ...person,
            title: "إشعار 2",
            body: "نص 2",
            actionUrl: "/budgets",
            type: "budget_exceeded",
            lang: "ar",
            templateId: 2,
            attempts: 2,
          }),
        },
      ]);
      const secondFlush = await flushDeferredQuietPushes(at0900);
      expect(secondFlush).toEqual({ flushed: 2, sent: 1 });
      [log1] = await db.select().from(notificationLogs).where(and(mine(notificationLogs), eq(notificationLogs.templateId, 1)));
      [log2] = await db.select().from(notificationLogs).where(and(mine(notificationLogs), eq(notificationLogs.templateId, 2)));
      expect(log1.status).toBe("sent");
      expect(log2.status).toBe("failed");
    });

    itWithDatabase("drops malformed quiet-queue entries with missing fields without blocking valid pushes", async () => {
      const [sub] = await db
        .insert(pushSubscriptions)
        .values({ ...person, fcmToken: "valid-after-poison", tokenHash: "v".repeat(64), deviceType: "android" } as never)
        .$returningId();
      const at0900 = new Date("2026-12-30T07:00:00Z");
      const redis = (await getRedisClient())!;

      await redis.zAdd(QUIET_PUSH_QUEUE_KEY, [
        {
          score: at0900.getTime() - 3,
          value: JSON.stringify({
            subId: sub.id,
            ...person,
            title: "ناقص نوع",
            body: "نص",
            actionUrl: "/budgets",
            lang: "ar",
          }),
        },
        {
          score: at0900.getTime() - 2,
          value: "null",
        },
        {
          score: at0900.getTime() - 1,
          value: JSON.stringify({
            subId: sub.id,
            ...person,
            title: "سليم",
            body: "نص",
            actionUrl: "/budgets",
            type: "budget_exceeded",
            lang: "ar",
          }),
        },
      ]);

      const flushed = await flushDeferredQuietPushes(at0900);
      expect(flushed).toEqual({ flushed: 1, sent: 1 });
      expect(pushed.map((item) => item.title)).toEqual(["سليم"]);
      expect(await redis.zRange(QUIET_PUSH_QUEUE_KEY, 0, -1)).toEqual([]);
    });
  });
});
