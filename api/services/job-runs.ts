/**
 * What the background jobs did: each run that took its lock is written to `scheduled_job_runs` (start, duration, and on
 * failure the error's class, never its message, which can carry a query's values), and the console reads the last day.
 *
 * Writing a run must never break the job: before the table's migration is applied, or with the database briefly gone,
 * the write fails quietly and is reported once per process.
 */
import os from "node:os";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { scheduledJobRuns } from "../../db/schema";
import { businessDateKey, businessTimeLabel, parseBusinessInstant, shiftMonthKey } from "../lib/app-time";
import { createLogger } from "../lib/log";
import { db } from "../queries/connection";
import { addDays } from "./coach/schedule";

const log = createLogger("job-runs");
const HOST = os.hostname().slice(0, 120);
const schedules = new Map<string, string>();
let warned = false;

/** Called by `scheduleProtectedJob` on every process, crons on or off, so any process can say what should run. */
export function registerJobSchedule(jobName: string, expression: string): void {
  schedules.set(jobName, expression);
}

/** The error's class: a name or a driver code, never the message. */
export function errorClass(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  const name = (error as { name?: unknown })?.name;
  return String(typeof code === "string" && code ? code : typeof name === "string" && name ? name : "Error").slice(0, 120);
}

export async function recordJobRun(run: {
  jobName: string;
  startedAt: Date;
  durationMs: number;
  status?: "ok" | "failed" | "interrupted";
  error?: unknown;
}): Promise<void> {
  const status = run.error !== undefined ? "failed" : (run.status ?? "ok");
  try {
    await db.insert(scheduledJobRuns).values({
      jobName: run.jobName.slice(0, 80),
      startedAt: run.startedAt,
      durationMs: Math.max(0, Math.round(run.durationMs)),
      status,
      errorName: run.error === undefined ? null : errorClass(run.error),
      host: HOST,
    });
  } catch (error) {
    if (!warned) {
      warned = true;
      log.warn({ event: "job_runs.write_failed", job: run.jobName, err: error }, "A job run could not be recorded (is the migration applied?)");
    }
  }
}

/**
 * Minutes between two runs of a cron expression, for the patterns this server uses: every N minutes, fixed-minute
 * hourly, daily (including hour-window jobs), weekly and monthly. Null for anything else, so the console does not guess.
 */
