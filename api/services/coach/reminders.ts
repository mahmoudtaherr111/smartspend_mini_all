/**
 * Reminders of commitment due dates (docs/decisions/0051-commitments-ecosystem.md), run every five minutes by the
 * `commitment-reminders` job on the scheduler replica.
 *
 * Each open date has stages: some days before it (the commitment's own setting, else the admin's default of 3), the day
 * itself, the day after, then weekly follow-ups (the admin's count, 2 by default). A stage is due once its Cairo day has
 * come and its hour has passed. Several dates of one user due at once become one notification. A date paid or skipped
 * before its stage is never reminded.
 *
 * The job never walks everybody's commitments. `scheduled_cashflows.next_reminder_at` says when each one is to be looked
 * at, under an index: a pass takes those whose moment has come, some hundreds at a time, until none is left. One
 * transaction writes the bell item, a row of `commitment_reminders` (one per date, stage and channel) and the next
 * moment, so a pass cut anywhere goes on from what is left and nobody is told twice. The push follows from the row's
 * `delivery`: what was queued when a server stopped is sent by the next pass, if its day is still the same.
 *
 * Channels: the in-app bell and push for every plan with `commitment_reminders`; WhatsApp only when the admin turned it
 * on with an approved template, the plan has `commitment_whatsapp`, the hour is inside the admin's window, the user's
 * daily cap is not reached, and the user agreed to WhatsApp reminders (the outbox checks that consent).
 * Notifications carry the commitment's name and amount, never a person's phone number.
 */
