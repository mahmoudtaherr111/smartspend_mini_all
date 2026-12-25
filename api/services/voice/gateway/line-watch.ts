/**
 * The minute watch over the call lines (decision 0087): samples each project's calls and new input for the admin's
 * screen, tells people who asked when a line is free, and alerts the admins when lines are short, nearly full or out.
 * The alerts are also checked when a call is refused, so they come without the background jobs too (decision 0089). What
 * fails on one project is told at once by ./project-faults.ts.
 */
import { asc, avg, count, desc, eq, gt, inArray, lt, and } from "drizzle-orm";
import { voiceCalls, voiceLineWaiters, voiceProjects } from "../../../../db/schema";
import { VOICE_FAULTS } from "../../../../contracts/voice-faults";
import { createLogger } from "../../../lib/log";
import { mapModelName } from "../../../lib/model-mapper";
import { openProviderKey } from "../../../lib/provider-key-crypto";
import { stateClaim } from "../../../lib/redis-client";
import { getSystemSettings } from "../../../lib/settings-cache";
import { db } from "../../../queries/connection";
import { getUserNotificationPrefs, sendPushToUser } from "../../../notification-engine";
import { notificationType } from "../../../../contracts/notification-types";
import { notifyAdmins } from "../../admin-alerts";
import { lineStatsSince, peakLine, slotOf, SLOT_MS, summarizeLines } from "./line-stats";
import { keyAlert } from "./project-faults";
import { poolHealth, projectStatuses, type PoolHealth } from "./projects";

const log = createLogger("voice-lines");

/** A wish to be told is worth keeping this long; after it the person has moved on. */
export const WAIT_LIST_MS = 2 * 60 * 60_000;
const REFUSED_SHARE = 0.05;
const REFUSED_MIN = 3;

interface UserRef {
  id: number;
  type: string;
}

const voiceModel = async () => mapModelName((await getSystemSettings()).voice_model || "gemini-4-live");

/** About how long until a line is free: a call's usual length shared between the calls on now, 30 seconds to 5 minutes. */
export async function expectedWaitSeconds(inUse: number): Promise<number> {
  const recent = db
    .select({ seconds: voiceCalls.billedSeconds })
    .from(voiceCalls)
    .where(and(eq(voiceCalls.status, "ended"), gt(voiceCalls.billedSeconds, 0)))
    .orderBy(desc(voiceCalls.startedAt))
    .limit(100)
    .as("recent");
  const [row] = await db.select({ seconds: avg(recent.seconds) }).from(recent);
  return waitFrom(Number(row?.seconds ?? 0), inUse);
}

export function waitFrom(averageCallSeconds: number, inUse: number): number {
  return Math.round(Math.min(300, Math.max(30, (averageCallSeconds || 180) / Math.max(1, inUse))));
}

/** The person asks to be told when a line is free; asking again only renews the time. */
export async function joinWaitList(user: UserRef & { plan: string | null | undefined }): Promise<void> {
  const values = { plan: user.plan || "free", createdAt: new Date() };
  await db.insert(voiceLineWaiters).values({ userId: user.id, userType: user.type, ...values }).onDuplicateKeyUpdate({ set: values });
}

/** Off the list: the call started, or the person changed their mind. */
export async function leaveWaitList(user: UserRef): Promise<void> {
  await db.delete(voiceLineWaiters).where(and(eq(voiceLineWaiters.userId, user.id), eq(voiceLineWaiters.userType, user.type)));
}

/**
 * Tells as many waiting people as there are free lines, paid plans first, then who asked first. A line is not held for
 * them, so nobody is told of one that is not there; each is told once.
 */
export async function tellWaiters(free: number, now = new Date()): Promise<number> {
  await db.delete(voiceLineWaiters).where(lt(voiceLineWaiters.createdAt, new Date(now.getTime() - WAIT_LIST_MS)));
  if (free <= 0) return 0;
  const waiting = await db.select().from(voiceLineWaiters).orderBy(asc(voiceLineWaiters.createdAt)).limit(500);
  const paid = (plan: string) => (plan === "pro" || plan === "ultra" ? 0 : 1);
  const chosen = waiting.sort((a, b) => paid(a.plan) - paid(b.plan)).slice(0, free);
  if (chosen.length === 0) return 0;
  // Off the list first: a push that fails is not sent again every minute.
  await db.delete(voiceLineWaiters).where(inArray(voiceLineWaiters.id, chosen.map((w) => w.id)));
  for (const waiter of chosen) {
    try {
      const { lang } = await getUserNotificationPrefs(waiter.userId, waiter.userType);
      const type = "voice_line_free";
      await sendPushToUser(waiter.userId, waiter.userType, {
        type,
        actionUrl: notificationType(type).destination,
        lang,
        title: lang === "en" ? "A call line is free" : "فيه خط فاضي دلوقتي",
        body: lang === "en" ? "You can start your call now." : "تقدر تبدأ مكالمتك دلوقتي.",
      });
    } catch (err) {
      log.warn({ event: "voice.waiter_not_told", err }, "A waiting user was not told");
    }
  }
  return chosen.length;
}

