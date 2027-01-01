import { db } from "./queries/connection";
import { appLanguageOf } from "../contracts/app-language";
import { savedAppLanguage, savedAppLanguages } from "./lib/app-language-choice";
import { translateNotice } from "./lib/messages/translate";
import { notificationTemplates, inAppNotifications, notificationLogs, pushSubscriptions, users, localUsers, userProfiles } from "../db/schema";
import { eq, and, or, gte, lte, lt, gt, asc, sql, isNull, inArray, type SQL } from "drizzle-orm";
import webpush from "web-push";
import { messaging, isFirebaseInitialized } from "./services/firebase";
import { env } from "./lib/env";
import { businessDateKey, businessTimeLabel, parseBusinessInstant } from "./lib/app-time";
import { addDays } from "./services/coach/schedule";
import { createLogger } from "./lib/log";
import { isDailyCappedReminderType, isUrgentNotificationType, notificationAllowed, notificationType } from "../contracts/notification-types";
import { recordSends } from "./lib/send-health";
import { getRedisClient, stateGet, stateSet } from "./lib/redis-client";
import { schedulerIsStopping } from "./services/scheduler-lock";

const log = createLogger("notifications");

const appUrl = env.APP_URL || "http://localhost:3000";
// The app icon beside the text, and an alpha-only mark for Android's status bar: a full-colour image there shows
// as a white square. No large image: the logo used to fill the expanded notification.
const iconUrl = `${appUrl}/icon-192.png`;
const badgeUrl = `${appUrl}/badge-96.png`;

/** One push, shaped the same for FCM and plain Web Push: grouped by type, written in the user's direction. */
interface PushContent {
  title: string;
  body: string;
  actionUrl: string;
  type: string;
  lang: string;
}

function webPushOptions(item: PushContent) {
  const dir: "ltr" | "rtl" = item.lang === "en" ? "ltr" : "rtl";
  return { icon: iconUrl, badge: badgeUrl, tag: item.type, dir, lang: item.lang };
}

export interface NotificationChannelConfig {
  channelId: string;
  channelName: string;
  priority: "high" | "normal";
  apnsPriority: "10" | "5";
  ttlSeconds: number;
  collapseId: string;
}

export function getNotificationChannelConfig(type: string): NotificationChannelConfig {
  const isSecurity = type.includes("security") || type.includes("auth") || type.includes("biometric");
  const isBudgetOrExpense = type.includes("budget") || type.includes("expense") || type.includes("subscription");

  if (isSecurity) {
    return {
      channelId: "channel_security_auth",
      channelName: "Security & Authentication",
      priority: "high",
      apnsPriority: "10",
      ttlSeconds: 300, // 5 minutes TTL for security
      collapseId: "sec_" + type,
    };
  }

  if (isBudgetOrExpense) {
    return {
      channelId: "channel_budget_spending",
      channelName: "Budgets & Spending Alerts",
      priority: "high",
      apnsPriority: "10",
      ttlSeconds: 86400, // 24 hours TTL for financial transactions & budget alerts
      collapseId: "budget_" + type,
    };
  }

  return {
    channelId: "channel_reminders_marketing",
    channelName: "Reminders & Updates",
    priority: "normal",
    apnsPriority: "5",
    ttlSeconds: 172800, // 48 hours TTL for periodic recaps and updates
    collapseId: "rem_" + type,
  };
}

export function fcmMessage(token: string, item: PushContent) {
  const config = getNotificationChannelConfig(item.type);
  const nowUnix = Math.floor(Date.now() / 1000);
  const expirationUnix = nowUnix + config.ttlSeconds;

  return {
    token,
    notification: {
      title: item.title,
      body: item.body,
    },
    // No `route` key: on Android every data key becomes an extra of the tap's intent, and the app's activity opens
    // a `route` extra as it is (bank capture's own notifications use it), so a web destination such as
    // `/dashboard?tab=stats#budget` opened a missing page. The app maps `url` itself (`resolveTargetRoute`).
    data: {
      url: item.actionUrl,
      type: item.type,
      channelId: config.channelId,
    },
    // No click action: the Flutter app declares no activity for one, so Android would find nothing to open on a tap.
    // Without it a tap opens the launch activity, and firebase_messaging hands the app this data to open `route`.
    android: {
      priority: config.priority,
      ttl: config.ttlSeconds * 1000,
      collapseKey: config.collapseId,
      notification: {
        channelId: config.channelId,
        // A receipt of what the assistant recorded replaces the one before it, so a busy day is one notification.
        ...(item.type.startsWith("expense_receipt") ? { tag: config.collapseId } : {}),
        // The status-bar icon the app ships (drawable/ic_stat_smartspend); a name the app lacks falls back to it anyway.
        icon: "ic_stat_smartspend",
        color: "#00D09E",
        sound: "default",
        defaultSound: true,
        defaultVibrateTimings: true,
      },
    },
    apns: {
      headers: {
        "apns-priority": config.apnsPriority,
        "apns-expiration": "" + expirationUnix,
        "apns-collapse-id": config.collapseId,
      },
      payload: {
        aps: {
          sound: "default",
          badge: 1,
          contentAvailable: true,
          alert: {
            title: item.title,
            body: item.body,
          },
        },
      },
    },
    webpush: {
      notification: webPushOptions(item),
      fcmOptions: { link: item.actionUrl },
    },
  };
}

export function legacyPayload(item: PushContent): string {
  return JSON.stringify({ title: item.title, body: item.body, url: item.actionUrl, type: item.type, ...webPushOptions(item) });
}

