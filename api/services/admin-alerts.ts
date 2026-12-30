/**
 * Telling the admins something needs them: an in-app notification to every admin, which the console's «النهارده» page
 * lists and the phone app shows (decision 0035), and a message to `ALERT_WEBHOOK_URL`, which rings whether or not
 * anybody has the app open.
 *
 * `watchOperations` runs every 15 minutes (`api/boot.ts`): a background job that is late or failing, and a server check
 * that fails (`server-status.ts`), each reach the admins once per quiet period, never every quarter hour.
 */
import { and, desc, eq } from "drizzle-orm";
import { inAppNotifications, localUsers, users } from "../../db/schema";
import { env } from "../lib/env";
import { createLogger } from "../lib/log";
import { stateClaim, stateDel, stateGet, stateSet } from "../lib/redis-client";
import { getDb } from "../queries/connection";
import { aiFailureStatsSince } from "../lib/ai-ledger";
import { loadJobOverview } from "./job-runs";
import { billedThisMonth, monthlyCeiling } from "../lib/whatsapp/ceiling";
import { businessDateKey } from "../lib/app-time";
import { getSystemSettings } from "../lib/settings-cache";
import { loadServerStatus, refreshWhatsAppAccount } from "./server-status";

const log = createLogger("admin-alerts");

/** Where an admin alert points: the console reads its own alerts by this. */
export const ADMIN_ALERT_URL = "/admin";

const alertKey = (dedupeKey: string) => `capture:alert:${dedupeKey}`;

/** Ends an alert's quiet period: its cause was fixed, so the next time is news. */
export const rearmAlert = (dedupeKey: string): Promise<void> => stateDel(alertKey(dedupeKey));

async function tellInApp(title: string, body: string): Promise<number> {
  const db = getDb();
  const admins = [
    ...(await db.select({ userId: users.id }).from(users).where(eq(users.role, "admin"))).map((row) => ({ userId: row.userId, userType: "oauth" })),
    ...(await db.select({ userId: localUsers.id }).from(localUsers).where(eq(localUsers.role, "admin"))).map((row) => ({ userId: row.userId, userType: "local" })),
  ];
  if (admins.length > 0) await db.insert(inAppNotifications).values(admins.map((admin) => ({ ...admin, title, body, actionUrl: ADMIN_ALERT_URL })));
  return admins.length;
}

/** False when no webhook is set; throws when it is set and did not take the message. */
async function ringOutside(title: string, body: string): Promise<boolean> {
  if (!env.ALERT_WEBHOOK_URL) return false;
  const response = await fetch(env.ALERT_WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: `SmartSpend: ${title}\n${body}` }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`The alert webhook answered ${response.status}`);
  return true;
}

/**
 * Sends `title` to every admin and to the webhook; with `dedupeKey`, at most once per `quietSeconds` across replicas.
 * The quiet period holds only for an alert that reached somebody: one that reached nobody is free to be sent again, and
 * one whose webhook failed is tried again a quarter of an hour later. Returns how many were told.
 */
export async function notifyAdmins(title: string, body: string, dedupeKey?: string, quietSeconds = 3600): Promise<number> {
  if (dedupeKey && !(await stateClaim(alertKey(dedupeKey), quietSeconds))) return 0;
  const [inApp, outside] = await Promise.allSettled([tellInApp(title, body), ringOutside(title, body)]);
  const rang = outside.status === "fulfilled" && outside.value;
  if (outside.status === "rejected") {
    log.warn({ event: "admin_alerts.webhook_failed", err: outside.reason }, "The alert did not reach the webhook");
  }
  if (inApp.status === "rejected" && !rang) {
    if (dedupeKey) await stateDel(alertKey(dedupeKey));
    throw inApp.reason;
  }
  if (outside.status === "rejected" && dedupeKey && quietSeconds > 900) {
    await stateDel(alertKey(dedupeKey));
    await stateClaim(alertKey(dedupeKey), 900);
  }
  return inApp.status === "fulfilled" && inApp.value > 0 ? inApp.value : rang ? 1 : 0;
}

/** The words of a failing server check, for an alert; the console's status page says the rest. */
const CHECK_TITLES: Record<string, string> = {
  database: "قاعدة البيانات مش بترد",
  migrations: "فيه تحديث لقاعدة البيانات ماتطبقش",
  redis: "Redis متحدد بس مش متوصل",
  jobs: "المهام في الخلفية واقفة",
  push: "إشعارات الموبايل واقفة",
  whatsapp: "رسايل واتساب مش بتتبعت",
  storage: "ملفات السيرفر (لوجوهات الخدمات) بتتحفظ محلياً بدل تخزين خارجي",
  ai: "الذكاء الاصطناعي واقف",
};

