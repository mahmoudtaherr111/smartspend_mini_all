import { createHash, randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { classificationLogs, localUsers, recordingRequests, recordingUsageMonthly, userAnalytics, users } from "../../../db/schema";
import { asPlan, parseRecordingUsageReset, parseSafeInt, recordingUsageResetKey, resolvePlanTokenLimit, userRecordingLimitKey } from "../../lib/ai-usage-policy";
import { businessDateKey, businessDayRange, shiftMonthKey } from "../../lib/app-time";
import { recordingsFor } from "../../lib/recordings-for";
import { getSystemSettings } from "../../lib/settings-cache";
import { getDb } from "../../queries/connection";
import { everyoneRecordingTokens } from "../usual-costs";
import type { ParseResponse } from "./types";

type Owner = { id: number; type: "oauth" | "local"; plan?: string };
type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
type RequestRow = typeof recordingRequests.$inferSelect;
export const RECORDING_UNAVAILABLE = "مش قادرين نقرا التسجيل دلوقتي. جرّب كمان شوية.";
const LEASE_MS = 10 * 60_000;
const PAYLOAD_CONFLICT = "محتوى التسجيل اتغيّر. ابعته كطلب جديد.";

/** `charged`: what earlier attempts at this same recording already took from the person's monthly tokens. */
export type RecordingLease = { owner: Owner; id: number; attempt: number; charged: number };

/**
 * What an attempt that produced no reading, or its speech, takes from the person's monthly tokens. The phone sends an
 * unanswered recording again under the same id for as long as it waits, so those stages are counted once a recording;
 * the AI ledger still holds every paid call.
 */
export const chargedOnce = <T extends number | null>(lease: RecordingLease, tokens: T): T | 0 => lease.charged > 0 ? 0 : tokens;

/** Another attempt holds the recording: the phone asks again under the same id, unlike a conflict that never clears. */
const TRY_AGAIN = { retryAfterSeconds: 15 };

const ownerScope = (owner: Owner) => and(eq(recordingRequests.userId, owner.id), eq(recordingRequests.userType, owner.type));

export function recordingKey(channel: string, requestId?: string) {
  return createHash("sha256").update(channel).update("\0").update(requestId ?? randomUUID()).digest("hex");
}

export function recordingPayloadDigest(...parts: Array<string | number | boolean | null>): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

type RecordingPayload = { digest?: string; text?: string };

function requireSamePayload(row: RequestRow, payload: RecordingPayload) {
  if (row.payloadDigest && payload.digest && row.payloadDigest !== payload.digest) {
    throw new TRPCError({ code: "CONFLICT", message: PAYLOAD_CONFLICT });
  }
}

export type RecordingRefusalReason = "daily_recordings" | "monthly_recordings" | "recording_tokens" | "feature_parse";

export async function recordRecordingRefusal(owner: Pick<Owner, "id" | "type">, reason: RecordingRefusalReason) {
  try {
    await getDb()
      .insert(userAnalytics)
      .values({
        userId: owner.id,
        userType: owner.type,
        event: "recording_refused",
        metadata: { reason },
      });
  } catch {
    // Refusal tracking must never mask the refusal error itself.
  }
}

export async function recordRefusalFromError(owner: Pick<Owner, "id" | "type">, error: unknown) {
  if (!(error instanceof TRPCError)) return;
  const kind = (error.cause as { limitKind?: string } | undefined)?.limitKind;
  if (kind === "ai_tokens") {
    await recordRecordingRefusal(owner, "recording_tokens");
  } else if (kind === "feature_disabled") {
    await recordRecordingRefusal(owner, "feature_parse");
  } else if (
    kind === "daily_recordings" ||
    kind === "monthly_recordings" ||
    kind === "recording_tokens" ||
    kind === "feature_parse"
  ) {
    await recordRecordingRefusal(owner, kind);
  }
}

export function recordingLimits(settings: Record<string, string>, owner: Owner) {
  const plan = asPlan(owner.plan);
  const daily = { free: 10, pro: 100, ultra: 500 }[plan];
  // Separate key from the general AI budget so a general token favour does not cap recording tokens.
  const override = parseSafeInt(settings[userRecordingLimitKey(owner)], -1);
  return {
    // 0 = no daily limit, as for every count limit (`contracts/plan-features.ts`).
    daily: parseSafeInt(settings[`${plan}_daily_limit`], daily),
    monthly: parseSafeInt(settings[`recording_monthly_request_limit_${plan}`], daily * 30),
    tokens: override >= 0 ? override : parseSafeInt(settings[`recording_monthly_token_limit_${plan}`], resolvePlanTokenLimit(settings, plan)),
  };
}

async function lockOwner(tx: Tx, owner: Owner) {
  const table = owner.type === "oauth" ? users : localUsers;
  const [account] = await tx.select({ id: table.id }).from(table).where(eq(table.id, owner.id)).for("update");
  if (!account) throw new TRPCError({ code: "UNAUTHORIZED", message: "الجلسة خلصت. سجّل دخولك تاني." });
}

async function monthUsage(
  db: Tx | ReturnType<typeof getDb>,
  owner: Owner,
  month: string,
  day: string,
  settings?: Record<string, string>,
) {
  const [row] = await db
    .select({
      requests: recordingUsageMonthly.requests,
      chargedTokens: recordingUsageMonthly.chargedTokens,
      reservedTokens: recordingUsageMonthly.reservedTokens,
      currentDay: recordingUsageMonthly.currentDay,
      dailyRequests: recordingUsageMonthly.dailyRequests,
    })
    .from(recordingUsageMonthly)
    .where(
      and(
        eq(recordingUsageMonthly.userId, owner.id),
        eq(recordingUsageMonthly.userType, owner.type),
        eq(recordingUsageMonthly.month, month),
      ),
    )
    .limit(1);
  if (!row) {
    return { requests: 0, daily: 0, chargedTokens: 0, reservedTokens: 0 };
  }
  let daily = row.currentDay === day ? Number(row.dailyRequests) : 0;
  if (row.currentDay > day) {
    const [dayRow] = await db
      .select({ daily: sql<number>`COUNT(*)` })
      .from(recordingRequests)
      .where(and(ownerScope(owner), eq(recordingRequests.month, month), eq(recordingRequests.day, day)));
    daily = Number(dayRow?.daily ?? 0);
  }
  const reset = settings ? parseRecordingUsageReset(settings[recordingUsageResetKey(owner)], month, day) : null;
  return {
    requests: Math.max(0, Number(row.requests) - (reset?.requests ?? 0)),
    daily: Math.max(0, daily - (reset?.daily ?? 0)),
    chargedTokens: Math.max(0, Number(row.chargedTokens) - (reset?.chargedTokens ?? 0)),
    reservedTokens: Number(row.reservedTokens),
  };
}

async function adjustMonthlyCounters(
  tx: Tx,
  owner: Owner,
  month: string,
  chargedDelta: number,
  reservedDelta: number,
) {
  await tx
    .update(recordingUsageMonthly)
    .set({
      chargedTokens: sql`${recordingUsageMonthly.chargedTokens} + ${chargedDelta}`,
      reservedTokens: sql`GREATEST(${recordingUsageMonthly.reservedTokens} + ${reservedDelta}, 0)`,
    })
    .where(
      and(
        eq(recordingUsageMonthly.userId, owner.id),
        eq(recordingUsageMonthly.userType, owner.type),
        eq(recordingUsageMonthly.month, month),
      ),
    );
}

export async function getRecordingUsage(owner: Owner, now = new Date(), settings?: Record<string, string>) {
  const day = businessDateKey(now);
  const resolved = settings ?? (await getSystemSettings().catch(() => ({} as Record<string, string>)));
  return monthUsage(getDb(), owner, day.slice(0, 7), day, resolved);
}

async function requestsWithoutReservation(tx: Tx | ReturnType<typeof getDb>, owner: Owner, now: Date) {
  const { start, endExclusive } = businessDayRange(now);
  const [row] = await tx.select({ count: sql<number>`COUNT(*)` }).from(classificationLogs).where(and(
    eq(classificationLogs.userId, owner.id), eq(classificationLogs.userType, owner.type),
    gte(classificationLogs.createdAt, start), lt(classificationLogs.createdAt, endExclusive),
    sql`JSON_EXTRACT(${classificationLogs.reasoningTraceLight}, '$.recordingRequestId') IS NULL`,
    sql`NOT EXISTS (SELECT 1 FROM recording_requests r WHERE r.user_id = ${classificationLogs.userId}
      AND r.user_type = ${classificationLogs.userType} AND r.classification_log_id = ${classificationLogs.id})`,
  ));
  return Number(row?.count ?? 0);
}

/** What a recording usually costs this person: this month's own average, last month's, or everyone's. */
async function usualRecordingTokens(owner: Owner, usage: { requests: number; chargedTokens: number }, now: Date): Promise<number> {
  if (usage.requests > 0 && usage.chargedTokens > 0) return usage.chargedTokens / usage.requests;
  const day = businessDateKey(now);
  const last = await monthUsage(getDb(), owner, shiftMonthKey(day.slice(0, 7), -1), day);
  if (last.requests > 0 && last.chargedTokens > 0) return last.chargedTokens / last.requests;
  return everyoneRecordingTokens(now);
}

/**
 * How many more recordings `reserveRecording` will take today and this month. The month's tokens are counted as
 * recordings, by what one usually costs: when they cannot pay for one more reading, none is left.
 */
export async function recordingRoom(owner: Owner, settings: Record<string, string>, readingReserve: number, now = new Date()) {
  const limits = recordingLimits(settings, owner);
  const [usage, unreserved] = await Promise.all([getRecordingUsage(owner, now, settings), requestsWithoutReservation(getDb(), owner, now)]);
  const tokensLeft = limits.tokens - usage.chargedTokens - usage.reservedTokens;
  const usual = await usualRecordingTokens(owner, usage, now);
  const byTokens = limits.tokens <= 0 ? 0 : recordingsFor(tokensLeft, readingReserve, usual);
  const byCount = limits.monthly > 0 ? Math.max(0, limits.monthly - usage.requests) : Number.POSITIVE_INFINITY;
  const monthLeft = Math.min(byTokens, byCount);
  return {
    day: limits.daily > 0 ? { limit: limits.daily, remaining: Math.max(0, limits.daily - usage.daily - unreserved) } : null,
    month: { limit: byTokens < byCount ? usage.requests + byTokens : limits.monthly, remaining: monthLeft },
  };
}

export function assertRecordingTokens(limit: number, remaining: number, required: number) {
  if (limit > 0 && remaining >= required) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message: limit === 0
      ? "التسجيل الذكي مش متاح في باقتك دلوقتي."
      : "وصلت لحد استخدام التسجيل الذكي الشهر ده. الحد بيتجدد أول الشهر الجاي.",
    cause: { limitKind: limit === 0 ? "feature_parse" : "recording_tokens" },
  });
}

