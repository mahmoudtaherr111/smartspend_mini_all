/**
 * sms-v6 transport (decision 0049): the admin's "sms" routes (or the server's Gemini key when none is set), prepared
 * text only, durable capture reservations. A reply that fails its checks is asked of the next route.
 */
import { z } from "zod";
import { resolveAdminRoutes } from "../ai-gateway";
import { planNumber } from "../../../contracts/plan-features";
import { recordAiLedger } from "../ai-ledger";
import { costAtRates, ratesFor } from "../ai-pricing";
import { asPlan, estimateTokensFromText } from "../ai-usage-policy";
import { env } from "../env";
import { freePlanShare, warnOfDailyCost } from "../feature-switches";
import { asLlmProtocol, executeLlmChain, LlmChainError, type LlmAttempt, type LlmRoute, type StructuredSchema } from "../llm-router";
import { mapModelName } from "../model-mapper";
import { getSystemSettings } from "../settings-cache";
import { reserveCaptureCall, settleCaptureCall } from "./admission";
import {
  CAPTURE_MODEL_REPLY_SCHEMA,
  CAPTURE_PROMPT_VERSION,
  CAPTURE_SYSTEM_PROMPT,
  captureUserPrompt,
  checkCaptureReply,
  labelAmounts,
  parseCaptureReply,
  proposeCapturePosting,
  type CapturePostingProposal,
  type CaptureReplyCheck,
} from "./model-contract";
import { preparedCaptureMessage, type PreparedCaptureText } from "./privacy";
import { CAPTURE_AUTOMATIC_CONSENT_TEXT_VERSION, captureConsentsOf } from "./consent";

/** The models used when the admin configured none for "sms": both answer on the server's Gemini key. */
export const CAPTURE_DEFAULT_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"] as const;

export interface CaptureModelUser { userId: number; userType: "oauth" | "local"; plan?: string | null; sender?: string | null; signalId?: number; imported?: boolean }
export type CaptureModelRead =
  | { outcome: "read"; check: Extract<CaptureReplyCheck, { ok: true }>; proposal: CapturePostingProposal; model: string; provider: string }
  | { outcome: "disabled" | "unpriced" | "configuration" | "capacity" | "daily_cap" | "daily_share" | "monthly_budget" | "gone" | "failed" | "invalid_reply" };
const positive = (value: string | undefined, fallback: number, max: number) => {
  if (value === undefined || value.trim() === "") return fallback;
  const number = Number(value); return Number.isFinite(number) && number > 0 && number <= max ? number : null;
};

/** Messages of one person read in a Cairo day when the admin set no other number. */
export const CAPTURE_DAILY_READS = { free: 40, paid: 200 } as const;
/** A whole number of zero (no limit) or more; the default when the setting is empty or not one. */
const wholeOr = (value: string | undefined, fallback: number) => (/^\d{1,5}$/.test(value?.trim() ?? "") ? Number(value) : fallback);

/** How many messages of one person are read in a Cairo day (0 = no limit); as many again of an import of past ones. */
export function captureDailyReads(settings: Record<string, string>, plan: string | null | undefined): number {
  return asPlan(plan ?? undefined) === "free" ? wholeOr(settings.capture_ai_daily_reads_free, CAPTURE_DAILY_READS.free) : wholeOr(settings.capture_ai_daily_reads_paid, CAPTURE_DAILY_READS.paid);
}

/** What reading may cost a day, in all and for free people; null when the setting is not a usable amount. */
export function captureDailyCaps(settings: Record<string, string>): { all: number; free: number } | null {
  const all = positive(settings.capture_ai_daily_cost_cap_usd, 50, 100000);
  return all === null ? null : { all, free: all * freePlanShare(settings) };
}

/** The provider answered every try with an error (a key, a quota, overloaded, down): nothing was read or billed. */
const refused = (attempts: LlmAttempt[]) => attempts.length > 0 && attempts.every((attempt) => !attempt.ok && (attempt.status ?? 0) >= 400);

