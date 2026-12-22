/**
 * What a user may do with the live voice call, in one typed object — the only place the call reads plan limits.
 *
 * Every limit is the admin's (system settings per plan, `api/lib/system-settings-registry.ts`), and the admin can give
 * one user an exception (`voice_user_overrides`). Usage is counted in the Cairo business month and day from
 * `voice_calls` (plus any `voice_usage` rows the retired first call wrote), never from the seconds spent dictating.
 * The kill switch stops every call.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { voiceCalls, voiceUsage, voiceUserOverrides } from "../../../db/schema";
import { businessDateKey, startOfBusinessDay } from "../../lib/app-time";
import { getSystemSettings } from "../../lib/settings-cache";
import { settingDefaults } from "../../lib/system-settings-registry";
import { voiceEnabledSetting } from "../../lib/voice-settings";
import { db } from "../../queries/connection";
import { readPersonaSettings, type PersonaSettings } from "../personas/choice";

export type VoicePlan = "free" | "pro" | "ultra";
/** The live session's thinking level (fixed for a session on gemini-4-live). */
export type ThinkingLevel = "minimal" | "low" | "medium" | "high";
/** How deep the analyst may go on one question; `off` means no deep analysis on this plan. */
export type AnalysisLevel = "off" | "low" | "medium" | "high";

export interface VoiceEntitlementUser {
  id: number;
  type: "oauth" | "local";
  plan: string | null | undefined;
  role: string | null | undefined;
}

export interface VoiceUsage {
  usedSecondsThisMonth: number;
  spentTodayUsd: number;
  spentMonthUsd: number;
  tokensThisMonth: number;
  callsToday: number;
}

/** The admin's exception for one user; null fields follow the plan. */
export interface VoiceOverride {
  enabled: boolean | null;
  extraMinutesMonth: number;
  maxCallSeconds: number | null;
  callsPerDay: number | null;
  dailyCostCapUsd: number | null;
  monthlyCostCapUsd: number | null;
  monthlyTokenCap: number | null;
  note: string | null;
}

export type VoiceBlockedReason =
  | "disabled"
  | "kill_switch"
  | "month_used"
  | "daily_calls"
  | "daily_cost_cap"
  | "monthly_cost_cap"
  | "monthly_tokens";

export interface VoiceEntitlements {
  plan: VoicePlan;
  month: string;
  /** The plan (or the user's override) may use the live call at all. */
  enabled: boolean;
  killSwitch: boolean;
  minutesPerMonth: number;
  maxCallSeconds: number;
  callsPerDay: number;
  callsToday: number;
  usedSecondsThisMonth: number;
  remainingSecondsThisMonth: number;
  /** How long the next call may last: the smaller of the per-call limit and what the month has left. */
  allowedCallSeconds: number;
  model: string;
  /** The live session's thinking level. */
  thinkingLevel: ThinkingLevel;
  languageCode: string;
  /** Voice ids the app may offer, the first is the default. */
  /** The assistants the admin has on, the voice each speaks with and whether the call may laugh (decision 0085). */
  personas: PersonaSettings;
  /** The voices of those assistants, for app builds that still choose a voice. */
  voices: string[];
  vocabulary: string[];
  silenceMs: number;
  /** Deep analysis for this plan: the highest level and how many a call may run. */
  analysis: { maxLevel: AnalysisLevel; perCall: number };
  searchesPerDay: number;
  dailyCostCapUsd: number;
  spentTodayUsd: number;
  monthlyCostCapUsd: number;
  spentMonthUsd: number;
  monthlyTokenCap: number;
  tokensThisMonth: number;
  /** Provider money this user may still spend in a call before a cap is reached; null when no cap applies. */
  costBudgetUsd: number | null;
  override: VoiceOverride | null;
  /** Why the user cannot start a call now, or null when they can. */
  blockedReason: VoiceBlockedReason | null;
}

function plan(value: string | null | undefined): VoicePlan {
  return value === "pro" || value === "ultra" ? value : "free";
}

function nonNegativeInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function nonNegativeNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function sessionLevel(value: string | undefined): ThinkingLevel {
  return value === "low" || value === "medium" || value === "high" ? value : "minimal";
}

function analysisLevel(value: string | undefined): AnalysisLevel {
  return value === "off" || value === "low" || value === "high" ? value : "medium";
}

