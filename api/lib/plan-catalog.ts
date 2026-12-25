/**
 * What each plan includes, read from the same settings the server enforces, in things a person can count.
 *
 * Several limits stand behind each line: a day's count, a month's count, and an allowance kept in tokens or money. The
 * line says the one that is met first, with the last kind turned into recordings, minutes and messages by what one
 * usually costs (api/services/usual-costs.ts). "No limit" is written only where nothing stops the person.
 */
import type { AppLanguage } from "../../contracts/app-language";
import { translateLabel } from "./messages/translate";
import { recordingsFor } from "./recordings-for";
import { settingDefaults } from "./system-settings-registry";
import { voiceEnabledSetting } from "./voice-settings";
import {
  PLAN_FEATURE_LABELS,
  PLAN_IDS,
  isPlanFeatureEnabled,
  planNumber,
  type PlanFeature,
  type PlanId,
} from "../../contracts/plan-features";

/** The settings use 999999 for "no daily limit". */
const NO_LIMIT = 999_999;

export interface PlanCatalogRow {
  key: string;
  label: string;
  /** false: not included. true: included. A string: included, with this amount. */
  value: boolean | string;
}

/** What turns a plan's allowances into numbers a person can count. */
export interface PlanCosts {
  /** Tokens a reading must find free before it starts, per plan, and what a recording usually takes. */
  readingReserve: Record<PlanId, number>;
  recordingTokens: number;
  /** Null while calls cost no money, so the dollar caps end none. */
  callMinuteUsd: number | null;
  chatMessageEgp: number;
}

type Noun = { one: string; two: string; few: string; many: string };
const MINUTES: Noun = { one: "دقيقة واحدة", two: "دقيقتين", few: "دقايق", many: "دقيقة" };
const MESSAGES: Noun = { one: "رسالة واحدة", two: "رسالتين", few: "رسايل", many: "رسالة" };

function counted(value: number, noun?: Noun): string {
  const figure = value.toLocaleString("en-US");
  if (!noun) return figure;
  if (value === 1) return noun.one;
  if (value === 2) return noun.two;
  return `${figure} ${value % 100 >= 3 && value % 100 <= 10 ? noun.few : noun.many}`;
}

/** The smallest of the limits that are set, and whether it is worked out from a usual cost. */
function tightest(limits: Array<{ value: number; about?: boolean } | null>): { value: number; about: boolean } | null {
  let found: { value: number; about: boolean } | null = null;
  for (const limit of limits) {
    if (limit && (!found || limit.value < found.value)) found = { value: Math.max(0, Math.floor(limit.value)), about: limit.about === true };
  }
  return found;
}

/** «10 في اليوم، وحوالي 23 في الشهر»: the month is said only when it is met before the days are. */
function dayAndMonth(day: number, month: { value: number; about: boolean } | null, noun?: Noun): string | false {
  if (month && month.value <= 0) return false;
  const daily = day > 0 && day < NO_LIMIT;
  if (daily && (!month || month.value >= day * 30)) return `${counted(day, noun)} في اليوم`;
  if (!month) return "بدون حد";
  const monthly = counted(month.value, noun);
  if (!daily) return month.about ? `حوالي ${monthly} في الشهر` : `لحد ${monthly} في الشهر`;
  return month.about ? `${counted(day, noun)} في اليوم، وحوالي ${monthly} في الشهر` : `${counted(day, noun)} في اليوم، ولحد ${monthly} في الشهر`;
}

