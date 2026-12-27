/**
 * The one writer of `ai_token_ledgers`: a row per paid AI call, priced by api/lib/ai-pricing.ts at the admin's or the
 * provider's rates, in the Cairo billing month. Every path that calls a model for a user records through here, so the
 * admin's cost views add up the same way whichever provider served the call. A row never carries what was said.
 */
import { randomUUID } from "crypto";
import { and, count, eq, gte, or, sql } from "drizzle-orm";
import { aiTokenLedgers, localUsers, users } from "../../db/schema";
import { db } from "../queries/connection";
import { aiCallCost, type CallUsage } from "./ai-pricing";
import type { LlmAttempt } from "./llm-router";
import { businessDateKey } from "./app-time";
import { createLogger } from "./log";
import { getSystemSettings } from "./settings-cache";

const log = createLogger("ai-ledger");

export interface AiLedgerEntry extends CallUsage {
  userId: number;
  userType: string;
  /** What the call was for: parse, chat, voice_call, voice_think, embedding, report… */
  channel: string;
  providerSlug: string;
  providerId?: number | null;
  modelId: string;
  latencyMs?: number;
  httpStatus?: number;
  finishReason?: string;
  /** "ok" when a model answered, else the failure kind ("rate_limited", "timeout", "auth", "server", ...). */
  outcome?: string;
  traceId?: string;
  conversationId?: number | null;
  classificationLogId?: number | null;
  /** Prompt anatomy, when the caller measured it. */
  anatomy?: Partial<Record<"systemPromptTokens" | "memoryRagTokens" | "historyTokens" | "userInputTokens" | "toolSchemaTokens", number>>;
  /** A cost the caller priced itself (the live call prices each audio and text modality); else priced here. */
  costUsd?: number;
  /** False when the caller already checked pricing and found no rate for this model. */
  priced?: boolean;
  metadata?: Record<string, unknown>;
  at?: Date;
}

function resolvedOutcome(entry: Pick<AiLedgerEntry, "outcome" | "httpStatus" | "finishReason">): string {
  if (entry.outcome) return entry.outcome.slice(0, 32);
  if (entry.httpStatus !== undefined && (entry.httpStatus === 0 || entry.httpStatus >= 400)) {
    if (entry.finishReason && entry.finishReason !== "stop" && entry.finishReason !== "STOP") {
      return entry.finishReason.slice(0, 32);
    }
    return "failed";
  }
  return "ok";
}

export async function recordAiLedger(entry: AiLedgerEntry): Promise<void> {
  try {
    const outcome = resolvedOutcome(entry);
    const totalTokens = entry.promptTokens + entry.completionTokens + (entry.reasoningTokens ?? 0);
    const unbilledFailure = outcome !== "ok" && totalTokens === 0 && entry.costUsd === undefined;
    const cost = entry.costUsd !== undefined && entry.priced !== false
      ? { usd: entry.costUsd, egp: await egpFor(entry.costUsd), priced: true, rateSource: "caller" as const }
      : unbilledFailure
        ? { usd: 0, egp: 0, priced: true, rateSource: null }
        : entry.priced === false
          ? { usd: 0, egp: 0, priced: false, rateSource: null }
          : await aiCallCost(entry.providerSlug, entry.modelId, entry);
    if (!cost.priced) {
      log.warn({ event: "ai_ledger.unpriced_model", provider: entry.providerSlug, model: entry.modelId, channel: entry.channel }, "No price for this model; set one in the admin console");
    }
    await db.insert(aiTokenLedgers).values({
      traceId: entry.traceId ?? randomUUID(),
      userId: entry.userId,
      userType: entry.userType,
      billingPeriod: businessDateKey(entry.at ?? new Date()).slice(0, 7),
      channel: entry.channel,
      providerId: entry.providerId ?? null,
      providerSlug: entry.providerSlug,
      modelId: entry.modelId,
      promptTokens: entry.promptTokens,
      completionTokens: entry.completionTokens,
      cachedTokens: entry.cachedTokens ?? 0,
      reasoningTokens: entry.reasoningTokens ?? 0,
      totalTokens,
      systemPromptTokens: entry.anatomy?.systemPromptTokens ?? 0,
      memoryRagTokens: entry.anatomy?.memoryRagTokens ?? 0,
      historyTokens: entry.anatomy?.historyTokens ?? 0,
      userInputTokens: entry.anatomy?.userInputTokens ?? 0,
      toolSchemaTokens: entry.anatomy?.toolSchemaTokens ?? 0,
      costUsd: sql`${cost.usd.toFixed(8)}`,
      costEgp: sql`${cost.egp.toFixed(6)}`,
      latencyMs: entry.latencyMs ?? 0,
      httpStatus: entry.httpStatus ?? 200,
      finishReason: entry.finishReason ?? (outcome === "ok" ? "stop" : outcome.slice(0, 30)),
      outcome,
      conversationId: entry.conversationId ?? null,
      classificationLogId: entry.classificationLogId ?? null,
      metadata: { ...entry.metadata, priced: cost.priced, rateSource: cost.rateSource, ...(entry.cacheWriteTokens ? { cacheWriteTokens: entry.cacheWriteTokens } : {}) },
    });
  } catch (error) {
    // Accounting must never fail the user's request.
    log.warn({ event: "ai_ledger.write_failed", channel: entry.channel, err: error }, "Ledger row not written");
  }
}

