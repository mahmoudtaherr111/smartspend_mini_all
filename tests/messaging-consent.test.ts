/**
 * What people agreed to receive is what they get, on WhatsApp and on their phones, and the owner hears when sending
 * stops working or the month's bill reaches its ceiling. Needs MySQL (`npm run test:db`); Meta, Firebase and the
 * admins' notice are fakes.
 */
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const pushed: Array<{ token: string; title: string; url: string }> = [];
const fcm = vi.hoisted(() => {
  // Read once, when the server's settings load: fake credentials, and an address the fetch below answers.
  Object.assign(process.env, { WHATSAPP_CLOUD_ACCESS_TOKEN: "expired", WHATSAPP_CLOUD_PHONE_NUMBER_ID: "p", ALERT_WEBHOOK_URL: "https://alerts.invalid/hook" });
  return { refuse: null as string | null };
});
/** Every request that would leave the server: Meta refuses the token, the alert address takes the message. */
const rung: string[] = [];
vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
  if (url.startsWith("https://alerts.invalid")) {
    rung.push(String(init?.body));
    return new Response("ok");
  }
  return new Response(JSON.stringify({ error: { code: 190, message: "expired" } }), { status: 401 });
}));
vi.mock("../api/services/firebase", () => ({
  isFirebaseInitialized: true,
  messaging: {
    sendEach: async (messages: Array<{ token: string; notification: { title: string }; data: { url: string } }>) => ({
      responses: messages.map((message) => {
        if (fcm.refuse) return { success: false, error: { code: fcm.refuse, message: "refused" } };
        pushed.push({ token: message.token, title: message.notification.title, url: message.data.url });
        return { success: true };
      }),
    }),
  },
}));

const { coachingPlans, coachingSteps, inAppNotifications, localUsers, pushSubscriptions, userProfiles, whatsappContacts, whatsappMessages } = await import("../db/schema");
const { db } = await import("../api/queries/connection");
const { sendPushToUser } = await import("../api/notification-engine");
const { deliverDueReminders } = await import("../api/services/coach/plans");
const { applyStatus, enqueueMessage, processOutbox, recordInbound } = await import("../api/lib/whatsapp/outbox");
const { watchOperations } = await import("../api/services/admin-alerts");
const { sendHealth } = await import("../api/lib/send-health");
const { sendTemplate } = await import("../api/lib/whatsapp/client");
const { billedThisMonth, ceilingReached } = await import("../api/lib/whatsapp/ceiling");
const { stateDel, getRedisClient } = await import("../api/lib/redis-client");

const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");
const person = { userId: 88_431, userType: "local" as const };
const phone = "201088877766";
const config = { accessToken: "t", phoneNumberId: "p", apiVersion: "v23.0" };

const mine = <T extends { userId: unknown; userType: unknown }>(table: T) =>
  and(eq(table.userId as never, person.userId), eq(table.userType as never, person.userType));

async function clean() {
  pushed.length = 0;
  fcm.refuse = null;
  for (const table of [coachingSteps, coachingPlans, inAppNotifications, pushSubscriptions, userProfiles, whatsappContacts, whatsappMessages] as const) {
    await db.delete(table).where(mine(table));
  }
  await db.delete(whatsappMessages).where(inArray(whatsappMessages.recipient, [phone]));
  await db.delete(localUsers).where(eq(localUsers.id, person.userId));
  const redis = await getRedisClient();
  if (redis) for (const key of await redis.keys("health:*")) await redis.del(key);
}

const account = () =>
  db.insert(localUsers).values({ id: person.userId, name: "CONSENT TEST", phone: "01088877766", phoneVerifiedAt: new Date(), password: "x", plan: "free", role: "user" } as never);
const device = () => db.insert(pushSubscriptions).values({ ...person, fcmToken: "consent-token", tokenHash: "c".repeat(64), deviceType: "android" } as never);
const prefer = (preferences: Record<string, unknown>) =>
  db.insert(userProfiles).values({ ...person, preferences } as never).onDuplicateKeyUpdate({ set: { preferences } });
const push = (type: string) => sendPushToUser(person.userId, person.userType, { title: type, body: "x", actionUrl: "/notifications", type, lang: "ar" });
const contact = async () => (await db.select().from(whatsappContacts).where(mine(whatsappContacts)))[0];
const agreed = () => db.insert(whatsappContacts).values({ ...person, waNumber: phone, reportsConsent: true, remindersConsent: true, marketingConsent: true });

