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
export type DailyCostPlan = "free" | "pro" | "ultra";
type CostScope = "all" | DailyCostPlan | "voice";

/** How long one process trusts its reading of the day's cost: fresh enough to hold ceilings tightly without a query per request. */
const COST_READING_MS = 10_000;

const costReadings = new Map<CostScope, { usd: number; at: number; day: number }>();
const halfWarnedDays = new Map<CostScope, number>();
const cappedDays = new Map<CostScope, number>();

/** Alerts admins when a daily AI ceiling crosses half or full capacity, once per scope per Cairo day. */
async function tellAdminsOfCap(
  scope: CostScope,
  level: "half" | "cap",
  day: number,
  capUsd: number,
  usd: number,
): Promise<void> {
  const { notifyAdmins } = await import("../services/admin-alerts");
  const settingKey =
    scope === "voice"
      ? "voice_daily_global_cost_cap_usd"
      : scope === "all"
        ? "ai_daily_cost_cap_usd"
        : `ai_daily_cost_cap_usd_${scope}`;
  const isHalf = level === "half";
  const title =
    scope === "voice"
      ? isHalf
        ? "مكالمات الصوت وصلت نص السقف اليومي"
        : "مكالمات الصوت وقفت النهارده"
      : isHalf
        ? `تكلفة الذكاء الاصطناعي (${scope}) وصلت نص السقف`
        : scope === "all"
          ? "الذكاء الاصطناعي وقف النهارده"
          : `الذكاء الاصطناعي لباقة ${scope} وقف النهارده`;
  const body = isHalf
    ? `تكلفة اليوم وصلت ${usd.toFixed(2)} دولار من سقف ${capUsd} دولار (${settingKey}).`
    : `تكلفة اليوم وصلت للسقف (${capUsd} دولار). يقدر يتغير من «${settingKey}» في إعدادات لوحة الإدارة.`;
  const alertKey = scope === "all" && !isHalf ? `ai-daily-cap:${day}` : `${scope === "voice" ? "voice" : "ai"}-daily-${level}:${scope}:${day}`;
  await notifyAdmins(title, body, alertKey, 24 * 3600);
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
 * The ceiling on what AI costs in a Cairo day, per plan when `plan` is passed (so Free traffic never stops Pro/Ultra
 * subscribers) or across all plans otherwise. Alerts admins at 50% and 100%, and stops only that scope at 100%.
 * A failed reading lets the call through: the per-user budgets still hold.
 */
export async function assertDailyAiCost(
  settings?: Record<string, string>,
  plan?: DailyCostPlan,
): Promise<void> {
  const config = settings ?? (await getSystemSettings());
  const capUsd = dailyAiCapUsd(config, plan);
  if (capUsd <= 0) return;

  const scope: CostScope = plan ?? "all";
  const now = Date.now();
  const dayStart = startOfBusinessDay(new Date(now));
  const dayMs = dayStart.getTime();
  let reading = costReadings.get(scope);
  try {
    if (!reading || reading.day !== dayMs || now - reading.at > COST_READING_MS) {
      const usd = plan ? await generalCostUsdSince(dayStart, plan) : await generalCostUsdSince(dayStart);
      reading = { usd, at: now, day: dayMs };
      costReadings.set(scope, reading);
    }
  } catch (error) {
    log.warn({ err: error, event: "ai.daily_cost_unread", scope }, "Could not read the day's AI cost");
    return;
  }

  if (reading.usd >= capUsd * 0.5 && reading.usd < capUsd && halfWarnedDays.get(scope) !== dayMs) {
    halfWarnedDays.set(scope, dayMs);
    log.warn({ event: "ai.daily_cost_cap_half", scope, capUsd, usd: reading.usd }, "Daily AI cost reached half of cap");
    void tellAdminsOfCap(scope, "half", dayMs, capUsd, reading.usd).catch((err) =>
      log.warn({ err, event: "ai.daily_cost_cap_untold" }, "The admins were not told"),
    );
  }

  if (reading.usd >= capUsd) {
    if (cappedDays.get(scope) !== dayMs) {
      cappedDays.set(scope, dayMs);
      log.error({ event: "ai.daily_cost_cap_reached", scope, capUsd, usd: reading.usd }, "Daily AI cost cap reached");
      void tellAdminsOfCap(scope, "cap", dayMs, capUsd, reading.usd).catch((err) =>
        log.warn({ err, event: "ai.daily_cost_cap_untold" }, "The admins were not told"),
      );
    }
    throw new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: "المساعد واخد راحة النهارده. سجّل مصاريفك يدوي، وهيرجع بكره.",
    });
  }
}

/** Global daily USD ceiling across all paid live voice calls (`voice_daily_global_cost_cap_usd`). 0 means no cap. */
export async function assertDailyVoiceCost(settings?: Record<string, string>): Promise<void> {
  const config = settings ?? (await getSystemSettings());
  const capUsd = dailyVoiceCapUsd(config);
  if (capUsd <= 0) return;

  const now = Date.now();
  const dayStart = startOfBusinessDay(new Date(now));
  const dayMs = dayStart.getTime();
  let reading = costReadings.get("voice");
  try {
    if (!reading || reading.day !== dayMs || now - reading.at > COST_READING_MS) {
      const usd = await voiceCostUsdSince(dayStart);
      reading = { usd, at: now, day: dayMs };
      costReadings.set("voice", reading);
    }
  } catch (error) {
    log.warn({ err: error, event: "voice.daily_cost_unread" }, "Could not read the day's voice cost");
    return;
  }

  if (reading.usd >= capUsd * 0.5 && reading.usd < capUsd && halfWarnedDays.get("voice") !== dayMs) {
    halfWarnedDays.set("voice", dayMs);
    log.warn({ event: "voice.daily_cost_cap_half", capUsd, usd: reading.usd }, "Daily voice cost reached half of cap");
    void tellAdminsOfCap("voice", "half", dayMs, capUsd, reading.usd).catch((err) =>
      log.warn({ err, event: "voice.daily_cost_cap_untold" }, "The admins were not told"),
    );
  }

  if (reading.usd >= capUsd) {
    if (cappedDays.get("voice") !== dayMs) {
      cappedDays.set("voice", dayMs);
      log.error({ event: "voice.daily_cost_cap_reached", capUsd, usd: reading.usd }, "Daily voice cost cap reached");
      void tellAdminsOfCap("voice", "cap", dayMs, capUsd, reading.usd).catch((err) =>
        log.warn({ err, event: "voice.daily_cost_cap_untold" }, "The admins were not told"),
      );
    }
    throw new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: "وصلت لحد المكالمات النهارده. تقدر تكمل بالكتابة في الشات، أو تكلمني بكرة.",
    });
  }
}

/** The day's ceiling in USD for a plan or overall. 0 means none. */
export function dailyAiCapUsd(settings: Record<string, string>, plan?: DailyCostPlan): number {
  const defaults = settingDefaults();
  if (plan) {
    const key = `ai_daily_cost_cap_usd_${plan}`;
    return Number(settings[key] ?? defaults[key]) || 0;
  }
  return Number(settings.ai_daily_cost_cap_usd ?? defaults.ai_daily_cost_cap_usd) || 0;
}

/** The day's global voice ceiling in USD. 0 means none. */
export function dailyVoiceCapUsd(settings: Record<string, string>): number {
  const defaults = settingDefaults();
  return Number(settings.voice_daily_global_cost_cap_usd ?? defaults.voice_daily_global_cost_cap_usd) || 0;
}

/** For tests. */
export function forgetDailyCostReading(): void {
  costReadings.clear();
  halfWarnedDays.clear();
  cappedDays.clear();
}