function intSetting(settings: Record<string, string>, key: string): number {
  const parsed = Number.parseInt(String(settings[key] ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** A plan's call minutes: what its limits and its dollar caps both let through, by the month and by the day. */
function callMinutes(settings: Record<string, string>, plan: PlanId, minuteUsd: number | null): string | false {
  const bought = (key: string) => {
    const cap = Number(settings[`${key}_${plan}`]) || 0;
    return minuteUsd !== null && cap > 0 ? { value: cap / minuteUsd, about: true } : null;
  };
  const month = tightest([{ value: intSetting(settings, `voice_call_limit_${plan}`) }, bought("voice_monthly_cost_cap_usd")])!;
  const calls = intSetting(settings, `voice_calls_per_day_${plan}`);
  const day = tightest([
    calls > 0 ? { value: (calls * intSetting(settings, `voice_call_duration_${plan}`)) / 60 } : null,
    bought("voice_daily_cost_cap_usd"),
  ]);
  if (month.value < 1) return false;
  const monthly = counted(month.value, MINUTES);
  if (!day || day.value >= month.value) return month.about ? `حوالي ${monthly} في الشهر` : `${monthly} في الشهر`;
  const daily = day.value < 1 ? "أقل من دقيقة" : counted(day.value, MINUTES);
  return month.about ? `حوالي ${monthly} في الشهر، وبالكتير ${daily} في اليوم` : `${monthly} في الشهر، وبالكتير ${daily} في اليوم`;
}

/** The monthly AI credit next to the free plan's: the setting counts tokens, a unit no reader of this screen knows. */
function creditValue(limit: number, free: number): boolean | string {
  if (limit <= 0) return false;
  if (limit === NO_LIMIT || limit >= NO_LIMIT * 1_000) return "بدون حد";
  const times = free > 0 ? Math.round(limit / free) : 0;
  if (times < 3) return "رصيد شهري";
  return times <= 10 ? `${times} أضعاف المجاني` : `${times} ضعف المجاني`;
}

export function buildPlanCatalogEntry(
  stored: Record<string, string>,
  plan: PlanId,
  costs: PlanCosts,
  language: AppLanguage = "ar",
): PlanCatalogRow[] {
  // The stored values over the registry defaults: the same numbers the server applies.
  const settings: Record<string, string> = { ...settingDefaults(), ...stored };
  const rows: PlanCatalogRow[] = [];

  const parseOn = settings[`${plan}_ai_parse`] !== "false";
  const recordingTokens = intSetting(settings, `recording_monthly_token_limit_${plan}`);
  const monthlyRecordings = intSetting(settings, `recording_monthly_request_limit_${plan}`);
  const recordings = tightest([
    monthlyRecordings > 0 ? { value: monthlyRecordings } : null,
    { value: recordingsFor(recordingTokens, costs.readingReserve[plan], costs.recordingTokens), about: true },
  ])!;
  rows.push({
    key: "daily_entries",
    label: "تسجيل ذكي بالكلام",
    value: parseOn && dayAndMonth(intSetting(settings, `${plan}_daily_limit`), recordings),
  });
  rows.push({
    key: "ai_tokens",
    label: "رصيد الذكاء للإيصالات والأهداف والتقارير",
    value: creditValue(intSetting(settings, `${plan}_token_limit`), intSetting(settings, "free_token_limit")),
  });

  const voiceMinutes = Math.floor(intSetting(settings, `voice_limit_${plan}`) / 60);
  const canRecord = parseOn && recordings.value > 0;
  rows.push({
    key: "voice",
    label: "التسجيل الصوتي",
    value: canRecord && (voiceMinutes > 0 ? `${counted(voiceMinutes, MINUTES)} في الشهر، من ضمن تسجيلاتك` : "من ضمن تسجيلاتك"),
  });

  const chatMoney = planNumber(settings, plan, "agent_monthly_budget_egp");
  const chatOn = settings[`chatbot_enabled_${plan}`] !== "false";
  rows.push({
    key: "chat",
    label: "الشات مع المساعد",
    value: chatOn && dayAndMonth(
      planNumber(settings, plan, "chatbot_daily_limit"),
      chatMoney > 0 ? tightest([{ value: Math.max(1, chatMoney / costs.chatMessageEgp), about: true }]) : null,
      MESSAGES,
    ),
  });

  const callOn = voiceEnabledSetting(settings[`voice_call_enabled_${plan}`]);
  rows.push({ key: "voice_call", label: "مكالمة مع المساعد", value: callOn && callMinutes(settings, plan, costs.callMinuteUsd) });

  const analysisOn = settings[`${plan}_ai_analysis`] !== "false";
  const everyDays = intSetting(settings, `report_limit_${plan}`);
  rows.push({
    key: "monthly_analysis",
    label: "التحليل الشهري بالذكاء الاصطناعي",
    value: analysisOn ? (everyDays > 1 ? `مرة كل ${everyDays} يوم` : true) : false,
  });

  const goals = planNumber(settings, plan, "goals_active_limit");
  rows.push({
    key: "goals",
    label: "الأهداف المالية النشطة",
    value: goals === 0 ? "بدون حد" : `${goals} أهداف`,
  });

  // Recording from bank messages, once the admin has opened it: over a limit, payments are held and recorded on an
  // upgrade (the owner's decision, docs/decisions/0028-capture-intake-from-phones.md).
  if (settings.capture_enabled !== "false") {
    const captured = planNumber(settings, plan, "capture_monthly_limit");
    rows.push({
      key: "bank_messages",
      label: "تسجيل من رسايل البنك",
      value: captured === 0 ? "بدون حد، وأي عملية فاتتك في آخر شهرين بتتسجل أول ما تشترك" : `${captured} عملية في الشهر`,
    });
  }

  for (const feature of Object.keys(PLAN_FEATURE_LABELS) as PlanFeature[]) {
    if (feature === "ads") {
      rows.push({
        key: "no_ads",
        label: "بدون إعلانات",
        value: !isPlanFeatureEnabled(settings, plan, "ads"),
      });
      continue;
    }
    rows.push({
      key: feature,
      label: PLAN_FEATURE_LABELS[feature],
      value: isPlanFeatureEnabled(settings, plan, feature),
    });
  }
  return rows.map((row) => ({
    ...row,
    label: translateLabel(row.label, language),
    value: typeof row.value === "string" ? translateLabel(row.value, language) : row.value,
  }));
}

export function buildPlanCatalog(stored: Record<string, string>, costs: PlanCosts, language: AppLanguage = "ar"): Record<PlanId, PlanCatalogRow[]> {
  return Object.fromEntries(
    PLAN_IDS.map((plan) => [plan, buildPlanCatalogEntry(stored, plan, costs, language)]),
  ) as Record<PlanId, PlanCatalogRow[]>;
}