/** One pass: what is late or failing now, each sent once until it has been quiet for its period. */
export async function watchOperations(now = new Date(), notify: typeof notifyAdmins = notifyAdmins): Promise<{ sent: string[] }> {
  const sent: string[] = [];
  const { jobs, recorded } = await loadJobOverview(now);
  if (recorded) {
    for (const job of jobs) {
      if (job.late) {
        if (await notify("مهمة متأخرة", `«${job.jobName}» مااشتغلتش بنجاح في ميعادها. افتح «التشغيل» في لوحة الإدارة.`, `job-late:${job.jobName}`, 6 * 3600)) sent.push(`late:${job.jobName}`);
      } else if (job.lastStatus === "failed") {
        if (await notify("مهمة بتقع", `«${job.jobName}» وقعت آخر مرة (${job.lastErrorName ?? "خطأ"}). افتح «التشغيل» في لوحة الإدارة.`, `job-failed:${job.jobName}`, 3600)) sent.push(`failed:${job.jobName}`);
      }
    }
  }
  // A check must fail on two passes in a row: right after a restart, Redis or the database can be a moment from
  // connected, and that is not worth waking anyone for. A refused credential, payment or template is told at once.
  await refreshWhatsAppAccount();
  const status = await loadServerStatus(now);
  for (const check of status.checks.filter((item) => item.state === "fail")) {
    // Sends going through while Meta flags the number or a template is its own alert, so it never quiets a stop.
    const accountOnly = check.id === "whatsapp" && !check.facts.refusing;
    const title = accountOnly ? "واتساب محتاج مراجعة" : CHECK_TITLES[check.id];
    if (!title) continue;
    const alert = accountOnly ? "check:whatsapp-account" : `check:${check.id}`;
    const seenKey = `ops:failing:${check.id}`;
    const failingBefore = Boolean(await stateGet(seenKey));
    await stateSet(seenKey, 40 * 60, "1");
    if (!failingBefore && !check.facts.urgent) continue;
    if (await notify(title, "افتح «حالة السيرفر» في لوحة الإدارة، وهتلاقي إيه اللي ناقص ويتعمل إيه.", alert, 6 * 3600)) sent.push(alert);
  }
  const aiHour = await aiFailureStatsSince(new Date(now.getTime() - 3600_000)).catch(() => ({ total: 0, failed: 0 }));
  const failShare = aiHour.total > 0 ? aiHour.failed / aiHour.total : 0;
  if ((aiHour.total >= 5 && failShare >= 0.2) || (aiHour.failed >= 10 && failShare >= 0.05)) {
    const body = `فشل ${aiHour.failed} من ${aiHour.total} نداء للذكاء الاصطناعي في آخر ساعة (${Math.round(failShare * 100)}%). افتح «نداءات الذكاء» في لوحة الإدارة.`;
    if (await notify("فشل متكرر في نداءات الذكاء الاصطناعي", body, "ai-failures", 3600)) sent.push("ai-failures");
  }
  const ceiling = monthlyCeiling(await getSystemSettings());
  if (ceiling > 0) {
    const billed = await billedThisMonth(now);
    const level = billed >= ceiling ? 100 : billed >= ceiling * 0.8 ? 80 : 0;
    const month = businessDateKey(now).slice(0, 7);
    const title = level === 100 ? "واتساب وصل لسقف الشهر" : "واتساب قرّب من سقف الشهر";
    const body = `${billed} رسالة بفلوس من ${ceiling}. ${level === 100 ? "المساعد واقف ورسايل الحملات مستنية لحد أول الشهر أو لحد ما ترفع السقف، واللي تستنى أكتر من يومين بتتلغى." : "عند السقف ردود المساعد ورسايل الحملات بتقف."}`;
    if (level && (await notify(title, body, `wa-ceiling:${month}:${ceiling}:${level}`, 32 * 24 * 3600))) sent.push(`whatsapp-ceiling:${level}`);
  }
  if (sent.length) log.warn({ event: "admin_alerts.sent", alerts: sent }, "Admins were alerted");
  return { sent };
}

/** The signed-in admin's latest alerts, newest first. */
export async function listAdminAlerts(admin: { id: number; type: string }, limit = 20) {
  return getDb()
    .select({ id: inAppNotifications.id, title: inAppNotifications.title, body: inAppNotifications.body, isRead: inAppNotifications.isRead, createdAt: inAppNotifications.createdAt })
    .from(inAppNotifications)
    .where(and(eq(inAppNotifications.userId, admin.id), eq(inAppNotifications.userType, admin.type), eq(inAppNotifications.actionUrl, ADMIN_ALERT_URL)))
    .orderBy(desc(inAppNotifications.id))
    .limit(limit);
}

/** Marks the signed-in admin's alerts as read. */
export async function markAdminAlertsRead(admin: { id: number; type: string }): Promise<void> {
  await getDb()
    .update(inAppNotifications)
    .set({ isRead: true })
    .where(and(eq(inAppNotifications.userId, admin.id), eq(inAppNotifications.userType, admin.type), eq(inAppNotifications.actionUrl, ADMIN_ALERT_URL)));
}
