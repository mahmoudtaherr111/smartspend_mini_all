/**
 * The call's rows in MySQL: `voice_calls` (what the allowance counts and what the call cost) and
 * `voice_call_incidents`. Only counts, tokens and structured fields are written — never anything said
 * (golden rule 10, and the owner's decision that no transcript is stored).
 */
import { and, eq, inArray, lt, or, isNull, sql } from "drizzle-orm";
import { voiceCallIncidents, voiceCalls } from "../../../../db/schema";
import { db } from "../../../queries/connection";
import { createLogger } from "../../../lib/log";
import { recordAiLedger } from "../../../lib/ai-ledger";
import { usageCostUsd, type UsageTotals } from "./pricing";

const log = createLogger("voice-persistence");

export interface CallProgress {
  status: "live" | "reconnecting";
  billedSeconds: number;
  turns: number;
  toolCalls: number;
  incidents: number;
  reconnects: number;
  tokens: UsageTotals;
  costUsd: number;
  metrics: Record<string, unknown>;
}

export interface CallFinal extends Omit<CallProgress, "status"> {
  endReason: string;
  memoryStatus: "pending" | "empty";
  failed: boolean;
}

/** Statuses a call can still change from; `ended` and `failed` are final and never written again. */
const OPEN_STATUSES = ["starting", "live", "reconnecting"] as const;

export interface CallPersistence {
  /** Durable one-time permission for one draft, also when a stale server or a reconnect tries again. */
  claimWrite?(callId: string, draftId: string): Promise<boolean>;
  markLive(callId: string): Promise<void>;
  checkpoint(callId: string, progress: CallProgress): Promise<void>;
  /**
   * Writes the call's final row once. A second finalize (another server, a late grace timer) changes nothing and
   * answers `alreadyFinal`, so its older numbers never overwrite the first and its ledger rows are not written twice.
   */
  finalize(
    callId: string,
    final: CallFinal,
  ): Promise<void | { keepTranscript: boolean; alreadyFinal?: boolean }>;
  incident(
    call: { callId: string; userId: number; userType: string },
    kind: string,
    detail: Record<string, string | number | boolean | null>,
  ): Promise<void>;
}

const usd = (value: number) => value.toFixed(8);

export const mysqlCallPersistence: CallPersistence = {
  async claimWrite(callId, draftId) {
    if (!/^dr_[A-Za-z0-9_-]{8,40}$/.test(draftId)) return false;
    const path = `$.writeClaims."${draftId}"`;
    const [result] = await db
      .update(voiceCalls)
      .set({
        metrics: sql`JSON_MERGE_PATCH(COALESCE(${voiceCalls.metrics}, JSON_OBJECT()), JSON_OBJECT('writeClaims', JSON_OBJECT(${draftId}, 'claimed')))`,
      })
      .where(
        and(
          eq(voiceCalls.id, callId),
          inArray(voiceCalls.status, ["live", "reconnecting"]),
          sql`JSON_CONTAINS_PATH(COALESCE(${voiceCalls.metrics}, JSON_OBJECT()), 'one', ${path}) = 0`,
        ),
      );
    return result.affectedRows === 1;
  },
  async markLive(callId) {
    await db
      .update(voiceCalls)
      .set({
        status: "live",
        connectedAt: new Date(),
        lastCheckpointAt: new Date(),
      })
      // An ended call is never brought back to life by a late writer.
      .where(and(eq(voiceCalls.id, callId), inArray(voiceCalls.status, [...OPEN_STATUSES])));
  },

  async checkpoint(callId, progress) {
    await db
      .update(voiceCalls)
      .set({
        status: progress.status,
        billedSeconds: progress.billedSeconds,
        turns: progress.turns,
        toolCalls: progress.toolCalls,
        incidents: progress.incidents,
        reconnects: progress.reconnects,
        tokens: progress.tokens,
        metrics: sql`JSON_MERGE_PATCH(COALESCE(${voiceCalls.metrics}, JSON_OBJECT()), CAST(${JSON.stringify(progress.metrics)} AS JSON))`,
        costUsd: usd(progress.costUsd),
        lastCheckpointAt: new Date(),
      })
      .where(and(eq(voiceCalls.id, callId), inArray(voiceCalls.status, [...OPEN_STATUSES])));
  },

  async finalize(callId, final) {
    const [result] = await db
      .update(voiceCalls)
      .set({
        status: final.failed ? "failed" : "ended",
        endedAt: new Date(),
        endReason: final.endReason,
        billedSeconds: final.billedSeconds,
        turns: final.turns,
        toolCalls: final.toolCalls,
        incidents: final.incidents,
        reconnects: final.reconnects,
        tokens: final.tokens,
        metrics: sql`JSON_MERGE_PATCH(COALESCE(${voiceCalls.metrics}, JSON_OBJECT()), CAST(${JSON.stringify(final.metrics)} AS JSON))`,
        costUsd: usd(final.costUsd),
        memoryStatus: sql`CASE WHEN ${voiceCalls.memoryStatus} = 'suppressed' THEN 'suppressed' ELSE ${final.memoryStatus} END`,
        lastCheckpointAt: new Date(),
      })
      .where(and(eq(voiceCalls.id, callId), inArray(voiceCalls.status, [...OPEN_STATUSES])));
    if (result.affectedRows !== 1) return { keepTranscript: false, alreadyFinal: true };
    // The live session's own cost goes to the AI cost ledger; the tools' text models write their own rows.
    const [call] = await db
      .select({
        userId: voiceCalls.userId,
        userType: voiceCalls.userType,
        model: voiceCalls.model,
        memoryStatus: voiceCalls.memoryStatus,
      })
      .from(voiceCalls)
      .where(eq(voiceCalls.id, callId))
      .limit(1);
    if (call) {
      const sum = (side: Record<string, number>) =>
        Object.values(side).reduce((total, tokens) => total + tokens, 0);
      const segments = final.metrics.modelSegments as
        | Array<{ model: string; usage: UsageTotals; billedSeconds: number }>
        | undefined;
      const list = segments?.length
        ? segments
        : [
            {
              model: call.model,
              usage: final.tokens,
              billedSeconds: final.billedSeconds,
            },
          ];
      for (const [index, segment] of list.entries()) {
        if (
          !sum(segment.usage.input) &&
          !sum(segment.usage.output) &&
          !segment.usage.thoughts
        )
          continue;
        await recordAiLedger({
          userId: call.userId,
          userType: call.userType,
          channel: "voice_call",
          providerSlug: "gemini",
          modelId: segment.model,
          promptTokens: sum(segment.usage.input),
          completionTokens: sum(segment.usage.output),
          reasoningTokens: segment.usage.thoughts,
          costUsd: usageCostUsd(segment.usage),
          // One row per model segment: the ledger's trace id is unique, so a shared id kept only the first segment.
          traceId: `${callId}:${index}`,
          metadata: { billedSeconds: segment.billedSeconds, callId },
        });
      }
    }
    return {
      keepTranscript: Boolean(call) && call.memoryStatus !== "suppressed",
    };
  },

  async incident(call, kind, detail) {
    try {
      await db.insert(voiceCallIncidents).values({
        callId: call.callId,
        userId: call.userId,
        userType: call.userType,
        kind,
        detail,
      });
    } catch (error) {
      log.warn(
        {
          event: "voice.incident_write_failed",
          callId: call.callId,
          kind,
          err: error,
        },
        "Incident not recorded",
      );
    }
  },
};