/** Total and failed AI calls in the ledger since `since`, counted by outcome (and legacy status 0 or >= 400). */
export async function aiFailureStatsSince(since: Date): Promise<{ total: number; failed: number }> {
  const [row] = await db
    .select({
      total: count(),
      failed: sql<number>`COALESCE(SUM(CASE WHEN ${aiTokenLedgers.outcome} <> 'ok' OR ${aiTokenLedgers.httpStatus} = 0 OR ${aiTokenLedgers.httpStatus} >= 400 THEN 1 ELSE 0 END), 0)`,
    })
    .from(aiTokenLedgers)
    .where(gte(aiTokenLedgers.createdAt, since));
  return { total: Number(row?.total ?? 0), failed: Number(row?.failed ?? 0) };
}

/** USD the ledger holds for one channel since an instant, across every user: what a global daily cap is checked against. */
export async function ledgerCostUsdSince(channel: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ usd: sql<string>`COALESCE(SUM(${aiTokenLedgers.costUsd}), 0)` })
    .from(aiTokenLedgers)
    .where(and(eq(aiTokenLedgers.channel, channel), gte(aiTokenLedgers.createdAt, since)));
  return Number(row?.usd ?? 0) || 0;
}

/** What every paid call cost since [since], whatever its channel. */
export async function ledgerTotalCostUsdSince(since: Date): Promise<number> {
  const [row] = await db
    .select({ usd: sql<string>`COALESCE(SUM(${aiTokenLedgers.costUsd}), 0)` })
    .from(aiTokenLedgers)
    .where(gte(aiTokenLedgers.createdAt, since));
  return Number(row?.usd ?? 0) || 0;
}

/**
 * What AI cost since [since] on everything the general daily ceiling guards: bank messages (`capture`) and the live call
 * (`voice`, `voice_*`) have daily caps of their own, so they never stop the chat, receipts or recordings.
 * With `plan`, only what that plan's users cost.
 */
export async function generalCostUsdSince(since: Date, plan?: "free"): Promise<number> {
  const baseWhere = and(
    gte(aiTokenLedgers.createdAt, since),
    sql`${aiTokenLedgers.channel} <> ${"capture"}`,
    sql`${aiTokenLedgers.channel} <> ${"voice"}`,
    sql`${aiTokenLedgers.channel} NOT LIKE ${"voice\\_%"}`,
  );
  if (!plan) {
    const [row] = await db
      .select({ usd: sql<string>`COALESCE(SUM(${aiTokenLedgers.costUsd}), 0)` })
      .from(aiTokenLedgers)
      .where(baseWhere);
    return Number(row?.usd ?? 0) || 0;
  }
  const [row] = await db
    .select({ usd: sql<string>`COALESCE(SUM(${aiTokenLedgers.costUsd}), 0)` })
    .from(aiTokenLedgers)
    .leftJoin(localUsers, and(eq(aiTokenLedgers.userType, "local"), eq(aiTokenLedgers.userId, localUsers.id)))
    .leftJoin(users, and(eq(aiTokenLedgers.userType, "oauth"), eq(aiTokenLedgers.userId, users.id)))
    .where(and(baseWhere, sql`COALESCE(${localUsers.plan}, ${users.plan}, 'free') = ${plan}`));
  return Number(row?.usd ?? 0) || 0;
}

/** What all live voice calls (`voice` and `voice_*`) cost since [since] across every user. */
export async function voiceCostUsdSince(since: Date): Promise<number> {
  const [row] = await db
    .select({ usd: sql<string>`COALESCE(SUM(${aiTokenLedgers.costUsd}), 0)` })
    .from(aiTokenLedgers)
    .where(
      and(
        gte(aiTokenLedgers.createdAt, since),
        or(eq(aiTokenLedgers.channel, "voice"), sql`${aiTokenLedgers.channel} LIKE ${"voice\\_%"}`),
      ),
    );
  return Number(row?.usd ?? 0) || 0;
}

export interface CachedInputShare {
  model: string;
  promptTokens: number;
  cachedTokens: number;
  calls: number;
}

/**
 * A channel's model calls since `since`, per model, busiest first: their input tokens and how many of those the
 * provider billed at its cached rate. The console reads it to show whether the prompt cache is working on each route.
 */