const num = (n: number) => n.toLocaleString("en-US");

/** The lines in one sentence: what runs, on how many projects, and what holds seats back. */
export function healthWords(health: PoolHealth): string {
  const held = [
    health.paused && `${num(health.paused)} واقف مؤقتًا بعد رفض من جوجل`,
    health.tokenFull && `${num(health.tokenFull)} توكنز الدقيقة عليه خلصت`,
    health.troubled && `${num(health.troubled)} فيه عطل وبيتساب للآخر`,
    health.broken && `${num(health.broken)} مفتاحه مش شغال`,
    health.staffOnly && `${num(health.staffOnly)} لفريق العمل بس`,
  ].filter(Boolean);
  return `دلوقتي ${num(health.inUse)} من ${num(health.seats)} مكالمة شغالة على ${num(health.open)} مشروع${held.length ? ` (${held.join("، ")})` : ""}.`;
}

/** Alerts, each at most once in its quiet period: no line at all, lines too short or nearly full, and keys out of work. */
export async function alertAdmins(now = Date.now(), notify: typeof notifyAdmins = notifyAdmins): Promise<string[]> {
  const sent: string[] = [];
  const health = await poolHealth(await voiceModel(), now);
  if (health.state === "down" && health.active > 0) {
    if (await notify("المكالمات واقفة: مفيش مشروع بياخد مكالمات", `${healthWords(health)} أي حد بيبدأ مكالمة بيترفض. افتح «مشاريع جوجل» وشوف الأعطال.`, "voice-lines:down", 3600)) sent.push("down");
  } else if (health.active > 0 && (health.state === "full" || health.state === "tight")) {
    const title = health.state === "full" ? "خطوط المكالمات اتملت" : "خطوط المكالمات قربت تتملي";
    if (await notify(title, `${healthWords(health)} لو الضغط ده هيفضل، ضيف مشروع جديد من «مشاريع جوجل».`, `voice-lines:${health.state}`, 3600)) sent.push(health.state);
  }
  const lines = summarizeLines(await lineStatsSince(new Date(slotOf(now).getTime() - SLOT_MS)));
  const asked = lines.started + lines.refusedBusy;
  // With no line at all, the alert above says it.
  if (health.state !== "down" && lines.refusedBusy >= REFUSED_MIN && lines.refusedBusy / asked > REFUSED_SHARE) {
    const share = Math.round((lines.refusedBusy / asked) * 100);
    if (await notify("خطوط المكالمات مش مكفية", `${lines.refusedBusy} من ${asked} مكالمة (${share}%) اترفضت في آخر نص ساعة علشان الخطوط مشغولة. ${healthWords(health)} ضيف مشروع جديد من «مشاريع جوجل».`, "voice-lines:busy", 3600))
      sent.push("busy");
  }
  // A reminder, once a day, for as long as a key is out: the refusal itself was told when it happened.
  const active = await db.select().from(voiceProjects).where(eq(voiceProjects.isActive, true));
  for (const project of active) {
    const code = !openProviderKey(project.apiKeyEncrypted).key ? "key_unreadable" : project.keyErrorAt ? "key" : null;
    if (!code) continue;
    const words = VOICE_FAULTS[code];
    if (await notify(`«${project.label}»: ${words.title}`, `${words.meaning} ${words.action}`, keyAlert(`p${project.id}`), 24 * 3600)) sent.push(`key:${project.id}`);
  }
  return sent;
}

/** A call was refused for lack of a line: checks the alerts now, at most twice a minute across servers. */
export async function alertOnRefusal(): Promise<void> {
  if (await stateClaim("voice:lines:alert-check", 30)) await alertAdmins();
}

/** One pass, every minute. */
export async function watchLines(now = Date.now()): Promise<{ told: number; alerts: string[] }> {
  const [{ waiting }] = await db.select({ waiting: count() }).from(voiceLineWaiters);
  const model = await voiceModel();
  const statuses = await projectStatuses(model, now);
  const inUse = statuses.reduce((n, s) => n + s.inUse, 0);
  await Promise.all([
    peakLine("peak_calls", "all", inUse, now),
    ...statuses.flatMap((s) => [
      peakLine("peak_calls", s.id, s.inUse, now),
      peakLine("peak_input", s.id, s.inputLastMinute, now),
      s.inUse > 0 ? peakLine("peak_input_per_call", s.id, s.inputLastMinute / s.inUse, now) : Promise.resolve(),
    ]),
  ]);
  const told = waiting > 0 ? await tellWaiters((await poolHealth(model, now)).free, new Date(now)) : 0;
  return { told, alerts: await alertAdmins(now) };
}
