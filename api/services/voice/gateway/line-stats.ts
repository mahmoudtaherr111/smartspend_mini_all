/**
 * Counts of what happens on the call lines (decision 0087), in quarter hours, in `voice_line_stats`: calls started,
 * refusals by reason, what failed on each project (`fault:<code>`, contracts/voice-faults.ts), and the peaks the watch samples. Counts only, never a user.
 * Counting never delays or fails a call: a write that fails is dropped with a warning.
 */
import { gte, sql } from "drizzle-orm";
import { voiceLineStats } from "../../../../db/schema";
import { isVoiceFaultCode, type VoiceFaultCode } from "../../../../contracts/voice-faults";
import { createLogger } from "../../../lib/log";
import { db } from "../../../queries/connection";

const log = createLogger("voice-lines");

export const SLOT_MS = 15 * 60_000;
export const slotOf = (now: number) => new Date(Math.floor(now / SLOT_MS) * SLOT_MS);

async function write(kind: string, project: string, value: number, mode: "add" | "max", now: number): Promise<void> {
  try {
    await db
      .insert(voiceLineStats)
      .values({ slot: slotOf(now), project, kind, value })
      .onDuplicateKeyUpdate({
        set: { value: mode === "add" ? sql`${voiceLineStats.value} + ${value}` : sql`GREATEST(${voiceLineStats.value}, ${value})` },
      });
  } catch (err) {
    log.warn({ event: "voice.line_stat_failed", kind, err }, "A line count was not written");
  }
}

/** Adds one to a count now, without waiting for it. */
export function countLine(kind: string, project = "all", now = Date.now()): void {
  void write(kind, project, 1, "add", now);
}

/** Counts one fault of a project, written before it returns, so the alert about it can read the counts. */
export const countFault = (code: VoiceFaultCode, project: string, now = Date.now()) => write(`fault:${code}`, project, 1, "add", now);

/** Raises a quarter hour's peak. */
export const peakLine = (kind: string, project: string, value: number, now = Date.now()) =>
  value > 0 ? write(kind, project, Math.round(value), "max", now) : Promise.resolve();

export interface LineStat {
  slot: Date;
  project: string;
  kind: string;
  value: number;
}

export async function lineStatsSince(since: Date): Promise<LineStat[]> {
  return db.select().from(voiceLineStats).where(gte(voiceLineStats.slot, since));
}

export interface LineSummary {
  started: number;
  refused: number;
  /** Refusals for a full line or Google's quota: calls that more projects would have carried. */
  refusedBusy: number;
  refusals: Array<{ reason: string; count: number }>;
  /** What failed on Google's side of the calls, any kind. */
  faults: number;
  moved: number;
  peakCalls: number;
}

export interface LineFault {
  slot: Date;
  project: string;
  code: VoiceFaultCode;
  count: number;
}

/** The faults among the counts, newest quarter hour first. */
export function faultsIn(stats: LineStat[]): LineFault[] {
  return stats
    .flatMap(({ slot, project, kind, value }) => {
      const code = kind.startsWith("fault:") ? kind.slice(6) : "";
      return isVoiceFaultCode(code) ? [{ slot, project, code, count: value }] : [];
    })
    .sort((a, b) => b.slot.getTime() - a.slot.getTime() || b.count - a.count);
}

/** Refusals that say the lines are short, not that the user's own limits are used up. */
const BUSY = new Set(["pool_full", "provider_quota", "unavailable"]);

export function summarizeLines(stats: LineStat[]): LineSummary {
  const sum = (kind: string) => stats.filter((s) => s.kind === kind).reduce((n, s) => n + s.value, 0);
  const refusals = new Map<string, number>();
  for (const s of stats) {
    if (!s.kind.startsWith("refused:")) continue;
    const reason = s.kind.slice(8);
    refusals.set(reason, (refusals.get(reason) ?? 0) + s.value);
  }
  return {
    started: sum("started"),
    refused: [...refusals.values()].reduce((a, b) => a + b, 0),
    refusedBusy: [...refusals].reduce((n, [reason, count]) => n + (BUSY.has(reason) ? count : 0), 0),
    refusals: [...refusals].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    faults: faultsIn(stats).reduce((n, f) => n + f.count, 0),
    moved: sum("moved"),
    peakCalls: stats.filter((s) => s.kind === "peak_calls" && s.project === "all").reduce((n, s) => Math.max(n, s.value), 0),
  };
}

/** Google's cap of open sessions a project, less two kept for reconnecting (decision 0086). */
export const SAFE_CALLS_PER_PROJECT = 5;
const ENOUGH_CALLS = 20;

/**
 * The calls a project could take at once, from what its calls really sent: 80% of its input a minute over the heaviest
 * input per call the watch saw, never above five. Null until the project has started enough calls to say.
 */
export function suggestedCalls(stats: LineStat[], projectId: string, inputTpm: number): { calls: number; perCall: number } | null {
  const own = stats.filter((s) => s.project === projectId);
  const started = own.filter((s) => s.kind === "started").reduce((n, s) => n + s.value, 0);
  const perCall = own.filter((s) => s.kind === "peak_input_per_call").reduce((n, s) => Math.max(n, s.value), 0);
  if (started < ENOUGH_CALLS || perCall <= 0 || inputTpm <= 0) return null;
  return { calls: Math.max(1, Math.min(SAFE_CALLS_PER_PROJECT, Math.floor((inputTpm * 0.8) / perCall))), perCall };
}
