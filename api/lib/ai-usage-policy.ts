import { TRPCError } from "@trpc/server";
import { and, eq, gt, gte, notInArray, sql } from "drizzle-orm";
import { db } from "../queries/connection";
import { businessDateKey, businessDayRange } from "./app-time";
import { assertAiSwitchOn, assertDailyAiCost } from "./feature-switches";
import {
  aiTokenLedgers,
  classificationLogs,
  localUsers,
  systemSettings,
  userAnalytics,
  users,
} from "../../db/schema";

export type PlanId = "free" | "pro" | "ultra";
export type UserType = "oauth" | "local";
export type AiUsageChannel =
  | "parse"
  | "speech"
  | "report"
  | "image"
  | "sms"
  | "goal"
  | "business";

export interface AiUsageUser {
  id: number;
  type: UserType;
  plan?: string;
}

export interface AiBudget {
  limit: number;
  used: number;
  remaining: number;
  plan: PlanId;
  perRequestMax: number;
}

interface AiBudgetOptions {
  /** The shared quality limits for typed sentences and voice transcripts. */
  recordingQuality?: boolean;
  recordingBudget?: { limit: number; used: number };
}

/** A recording is held to its plan's seconds by its measured length (api/lib/voice-intake-gate.ts), not by a token figure. */
const MEASURED_SPEECH = Number.POSITIVE_INFINITY;

/** Hard per-request token ceiling — prevents 10k+ spikes regardless of admin settings */
const HARD_REQUEST_TOKEN_CAP: Record<PlanId, Record<AiUsageChannel, number>> = {
  free: {
    parse: 1_500,
    speech: MEASURED_SPEECH,
    report: 2_000,
    // Receipts stay off for free through feature_receipts_free and image_max_tokens_free
    // (0 by default); this ceiling only lets an admin who turns them on be obeyed.
    image: 4_000,
    sms: 800,
    goal: 500,
    business: 2_048,
  },
  pro: {
    parse: 6_000,
    speech: MEASURED_SPEECH,
    report: 8_000,
    image: 4_000,
    sms: 1_500,
    goal: 3_500,
    business: 3_000,
  },
  ultra: {
    parse: 8_000,
    speech: MEASURED_SPEECH,
    report: 10_000,
    image: 5_000,
    sms: 2_000,
    goal: 5_000,
    business: 4_000,
  },
};

// Max AI channel events per user per minute (abuse guard): the admin's
// burst_limit_per_minute_<plan>, defaults 20 / 60 / 100 in contracts/plan-features.ts.

export function asPlan(plan: string | undefined): PlanId {
  return plan === "pro" || plan === "ultra" ? plan : "free";
}

/** Free and Pro use the same recording quality tier. Usage still belongs to the actual plan. */
export function recordingQualityTier(plan: string | null | undefined): "pro" | "ultra" {
  return plan === "ultra" ? "ultra" : "pro";
}

export function parseSafeInt(
  value: string | undefined,
  fallback: number,
): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

import { getSystemSettings } from "./settings-cache";
import { planNumber } from "../../contracts/plan-features";

export async function loadSystemConfig(): Promise<Record<string, string>> {
  return await getSystemSettings();
}

export function estimateTokensFromText(text: string): number {
  const compact = String(text || "").trim();
  if (!compact) return 0;
  // Arabic text uses ~1.5 chars per token (vs English ~4 chars per token)
  // due to multibyte Unicode encoding in LLM tokenizers.
  const arabicCharCount = (compact.match(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g) || []).length;
  const nonArabicCharCount = compact.length - arabicCharCount;
  const arabicTokens = Math.ceil(arabicCharCount * 0.65);
  const nonArabicTokens = Math.ceil(nonArabicCharCount / 4);
  return arabicTokens + nonArabicTokens + Math.ceil(compact.split(/\s+/).length * 0.35);
}

export function userLimitKey(user: Pick<AiUsageUser, "id" | "type">): string {
  return `user_token_limit_${user.type}_${user.id}`;
}

/** Personal monthly token override for smart recording only (kept separate from the general AI budget). */
export function userRecordingLimitKey(user: Pick<AiUsageUser, "id" | "type">): string {
  return `user_recording_token_limit_${user.type}_${user.id}`;
}

/**
 * Ledger channels with an allowance of their own, never counted against the plan's general monthly budget:
 * recordings (`parse`, and `speech` for a voice note) have the monthly recording allowance
 * (`api/services/recording/admission.ts`), bank messages (`capture`, `sms`) the capture caps, and the live call
 * (`voice` and every `voice_*` channel) its voice entitlements. The assistant (`chat`, `whatsapp` and the channels
 * its tools and memory bill under) has its messages a day and its pounds a month
 * (`api/services/agent/channels/chat.ts`).
 */
