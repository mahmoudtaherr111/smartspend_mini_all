import { db } from "./queries/connection";
import { appLanguageOf } from "../contracts/app-language";
import { savedAppLanguage } from "./lib/app-language-choice";
import { translateNotice } from "./lib/messages/translate";
import { notificationTemplates, inAppNotifications, notificationLogs, pushSubscriptions, users, localUsers, userProfiles, expenses, expenseDailyRollups } from "../db/schema";
import { eq, and, or, lte, gte, lt, gt, asc, sql, isNull, inArray } from "drizzle-orm";
import webpush from "web-push";
import { messaging, isFirebaseInitialized } from "./services/firebase";
import { env } from "./lib/env";
import { businessDateKey, businessDayRange, businessMonthRange } from "./lib/app-time";
import { createLogger } from "./lib/log";
import { notificationType } from "../contracts/notification-types";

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

function parseSegment(segment: any): any {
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

/** What one delivery did, for the logs, the admin console and the notification log. */
export interface DeliveryReport {
  devices: number;
  sent: number;
  failed: number;
  /** Devices removed because their token is dead (the app was removed, or the token belongs to no app of ours). */
  removed: number;
  /** How many sends each refusal ended with, by code. */
  errors: Record<string, number>;
  /** `type:id` of each user at least one of whose devices took the push. */
  reachedUsers: Set<string>;
}

export function emptyDeliveryReport(): DeliveryReport {
  return { devices: 0, sent: 0, failed: 0, removed: 0, errors: {}, reachedUsers: new Set() };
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

/**
 * Sends each push to its device and reads every answer: FCM in chunks of 500 with a pause between chunks, Web Push
 * a few at a time. Dead devices are removed, the others keep their last send and last error, and the report says
 * what happened. A failed write of the outcomes is logged and never fails the send.
 */
export async function sendPushBatch(notifications: Array<PushContent & { sub: PushDevice }>): Promise<DeliveryReport> {
  const report = emptyDeliveryReport();
  if (notifications.length === 0) return report;

  const sentIds: number[] = [];
  const removeIds: number[] = [];
  const failedByCode = new Map<string, number[]>();
  const fail = (sub: PushDevice, code: string, kind: PushFailure) => {
    report.failed += 1;
    report.errors[code] = (report.errors[code] ?? 0) + 1;
    if (kind === "remove") {
      removeIds.push(sub.id);
      report.removed += 1;
    } else {
      failedByCode.set(code, [...(failedByCode.get(code) ?? []), sub.id]);
    }
  };
  const succeed = (sub: PushDevice) => {
    report.sent += 1;
    sentIds.push(sub.id);
    report.reachedUsers.add(`${sub.userType}:${sub.userId}`);
  };

  const fcmItems: Array<PushContent & { sub: PushDevice }> = [];
  const webItems: Array<PushContent & { sub: PushDevice }> = [];
  for (const item of notifications) {
    if (isFirebaseInitialized && messaging && item.sub.fcmToken) fcmItems.push(item);
    else if (item.sub.endpoint && item.sub.p256dh && item.sub.auth) webItems.push(item);
  }
  report.devices = fcmItems.length + webItems.length;

  if (fcmItems.length > 0 && messaging) {
    for (let i = 0; i < fcmItems.length; i += FCM_CHUNK) {
      if (i > 0) await delay(FCM_CHUNK_PAUSE_MS);
      const chunk = fcmItems.slice(i, i + FCM_CHUNK);
      try {
        const answer = await messaging.sendEach(chunk.map((item) => fcmMessage(item.sub.fcmToken!, item)));
        answer.responses.forEach((response, index) => {
          const sub = chunk[index]!.sub;
          if (response.success) succeed(sub);
          else {
            const code = response.error?.code ?? "messaging/unknown-error";
            fail(sub, code, classifyFcmError(code, response.error?.message));
          }
        });
      } catch (err: any) {
        // The whole request failed (network, credentials): every device of the chunk stays.
        log.error({ err, event: "push.fcm.chunk_failed", devices: chunk.length }, "An FCM batch could not be sent");
        for (const item of chunk) fail(item.sub, err?.code ?? "messaging/request-failed", "retry");
      }
    }
  }

  for (let i = 0; i < webItems.length; i += WEB_PUSH_CHUNK) {
    if (i > 0) await delay(WEB_PUSH_CHUNK_PAUSE_MS);
    const chunk = webItems.slice(i, i + WEB_PUSH_CHUNK);
    await Promise.all(
      chunk.map(async (item) => {
        try {
          await webpush.sendNotification(
            { endpoint: item.sub.endpoint!, keys: { p256dh: item.sub.p256dh!, auth: item.sub.auth! } },
            legacyPayload(item),
          );
          succeed(item.sub);
        } catch (err: any) {
          const status = typeof err?.statusCode === "number" ? err.statusCode : undefined;
          fail(item.sub, `webpush/${status ?? "request-failed"}`, classifyWebPushStatus(status));
        }
      }),
    );
  }

  try {
    await recordDeviceOutcomes(sentIds, removeIds, failedByCode);
  } catch (err) {
    log.error({ err, event: "push.outcome_write_failed" }, "Could not record push outcomes on the devices");
  }
  // Ids and counts only: a token lets anyone holding the server key push to that phone.
  const level = report.failed > report.sent ? "warn" : "info";
  log[level](
    { event: "push.delivery", type: notifications[0]!.type, devices: report.devices, sent: report.sent, failed: report.failed, removed: report.removed, errors: report.errors },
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

async function triggerTemplateNotificationsBatch(
  template: any,
  targets: Array<{ id: number; type: string; name?: string; currentStreak?: number | null }>,
  variablesBuilder: (user: any) => Record<string, string>,
) {
  if (targets.length === 0) return;
  const type = String(template.eventType || "manual_scheduled");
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
  // Users who switched budget and activity alerts off in Settings > Notifications. Messages an admin schedules still arrive.
  const alertsOff = new Set<string>();
  for (const p of profiles) {
    let lang = "ar";
    try {
      if (p.preferences) {
        const prefs = typeof p.preferences === "string" ? JSON.parse(p.preferences) : p.preferences;
        if (prefs && prefs.language) lang = prefs.language;
        if (prefs?.alertsEnabled === false) alertsOff.add(`${p.userType}:${p.userId}`);
      }
    } catch(e) {}
    langMap.set(`${p.userType}:${p.userId}`, lang);
  }

  // 2. Fetch push subscriptions in bulk
  const subsList = targetIds.length > 0
    ? await db.select()
        .from(pushSubscriptions)
        .where(
          or(
            oauthIds.length > 0 ? and(inArray(pushSubscriptions.userId, oauthIds), eq(pushSubscriptions.userType, "oauth")) : sql`false`,
            localIds.length > 0 ? and(inArray(pushSubscriptions.userId, localIds), eq(pushSubscriptions.userType, "local")) : sql`false`
          )
        )
    : [];

  const subsByUser = new Map<string, any[]>();
  for (const sub of subsList) {
    const key = `${sub.userType}:${sub.userId}`;
    if (!subsByUser.has(key)) subsByUser.set(key, []);
    subsByUser.get(key)!.push(sub);
  }

  const inAppInserts: any[] = [];
  const logsInserts: any[] = [];
  const pushedUsers: Array<{ id: number; type: string }> = [];
  const runStartedAt = new Date();
  const pushBatchList: any[] = [];

  for (const user of targets) {
    if (type !== "manual_scheduled" && alertsOff.has(`${user.type}:${user.id}`)) continue;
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
      // Device segment filter (web | ios | android) from target segment if present
      const targetDevice = parseSegment(template.targetSegment).device;
      if (targetDevice && targetDevice !== "all" && sub.deviceType !== targetDevice) {
        continue;
      }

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
    const report = await sendPushBatch(pushBatchList);
    await markUnreachedLogs(template.id, runStartedAt, pushedUsers, report);
  }
}

/** The log of a user none of whose devices took the push says so, with the refusals of this delivery. */
async function markUnreachedLogs(
  templateId: number | null,
  since: Date,
  users: Array<{ id: number; type: string }>,
  report: DeliveryReport,
) {
  const unreached = users.filter((user) => !report.reachedUsers.has(`${user.type}:${user.id}`));
  if (unreached.length === 0) return;
  const errorMessage = Object.entries(report.errors).map(([code, count]) => `${code} x${count}`).join(", ").slice(0, 500) || null;
  const after = new Date(since.getTime() - 1000);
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
export async function getUserNotificationPrefs(userId: number, userType: string): Promise<{ lang: string; alertsEnabled: boolean }> {
  try {
    const profile = await db.select({ preferences: userProfiles.preferences })
      .from(userProfiles)
      .where(and(eq(userProfiles.userId, userId), eq(userProfiles.userType, userType)))
      .limit(1);

    if (profile[0] && profile[0].preferences) {
      const prefs = typeof profile[0].preferences === "string" 
        ? JSON.parse(profile[0].preferences) 
        : profile[0].preferences;
      return { lang: prefs?.language || "ar", alertsEnabled: prefs?.alertsEnabled !== false };
    }
  } catch (error) {
    log.error({ err: error, event: "notifications.prefs_failed", userId, userType }, "Could not read notification preferences");
  }
  return { lang: "ar", alertsEnabled: true };
}

/** Sends one push to one device, through the same delivery (and the same reading of refusals) as a batch. */
export async function sendPush(sub: PushDevice, item: PushContent): Promise<boolean> {
  const report = await sendPushBatch([{ ...item, sub }]);
  return report.sent > 0;
}

let isSeeded = false;

export async function processScheduledNotifications() {
  if (!isSeeded) {
    await seedDefaultTemplates().catch((err) => log.error({ err, event: "notifications.seed_failed" }, "Could not seed default templates"));
    isSeeded = true;
  }
  const now = new Date();
  
  const templates = await db.select().from(notificationTemplates)
    .where(and(eq(notificationTemplates.isActive, true), eq(notificationTemplates.eventType, 'manual_scheduled'), lte(notificationTemplates.sendAt, now)));

  if (templates.length === 0) return;

  for (const template of templates) {
    const segment = parseSegment(template.targetSegment);

    if (segment.userId && segment.userType) {
      await triggerTemplateNotificationsBatch(
        template,
        [{ id: Number(segment.userId), type: segment.userType }],
        () => ({})
      );
    } else {
      let offset = 0;
      const limit = 1000;

      while (true) {
        let oauthQuery = db.select({ id: users.id, plan: users.plan }).from(users);
        let localQuery = db.select({ id: localUsers.id, plan: localUsers.plan }).from(localUsers);

        const applyFilters = (query: any, table: any, isOauth: boolean) => {
          const conds = [];
          if (segment.plan && segment.plan !== "all") {
             if (segment.plan === "free") conds.push(eq(table.plan, "free"));
             if (segment.plan === "pro") conds.push(or(eq(table.plan, "pro"), sql`${table.plan} LIKE 'pro%'`));
             if (segment.plan === "ultra") conds.push(eq(table.plan, "ultra"));
          }
          if (segment.minUsage !== undefined && segment.minUsage > 0) {
             conds.push(sql`(SELECT COALESCE(SUM(${expenseDailyRollups.txnCount}), 0) FROM ${expenseDailyRollups} WHERE ${expenseDailyRollups.userId} = ${table.id} AND ${expenseDailyRollups.userType} = ${isOauth ? 'oauth' : 'local'}) >= ${segment.minUsage}`);
          }
          if (conds.length > 0) return query.where(and(...conds));
          return query;
        };

        const oauthRes = await applyFilters(oauthQuery, users, true).orderBy(asc(users.id)).limit(limit).offset(offset);
        const localRes = await applyFilters(localQuery, localUsers, false).orderBy(asc(localUsers.id)).limit(limit).offset(offset);

        if (oauthRes.length === 0 && localRes.length === 0) break;

        const batchUsers = [
           ...oauthRes.map((u: any) => ({ ...u, type: "oauth" })),
           ...localRes.map((u: any) => ({ ...u, type: "local" }))
        ];

        if (batchUsers.length > 0) {
           await triggerTemplateNotificationsBatch(
             template,
             batchUsers.map(u => ({ id: u.id, type: u.type })),
             () => ({})
           );
        }

        if (oauthRes.length < limit && localRes.length < limit) break;
        offset += limit;
      }
    }

    await db.update(notificationTemplates).set({ isActive: false }).where(eq(notificationTemplates.id, template.id));
  }
}

export async function triggerEventNotification(eventType: string, user: { id: number, type: string }, variables: Record<string, string>) {
  const templates = await db.select().from(notificationTemplates)
    .where(and(eq(notificationTemplates.eventType, eventType), eq(notificationTemplates.isActive, true)));
  if (templates.length === 0) return;
  const { lang, alertsEnabled } = await getUserNotificationPrefs(user.id, user.type);
  if (!alertsEnabled) return;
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
    const report = await sendPushBatch(subs.map((sub) => ({ sub, title, body, actionUrl, type: eventType, lang })));
    const reached = report.reachedUsers.size > 0;

    await db.insert(notificationLogs).values({
      templateId: template.id,
      userId: user.id,
      userType: user.type,
      sentVia: subs.length > 0 ? "push" : "in_app",
      status: subs.length > 0 && !reached ? "failed" : "sent",
      errorMessage: subs.length > 0 && !reached
        ? Object.entries(report.errors).map(([code, count]) => `${code} x${count}`).join(", ").slice(0, 500) || null
        : null,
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

    // 1. Fetch user's profile monthly income budget
    const profile = await db.select({ monthlyIncome: userProfiles.monthlyIncome })
      .from(userProfiles)
      .where(and(eq(userProfiles.userId, userId), eq(userProfiles.userType, userType)))
      .limit(1);

    if (!profile[0] || !profile[0].monthlyIncome) return;
    const budgetLimit = parseFloat(profile[0].monthlyIncome);
    if (budgetLimit <= 0) return;

    // 2. Calculate sum of expenses for this month from rollups (§3.2 & §3.14)
    const monthRange = businessMonthRange();
    const startDay = businessDateKey(monthRange.start);
    const endDay = businessDateKey(monthRange.endExclusive);

    const [{ totalSpent }] = await db
      .select({
        totalSpent: sql<number>`COALESCE(SUM(${expenseDailyRollups.expense}), 0)`,
      })
      .from(expenseDailyRollups)
      .where(
        and(
          eq(expenseDailyRollups.userId, userId),
          eq(expenseDailyRollups.userType, userType),
          gte(expenseDailyRollups.day, startDay),
          lt(expenseDailyRollups.day, endDay),
        ),
      );

    // 3. If totalSpent exceeds budgetLimit, check if we already warned them this month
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
            gte(notificationLogs.sentAt, monthRange.start),
            lt(notificationLogs.sentAt, monthRange.endExclusive)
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

async function fetchAllTargets<T extends { id: number }>(
  fetchChunk: (lastId: number, chunkSize: number) => Promise<T[]>,
  chunkSize = 500,
): Promise<T[]> {
  const all: T[] = [];
  let lastId = 0;
  while (true) {
    const chunk = await fetchChunk(lastId, chunkSize);
    if (chunk.length === 0) break;
    all.push(...chunk);
    lastId = chunk[chunk.length - 1].id;
    if (chunk.length < chunkSize) break;
  }
  return all;
}

export async function checkAndTriggerSmartActivityNotifications() {
  try {
    await seedDefaultTemplates();
    const now = new Date();

    // 1. inactivity_reminder: whoever recorded yesterday and not today, from the first day on, which is when the habit
    // is still forming.
    const inactivityTemplate = await db.select().from(notificationTemplates)
      .where(and(eq(notificationTemplates.eventType, "inactivity_reminder"), eq(notificationTemplates.isActive, true)))
      .limit(1);

    if (inactivityTemplate.length > 0) {
      const template = inactivityTemplate[0];
      const segment = parseSegment(template.targetSegment);
      const minStreak = segment.minStreak !== undefined ? Number(segment.minStreak) : 1;

      const startOfToday = businessDayRange().start;

      const twelveHoursAgo = new Date(now.getTime() - 12 * 60 * 60 * 1000);
      const thirtySixHoursAgo = new Date(now.getTime() - 36 * 60 * 60 * 1000);

      const matchingOauth = await fetchAllTargets((lastId, chunkSize) =>
        db.select({
          id: users.id,
          name: users.name,
          plan: users.plan,
          currentStreak: users.currentStreak
        })
        .from(users)
        .leftJoin(notificationLogs, and(
          eq(notificationLogs.userId, users.id),
          eq(notificationLogs.userType, "oauth"),
          eq(notificationLogs.templateId, template.id),
          gte(notificationLogs.sentAt, startOfToday)
        ))
        .where(and(
          gt(users.id, lastId),
          gte(users.currentStreak, minStreak),
          gte(users.lastStreakAt, thirtySixHoursAgo),
          lte(users.lastStreakAt, twelveHoursAgo),
          isNull(notificationLogs.id)
        ))
        .orderBy(asc(users.id))
        .limit(chunkSize)
      );

      const matchingLocal = await fetchAllTargets((lastId, chunkSize) =>
        db.select({
          id: localUsers.id,
          name: localUsers.name,
          plan: localUsers.plan,
          currentStreak: localUsers.currentStreak
        })
        .from(localUsers)
        .leftJoin(notificationLogs, and(
          eq(notificationLogs.userId, localUsers.id),
          eq(notificationLogs.userType, "local"),
          eq(notificationLogs.templateId, template.id),
          gte(notificationLogs.sentAt, startOfToday)
        ))
        .where(and(
          gt(localUsers.id, lastId),
          gte(localUsers.currentStreak, minStreak),
          gte(localUsers.lastStreakAt, thirtySixHoursAgo),
          lte(localUsers.lastStreakAt, twelveHoursAgo),
          isNull(notificationLogs.id)
        ))
        .orderBy(asc(localUsers.id))
        .limit(chunkSize)
      );

      const targets = [
        ...matchingOauth.map(u => ({ ...u, type: "oauth" })),
        ...matchingLocal.map(u => ({ ...u, type: "local" }))
      ];

      await triggerTemplateNotificationsBatch(
        template,
        targets,
        (user) => ({ name: user.name || "المستخدم" }),
      );
    }

    // 2. pro_conversion_streak: user is free, currentStreak >= minStreak, last log was today/yesterday (diffHours < 36)
    const conversionTemplate = await db.select().from(notificationTemplates)
      .where(and(eq(notificationTemplates.eventType, "pro_conversion_streak"), eq(notificationTemplates.isActive, true)))
      .limit(1);

    if (conversionTemplate.length > 0) {
      const template = conversionTemplate[0];
      const segment = parseSegment(template.targetSegment);
      const minStreak = segment.minStreak !== undefined ? Number(segment.minStreak) : 4;

      const sevenDaysAgo = new Date();
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

      const thirtySixHoursAgo = new Date(now.getTime() - 36 * 60 * 60 * 1000);

      const matchingOauth = await fetchAllTargets((lastId, chunkSize) =>
        db.select({
          id: users.id,
          name: users.name,
          plan: users.plan,
          currentStreak: users.currentStreak
        })
        .from(users)
        .leftJoin(notificationLogs, and(
          eq(notificationLogs.userId, users.id),
          eq(notificationLogs.userType, "oauth"),
          eq(notificationLogs.templateId, template.id),
          gte(notificationLogs.sentAt, sevenDaysAgo)
        ))
        .where(and(
          gt(users.id, lastId),
          eq(users.plan, "free"),
          gte(users.currentStreak, minStreak),
          gte(users.lastStreakAt, thirtySixHoursAgo),
          isNull(notificationLogs.id)
        ))
        .orderBy(asc(users.id))
        .limit(chunkSize)
      );

      const matchingLocal = await fetchAllTargets((lastId, chunkSize) =>
        db.select({
          id: localUsers.id,
          name: localUsers.name,
          plan: localUsers.plan,
          currentStreak: localUsers.currentStreak
        })
        .from(localUsers)
        .leftJoin(notificationLogs, and(
          eq(notificationLogs.userId, localUsers.id),
          eq(notificationLogs.userType, "local"),
          eq(notificationLogs.templateId, template.id),
          gte(notificationLogs.sentAt, sevenDaysAgo)
        ))
        .where(and(
          gt(localUsers.id, lastId),
          eq(localUsers.plan, "free"),
          gte(localUsers.currentStreak, minStreak),
          gte(localUsers.lastStreakAt, thirtySixHoursAgo),
          isNull(notificationLogs.id)
        ))
        .orderBy(asc(localUsers.id))
        .limit(chunkSize)
      );

      const targets = [
        ...matchingOauth.map(u => ({ ...u, type: "oauth" })),
        ...matchingLocal.map(u => ({ ...u, type: "local" }))
      ];

      await triggerTemplateNotificationsBatch(
        template,
        targets,
        (user) => ({ currentStreak: String(user.currentStreak || 0) }),
      );
    }

    // 3. dormant_reactivation: completely inactive for inactivityDays (diffDays between inactivityDays and inactivityDays+1)
    const dormantTemplate = await db.select().from(notificationTemplates)
      .where(and(eq(notificationTemplates.eventType, "dormant_reactivation"), eq(notificationTemplates.isActive, true)))
      .limit(1);

    if (dormantTemplate.length > 0) {
      const template = dormantTemplate[0];
      const segment = parseSegment(template.targetSegment);
      const inactivityDays = segment.inactivityDays !== undefined ? Number(segment.inactivityDays) : 7;

      const sevenDaysAgo = new Date();
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

      const inactivityMsStart = inactivityDays * 24 * 60 * 60 * 1000;
      const inactivityMsEnd = (inactivityDays + 1) * 24 * 60 * 60 * 1000;
      const startRange = new Date(now.getTime() - inactivityMsEnd);
      const endRange = new Date(now.getTime() - inactivityMsStart);

      const matchingOauth = await fetchAllTargets((lastId, chunkSize) =>
        db.select({
          id: users.id,
          name: users.name,
          plan: users.plan,
          currentStreak: users.currentStreak
        })
        .from(users)
        .leftJoin(notificationLogs, and(
          eq(notificationLogs.userId, users.id),
          eq(notificationLogs.userType, "oauth"),
          eq(notificationLogs.templateId, template.id),
          gte(notificationLogs.sentAt, sevenDaysAgo)
        ))
        .where(and(
          gt(users.id, lastId),
          gte(users.lastStreakAt, startRange),
          lte(users.lastStreakAt, endRange),
          isNull(notificationLogs.id)
        ))
        .orderBy(asc(users.id))
        .limit(chunkSize)
      );

      const matchingLocal = await fetchAllTargets((lastId, chunkSize) =>
        db.select({
          id: localUsers.id,
          name: localUsers.name,
          plan: localUsers.plan,
          currentStreak: localUsers.currentStreak
        })
        .from(localUsers)
        .leftJoin(notificationLogs, and(
          eq(notificationLogs.userId, localUsers.id),
          eq(notificationLogs.userType, "local"),
          eq(notificationLogs.templateId, template.id),
          gte(notificationLogs.sentAt, sevenDaysAgo)
        ))
        .where(and(
          gt(localUsers.id, lastId),
          gte(localUsers.lastStreakAt, startRange),
          lte(localUsers.lastStreakAt, endRange),
          isNull(notificationLogs.id)
        ))
        .orderBy(asc(localUsers.id))
        .limit(chunkSize)
      );

      const targets = [
        ...matchingOauth.map(u => ({ ...u, type: "oauth" })),
        ...matchingLocal.map(u => ({ ...u, type: "local" }))
      ];

      await triggerTemplateNotificationsBatch(
        template,
        targets,
        (user) => ({ name: user.name || "المستخدم" }),
      );
    }
  } catch (error) {
    log.error({ err: error, event: "notifications.activity_failed" }, "Smart activity notifications failed");
  }
}