async function replayResponse(tx: Tx | ReturnType<typeof getDb>, row: RequestRow, payload: RecordingPayload): Promise<ParseResponse> {
  let text = payload.text ?? "";
  if (row.classificationLogId !== null) {
    const [log] = await tx.select({ text: classificationLogs.originalText }).from(classificationLogs)
      .where(and(eq(classificationLogs.id, row.classificationLogId), eq(classificationLogs.userId, row.userId), eq(classificationLogs.userType, row.userType)));
    text = log?.text ?? text;
    // Older text requests still have the original sentence in the log. Older audio
    // requests have only the transcript, so they keep their existing replay behavior.
    if (!row.payloadDigest && log && payload.text !== undefined && text.trim() !== payload.text.trim()) {
      throw new TRPCError({ code: "CONFLICT", message: PAYLOAD_CONFLICT });
    }
  }
  return { ...(row.reply as Omit<ParseResponse, "text">), text };
}

export async function getRecordingReply(owner: Owner, key: string, payload: RecordingPayload = {}) {
  const db = getDb();
  const [row] = await db.select().from(recordingRequests).where(and(ownerScope(owner),
    eq(recordingRequests.requestKey, key))).limit(1);
  if (!row) return null;
  requireSamePayload(row, payload);
  return row.status === "done" ? replayResponse(db, row, payload) : null;
}

