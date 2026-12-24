/**
 * What is left of each limit that can refuse the person, for the usage card. Every row counts what the refusal itself
 * counts, so a row at zero and a refusal are the same fact. Tokens and money never leave the server: they are turned
 * into recordings, or into a share of the month.
 */
import { and, eq } from "drizzle-orm";
import { captureUsage } from "../../db/schema";
import { asPlanId, planNumber } from "../../contracts/plan-features";
import { getAiBudget, recordingOutputCap } from "../lib/ai-usage-policy";
import { capturePeriod } from "../lib/capture/intake";
import { getSystemSettings } from "../lib/settings-cache";
import { resolveVoiceLimits } from "../lib/voice-intake-gate";
import { db } from "../queries/connection";
import { agentSpendThisMonth, todayMessageCount } from "./agent/channels/chat";
import type { VoiceEntitlements } from "./entitlements/voice";
import { recordingRoom } from "./recording/admission";
import { ordinaryReadingReserve } from "./recording/read-sentence";
import { getVoiceSecondsThisMonth } from "./recording/voice-seconds";
import { callEntitlements } from "./voice/gateway/start-call";

export type AllowanceKey =
  | "recordings_day"
  | "recordings_month"
  | "voice_month"
  | "chat_day"
  | "chat_month"
  | "calls_day"
  | "call_month"
  | "bank_month";

export interface PlanAllowance {
  key: AllowanceKey;
  unit: "count" | "seconds" | "percent";
  /** Null when the plan sets none. */
  limit: number | null;
  remaining: number | null;
}

type Person = { id: number; type: "oauth" | "local"; plan?: string | null; role?: string | null };

const limited = (key: AllowanceKey, unit: PlanAllowance["unit"], limit: number, used: number): PlanAllowance =>
  limit > 0 ? { key, unit, limit, remaining: Math.max(0, limit - used) } : { key, unit, limit: null, remaining: null };

/** The part of a budget that is left, in percent: zero only when nothing is. */
const share = (limit: number, used: number) => (used >= limit ? 0 : Math.max(1, Math.floor(((limit - used) / limit) * 100)));

function callRows(call: VoiceEntitlements): PlanAllowance[] {
  if (!call.enabled || call.killSwitch) return [];
  const monthOver = call.blockedReason === "month_used" || call.blockedReason === "monthly_cost_cap" || call.blockedReason === "monthly_tokens";
  const dayOver = call.blockedReason === "daily_calls" || call.blockedReason === "daily_cost_cap";
  const rows: PlanAllowance[] = [
    { key: "call_month", unit: "seconds", limit: call.minutesPerMonth * 60, remaining: monthOver ? 0 : call.remainingSecondsThisMonth },
  ];
  if (call.callsPerDay > 0 || dayOver) {
    const limit = call.callsPerDay > 0 ? call.callsPerDay : Math.max(1, call.callsToday);
    rows.push({ key: "calls_day", unit: "count", limit, remaining: dayOver ? 0 : Math.max(0, limit - call.callsToday) });
  }
  return rows;
}

export async function planAllowances(user: Person, now = new Date()): Promise<PlanAllowance[]> {
  const settings = await getSystemSettings();
  const plan = asPlanId(user.plan);
  const person = { id: user.id, type: user.type, plan };
  const chatOn = settings[`chatbot_enabled_${plan}`] !== "false";
  const captureOn = settings.capture_enabled !== "false";

  const [recordings, voiceSeconds, chatToday, chatSpent, general, call, captured] = await Promise.all([
    recordingRoom(person, settings, ordinaryReadingReserve(settings, recordingOutputCap(settings, plan)), now),
    getVoiceSecondsThisMonth(user.id, user.type),
    chatOn ? todayMessageCount(person) : 0,
    chatOn ? agentSpendThisMonth(person) : 0,
    chatOn ? getAiBudget(person, "parse", settings) : null,
    callEntitlements({ ...person, role: user.role }),
    captureOn
      ? db
          .select({ reserved: captureUsage.reserved })
          .from(captureUsage)
          .where(and(eq(captureUsage.userId, user.id), eq(captureUsage.userType, user.type), eq(captureUsage.period, capturePeriod(now))))
      : [],
  ]);

  const rows: PlanAllowance[] = [];
  if (settings[`${plan}_ai_parse`] !== "false") {
    rows.push(
      { key: "recordings_day", unit: "count", ...(recordings.day ?? { limit: null, remaining: null }) },
      { key: "recordings_month", unit: "count", ...recordings.month },
      limited("voice_month", "seconds", resolveVoiceLimits(settings, plan).monthly, voiceSeconds),
    );
  }
  if (general) {
    rows.push(limited("chat_day", "count", planNumber(settings, plan, "chatbot_daily_limit"), chatToday));
    const money = planNumber(settings, plan, "agent_monthly_budget_egp");
    const shares = [
      ...(money > 0 ? [share(money, chatSpent)] : []),
      ...(general.limit > 0 ? [share(general.limit, general.used)] : [0]),
    ];
    rows.push({ key: "chat_month", unit: "percent", limit: 100, remaining: Math.min(...shares) });
  }
  rows.push(...callRows(call.entitlements));
  if (captureOn) rows.push(limited("bank_month", "count", planNumber(settings, plan, "capture_monthly_limit"), captured[0]?.reserved ?? 0));
  return rows;
}
