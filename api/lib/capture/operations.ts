/**
 * Running capture in production (decision 0032): the breaker that stops recording a bank on its own when its
 * recordings are taken back, the admin's bulk undo of what one bank's messages recorded in a period, and the numbers
 * the console shows per bank and kind. Every count comes from `capture_events` (which keeps the bank and the reader
 * version after the signals are gone) and `capture_ai_jobs`; a one-time code is stored nowhere, so what was dropped as
 * one is counted apart, per bank and day (`capture_drop_days`).
 */
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, notInArray, or, sql } from "drizzle-orm";
import {
  captureAiJobs,
  captureConsents,
  captureDevices,
  captureEvents,
  captureMarkers,
  captureSources,
  captureUsage,
  expenses,
  inAppNotifications,
  systemSettings,
} from "../../../db/schema";
import { getDb } from "../../queries/connection";
import { notifyAdmins } from "../../services/admin-alerts";
import { afterLedgerWrite, deleteLedgerEntryInTx, lockLedgerOwner } from "../../services/ledger-writer";
import { savedAppLanguages } from "../app-language-choice";
import { businessDateKey } from "../app-time";
import { createLogger } from "../log";
import { getSystemSettings, invalidateSettingsCache } from "../settings-cache";
import { getCaptureCatalog } from "./catalog";
import { autoPolicyOf, releaseQuota } from "./intake";
import { captureDropsSince } from "./drops";

const log = createLogger("capture-operations");

/** Payments a bank recorded on its own in a day before its undo rate means anything. */
export const BREAKER_MIN_AUTO = 20;
/** More than this share of them taken back (undone or deleted from the ledger) stops the bank. */
export const BREAKER_MAX_UNDONE = 0.05;
const DAY_MS = 24 * 3600 * 1000;

/** Recordings of one person that count: a busy phone, or a script, weighs no more than this. */
export const BREAKER_MAX_PER_PERSON = 5;
/** Different people who took a recording back before a bank is judged: one person's habit is not a bank's fault. */
export const BREAKER_MIN_PEOPLE = 3;

export interface SourceAutoStats {
  sourceSlug: string;
  /** Recordings on their own, at most `BREAKER_MAX_PER_PERSON` of each person. */
  auto: number;
  /** Of those, the ones taken back, in the share each person took back. */
  undone: number;
  /** How many people took one back. */
  people: number;
}

/** The banks whose recordings on their own were taken back too often to keep recording them without a question. */
export function breakerTrips(stats: SourceAutoStats[]): string[] {
  return stats.filter((row) => row.auto >= BREAKER_MIN_AUTO && row.people >= BREAKER_MIN_PEOPLE && row.undone / row.auto > BREAKER_MAX_UNDONE).map((row) => row.sourceSlug);
}