import Decimal from "decimal.js";
import { and, asc, desc, eq, gt, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import {
  cashflowSettlements, commitmentOverrides, commitmentReminders, commitmentScheduleItems, expenses, inAppNotifications, ledgerCommitmentJobs,
  localUsers, scheduledCashflows, users,
} from "../../../db/schema";
import { notificationType } from "../../../contracts/notification-types";
import { isPlanFeatureEnabled } from "../../../contracts/plan-features";
import { businessTimeLabel, parseBusinessInstant, startOfBusinessDay } from "../../lib/app-time";
import { createLogger } from "../../lib/log";
import { getSystemSettings } from "../../lib/settings-cache";
import { db } from "../../queries/connection";
import { invalidateLedgerCaches } from "../ledger-writer";
import { schedulerIsStopping } from "../scheduler-lock";
import { attachScheduleDetails, REMIND_AGAIN, toScheduleRow } from "./cashflows";
import { matchSavedExpenses, toCommitmentRow, type CommitmentRow } from "./commitments";
import { addDays, occurrences, type Occurrence } from "./schedule";

const log = createLogger("commitment-reminders");

export type ReminderStage = "before" | "due" | "after" | "week1" | "week2";

/** The day each stage of a date falls on; `before` only when reminding some days ahead. */
export function stageDays(dueDay: string, daysBefore: number, followups: number): Array<{ stage: ReminderStage; day: string }> {
  const out: Array<{ stage: ReminderStage; day: string }> = [];
  if (daysBefore > 0) out.push({ stage: "before", day: addDays(dueDay, -daysBefore) });
  out.push({ stage: "due", day: dueDay }, { stage: "after", day: addDays(dueDay, 1) });
  if (followups >= 1) out.push({ stage: "week1", day: addDays(dueDay, 8) });
  if (followups >= 2) out.push({ stage: "week2", day: addDays(dueDay, 15) });
  return out;
}

/** The admin's defaults, for a commitment that does not set its own. */
export interface ReminderDefaults {
  daysBefore: number;
  hour: number;
  followups: number;
}

export interface DueReminder {
  occurrence: Occurrence;
  row: CommitmentRow;
  stage: ReminderStage;
}

/** The stages due now for one user's commitments: pure, so the rules are tested without a database. */
export function remindersDue(
  rows: CommitmentRow[],
  list: Occurrence[],
  now: { day: string; hour: number },
  defaults: ReminderDefaults,
): DueReminder[] {
  const out: DueReminder[] = [];
  for (const occurrence of list) {
    if (occurrence.undated || !["due", "overdue", "partial"].includes(occurrence.status)) continue;
    const row = rows.find((item) => item.id === occurrence.cashflowId);
    if (!row || row.status !== "active" || !row.remindersEnabled) continue;
    const hour = row.remindHour ?? defaults.hour;
    if (now.hour < hour) continue;
    const day = occurrence.effectiveDay ?? occurrence.dueDay;
    for (const stage of stageDays(day, row.remindDaysBefore ?? defaults.daysBefore, defaults.followups)) {
      if (stage.day === now.day) out.push({ occurrence, row, stage: stage.stage });
    }
  }
  return out;
}

/** How far ahead a commitment with no reminder before then is looked at again. */
const LOOK_AGAIN_DAYS = 30;

/** When a commitment's next reminder may fall due: the coming stage of its dates, whatever was paid of them meanwhile. */
export function nextReminderMoment(
  row: Pick<CommitmentRow, "remindDaysBefore" | "remindHour">,
  days: string[],
  now: { day: string; hour: number },
  defaults: ReminderDefaults,
): Date {
  const hour = row.remindHour ?? defaults.hour;
  const daysBefore = row.remindDaysBefore ?? defaults.daysBefore;
  let next = addDays(now.day, LOOK_AGAIN_DAYS);
  for (const day of days) {
    for (const stage of stageDays(day, daysBefore, defaults.followups)) {
      if ((stage.day > now.day || (stage.day === now.day && hour > now.hour)) && stage.day < next) next = stage.day;
    }
  }
  return parseBusinessInstant(`${next}T${String(hour).padStart(2, "0")}:00`);
}

const money = (value: number | null) => (value == null ? "" : `${new Decimal(value).toDecimalPlaces(2).toNumber().toLocaleString("en-US")} ج.م`);

/** Several dates of one direction: their names, what they come to, and the line that says both. */
function summary(items: DueReminder[], lead: "عليك" | "ليك"): { names: string; total: string; body: string } {
  const total = items.reduce((sum, item) => sum.plus(item.occurrence.remaining ?? 0), new Decimal(0)).toNumber();
  const names = items.map((item) => item.row.title).slice(0, 3).join("، ");
  const amount = total ? money(total) : "";
  // Each sentence is written whole, so each has its English in the catalog.
  if (lead === "عليك") return { names, total: amount, body: amount ? `عليك: ${names} · ${amount}.` : `عليك: ${names}.` };
  return { names, total: amount, body: amount ? `ليك: ${names} · ${amount}.` : `ليك: ${names}.` };
}

/** The words of one notification for one or several dates due at once. Money to pay and money to receive are never one sum. */
export function reminderText(items: DueReminder[]): { title: string; body: string } {
  if (items.length > 1) {
    const today = items.every((item) => item.stage === "due");
    const coming = items.filter((item) => item.row.direction === "in");
    const paying = items.filter((item) => item.row.direction !== "in");
    if (!coming.length) {
      return { title: today ? `عليك ${items.length} حاجات النهارده` : `عندك ${items.length} مواعيد دفع`, body: summary(paying, "عليك").body };
    }
    if (!paying.length) {
      return { title: today ? `ليك ${items.length} مبالغ النهارده` : `ليك ${items.length} مبالغ لسه ما وصلتش`, body: summary(coming, "ليك").body };
    }
    const out = summary(paying, "عليك");
    const into = summary(coming, "ليك");
    return {
      title: today ? "مواعيدك النهارده" : `عندك ${items.length} مواعيد`,
      body: out.total && into.total
        ? `عليك: ${out.names} · ${out.total}. ليك: ${into.names} · ${into.total}.`
        : `عليك: ${out.names}. ليك: ${into.names}.`,
    };
  }
  const [{ occurrence, row, stage }] = items;
  const amount = money(occurrence.remaining);
  const lead = amount ? `${amount} ` : "";
  const income = row.direction === "in";
  const day = occurrence.effectiveDay ?? occurrence.dueDay;
  // Taken from a card or account on its own (a subscription, a loan by standing order): the person only needs money there.
  const automatic = !income && ["card", "auto_debit", "app"].includes(row.paymentMethod ?? "");
  if (automatic && stage === "before") {
    return { title: `${row.title} هيتخصم قريب`, body: `${lead}هيتخصم يوم ${day}. اتأكد إن في رصيد كفاية، ولو عايز تلغيه ده وقته.` };
  }
  if (automatic && stage === "due") {
    return { title: `${row.title} بيتخصم النهارده`, body: `${amount ? `${amount} · ` : ""}لو رسالة البنك وصلت هنحسبه لوحده.` };
  }
  switch (stage) {
    case "before":
      return { title: `${row.title} قرّب`, body: income ? `${lead}المفروض توصل يوم ${day}.` : `${lead}ميعادها يوم ${day}.` };
    case "due":
      return { title: income ? `${row.title} النهارده` : `ميعاد ${row.title} النهارده`, body: income ? `${amount} المفروض توصل النهارده.` : `${amount} · لو دفعته دوس «دفعته».` };
    default:
      return { title: `${row.title} لسه مفتوح`, body: `${lead}من يوم ${day}. لو اتدفع سجّله، ولو اتأجل غيّر ميعاده.` };
  }
}

async function plansOf(owners: Array<{ userId: number; userType: string }>) {
  const local = owners.filter((owner) => owner.userType === "local").map((owner) => owner.userId);
  const oauth = owners.filter((owner) => owner.userType !== "local").map((owner) => owner.userId);
  const [a, b] = await Promise.all([
    local.length ? db.select({ id: localUsers.id, plan: localUsers.plan }).from(localUsers).where(inArray(localUsers.id, local)) : Promise.resolve([]),
    oauth.length ? db.select({ id: users.id, plan: users.plan }).from(users).where(inArray(users.id, oauth)) : Promise.resolve([]),
  ]);
  const plans = new Map<string, string>();
  for (const row of a) plans.set(`local:${row.id}`, row.plan);
  for (const row of b) plans.set(`oauth:${row.id}`, row.plan);
  return (owner: { userId: number; userType: string }) => plans.get(`${owner.userType === "local" ? "local" : "oauth"}:${owner.userId}`) ?? "free";
}

type Owner = { userId: number; userType: string };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const ownerKey = (owner: Owner) => `${owner.userType === "local" ? "local" : "oauth"}:${owner.userId}`;

/** Rows of these people, both halves of the identity together. */
function belongsTo(table: { userId: typeof scheduledCashflows.userId; userType: typeof scheduledCashflows.userType }, owners: Owner[]): SQL {
  const byType = new Map<string, Set<number>>();
  for (const owner of owners) byType.set(owner.userType, (byType.get(owner.userType) ?? new Set()).add(owner.userId));
  return or(...[...byType].map(([type, ids]) => and(eq(table.userType, type), inArray(table.userId, [...ids]))))!;
}

/** Commitments whose moment to be looked at has come. */
const dueToLook = (now: Date) => and(
  eq(scheduledCashflows.status, "active"), eq(scheduledCashflows.remindersEnabled, true),
  or(isNull(scheduledCashflows.nextReminderAt), lte(scheduledCashflows.nextReminderAt, now)),
);

interface Pass {
  now: Date;
  clock: { day: string; hour: number };
  defaults: ReminderDefaults;
  settings: Record<string, string>;
  whatsapp: { on: boolean; cap: number };
}

/** The commitments with their items, changed dates and payments, read together for many people. */
async function withDates(tx: Tx, stored: Array<typeof scheduledCashflows.$inferSelect>) {
  const ids = stored.map((row) => row.id);
  const [items, overrides, settled] = await Promise.all([
    tx.select().from(commitmentScheduleItems).where(and(inArray(commitmentScheduleItems.cashflowId, ids), belongsTo(commitmentScheduleItems as never, stored))),
    tx.select().from(commitmentOverrides).where(and(inArray(commitmentOverrides.cashflowId, ids), belongsTo(commitmentOverrides as never, stored))),
    tx.select().from(cashflowSettlements).where(and(inArray(cashflowSettlements.cashflowId, ids), belongsTo(cashflowSettlements as never, stored)))
      .orderBy(desc(cashflowSettlements.dueDay)),
  ]);
  const grouped = <T extends { cashflowId: number }>(rows: T[]) => {
    const map = new Map<number, T[]>();
    for (const row of rows) {
      const list = map.get(row.cashflowId);
      if (list) list.push(row);
      else map.set(row.cashflowId, [row]);
    }
    return map;
  };
  const [itemsOf, overridesOf, settledOf] = [grouped(items), grouped(overrides), grouped(settled)];
  return stored.map((row) => {
    const payments = settledOf.get(row.id) ?? [];
    const [schedule] = attachScheduleDetails([toScheduleRow(row)], { items: itemsOf.get(row.id) ?? [], overrides: overridesOf.get(row.id) ?? [], paid: payments });
    return { row: toCommitmentRow(row, schedule), owner: { userId: row.userId, userType: row.userType }, payments };
  });
}

/**
 * Takes the next people whose commitments are to be looked at: writes the bell item of each one with something due, the
 * rows that say so, and when each commitment is looked at again. Null when nobody is left.
 */
async function takeBatch(pass: Pass, size: number): Promise<{ told: number; failed: number } | null> {
  const page = await db.select({ userId: scheduledCashflows.userId, userType: scheduledCashflows.userType }).from(scheduledCashflows)
    .where(dueToLook(pass.now)).orderBy(asc(scheduledCashflows.nextReminderAt)).limit(size);
  if (!page.length) return null;
  const owners = [...new Map(page.map((owner) => [ownerKey(owner), owner])).values()];
  // All that is due of each person together: it is one notification.
  const candidates = await db.select({ id: scheduledCashflows.id }).from(scheduledCashflows).where(and(belongsTo(scheduledCashflows, owners), dueToLook(pass.now)));
  if (!candidates.length) return { told: 0, failed: 0 };
  const planOf = await plansOf(owners);
  return db.transaction(async (tx) => {
    // Locked by id: a change saved meanwhile waits and then asks for a new look, and a row being changed now is left to the next batch.
    const locked = await tx.select().from(scheduledCashflows).where(inArray(scheduledCashflows.id, candidates.map((row) => row.id)))
      .orderBy(asc(scheduledCashflows.id)).for("update", { skipLocked: true });
    const stored = locked.filter((row) => row.status === "active" && row.remindersEnabled && (!row.nextReminderAt || row.nextReminderAt <= pass.now));
    if (!stored.length) return null;
    const { clock, defaults, settings } = pass;
    const next = new Map<number, Date>();
    const due = new Map<string, { owner: Owner; items: DueReminder[] }>();
    let failed = 0;
    for (const { row, owner, payments } of await withDates(tx, stored)) {
      try {
        const ahead = LOOK_AGAIN_DAYS + 1 + Math.max(0, row.remindDaysBefore ?? defaults.daysBefore);
        const dates = occurrences([row], payments, addDays(clock.day, -20), addDays(clock.day, ahead), clock.day);
        next.set(row.id, nextReminderMoment(row, dates.filter((date) => !date.undated).map((date) => date.effectiveDay ?? date.dueDay), clock, defaults));
        if (!isPlanFeatureEnabled(settings, planOf(owner), "commitment_reminders")) continue;
        const items = remindersDue([row], dates, clock, defaults);
        if (!items.length) continue;
        const mine = due.get(ownerKey(owner));
        if (mine) mine.items.push(...items);
        else due.set(ownerKey(owner), { owner, items });
      } catch (err) {
        // One commitment whose dates cannot be worked out never holds the others back.
        failed += 1;
        next.set(row.id, new Date(pass.now.getTime() + 24 * 3_600_000));
        log.warn({ err, event: "commitment_reminders.dates_failed", cashflowId: row.id }, "A commitment's dates could not be worked out");
      }
    }
    const told = await writeReminders(tx, pass, [...due.values()], planOf);
    // `updated_at` stays: the person changed nothing.
    const moments = [...next].map(([id, at]) => sql`WHEN ${id} THEN ${sql.param(at, scheduledCashflows.nextReminderAt)}`);
    await tx.update(scheduledCashflows).set({
      nextReminderAt: sql`CASE ${scheduledCashflows.id} ${sql.join(moments, sql` `)} END`, updatedAt: sql`${scheduledCashflows.updatedAt}`,
    }).where(inArray(scheduledCashflows.id, [...next.keys()]));
    return { told, failed };
  });
}

/** The bell item and the once-only rows of each person's stages that were not sent before. */
async function writeReminders(tx: Tx, pass: Pass, people: Array<{ owner: Owner; items: DueReminder[] }>, planOf: (owner: Owner) => string): Promise<number> {
  if (!people.length) return 0;
  const once = (item: { cashflowId: number; dueDay: string; stage: string }) => `${item.cashflowId}:${item.dueDay}:${item.stage}`;
  const before = await tx.select({ cashflowId: commitmentReminders.cashflowId, dueDay: commitmentReminders.dueDay, stage: commitmentReminders.stage }).from(commitmentReminders)
    .where(and(inArray(commitmentReminders.cashflowId, people.flatMap((person) => person.items.map((item) => item.row.id))),
      belongsTo(commitmentReminders as never, people.map((person) => person.owner)), eq(commitmentReminders.channel, "push")));
  const sentBefore = new Set(before.map(once));
  const fresh = people.map(({ owner, items }) => ({
    owner, items: items.filter((item) => !sentBefore.has(once({ cashflowId: item.row.id, dueDay: item.occurrence.dueDay, stage: item.stage }))),
  })).filter((person) => person.items.length > 0);
  if (!fresh.length) return 0;
  const { destination } = notificationType("commitment_due");
  const bell = await tx.insert(inAppNotifications).values(fresh.map(({ owner, items }) => ({ ...owner, ...reminderText(items), actionUrl: destination }))).$returningId();
  const overCap = pass.whatsapp.on ? await whatsappToday(tx, pass, fresh.map((person) => person.owner)) : new Set<string>();
  await tx.insert(commitmentReminders).values(fresh.flatMap(({ owner, items }, index) => {
    const whatsapp = pass.whatsapp.on && isPlanFeatureEnabled(pass.settings, planOf(owner), "commitment_whatsapp") && !overCap.has(ownerKey(owner));
    return (whatsapp ? ["push", "whatsapp"] : ["push"]).flatMap((channel) => items.map((item) => ({
      ...owner, cashflowId: item.row.id, dueDay: item.occurrence.dueDay, stage: item.stage, channel,
      notificationId: bell[index].id, delivery: "queued", sentAt: pass.now,
    })));
  }));
  return fresh.length;
}

/** Who already got the day's WhatsApp reminders. */
async function whatsappToday(tx: Tx, pass: Pass, owners: Owner[]): Promise<Set<string>> {
  const counts = await tx.select({ userId: commitmentReminders.userId, userType: commitmentReminders.userType, count: sql<number>`COUNT(*)` }).from(commitmentReminders)
    .where(and(belongsTo(commitmentReminders as never, owners), eq(commitmentReminders.channel, "whatsapp"), gte(commitmentReminders.sentAt, new Date(pass.now.getTime() - 24 * 3_600_000))))
    .groupBy(commitmentReminders.userId, commitmentReminders.userType);
  return new Set(counts.filter((row) => Number(row.count) >= pass.whatsapp.cap).map(ownerKey));
}

/**
 * Hands the queued reminders of one channel over, each marked before it goes so it never goes twice. One queued on an
 * earlier day (the server was down since) is dropped: its words say "today", and the bell has it.
 */
async function deliverQueued(channel: "push" | "whatsapp", now: Date, send: (items: Array<Owner & { title: string; body: string }>) => Promise<unknown>): Promise<number> {
  const ofChannel = (state: string) => and(eq(commitmentReminders.delivery, state), eq(commitmentReminders.channel, channel));
  let failed = 0;
  for (;;) {
    const queued = await db.selectDistinct({ id: commitmentReminders.notificationId, sentAt: commitmentReminders.sentAt }).from(commitmentReminders).where(ofChannel("queued")).limit(500);
    const ids = queued.map((row) => row.id!);
    if (!ids.length) return failed;
    const today = startOfBusinessDay(now);
    const current = queued.filter((row) => row.sentAt >= today).map((row) => row.id!);
    const items = current.length
      ? await db.select({ userId: inAppNotifications.userId, userType: inAppNotifications.userType, title: inAppNotifications.title, body: inAppNotifications.body })
        .from(inAppNotifications).where(inArray(inAppNotifications.id, current))
      : [];
    await db.update(commitmentReminders).set({ delivery: "sending" }).where(and(ofChannel("queued"), inArray(commitmentReminders.notificationId, ids)));
    try {
      if (items.length) await send(items);
    } catch (err) {
      failed += items.length;
      log.warn({ err, event: "commitment_reminders.delivery_failed", channel, people: items.length }, "Commitment reminders could not be handed over");
    }
    await db.update(commitmentReminders).set({ delivery: null }).where(and(ofChannel("sending"), inArray(commitmentReminders.notificationId, ids)));
  }
}

export async function deliverCommitmentReminders(now = new Date(), batchSize = 300): Promise<{ sent: number; whatsapp: number; failed: number }> {
  const settings = await getSystemSettings().catch(() => ({} as Record<string, string>));
  const number = (key: string, fallback: number) => {
    const value = Number.parseInt(settings[key] ?? "", 10);
    return Number.isFinite(value) ? value : fallback;
  };
  const defaults = { daysBefore: number("commitments_remind_days_default", 3), hour: number("commitments_remind_hour_default", 10), followups: number("commitments_overdue_followups", 2) };
  const [day, time] = businessTimeLabel(now).split(" ");
  const hour = Number(time.slice(0, 2));
  const [fromHour, toHour] = (settings.commitments_whatsapp_hours ?? "9-21").split("-").map((part) => Number.parseInt(part, 10));
  const pass: Pass = {
    now, clock: { day, hour }, defaults, settings,
    whatsapp: {
      on: settings.commitments_whatsapp_enabled === "true" && !!settings.commitments_whatsapp_template && hour >= (fromHour || 0) && hour < (toHour || 24),
      cap: number("commitments_whatsapp_daily_cap", 3),
    },
  };
  let whatsapp = 0;
  let failed = 0;
  const handOver = async () => {
    const { sendPushToPeople } = await import("../../notification-engine");
    const { destination } = notificationType("commitment_due");
    failed += await deliverQueued("push", now, (items) =>
      sendPushToPeople(items.map((item) => ({ ...item, actionUrl: destination, type: "commitment_due" })), { now }),
    );
    failed += await deliverQueued("whatsapp", now, async (items) => {
      const { enqueueMessage } = await import("../../lib/whatsapp/outbox");
      for (const item of items) {
        const outcome = await enqueueMessage({
          owner: { userId: item.userId, userType: item.userType === "local" ? "local" : "oauth" },
          purpose: "reminder",
          message: { name: settings.commitments_whatsapp_template!, language: settings.commitments_whatsapp_template_lang || "ar", body: [item.title, item.body] },
        });
        if (outcome.enqueued) whatsapp += 1;
      }
    });
  };
  // Marked as being sent by a server that stopped: nobody knows whether they went, and once is the rule.
  await db.update(commitmentReminders).set({ delivery: null }).where(eq(commitmentReminders.delivery, "sending"));
  await handOver();
  let sent = 0;
  while (!schedulerIsStopping()) {
    const batch = await takeBatch(pass, batchSize);
    if (!batch) break;
    sent += batch.told;
    failed += batch.failed;
    if (batch.told) await handOver();
  }
  return { sent, whatsapp, failed };
}

/** The admin changed the default days, hour or follow-ups: every commitment's next moment is worked out again. */
export async function remindAllAgain(): Promise<void> {
  for (let last = 0; ;) {
    const ids = (await db.select({ id: scheduledCashflows.id }).from(scheduledCashflows).where(gt(scheduledCashflows.id, last))
      .orderBy(asc(scheduledCashflows.id)).limit(5000)).map((row) => row.id);
    if (!ids.length) return;
    const first = ids[0];
    last = ids[ids.length - 1];
    await db.update(scheduledCashflows).set({ ...REMIND_AGAIN, updatedAt: sql`${scheduledCashflows.updatedAt}` })
      .where(and(gte(scheduledCashflows.id, first), lte(scheduledCashflows.id, last)));
  }
}

/**
 * Links a payment the capture worker just recorded to its commitment at once, in the same process, instead of at the
 * next sweep: the phone's notice can then say what it paid. Under the same plan rule as the sweep; a failure leaves
 * the payment's job for the sweep. Returns the link results.
 */
export async function matchCapturedNow(owner: { userId: number; userType: string }, plan: string | null | undefined, expenseIds: number[]) {
  if (!expenseIds.length) return [];
  if (!isPlanFeatureEnabled(await getSystemSettings(), plan ?? "free", "commitment_capture_link")) return [];
  await invalidateLedgerCaches(owner.userId, owner.userType);
  return matchSavedExpenses(owner, expenseIds);
}

export async function sweepLedgerCommitmentJobs(now = new Date()): Promise<{ checked: number }> {
  const jobs = await db.select({ userId: ledgerCommitmentJobs.userId, userType: ledgerCommitmentJobs.userType,
    expenseId: ledgerCommitmentJobs.expenseId, source: expenses.source }).from(ledgerCommitmentJobs)
    .leftJoin(expenses, and(eq(expenses.id, ledgerCommitmentJobs.expenseId), eq(expenses.userId, ledgerCommitmentJobs.userId),
      eq(expenses.userType, ledgerCommitmentJobs.userType)))
    .where(lte(ledgerCommitmentJobs.nextAttemptAt, now))
    .orderBy(asc(ledgerCommitmentJobs.nextAttemptAt), asc(ledgerCommitmentJobs.expenseId)).limit(100);
  const captured = jobs.filter(job => job.source === "sms");
  const captureAccess = captured.length
    ? await Promise.all([getSystemSettings(), plansOf(captured)])
    : null;
  for (const job of jobs) {
    const captureDisabled = job.source === "sms" && captureAccess &&
      !isPlanFeatureEnabled(captureAccess[0], captureAccess[1](job), "commitment_capture_link");
    if (job.source === null || captureDisabled) {
      await db.delete(ledgerCommitmentJobs).where(and(eq(ledgerCommitmentJobs.expenseId, job.expenseId),
        eq(ledgerCommitmentJobs.userId, job.userId), eq(ledgerCommitmentJobs.userType, job.userType)));
      continue;
    }
    await invalidateLedgerCaches(job.userId, job.userType);
    await matchSavedExpenses(job, [job.expenseId]);
  }
  return { checked: jobs.length };
}