describe("what a person agreed to receive", () => {
  beforeEach(async () => {
    await clean();
    await account();
  });
  afterAll(clean);

  itWithDatabase("a default account gets no offer and no announcement on its phone, and everything about itself", async () => {
    await device();
    for (const type of ["pro_conversion_streak", "admin_broadcast", "manual_scheduled"]) await push(type);
    expect(pushed).toEqual([]);
    for (const type of ["service_notice", "subscription_ending", "expense_receipt", "commitment_due", "inactivity_reminder", "budget_exceeded"]) await push(type);
    expect(pushed.map((item) => item.title)).toEqual(["service_notice", "subscription_ending", "expense_receipt", "commitment_due", "inactivity_reminder", "budget_exceeded"]);
  });

  itWithDatabase("each switch stops its own notices and no other", async () => {
    await device();
    const types = ["budget_near_limit", "commitment_due", "coach_reminder", "dormant_reactivation", "admin_broadcast", "subscription_ending"];
    const expected: Record<string, string[]> = {
      notifyBudgets: ["budget_near_limit"],
      notifyPayments: ["commitment_due", "coach_reminder"],
      notifyDaily: ["dormant_reactivation"],
      notifyOffers: ["admin_broadcast"],
    };
    for (const [preference, stopped] of Object.entries(expected)) {
      await prefer({ notifyOffers: true, [preference]: false });
      pushed.length = 0;
      for (const type of types) await push(type);
      expect(types.filter((type) => !pushed.some((item) => item.title === type)), preference).toEqual(stopped);
    }
  });

  itWithDatabase("a plan step's reminder is pushed once and opens the calendar", async () => {
    await device();
    const [{ id: planId }] = await db.insert(coachingPlans).values({ ...person, title: "خطة", status: "active", source: "chat" } as never).$returningId();
    await db.insert(coachingSteps).values({ ...person, planId, title: "خطوة", position: 1, status: "pending", remindAt: new Date(Date.now() - 1000), reminderStatus: "scheduled", reminderRevision: 1 } as never);
    await deliverDueReminders();
    await deliverDueReminders();
    expect(pushed).toMatchObject([{ title: "تذكير بخطتك", url: "/calendar" }]);
  });

  itWithDatabase("a stop sentence stops offers only; stopping everything is asked first, then done", async () => {
    await agreed();
    const reply = vi.fn(async () => ({ messageId: `wamid.stop.${reply.mock.calls.length}` }));
    const buttons = vi.fn(async () => ({ messageId: "wamid.ask" }));
    const say = (text: string, payload?: string) =>
      recordInbound({ kind: "inbound", messageType: payload ? "button" : "text", messageId: "wamid.in", at: new Date(), phone, text, ...(payload ? { payload } : {}) }, config, reply, buttons);

    await say("الغاء");
    expect(await contact()).toMatchObject({ marketingConsent: true, reportsConsent: true, optedOutAt: null });
    expect(reply).not.toHaveBeenCalled();

    await say("إلغاء الاشتراك");
    expect(await contact()).toMatchObject({ marketingConsent: false, reportsConsent: true, remindersConsent: true, optedOutAt: null });
    const report = await enqueueMessage({ owner: person, purpose: "report", message: { name: "r", language: "ar" } });
    expect(report.enqueued).toBe(true);

    await say("إيقاف كل الرسايل");
    expect(buttons).toHaveBeenCalledTimes(1);
    expect(await contact()).toMatchObject({ reportsConsent: true, optedOutAt: null });

    await say("وقّف الكل", "consent:stop_all");
    expect(await contact()).toMatchObject({ reportsConsent: false, remindersConsent: false, marketingConsent: false });
    expect((await contact()).optedOutAt).not.toBeNull();
  });

  itWithDatabase("sends a reminder queued for a person, not a number, to their WhatsApp, and fails one with nowhere to go", async () => {
    await agreed();
    const outcome = await enqueueMessage({ owner: person, purpose: "reminder", message: { name: "smartspend_payment_reminder", language: "ar", body: ["a", "b"] } });
    const [{ id: lost }] = await db.insert(whatsappMessages).values({ ...person, recipient: "", purpose: "reminder", templateName: "x", status: "queued" }).$returningId();
    const send = vi.fn(async () => ({ messageId: "wamid.reminder" }));
    await processOutbox({}, config, send);
    expect(send).toHaveBeenCalledWith(config, phone, expect.objectContaining({ name: "smartspend_payment_reminder" }));
    const rows = await db.select().from(whatsappMessages).where(mine(whatsappMessages));
    expect(rows.find((row) => row.id === outcome.id)?.status).toBe("sent");
    expect(rows.find((row) => row.id === lost)?.status).toBe("failed");
  });
});

describe("what the owner is told", () => {
  beforeEach(clean);
  afterAll(clean);

  itWithDatabase("every send refused is told once outside the app, on the first pass", async () => {
    for (const id of ["whatsapp", "push"]) {
      await stateDel(`ops:failing:${id}`);
      await stateDel(`capture:alert:check:${id}`);
    }
    await stateDel("ops:whatsapp:account:asked");
    await expect(sendTemplate(config, phone, { name: "x", language: "ar" })).rejects.toThrow();
    await account();
    await device();
    fcm.refuse = "messaging/third-party-auth-error";
    await push("service_notice");
    expect(await sendHealth("whatsapp")).toMatchObject({ code: "190", urgent: true, failing: true });
    expect((await watchOperations()).sent).toEqual(expect.arrayContaining(["check:whatsapp", "check:push"]));
    await watchOperations();
    expect(rung.filter((body) => body.includes("رسايل واتساب مش بتتبعت"))).toHaveLength(1);
  });

  itWithDatabase("counts what Meta billed this month, a late status included, and stops at the ceiling", async () => {
    const before = await billedThisMonth();
    await db.insert(whatsappMessages).values({ ...person, purpose: "reply", status: "read", metaMessageId: "wamid.billed", sentAt: new Date() });
    await applyStatus({ kind: "status", messageId: "wamid.billed", status: "delivered", at: new Date(), billable: true, pricingCategory: "service" });
    expect(await billedThisMonth()).toBe(before + 1);
    expect(await ceilingReached({ whatsapp_monthly_billed_ceiling: String(before + 1) })).toBe(true);
    expect(await ceilingReached({ whatsapp_monthly_billed_ceiling: "0" })).toBe(false);
  });
});