export function parseSegment(segment: any): any {
  if (!segment) return {};
  let result = segment;
  while (typeof result === "string") {
    try {
      result = JSON.parse(result);
    } catch (e) {
      break;
    }
  }
  return result || {};
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A device row as `push_subscriptions` holds it: what delivery needs of it. */
type PushDevice = Pick<typeof pushSubscriptions.$inferSelect, "id" | "userId" | "userType" | "fcmToken" | "endpoint" | "p256dh" | "auth">;

/** Outcome for one input item passed to `sendPushBatch`, indexed by input position. */
export type DeliveryItemOutcome =
  | "sent"
  | "muted"
  | "deferred"
  | "capped"
  | "unavailable"
  | "transient_failed"
  | "failed";

/** What one delivery did, for the logs, the admin console and the notification log. */
export interface DeliveryReport {
  devices: number;
  sent: number;
  failed: number;
  /** Devices held in Redis until quiet hours end (22:00-09:00 Cairo). */
  deferred: number;
  /** Devices skipped because the user already reached today's non-urgent reminder cap. */
  capped: number;
  /** Devices removed because their token is dead (the app was removed, or the token belongs to no app of ours). */
  removed: number;
  /** How many sends each refusal ended with, by code. */
  errors: Record<string, number>;
  /** `type:id` of each user at least one of whose devices took the push. */
  reachedUsers: Set<string>;
  /** `type:id` of each user who switched this kind of push off: nothing was sent to them. */
  muted: Set<string>;
  /** `type:id` of each user whose push is held until quiet hours end. */
  deferredUsers: Set<string>;
  /** `type:id` of each user whose non-urgent reminder was skipped by the daily reminder cap. */
  cappedUsers: Set<string>;
  /** Device ids whose send ended with a transient failure (`retry` or `config`) and may be retried. */
  transientFailedSubIds: Set<number>;
  /** Per-item outcome aligned by index with the `notifications` array passed to `sendPushBatch`. */
  itemOutcomes: DeliveryItemOutcome[];
}

export function emptyDeliveryReport(): DeliveryReport {
  return {
    devices: 0,
    sent: 0,
    failed: 0,
    deferred: 0,
    capped: 0,
    removed: 0,
    errors: {},
    reachedUsers: new Set(),
    muted: new Set(),
    deferredUsers: new Set(),
    cappedUsers: new Set(),
    transientFailedSubIds: new Set(),
    itemOutcomes: [],
  };
}

/** Non-urgent pushes are held between 22:00 and 08:59 Cairo time and delivered at 09:00. */
export const QUIET_HOURS_START = 22;
export const QUIET_HOURS_END = 9;
export const QUIET_PUSH_QUEUE_KEY = "push:quiet_queue";
const QUIET_QUEUE_TTL_SECONDS = 48 * 3600;
const QUIET_FLUSH_BATCH = 500;
const MAX_QUIET_FLUSH_ATTEMPTS = 3;
const QUIET_RETRY_BACKOFF_MS = 5 * 60_000;

/** Maximum non-urgent reminder pushes per `(userId, userType)` per Cairo business day. */
export const DAILY_REMINDER_PUSH_CAP = 2;

export function dailyReminderCapKey(userType: string, userId: number, cairoDay: string): string {
  return `push:daily_reminders:${cairoDay}:${userType}:${userId}`;
}

const DAILY_REMINDER_CAP_LUA = `
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
if current >= tonumber(ARGV[1]) then
  return 0
end
local next = redis.call('INCR', KEYS[1])
if next == 1 or redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
end
return 1
`;

async function claimDailyReminderSlot(userType: string, userId: number, now: Date): Promise<boolean> {
  try {
    const redis = await getRedisClient();
    if (!redis) return true;
    const cairoDay = businessDateKey(now);
    const nextMidnight = parseBusinessInstant(addDays(cairoDay, 1));
    const ttlSeconds = Math.max(60, Math.ceil((nextMidnight.getTime() - now.getTime()) / 1000));
    const allowed = await redis.eval(DAILY_REMINDER_CAP_LUA, {
      keys: [dailyReminderCapKey(userType, userId, cairoDay)],
      arguments: [String(DAILY_REMINDER_PUSH_CAP), String(ttlSeconds)],
    });
    return Number(allowed) === 1;
  } catch (err) {
    log.warn({ err, event: "push.daily_reminder_cap_unavailable", userType, userId }, "Could not check daily reminder cap; allowing daytime delivery");
    return true;
  }
}

interface DeferredPushEntry {
  subId: number;
  userId: number;
  userType: string;
  title: string;
  body: string;
  actionUrl: string;
  type: string;
  lang: string;
  attempts?: number;
  sendId?: number | null;
  templateId?: number | null;
  queuedAt?: number;
}

/** True between 22:00 and 08:59 in the configured business timezone (Cairo). */
export function isQuietHours(now = new Date()): boolean {
  const hour = Number(businessTimeLabel(now).slice(11, 13));
  return hour >= QUIET_HOURS_START || hour < QUIET_HOURS_END;
}

/** The next 09:00 Cairo instant when quiet hours end; returns [now] when already outside quiet hours. */
export function nextQuietHoursEnd(now = new Date()): Date {
  if (!isQuietHours(now)) return now;
  const label = businessTimeLabel(now);
  const day = label.slice(0, 10);
  const hour = Number(label.slice(11, 13));
  const releaseDay = hour >= QUIET_HOURS_START ? addDays(day, 1) : day;
  return parseBusinessInstant(`${releaseDay}T${String(QUIET_HOURS_END).padStart(2, "0")}:00`);
}

async function deferQuietPushes(
  items: Array<PushContent & { sub: PushDevice }>,
  releaseAt: Date,
  meta: { sendId?: number | null; templateId?: number | null; queuedAt?: number } = {},
): Promise<boolean> {
  try {
    const redis = await getRedisClient();
    if (!redis) return false;
    const score = releaseAt.getTime();
    const members = items.map((item) => ({
      score,
      value: JSON.stringify({
        subId: item.sub.id,
        userId: item.sub.userId,
        userType: item.sub.userType,
        title: item.title,
        body: item.body,
        actionUrl: item.actionUrl,
        type: item.type,
        lang: item.lang,
        ...(meta.sendId != null ? { sendId: meta.sendId } : {}),
        ...(meta.templateId != null ? { templateId: meta.templateId } : {}),
        ...(meta.queuedAt != null ? { queuedAt: meta.queuedAt } : {}),
      } satisfies DeferredPushEntry),
    }));
    await redis.zAdd(QUIET_PUSH_QUEUE_KEY, members);
    await redis.expire(QUIET_PUSH_QUEUE_KEY, QUIET_QUEUE_TTL_SECONDS);
    return true;
  } catch (err) {
    log.error({ err, event: "push.quiet_defer_failed", count: items.length }, "Could not hold pushes for quiet hours");
    return false;
  }
}

async function reconcileDeferredLogs(
  items: Array<{ entry: DeferredPushEntry; outcome: DeliveryItemOutcome; retrying: boolean }>,
  report: DeliveryReport,
): Promise<void> {
  const groups = new Map<
    string,
    {
      sendId: number | null;
      templateId: number | null;
      users: Map<string, { userId: number; userType: string; sent: boolean; inApp: boolean; retrying: boolean }>;
    }
  >();
  for (const { entry, outcome, retrying } of items) {
    const sendId = typeof entry.sendId === "number" ? entry.sendId : null;
    const templateId = typeof entry.templateId === "number" ? entry.templateId : null;
    if (sendId === null && templateId === null) continue;
    const groupKey = sendId !== null ? `send:${sendId}` : `template:${templateId}`;
    let group = groups.get(groupKey);
    if (!group) {
      group = { sendId, templateId, users: new Map() };
      groups.set(groupKey, group);
    }
    const person = `${entry.userType}:${entry.userId}`;
    let state = group.users.get(person);
    if (!state) {
      state = { userId: entry.userId, userType: entry.userType, sent: false, inApp: false, retrying: false };
      group.users.set(person, state);
    }
    if (outcome === "sent") state.sent = true;
    else if (outcome === "muted" || outcome === "capped") state.inApp = true;
    if (retrying) state.retrying = true;
  }
  if (groups.size === 0) return;

  const errorMessage = Object.entries(report.errors).map(([code, count]) => `${code} x${count}`).join(", ").slice(0, 500) || null;
  for (const group of groups.values()) {
    const sentUsers: Array<{ userId: number; userType: string }> = [];
    const inAppUsers: Array<{ userId: number; userType: string }> = [];
    const failedUsers: Array<{ userId: number; userType: string }> = [];
    for (const state of group.users.values()) {
      const target = { userId: state.userId, userType: state.userType };
      if (state.sent) sentUsers.push(target);
      else if (state.inApp) inAppUsers.push(target);
      else if (!state.retrying) failedUsers.push(target);
    }
    const baseFilter = group.sendId !== null
      ? eq(notificationLogs.sendId, group.sendId)
      : eq(notificationLogs.templateId, group.templateId!);
    const updateFor = async (
      targets: Array<{ userId: number; userType: string }>,
      set: Partial<typeof notificationLogs.$inferInsert>,
    ) => {
      if (targets.length === 0) return;
      for (const userType of ["oauth", "local"]) {
        const ids = targets.filter((t) => t.userType === userType).map((t) => t.userId);
        await forIdChunks(ids, (chunk) =>
          db
            .update(notificationLogs)
            .set(set)
            .where(
              and(
                baseFilter,
                eq(notificationLogs.status, "queued"),
                eq(notificationLogs.userType, userType),
                inArray(notificationLogs.userId, chunk),
              ),
            ),
        );
      }
    };
    await updateFor(sentUsers, { status: "sent", errorMessage: null });
    await updateFor(inAppUsers, { status: "sent", sentVia: "in_app", errorMessage: null });
    await updateFor(failedUsers, { status: "failed", errorMessage });
  }
}

/**
 * Sends pushes that were held during quiet hours once their release time (09:00 Cairo) has passed.
 * Looks up live device rows by id and owner so signed-out or removed devices never receive stale pushes.
 * Delivers before removing from Redis so crashes never drop queued notices, keeps transient failures for
 * bounded retry, batches Redis removals, stops early during shutdown, and reconciles queued log rows.
 */
export async function flushDeferredQuietPushes(now = new Date()): Promise<{ flushed: number; sent: number }> {
  if (isQuietHours(now) || schedulerIsStopping()) return { flushed: 0, sent: 0 };
  const redis = await getRedisClient().catch(() => null);
  if (!redis) return { flushed: 0, sent: 0 };

  let flushed = 0;
  let sent = 0;
  for (;;) {
    if (schedulerIsStopping()) break;
    const rawMembers = await redis.zRangeByScore(QUIET_PUSH_QUEUE_KEY, 0, now.getTime(), {
      LIMIT: { offset: 0, count: QUIET_FLUSH_BATCH },
    });
    if (rawMembers.length === 0) break;

    const toRemoveRaw: string[] = [];
    const toRequeue: Array<{ score: number; value: string }> = [];
    const parsed: Array<{ raw: string; entry: DeferredPushEntry }> = [];
    for (const raw of rawMembers) {
      try {
        const entry = JSON.parse(raw) as Partial<DeferredPushEntry> | null;
        if (
          entry !== null &&
          typeof entry === "object" &&
          typeof entry.subId === "number" &&
          typeof entry.userId === "number" &&
          typeof entry.userType === "string" &&
          typeof entry.type === "string" &&
          typeof entry.title === "string" &&
          typeof entry.body === "string" &&
          typeof entry.actionUrl === "string" &&
          typeof entry.lang === "string"
        ) {
          parsed.push({ raw, entry: entry as DeferredPushEntry });
        } else {
          toRemoveRaw.push(raw);
        }
      } catch {
        toRemoveRaw.push(raw);
      }
    }

    const subIds = [...new Set(parsed.map(({ entry }) => entry.subId))];
    const liveSubs = new Map<number, PushDevice>();
    await forIdChunks(subIds, async (chunk) => {
      const rows = await db
        .select({
          id: pushSubscriptions.id,
          userId: pushSubscriptions.userId,
          userType: pushSubscriptions.userType,
          fcmToken: pushSubscriptions.fcmToken,
          endpoint: pushSubscriptions.endpoint,
          p256dh: pushSubscriptions.p256dh,
          auth: pushSubscriptions.auth,
        })
        .from(pushSubscriptions)
        .where(inArray(pushSubscriptions.id, chunk));
      for (const row of rows) liveSubs.set(row.id, row);
    });

    const deliverable: Array<{ raw: string; entry: DeferredPushEntry; sub: PushDevice }> = [];
    const reconciledItems: Array<{ entry: DeferredPushEntry; outcome: DeliveryItemOutcome; retrying: boolean }> = [];
    const deliverableReconciledIndex: number[] = [];
    for (const item of parsed) {
      const sub = liveSubs.get(item.entry.subId);
      if (!sub || sub.userId !== item.entry.userId || sub.userType !== item.entry.userType) {
        toRemoveRaw.push(item.raw);
        flushed += 1;
        reconciledItems.push({ entry: item.entry, outcome: "unavailable", retrying: false });
        continue;
      }
      deliverableReconciledIndex.push(reconciledItems.length);
      deliverable.push({ raw: item.raw, entry: item.entry, sub });
      reconciledItems.push({ entry: item.entry, outcome: "unavailable", retrying: false });
    }

    let report = emptyDeliveryReport();
    if (deliverable.length > 0) {
      report = await sendPushBatch(
        deliverable.map(({ entry, sub }) => ({
          sub,
          title: entry.title,
          body: entry.body,
          actionUrl: entry.actionUrl,
          type: entry.type,
          lang: entry.lang,
        })),
        { now, respectQuietHours: false },
      );
      sent += report.sent;

      for (let i = 0; i < deliverable.length; i += 1) {
        const { raw, entry } = deliverable[i]!;
        const outcome = report.itemOutcomes[i] ?? "unavailable";
        let retrying = false;
        toRemoveRaw.push(raw);
        if (outcome === "transient_failed") {
          const nextAttempts = (entry.attempts ?? 0) + 1;
          if (nextAttempts < MAX_QUIET_FLUSH_ATTEMPTS) {
            toRequeue.push({
              score: now.getTime() + QUIET_RETRY_BACKOFF_MS * nextAttempts,
              value: JSON.stringify({ ...entry, attempts: nextAttempts } satisfies DeferredPushEntry),
            });
            retrying = true;
          } else {
            flushed += 1;
          }
        } else {
          flushed += 1;
        }
        const reconciledItem = reconciledItems[deliverableReconciledIndex[i]!]!;
        reconciledItem.outcome = outcome;
        reconciledItem.retrying = retrying;
      }
    }

    if (toRequeue.length > 0) {
      await redis.zAdd(QUIET_PUSH_QUEUE_KEY, toRequeue);
      await redis.expire(QUIET_PUSH_QUEUE_KEY, QUIET_QUEUE_TTL_SECONDS);
    }
    if (toRemoveRaw.length > 0) {
      for (let i = 0; i < toRemoveRaw.length; i += QUIET_FLUSH_BATCH) {
        await redis.zRem(QUIET_PUSH_QUEUE_KEY, toRemoveRaw.slice(i, i + QUIET_FLUSH_BATCH));
      }
    }
    if (reconciledItems.length > 0) {
      try {
        await reconcileDeferredLogs(reconciledItems, report);
      } catch (err) {
        log.error({ err, event: "push.quiet_log_reconcile_failed" }, "Could not update notification logs after quiet flush");
      }
    }
    if (rawMembers.length < QUIET_FLUSH_BATCH) break;
  }
  return { flushed, sent };
}

/**
 * What a refused send means (Firebase, "Best practices for FCM registration management" and "sending at scale"):
 * - `remove`: the token is dead or not ours; sending to it again is wasted, so the device row goes.
 * - `retry`: Firebase or the phone's push service is busy or down; the device is fine.
 * - `message`: our message was refused; the device is fine, the code is the bug to fix.
 * - `config`: our credentials (the service account, the APNs key, the VAPID keys); every device of that kind fails.
 * INVALID_ARGUMENT names either the token or the message, so only a token Firebase calls invalid is removed: a
 * mistake in our payload must never wipe every phone. PERMISSION_DENIED and SENDER_ID_MISMATCH share one code; only
 * the sender mismatch is the token's.
 */
export type PushFailure = "remove" | "retry" | "message" | "config";

export function classifyFcmError(code: string | undefined, message = ""): PushFailure {
  switch (code) {
    case "messaging/registration-token-not-registered":
    case "messaging/invalid-registration-token":
    case "messaging/installation-id-not-registered":
      return "remove";
    case "messaging/mismatched-credential":
      return /sender/i.test(message) ? "remove" : "config";
    case "messaging/invalid-argument":
      return /registration token/i.test(message) ? "remove" : "message";
    case "messaging/invalid-payload":
    case "messaging/invalid-data-payload-key":
    case "messaging/payload-size-limit-exceeded":
    case "messaging/invalid-options":
    case "messaging/invalid-package-name":
      return "message";
    case "messaging/third-party-auth-error":
    case "messaging/authentication-error":
      return "config";
    default:
      // Rate limits, Firebase unavailable or failing, and anything unknown: keep the device.
      return "retry";
  }
}

/** The same for a Web Push service's HTTP answer. */
export function classifyWebPushStatus(status: number | undefined): PushFailure {
  if (status === 404 || status === 410) return "remove";
  if (status === 400 || status === 413) return "message";
  if (status === 401 || status === 403) return "config";
  return "retry";
}

const FCM_CHUNK = 500; // the most `sendEach` takes at once
const FCM_CHUNK_PAUSE_MS = 2000; // Firebase asks for a ramp, not every message at once
const WEB_PUSH_CHUNK = 10;
const WEB_PUSH_CHUNK_PAUSE_MS = 1000;
const ID_CHUNK = 1000;

async function forIdChunks(ids: number[], run: (chunk: number[]) => Promise<unknown>) {
  for (let i = 0; i < ids.length; i += ID_CHUNK) await run(ids.slice(i, i + ID_CHUNK));
}

/** Writes what the sends did to the device rows: the dead ones go, the rest keep their last send and last error. */
async function recordDeviceOutcomes(sentIds: number[], removeIds: number[], failedByCode: Map<string, number[]>) {
  const now = new Date();
  await forIdChunks(removeIds, (chunk) => db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, chunk)));
  await forIdChunks(sentIds, (chunk) =>
    db.update(pushSubscriptions).set({ lastSentAt: now, lastError: null }).where(inArray(pushSubscriptions.id, chunk)),
  );
  for (const [code, ids] of failedByCode) {
    await forIdChunks(ids, (chunk) =>
      db.update(pushSubscriptions).set({ lastError: code.slice(0, 64) }).where(inArray(pushSubscriptions.id, chunk)),
    );
  }
}

