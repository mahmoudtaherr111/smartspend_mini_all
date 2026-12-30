import { TRPCError } from "@trpc/server";
import { westernDigits } from "../../contracts/arabic-text";
import { generalCostUsdSince, voiceCostUsdSince } from "./ai-ledger";
import { startOfBusinessDay } from "./app-time";
import { createLogger } from "./log";
import { getSystemSettings } from "./settings-cache";
import { settingDefaults } from "./system-settings-registry";

const log = createLogger("feature-switches");

/** What an admin can stop for everyone without a deployment, each named as the app knows it. */
export const AI_SWITCHES = ["parse", "chat", "speech", "image", "report", "goal", "business"] as const;
export type AiSwitch = (typeof AI_SWITCHES)[number];
/** What a day's ceiling covers: all AI work, the free plan's share of it, the live calls, or reading bank messages and the
 * free plan's share of that. */
type CostScope = "all" | "free" | "voice" | "capture" | "capture_free";
type Level = "half" | "high" | "cap";

/** How long one process trusts its reading of the day's cost: fresh enough to hold ceilings tightly without a query per request. */
const COST_READING_MS = 10_000;
/** A finished call's ledger row is written by then, so a later reading of the day's cost has it. */
const LEDGER_WRITE_MS = 2_000;

interface CostReading { usd: number; at: number; day: number }
const costReadings = new Map<CostScope, CostReading>();
const toldLevels = new Map<string, number>();

/** Paid calls this process has under way, or just finished: money the last reading of the ledger does not hold yet. */
interface CostHold { usd: number; free: boolean; day: number; endedAt: number | null }
const costHolds = new Set<CostHold>();

const CEILINGS: Record<CostScope, { read?: (since: Date) => Promise<number>; what: string; full: string; setting: string; page: string; message: string }> = {
  all: {
    read: (since) => generalCostUsdSince(since),
    what: "تكلفة الذكاء الاصطناعي",
    full: "الذكاء الاصطناعي وقف النهارده",
    setting: "سقف تكلفة الذكاء في اليوم",
    page: "التشغيل",
    message: "المساعد واخد راحة النهارده. سجّل مصاريفك يدوي، وهيرجع بكره.",
  },
  free: {
    read: (since) => generalCostUsdSince(since, "free"),
    what: "تكلفة ذكاء الباقة المجانية",
    full: "الذكاء الاصطناعي وقف النهارده للباقة المجانية",
    setting: "نصيب الباقة المجانية من السقف",
    page: "التشغيل",
    message: "المساعد واخد راحة النهارده. سجّل مصاريفك يدوي، وهيرجع بكره.",
  },
  voice: {
    read: (since) => voiceCostUsdSince(since),
    what: "تكلفة مكالمات الصوت",
    full: "مكالمات الصوت وقفت النهارده",
    setting: "سقف تكلفة المكالمات في اليوم",
    page: "التشغيل",
    message: "وصلت لحد المكالمات النهارده. تقدر تكمل بالكتابة في الشات، أو تكلمني بكرة.",
  },
  // Its cost is counted by its own reservations (api/lib/capture/admission.ts), which tell `warnOfDailyCost` the day's sum.
  capture: {
    what: "تكلفة قراية رسايل البنك",
    full: "قراية رسايل البنك وقفت النهارده",
    setting: "سقف تكلفة القراية في اليوم",
    page: "رسايل البنك",
    message: "",
  },
  capture_free: {
    what: "تكلفة قراية رسايل البنك للباقة المجانية",
    full: "قراية رسايل البنك وقفت النهارده للباقة المجانية",
    setting: "نصيب الباقة المجانية من السقف",
    page: "التشغيل",
    message: "",
  },
};

const LEVEL_WORDS: Record<Exclude<Level, "cap">, string> = { half: "وصلت نص السقف", high: "وصلت 80% من السقف" };