/**
 * Calls a server stopped holding (a crash or a deploy) stay "live" forever unless someone closes them. Their billed
 * seconds, tokens and cost are checkpointed every 15 seconds; closing one marks it ended and gives the AI cost ledger
 * the provider cost it never got (a crashed call has no finalize). With a user, only that user's calls (a new call
 * cleans up first); without, every stale call in bounded batches (the `voice-abandoned-calls` job).
 */
export async function closeAbandonedCalls(
  user: { userId: number; userType: string } | null,
  olderThanMs = 3 * 60_000,
  limit = 200,
): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanMs);
  const stale = await db
    .select({
      id: voiceCalls.id,
      userId: voiceCalls.userId,
      userType: voiceCalls.userType,
      model: voiceCalls.model,
      tokens: voiceCalls.tokens,
      billedSeconds: voiceCalls.billedSeconds,
    })
    .from(voiceCalls)
    .where(
      and(
        user ? eq(voiceCalls.userId, user.userId) : undefined,
        user ? eq(voiceCalls.userType, user.userType) : undefined,
        inArray(voiceCalls.status, [...OPEN_STATUSES]),
        or(
          lt(voiceCalls.lastCheckpointAt, cutoff),
          and(isNull(voiceCalls.lastCheckpointAt), lt(voiceCalls.startedAt, cutoff)),
        ),
      ),
    )
    .limit(limit);
  let closed = 0;
  for (const call of stale) {
    const [result] = await db
      .update(voiceCalls)
      .set({ status: "ended", endReason: "server", endedAt: new Date() })
      .where(and(eq(voiceCalls.id, call.id), inArray(voiceCalls.status, [...OPEN_STATUSES])));
    if (result.affectedRows !== 1) continue;
    closed++;
    const usage = (call.tokens ?? null) as UsageTotals | null;
    const sum = (side: Record<string, number> | undefined) =>
      Object.values(side ?? {}).reduce((total, tokens) => total + (Number(tokens) || 0), 0);
    if (!usage || (!sum(usage.input) && !sum(usage.output) && !usage.thoughts)) continue;
    await recordAiLedger({
      userId: call.userId,
      userType: call.userType,
      channel: "voice_call",
      providerSlug: "gemini",
      modelId: call.model,
      promptTokens: sum(usage.input),
      completionTokens: sum(usage.output),
      reasoningTokens: usage.thoughts ?? 0,
      costUsd: usageCostUsd(usage),
      traceId: `${call.id}:abandoned`,
      metadata: { billedSeconds: call.billedSeconds, callId: call.id, abandoned: true },
    });
  }
  if (closed) log.info({ event: "voice.abandoned_closed", count: closed }, "Closed calls no server holds");
  return closed;
}