/** `type:id:notification type` of the pushes among these that their person switched off. */
async function switchedOff(notifications: Array<PushContent & { sub: PushDevice }>): Promise<Set<string>> {
  const off = new Set<string>();
  const switched = notifications.filter((item) => notificationType(item.type).switch);
  if (switched.length === 0) return off;
  const preferences = new Map<string, unknown>();
  for (const userType of ["oauth", "local"]) {
    const ids = [...new Set(switched.filter((item) => item.sub.userType === userType).map((item) => item.sub.userId))];
    await forIdChunks(ids, async (chunk) => {
      const rows = await db
        .select({ userId: userProfiles.userId, preferences: userProfiles.preferences })
        .from(userProfiles)
        .where(and(eq(userProfiles.userType, userType), inArray(userProfiles.userId, chunk)));
      for (const row of rows) preferences.set(`${userType}:${row.userId}`, row.preferences);
    });
  }
  for (const item of switched) {
    const person = `${item.sub.userType}:${item.sub.userId}`;
    if (!notificationAllowed(preferences.get(person), item.type)) off.add(`${person}:${item.type}`);
  }
  return off;
}

/**
 * Sends each push to its device and reads every answer: FCM in chunks of 500 with a pause between chunks, Web Push
 * a few at a time. Dead devices are removed, the others keep their last send and last error, and the report says
 * what happened. A failed write of the outcomes is logged and never fails the send.
 *
 * Every push leaves through here, so this is where a person's switches are honoured.
 */
