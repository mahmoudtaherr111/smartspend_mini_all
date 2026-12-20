/**
 * Starting a call: decide whether the user may, write the call's row, and hand the app a single-use ticket for
 * the socket. The session token never goes into a WebSocket URL; the ticket lives 60 seconds and opens one call.
 */
import { randomBytes, randomUUID } from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import { voiceCalls } from "../../../../db/schema";
import type { VoiceClientPlatform } from "../../../../contracts/voice-protocol";
import { executeSlidingWindowRateLimit } from "../../../lib/redis-client";
import { mapModelName } from "../../../lib/model-mapper";
import { db } from "../../../queries/connection";
import {
  getVoiceEntitlements,
  type AnalysisLevel,
  type ThinkingLevel,
  type VoiceEntitlementUser,
} from "../../entitlements/voice";
import { voiceGender } from "../brain/voices";
import { pickPersona, savedPersona } from "../../personas/choice";
import { personaForVoiceGender, type PersonaId } from "../../personas";
import { getSystemSettings } from "../../../lib/settings-cache";
import { admissionLimits, admitCall, releaseCall } from "./admission";
import { closeAbandonedCalls } from "./persistence";
import { callStateAvailable, deleteCallState, putTicket } from "./store";

export interface TicketPayload {
  callId: string;
  userId: number;
  userType: "oauth" | "local";
  plan: string;
  role: string;
  model: string;
  voiceName: string;
  /** The assistant on the call (decision 0085); missing on tickets written before it. */
  persona?: PersonaId;
  laughter?: boolean;
  thinkingLevel: ThinkingLevel;
  languageCode?: string;
  vocabulary?: string[];
  silenceMs?: number;
  /** Deep analysis allowed in this call (the plan's level and count). */
  analysis?: { maxLevel: AnalysisLevel; perCall: number };
  searchesPerDay?: number;
  maxSeconds: number;
  costBudgetUsd: number | null;
  client: VoiceClientPlatform;
}

export type StartCallResult =
  | { kind: "blocked"; reason: string; message: string }
  | {
      kind: "ok";
      callId: string;
      ticket: string;
      maxSeconds: number;
      remainingSeconds: number;
      voice: string;
      persona: PersonaId;
    };

const BLOCKED_MESSAGES: Record<string, string> = {
  disabled: "المكالمة الصوتية مش متاحة في باقتك الحالية.",
  kill_switch: "المكالمة الصوتية متوقفة مؤقتاً. تقدر تكمل بالكتابة في الشات.",
  month_used: "خلصت دقايق المكالمات بتاعة الشهر ده.",
  daily_calls: "وصلت لعدد المكالمات المسموح النهارده. تقدر تكلمني بكرة، أو تكمل بالكتابة في الشات.",
  daily_cost_cap: "وصلت لحد المكالمات النهارده. تقدر تكمل بالكتابة في الشات، أو تكلمني بكرة.",
  monthly_cost_cap: "وصلت لحد المكالمات بتاع الشهر ده. تقدر تكمل بالكتابة في الشات.",
  monthly_tokens: "وصلت لحد المكالمات بتاع الشهر ده. تقدر تكمل بالكتابة في الشات.",
  rate_limited: "بدأت مكالمات كتير ورا بعض. استنى دقيقة وجرب تاني.",
  unavailable: "المكالمة مش متاحة دلوقتي. جرب بعد شوية.",
  pool_full: "كل الخطوط مشغولة دلوقتي. جرب كمان دقيقة، أو كمل بالكتابة في الشات.",
  user_busy: "عندك مكالمة مفتوحة بالفعل على جهاز تاني. اقفلها الأول، أو استنى دقيقة لو كانت قفلت لوحدها.",
  provider_quota: "المكالمات وصلت لحد الاستخدام المسموح دلوقتي. جرب بعد شوية، أو كمل بالكتابة في الشات.",
};