/** The routes capture asks, in order: the admin's for "sms", else the server's own Gemini key. */
export async function captureRoutes(plan: ReturnType<typeof asPlan>): Promise<LlmRoute[]> {
  const admin = await resolveAdminRoutes("sms", plan);
  const configured = admin.preferred ? [admin.preferred, ...admin.routes.filter((row) => row.slug !== admin.preferred!.slug || row.model !== admin.preferred!.model)] : admin.routes;
  const seen = new Set<string>();
  const routes: LlmRoute[] = configured.flatMap((route) => {
    const model = route.protocol === "gemini" ? mapModelName(route.model) : route.model;
    if (seen.has(`${route.slug}:${model}`)) return [];
    seen.add(`${route.slug}:${model}`);
    return [{ ...route, protocol: asLlmProtocol(route.protocol), model }];
  });
  if (routes.length) return routes;
  const key = (await getSystemSettings()).ai_api_key || env.GEMINI_API_KEY;
  return key ? CAPTURE_DEFAULT_MODELS.map((model, index) => ({ slug: "gemini", protocol: "gemini" as const, baseUrl: "", apiKey: key, model, priority: index })) : [];
}

const userPromptSchema = z.string().max(20_000);

export async function readCaptureWithModel(text: PreparedCaptureText, user: CaptureModelUser): Promise<CaptureModelRead> {
  const labelled = labelAmounts(preparedCaptureMessage(text));
  const userPrompt = userPromptSchema.parse(captureUserPrompt(labelled, user.sender ?? null));
  const settings = await getSystemSettings();
  if (settings.sms_ai_enabled === "false") return { outcome: "disabled" };
  const plan = asPlan(user.plan ?? undefined);
  const caps = captureDailyCaps(settings);
  let tokenCap = plan === "free" ? positive(settings.capture_ai_tokens_free, 2_000_000, 2_000_000_000) : 0;
  if (plan === "free" && tokenCap !== null && tokenCap > 0) {
    const newDays = Number.parseInt(settings.free_new_account_days ?? "3", 10) || 0;
    const newCap = positive(settings.capture_ai_tokens_free_new_account?.trim() || "0", 0, 2_000_000_000);
    if (newDays > 0 && newCap !== null && newCap > 0 && newCap < tokenCap) {
      const { getDb } = await import("../../queries/connection");
      const { localUsers, users } = await import("../../../db/schema");
      const { eq } = await import("drizzle-orm");
      const table = user.userType === "oauth" ? users : localUsers;
      const [acct] = await getDb()
        .select({ createdAt: table.createdAt })
        .from(table)
        .where(eq(table.id, user.userId))
        .limit(1)
        .catch(() => []);
      if (acct?.createdAt && Date.now() - new Date(acct.createdAt).getTime() < newDays * 86_400_000) {
        tokenCap = newCap;
      }
    }
  }
  const capacity = positive(settings.capture_ai_concurrency, 64, 1000);
  if (caps === null || tokenCap === null || capacity === null) return { outcome: "configuration" };
  const routes = await captureRoutes(plan);
  if (!routes.length) return { outcome: "configuration" };
  const maxOutput = 600;
  const inputTokens = estimateTokensFromText(userPrompt) + estimateTokensFromText(CAPTURE_SYSTEM_PROMPT);
  let outcome: "failed" | "invalid_reply" = "failed";
  let priced = 0;
  for (const route of routes.slice(0, 3)) {
    const rates = await ratesFor(route.slug, route.model);
    if (!rates || ![rates.input, rates.output, rates.cached ?? rates.input].every((value) => Number.isFinite(value) && value >= 0)) continue;
    priced++;
    const worstCost = costAtRates(rates, { promptTokens: inputTokens, completionTokens: maxOutput });
    const reservation = await reserveCaptureCall({
      userId: user.userId, userType: user.userType, tokens: inputTokens + maxOutput, costUsd: Math.max(worstCost, 0.00000001),
      dailyCapUsd: caps.all,
      ...(plan === "free" ? { freeDailyCapUsd: caps.free, monthlyPayments: planNumber(settings, plan, "capture_monthly_limit") } : {}),
      dailyReads: captureDailyReads(settings, plan), signalId: user.signalId, imported: user.imported,
      monthlyTokens: Math.floor(tokenCap), concurrency: Math.floor(capacity),
    });
    if (!reservation.ok) {
      if (reservation.reason === "daily_cap") {
        if (reservation.ended === "free") warnOfDailyCost("capture_free", caps.free, caps.free);
        else if (reservation.ended === "day") warnOfDailyCost("capture", caps.all, caps.all);
      }
      return { outcome: reservation.reason };
    }
    warnOfDailyCost("capture", caps.all, reservation.dayUsd);
    if (plan === "free" && caps.free < caps.all) warnOfDailyCost("capture_free", caps.free, reservation.freeDayUsd ?? 0);
    let attempts: LlmAttempt[] = [];
    let sent = false;
    try {
      const consent = await captureConsentsOf(user, undefined, CAPTURE_AUTOMATIC_CONSENT_TEXT_VERSION);
      if (!consent.capture || !consent.aiReading) return { outcome: "disabled" };
      sent = true;
      const response = await executeLlmChain([route], {
        systemPrompt: CAPTURE_SYSTEM_PROMPT, userPrompt, schema: CAPTURE_MODEL_REPLY_SCHEMA as StructuredSchema,
        maxOutputTokens: maxOutput, temperature: 0, lowThinking: true, timeoutMs: 12000, deadlineMs: 20000,
      });
      attempts = response.attempts.length ? response.attempts : [{ slug: route.slug, model: route.model, ok: true, latencyMs: response.latencyMs,
        promptTokens: response.promptTokens, completionTokens: response.completionTokens, cachedTokens: response.cachedTokens, totalTokens: response.totalTokens }];
      const check = checkCaptureReply(parseCaptureReply(response.text), labelled);
      if (check.ok) return { outcome: "read", check, proposal: proposeCapturePosting(check), model: route.model, provider: route.slug };
      outcome = "invalid_reply";
    } catch (error) {
      attempts = error instanceof LlmChainError ? error.attempts : [];
      // No provider errors or reply bodies are logged: they can echo the request.
      if (outcome !== "invalid_reply") outcome = "failed";
    } finally {
      let costUsd = 0, tokens = 0;
      for (const attempt of attempts) {
        if (attempt.message?.startsWith("skipped:")) continue;
        const promptTokens = attempt.promptTokens ?? 0, completionTokens = attempt.completionTokens ?? 0;
        const hasTokens = promptTokens + completionTokens > 0;
        const cost = hasTokens ? costAtRates(rates, { promptTokens, completionTokens, cachedTokens: attempt.cachedTokens }) : 0;
        if (hasTokens) {
          costUsd += cost;
          tokens += attempt.totalTokens ?? promptTokens + completionTokens;
        }
        const attemptOutcome = attempt.ok ? "ok" : attempt.failure ?? "failed";
        await recordAiLedger({ userId: user.userId, userType: user.userType, channel: "capture", providerSlug: route.slug, modelId: route.model,
          promptTokens, completionTokens, cachedTokens: attempt.cachedTokens, costUsd: cost,
          latencyMs: attempt.latencyMs, httpStatus: attempt.ok ? 200 : attempt.status ?? 0,
          finishReason: attempt.ok ? attempt.finishReason ?? "stop" : attemptOutcome, outcome: attemptOutcome,
          metadata: { promptVersion: CAPTURE_PROMPT_VERSION } });
      }
      await settleCaptureCall(reservation.reservation, tokens > 0 ? { tokens, costUsd } : sent && !refused(attempts) ? null : { tokens: 0, costUsd: 0 });
    }
  }
  return { outcome: priced ? outcome : "unpriced" };
}
