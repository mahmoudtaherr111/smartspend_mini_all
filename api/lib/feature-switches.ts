import { TRPCError } from "@trpc/server";
import { generalCostUsdSince, voiceCostUsdSince } from "./ai-ledger";
import { startOfBusinessDay } from "./app-time";
import { createLogger } from "./log";
import { getSystemSettings } from "./settings-cache";
import { settingDefaults } from "./system-settings-registry";

const log = createLogger("feature-switches");

/** What an admin can stop for everyone without a deployment, each named as the app knows it. */
export const AI_SWITCHES = ["parse", "chat", "speech", "image", "report", "goal", "business"] as const;
export type AiSwitch = (typeof AI_SWITCHES)[number];
/** What a day's ceiling covers: all AI work, the free plan's share of it, or the live calls. */
type CostScope = "all" | "free" | "voice";

/** How long one process trusts its reading of the day's cost: fresh enough to hold ceilings tightly without a query per request. */
const COST_READING_MS = 10_000;

const costReadings = new Map<CostScope, { usd: number; at: number; day: number }>();
const halfWarnedDays = new Map<CostScope, number>();
const cappedDays = new Map<CostScope, number>();

const CEILINGS: Record<CostScope, { read: (since: Date) => Promise<number>; half: string; full: string; setting: string; message: string }> = {
  all: {
    read: (since) => generalCostUsdSince(since),
    half: "تكلفة الذكاء الاصطناعي وصلت نص السقف",
    full: "الذكاء الاصطناعي وقف النهارده",
    setting: "سقف تكلفة الذكاء في اليوم",
    message: "المساعد واخد راحة النهارده. سجّل مصاريفك يدوي، وهيرجع بكره.",
  },
  free: {
    read: (since) => generalCostUsdSince(since, "free"),
    half: "الباقة المجانية وصلت نص نصيبها من تكلفة الذكاء",
    full: "الذكاء الاصطناعي وقف النهارده للباقة المجانية",
    setting: "نصيب الباقة المجانية من سقف الذكاء",
    message: "المساعد واخد راحة النهارده. سجّل مصاريفك يدوي، وهيرجع بكره.",
  },
  voice: {
    read: (since) => voiceCostUsdSince(since),
    half: "مكالمات الصوت وصلت نص السقف اليومي",
    full: "مكالمات الصوت وقفت النهارده",
    setting: "سقف تكلفة المكالمات في اليوم",
    message: "وصلت لحد المكالمات النهارده. تقدر تكمل بالكتابة في الشات، أو تكلمني بكرة.",
  },
};

/** Alerts admins when a daily ceiling is half or fully used, once per scope per Cairo day. */
async function tellAdminsOfCap(scope: CostScope, level: "half" | "cap", day: number, capUsd: number, usd: number): Promise<void> {
  const { notifyAdmins } = await import("../services/admin-alerts");
  const ceiling = CEILINGS[scope];
  await notifyAdmins(
    level === "half" ? ceiling.half : ceiling.full,
    `تكلفة اليوم وصلت ${usd.toFixed(2)} دولار من ${capUsd.toFixed(2)}. تقدر تغيّرها من «${ceiling.setting}» في صفحة التشغيل.`,
    `ai-daily-${level}:${scope}:${day}`,
    24 * 3600,
  );
}

export function aiSwitchKey(name: AiSwitch): string {
  return `ai_off_${name}`;
}

export function aiSwitchesOff(settings: Record<string, string>): AiSwitch[] {
  return AI_SWITCHES.filter((name) => settings[aiSwitchKey(name)] === "true");
}

/** Refuses when an admin stopped [name], in words a person can act on. */
export async function assertAiSwitchOn(name: AiSwitch, settings?: Record<string, string>): Promise<void> {
  const config = settings ?? (await getSystemSettings());
  if (config[aiSwitchKey(name)] === "true") {
    throw new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: "الميزة دي متوقفة مؤقتًا. جرّب تاني بعد شوية.",
    });
  }
}