/** Tells the admins once a Cairo day that a ceiling is half used, 80% used or reached, and what the day needs at this pace. */
export function warnOfDailyCost(scope: CostScope, capUsd: number, usd: number, now = new Date()): void {
  if (capUsd <= 0 || usd < capUsd * 0.5) return;
  const level: Level = usd >= capUsd ? "cap" : usd >= capUsd * 0.8 ? "high" : "half";
  const day = startOfBusinessDay(now).getTime();
  const told = `${scope}:${level}`;
  if (toldLevels.get(told) === day) return;
  toldLevels.set(told, day);
  if (level === "cap") log.error({ event: "ai.daily_cost_cap_reached", scope, capUsd, usd }, "Daily AI cost cap reached");
  else log.warn({ event: `ai.daily_cost_cap_${level}`, scope, capUsd, usd }, "The daily AI cost is near its cap");
  const ceiling = CEILINGS[scope];
  const passed = Math.max((now.getTime() - day) / 86_400_000, 1 / 24);
  void import("../services/admin-alerts")
    .then(({ notifyAdmins }) =>
      notifyAdmins(
        level === "cap" ? ceiling.full : `${ceiling.what} ${LEVEL_WORDS[level]}`,
        `تكلفة اليوم وصلت ${usd.toFixed(2)} دولار من ${capUsd.toFixed(2)}. بالمعدل ده اليوم محتاج حوالي ${Math.ceil(usd / passed)} دولار. تقدر تغيّرها من «${ceiling.setting}» في صفحة «${ceiling.page}».`,
        `ai-daily-${level}:${scope}:${day}`,
        24 * 3600,
      ),
    )
    .catch((err) => log.warn({ err, event: "ai.daily_cost_cap_untold", scope }, "The admins were not told"));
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

/** The day's cost of `scope` as the ledger had it a moment ago; null when it cannot be read. */
async function costReading(scope: CostScope): Promise<CostReading | null> {
  const now = Date.now();
  const dayStart = startOfBusinessDay(new Date(now));
  const day = dayStart.getTime();
  const kept = costReadings.get(scope);
  if (kept && kept.day === day && now - kept.at <= COST_READING_MS) return kept;
  try {
    const reading = { usd: await CEILINGS[scope].read!(dayStart), at: now, day };
    costReadings.set(scope, reading);
    return reading;
  } catch (error) {
    log.warn({ err: error, event: "ai.daily_cost_unread", scope }, "Could not read the day's AI cost");
    return null;
  }
}

/** What the calls under way will add to a reading of `scope`. */
function heldUsd(scope: CostScope, reading: CostReading): number {
  if (scope !== "all" && scope !== "free") return 0;
  let usd = 0;
  for (const hold of costHolds) {
    if (hold.day !== reading.day || (hold.endedAt !== null && reading.at > hold.endedAt + LEDGER_WRITE_MS)) {
      if (hold.endedAt !== null) costHolds.delete(hold);
      continue;
    }
    if (scope === "all" || hold.free) usd += hold.usd;
  }
  return usd;
}

/**
 * Refuses once the Cairo day's cost of `scope` reached `capUsd` (0 means no ceiling), or would pass it by `nextUsd`. A
 * failed reading lets the call through: the per-user budgets still hold.
 */
function holdToCeiling(scope: CostScope, capUsd: number, reading: CostReading | null, nextUsd = 0): void {
  if (capUsd <= 0 || !reading) return;
  const usd = reading.usd + heldUsd(scope, reading);
  warnOfDailyCost(scope, capUsd, usd);
  if (usd >= capUsd || usd + nextUsd > capUsd) {
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: CEILINGS[scope].message });
  }
}

/** The ceilings a person's call is held to: everybody's, and on the free plan its share of it. */
function ceilingsFor(config: Record<string, string>, plan?: string): Array<[CostScope, number]> {
  const capUsd = dailyAiCapUsd(config);
  const share = freePlanShare(config);
  if (capUsd <= 0) return [];
  return plan === "free" && share < 1 ? [["all", capUsd], ["free", capUsd * share]] : [["all", capUsd]];
}