export async function sendPushBatch(
  notifications: Array<PushContent & { sub: PushDevice }>,
  options: { now?: Date; respectQuietHours?: boolean; sendId?: number | null; templateId?: number | null } = {},
): Promise<DeliveryReport> {
  const report = emptyDeliveryReport();
  if (notifications.length === 0) return report;
  report.itemOutcomes = new Array<DeliveryItemOutcome>(notifications.length).fill("unavailable");

  const now = options.now ?? new Date();
  const quietNow = (options.respectQuietHours ?? true) && isQuietHours(now);
  const sentIds: number[] = [];
  const removeIds: number[] = [];
  const failedByCode = new Map<string, number[]>();
  /** Refusals that say something about the service, not about one phone that is gone. */
  const refused: Record<string, number> = {};
  const fail = (sub: PushDevice, index: number, code: string, kind: PushFailure) => {
    if (kind !== "remove") refused[code] = (refused[code] ?? 0) + 1;
    report.failed += 1;
    report.errors[code] = (report.errors[code] ?? 0) + 1;
    if (kind === "remove") {
      removeIds.push(sub.id);
      report.removed += 1;
      report.itemOutcomes[index] = "failed";
    } else {
      if (kind === "retry" || kind === "config") {
        report.transientFailedSubIds.add(sub.id);
        report.itemOutcomes[index] = "transient_failed";
      } else {
        report.itemOutcomes[index] = "failed";
      }
      failedByCode.set(code, [...(failedByCode.get(code) ?? []), sub.id]);
    }
  };
  const succeed = (sub: PushDevice, index: number) => {
    report.sent += 1;
    sentIds.push(sub.id);
    report.reachedUsers.add(`${sub.userType}:${sub.userId}`);
    report.itemOutcomes[index] = "sent";
  };

  const fcmItems: Array<{ item: PushContent & { sub: PushDevice }; index: number }> = [];
  const webItems: Array<{ item: PushContent & { sub: PushDevice }; index: number }> = [];
  const toDefer: Array<{ item: PushContent & { sub: PushDevice }; index: number }> = [];
  const reminderCapDecisions = new Map<string, boolean>();
  const off = await switchedOff(notifications);
  for (let index = 0; index < notifications.length; index += 1) {
    const item = notifications[index]!;
    const person = `${item.sub.userType}:${item.sub.userId}`;
    if (off.has(`${person}:${item.type}`)) {
      report.muted.add(person);
      report.itemOutcomes[index] = "muted";
      continue;
    }
    if (quietNow && !isUrgentNotificationType(item.type)) {
      toDefer.push({ item, index });
      continue;
    }
    const canSendFcm = Boolean(isFirebaseInitialized && messaging && item.sub.fcmToken);
    const canSendWeb = !canSendFcm && Boolean(item.sub.endpoint && item.sub.p256dh && item.sub.auth);
    if (!canSendFcm && !canSendWeb) {
      report.itemOutcomes[index] = "unavailable";
      continue;
    }
    if (isDailyCappedReminderType(item.type)) {
      const noticeKey = `${person}\0${item.type}\0${item.title}\0${item.body}`;
      let allowed = reminderCapDecisions.get(noticeKey);
      if (allowed === undefined) {
        allowed = await claimDailyReminderSlot(item.sub.userType, item.sub.userId, now);
        reminderCapDecisions.set(noticeKey, allowed);
      }
      if (!allowed) {
        report.capped += 1;
        report.cappedUsers.add(person);
        report.itemOutcomes[index] = "capped";
        continue;
      }
    }
    if (canSendFcm) fcmItems.push({ item, index });
    else webItems.push({ item, index });
  }
  if (toDefer.length > 0) {
    const releaseAt = nextQuietHoursEnd(now);
    const queued = await deferQuietPushes(
      toDefer.map((entry) => entry.item),
      releaseAt,
      {
        sendId: options.sendId ?? null,
        templateId: options.templateId ?? null,
        queuedAt: now.getTime(),
      },
    );
    if (queued) {
      report.deferred += toDefer.length;
      for (const { item, index } of toDefer) {
        report.deferredUsers.add(`${item.sub.userType}:${item.sub.userId}`);
        report.itemOutcomes[index] = "deferred";
      }
      log.info({ event: "push.quiet_deferred", count: toDefer.length, releaseAt: releaseAt.toISOString() }, "Held non-urgent pushes until morning");
    } else {
      report.failed += toDefer.length;
      report.errors["quiet_hours/redis_unavailable"] = (report.errors["quiet_hours/redis_unavailable"] ?? 0) + toDefer.length;
      for (const { index } of toDefer) report.itemOutcomes[index] = "failed";
      log.warn({ event: "push.quiet_defer_dropped", count: toDefer.length }, "Skipped non-urgent pushes during quiet hours because Redis is unavailable");
    }
  }
  report.devices = fcmItems.length + webItems.length;

  if (fcmItems.length > 0 && messaging) {
    for (let i = 0; i < fcmItems.length; i += FCM_CHUNK) {
      if (i > 0) await delay(FCM_CHUNK_PAUSE_MS);
      const chunk = fcmItems.slice(i, i + FCM_CHUNK);
      try {
        const answer = await messaging.sendEach(chunk.map(({ item }) => fcmMessage(item.sub.fcmToken!, item)));
        answer.responses.forEach((response, responseIndex) => {
          const { item, index } = chunk[responseIndex]!;
          if (response.success) succeed(item.sub, index);
          else {
            const code = response.error?.code ?? "messaging/unknown-error";
            fail(item.sub, index, code, classifyFcmError(code, response.error?.message));
          }
        });
      } catch (err: any) {
        // The whole request failed (network, credentials): every device of the chunk stays.
        log.error({ err, event: "push.fcm.chunk_failed", devices: chunk.length }, "An FCM batch could not be sent");
        for (const { item, index } of chunk) fail(item.sub, index, err?.code ?? "messaging/request-failed", "retry");
      }
    }
  }

  for (let i = 0; i < webItems.length; i += WEB_PUSH_CHUNK) {
    if (i > 0) await delay(WEB_PUSH_CHUNK_PAUSE_MS);
    const chunk = webItems.slice(i, i + WEB_PUSH_CHUNK);
    await Promise.all(
      chunk.map(async ({ item, index }) => {
        try {
          await webpush.sendNotification(
            { endpoint: item.sub.endpoint!, keys: { p256dh: item.sub.p256dh!, auth: item.sub.auth! } },
            legacyPayload(item),
          );
          succeed(item.sub, index);
        } catch (err: any) {
          const status = typeof err?.statusCode === "number" ? err.statusCode : undefined;
          fail(item.sub, index, `webpush/${status ?? "request-failed"}`, classifyWebPushStatus(status));
        }
      }),
    );
  }

  if (report.devices > 0 || Object.keys(refused).length > 0) {
    await recordSends("push", report.sent, refused);
    try {
      await recordDeviceOutcomes(sentIds, removeIds, failedByCode);
    } catch (err) {
      log.error({ err, event: "push.outcome_write_failed" }, "Could not record push outcomes on the devices");
    }
  }
  // Ids and counts only: a token lets anyone holding the server key push to that phone.
  const level = report.failed > report.sent ? "warn" : "info";
  log[level](
    { event: "push.delivery", type: notifications[0]!.type, devices: report.devices, sent: report.sent, failed: report.failed, deferred: report.deferred, capped: report.capped, removed: report.removed, errors: report.errors },
    "Push delivery",
  );
  return report;
}