export async function startVoiceCall(
  user: VoiceEntitlementUser,
  input: { persona?: PersonaId; voice?: string; client: VoiceClientPlatform },
): Promise<StartCallResult> {
  const entitlements = await getVoiceEntitlements(user);
  const reason = entitlements.blockedReason;
  if (reason) return { kind: "blocked", reason, message: BLOCKED_MESSAGES[reason] };

  const limit = await executeSlidingWindowRateLimit(`voice:start:${user.type}:${user.id}`, 12, 10 * 60_000);
  if (!limit.allowed) return { kind: "blocked", reason: "rate_limited", message: BLOCKED_MESSAGES.rate_limited };
  if (!(await callStateAvailable())) return { kind: "blocked", reason: "unavailable", message: BLOCKED_MESSAGES.unavailable };

  await closeAbandonedCalls({ userId: user.id, userType: user.type });

  const callId = `vc_${randomUUID().replace(/-/g, "")}`;
  // The assistant asked for, else the user's own, else the first the admin has on; an app build that still sends a
  // voice gets the assistant of that voice's gender.
  const requested = input.persona ?? (input.voice ? personaForVoiceGender(voiceGender(input.voice)) : null);
  const persona = pickPersona(requested, await savedPersona(user.id, user.type), entitlements.personas);
  const voiceName = entitlements.personas.voices[persona];
  const model = mapModelName(entitlements.model);
  // A seat in the model's shared pool before anything is written: a full pool or a quota pause is said now, not after
  // the app has connected. The call renews the seat while it lives and gives it back when it ends.
  const seat = { pool: model, callId, user: { id: user.id, type: user.type } };
  let admitted = await admitCall(seat, admissionLimits(await getSystemSettings(), model));

  // The user's other call dropped (reconnecting) or never connected (starting): it is ended here and its server told
  // through a tombstone, so it lets go at its next checkpoint instead of running on.
  if (!admitted.ok && admitted.reason === "user_busy") {
    const stale = await db
      .select({ id: voiceCalls.id, model: voiceCalls.model })
      .from(voiceCalls)
      .where(
        and(
          eq(voiceCalls.userId, user.id),
          eq(voiceCalls.userType, user.type),
          inArray(voiceCalls.status, ["starting", "reconnecting"]),
        ),
      );
    for (const old of stale) {
      await deleteCallState(old.id).catch(() => undefined);
      await db
        .update(voiceCalls)
        .set({ status: "ended", endReason: "device_switched", endedAt: new Date() })
        .where(and(eq(voiceCalls.id, old.id), inArray(voiceCalls.status, ["starting", "reconnecting"])));
      await releaseCall({ pool: old.model, callId: old.id, user: { id: user.id, type: user.type } });
    }
    if (stale.length) admitted = await admitCall(seat, admissionLimits(await getSystemSettings(), model));
  }
  if (!admitted.ok) return { kind: "blocked", reason: admitted.reason, message: BLOCKED_MESSAGES[admitted.reason] };

  try {
    await db.insert(voiceCalls).values({
      id: callId,
      userId: user.id,
      userType: user.type,
      status: "starting",
      engine: "gemini_live",
      model,
      voice: voiceName,
      persona,
      client: input.client,
      month: entitlements.month,
      maxSeconds: entitlements.allowedCallSeconds,
    });
  } catch (error) {
    await releaseCall(seat);
    throw error;
  }

  const ticket = `tk_${randomBytes(24).toString("base64url")}`;
  const payload: TicketPayload = {
    callId,
    userId: user.id,
    userType: user.type,
    plan: entitlements.plan,
    role: String(user.role ?? "user"),
    model,
    voiceName,
    persona,
    laughter: entitlements.personas.laughter,
    thinkingLevel: entitlements.thinkingLevel,
    languageCode: entitlements.languageCode,
    vocabulary: entitlements.vocabulary,
    silenceMs: entitlements.silenceMs,
    analysis: entitlements.analysis,
    searchesPerDay: entitlements.searchesPerDay,
    maxSeconds: entitlements.allowedCallSeconds,
    costBudgetUsd: entitlements.costBudgetUsd,
    client: input.client,
  };
  try {
    await putTicket(ticket, payload);
  } catch (error) {
    await releaseCall(seat);
    await db
      .update(voiceCalls)
      .set({ status: "failed", endReason: "server", endedAt: new Date(), memoryStatus: "empty" })
      .where(eq(voiceCalls.id, callId));
    throw error;
  }
  return {
    kind: "ok",
    callId,
    ticket,
    maxSeconds: entitlements.allowedCallSeconds,
    remainingSeconds: entitlements.remainingSecondsThisMonth,
    voice: voiceName,
    persona,
  };
}