export const OWN_ALLOWANCE_CHANNELS = ["parse", "speech", "capture", "sms", "voice", "chat", "whatsapp"] as const;
const OWN_ALLOWANCE_FAMILIES = ["voice", "chat", "whatsapp"] as const;

/** The setting an admin's reset writes: `<Cairo month>:<last ledger id>`; only later rows of that month count. */
export function generalUsageResetKey(user: Pick<AiUsageUser, "id" | "type">): string {
  return `user_token_reset_${user.type}_${user.id}`;
}

/**
 * The setting an admin's reset writes for smart recording:
 * `<Cairo month>:<Cairo day>:<requests>:<chargedTokens>:<dailyRequests>`.
 * Only usage beyond that baseline counts for the rest of the month (and day for the daily floor).
 */
export function recordingUsageResetKey(user: Pick<AiUsageUser, "id" | "type">): string {
  return `user_recording_reset_${user.type}_${user.id}`;
}

export function formatRecordingUsageReset(
  month: string,
  day: string,
  usage: { requests: number; chargedTokens: number; daily: number },
): string {
  const safe = (value: number) => Math.max(0, Math.floor(Number.isFinite(value) ? value : 0));
  return `${month}:${day}:${safe(usage.requests)}:${safe(usage.chargedTokens)}:${safe(usage.daily)}`;
}

export function parseRecordingUsageReset(
  value: string | undefined,
  month: string,
  day: string,
): { requests: number; chargedTokens: number; daily: number } | null {
  const match = /^(\d{4}-\d{2}):(\d{4}-\d{2}-\d{2}):(\d+):(\d+):(\d+)$/.exec(value ?? "");
  if (!match || match[1] !== month) return null;
  const requests = Number(match[3]);
  const chargedTokens = Number(match[4]);
  const daily = match[2] === day ? Number(match[5]) : 0;
  if (![requests, chargedTokens, daily].every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
  return { requests, chargedTokens, daily };
}

/** The ledger id after which this month's usage counts, when the admin reset it during this month. */
export function generalUsageResetAfter(value: string | undefined, period: string): number | null {
  const match = /^(\d{4}-\d{2}):(\d+)$/.exec(value ?? "");
  if (!match || match[1] !== period) return null;
  const id = Number(match[2]);
  return Number.isSafeInteger(id) && id >= 0 ? id : null;
}

/**
 * Tokens the user's general AI features (receipts, goals, reports, business) used in this Cairo month, read
 * from the priced ledger (`api/lib/ai-ledger.ts`), so the limit restarts every month and counts exactly what was
 * billed. Ids, not times, mark an admin's reset: the ledger's own clock and the server's may differ.
 */
export async function getMonthlyGeneralUsage(
  user: Pick<AiUsageUser, "id" | "type">,
  cfg: Record<string, string>,
  now = new Date(),
): Promise<number> {
  const period = businessDateKey(now).slice(0, 7);
  const resetAfter = generalUsageResetAfter(cfg[generalUsageResetKey(user)], period);
  const [row] = await db
    .select({ tokens: sql<number>`COALESCE(SUM(${aiTokenLedgers.totalTokens}), 0)` })
    .from(aiTokenLedgers)
    .where(
      and(
        eq(aiTokenLedgers.userId, user.id),
        eq(aiTokenLedgers.userType, user.type),
        eq(aiTokenLedgers.billingPeriod, period),
        notInArray(aiTokenLedgers.channel, [...OWN_ALLOWANCE_CHANNELS]),
        ...OWN_ALLOWANCE_FAMILIES.map((family) => sql`${aiTokenLedgers.channel} NOT LIKE ${`${family}\\_%`}`),
        ...(resetAfter !== null ? [gt(aiTokenLedgers.id, resetAfter)] : []),
      ),
    )
    .limit(1);
  return Number(row?.tokens || 0);
}

export function resolvePlanTokenLimit(
  cfg: Record<string, string>,
  plan: PlanId,
): number {
  const defaults: Record<PlanId, number> = {
    free: 50_000,
    pro: 500_000,
    ultra: 2_000_000,
  };
  return parseSafeInt(cfg[`${plan}_token_limit`], defaults[plan]);
}

export function resolvePlanMaxPerRequest(
  cfg: Record<string, string>,
  plan: PlanId,
  channel: AiUsageChannel,
): number {
  if (channel === "report") {
    const defaults: Record<PlanId, number> = {
      free: 1_800,
      pro: 3_500,
      ultra: 8_192,
    };
    return parseSafeInt(cfg[`report_max_tokens_${plan}`], defaults[plan]);
  }
  if (channel === "image") {
    const defaults: Record<PlanId, number> = {
      free: 0,
      pro: 2_500,
      ultra: 3_500,
    };
    return parseSafeInt(cfg[`image_max_tokens_${plan}`], defaults[plan]);
  }
  if (channel === "goal") {
    const defaults: Record<PlanId, number> = {
      free: 300,
      pro: 1_800,
      ultra: 3_500,
    };
    return parseSafeInt(cfg[`goal_max_tokens_${plan}`], defaults[plan]);
  }
  if (channel === "business") {
    return planNumber(cfg, plan, "business_max_tokens");
  }
  const defaults: Record<PlanId, number> = {
    free: 384,
    pro: 1_024,
    ultra: 1_536,
  };
  return parseSafeInt(cfg[`${plan}_max_per_request`], defaults[plan]);
}

/** The longest reply a recording may take on this plan: Free and Pro share the larger of their caps, Ultra keeps its own. */
export function recordingOutputCap(cfg: Record<string, string>, plan: PlanId): number {
  const actualCap = capRequestOutputTokens(plan, "parse", resolvePlanMaxPerRequest(cfg, plan, "parse"));
  if (plan === "ultra" || actualCap <= 0) return actualCap;
  const otherPlan = plan === "free" ? "pro" : "free";
  return Math.max(actualCap, capRequestOutputTokens(otherPlan, "parse", resolvePlanMaxPerRequest(cfg, otherPlan, "parse")));
}

/** Apply admin cap + hard anti-spike ceiling */
export function capRequestOutputTokens(
  plan: PlanId,
  channel: AiUsageChannel,
  adminMax: number,
): number {
  const hard = HARD_REQUEST_TOKEN_CAP[plan][channel];
  if (hard <= 0) return 0;
  return Math.min(adminMax, hard);
}

export async function countBurstAiEvents(
  user: AiUsageUser,
  channel: AiUsageChannel,
  windowMs = 60_000,
): Promise<number> {
  const since = new Date(Date.now() - windowMs);
  const [row] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(userAnalytics)
    .where(
      and(
        eq(userAnalytics.userId, user.id),
        eq(userAnalytics.userType, user.type),
        eq(userAnalytics.event, `ai_${channel}`),
        gte(userAnalytics.createdAt, since),
      ),
    );
  return Number(row?.count || 0);
}

export async function assertAiAbuseGuard(
  user: AiUsageUser,
  channel: AiUsageChannel,
): Promise<void> {
  const plan = asPlan(user.plan);
  const settings = await loadSystemConfig().catch(() => ({} as Record<string, string>));
  const limit = planNumber(settings, plan, "burst_limit_per_minute") || Number.MAX_SAFE_INTEGER;
  const burst = await countBurstAiEvents(user, channel);
  if (burst >= limit) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "طلبات ذكاء اصطناعي سريعة جداً. انتظر دقيقة وحاول مرة أخرى.",
    });
  }
}