/** When each bank was last stopped or let go again (`capture_breaker_since`, slug to ISO time): it is judged from there. */
async function judgedSince(): Promise<Record<string, string>> {
  try {
    const kept = JSON.parse((await getSystemSettings()).capture_breaker_since || "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(kept).filter((entry): entry is [string, string] => typeof entry[1] === "string" && !Number.isNaN(Date.parse(entry[1]))));
  } catch {
    return {};
  }
}

/** Writes the stopped banks and, from `now`, a clean slate for `slugs`. */
async function savePaused(paused: string[], slugs: string[], now: Date): Promise<void> {
  const recent = Object.entries(await judgedSince()).filter(([, at]) => now.getTime() - Date.parse(at) < DAY_MS);
  const since = JSON.stringify(Object.fromEntries([...recent, ...slugs.map((slug) => [slug, now.toISOString()])]));
  for (const [key, value] of [["capture_paused_sources", paused.join(",")], ["capture_breaker_since", since]]) {
    await getDb().insert(systemSettings).values({ key, value }).onDuplicateKeyUpdate({ set: { value } });
  }
  invalidateSettingsCache();
}

/**
 * What each bank recorded on its own since `since`, person by person. A recording that was taken back while the same
 * amount, the same way, stands in the person's ledger within a day of it was a repeat, or was typed again: the message
 * was read right, so it does not count against the bank.
 */
async function autoStatsSince(since: Date): Promise<SourceAutoStats[]> {
  const from = Object.entries(await judgedSince()).filter(([, at]) => Date.parse(at) > since.getTime());
  const repeated = sql`EXISTS (SELECT 1 FROM ${expenses} WHERE ${expenses.userId} = ${captureEvents.userId} AND ${expenses.userType} = ${captureEvents.userType}
    AND ${expenses.date} BETWEEN ${captureEvents.occurredAt} - INTERVAL 1 DAY AND ${captureEvents.occurredAt} + INTERVAL 1 DAY
    AND ${expenses.amount} = COALESCE(${captureEvents.amountEgp}, ${captureEvents.amount}) AND ${expenses.type} = IF(${captureEvents.direction} = 'in', 'income', 'expense'))`;
  const people = getDb()
    .select({
      sourceSlug: captureEvents.sourceSlug,
      auto: count().as("auto"),
      undone: sql<number>`SUM(CASE WHEN ${captureEvents.status} = 'recorded' AND ${captureEvents.correctedAt} IS NULL THEN 0 WHEN ${captureEvents.status} <> 'recorded' AND ${repeated} THEN 0 ELSE 1 END)`.as("undone"),
    })
    .from(captureEvents)
    .where(and(eq(captureEvents.autoRecorded, true), gte(captureEvents.createdAt, since), isNotNull(captureEvents.sourceSlug),
      ...from.map(([slug, at]) => or(ne(captureEvents.sourceSlug, slug), gte(captureEvents.createdAt, new Date(at))))))
    .groupBy(captureEvents.sourceSlug, captureEvents.userType, captureEvents.userId)
    .as("people");
  const counted = sql`LEAST(${people.auto}, ${BREAKER_MAX_PER_PERSON})`;
  const rows = await getDb()
    .select({
      sourceSlug: people.sourceSlug,
      auto: sql<number>`SUM(${counted})`,
      undone: sql<number>`SUM(${counted} * ${people.undone} / ${people.auto})`,
      people: sql<number>`SUM(${people.undone} > 0)`,
    })
    .from(people)
    .groupBy(people.sourceSlug);
  return rows.map((row) => ({ sourceSlug: row.sourceSlug!, auto: Number(row.auto), undone: Number(row.undone), people: Number(row.people) }));
}

/**
 * Adds every bank that tripped in the last 24 hours to `capture_paused_sources`: its payments are asked about again.
 * The admin lets a bank go (`resumeSource`) once its messages are read right again; it is then judged on what it
 * records from there. Returns the banks it added.
 */
export async function runCaptureBreaker(now = new Date()): Promise<string[]> {
  const paused = autoPolicyOf(await getSystemSettings()).paused;
  const trips = breakerTrips(await autoStatsSince(new Date(now.getTime() - DAY_MS))).filter((slug) => !paused.has(slug));
  if (trips.length === 0) return [];
  await savePaused([...paused, ...trips], trips, now);
  log.warn({ event: "capture.breaker.tripped", sources: trips }, "Capture stopped recording these banks on their own");
  await notifyAdmins(
    "بنك وقف عن التسجيل لوحده",
    `عمليات ${trips.join("، ")} اللي اتسجلت لوحدها رجّعها ناس كتير في آخر يوم، فبقت بتتسأل تاني. شوف «الأرقام» في رسايل البنوك، ولما تتصلح دوس «رجّعه يسجّل لوحده» هناك.`,
  );
  return trips;
}

/** Stops one known bank from recording on its own until resumed. False when already stopped. */
export async function pauseSource(slug: string, now = new Date()): Promise<boolean> {
  const normalized = slug.trim().toLowerCase();
  const [known] = await getDb().select({ slug: captureSources.slug }).from(captureSources).where(eq(captureSources.slug, normalized)).limit(1);
  if (!known) return false;
  const paused = autoPolicyOf(await getSystemSettings()).paused;
  if (paused.has(normalized)) return false;
  paused.add(normalized);
  await savePaused([...paused], [normalized], now);
  log.warn({ event: "capture.source.paused", source: normalized }, "A bank was paused from recording on its own");
  return true;
}

/** Lets a stopped bank record on its own again. False when it was not stopped. */
export async function resumeSource(slug: string, now = new Date()): Promise<boolean> {
  const normalized = slug.trim().toLowerCase();
  const paused = autoPolicyOf(await getSystemSettings()).paused;
  if (!paused.delete(normalized)) return false;
  await savePaused([...paused], [normalized], now);
  log.info({ event: "capture.breaker.resumed", source: normalized }, "A bank records on its own again");
  return true;
}

/** Admin alerts moved to `api/services/admin-alerts.ts`; capture's callers keep this name. */
export { notifyAdmins };

/** The model's queue has a job waiting longer than this: the worker or the provider is stuck. */
export const QUEUE_STALL_MS = 5 * 60 * 1000;

/** Waits that are one person's own allowance or answer, not a stuck queue. */
const OWN_WAIT = ["daily_share", "monthly_budget", "consent"];

/** Alerts the admins when the oldest job waiting for the model is older than five minutes (once an hour). */
export async function checkModelQueue(now = new Date()): Promise<boolean> {
  const [oldest] = await getDb()
    .select({ at: sql<Date | null>`MIN(${captureAiJobs.createdAt})` })
    .from(captureAiJobs)
    .where(and(eq(captureAiJobs.status, "queued"), or(isNull(captureAiJobs.outcome), notInArray(captureAiJobs.outcome, OWN_WAIT))));
  if (!oldest?.at || now.getTime() - new Date(oldest.at).getTime() < QUEUE_STALL_MS) return false;
  await notifyAdmins(
    "قراية الذكاء الاصطناعي متأخرة",
    "فيه رسايل بنك مستنية الموديل أكتر من 5 دقايق. شوف مزود «قراءة رسايل البنوك والمحافظ» وسقف التكلفة.",
    "model-queue",
  );
  log.warn({ event: "capture.ai.queue_stalled" }, "Capture model queue is stalled");
  return true;
}

/**
 * One user's capture for support (decision 0035): phones with their health, consents, monthly use, the latest
 * payments and model jobs, and how many cards and phrases they ignore. No message text and no merchant names.
 */
export async function captureTimeline(owner: { userId: number; userType: string }) {
  const db = getDb();
  const mine = <T extends { userId: unknown; userType: unknown }>(table: T) =>
    and(eq(table.userId as never, owner.userId), eq(table.userType as never, owner.userType));
  const [devices, consents, usage, events, jobs, [{ ignored }]] = await Promise.all([
    db
      .select({
        id: captureDevices.id,
        platform: captureDevices.platform,
        appVersion: captureDevices.appVersion,
        createdAt: captureDevices.createdAt,
        lastSeenAt: captureDevices.lastSeenAt,
        lastSignalAt: captureDevices.lastSignalAt,
        lastHeartbeatAt: captureDevices.lastHeartbeatAt,
        health: captureDevices.health,
        revokedAt: captureDevices.revokedAt,
      })
      .from(captureDevices)
      .where(mine(captureDevices))
      .orderBy(asc(captureDevices.createdAt)),
    db
      .select({ scope: captureConsents.scope, textVersion: captureConsents.textVersion, grantedAt: captureConsents.grantedAt, revokedAt: captureConsents.revokedAt })
      .from(captureConsents)
      .where(mine(captureConsents)),
    db
      .select({ period: captureUsage.period, reserved: captureUsage.reserved, held: captureUsage.held, signalDay: captureUsage.signalDay, signals: captureUsage.signals })
      .from(captureUsage)
      .where(mine(captureUsage))
      .orderBy(desc(captureUsage.period))
      .limit(3),
    db
      .select({
        id: captureEvents.id,
        createdAt: captureEvents.createdAt,
        status: captureEvents.status,
        kind: captureEvents.kind,
        sourceSlug: captureEvents.sourceSlug,
        readerVersion: captureEvents.readerVersion,
        autoRecorded: captureEvents.autoRecorded,
        channels: captureEvents.channels,
        quotaPeriod: captureEvents.quotaPeriod,
      })
      .from(captureEvents)
      .where(mine(captureEvents))
      .orderBy(desc(captureEvents.id))
      .limit(50),
    db
      .select({ id: captureAiJobs.id, createdAt: captureAiJobs.createdAt, status: captureAiJobs.status, outcome: captureAiJobs.outcome, attempts: captureAiJobs.attempts })
      .from(captureAiJobs)
      .where(mine(captureAiJobs))
      .orderBy(desc(captureAiJobs.id))
      .limit(20),
    db.select({ ignored: count() }).from(captureMarkers).where(and(mine(captureMarkers), inArray(captureMarkers.kind, ["ignore_card", "ignore_phrase"]))),
  ]);
  // The channel keys name the device and the source, never the message: they stay.
  return { devices, consents, usage, events, jobs, ignored: Number(ignored) };
}

export interface BulkUndoInput {
  sourceSlug: string;
  /** Only what this reader or model prompt version read ("reader-v1", "model:sms-v2"); all versions when absent. */
  readerVersion?: string;
  from: Date;
  to: Date;
  /** Only payments recorded without a question (the default); otherwise also the ones users confirmed. */
  onlyAuto: boolean;
}

/** Most rows one bulk undo removes; a larger mistake is undone in several runs. */
export const BULK_UNDO_MAX = 500;

function bulkUndoBaseWhere(input: BulkUndoInput) {
  return and(
    eq(captureEvents.sourceSlug, input.sourceSlug),
    eq(captureEvents.status, "recorded"),
    isNotNull(captureEvents.expenseId),
    gte(captureEvents.createdAt, input.from),
    lte(captureEvents.createdAt, input.to),
    input.onlyAuto ? eq(captureEvents.autoRecorded, true) : undefined,
    input.readerVersion ? eq(captureEvents.readerVersion, input.readerVersion) : undefined,
  );
}

/** True when the event itself, its parent payment, or an adopted fee child (within the 24h adoption window) was corrected. */
function correctedBundleWhere(input: BulkUndoInput) {
  const windowFrom = new Date(input.from.getTime() - DAY_MS);
  const windowTo = new Date(input.to.getTime() + DAY_MS);
  return sql`(${captureEvents.correctedAt} IS NOT NULL OR (${captureEvents.linkedEventId} IS NOT NULL AND ${captureEvents.linkedEventId} IN (SELECT p.id FROM capture_events p WHERE p.source_slug = ${input.sourceSlug} AND p.created_at >= ${windowFrom} AND p.created_at <= ${windowTo} AND p.corrected_at IS NOT NULL)) OR ${captureEvents.id} IN (SELECT c.linked_event_id FROM capture_events c WHERE c.source_slug = ${input.sourceSlug} AND c.created_at >= ${windowFrom} AND c.created_at <= ${windowTo} AND c.linked_event_id IS NOT NULL AND c.corrected_at IS NOT NULL))`;
}

function bulkUndoWhere(input: BulkUndoInput) {
  return and(bulkUndoBaseWhere(input), sql`NOT ${correctedBundleWhere(input)}`);
}

/** How many ledger rows a bulk undo would remove, how many users they belong to, and how many user-corrected rows stay untouched. */
export async function previewBulkUndo(input: BulkUndoInput): Promise<{ rows: number; users: number; corrected: number }> {
  const [[row], [correctedRow]] = await Promise.all([
    getDb()
      .select({ rows: count(), users: sql<number>`COUNT(DISTINCT ${captureEvents.userType}, ${captureEvents.userId})` })
      .from(captureEvents)
      .where(bulkUndoWhere(input)),
    getDb()
      .select({ corrected: count() })
      .from(captureEvents)
      .where(and(bulkUndoBaseWhere(input), correctedBundleWhere(input))),
  ]);
  return { rows: Number(row?.rows ?? 0), users: Number(row?.users ?? 0), corrected: Number(correctedRow?.corrected ?? 0) };
}

/**
 * Removes up to `BULK_UNDO_MAX` ledger rows matching `input` (excluding entries the user already corrected by hand),
 * each through the ledger writer (its rollups, settlements and caches), leaves each payment as a tombstone so a late
 * signal does not bring it back, gives the month's count back, and writes one in-app notification per affected user.
 * Returns how many rows were removed in this run.
 */
export async function applyBulkUndo(input: BulkUndoInput): Promise<number> {
  const events = await getDb()
    .select({
      id: captureEvents.id,
      userId: captureEvents.userId,
      userType: captureEvents.userType,
      expenseId: captureEvents.expenseId,
      quotaPeriod: captureEvents.quotaPeriod,
      occurredAt: captureEvents.occurredAt,
    })
    .from(captureEvents)
    .where(bulkUndoWhere(input))
    .orderBy(asc(captureEvents.userType), asc(captureEvents.userId), desc(captureEvents.id))
    .limit(BULK_UNDO_MAX);
  let removed = 0;
  const affected = new Map<string, { userId: number; userType: string; count: number; earliest: Date; latest: Date }>();
  for (const event of events) {
    const owner = { userId: event.userId, userType: event.userType };
    try {
      // The writer marks the event deleted in the same transaction.
      const deleted = await getDb().transaction(async (tx) => {
        await lockLedgerOwner(tx, owner, "NOT_FOUND");
        const scope = and(eq(captureEvents.id, event.id), eq(captureEvents.userId, owner.userId), eq(captureEvents.userType, owner.userType));
        const [current] = await tx.select().from(captureEvents).where(scope).for("update");
        if (!current || current.status !== "recorded" || current.correctedAt !== null || (input.onlyAuto && !current.autoRecorded) || !current.expenseId) return false;
        const relatedIds: number[] = [];
        if (current.linkedEventId !== null) relatedIds.push(current.linkedEventId);
        const childFees = await tx
          .select({ parsedMetadata: expenses.parsedMetadata })
          .from(expenses, { forceIndex: "expenses_owner_parent_idx" })
          .where(and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType), eq(expenses.parentExpenseId, current.expenseId)));
        for (const fee of childFees) {
          const feeEventId = (fee.parsedMetadata as { capture?: { eventId?: unknown } } | null)?.capture?.eventId;
          if (typeof feeEventId === "number") relatedIds.push(feeEventId);
        }
        if (relatedIds.length > 0) {
          const [relatedCorrected] = await tx
            .select({ id: captureEvents.id })
            .from(captureEvents)
            .where(and(
              eq(captureEvents.userId, owner.userId),
              eq(captureEvents.userType, owner.userType),
              inArray(captureEvents.id, relatedIds),
              isNotNull(captureEvents.correctedAt),
            ))
            .limit(1);
          if (relatedCorrected) return false;
        }
        await deleteLedgerEntryInTx(tx, owner, current.expenseId);
        if (current.quotaPeriod) await releaseQuota(tx, owner, current.quotaPeriod);
        await tx
          .update(captureEvents)
          .set({ status: "deleted", expenseId: null, resolvedAt: new Date(), quotaPeriod: null })
          .where(scope);
        return true;
      });
      if (!deleted) continue;
      await afterLedgerWrite(owner);
      const key = `${owner.userType}:${owner.userId}`;
      const at = event.occurredAt ? new Date(event.occurredAt) : new Date();
      const prev = affected.get(key);
      if (prev) {
        prev.count += 1;
        if (at < prev.earliest) prev.earliest = at;
        if (at > prev.latest) prev.latest = at;
      } else {
        affected.set(key, { userId: owner.userId, userType: owner.userType, count: 1, earliest: at, latest: at });
      }
    } catch (err) {
      // The user deleted the row meanwhile: nothing left to undo.
      if ((err as { code?: string }).code !== "NOT_FOUND") throw err;
      continue;
    }
    removed++;
  }
  if (affected.size > 0) {
    const items = [...affected.values()];
    const [catalog, languages] = await Promise.all([
      getCaptureCatalog().catch(() => null),
      savedAppLanguages(items).catch(() => new Map<string, "ar" | "en">()),
    ]);
    const source = catalog?.sources.find((s) => s.slug === input.sourceSlug);
    const bankAr = source?.nameAr ?? input.sourceSlug;
    const bankEn = source?.nameEn ?? input.sourceSlug;
    const notices = items.map((item) => {
      const fromDay = businessDateKey(item.earliest);
      const toDay = businessDateKey(item.latest);
      const lang = languages.get(`${item.userType}:${item.userId}`) ?? "ar";
      if (lang === "en") {
        const countText = item.count === 1 ? "1 misread entry" : `${item.count} misread entries`;
        const dateText = fromDay === toDay ? `on ${fromDay}` : `between ${fromDay} and ${toDay}`;
        return {
          userId: item.userId,
          userType: item.userType,
          title: "Misread bank entries removed",
          body: `Removed ${countText} from ${bankEn} messages ${dateText}, and restored your monthly capture allowance.`,
          actionUrl: "/expenses",
        };
      }
      const countText =
        item.count === 1 ? "عملية واحدة"
        : item.count === 2 ? "عمليتين"
        : item.count <= 10 ? `${item.count} عمليات`
        : `${item.count} عملية`;
      const dateText = fromDay === toDay ? `يوم ${fromDay}` : `بين ${fromDay} و${toDay}`;
      return {
        userId: item.userId,
        userType: item.userType,
        title: "اتلغت عمليات متسجلة غلط",
        body: `شلنا ${countText} اتسجلت بالغلط من رسايل ${bankAr} ${dateText}، ورجّعنا رصيدك في الشهر.`,
        actionUrl: "/expenses",
      };
    });
    for (let i = 0; i < notices.length; i += 100) {
      await getDb().insert(inAppNotifications).values(notices.slice(i, i + 100));
    }
  }
  log.warn({ event: "capture.bulk_undo", sourceSlug: input.sourceSlug, readerVersion: input.readerVersion ?? null, removed, notifiedUsers: affected.size }, "Captured rows undone in bulk");
  return removed;
}

