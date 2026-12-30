import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const pushed: Array<{ token: string; title: string; type: string }> = [];
vi.mock("../api/services/firebase", () => ({
  isFirebaseInitialized: true,
  messaging: {
    sendEach: async (messages: Array<{ token: string; notification: { title: string }; data: { type: string } }>) => {
      for (const message of messages) {
        pushed.push({ token: message.token, title: message.notification.title, type: message.data.type });
      }
      return { responses: messages.map(() => ({ success: true })) };
    },
  },
}));

const { isUrgentNotificationType } = await import("../contracts/notification-types");
const { flushDeferredQuietPushes, isQuietHours, nextQuietHoursEnd, QUIET_PUSH_QUEUE_KEY, sendPushBatch } = await import("../api/notification-engine");
const { processNotificationSends, queueSend } = await import("../api/services/notification-sends");
const { getRedisClient } = await import("../api/lib/redis-client");
const { db } = await import("../api/queries/connection");
const { inAppNotifications, localUsers, notificationLogs, notificationSends, pushSubscriptions } = await import("../db/schema");

const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");
const person = { userId: 88_491, userType: "local" as const };
const mine = <T extends { userId: unknown; userType: unknown }>(table: T) =>
  and(eq(table.userId as never, person.userId), eq(table.userType as never, person.userType));

async function clean() {
  pushed.length = 0;
  const redis = await getRedisClient();
  if (redis) await redis.del(QUIET_PUSH_QUEUE_KEY);
  await db.delete(notificationLogs).where(mine(notificationLogs));
  await db.delete(inAppNotifications).where(mine(inAppNotifications));
  await db.delete(notificationSends).where(eq(notificationSends.requestKey, "quiet-hours-broadcast-test"));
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

  it("classifies urgent vs non-urgent notifications", () => {
    expect(isUrgentNotificationType("service_notice")).toBe(true);
    expect(isUrgentNotificationType("biometric_suggestion")).toBe(true);
    expect(isUrgentNotificationType("expense_receipt")).toBe(true);
    expect(isUrgentNotificationType("voice_line_free")).toBe(true);
    expect(isUrgentNotificationType("support_reply")).toBe(true);

    expect(isUrgentNotificationType("budget_exceeded")).toBe(false);
    expect(isUrgentNotificationType("subscription_ending")).toBe(false);
    expect(isUrgentNotificationType("commitment_due")).toBe(false);
    expect(isUrgentNotificationType("admin_broadcast")).toBe(false);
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
  });
});