/**
 * Refuses once the Cairo day's cost of `scope` reached `capUsd` (0 means no ceiling), and tells the admins at half and at
 * the end. A failed reading lets the call through: the per-user budgets still hold.
 */
async function assertCeiling(scope: CostScope, capUsd: number): Promise<void> {
  if (capUsd <= 0) return;
  const now = Date.now();
  const dayStart = startOfBusinessDay(new Date(now));
  const dayMs = dayStart.getTime();
  let reading = costReadings.get(scope);
  try {
    if (!reading || reading.day !== dayMs || now - reading.at > COST_READING_MS) {
      reading = { usd: await CEILINGS[scope].read(dayStart), at: now, day: dayMs };
      costReadings.set(scope, reading);
    }
  } catch (error) {
    log.warn({ err: error, event: "ai.daily_cost_unread", scope }, "Could not read the day's AI cost");
    return;
  }

  const { usd } = reading;
  if (usd < capUsd * 0.5) return;
  const level = usd >= capUsd ? "cap" : "half";
  const told = level === "cap" ? cappedDays : halfWarnedDays;
  if (told.get(scope) !== dayMs) {
    told.set(scope, dayMs);
    if (level === "cap") log.error({ event: "ai.daily_cost_cap_reached", scope, capUsd, usd }, "Daily AI cost cap reached");
    else log.warn({ event: "ai.daily_cost_cap_half", scope, capUsd, usd }, "Daily AI cost reached half of cap");
    void tellAdminsOfCap(scope, level, dayMs, capUsd, usd).catch((err) =>
      log.warn({ err, event: "ai.daily_cost_cap_untold", scope }, "The admins were not told"),
    );
  }
  if (level === "cap") throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: CEILINGS[scope].message });
}

/**
 * The day's AI cost against the console's one ceiling (`ai_daily_cost_cap_usd`), which holds for everybody; a free
 * person's call also against the free plan's share of it, so free use never stops paying people. Calls have their own.
 */
export async function assertDailyAiCost(settings?: Record<string, string>, plan?: string): Promise<void> {
  const config = settings ?? (await getSystemSettings());
  const capUsd = dailyAiCapUsd(config);
  await assertCeiling("all", capUsd);
  if (plan === "free" && freePlanShare(config) < 1) await assertCeiling("free", capUsd * freePlanShare(config));
}

/** Daily USD ceiling across everybody's live voice calls (`voice_daily_global_cost_cap_usd`). 0 means no cap. */
export async function assertDailyVoiceCost(settings?: Record<string, string>): Promise<void> {
  await assertCeiling("voice", dailyVoiceCapUsd(settings ?? (await getSystemSettings())));
}

/** The day's AI ceiling in USD for everybody together. 0 means none. */
export function dailyAiCapUsd(settings: Record<string, string>): number {
  return Number(settings.ai_daily_cost_cap_usd ?? settingDefaults().ai_daily_cost_cap_usd) || 0;
}

/** The part of a day's ceiling the free plan may use, from 0.01 to 1 (`ai_daily_free_share_percent`). */
export function freePlanShare(settings: Record<string, string>): number {
  const fallback = Number(settingDefaults().ai_daily_free_share_percent);
  const percent = Number(settings.ai_daily_free_share_percent || fallback);
  return (Number.isFinite(percent) && percent >= 1 ? Math.min(percent, 100) : fallback) / 100;
}

/** The day's ceiling in USD for everybody's calls. 0 means none. */
export function dailyVoiceCapUsd(settings: Record<string, string>): number {
  return Number(settings.voice_daily_global_cost_cap_usd ?? settingDefaults().voice_daily_global_cost_cap_usd) || 0;
}

/** For tests. */
export function forgetDailyCostReading(): void {
  costReadings.clear();
  halfWarnedDays.clear();
  cappedDays.clear();
}