export interface FunnelRow {
  sourceSlug: string | null;
  kind: string;
  /** Payments by what became of them. */
  review: number;
  held: number;
  recorded: number;
  dismissed: number;
  deleted: number;
  /** Recorded without a question, and of those, taken back or corrected by hand. */
  auto: number;
  autoUndone: number;
  autoCorrected: number;
}

/** What became of the payments captured in the last `days` days, per bank and kind, and what the model's queue did. */
export async function captureFunnel(days: number, now = new Date()) {
  const since = new Date(now.getTime() - days * DAY_MS);
  const statusCount = (status: string) => sql<number>`SUM(CASE WHEN ${captureEvents.status} = ${status} THEN 1 ELSE 0 END)`;
  const rows = await getDb()
    .select({
      sourceSlug: captureEvents.sourceSlug,
      kind: captureEvents.kind,
      review: statusCount("review"),
      held: statusCount("held"),
      recorded: statusCount("recorded"),
      dismissed: statusCount("dismissed"),
      deleted: statusCount("deleted"),
      auto: sql<number>`SUM(CASE WHEN ${captureEvents.autoRecorded} THEN 1 ELSE 0 END)`,
      autoUndone: sql<number>`SUM(CASE WHEN ${captureEvents.autoRecorded} AND (${captureEvents.status} <> 'recorded' OR ${captureEvents.correctedAt} IS NOT NULL) THEN 1 ELSE 0 END)`,
      autoCorrected: sql<number>`SUM(CASE WHEN ${captureEvents.autoRecorded} AND ${captureEvents.status} = 'recorded' AND ${captureEvents.correctedAt} IS NOT NULL THEN 1 ELSE 0 END)`,
    })
    .from(captureEvents)
    .where(gte(captureEvents.createdAt, since))
    .groupBy(captureEvents.sourceSlug, captureEvents.kind);
  const model = await getDb()
    .select({ status: captureAiJobs.status, outcome: captureAiJobs.outcome, jobs: count() })
    .from(captureAiJobs)
    .where(gte(captureAiJobs.createdAt, since))
    .groupBy(captureAiJobs.status, captureAiJobs.outcome);
  const [oldest] = await getDb()
    .select({ at: sql<Date | null>`MIN(${captureAiJobs.createdAt})` })
    .from(captureAiJobs)
    .where(inArray(captureAiJobs.status, ["queued", "running"]));
  const number = (value: unknown) => Number(value ?? 0);
  return {
    days,
    rows: rows
      .map(
        (row): FunnelRow => ({
          sourceSlug: row.sourceSlug,
          kind: row.kind,
          review: number(row.review),
          held: number(row.held),
          recorded: number(row.recorded),
          dismissed: number(row.dismissed),
          deleted: number(row.deleted),
          auto: number(row.auto),
          autoUndone: number(row.autoUndone),
          autoCorrected: number(row.autoCorrected),
        }),
      )
      .sort((a, b) => (a.sourceSlug ?? "").localeCompare(b.sourceSlug ?? "") || a.kind.localeCompare(b.kind)),
    /** Messages dropped as one-time codes, per bank: many from one bank means its payments read like codes. */
    drops: await captureDropsSince(since),
    model: model.map((row) => ({ status: row.status, outcome: row.outcome, jobs: number(row.jobs) })),
    /** The oldest job still waiting for the model: a queue that stopped shows here first. */
    oldestWaitingAt: oldest?.at ? new Date(oldest.at) : null,
    paused: [...autoPolicyOf(await getSystemSettings()).paused],
  };
}