/**
 * The day's AI cost against the console's one ceiling (`ai_daily_cost_cap_usd`), which holds for everybody; a free
 * person's call also against the free plan's share of it, so free use never stops paying people. Calls have their own.
 */
export async function assertDailyAiCost(settings?: Record<string, string>, plan?: string): Promise<void> {
  const config = settings ?? (await getSystemSettings());
  for (const [scope, capUsd] of ceilingsFor(config, plan)) holdToCeiling(scope, capUsd, await costReading(scope));
}

/**
 * Takes what a paid call may cost out of the day's ceilings before it is made, so calls sent together cannot pass them
 * together; refuses when there is no room. The returned function gives back what was not spent, once.
 */
export async function reserveDailyAiCost(settings: Record<string, string>, plan: string, usd: number): Promise<(spentUsd: number) => void> {
  const ceilings = ceilingsFor(settings, plan);
  const readings = await Promise.all(ceilings.map(([scope]) => costReading(scope)));
  // Nothing is awaited from here to the hold: the next call sees it.
  ceilings.forEach(([scope, capUsd], i) => holdToCeiling(scope, capUsd, readings[i], usd));
  const hold: CostHold = { usd, free: plan === "free", day: startOfBusinessDay(new Date()).getTime(), endedAt: null };
  costHolds.add(hold);
  return (spentUsd) => {
    if (hold.endedAt !== null) return;
    hold.usd = spentUsd;
    hold.endedAt = Date.now();
  };
}

/** Daily USD ceiling across everybody's live voice calls (`voice_daily_global_cost_cap_usd`). 0 means no cap. */
export async function assertDailyVoiceCost(settings?: Record<string, string>): Promise<void> {
  const capUsd = dailyVoiceCapUsd(settings ?? (await getSystemSettings()));
  if (capUsd > 0) holdToCeiling("voice", capUsd, await costReading("voice"));
}

/** Parses a USD cap setting, failing closed to its default when empty or unreadable. Only an explicit 0 means no cap. */
function parseCapUsd(raw: string | undefined, fallbackRaw: string): number {
  const fallback = Number(fallbackRaw) || 0;
  if (raw === undefined) return fallback;
  const normalized = westernDigits(String(raw)).trim();
  if (!normalized || !/^\d+(\.\d+)?$/.test(normalized)) return fallback;
  const num = Number(normalized);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

/** The day's AI ceiling in USD for everybody together. 0 means none; unreadable values fall back to the default. */
export function dailyAiCapUsd(settings: Record<string, string>): number {
  return parseCapUsd(settings.ai_daily_cost_cap_usd, settingDefaults().ai_daily_cost_cap_usd);
}

/** The part of a day's ceiling the free plan may use, from 0.01 to 1 (`ai_daily_free_share_percent`). */
export function freePlanShare(settings: Record<string, string>): number {
  const fallback = Number(settingDefaults().ai_daily_free_share_percent);
  const normalized = westernDigits(String(settings.ai_daily_free_share_percent ?? "")).trim();
  const percent = /^\d+(\.\d+)?$/.test(normalized) ? Number(normalized) : fallback;
  return (Number.isFinite(percent) && percent >= 1 ? Math.min(percent, 100) : fallback) / 100;
}

/** The day's ceiling in USD for everybody's calls. 0 means none; unreadable values fall back to the default. */
export function dailyVoiceCapUsd(settings: Record<string, string>): number {
  return parseCapUsd(settings.voice_daily_global_cost_cap_usd, settingDefaults().voice_daily_global_cost_cap_usd);
}

/** For tests. */
export function forgetDailyCostReading(): void {
  costReadings.clear();
  toldLevels.clear();
  costHolds.clear();
}
