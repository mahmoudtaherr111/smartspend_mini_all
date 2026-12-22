/**
 * Tells the admins what failed on which Google project (decision 0088), the moment it happens and without the
 * background jobs: the project's name, the kind of fault, its load then, Google's own words, and what to do. One alert
 * per project and kind an hour (a refused key: a day); the same fault on several projects at once is one alert about
 * Google or the settings, not one per key.
 */
import { faultFromReason, VOICE_FAULTS, type VoiceFaultCode } from "../../../../contracts/voice-faults";
import { createLogger } from "../../../lib/log";
import { notifyAdmins } from "../../admin-alerts";
import { countFault, faultsIn, lineStatsSince, SAFE_CALLS_PER_PROJECT, SLOT_MS, slotOf } from "./line-stats";

const log = createLogger("voice-faults");

const HOUR_S = 3600;
/** The same fault on this many projects within half an hour is not about a key. */
export const WIDESPREAD = 3;

/** What the engine said when a project failed a call: quota and key refusals, or any other `fault`. */
export interface ProjectFailure {
  kind: "quota" | "key" | "fault";
  /** The engine's short reason: `provider_quota`, `setup_timeout`, `http_503`… */
  reason: string;
  /** The provider's own words. */
  detail?: string;
}

/** The project as it was when it failed, the failed call included. */
export interface ProjectLoad {
  id: string;
  label: string;
  inUse: number;
  maxCalls: number;
  input: number;
  inputTpm: number;
}

/** The quiet period of a project's refused key, ended when the key is changed or works. */
export const keyAlert = (projectId: string) => `voice-fault:${projectId}:key`;

/** A quota refusal is about open calls, tokens this minute, or something outside this server, by the project's load. */
export function faultCode(failure: ProjectFailure, load: ProjectLoad): VoiceFaultCode {
  if (failure.kind !== "quota") return faultFromReason(failure.reason);
  if (load.inputTpm > 0 && load.input >= load.inputTpm * 0.8) return "quota_tokens";
  return load.inUse >= SAFE_CALLS_PER_PROJECT ? "quota_sessions" : "quota_other";
}

/** The provider's words fit for an alert: one line, short, and never a key. */
export function safeDetail(detail: string | undefined): string {
  return (detail ?? "")
    .replace(/\b(AIza|AQ\.)[\w.-]+/g, "[key]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

const num = (n: number) => n.toLocaleString("en-US");
const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));

/** Counts the fault and alerts the admins; `pausedMs` is how long new calls prefer other projects. */
export async function reportFault(
  load: ProjectLoad,
  failure: ProjectFailure,
  pausedMs = 0,
  now = Date.now(),
  notify: typeof notifyAdmins = notifyAdmins,
): Promise<VoiceFaultCode> {
  const code = faultCode(failure, load);
  const words = VOICE_FAULTS[code];
  const detail = safeDetail(failure.detail);
  log.warn({ event: "voice.project_fault", projectId: load.id, code, reason: failure.reason, inUse: load.inUse, input: load.input }, "A Google project failed a call");
  await countFault(code, load.id, now);
  const same = faultsIn(await lineStatsSince(new Date(slotOf(now).getTime() - SLOT_MS))).filter((f) => f.code === code);
  const projects = new Set([...same.map((f) => f.project), load.id]);
  const google = detail ? ` رد جوجل: «\u2068${detail}\u2069».` : "";
  if (code !== "key" && projects.size >= WIDESPREAD) {
    await notify(
      `${words.title} على ${num(projects.size)} مفاتيح`,
      `نفس العطل ظهر على ${num(projects.size)} مشاريع في آخر نص ساعة، فالمشكلة غالبًا مش في مفتاح واحد. ${words.meaning} ${words.action} (الكود: ${failure.reason})${google}`,
      `voice-fault:all:${code}`,
      HOUR_S,
    );
    return code;
  }
  const times = same.filter((f) => f.project === load.id).reduce((n, f) => n + f.count, 0);
  const seats = `كان عليه ${num(load.inUse)} من ${num(load.maxCalls)} مكالمات، و${num(load.input)} توكن في آخر دقيقة.`;
  const effect = pausedMs > 0 ? ` المكالمات الجديدة بتروح لغيره حوالي ${num(minutes(pausedMs))} دقيقة.` : "";
  await notify(
    `«${load.label}»: ${words.title}`,
    `${words.meaning} ${seats}${effect}${times > 1 ? ` حصل ${num(times)} مرات في آخر نص ساعة.` : ""} ${words.action} (الكود: ${failure.reason})${google}`,
    code === "key" ? keyAlert(load.id) : `voice-fault:${load.id}:${code}`,
    code === "key" ? 24 * HOUR_S : HOUR_S,
  );
  return code;
}