export async function cachedInputShareSince(channel: string, since: Date): Promise<CachedInputShare[]> {
  const rows = await db
    .select({
      model: aiTokenLedgers.modelId,
      prompt: sql<string>`COALESCE(SUM(${aiTokenLedgers.promptTokens}), 0)`,
      cached: sql<string>`COALESCE(SUM(${aiTokenLedgers.cachedTokens}), 0)`,
      calls: sql<string>`COUNT(*)`,
    })
    .from(aiTokenLedgers)
    .where(and(eq(aiTokenLedgers.channel, channel), gte(aiTokenLedgers.createdAt, since)))
    .groupBy(aiTokenLedgers.modelId);
  return rows
    .map((row) => ({ model: row.model, promptTokens: Number(row.prompt) || 0, cachedTokens: Number(row.cached) || 0, calls: Number(row.calls) || 0 }))
    .sort((a, b) => b.calls - a.calls);
}

async function egpFor(usd: number): Promise<number> {
  const settings = await getSystemSettings();
  return Number((usd * (Number(settings.usd_to_egp_rate) || 48.5)).toFixed(6));
}

/** The provider behind an OpenAI-compatible base URL, as the ledger and the price table name it. */
export function providerSlugForBaseUrl(baseUrl: string): string {
  const host = (() => {
    try {
      return new URL(baseUrl).hostname;
    } catch {
      return "";
    }
  })();
  if (host.includes("fireworks")) return "fireworks";
  if (host.includes("deepseek")) return "deepseek";
  if (host.includes("openrouter")) return "openrouter";
  if (host.includes("generativelanguage.googleapis")) return "gemini";
  if (host.includes("anthropic")) return "anthropic";
  if (host.includes("openai")) return "openai";
  if (host.includes("groq")) return "groq";
  if (host.includes("nvidia")) return "nvidia";
  return host || "unknown";
}

/** Gemini's usage block, as `generateContent` returns it. */
export interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  cachedContentTokenCount?: number;
}

/** One ledger row for a Gemini call made for a user, from the usage block Google returns with every answer. */
export function recordGeminiCall(
  user: { id: number; type: string } | null | undefined,
  channel: string,
  model: string,
  usage: GeminiUsageMetadata | undefined,
): void {
  if (!user || !usage) return;
  void recordAiLedger({
    userId: user.id,
    userType: user.type,
    channel,
    providerSlug: "gemini",
    modelId: model,
    promptTokens: usage.promptTokenCount ?? 0,
    completionTokens: usage.candidatesTokenCount ?? 0,
    reasoningTokens: usage.thoughtsTokenCount ?? 0,
    cachedTokens: usage.cachedContentTokenCount ?? 0,
  });
}

/**
 * One ledger row per model attempt a request actually sent, failovers and refused/timed-out calls included, each at its
 * own provider's price and outcome. Routes never started due to the deadline (`skipped:`) are left out. Without the
 * chain's attempts (a path that called one model), one row for the whole count, marked as not split.
 */
export function recordModelCalls(
  user: { id: number; type: string },
  channel: string,
  attempts: LlmAttempt[] | undefined,
  fallback: { model?: string | null; tokens: number; providerSlug?: string },
): void {
  const sent = (attempts ?? []).filter((attempt) => !attempt.message?.startsWith("skipped:"));
  if (sent.length) {
    for (const attempt of sent) {
      // The router's output includes thinking; the ledger keeps the two apart, and the price adds them back up.
      const output = attempt.completionTokens ?? 0;
      const reasoningTokens = Math.min(output, attempt.reasoningTokens ?? 0);
      const outcome = attempt.ok ? "ok" : attempt.failure ?? "failed";
      void recordAiLedger({
        userId: user.id,
        userType: user.type,
        channel,
        providerSlug: attempt.slug,
        modelId: attempt.model,
        promptTokens: attempt.promptTokens ?? 0,
        completionTokens: output - reasoningTokens,
        reasoningTokens,
        cachedTokens: attempt.cachedTokens ?? 0,
        ...(attempt.cacheWriteTokens ? { cacheWriteTokens: attempt.cacheWriteTokens } : {}),
        latencyMs: attempt.latencyMs,
        httpStatus: attempt.ok ? 200 : attempt.status ?? 0,
        finishReason: attempt.ok ? attempt.finishReason ?? "stop" : outcome,
        outcome,
      });
    }
    return;
  }
  if (fallback.tokens > 0 && fallback.model) {
    void recordAiLedger({
      userId: user.id,
      userType: user.type,
      channel,
      providerSlug: fallback.providerSlug ?? "gemini",
      modelId: fallback.model,
      promptTokens: fallback.tokens,
      completionTokens: 0,
      outcome: "ok",
      metadata: { split: false },
    });
  }
}