/** How many devices can be reached, by kind, and how many were seen lately or failed their last send. */
export async function pushDeviceStats() {
  const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [row] = await db
    .select({
      total: sql<number>`COUNT(*)`,
      web: sql<number>`SUM(${pushSubscriptions.deviceType} = 'web' OR ${pushSubscriptions.deviceType} IS NULL)`,
      ios: sql<number>`SUM(${pushSubscriptions.deviceType} = 'ios')`,
      android: sql<number>`SUM(${pushSubscriptions.deviceType} = 'android')`,
      fcm: sql<number>`SUM(${pushSubscriptions.fcmToken} IS NOT NULL)`,
      legacy: sql<number>`SUM(${pushSubscriptions.fcmToken} IS NULL AND ${pushSubscriptions.endpoint} IS NOT NULL)`,
      seenLastMonth: sql<number>`SUM(${pushSubscriptions.lastSeenAt} >= ${monthAgo})`,
      failing: sql<number>`SUM(${pushSubscriptions.lastError} IS NOT NULL)`,
    })
    .from(pushSubscriptions);
  const n = (value: unknown) => Number(value ?? 0);
  return {
    total: n(row?.total),
    web: n(row?.web),
    ios: n(row?.ios),
    android: n(row?.android),
    fcm: n(row?.fcm),
    legacy: n(row?.legacy),
    seenLastMonth: n(row?.seenLastMonth),
    failing: n(row?.failing),
  };
}

/** Sends one push to every device of one user, in the language of their app unless one is given. */
export async function sendPushToUser(
  userId: number,
  userType: string,
  item: Omit<PushContent, "lang"> & { lang?: string },
): Promise<DeliveryReport> {
  const subs = await db
    .select()
    .from(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.userId, userId),
        eq(pushSubscriptions.userType, userType),
      ),
    );
  if (!subs.length) return emptyDeliveryReport();
  const lang = item.lang ?? (await savedAppLanguage(userId, userType).catch(() => "ar" as const));
  const words = translateNotice(item, appLanguageOf(lang));
  return sendPushBatch(subs.map((sub) => ({ ...words, lang, sub })));
}

/** The devices of many people, by `type:id`. */
export async function devicesOf(people: Array<{ userId: number; userType: string }>): Promise<Map<string, Array<typeof pushSubscriptions.$inferSelect>>> {
  const byUser = new Map<string, Array<typeof pushSubscriptions.$inferSelect>>();
  for (const userType of ["oauth", "local"]) {
    const ids = people.filter((person) => person.userType === userType).map((person) => person.userId);
    await forIdChunks(ids, async (chunk) => {
      const rows = await db.select().from(pushSubscriptions).where(and(eq(pushSubscriptions.userType, userType), inArray(pushSubscriptions.userId, chunk)));
      for (const row of rows) {
        const key = `${userType}:${row.userId}`;
        const list = byUser.get(key);
        if (list) list.push(row);
        else byUser.set(key, [row]);
      }
    });
  }
  return byUser;
}

/** Sends each person their own push, written in Arabic, in the language of their app. */
export async function sendPushToPeople(
  items: Array<Omit<PushContent, "lang"> & { userId: number; userType: string }>,
  options: { now?: Date } = {},
): Promise<DeliveryReport> {
  const devices = await devicesOf(items);
  const reachable = items.filter((item) => devices.has(`${item.userType}:${item.userId}`));
  if (!reachable.length) return emptyDeliveryReport();
  const languages = await savedAppLanguages(reachable);
  return sendPushBatch(reachable.flatMap(({ userId, userType, ...item }) => {
    const lang = languages.get(`${userType}:${userId}`) ?? "ar";
    const words = translateNotice(item, lang);
    return devices.get(`${userType}:${userId}`)!.map((sub) => ({ ...words, lang, sub }));
  }), options);
}

async function triggerTemplateNotificationsBatch(
  template: any,
  targets: Array<{ id: number; type: string; name?: string | null; currentStreak?: number | null }>,
  variablesBuilder: (user: any) => Record<string, string>,
) {
  if (targets.length === 0) return;
  const type = String(template.eventType);
  const actionUrl = notificationType(type).destination;

  const targetIds = targets.map(u => u.id);
  const oauthIds = targets.filter(u => u.type === "oauth").map(u => u.id);
  const localIds = targets.filter(u => u.type === "local").map(u => u.id);

  // 1. Fetch user profile preferences in bulk to determine languages
  const profiles = targetIds.length > 0
    ? await db.select({
        userId: userProfiles.userId,
        userType: userProfiles.userType,
        preferences: userProfiles.preferences
      })
      .from(userProfiles)
      .where(
        or(
          oauthIds.length > 0 ? and(inArray(userProfiles.userId, oauthIds), eq(userProfiles.userType, "oauth")) : sql`false`,
          localIds.length > 0 ? and(inArray(userProfiles.userId, localIds), eq(userProfiles.userType, "local")) : sql`false`
        )
      )
    : [];

  const langMap = new Map<string, string>();
  // Users who switched this kind of notification off in Settings > Notifications.
  const alertsOff = new Set<string>();
  for (const p of profiles) {
    let lang = "ar";
    try {
      if (p.preferences) {
        const prefs = typeof p.preferences === "string" ? JSON.parse(p.preferences) : p.preferences;
        if (prefs && prefs.language) lang = prefs.language;
      }
    } catch(e) {}
    langMap.set(`${p.userType}:${p.userId}`, lang);
  }
  const stored = new Map(profiles.map((p) => [`${p.userType}:${p.userId}`, p.preferences]));
  for (const user of targets) {
    if (!notificationAllowed(stored.get(`${user.type}:${user.id}`), type)) alertsOff.add(`${user.type}:${user.id}`);
  }

  // 2. Fetch push subscriptions in bulk
  const subsByUser = await devicesOf(targets.map((user) => ({ userId: user.id, userType: user.type })));

  const inAppInserts: any[] = [];
  const logsInserts: any[] = [];
  const pushedUsers: Array<{ id: number; type: string }> = [];
  const runStartedAt = new Date();
  const pushBatchList: any[] = [];

  for (const user of targets) {
    if (alertsOff.has(`${user.type}:${user.id}`)) continue;
    const lang = langMap.get(`${user.type}:${user.id}`) || "ar";
    let title = lang === "en" 
      ? (template.titleTemplateEn || template.titleTemplate || "") 
      : (template.titleTemplateAr || template.titleTemplate || "");
    let body = lang === "en" 
      ? (template.bodyTemplateEn || template.bodyTemplate || "") 
      : (template.bodyTemplateAr || template.bodyTemplate || "");

    const variables = variablesBuilder(user);
    for (const [key, val] of Object.entries(variables)) {
       title = title.replace(new RegExp(`{{${key}}}`, "g"), val);
       body = body.replace(new RegExp(`{{${key}}}`, "g"), val);
    }

    inAppInserts.push({
      userId: user.id,
      userType: user.type,
      title,
      body,
      actionUrl
    });

    const subs = subsByUser.get(`${user.type}:${user.id}`) || [];
    let hasDevice = false;
    for (const sub of subs) {
      hasDevice = true;
      pushBatchList.push({ sub, title, body, actionUrl, type, lang });
    }
    if (hasDevice) pushedUsers.push(user);

    // Logged before the push, so a run that stops halfway never sends twice; a push no device took is marked after.
    logsInserts.push({
      templateId: template.id,
      userId: user.id,
      userType: user.type,
      sentVia: hasDevice ? "push" : "in_app",
      status: "sent",
      sentAt: runStartedAt,
    });
  }

  // Bulk insert in-app notifications with a 500ms cooldown to reduce DB query spikes
  if (inAppInserts.length > 0) {
    const chunkSize = 500;
    for (let i = 0; i < inAppInserts.length; i += chunkSize) {
      if (i > 0) {
        await delay(500); // 500ms cooldown between database inserts
      }
      await db.insert(inAppNotifications).values(inAppInserts.slice(i, i + chunkSize));
    }
  }

  // Bulk insert notification logs with a 500ms cooldown
  if (logsInserts.length > 0) {
    const chunkSize = 500;
    for (let i = 0; i < logsInserts.length; i += chunkSize) {
      if (i > 0) {
        await delay(500); // 500ms cooldown between database inserts
      }
      await db.insert(notificationLogs).values(logsInserts.slice(i, i + chunkSize));
    }
  }

  // Bulk send push notifications
  if (pushBatchList.length > 0) {
    const report = await sendPushBatch(pushBatchList, { templateId: template.id });
    await markUnreachedLogs(template.id, runStartedAt, pushedUsers, report);
  }
  return inAppInserts.length;
}