type TokenPlan<T> = (remaining: number) => { reservedTokens: number; plan: T };

export async function reserveRecording<T>(owner: Owner, key: string, settings: Record<string, string>, planTokens: TokenPlan<T>, now = new Date(), payload: RecordingPayload = {}) {
  const limits = recordingLimits(settings, owner);
  const day = businessDateKey(now);
  try {
    return await getDb().transaction(async tx => {
      await lockOwner(tx, owner);
      const [existing] = await tx.select().from(recordingRequests)
        .where(and(ownerScope(owner), eq(recordingRequests.requestKey, key)));
      if (existing) requireSamePayload(existing, payload);
      if (existing?.status === "done") {
        return { reply: await replayResponse(tx, existing, payload) } as const;
      }
      if (existing?.status === "pending" && existing.leaseUntil > now) {
        throw new TRPCError({ code: "CONFLICT", message: "لسه بنقرا التسجيل. جرّب كمان شوية.", cause: TRY_AGAIN });
      }
      const billedTokens = existing ? existing.chargedTokens + existing.reservedTokens : 0;
      if (existing && existing.attempt >= 2 && billedTokens > 0 && existing.leaseUntil > now) {
        throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: RECORDING_UNAVAILABLE });
      }

      const month = existing?.month ?? day.slice(0, 7);
      const usage = await monthUsage(tx, owner, month, day, settings);
      if (!existing) {
        const dailyUsage = usage.daily + await requestsWithoutReservation(tx, owner, now);
        if (limits.daily > 0 && dailyUsage >= limits.daily) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: `وصلت لحد التسجيلات الذكية بتاعة النهارده (${limits.daily}). الحد بيتجدد بكرة.`,
            cause: { limitKind: "daily_recordings" },
          });
        }
        if (limits.monthly > 0 && usage.requests >= limits.monthly) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: `وصلت لحد التسجيلات الذكية الشهر ده (${limits.monthly}). الحد بيتجدد أول الشهر الجاي.`,
            cause: { limitKind: "monthly_recordings" },
          });
        }
      }
      const remaining = limits.tokens - usage.chargedTokens - usage.reservedTokens;
      assertRecordingTokens(limits.tokens, remaining, 0);
      const { reservedTokens, plan } = planTokens(remaining);
      assertRecordingTokens(limits.tokens, remaining, reservedTokens);
      const leaseUntil = new Date(now.getTime() + LEASE_MS);

      if (existing) {
        const attempt = existing.attempt + 1;
        // An expired provider call may still have been billed. Keep its full estimate.
        await tx.update(recordingRequests).set({
          status: "pending", attempt, leaseUntil, reservedTokens,
          payloadDigest: existing.payloadDigest ?? payload.digest,
          chargedTokens: existing.chargedTokens + existing.reservedTokens,
        }).where(and(ownerScope(owner), eq(recordingRequests.id, existing.id)));
        await adjustMonthlyCounters(tx, owner, existing.month, existing.reservedTokens, reservedTokens - existing.reservedTokens);
        return { lease: { owner, id: existing.id, attempt, charged: billedTokens }, plan } as const;
      }
      const [insert] = await tx.insert(recordingRequests).values({
        userId: owner.id, userType: owner.type, requestKey: key,
        payloadDigest: payload.digest,
        day, month, status: "pending", reservedTokens, leaseUntil,
      });
      await tx.execute(sql`
        INSERT INTO recording_usage_monthly
          (user_id, user_type, month, requests, charged_tokens, reserved_tokens, current_day, daily_requests)
        VALUES
          (${owner.id}, ${owner.type}, ${month}, 1, 0, ${reservedTokens}, ${day}, 1)
        ON DUPLICATE KEY UPDATE
          requests = requests + 1,
          reserved_tokens = reserved_tokens + VALUES(reserved_tokens),
          daily_requests = CASE
            WHEN current_day = VALUES(current_day) THEN daily_requests + 1
            WHEN VALUES(current_day) > current_day THEN 1
            ELSE daily_requests
          END,
          current_day = CASE
            WHEN VALUES(current_day) > current_day THEN VALUES(current_day)
            ELSE current_day
          END
      `);
      return { lease: { owner, id: Number(insert.insertId), attempt: 1, charged: 0 }, plan } as const;
    });
  } catch (error) {
    await recordRefusalFromError(owner, error);
    throw error;
  }
}

