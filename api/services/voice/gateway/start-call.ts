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
  type VoiceEntitlements,
  type AnalysisLevel,
  type ThinkingLevel,
  type VoiceEntitlementUser,
} from "../../entitlements/voice";
import { voiceGender } from "../brain/voices";
import { pickPersona, savedPersona } from "../../personas/choice";
import { personaForVoiceGender, type PersonaId } from "../../personas";
import { getSystemSettings } from "../../../lib/settings-cache";
import { assertDailyVoiceCost } from "../../../lib/feature-switches";
import { admitToProject, callsOnUnpaid, isVoiceStaff, loadVoiceProjects, releaseProjectSeat } from "./projects";
import { countLine } from "./line-stats";
import { alertOnRefusal, expectedWaitSeconds, leaveWaitList } from "./line-watch";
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
  | {
      kind: "blocked";
      reason: string;
      message: string;
      /** The lines are busy: about how long until one is free, and the user may ask to be told (`voice.notifyWhenFree`). */
      retryAfterSeconds?: number;
      canNotify?: boolean;
    }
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
  user_busy: "عندك مكالمة مفتوحة بالفعل على جهاز تاني. اقفلها الأول، أو استنى دقيقة لو كانت قفلت لوحدها.",
};

/** The user's limits for a call; while a free project may take it, the dollar caps do not stop it (decision 0087). */
export async function callEntitlements(user: VoiceEntitlementUser): Promise<{ entitlements: VoiceEntitlements; freeOnly: boolean }> {
  const entitlements = await getVoiceEntitlements(user);
  const capped = entitlements.blockedReason === "daily_cost_cap" || entitlements.blockedReason === "monthly_cost_cap";
  if (!capped || (await dollarCapsHold(user.role))) return { entitlements, freeOnly: false };
  return { entitlements: await getVoiceEntitlements(user, new Date(), { costCaps: false }), freeOnly: true };
}

/** Whether the plans' dollar caps end the calls of somebody of this role: not while a free Google project can take them (decision 0087). */
export async function dollarCapsHold(role?: string | null): Promise<boolean> {
  const settings = await getSystemSettings();
  if (!freeSkipsCostCaps(settings) || !callsOnUnpaid(settings, isVoiceStaff(role))) return true;
  return !(await loadVoiceProjects()).some((project) => project.free);
}

const freeSkipsCostCaps = (settings: Record<string, string>) => settings.voice_free_project_cost_caps !== "true";

/** "دقيقة تقريبًا": the wait in words, rounded up, for a line that is busy. */
export function waitWords(seconds: number): string {
  if (seconds <= 45) return "أقل من دقيقة";
  const minutes = Math.ceil(seconds / 60);
  if (minutes === 1) return "دقيقة تقريبًا";
  return minutes === 2 ? "دقيقتين تقريبًا" : `${minutes} دقايق تقريبًا`;
}

/** Refusals about the lines, not the user's own limits. */
const LINE_REFUSALS = new Set(["pool_full", "provider_quota", "unavailable"]);

export async function startVoiceCall(
  user: VoiceEntitlementUser,
  input: { persona?: PersonaId; voice?: string; client: VoiceClientPlatform },
): Promise<StartCallResult> {
  const result = await tryStartCall(user, input);
  if (result.kind === "blocked") {
    countLine(`refused:${result.reason}`);
    if (LINE_REFUSALS.has(result.reason)) void alertOnRefusal().catch(() => undefined);
  }
  else void leaveWaitList(user).catch(() => undefined);
  return result;
}

async function tryStartCall(
  user: VoiceEntitlementUser,
  input: { persona?: PersonaId; voice?: string; client: VoiceClientPlatform },
): Promise<StartCallResult> {
  const { entitlements, freeOnly } = await callEntitlements(user);
  const reason = entitlements.blockedReason;
  if (reason) return { kind: "blocked", reason, message: BLOCKED_MESSAGES[reason] };

  if (!freeOnly) {
    const settings = await getSystemSettings();
    try {
      await assertDailyVoiceCost(settings);
    } catch {
      return { kind: "blocked", reason: "daily_cost_cap", message: BLOCKED_MESSAGES.daily_cost_cap };
    }
  }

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
  // A seat on one of the Google projects before anything is written (decision 0086): a full pool or a quota pause is
  // said now, not after the app has connected. The call keeps its project, renews the seat while it lives and gives
  // it back when it ends.
  const seat = { model, callId, user: { id: user.id, type: user.type } };
  const access = { plan: entitlements.plan, staff: isVoiceStaff(user.role), freeOnly };
  let admitted = await admitToProject(seat, { access });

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
      await releaseProjectSeat({ model: old.model, callId: old.id, user: { id: user.id, type: user.type } });
    }
    if (stale.length) admitted = await admitToProject(seat, { access });
  }
  if (!admitted.ok) {
    if (admitted.reason !== "pool_full" && admitted.reason !== "provider_quota")
      return { kind: "blocked", reason: admitted.reason, message: BLOCKED_MESSAGES[admitted.reason] };
    const wait = admitted.retryAfterMs
      ? Math.ceil(admitted.retryAfterMs / 1000)
      : await expectedWaitSeconds(admitted.inUse).catch(() => 60);
    return {
      kind: "blocked",
      reason: admitted.reason,
      message: `كل الخطوط مشغولة دلوقتي. غالبًا هيفضى خط خلال ${waitWords(wait)}، وتقدر تكمل بالكتابة في الشات.`,
      retryAfterSeconds: wait,
      canNotify: true,
    };
  }
  const { project } = admitted;
  const costBudgetUsd = project.free && freeSkipsCostCaps(await getSystemSettings()) ? null : entitlements.costBudgetUsd;

  try {
    await db.insert(voiceCalls).values({
      id: callId,
      userId: user.id,
      userType: user.type,
      status: "starting",
      engine: "gemini_live",
      model,
      project: project.id,
      voice: voiceName,
      persona,
      client: input.client,
      month: entitlements.month,
      maxSeconds: entitlements.allowedCallSeconds,
    });
  } catch (error) {
    await releaseProjectSeat(seat);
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
    costBudgetUsd,
    client: input.client,
  };
  try {
    await putTicket(ticket, payload);
  } catch (error) {
    await releaseProjectSeat(seat);
    await db
      .update(voiceCalls)
      .set({ status: "failed", endReason: "server", endedAt: new Date(), memoryStatus: "empty" })
      .where(eq(voiceCalls.id, callId));
    throw error;
  }
  countLine("started", project.id);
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