/** The log of a user none of whose devices took the push says so, with the refusals of this delivery. */
async function markUnreachedLogs(
  templateId: number | null,
  since: Date,
  users: Array<{ id: number; type: string }>,
  report: DeliveryReport,
) {
  const after = new Date(since.getTime() - 1000);
  const deferred = users.filter((user) => !report.reachedUsers.has(`${user.type}:${user.id}`) && report.deferredUsers.has(`${user.type}:${user.id}`));
  if (deferred.length > 0) {
    for (const userType of ["oauth", "local"]) {
      const ids = deferred.filter((user) => user.type === userType).map((user) => user.id);
      await forIdChunks(ids, (chunk) =>
        db
          .update(notificationLogs)
          .set({ status: "queued" })
          .where(
            and(
              templateId === null ? isNull(notificationLogs.templateId) : eq(notificationLogs.templateId, templateId),
              eq(notificationLogs.userType, userType),
              inArray(notificationLogs.userId, chunk),
              gte(notificationLogs.sentAt, after),
            ),
          ),
      );
    }
  }
  const capped = users.filter((user) => !report.reachedUsers.has(`${user.type}:${user.id}`) && !report.deferredUsers.has(`${user.type}:${user.id}`) && report.cappedUsers.has(`${user.type}:${user.id}`));
  if (capped.length > 0) {
    for (const userType of ["oauth", "local"]) {
      const ids = capped.filter((user) => user.type === userType).map((user) => user.id);
      await forIdChunks(ids, (chunk) =>
        db
          .update(notificationLogs)
          .set({ status: "sent", sentVia: "in_app" })
          .where(
            and(
              templateId === null ? isNull(notificationLogs.templateId) : eq(notificationLogs.templateId, templateId),
              eq(notificationLogs.userType, userType),
              inArray(notificationLogs.userId, chunk),
              gte(notificationLogs.sentAt, after),
            ),
          ),
      );
    }
  }
  const unreached = users.filter((user) => !report.reachedUsers.has(`${user.type}:${user.id}`) && !report.deferredUsers.has(`${user.type}:${user.id}`) && !report.cappedUsers.has(`${user.type}:${user.id}`));
  if (unreached.length === 0) return;
  const errorMessage = Object.entries(report.errors).map(([code, count]) => `${code} x${count}`).join(", ").slice(0, 500) || null;
  for (const userType of ["oauth", "local"]) {
    const ids = unreached.filter((user) => user.type === userType).map((user) => user.id);
    await forIdChunks(ids, (chunk) =>
      db
        .update(notificationLogs)
        .set({ status: "failed", errorMessage })
        .where(
          and(
            templateId === null ? isNull(notificationLogs.templateId) : eq(notificationLogs.templateId, templateId),
            eq(notificationLogs.userType, userType),
            inArray(notificationLogs.userId, chunk),
            gte(notificationLogs.sentAt, after),
          ),
        ),
    );
  }
}

// The one place the Web Push keys are set; the browser subscribes with VITE_VAPID_PUBLIC_KEY, the same public key.
const vapidPublicKey = env.VAPID_PUBLIC_KEY;
const vapidPrivateKey = env.VAPID_PRIVATE_KEY;
if (vapidPublicKey && vapidPrivateKey) {
  try {
    webpush.setVapidDetails(env.VAPID_SUBJECT, vapidPublicKey, vapidPrivateKey);
  } catch (error) {
    log.warn({ err: error, event: "push.vapid_invalid" }, "The VAPID keys were refused: Web Push is off");
  }
} else {
  log.info({ event: "push.vapid_not_configured" }, "No VAPID keys: Web Push is off");
}

/**
 * Resolves preferred language for a user based on userProfiles preferences.
 * Defaults to "ar" (Arabic).
 */
export async function getUserNotificationPrefs(userId: number, userType: string): Promise<{ lang: string; preferences: unknown }> {
  try {
    const profile = await db.select({ preferences: userProfiles.preferences })
      .from(userProfiles)
      .where(and(eq(userProfiles.userId, userId), eq(userProfiles.userType, userType)))
      .limit(1);

    if (profile[0] && profile[0].preferences) {
      const prefs = typeof profile[0].preferences === "string" 
        ? JSON.parse(profile[0].preferences) 
        : profile[0].preferences;
      return { lang: prefs?.language || "ar", preferences: prefs };
    }
  } catch (error) {
    log.error({ err: error, event: "notifications.prefs_failed", userId, userType }, "Could not read notification preferences");
  }
  return { lang: "ar", preferences: null };
}

/** Sends one push to one device, through the same delivery (and the same reading of refusals) as a batch. */
export async function sendPush(sub: PushDevice, item: PushContent): Promise<boolean> {
  const report = await sendPushBatch([{ ...item, sub }]);
  return report.sent > 0;
}

export async function triggerEventNotification(
  eventType: string,
  user: { id: number; type: string },
  variables: Record<string, string>,
  options?: { sentAt?: Date },
) {
  const templates = await db.select().from(notificationTemplates)
    .where(and(eq(notificationTemplates.eventType, eventType), eq(notificationTemplates.isActive, true)));
  if (templates.length === 0) return;
  const { lang, preferences } = await getUserNotificationPrefs(user.id, user.type);
  if (!notificationAllowed(preferences, eventType)) return;
  const actionUrl = notificationType(eventType).destination;

  for (const template of templates) {
    
    let title = lang === "en" 
      ? (template.titleTemplateEn || template.titleTemplate || "") 
      : (template.titleTemplateAr || template.titleTemplate || "");
    let body = lang === "en" 
      ? (template.bodyTemplateEn || template.bodyTemplate || "") 
      : (template.bodyTemplateAr || template.bodyTemplate || "");

    for (const [key, val] of Object.entries(variables)) {
       title = title.replace(new RegExp(`{{${key}}}`, "g"), val);
       body = body.replace(new RegExp(`{{${key}}}`, "g"), val);
    }

    await db.insert(inAppNotifications).values({
        userId: user.id,
        userType: user.type,
        title,
        body,
        actionUrl
    });

    const subs = await db.select().from(pushSubscriptions).where(
        and(eq(pushSubscriptions.userId, user.id), eq(pushSubscriptions.userType, user.type))
    );
    const report = await sendPushBatch(
      subs.map((sub) => ({ sub, title, body, actionUrl, type: eventType, lang })),
      { templateId: template.id },
    );
    const reached = report.reachedUsers.size > 0;
    const deferredOnly = !reached && report.deferred > 0 && report.devices === 0;
    const cappedOnly = !reached && !deferredOnly && report.capped > 0 && report.devices === 0;

    await db.insert(notificationLogs).values({
      templateId: template.id,
      userId: user.id,
      userType: user.type,
      sentVia: subs.length > 0 && !cappedOnly ? "push" : "in_app",
      status: subs.length > 0 && !reached && !cappedOnly ? (deferredOnly ? "queued" : "failed") : "sent",
      errorMessage: subs.length > 0 && !reached && !deferredOnly && !cappedOnly
        ? Object.entries(report.errors).map(([code, count]) => `${code} x${count}`).join(", ").slice(0, 500) || null
        : null,
      ...(options?.sentAt ? { sentAt: options.sentAt } : {}),
    });
  }
}

/**
 * Checks if a user has exceeded their profile monthly income budget.
 * dispatches a notification if they breached their limit this month.
 */
