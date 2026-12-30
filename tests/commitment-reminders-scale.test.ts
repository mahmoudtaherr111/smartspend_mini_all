/**
 * Commitment reminders for more people than one pass used to take: everybody due today is told, once, whatever stops
 * the server on the way, and a pass with nothing due reads no commitment. Needs MySQL (`npm run test:db`).
 */
import { and, between, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const pushed: string[] = [];
const texts = new Map<string, string>();
/** How many more batches this process takes before it is told to stop; null: it runs to the end. */
let batchesLeft: number | null = null;
vi.mock("../api/services/firebase", () => ({
  isFirebaseInitialized: true,
  messaging: {
    sendEach: async (messages: Array<{ token: string; notification: { title: string } }>) => {
      for (const message of messages) {
        pushed.push(message.token);
        texts.set(message.token, message.notification.title);
      }
      return { responses: messages.map(() => ({ success: true })) };
    },
  },
}));
vi.mock("../api/services/scheduler-lock", async (original) => ({
  ...(await original<typeof import("../api/services/scheduler-lock")>()),
  schedulerIsStopping: () => batchesLeft !== null && batchesLeft-- <= 0,
}));

const { commitmentReminders, inAppNotifications, localUsers, pushSubscriptions, scheduledCashflows, userProfiles, users } = await import("../db/schema");
const { businessDateKey, parseBusinessInstant } = await import("../api/lib/app-time");
const { db } = await import("../api/queries/connection");
const { deliverCommitmentReminders, remindAllAgain } = await import("../api/services/coach/reminders");
const { updateCashflow } = await import("../api/services/coach/cashflows");
const { setOverride } = await import("../api/services/coach/commitments");
const { addDays } = await import("../api/services/coach/schedule");

const PEOPLE = 6000;
const FIRST = 7_300_001;
const LAST = FIRST + PEOPLE - 1;
const today = businessDateKey();
const at = (hour: number, day = today) => parseBusinessInstant(`${day}T${String(hour).padStart(2, "0")}:00`);
const ready = process.env.RUN_DB_INTEGRATION === "1";
const ids = Array.from({ length: PEOPLE }, (_, index) => FIRST + index);
const chunks = <T>(list: T[]) => Array.from({ length: Math.ceil(list.length / 1000) }, (_, index) => list.slice(index * 1000, (index + 1) * 1000));

async function clean() {
  if (!ready) return;
  for (const table of [commitmentReminders, inAppNotifications, pushSubscriptions, scheduledCashflows, userProfiles]) await db.delete(table).where(between(table.userId, FIRST, LAST));
  await db.delete(localUsers).where(between(localUsers.id, FIRST, LAST));
  await db.delete(users).where(between(users.id, FIRST, LAST));
}

const commitment = (userId: number, over: Partial<typeof scheduledCashflows.$inferInsert> = {}): typeof scheduledCashflows.$inferInsert => ({
  userId, userType: "local", kind: "rent", direction: "out", title: "الإيجار", amount: "4000.00", recurrence: "monthly", startDay: today, shape: "recurring", remindHour: 10, ...over,
});
const bellOf = (userId: number, userType = "local") => db.select().from(inAppNotifications).where(and(eq(inAppNotifications.userId, userId), eq(inAppNotifications.userType, userType)));

beforeAll(async () => {
  await clean();
  if (!ready) return;
  for (const chunk of chunks(ids)) {
    await db.insert(localUsers).values(chunk.map((id) => ({ id, name: `Synthetic ${id}`, phone: `syn-${id}`, password: "synthetic" })));
    await db.insert(scheduledCashflows).values(chunk.map((id) => commitment(id)));
    await db.insert(pushSubscriptions).values(chunk.map((id) => ({ userId: id, userType: "local", fcmToken: `token-${id}`, tokenHash: `scale-${id}`, deviceType: "android" })));
  }
  // The same number is another person among the Google accounts.
  await db.insert(users).values({ id: FIRST, unionId: `syn-${FIRST}`, name: "Synthetic Google" });
  await db.insert(scheduledCashflows).values(commitment(FIRST, { userType: "oauth", title: "القسط" }));
  // The second person has a salary the same day, and their app is in English.
  await db.insert(scheduledCashflows).values(commitment(FIRST + 1, { kind: "salary", direction: "in", title: "Salary", amount: "15000.00" }));
  await db.insert(userProfiles).values({ userId: FIRST + 1, userType: "local", preferences: { language: "en" } });
}, 120_000);
afterAll(clean, 60_000);

describe.runIf(ready)("commitment reminders for 6,000 people due the same day", () => {
  it("tells nobody before the hour", async () => {
    await deliverCommitmentReminders(at(9));
    expect(await bellOf(FIRST)).toHaveLength(0);
    expect(pushed).toHaveLength(0);
  }, 120_000);

  it("tells every one of them once, though the server stops on the way", async () => {
    batchesLeft = 3;
    const first = await deliverCommitmentReminders(at(10));
    batchesLeft = null;
    expect(first.sent).toBeGreaterThan(0);
    expect(first.sent).toBeLessThan(PEOPLE);

    // As a server that died leaves it: one person's reminder written and never handed over, another's cut in the middle.
    const [waiting, cut] = pushed.splice(0, 2).map((token) => Number(token.slice("token-".length)));
    const mark = (userId: number, delivery: string) => db.update(commitmentReminders).set({ delivery }).where(and(eq(commitmentReminders.userId, userId), eq(commitmentReminders.userType, "local")));
    await mark(waiting, "queued");
    await mark(cut, "sending");

    const started = Date.now();
    await deliverCommitmentReminders(at(10));
    const took = Date.now() - started;
    const told = await db.select({ userId: inAppNotifications.userId, count: sql<number>`COUNT(*)` }).from(inAppNotifications)
      .where(and(between(inAppNotifications.userId, FIRST, LAST), eq(inAppNotifications.userType, "local"))).groupBy(inAppNotifications.userId);
    expect(told).toHaveLength(PEOPLE);
    expect(told.filter((row) => Number(row.count) !== 1)).toEqual([]);
    expect(new Set(pushed).size).toBe(pushed.length);
    expect(ids.filter((id) => !pushed.includes(`token-${id}`))).toEqual([cut]);
    console.info(`reminded the rest of ${PEOPLE} people in ${took} ms`);
    // 40,000 people due at one hour are done well inside it.
    expect(took * (40_000 / PEOPLE)).toBeLessThan(30 * 60_000);
  }, 300_000);

  it("keeps the two halves of the identity apart, and money to pay apart from money to receive", async () => {
    expect((await bellOf(FIRST, "oauth")).map((item) => item.title)).toEqual(["ميعاد القسط النهارده"]);
    expect((await bellOf(FIRST)).map((item) => item.title)).toEqual(["ميعاد الإيجار النهارده"]);
    const [both] = await bellOf(FIRST + 1);
    expect(both).toMatchObject({ title: "مواعيدك النهارده", body: "عليك: الإيجار · 4,000 ج.م. ليك: Salary · 15,000 ج.م." });
    expect(texts.get(`token-${FIRST + 1}`)).toBe("Due today");
  });

  it("looks at no commitment when nothing is due, by the index", async () => {
    const looked = (await db.select({ count: sql<number>`COUNT(*)` }).from(scheduledCashflows)
      .where(and(eq(scheduledCashflows.status, "active"), eq(scheduledCashflows.remindersEnabled, true), sql`(${scheduledCashflows.nextReminderAt} IS NULL OR ${scheduledCashflows.nextReminderAt} <= ${at(11)})`)))[0];
    expect(Number(looked.count)).toBe(0);
    const before = pushed.length;
    const started = Date.now();
    expect(await deliverCommitmentReminders(at(11))).toEqual({ sent: 0, whatsapp: 0, failed: 0 });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(pushed).toHaveLength(before);
    const [plan] = await db.execute(sql`EXPLAIN SELECT user_id FROM scheduled_cashflows WHERE status = 'active' AND reminders_enabled = 1 AND (next_reminder_at IS NULL OR next_reminder_at <= NOW()) ORDER BY next_reminder_at LIMIT 300`);
    expect((plan as unknown as Array<{ key: string }>)[0].key).toBe("scheduled_cashflows_reminder_idx");
  });

  it("follows a change of a date or an hour at the next pass, and the next stage by itself", async () => {
    const mine = { userId: FIRST + 2, userType: "local" };
    const [row] = await db.select().from(scheduledCashflows).where(eq(scheduledCashflows.userId, FIRST + 2));
    expect(businessDateKey(row.nextReminderAt!)).toBe(addDays(today, 1));
    await setOverride(mine, row.id, today, { action: "move", newDay: addDays(today, 3) });
    await deliverCommitmentReminders(at(12));
    expect((await bellOf(mine.userId)).map((item) => item.title).sort()).toEqual(["الإيجار قرّب", "ميعاد الإيجار النهارده"].sort());

    await updateCashflow(mine, row.id, { remindHour: 13 });
    await deliverCommitmentReminders(at(12));
    const [changed] = await db.select().from(scheduledCashflows).where(eq(scheduledCashflows.id, row.id));
    // Its hour has not come today, so today is looked at once more; the stage was sent and is not sent twice.
    expect(changed.nextReminderAt).toEqual(at(13));

    // The day after: whoever did not pay hears once more.
    const other = FIRST + 3;
    await deliverCommitmentReminders(at(10, addDays(today, 1)));
    expect((await bellOf(other)).map((item) => item.title).sort()).toEqual(["الإيجار لسه مفتوح", "ميعاد الإيجار النهارده"].sort());

    // The admin changes a default: every commitment is looked at again, and nobody is told a second time.
    const bellBefore = (await db.select({ count: sql<number>`COUNT(*)` }).from(inAppNotifications))[0].count;
    await remindAllAgain();
    expect((await db.select().from(scheduledCashflows).where(eq(scheduledCashflows.id, row.id)))[0].nextReminderAt).toBeNull();
    expect((await deliverCommitmentReminders(at(10, addDays(today, 1)))).sent).toBe(0);
    expect((await db.select({ count: sql<number>`COUNT(*)` }).from(inAppNotifications))[0].count).toBe(bellBefore);
    expect(await db.select().from(commitmentReminders).where(and(inArray(commitmentReminders.delivery, ["queued", "sending"]), between(commitmentReminders.userId, FIRST, LAST)))).toEqual([]);
  }, 300_000);
});