function list(value: string | undefined): string[] {
  return String(value ?? "")
    .split(/[\n,،]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export { voiceEnabledSetting };

/** The pure rule: settings, override and usage in, entitlements out. */
export function resolveVoiceEntitlements(
  user: VoiceEntitlementUser,
  settings: Record<string, string>,
  usage: VoiceUsage,
  month: string,
  override: VoiceOverride | null = null,
  // Calls on free Google projects cost nothing: minutes limit them, not the dollar caps (decision 0087).
  options: { costCaps?: boolean } = {},
): VoiceEntitlements {
  const costCaps = options.costCaps !== false;
  const merged = { ...settingDefaults(), ...settings };
  const p = plan(user.plan);
  const enabled = override?.enabled ?? voiceEnabledSetting(merged[`voice_call_enabled_${p}`]);
  const killSwitch = merged.voice_kill_switch === "true";

  const minutesPerMonth = nonNegativeInt(merged[`voice_call_limit_${p}`], 0) + Math.max(0, override?.extraMinutesMonth ?? 0);
  const maxCallSeconds = override?.maxCallSeconds ?? nonNegativeInt(merged[`voice_call_duration_${p}`], 180);
  const callsPerDay = override?.callsPerDay ?? nonNegativeInt(merged[`voice_calls_per_day_${p}`], 0);
  const used = Math.max(0, Math.round(usage.usedSecondsThisMonth));
  const remaining = Math.max(0, minutesPerMonth * 60 - used);
  const dailyCostCapUsd = override?.dailyCostCapUsd ?? nonNegativeNumber(merged[`voice_daily_cost_cap_usd_${p}`], 0);
  const monthlyCostCapUsd = override?.monthlyCostCapUsd ?? nonNegativeNumber(merged[`voice_monthly_cost_cap_usd_${p}`], 0);
  const monthlyTokenCap = override?.monthlyTokenCap ?? nonNegativeInt(merged[`voice_monthly_token_cap_${p}`], 0);
  const model = (merged[`voice_model_${p}`] || merged.voice_model || "gemini-4-live").trim();
  const personas = readPersonaSettings(merged);
  const voices = personas.enabled.map((id) => personas.voices[id]);

  // What is left under each money cap; the smallest is the call's budget.
  const budgets = [
    dailyCostCapUsd > 0 ? dailyCostCapUsd - usage.spentTodayUsd : null,
    monthlyCostCapUsd > 0 ? monthlyCostCapUsd - usage.spentMonthUsd : null,
  ].filter((value): value is number => value !== null);
  const costBudgetUsd = costCaps && budgets.length ? Math.max(0, Math.min(...budgets)) : null;

  let blockedReason: VoiceBlockedReason | null = null;
  if (!enabled) blockedReason = "disabled";
  else if (killSwitch) blockedReason = "kill_switch";
  else if (remaining <= 0 || maxCallSeconds <= 0) blockedReason = "month_used";
  else if (callsPerDay > 0 && usage.callsToday >= callsPerDay) blockedReason = "daily_calls";
  else if (costCaps && dailyCostCapUsd > 0 && usage.spentTodayUsd >= dailyCostCapUsd) blockedReason = "daily_cost_cap";
  else if (costCaps && monthlyCostCapUsd > 0 && usage.spentMonthUsd >= monthlyCostCapUsd) blockedReason = "monthly_cost_cap";
  else if (monthlyTokenCap > 0 && usage.tokensThisMonth >= monthlyTokenCap) blockedReason = "monthly_tokens";

  return {
    plan: p,
    month,
    enabled,
    killSwitch,
    minutesPerMonth,
    maxCallSeconds,
    callsPerDay,
    callsToday: usage.callsToday,
    usedSecondsThisMonth: used,
    remainingSecondsThisMonth: remaining,
    allowedCallSeconds: Math.min(maxCallSeconds, remaining),
    model,
    thinkingLevel: sessionLevel(merged.voice_session_thinking),
    languageCode: (merged.voice_language_code || "ar-EG").trim(),
    personas,
    voices,
    vocabulary: list(merged.voice_vocabulary).slice(0, 1_000),
    silenceMs: Math.min(2_000, Math.max(300, nonNegativeInt(merged.voice_silence_ms, 700))),
    analysis: {
      maxLevel: analysisLevel(merged[`voice_analysis_max_level_${p}`]),
      perCall: nonNegativeInt(merged[`voice_analyses_per_call_${p}`], 3),
    },
    searchesPerDay: nonNegativeInt(merged[`voice_searches_per_day_${p}`], 5),
    dailyCostCapUsd,
    spentTodayUsd: usage.spentTodayUsd,
    monthlyCostCapUsd,
    spentMonthUsd: usage.spentMonthUsd,
    monthlyTokenCap,
    tokensThisMonth: usage.tokensThisMonth,
    costBudgetUsd,
    override,
    blockedReason,
  };
}

/** The Cairo business month, "YYYY-MM". */
export function voiceMonth(at = new Date()): string {
  return businessDateKey(at).slice(0, 7);
}

/** Every token of a call's usage (`voice_calls.tokens`): input and output by modality, plus thinking. */
export function totalTokens(tokens: unknown): number {
  const usage = (tokens ?? {}) as { input?: Record<string, number>; output?: Record<string, number>; thoughts?: number };
  const side = (value: Record<string, number> | undefined) =>
    Object.values(value ?? {}).reduce((sum, n) => sum + (Number(n) || 0), 0);
  return side(usage.input) + side(usage.output) + (Number(usage.thoughts) || 0);
}

async function loadVoiceUsage(user: VoiceEntitlementUser, month: string, now: Date): Promise<VoiceUsage> {
  const mine = and(eq(voiceCalls.userId, user.id), eq(voiceCalls.userType, user.type));
  const [monthRows, legacy, today] = await Promise.all([
    db
      .select({ seconds: voiceCalls.billedSeconds, cost: voiceCalls.costUsd, tokens: voiceCalls.tokens })
      .from(voiceCalls)
      .where(and(mine, eq(voiceCalls.month, month))),
    // The retired first call wrote here; dictation rows are not counted.
    db
      .select({ seconds: sql<string>`coalesce(sum(${voiceUsage.durationSeconds}), 0)` })
      .from(voiceUsage)
      .where(
        and(
          eq(voiceUsage.userId, user.id),
          eq(voiceUsage.userType, user.type),
          eq(voiceUsage.month, month),
          eq(voiceUsage.source, "gemini_voice_call"),
        ),
      ),
    db
      .select({ usd: sql<string>`coalesce(sum(${voiceCalls.costUsd}), 0)`, calls: sql<string>`count(*)` })
      .from(voiceCalls)
      .where(and(mine, gte(voiceCalls.startedAt, startOfBusinessDay(now)))),
  ]);
  let seconds = 0;
  let spentMonth = 0;
  let tokens = 0;
  for (const row of monthRows) {
    seconds += Number(row.seconds ?? 0);
    spentMonth += Number(row.cost ?? 0);
    tokens += totalTokens(row.tokens);
  }
  return {
    usedSecondsThisMonth: seconds + Number(legacy[0]?.seconds ?? 0),
    spentTodayUsd: Number(today[0]?.usd ?? 0),
    spentMonthUsd: spentMonth,
    tokensThisMonth: tokens,
    callsToday: Number(today[0]?.calls ?? 0),
  };
}

export async function loadVoiceOverride(user: Pick<VoiceEntitlementUser, "id" | "type">): Promise<VoiceOverride | null> {
  const [row] = await db
    .select()
    .from(voiceUserOverrides)
    .where(and(eq(voiceUserOverrides.userId, user.id), eq(voiceUserOverrides.userType, user.type)))
    .limit(1);
  if (!row) return null;
  const money = (value: string | null) => (value === null ? null : Number(value));
  return {
    enabled: row.enabled ?? null,
    extraMinutesMonth: row.extraMinutesMonth ?? 0,
    maxCallSeconds: row.maxCallSeconds ?? null,
    callsPerDay: row.callsPerDay ?? null,
    dailyCostCapUsd: money(row.dailyCostCapUsd),
    monthlyCostCapUsd: money(row.monthlyCostCapUsd),
    monthlyTokenCap: row.monthlyTokenCap ?? null,
    note: row.note ?? null,
  };
}

export async function getVoiceEntitlements(
  user: VoiceEntitlementUser,
  now = new Date(),
  options: { costCaps?: boolean } = {},
): Promise<VoiceEntitlements> {
  const month = voiceMonth(now);
  const [settings, usage, override] = await Promise.all([
    getSystemSettings(),
    loadVoiceUsage(user, month, now),
    loadVoiceOverride(user),
  ]);
  return resolveVoiceEntitlements(user, settings, usage, month, override, options);
}