export async function checkUserBudgetExceeded(userId: number, userType: string) {
  try {
    // The user's own budgets decide when to warn: each one at its alert threshold and
    // again past its limit, once per cycle. Only a user without budgets is compared with
    // the monthly income in their profile.
    const { checkBudgetAlerts, listBudgetStatuses } = await import("./services/budget-status");
    const statuses = await listBudgetStatuses(userId, userType);
    if (statuses.length > 0) {
      await checkBudgetAlerts(userId, userType, statuses, async (alert, status) => {
        await triggerEventNotification(
          alert === "exceeded" ? "budget_category_exceeded" : "budget_near_limit",
          { id: userId, type: userType },
          {
            budgetTitle: status.title,
            spent: status.currentSpent.toLocaleString("ar-EG"),
            limit: Number(status.monthlyLimit).toLocaleString("ar-EG"),
            percentage: String(status.percentage),
          },
        );
      });
      return;
    }

    // The person's own month, as Home counts it: payday to payday, the personal ledger only.
    const { getFinanceSummary, getProfileSnapshot } = await import("./services/finance-semantic-layer");
    const { monthlyIncome, salaryDay } = await getProfileSnapshot({ userId, userType });
    if (!monthlyIncome || monthlyIncome <= 0) return;
    const summary = await getFinanceSummary({ userId, userType, salaryDay }, { period: "salary_cycle" });
    const totalSpent = summary.totalExpense;
    // The month is still running: what came in so far replaces the stated income only when it is more.
    const budgetLimit = Math.max(summary.totalIncome, monthlyIncome);

    // Past the income, and not told yet this month
    if (totalSpent > budgetLimit) {
      // Find template for budget warning (event_type: 'budget_exceeded')
      const templates = await db.select().from(notificationTemplates)
        .where(and(eq(notificationTemplates.eventType, 'budget_exceeded'), eq(notificationTemplates.isActive, true)))
        .limit(1);

      if (templates.length === 0) return;
      const template = templates[0];

      // Check logs for this template & user this month
      const logged = await db.select().from(notificationLogs)
        .where(
          and(
            eq(notificationLogs.templateId, template.id),
            eq(notificationLogs.userId, userId),
            eq(notificationLogs.userType, userType),
            gte(notificationLogs.sentAt, new Date(summary.period.startDate)),
            lte(notificationLogs.sentAt, new Date(summary.period.endDate))
          )
        )
        .limit(1);

      if (logged.length === 0) {
        // Trigger notification!
        await triggerEventNotification(
          "budget_exceeded",
          { id: userId, type: userType },
          { 
            totalSpent: totalSpent.toLocaleString("ar-EG"), 
            budgetLimit: budgetLimit.toLocaleString("ar-EG") 
          },
        );
      }
    }
  } catch (error) {
    log.error({ err: error, event: "notifications.budget_check_failed", userId, userType }, "Budget alert check failed");
  }
}

/** A default template: Arabic (also the language-less fallback) and English. */
interface DefaultTemplate {
  name: string;
  eventType: string;
  ar: { title: string; body: string };
  en: { title: string; body: string };
}

/**
 * The texts the app ships with, in the voice of docs/guides/writing-app-messages.md: short, no emoji, no English
 * in the Arabic, nothing promised that does not exist.
 */
export const DEFAULT_TEMPLATES: DefaultTemplate[] = [
  {
    name: "ميزانية قربت تخلص",
    eventType: "budget_near_limit",
    ar: { title: "ميزانية {{budgetTitle}} قربت تخلص", body: "صرفت {{spent}} من {{limit}} جنيه ({{percentage}}%)." },
    en: { title: "{{budgetTitle}} budget almost used", body: "You spent {{spent}} of {{limit}} EGP ({{percentage}}%)." },
  },
  {
    name: "ميزانية عدّت الحد",
    eventType: "budget_category_exceeded",
    ar: { title: "ميزانية {{budgetTitle}} عدّت الحد", body: "صرفت {{spent}} والحد {{limit}} جنيه." },
    en: { title: "{{budgetTitle}} budget exceeded", body: "You spent {{spent}}; the limit is {{limit}} EGP." },
  },
  {
    name: "الصرف عدّى الدخل",
    eventType: "budget_exceeded",
    ar: { title: "صرفك عدّى دخلك الشهر ده", body: "صرفت {{totalSpent}} جنيه، ودخلك المسجّل {{budgetLimit}}. افتح الإحصائيات تشوف راحت فين." },
    en: { title: "You spent more than your income", body: "You spent {{totalSpent}} EGP against {{budgetLimit}} EGP of income. Open your stats to see where it went." },
  },
  {
    name: "الاشتراك قرب يخلص",
    eventType: "subscription_ending",
    ar: { title: "اشتراك {{planName}} بيخلص {{daysLeft}}", body: "جدّد عشان مميزاتك تفضل شغالة." },
    en: { title: "Your {{planName}} plan ends soon", body: "Renew to keep your features." },
  },
  {
    name: "تذكير بالتسجيل",
    eventType: "inactivity_reminder",
    ar: { title: "سجّلت مصاريف النهارده؟", body: "سجّل اللي صرفته عشان أرقامك تفضل مظبوطة." },
    en: { title: "Logged today's spending?", body: "Add what you spent so your numbers stay right." },
  },
  {
    name: "أيام متتالية",
    eventType: "pro_conversion_streak",
    ar: { title: "{{currentStreak}} أيام ورا بعض", body: "بتسجّل مصاريفك بانتظام. Pro فيه تقارير وتحليلات أكتر لو حابب." },
    en: { title: "{{currentStreak}} days in a row", body: "You log your spending every day. Pro has more reports if you want them." },
  },
  {
    name: "رجوع بعد غياب",
    eventType: "dormant_reactivation",
    ar: { title: "بقالك أسبوع مسجلتش", body: "سجّل عملية واحدة النهارده وكمّل متابعة فلوسك." },
    en: { title: "It's been a week", body: "Log one thing today and keep track of your money." },
  },
];

/** The Arabic texts shipped before: a stored template still holding both was never edited, so it is updated. */
const PREVIOUS_DEFAULTS: Record<string, { title: string; body: string }> = {
  budget_near_limit: { title: "ميزانية {{budgetTitle}} قربت تخلص", body: "صرفت {{spent}} من {{limit}} جنيه ({{percentage}}%). خلّي بالك الأيام الجاية." },
  budget_category_exceeded: { title: "ميزانية {{budgetTitle}} عدّت الحد", body: "صرفت {{spent}} والحد كان {{limit}} جنيه ({{percentage}}%)." },
  budget_exceeded: { title: "تنبيه: عدّيت الميزانية اللي حاططها ⚠️", body: "إجمالي نفقاتك هذا الشهر {{totalSpent}} تخطى الحد المسموح به {{budgetLimit}} في ملفك الشخصي. اضغط لمراجعة إحصائياتك." },
  subscription_ending: { title: "اشتراك {{planName}} بيخلص {{daysLeft}}", body: "جدّد دلوقتي عشان تفضل مميزاتك شغالة من غير ما تقف." },
  inactivity_reminder: { title: "أين اختفيت؟ 🎯", body: "بقالك فترة ماسجلتش مصاريفك. سجّل اللي صرفته عشان أرقامك تفضل مظبوطة." },
  pro_conversion_streak: { title: "أنت على مسار رائع! 🌟", body: "سجّلت مصاريفك {{currentStreak}} أيام متتالية. اشترك في برو الآن للحصول على تقارير وتحليلات غير محدودة بخصم 30%!" },
  dormant_reactivation: { title: "افتقدناك في SmartSpend! 💙", body: "بقالك أسبوع ماسجلتش مصاريفك. العودة للتتبع ستساعدك على تحقيق أهدافك المالية وضبط ميزانيتك!" },
};

export async function seedDefaultTemplates() {
  for (const item of DEFAULT_TEMPLATES) {
    const texts = {
      name: item.name,
      titleTemplate: item.ar.title,
      bodyTemplate: item.ar.body,
      titleTemplateAr: item.ar.title,
      bodyTemplateAr: item.ar.body,
      titleTemplateEn: item.en.title,
      bodyTemplateEn: item.en.body,
    };
    const [existing] = await db.select().from(notificationTemplates)
      .where(eq(notificationTemplates.eventType, item.eventType))
      .limit(1);
    if (!existing) {
      await db.insert(notificationTemplates).values({ eventType: item.eventType, ...texts, isActive: true });
      log.info({ event: "notifications.template.seeded", eventType: item.eventType }, "default template seeded");
      continue;
    }
    const previous = PREVIOUS_DEFAULTS[item.eventType];
    const storedTitle = existing.titleTemplateAr ?? existing.titleTemplate;
    const storedBody = existing.bodyTemplateAr ?? existing.bodyTemplate;
    if (previous && storedTitle === previous.title && storedBody === previous.body) {
      await db.update(notificationTemplates).set(texts).where(eq(notificationTemplates.id, existing.id));
      log.info({ event: "notifications.template.updated", eventType: item.eventType }, "default template text updated");
    }
  }
}

type ActivityTarget = { id: number; type: "oauth" | "local"; name: string | null; plan: string; currentStreak: number | null };

