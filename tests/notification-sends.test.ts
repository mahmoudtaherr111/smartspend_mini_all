/**
 * An admin's message to many people: everybody it is for gets it once, though the server stops while sending or the
 * console asks twice; and the evening's activity notices go by Cairo days. Needs MySQL (`npm run test:db`).
 */
import { and, between, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const pushed: Array<{ token: string; title: string }> = [];
/** Dies, as the process would, instead of taking this chunk. */
let dieAtChunk: number | null = null;
let chunk = 0;
let batchesLeft: number | null = null;
vi.mock("../api/services/firebase", () => ({
  isFirebaseInitialized: true,
  messaging: {
    sendEach: async (messages: Array<{ token: string; notification: { title: string } }>) => {
      for (const message of messages) pushed.push({ token: message.token, title: message.notification.title });
      return { responses: messages.map(() => ({ success: true })) };
    },
  },
}));
vi.mock("../api/services/scheduler-lock", async (original) => ({
  ...(await original<typeof import("../api/services/scheduler-lock")>()),
  schedulerIsStopping: () => batchesLeft !== null && batchesLeft-- <= 0,
}));
vi.mock("../api/notification-engine", async (original) => {
  const engine = await original<typeof import("../api/notification-engine")>();
  return { ...engine, devicesOf: (people: Parameters<typeof engine.devicesOf>[0]) => {
    chunk += 1;
    if (dieAtChunk !== null && chunk >= dieAtChunk) throw new Error("the server stopped");
    return engine.devicesOf(people);
  } };
});

const { adminAuditLogs, inAppNotifications, localUsers, notificationLogs, notificationSends, notificationTemplates, pushSubscriptions, userProfiles, users } = await import("../db/schema");
const { adminRouter } = await import("../api/admin-router");
const { businessDateKey, parseBusinessInstant } = await import("../api/lib/app-time");
const { checkAndTriggerSmartActivityNotifications, QUIET_PUSH_QUEUE_KEY } = await import("../api/notification-engine");
const { getRedisClient } = await import("../api/lib/redis-client");
const { db } = await import("../api/queries/connection");
const { addDays } = await import("../api/services/coach/schedule");
const { processNotificationSends, queueSend, runSend } = await import("../api/services/notification-sends");

const PEOPLE = 3000;
const FIRST = 7_400_001;
const LAST = FIRST + PEOPLE - 1;
const ready = process.env.RUN_DB_INTEGRATION === "1";
const ids = Array.from({ length: PEOPLE }, (_, index) => FIRST + index);
const context = { user: { id: FIRST, type: "oauth", role: "admin", plan: "ultra", name: "Synthetic admin", staffUntil: Date.now() + 3_600_000 }, req: new Request("http://localhost"), ip: "127.0.0.1" } as never;
const admin = adminRouter.createCaller(context);
const quick = { pauseMs: 0 };
/** What each person holds in the bell, as `type:id` → titles. */
async function bell(): Promise<Map<string, string[]>> {
  const rows = await db.select().from(inAppNotifications).where(between(inAppNotifications.userId, FIRST, LAST));
  const map = new Map<string, string[]>();
  for (const row of rows) map.set(`${row.userType}:${row.userId}`, [...(map.get(`${row.userType}:${row.userId}`) ?? []), row.title]);
  return map;
}
const freeLease = () => db.update(notificationSends).set({ leaseUntil: null });

async function clean() {
  if (!ready) return;
  await db.delete(notificationSends);
  await db.delete(notificationTemplates);
  await db.delete(adminAuditLogs).where(eq(adminAuditLogs.action, "SEND_INSTANT_NOTIFICATION"));
  for (const table of [inAppNotifications, notificationLogs, pushSubscriptions, userProfiles]) await db.delete(table).where(between(table.userId, FIRST, LAST));
  await db.delete(localUsers).where(between(localUsers.id, FIRST, LAST));
  await db.delete(users).where(between(users.id, FIRST, LAST));
}

beforeAll(async () => {
  await clean();
  if (!ready) return;
  for (let index = 0; index < PEOPLE; index += 1000) {
    const some = ids.slice(index, index + 1000);
    await db.insert(localUsers).values(some.map((id) => ({ id, name: `Synthetic ${id}`, phone: `syn-${id}`, password: "synthetic" })));
    await db.insert(pushSubscriptions).values(some.map((id) => ({ userId: id, userType: "local", fcmToken: `token-${id}`, tokenHash: `sends-${id}`, deviceType: "android" })));
  }
  await db.insert(users).values({ id: FIRST, unionId: `syn-${FIRST}`, name: "Synthetic Google", role: "admin" });
  await db.insert(userProfiles).values({ userId: FIRST + 1, userType: "local", preferences: { language: "en" } });
}, 120_000);
beforeEach(async () => {
  pushed.length = 0;
  dieAtChunk = null;
  chunk = 0;
  batchesLeft = null;
  if (!ready) return;
  await db.delete(notificationSends);
  await db.delete(notificationTemplates);
  await db.delete(inAppNotifications).where(between(inAppNotifications.userId, FIRST, LAST));
  await db.delete(notificationLogs).where(between(notificationLogs.userId, FIRST, LAST));
});
afterAll(clean, 60_000);

describe.runIf(ready)("a message to 3,000 people", () => {
  const message = { requestKey: "synthetic-key-1", targetType: "all" as const, title: "صيانة بكرة", body: "التطبيق هيقف ساعة.", titleEn: "Maintenance tomorrow", bodyEn: "The app stops for an hour.", kind: "service" as const };

  it("answers at once, and pressed again is the same message", async () => {
    const started = Date.now();
    const first = await admin.sendInstantNotification(message);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(first).toMatchObject({ status: "queued", people: 0 });
    expect((await admin.sendInstantNotification(message)).id).toBe(first.id);
    expect(pushed).toHaveLength(0);

    await processNotificationSends(new Date(), quick);
    expect((await admin.sendInstantNotification(message)).status).toBe("done");
    await processNotificationSends(new Date(), quick);

    const got = await bell();
    expect(got.size).toBe(PEOPLE + 1);
    expect([...got.values()].filter((titles) => titles.length !== 1)).toEqual([]);
    expect(got.get(`local:${FIRST + 1}`)).toEqual(["Maintenance tomorrow"]);
    expect(got.get(`local:${FIRST + 2}`)).toEqual(["صيانة بكرة"]);
    expect(pushed).toHaveLength(PEOPLE);
    expect(new Set(pushed.map((item) => item.token)).size).toBe(PEOPLE);
    const [send] = await admin.getNotificationSends();
    expect(send).toMatchObject({ status: "done", devices: PEOPLE, sent: PEOPLE, failed: 0 });
    expect(send.people).toBeGreaterThanOrEqual(PEOPLE + 1);
  }, 120_000);

  it("goes on after a server that died while sending: one each, nobody left out", async () => {
    await admin.sendInstantNotification(message);
    dieAtChunk = 4;
    await processNotificationSends(new Date(), quick);
    const before = pushed.length;
    expect(before).toBeGreaterThan(0);
    expect(before).toBeLessThan(PEOPLE);
    // The dead server's hold on it has not run out: nobody else sends it meanwhile.
    dieAtChunk = null;
    await processNotificationSends(new Date(), quick);
    expect(pushed).toHaveLength(before);

    await freeLease();
    await processNotificationSends(new Date(), quick);
    const got = await bell();
    expect(got.size).toBe(PEOPLE + 1);
    expect([...got.values()].filter((titles) => titles.length !== 1)).toEqual([]);
    // The batch that was in its hands is in the bell only: whether its push went is not known, so it is not repeated.
    expect(new Set(pushed.map((item) => item.token)).size).toBe(pushed.length);
    expect(pushed.length).toBeGreaterThanOrEqual(PEOPLE - 500);
    const cut = await db.select({ count: sql<number>`COUNT(*)` }).from(notificationLogs).where(and(between(notificationLogs.userId, FIRST, LAST), eq(notificationLogs.errorMessage, "interrupted")));
    expect(pushed.length + Number(cut[0].count)).toBeGreaterThanOrEqual(PEOPLE);
  }, 120_000);

  it("ends after its batch when the server is told to stop, and the next run takes it at once", async () => {
    await admin.sendInstantNotification(message);
    batchesLeft = 4;
    await processNotificationSends(new Date(), quick);
    batchesLeft = null;
    expect(pushed.length).toBeLessThan(PEOPLE);
    await processNotificationSends(new Date(), quick);
    expect(pushed).toHaveLength(PEOPLE);
    expect(new Set(pushed.map((item) => item.token)).size).toBe(PEOPLE);
  }, 120_000);

  it("sends the admin's own trial before it answers, to that identity alone", async () => {
    const result = await admin.sendInstantNotification({ ...message, targetType: "specific", targetUserId: FIRST, targetUserType: "local" });
    expect(result).toMatchObject({ status: "done", people: 1, sent: 1 });
    expect([...(await bell()).keys()]).toEqual([`local:${FIRST}`]);
  });

  it("writes status queued rather than failed when runSend defers a non-urgent send during quiet hours", async () => {
    const sendId = await queueSend({
      requestKey: "synthetic-quiet-log-1",
      type: "admin_broadcast",
      titleAr: "عرض",
      bodyAr: "تفاصيل",
      actionUrl: "/notifications",
      audience: { person: { userId: FIRST + 2, userType: "local" } },
    });
    await db.insert(userProfiles).values({ userId: FIRST + 2, userType: "local", preferences: { notifyOffers: true } });
    const at0300 = parseBusinessInstant(`${businessDateKey()}T03:00`);
    await runSend(sendId, { pauseMs: 0, now: at0300 });
    expect(pushed).toHaveLength(0);
    const [logRow] = await db.select().from(notificationLogs).where(eq(notificationLogs.sendId, sendId));
    expect(logRow).toMatchObject({ status: "queued" });
    const redis = await getRedisClient();
    if (redis) await redis.del(QUIET_PUSH_QUEUE_KEY);
    await db.delete(userProfiles).where(and(eq(userProfiles.userId, FIRST + 2), eq(userProfiles.userType, "local")));
  });

  it("sends a scheduled message once, though it is switched on again", async () => {
    const daytime = parseBusinessInstant(`${businessDateKey()}T12:00`);
    const [{ id }] = await db.insert(notificationTemplates).values({ name: "عرض", eventType: "manual_scheduled", titleTemplateAr: "عرض", bodyTemplateAr: "نص", sendAt: new Date(daytime.getTime() - 60_000), isActive: true, targetSegment: JSON.stringify({ plan: "free", device: "ios" }) }).$returningId();
    await processNotificationSends(daytime, quick);
    expect([...(await bell()).values()].filter((titles) => titles.length !== 1)).toEqual([]);
    // Only iPhones were to get the push, and nobody here has one.
    expect(pushed).toHaveLength(0);
    expect((await db.select().from(notificationTemplates).where(eq(notificationTemplates.id, id)))[0].isActive).toBe(false);
    await expect(admin.toggleNotificationTemplate({ id, isActive: true })).rejects.toThrow("معاد جديد");
    await db.update(notificationTemplates).set({ isActive: true }).where(eq(notificationTemplates.id, id));
    await processNotificationSends(daytime, quick);
    expect((await bell()).get(`local:${FIRST}`)).toEqual(["عرض"]);
  }, 120_000);
});

describe.runIf(ready)("the evening's activity notices", () => {
  it("go to whoever recorded yesterday and not today, by the Cairo day, one notice each", async () => {
    const today = businessDateKey();
    const at = (day: string, time: string) => parseBusinessInstant(`${day}T${time}`);
    const [thisMorning, yesterdayEarly, yesterdayEvening, weekAgo] = ids.slice(10, 14);
    const recorded = (id: number, when: Date, currentStreak: number) => db.update(localUsers).set({ lastStreakAt: when, currentStreak, plan: "free" }).where(eq(localUsers.id, id));
    await recorded(thisMorning, at(today, "07:30"), 5);
    await recorded(yesterdayEarly, at(addDays(today, -1), "07:00"), 5);
    await recorded(yesterdayEvening, at(addDays(today, -1), "20:00"), 5);
    await recorded(weekAgo, at(addDays(today, -7), "06:00"), 1);
    // The streak's notice offers Pro: only someone who chose offers gets it.
    await db.insert(userProfiles).values({ userId: thisMorning, userType: "local", preferences: { notifyOffers: true } });
    await checkAndTriggerSmartActivityNotifications(at(today, "20:00"));
    await checkAndTriggerSmartActivityNotifications(at(today, "20:00"));
    const got = await bell();
    expect(got.get(`local:${thisMorning}`)).toEqual(["5 أيام ورا بعض"]);
    expect(got.get(`local:${yesterdayEarly}`)).toEqual(["سجّلت مصاريف النهارده؟"]);
    expect(got.get(`local:${yesterdayEvening}`)).toEqual(["سجّلت مصاريف النهارده؟"]);
    expect(got.get(`local:${weekAgo}`)).toEqual(["بقالك أسبوع مسجلتش"]);
    expect(got.size).toBe(4);
    await db.update(localUsers).set({ lastStreakAt: null, currentStreak: 0 }).where(inArray(localUsers.id, [thisMorning, yesterdayEarly, yesterdayEvening, weekAgo]));
  });
});
