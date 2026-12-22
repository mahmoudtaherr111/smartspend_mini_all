/**
 * The minute watch over the call lines (decision 0087): samples each project's calls and new input for the admin's
 * screen, tells people who asked when a line is free, and alerts the admins when lines are short or a project is out.
 */
import { asc, avg, count, desc, eq, gt, inArray, lt, and } from "drizzle-orm";
import { voiceCalls, voiceLineWaiters, voiceProjects } from "../../../../db/schema";
import { createLogger } from "../../../lib/log";
import { mapModelName } from "../../../lib/model-mapper";
import { getSystemSettings } from "../../../lib/settings-cache";
import { db } from "../../../queries/connection";
import { getUserNotificationPrefs, sendPushToUser } from "../../../notification-engine";
import { notificationType } from "../../../../contracts/notification-types";
import { notifyAdmins } from "../../admin-alerts";
import { lineStatsSince, peakLine, slotOf, SLOT_MS, summarizeLines } from "./line-stats";
import { freeSeats, projectStatuses } from "./projects";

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

/** Alerts, each at most once in its quiet period: lines too short, and projects out of work. */
export async function alertAdmins(now = Date.now(), notify: typeof notifyAdmins = notifyAdmins): Promise<string[]> {
  const sent: string[] = [];
  const lines = summarizeLines(await lineStatsSince(new Date(slotOf(now).getTime() - SLOT_MS)));
  const asked = lines.started + lines.refusedBusy;
  if (lines.refusedBusy >= REFUSED_MIN && lines.refusedBusy / asked > REFUSED_SHARE) {
    const share = Math.round((lines.refusedBusy / asked) * 100);
    if (await notify("خطوط المكالمات مش مكفية", `${lines.refusedBusy} من ${asked} مكالمة (${share}%) اترفضت في آخر ربع ساعة علشان الخطوط مشغولة. زوّد مشروع أو زوّد السعة من «مشاريع جوجل».`, "voice-lines:busy", 3600))
      sent.push("busy");
  }
  const broken = await db.select({ id: voiceProjects.id, label: voiceProjects.label }).from(voiceProjects).where(and(eq(voiceProjects.isActive, true), gt(voiceProjects.keyErrorAt, new Date(0))));
  for (const project of broken) {
    if (await notify("مشروع مكالمات وقف", `جوجل رفضت مفتاح «${project.label}»، فمابقاش ياخد مكالمات. غيّر المفتاح أو جرّبه من «مشاريع جوجل».`, `voice-key:${project.id}`, 24 * 3600))
      sent.push(`key:${project.id}`);
  }
  return sent;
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
  const told = waiting > 0 ? await tellWaiters((await freeSeats(model, now)).free, new Date(now)) : 0;
  return { told, alerts: await alertAdmins(now) };
}