/** Everybody an activity notice is for, of both kinds of account, except those who had this one since `notSince`. */
async function activityTargets(
  templateId: number,
  notSince: Date,
  who: (table: typeof users | typeof localUsers) => SQL | undefined,
  chunkSize = 500,
): Promise<ActivityTarget[]> {
  const found: ActivityTarget[] = [];
  for (const [type, table] of [["oauth", users], ["local", localUsers]] as const) {
    let cursorStreak: Date | null = null;
    let cursorId = 0;
    for (;;) {
      const cursor: SQL | undefined =
        cursorStreak === null
          ? undefined
          : or(
              gt(table.lastStreakAt, cursorStreak),
              and(eq(table.lastStreakAt, cursorStreak), gt(table.id, cursorId)),
            );
      const chunk: Array<{
        id: number;
        name: string | null;
        plan: string;
        currentStreak: number | null;
        lastStreakAt: Date | null;
      }> = await db
        .select({
          id: table.id,
          name: table.name,
          plan: table.plan,
          currentStreak: table.currentStreak,
          lastStreakAt: table.lastStreakAt,
        })
        .from(table)
        .leftJoin(notificationLogs, and(
          eq(notificationLogs.userId, table.id),
          eq(notificationLogs.userType, type),
          eq(notificationLogs.templateId, templateId),
          gte(notificationLogs.sentAt, notSince),
        ))
        .where(and(cursor, who(table), isNull(notificationLogs.id)))
        .orderBy(asc(table.lastStreakAt), asc(table.id))
        .limit(chunkSize);
      for (const user of chunk) {
        found.push({ id: user.id, name: user.name, plan: user.plan, currentStreak: user.currentStreak, type });
      }
      if (chunk.length < chunkSize) break;
      const last = chunk[chunk.length - 1];
      if (!last.lastStreakAt) break;
      cursorStreak = last.lastStreakAt;
      cursorId = last.id;
    }
  }
  return found;
}

/** Minutes across which the evening activity notices are spread by account id (20:00–21:59 Cairo). */
export const ACTIVITY_SPREAD_MINUTES = 120;
/** Maximum missed slots caught up in a single minute tick after downtime, keeping traffic smooth. */
const ACTIVITY_MAX_SLOTS_PER_RUN = 15;
const ACTIVITY_SLOT_STATE_TTL_SECONDS = 6 * 3600;

export function smartActivitySlotStateKey(cairoDay: string): string {
  return `smart-activity:last-slot:${cairoDay}`;
}

export interface SmartActivityResult {
  ok: number;
  failed: number;
  templatesOk: number;
  templatesFailed: number;
}

/**
 * The evening's activity notices. They go by Cairo days, never by hours: `last_streak_at` is the first save of a
 * person's last recorded day. Whoever recorded today, whoever last recorded yesterday and whoever stopped days ago are
 * three separate groups, so nobody gets two of them in one evening.
 *
 * When `spread` is true (the scheduled job running during 20:00–21:59 Cairo), each account is processed in its own
 * minute slot (`id % 120`) so no single minute carries more than ~1% of the evening's traffic. The last completed
 * slot for the Cairo evening is kept in shared state so a brief deploy or missed minute catches up missed slots on
 * the next tick without dropping accounts.
 */
export async function checkAndTriggerSmartActivityNotifications(
  now = new Date(),
  options: { spread?: boolean; ignoreSlotState?: boolean } = {},
): Promise<SmartActivityResult> {
  let slotFilter: ((table: typeof users | typeof localUsers) => SQL | undefined) | undefined;
  let stateKeyToAdvance: string | null = null;
  let slotToAdvance: number | null = null;

  if (options.spread) {
    const label = businessTimeLabel(now); // YYYY-MM-DD HH:mm
    const cairoDay = label.slice(0, 10);
    const hour = Number(label.slice(11, 13));
    const minute = Number(label.slice(14, 16));
    if (hour < 20 || hour > 21) return { ok: 0, failed: 0, templatesOk: 0, templatesFailed: 0 };
    const currentSlot = (hour - 20) * 60 + minute;
    let fromSlot = currentSlot;
    let toSlot = currentSlot;

    if (!options.ignoreSlotState) {
      const stateKey = smartActivitySlotStateKey(cairoDay);
      const rawLast = await stateGet(stateKey);
      const lastCompleted = rawLast !== null ? Number.parseInt(rawLast, 10) : NaN;
      if (Number.isInteger(lastCompleted) && lastCompleted >= 0 && lastCompleted < ACTIVITY_SPREAD_MINUTES) {
        if (lastCompleted >= currentSlot) {
          return { ok: 0, failed: 0, templatesOk: 0, templatesFailed: 0 };
        }
        fromSlot = lastCompleted + 1;
        toSlot = Math.min(currentSlot, fromSlot + ACTIVITY_MAX_SLOTS_PER_RUN - 1);
      } else if (currentSlot > 0) {
        fromSlot = 0;
        toSlot = Math.min(currentSlot, ACTIVITY_MAX_SLOTS_PER_RUN - 1);
      }
      stateKeyToAdvance = stateKey;
      slotToAdvance = toSlot;
    }

    slotFilter =
      fromSlot === toSlot
        ? (table) => sql`MOD(${table.id}, ${ACTIVITY_SPREAD_MINUTES}) = ${fromSlot}`
        : (table) => sql`MOD(${table.id}, ${ACTIVITY_SPREAD_MINUTES}) BETWEEN ${fromSlot} AND ${toSlot}`;
  }

  await seedDefaultTemplates();
  const activeTemplate = async (eventType: string) => {
    const [template] = await db.select().from(notificationTemplates)
      .where(and(eq(notificationTemplates.eventType, eventType), eq(notificationTemplates.isActive, true)))
      .limit(1);
    return template ? { template, segment: parseSegment(template.targetSegment) } : null;
  };
  const today = businessDateKey(now);
  const startOf = (daysAgo: number) => parseBusinessInstant(addDays(today, -daysAgo));
  const lastRecorded = (table: typeof users | typeof localUsers, daysAgo: number) =>
    and(
      gte(table.lastStreakAt, startOf(daysAgo)),
      daysAgo > 0 ? lt(table.lastStreakAt, startOf(daysAgo - 1)) : undefined,
      slotFilter?.(table),
    );

  let ok = 0;
  let templatesOk = 0;
  let templatesFailed = 0;
  const runTemplate = async (
    eventType: string,
    notSince: Date,
    who: (table: typeof users | typeof localUsers, segment: Record<string, unknown>) => SQL | undefined,
    vars: (user: ActivityTarget) => Record<string, string>,
  ) => {
    try {
      const entry = await activeTemplate(eventType);
      if (!entry) return;
      const targets = await activityTargets(entry.template.id, notSince, (table) => who(table, entry.segment));
      ok += (await triggerTemplateNotificationsBatch(entry.template, targets, vars)) ?? 0;
      templatesOk += 1;
    } catch (error) {
      templatesFailed += 1;
      log.error({ err: error, event: "notifications.activity_failed", eventType }, "Smart activity notifications failed");
    }
  };

  // 1. inactivity_reminder: whoever recorded yesterday and not today, from the first day on.
  await runTemplate(
    "inactivity_reminder",
    startOf(0),
    (table, segment) => and(gte(table.currentStreak, Number(segment.minStreak ?? 1)), lastRecorded(table, 1)),
    (user) => ({ name: user.name || "المستخدم" }),
  );

  // 2. pro_conversion_streak: on the free plan, recorded today, several days in a row; once a week.
  await runTemplate(
    "pro_conversion_streak",
    startOf(6),
    (table, segment) => and(eq(table.plan, "free"), gte(table.currentStreak, Number(segment.minStreak ?? 4)), lastRecorded(table, 0)),
    (user) => ({ currentStreak: String(user.currentStreak || 0) }),
  );

  // 3. dormant_reactivation: the last recorded day is this many days ago (two at least: yesterday's have the reminder).
  await runTemplate(
    "dormant_reactivation",
    startOf(6),
    (table, segment) => lastRecorded(table, Math.max(2, Math.floor(Number(segment.inactivityDays ?? 7)) || 7)),
    (user) => ({ name: user.name || "المستخدم" }),
  );

  if (templatesFailed === 0 && stateKeyToAdvance !== null && slotToAdvance !== null) {
    await stateSet(stateKeyToAdvance, ACTIVITY_SLOT_STATE_TTL_SECONDS, String(slotToAdvance));
  }

  return { ok, failed: templatesFailed, templatesOk, templatesFailed };
}