async function accountCreatedAt(user: Pick<AiUsageUser, "id" | "type">): Promise<Date | null> {
  try {
    const table = user.type === "oauth" ? users : localUsers;
    const [row] = await db.select({ createdAt: table.createdAt }).from(table).where(eq(table.id, user.id)).limit(1);
    return row?.createdAt ? new Date(row.createdAt) : null;
  } catch {
    return null;
  }
}

export async function getAiBudget(
  user: AiUsageUser,
  channel: AiUsageChannel,
  cfg?: Record<string, string>,
  options?: AiBudgetOptions,
): Promise<AiBudget> {
  const plan = asPlan(user.plan);
  const config = cfg ?? (await loadSystemConfig());
  const overrideLimit = parseSafeInt(config[userLimitKey(user)], -1);
  let limit = options?.recordingBudget?.limit ??
    (overrideLimit >= 0 ? overrideLimit : resolvePlanTokenLimit(config, plan));
  // An admin may give newly created free accounts a smaller token allowance during their first days.
  if (plan === "free" && overrideLimit < 0 && !options?.recordingBudget && limit > 0) {
    const newDays = parseSafeInt(config.free_new_account_days, 3);
    const newLimit = parseSafeInt(config.free_new_account_token_limit, 0);
    if (newDays > 0 && newLimit > 0 && newLimit < limit) {
      const createdAt = await accountCreatedAt(user);
      if (createdAt && Date.now() - createdAt.getTime() < newDays * 86_400_000) {
        limit = Math.min(limit, newLimit);
      }
    }
  }
  const used = options?.recordingBudget?.used ?? await getMonthlyGeneralUsage(user, config);
  const remaining =
    limit > 0 ? Math.max(0, limit - used) : Number.MAX_SAFE_INTEGER;
  const perRequestMax = options?.recordingQuality && channel === "parse"
    ? recordingOutputCap(config, plan)
    : capRequestOutputTokens(plan, channel, resolvePlanMaxPerRequest(config, plan, channel));
  return {
    limit,
    used,
    remaining,
    plan,
    perRequestMax,
  };
}