const leaseScope = (lease: RecordingLease) => and(ownerScope(lease.owner), eq(recordingRequests.id, lease.id),
  eq(recordingRequests.attempt, lease.attempt), eq(recordingRequests.status, "pending"));

/** Settle speech and reserve the next provider stage without giving another request its balance. */
export async function advanceRecording<T>(lease: RecordingLease, settings: Record<string, string>, stageTokens: number, planTokens: TokenPlan<T>) {
  try {
    return await getDb().transaction(async tx => {
      await lockOwner(tx, lease.owner);
      const [row] = await tx.select().from(recordingRequests).where(leaseScope(lease));
      if (!row) throw new TRPCError({ code: "CONFLICT", message: RECORDING_UNAVAILABLE, cause: TRY_AGAIN });
      const limits = recordingLimits(settings, lease.owner);
      const usage = await monthUsage(tx, lease.owner, row.month, row.day, settings);
      const remaining = limits.tokens - usage.chargedTokens - usage.reservedTokens + row.reservedTokens - stageTokens;
      assertRecordingTokens(limits.tokens, remaining, 0);
      const { reservedTokens, plan } = planTokens(remaining);
      assertRecordingTokens(limits.tokens, remaining, reservedTokens);
      await tx.update(recordingRequests)
        .set({ reservedTokens, chargedTokens: row.chargedTokens + stageTokens }).where(leaseScope(lease));
      await adjustMonthlyCounters(tx, lease.owner, row.month, stageTokens, reservedTokens - row.reservedTokens);
      return plan;
    });
  } catch (error) {
    await recordRefusalFromError(lease.owner, error);
    throw error;
  }
}

