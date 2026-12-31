/**
 * Messages an admin sends to many people, at once from the console or at a time they set. A message is a row of
 * `notification_sends`; the protected job `scheduled-notifications` sends it, some hundreds of people at a time.
 *
 * One transaction moves the send's position, writes a row per person in `notification_logs` (unique per send and
 * person) and their bell items; the push follows, each row marked before it goes. A server that stops in the middle is
 * followed by the next run from that position: nobody is left out and nobody gets the message twice. A person whose
 * push was being handed over at that moment is not tried again, since nobody knows whether it went; the bell has it.
 *
 * A message is made once per key: the console sends the same key when the same message is pressed again, and a
 * scheduled one is keyed by its template and time.
 */
import { and, asc, eq, gt, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { expenseDailyRollups, inAppNotifications, localUsers, notificationLogs, notificationSends, notificationTemplates, users } from "../../db/schema";
import { isUrgentNotificationType, notificationType } from "../../contracts/notification-types";
import { savedAppLanguages } from "../lib/app-language-choice";
import { createLogger } from "../lib/log";
import { devicesOf, emptyDeliveryReport, flushDeferredQuietPushes, isQuietHours, parseSegment, sendPushBatch } from "../notification-engine";
import { db } from "../queries/connection";
import { schedulerIsStopping } from "./scheduler-lock";

const log = createLogger("notification-sends");

/** Who a message is for: one person, or everybody a plan, a number of saved entries and a kind of phone let in. */
export interface SendAudience {
  person?: { userId: number; userType: "oauth" | "local" };
  plan?: "all" | "free" | "pro" | "ultra";
  minUsage?: number;
  /** Which phones get the push; the bell has it either way. */
  device?: "all" | "web" | "ios" | "android";
}

export interface SendMessage {
  requestKey: string;
  type: string;
  titleAr: string;
  bodyAr: string;
  titleEn?: string | null;
  bodyEn?: string | null;
  actionUrl: string;
  audience: SendAudience;
  templateId?: number | null;
  createdBy?: number | null;
}

type Send = typeof notificationSends.$inferSelect;
type Person = { userId: number; userType: "oauth" | "local" };

const PEOPLE_PER_BATCH = 500;
/** Between batches that sent pushes: Firebase asks for a ramp, not every message at once. */
const BATCH_PAUSE_MS = 2000;
/** Longer than a batch takes; a server that died holds a send no longer than this. */
const LEASE_MS = 3 * 60_000;

const affected = (result: unknown) => Number((result as [{ affectedRows?: number }])[0]?.affectedRows ?? 0);
const personKey = (person: { userId: number | null; userType: string | null }) => `${person.userType}:${person.userId}`;

/** Keeps a message to be sent; the same key again is the same message. Returns its id. */
export async function queueSend(message: SendMessage, executor: Pick<typeof db, "insert" | "select"> = db): Promise<number> {
  // An English message is both of its texts: half of one would mix the two languages.
  const english = message.titleEn?.trim() && message.bodyEn?.trim() ? { titleEn: message.titleEn.trim(), bodyEn: message.bodyEn.trim() } : {};
  await executor.insert(notificationSends).ignore().values({
    requestKey: message.requestKey, type: message.type, titleAr: message.titleAr, bodyAr: message.bodyAr, ...english,
    actionUrl: message.actionUrl, audience: message.audience, templateId: message.templateId ?? null, createdBy: message.createdBy ?? null,
  });
  const [row] = await executor.select({ id: notificationSends.id }).from(notificationSends).where(eq(notificationSends.requestKey, message.requestKey)).limit(1);
  return row.id;
}

const templateKey = (template: { id: number; sendAt: Date | null }) => `template:${template.id}:${template.sendAt?.getTime() ?? 0}`;

/** Whether a scheduled message already went out at the time it holds: only another time sends it again. */
export async function wasSentAtItsTime(templateId: number): Promise<boolean> {
  const [template] = await db.select().from(notificationTemplates).where(eq(notificationTemplates.id, templateId)).limit(1);
  if (!template || template.eventType !== "manual_scheduled" || !template.sendAt) return false;
  const [send] = await db.select({ id: notificationSends.id }).from(notificationSends).where(eq(notificationSends.requestKey, templateKey(template))).limit(1);
  return Boolean(send);
}

/** Turns each scheduled message whose time has come into a send, and switches it off, in one transaction. */
async function queueScheduled(now: Date): Promise<void> {
  const due = and(eq(notificationTemplates.isActive, true), eq(notificationTemplates.eventType, "manual_scheduled"), lte(notificationTemplates.sendAt, now));
  const templates = await db.select({ id: notificationTemplates.id }).from(notificationTemplates).where(due);
  for (const { id } of templates) {
    await db.transaction(async (tx) => {
      const [template] = await tx.select().from(notificationTemplates).where(and(eq(notificationTemplates.id, id), due)).for("update");
      if (!template) return;
      const segment = parseSegment(template.targetSegment);
      const audience: SendAudience = segment.userId && segment.userType
        ? { person: { userId: Number(segment.userId), userType: segment.userType === "oauth" ? "oauth" : "local" }, device: segment.device }
        : { plan: segment.plan, minUsage: Number(segment.minUsage) || undefined, device: segment.device };
      await queueSend({
        requestKey: templateKey(template), type: segment.service === true ? "service_notice" : template.eventType, templateId: id, createdBy: template.createdBy, audience,
        titleAr: template.titleTemplateAr || template.titleTemplate || "", bodyAr: template.bodyTemplateAr || template.bodyTemplate || "",
        titleEn: template.titleTemplateEn, bodyEn: template.bodyTemplateEn, actionUrl: notificationType(template.eventType).destination,
      }, tx);
      await tx.update(notificationTemplates).set({ isActive: false }).where(eq(notificationTemplates.id, id));
    });
  }
}

/** The accounts of one kind a message is for, after `lastId`. */
async function nextPeople(audience: SendAudience, userType: "oauth" | "local", lastId: number, limit: number): Promise<number[]> {
  const table = userType === "oauth" ? users : localUsers;
  const conditions: Array<SQL | undefined> = [gt(table.id, lastId)];
  if (audience.person) {
    if (audience.person.userType !== userType) return [];
    conditions.push(eq(table.id, audience.person.userId));
  }
  if (audience.plan && audience.plan !== "all") conditions.push(audience.plan === "pro" ? sql`${table.plan} LIKE 'pro%'` : eq(table.plan, audience.plan));
  if (audience.minUsage && audience.minUsage > 0) {
    conditions.push(sql`(SELECT COALESCE(SUM(${expenseDailyRollups.txnCount}), 0) FROM ${expenseDailyRollups} WHERE ${expenseDailyRollups.userId} = ${table.id} AND ${expenseDailyRollups.userType} = ${userType}) >= ${audience.minUsage}`);
  }
  const rows = await db.select({ id: table.id }).from(table).where(and(...conditions)).orderBy(asc(table.id)).limit(limit);
  return rows.map((row) => row.id);
}

/** The words each person gets: the English when the message has it and their app is in English. */
async function wordsFor(send: Send, people: Person[]) {
  const languages = send.titleEn && send.bodyEn ? await savedAppLanguages(people) : new Map<string, string>();
  return (person: Person) => (languages.get(personKey(person)) === "en"
    ? { title: send.titleEn!, body: send.bodyEn!, lang: "en" }
    : { title: send.titleAr, body: send.bodyAr, lang: "ar" });
}

/** Sends the push of people whose row is queued, and writes on each row and on the send what became of it. */
async function push(send: Send, people: Person[], now?: Date): Promise<number> {
  if (!people.length) return 0;
  const rowsOf = (list: Person[], status: string) => and(eq(notificationLogs.sendId, send.id), eq(notificationLogs.status, status),
    or(...(["oauth", "local"] as const).map((type) => {
      const ids = list.filter((person) => person.userType === type).map((person) => person.userId);
      return ids.length ? and(eq(notificationLogs.userType, type), inArray(notificationLogs.userId, ids)) : sql`false`;
    })));
  await db.update(notificationLogs).set({ status: "sending" }).where(rowsOf(people, "queued"));
  const { device } = send.audience as SendAudience;
  const devices = await devicesOf(people);
  const wordsOf = await wordsFor(send, people);
  const reachable = new Map(people.map((person) => [personKey(person), (devices.get(personKey(person)) ?? []).filter((sub) => !device || device === "all" || sub.deviceType === device)]));
  const items = people.flatMap((person) => reachable.get(personKey(person))!.map((sub) => ({ ...wordsOf(person), actionUrl: send.actionUrl, type: send.type, sub })));
  const report = items.length
    ? await sendPushBatch(items, { now, sendId: send.id, templateId: send.templateId })
    : emptyDeliveryReport();
  // Someone who switched this kind off (or reached today's reminder cap) has it in the bell only, like someone with no phone.
  const bellOnly = (person: Person) =>
    reachable.get(personKey(person))!.length === 0 ||
    report.muted.has(personKey(person)) ||
    report.cappedUsers.has(personKey(person));
  const deferred = people.filter(
    (person) => !bellOnly(person) && !report.reachedUsers.has(personKey(person)) && report.deferredUsers.has(personKey(person)),
  );
  const missed = people.filter(
    (person) => !bellOnly(person) && !report.reachedUsers.has(personKey(person)) && !report.deferredUsers.has(personKey(person)),
  );
  const inBellOnly = people.filter(bellOnly);
  const errorMessage = Object.entries(report.errors).map(([code, count]) => `${code} x${count}`).join(", ").slice(0, 500) || null;
  await db.transaction(async (tx) => {
    if (deferred.length) await tx.update(notificationLogs).set({ status: "queued" }).where(rowsOf(deferred, "sending"));
    if (missed.length) await tx.update(notificationLogs).set({ status: "failed", errorMessage }).where(rowsOf(missed, "sending"));
    if (inBellOnly.length) await tx.update(notificationLogs).set({ status: "sent", sentVia: "in_app" }).where(rowsOf(inBellOnly, "sending"));
    await tx.update(notificationLogs).set({ status: "sent" }).where(rowsOf(people, "sending"));
    await tx.update(notificationSends).set({
      devices: sql`${notificationSends.devices} + ${report.devices}`, sent: sql`${notificationSends.sent} + ${report.sent}`,
      failed: sql`${notificationSends.failed} + ${report.failed}`, removed: sql`${notificationSends.removed} + ${report.removed}`,
      leaseUntil: new Date(Date.now() + LEASE_MS),
    }).where(eq(notificationSends.id, send.id));
  });
  return report.devices;
}

/** Sends one message to its end, or until the server stops. Nothing when another process holds it. */
export async function runSend(id: number, options: { pauseMs?: number; now?: Date } = {}): Promise<void> {
  const free = or(isNull(notificationSends.leaseUntil), lte(notificationSends.leaseUntil, new Date()));
  const taken = await db.update(notificationSends).set({ status: "sending", leaseUntil: new Date(Date.now() + LEASE_MS) })
    .where(and(eq(notificationSends.id, id), inArray(notificationSends.status, ["queued", "sending"]), free));
  if (affected(taken) !== 1) return;
  const [send] = await db.select().from(notificationSends).where(eq(notificationSends.id, id));

  // What a server that stopped left behind.
  const ofState = (status: string) => and(eq(notificationLogs.sendId, id), eq(notificationLogs.status, status));
  await db.update(notificationLogs).set({ status: "failed", errorMessage: "interrupted" }).where(ofState("sending"));
  const waiting = await db.select({ userId: notificationLogs.userId, userType: notificationLogs.userType }).from(notificationLogs).where(ofState("queued"));
  await push(send, waiting as Person[], options.now);

  const audience = send.audience as SendAudience;
  let position: { type: "oauth" | "local"; id: number } = { type: send.cursorType === "local" ? "local" : "oauth", id: send.cursorId };
  while (!schedulerIsStopping()) {
    const ids = await nextPeople(audience, position.type, position.id, PEOPLE_PER_BATCH);
    if (!ids.length && position.type === "local") {
      await db.update(notificationSends).set({ status: "done", leaseUntil: null, finishedAt: new Date() }).where(eq(notificationSends.id, id));
      return;
    }
    const next = ids.length ? { type: position.type, id: ids[ids.length - 1] } : { type: "local" as const, id: 0 };
    const people = ids.map((userId): Person => ({ userId, userType: position.type }));
    const wordsOf = await wordsFor(send, people);
    const from = position;
    const mine = await db.transaction(async (tx) => {
      // The position moves only from where this run read it: a second run of the same send stops here.
      const moved = await tx.update(notificationSends).set({
        cursorType: next.type, cursorId: next.id, people: sql`${notificationSends.people} + ${people.length}`, leaseUntil: new Date(Date.now() + LEASE_MS),
      }).where(and(eq(notificationSends.id, id), eq(notificationSends.cursorType, from.type), eq(notificationSends.cursorId, from.id)));
      if (affected(moved) !== 1) return false;
      if (!people.length) return true;
      await tx.insert(notificationLogs).values(people.map((person) => ({ ...person, templateId: send.templateId, sendId: id, sentVia: "push", status: "queued", sentAt: new Date() })));
      await tx.insert(inAppNotifications).values(people.map((person) => {
        const { title, body } = wordsOf(person);
        return { ...person, title, body, actionUrl: send.actionUrl };
      }));
      return true;
    });
    if (!mine) return;
    position = next;
    const devices = await push(send, people, options.now);
    if (devices > 0 && people.length === PEOPLE_PER_BATCH) await new Promise((resolve) => setTimeout(resolve, options.pauseMs ?? BATCH_PAUSE_MS));
  }
  // Stopping: the next run takes it at once.
  await db.update(notificationSends).set({ leaseUntil: null }).where(eq(notificationSends.id, id));
}

/** The job `scheduled-notifications`, every minute: what is due now, then whatever is not finished, oldest first. */
export async function processNotificationSends(now = new Date(), options: { pauseMs?: number } = {}): Promise<void> {
  const quiet = isQuietHours(now);
  if (!quiet) {
    await flushDeferredQuietPushes(now).catch((err) => {
      log.error({ err, event: "notification_sends.quiet_flush_failed" }, "Could not flush pushes held for quiet hours");
    });
  }
  await queueScheduled(now);
  const open = await db.select({ id: notificationSends.id, type: notificationSends.type }).from(notificationSends).where(inArray(notificationSends.status, ["queued", "sending"])).orderBy(asc(notificationSends.id));
  for (const { id, type } of open) {
    if (schedulerIsStopping()) return;
    if (quiet && !isUrgentNotificationType(type)) continue;
    try {
      await runSend(id, { ...options, now });
    } catch (err) {
      // It keeps its position; the next run goes on from there. The others are not held back by it.
      log.error({ err, event: "notification_sends.failed", sendId: id }, "A message to many people stopped before its end");
    }
  }
}

/** How a send stands, for the console. */
export async function sendProgress(id: number) {
  const [row] = await db.select({
    id: notificationSends.id, status: notificationSends.status, people: notificationSends.people, devices: notificationSends.devices,
    sent: notificationSends.sent, failed: notificationSends.failed, removed: notificationSends.removed,
  }).from(notificationSends).where(eq(notificationSends.id, id)).limit(1);
  return row ?? null;
}

/** The latest messages with how each one stands. */
export async function recentSends(limit = 20) {
  return db.select({
    id: notificationSends.id, title: notificationSends.titleAr, status: notificationSends.status, people: notificationSends.people, devices: notificationSends.devices,
    sent: notificationSends.sent, failed: notificationSends.failed, createdAt: notificationSends.createdAt, finishedAt: notificationSends.finishedAt,
  }).from(notificationSends).orderBy(sql`${notificationSends.id} DESC`).limit(limit);
}