export function clampOutputTokens(
  perRequestMax: number,
  remaining: number,
  estimatedInputTokens = 0,
): number {
  if (remaining === Number.MAX_SAFE_INTEGER) return perRequestMax;
  const safeRemaining = Math.max(64, remaining - estimatedInputTokens - 64);
  return Math.max(64, Math.min(perRequestMax, safeRemaining));
}

/** A request's required tokens, including any system context and output it must pay for. */
export function assertAiBudgetRemaining(budget: AiBudget, requiredTokens: number): void {
  if (budget.remaining > 0 && requiredTokens <= budget.remaining) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      budget.plan === "ultra"
        ? "رصيد الذكاء الاصطناعي بتاع الشهر ده خلص. هيرجع أول الشهر الجاي."
        : `رصيد الذكاء الاصطناعي بتاع الشهر ده خلص. هيرجع أول الشهر الجاي، أو تقدر ترقّي لـ ${budget.plan === "free" ? "Pro" : "Ultra"}.`,
    cause: { limitKind: "ai_tokens" },
  });
}

export async function assertAiBudget(
  user: AiUsageUser,
  channel: AiUsageChannel,
  estimatedInputTokens = 0,
  cfg?: Record<string, string>,
  options?: AiBudgetOptions,
): Promise<AiBudget> {
  const plan = asPlan(user.plan);
  const config = cfg ?? (await loadSystemConfig());
  // Bank messages have their own switch and cap (api/lib/capture/ai-reader.ts).
  if (channel !== "sms") await assertAiSwitchOn(channel, config);
  await assertDailyAiCost(config, plan);
  await assertAiAbuseGuard(user, channel);
  const budget = await getAiBudget(user, channel, config, options);

  if (budget.limit === 0 || budget.perRequestMax === 0) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "هذه الميزة غير مفعلة في خطتك الحالية.",
      cause: { limitKind: "feature_disabled" },
    });
  }

  const qualityTier = options?.recordingQuality && channel === "parse" ? recordingQualityTier(budget.plan) : budget.plan;
  const hardCap = HARD_REQUEST_TOKEN_CAP[qualityTier][channel];
  if (estimatedInputTokens > hardCap) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "حجم الطلب كبير جداً. قلّل النص أو الصورة وحاول مرة أخرى.",
    });
  }

  assertAiBudgetRemaining(budget, estimatedInputTokens);
  return budget;
}

export async function countDailyAiRequests(
  user: AiUsageUser,
  channel?: AiUsageChannel,
): Promise<number> {
  const today = businessDayRange().start;

  if (!channel || channel === "parse") {
    const [row] = await db
      .select({ count: sql<number>`COUNT(*)` })
      .from(classificationLogs)
      .where(
        and(
          eq(classificationLogs.userId, user.id),
          eq(classificationLogs.userType, user.type),
          gte(classificationLogs.createdAt, today),
        ),
      );
    return Number(row?.count || 0);
  }

  const [row] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(userAnalytics)
    .where(
      and(
        eq(userAnalytics.userId, user.id),
        eq(userAnalytics.userType, user.type),
        eq(userAnalytics.event, `ai_${channel}`),
        gte(userAnalytics.createdAt, today),
      ),
    );
  return Number(row?.count || 0);
}

/**
 * After a paid call: the tokens go on the user's running count and an `ai_<channel>` event, which the monthly budget
 * and the burst guard read. What the call cost is the ledger's (`recordAiLedger`). Never fails the caller.
 */
export async function trackAiTokens(
  user: { id: number; type: UserType },
  tokens: number,
  channel: AiUsageChannel,
  model?: string,
): Promise<void> {
  if (!tokens || tokens <= 0) return;
  try {
    const added = sql`COALESCE(ai_tokens_used, 0) + ${tokens}`;
    if (user.type === "oauth") {
      await db.update(users).set({ aiTokensUsed: added }).where(eq(users.id, user.id));
    } else {
      await db.update(localUsers).set({ aiTokensUsed: added }).where(eq(localUsers.id, user.id));
    }
    await recordAiUsageEvent({ userId: user.id, userType: user.type, channel, model, tokens });
  } catch {
    // Accounting must never fail the user's request; the ledger row is written separately.
  }
}

export async function recordAiUsageEvent(input: {
  userId: number;
  userType: UserType;
  channel: AiUsageChannel;
  model?: string;
  tokens: number;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  if (!input.tokens || input.tokens <= 0) return;
  await db
    .insert(userAnalytics)
    .values({
      userId: input.userId,
      userType: input.userType,
      event: `ai_${input.channel}`,
      metadata: {
        tokens: input.tokens,
        model: input.model || null,
        ...(input.metadata || {}),
      },
    })
    .catch(() => {});
}