export async function settleRecording(lease: RecordingLease, tokens: number | null, response?: ParseResponse) {
  await getDb().transaction(async (tx) => {
    await lockOwner(tx, lease.owner);
    await writeSettlement(tx, lease, tokens, response);
  });
}

async function writeSettlement(tx: Tx, lease: RecordingLease, tokens: number | null, response?: ParseResponse) {
  const [active] = await tx
    .select({ month: recordingRequests.month, reservedTokens: recordingRequests.reservedTokens })
    .from(recordingRequests)
    .where(leaseScope(lease))
    .limit(1);
  if (!active) return;
  const chargedDelta = tokens === null ? active.reservedTokens : tokens;
  // A provider may still bill the reserved amount after an uncertain failure.
  await tx.update(recordingRequests).set({
    status: response ? "done" : "failed", reservedTokens: 0,
    chargedTokens: sql`${recordingRequests.chargedTokens} + ${chargedDelta}`,
    classificationLogId: response?.classificationLogId,
    reply: response ? { ...response, text: undefined } : null,
  }).where(leaseScope(lease));
  await adjustMonthlyCounters(tx, lease.owner, active.month, chargedDelta, -active.reservedTokens);
}

/** Publish the reading, any question, and the replay response together under the current lease. */
export async function completeRecording(lease: RecordingLease, tokens: number, persist: (tx: Tx) => Promise<ParseResponse>) {
  return getDb().transaction(async tx => {
    await lockOwner(tx, lease.owner);
    const [active] = await tx.select({ id: recordingRequests.id }).from(recordingRequests).where(leaseScope(lease));
    if (!active) throw new TRPCError({ code: "CONFLICT", message: RECORDING_UNAVAILABLE, cause: TRY_AGAIN });
    const response = await persist(tx);
    await writeSettlement(tx, lease, tokens, response);
    return response;
  });
}
