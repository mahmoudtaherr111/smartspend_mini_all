/** What the plans page needs to say its limits in recordings, minutes and messages (api/lib/plan-catalog.ts). */
import { PLAN_IDS, type PlanId } from "../../contracts/plan-features";
import { recordingOutputCap } from "../lib/ai-usage-policy";
import type { PlanCosts } from "../lib/plan-catalog";
import { ordinaryReadingReserve } from "./recording/read-sentence";
import { callMinuteUsd, chatMessageEgp, everyoneRecordingTokens } from "./usual-costs";
import { dollarCapsHold } from "./voice/gateway/start-call";

export async function loadPlanCosts(settings: Record<string, string>): Promise<PlanCosts> {
  const [recordingTokens, minuteUsd, messageEgp, capsHold] = await Promise.all([
    everyoneRecordingTokens(),
    callMinuteUsd(),
    chatMessageEgp(),
    dollarCapsHold().catch(() => true),
  ]);
  return {
    readingReserve: Object.fromEntries(
      PLAN_IDS.map((plan) => [plan, ordinaryReadingReserve(settings, recordingOutputCap(settings, plan))]),
    ) as Record<PlanId, number>,
    recordingTokens,
    callMinuteUsd: capsHold ? minuteUsd : null,
    chatMessageEgp: messageEgp,
  };
}