export function cronIntervalMinutes(expression: string): number | null {
  const [minute, hour, dayOfMonth, month, dayOfWeek] = expression.trim().split(/\s+/);
  if (month !== "*") return null;
  if (minute === "*" && hour === "*") return 1;
  const every = /^\*\/(\d+)$/.exec(minute ?? "");
  if (every && hour === "*" && dayOfMonth === "*" && dayOfWeek === "*") return Number(every[1]);
  if (/^\d+$/.test(minute ?? "") && hour === "*" && dayOfMonth === "*" && dayOfWeek === "*") return 60;
  if ((minute === "*" || every) && /^\d+-\d+$/.test(hour ?? "") && dayOfMonth === "*" && dayOfWeek === "*") return 24 * 60;
  if (!/^\d+$/.test(minute ?? "") || !/^\d+$/.test(hour ?? "")) return null;
  if (dayOfMonth === "*" && dayOfWeek === "*") return 24 * 60;
  if (dayOfMonth === "*" && /^\d$/.test(dayOfWeek ?? "")) return 7 * 24 * 60;
  if (/^\d+$/.test(dayOfMonth ?? "") && dayOfWeek === "*") return 31 * 24 * 60;
  return null;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * Latest scheduled Cairo fire time at or before `now` for fixed-minute hourly, daily, daily hour-window, weekly and
 * monthly cron expressions. Returns null for continuous schedules that retry within minutes on their own.
 */
export function lastScheduledFireAt(expression: string, now = new Date()): Date | null {
  const [minuteStr, hourStr, domStr, monthStr, dowStr] = expression.trim().split(/\s+/);
  if (monthStr !== "*") return null;
  const label = businessTimeLabel(now); // YYYY-MM-DD HH:mm
  const today = label.slice(0, 10);
  const hourNow = Number(label.slice(11, 13));
  const minuteNow = Number(label.slice(14, 16));

  const hourRange = /^(\d+)-(\d+)$/.exec(hourStr ?? "");
  const stepMatch = /^\*\/(\d+)$/.exec(minuteStr ?? "");
  const minuteStep = minuteStr === "*" ? 1 : stepMatch ? Number(stepMatch[1]) : null;
  if (hourRange && minuteStep !== null && minuteStep > 0 && domStr === "*" && dowStr === "*") {
    const startHour = Number(hourRange[1]);
    const endHour = Number(hourRange[2]);
    if (hourNow >= startHour && hourNow <= endHour) {
      const flooredMinute = Math.floor(minuteNow / minuteStep) * minuteStep;
      return parseBusinessInstant(`${today}T${pad2(hourNow)}:${pad2(flooredMinute)}`);
    }
    const lastMinuteInHour = Math.floor(59 / minuteStep) * minuteStep;
    const day = hourNow > endHour ? today : addDays(today, -1);
    return parseBusinessInstant(`${day}T${pad2(endHour)}:${pad2(lastMinuteInHour)}`);
  }

  if (!/^\d+$/.test(minuteStr ?? "")) return null;
  const minute = Number(minuteStr);

  if (hourStr === "*" && domStr === "*" && dowStr === "*") {
    const thisHour = parseBusinessInstant(`${today}T${pad2(hourNow)}:${pad2(minute)}`);
    return thisHour.getTime() <= now.getTime() ? thisHour : new Date(thisHour.getTime() - 3_600_000);
  }
  if (!/^\d+$/.test(hourStr ?? "")) return null;
  const hour = Number(hourStr);

  if (domStr === "*" && dowStr === "*") {
    const todayFire = parseBusinessInstant(`${today}T${pad2(hour)}:${pad2(minute)}`);
    return todayFire.getTime() <= now.getTime() ? todayFire : parseBusinessInstant(`${addDays(today, -1)}T${pad2(hour)}:${pad2(minute)}`);
  }
  if (domStr === "*" && /^\d$/.test(dowStr ?? "")) {
    const targetDow = Number(dowStr) % 7;
    const todayDow = new Date(`${today}T12:00:00Z`).getUTCDay();
    const diff = (todayDow - targetDow + 7) % 7;
    const candidateDay = addDays(today, -diff);
    const candidate = parseBusinessInstant(`${candidateDay}T${pad2(hour)}:${pad2(minute)}`);
    return candidate.getTime() <= now.getTime()
      ? candidate
      : parseBusinessInstant(`${addDays(candidateDay, -7)}T${pad2(hour)}:${pad2(minute)}`);
  }
  if (/^\d+$/.test(domStr ?? "") && dowStr === "*") {
    const dom = Number(domStr);
    const monthKey = today.slice(0, 7);
    const candidate = parseBusinessInstant(`${monthKey}-${pad2(dom)}T${pad2(hour)}:${pad2(minute)}`);
    if (candidate.getTime() <= now.getTime()) return candidate;
    const prevMonth = shiftMonthKey(monthKey, -1);
    return parseBusinessInstant(`${prevMonth}-${pad2(dom)}T${pad2(hour)}:${pad2(minute)}`);
  }
  return null;
}

/** Wait between automatic catch-up retries after a failure, and maximum failed attempts per missed fire. */
export const CATCH_UP_FAILURE_COOLDOWN_MS = 6 * 60 * 60 * 1000;
export const CATCH_UP_MAX_FAILURES = 3;

/**
 * Checks fixed-schedule jobs against their last successful run and invokes any whose latest scheduled fire time was
 * missed while the server was down or busy. Uses the caller's lock runner so multiple replicas never double-run.
 * Backs off after failures (6 hours between retries, at most 3 failures per missed schedule) while immediately
 * resuming runs that stopped cleanly during shutdown (`status = 'interrupted'`).
 */
export async function catchUpMissedJobs(
  now: Date,
  runners: Map<string, () => Promise<unknown>>,
  runJob: (jobName: string, task: () => Promise<unknown>) => Promise<boolean>,
): Promise<string[]> {
  let firstRow: Array<{ at: Date | null }> = [];
  let lastOkRows: Array<{ jobName: string; at: Date | null }> = [];
  try {
    [firstRow, lastOkRows] = await Promise.all([
      db.select({ at: sql<Date | null>`MIN(${scheduledJobRuns.startedAt})` }).from(scheduledJobRuns),
      db
        .select({ jobName: scheduledJobRuns.jobName, at: sql<Date | null>`MAX(${scheduledJobRuns.startedAt})` })
        .from(scheduledJobRuns)
        .where(eq(scheduledJobRuns.status, "ok"))
        .groupBy(scheduledJobRuns.jobName),
    ]);
  } catch (err) {
    log.warn({ event: "job_runs.catch_up_read_failed", err }, "Could not inspect job history for missed runs");
    return [];
  }
  const recordingSince = firstRow[0]?.at ? new Date(firstRow[0].at).getTime() : null;
  const lastOkByName = new Map(
    lastOkRows
      .filter((row) => row.at !== null)
      .map((row) => [row.jobName, new Date(row.at!).getTime()]),
  );
  const caughtUp: string[] = [];
  for (const [jobName, schedule] of schedules) {
    if (jobName === "job-catch-up") continue;
    const runner = runners.get(jobName);
    if (!runner) continue;
    const lastFire = lastScheduledFireAt(schedule, now);
    if (!lastFire) continue;
    const lastOk = lastOkByName.get(jobName) ?? null;
    if (lastOk !== null && lastOk >= lastFire.getTime()) continue;
    if (lastOk === null && (recordingSince === null || recordingSince >= lastFire.getTime())) continue;
    // Skip re-running a fixed daily evening check outside its normal evening window.
    if (jobName === "smart-activity-notifications") {
      const hourNow = Number(businessDateKey(now) ? businessTimeLabel(now).slice(11, 13) : "0");
      if (hourNow < 20 || hourNow > 21) continue;
    }
    const failureSince = new Date(Math.max(lastOk ?? 0, lastFire.getTime() - 60_000));
    const recentFailures = await db
      .select({ startedAt: scheduledJobRuns.startedAt })
      .from(scheduledJobRuns)
      .where(
        and(
          eq(scheduledJobRuns.jobName, jobName),
          eq(scheduledJobRuns.status, "failed"),
          gte(scheduledJobRuns.startedAt, failureSince),
        ),
      )
      .orderBy(desc(scheduledJobRuns.startedAt))
      .limit(CATCH_UP_MAX_FAILURES);
    if (recentFailures.length >= CATCH_UP_MAX_FAILURES) continue;
    const latestFailureAt = recentFailures[0]?.startedAt ? new Date(recentFailures[0].startedAt).getTime() : null;
    if (latestFailureAt !== null && now.getTime() - latestFailureAt < CATCH_UP_FAILURE_COOLDOWN_MS) continue;
    try {
      const ran = await runJob(jobName, runner);
      if (ran) caughtUp.push(jobName);
    } catch (err) {
      log.error({ event: "job_runs.catch_up_failed", jobName, err }, "A caught-up scheduled job failed");
    }
  }
  if (caughtUp.length > 0) {
    log.info({ event: "job_runs.catch_up", caughtUp }, "Caught up missed scheduled jobs");
  }
  return caughtUp;
}

export interface JobOverview {
  jobName: string;
  schedule: string | null;
  intervalMinutes: number | null;
  lastStartedAt: Date | null;
  lastStatus: string | null;
  lastErrorName: string | null;
  lastDurationMs: number | null;
  lastOkAt: Date | null;
  runs24h: number;
  failures24h: number;
  /** No successful run for more than twice the interval (at least an hour), counted from when recording began. */
  late: boolean;
}

/** Every scheduled job and every job that ran in the last 45 days, with its last run and its last day. */
export async function loadJobOverview(now = new Date()): Promise<{ jobs: JobOverview[]; recorded: boolean }> {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  let stats: Array<{ jobName: string; runs: number; failures: number }> = [];
  let latest: Array<{ jobName: string; startedAt: Date; status: string; errorName: string | null; durationMs: number }> = [];
  let lastOk: Array<{ jobName: string; at: Date | null }> = [];
  let first: Array<{ at: Date | null }> = [];
  try {
    [stats, latest, lastOk, first] = await Promise.all([
      db
        .select({
          jobName: scheduledJobRuns.jobName,
          runs: sql<number>`COUNT(*)`,
          failures: sql<number>`SUM(CASE WHEN ${scheduledJobRuns.status} = 'failed' THEN 1 ELSE 0 END)`,
        })
        .from(scheduledJobRuns)
        .where(gte(scheduledJobRuns.startedAt, since))
        .groupBy(scheduledJobRuns.jobName),
      db
        .select({ jobName: scheduledJobRuns.jobName, startedAt: scheduledJobRuns.startedAt, status: scheduledJobRuns.status, errorName: scheduledJobRuns.errorName, durationMs: scheduledJobRuns.durationMs })
        .from(scheduledJobRuns)
        .where(sql`${scheduledJobRuns.id} IN (SELECT MAX(id) FROM scheduled_job_runs GROUP BY job_name)`)
        .orderBy(desc(scheduledJobRuns.startedAt)),
      db
        .select({ jobName: scheduledJobRuns.jobName, at: sql<Date | null>`MAX(${scheduledJobRuns.startedAt})` })
        .from(scheduledJobRuns)
        .where(and(eq(scheduledJobRuns.status, "ok")))
        .groupBy(scheduledJobRuns.jobName),
      db.select({ at: sql<Date | null>`MIN(${scheduledJobRuns.startedAt})` }).from(scheduledJobRuns),
    ]);
  } catch {
    return { jobs: [...schedules].map(([jobName, schedule]) => emptyJob(jobName, schedule)), recorded: false };
  }

  // A job is late only when recording has been on long enough to have seen it run: right after this table appears, a
  // monthly job has simply not come round yet.
  const recordingSince = first[0]?.at ? new Date(first[0].at).getTime() : now.getTime();
  const names = new Set([...schedules.keys(), ...latest.map((row) => row.jobName)]);
  const jobs = [...names].sort().map((jobName): JobOverview => {
    const schedule = schedules.get(jobName) ?? null;
    const intervalMinutes = schedule ? cronIntervalMinutes(schedule) : null;
    const last = latest.find((row) => row.jobName === jobName);
    const ok = lastOk.find((row) => row.jobName === jobName)?.at ?? null;
    const okAt = ok ? new Date(ok) : null;
    const counts = stats.find((row) => row.jobName === jobName);
    const graceMinutes = intervalMinutes === null ? null : intervalMinutes >= 7 * 24 * 60 ? 24 * 60 : Math.min(intervalMinutes, 120);
    const allowedGap = intervalMinutes === null || graceMinutes === null ? null : Math.max(intervalMinutes + graceMinutes, 60) * 60_000;
    return {
      jobName,
      schedule,
      intervalMinutes,
      lastStartedAt: last ? new Date(last.startedAt) : null,
      lastStatus: last?.status ?? null,
      lastErrorName: last?.errorName ?? null,
      lastDurationMs: last?.durationMs ?? null,
      lastOkAt: okAt,
      runs24h: Number(counts?.runs ?? 0),
      failures24h: Number(counts?.failures ?? 0),
      late: allowedGap !== null && schedule !== null && now.getTime() - Math.max(okAt?.getTime() ?? 0, recordingSince) > allowedGap,
    };
  });
  return { jobs, recorded: true };
}

function emptyJob(jobName: string, schedule: string): JobOverview {
  return { jobName, schedule, intervalMinutes: cronIntervalMinutes(schedule), lastStartedAt: null, lastStatus: null, lastErrorName: null, lastDurationMs: null, lastOkAt: null, runs24h: 0, failures24h: 0, late: false };
}
