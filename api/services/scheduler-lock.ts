import { recordJobRun } from "./job-runs";
import type { RowDataPacket } from "mysql2/promise";
import { jobLockConnections } from "../queries/connection";

export interface LockAcquiredRow extends RowDataPacket {
  acquired: number | null;
}

const running = new Set<Promise<unknown>>();
let stopping = false;

/**
 * For a process that is stopping: no scheduled job starts any more, and the promise resolves when the running ones have
 * ended. A job cut half way leaves work claimed by nobody (a message marked as being sent, a report half written).
 */
export async function finishScheduledJobs(): Promise<void> {
  stopping = true;
  while (running.size > 0) await Promise.allSettled([...running]);
}

/** Whether this process is stopping: a job that sends to many people ends after its present batch and is resumed later. */
export function schedulerIsStopping(): boolean {
  return stopping;
}

export interface JobFailureReport {
  done?: number;
  ok?: number;
  failed?: number;
  errors?: number;
  remaining?: number;
  templatesOk?: number;
  templatesFailed?: number;
  interrupted?: boolean;
}

export class JobPartialFailureError extends Error {
  readonly code = "JOB_PARTIAL_FAILURE";
  constructor(
    readonly jobName: string,
    readonly done: number,
    readonly failed: number,
  ) {
    super(`Job ${jobName} failed for ${failed} of ${done + failed} items`);
    this.name = "JobPartialFailureError";
  }
}

/**
 * Flags a job run as failed when items failed and either nothing succeeded or at least 10% failed.
 * Keeps transient single-item errors on large passes from waking admins unnecessarily.
 */
export function excessiveJobFailure(outcome: unknown): { done: number; failed: number } | null {
  if (!outcome || typeof outcome !== "object") return null;
  const record = outcome as Record<string, unknown>;
  if (typeof record.templatesFailed === "number" && Number.isFinite(record.templatesFailed) && record.templatesFailed > 0) {
    const templatesOk =
      typeof record.templatesOk === "number" && Number.isFinite(record.templatesOk) && record.templatesOk > 0
        ? record.templatesOk
        : 0;
    if (templatesOk === 0 || record.templatesFailed / (templatesOk + record.templatesFailed) >= 0.1) {
      return { done: templatesOk, failed: record.templatesFailed };
    }
  }
  const failedRaw =
    typeof record.failed === "number" ? record.failed : typeof record.errors === "number" ? record.errors : 0;
  if (!Number.isFinite(failedRaw) || failedRaw <= 0) return null;
  const doneRaw =
    typeof record.done === "number" ? record.done :
    typeof record.ok === "number" ? record.ok :
    typeof record.usersProcessed === "number" ? record.usersProcessed :
    typeof record.users === "number" ? record.users :
    typeof record.sent === "number" ? record.sent :
    typeof record.queued === "number" ? record.queued :
    typeof record.expiredCount === "number" ? record.expiredCount :
    typeof record.told === "number" ? record.told :
    typeof record.inserted === "number" ? record.inserted :
    0;
  const done = Number.isFinite(doneRaw) && doneRaw > 0 ? doneRaw : 0;
  if (done === 0 || failedRaw / (done + failedRaw) >= 0.1) return { done, failed: failedRaw };
  return null;
}

/** Whether a job stopped early for graceful shutdown and still has remaining work to resume after restart. */
function isJobInterrupted(outcome: unknown): boolean {
  if (!outcome || typeof outcome !== "object") return false;
  return (outcome as Record<string, unknown>).interrupted === true;
}

/**
 * Holds a MySQL advisory lock on a dedicated connection while one scheduled
 * job runs.  Every replica may register the cron expression safely; at most
 * one will execute the named job at a time.  The lock's connection comes from
 * its own pool, never from the one the job's queries use: from a shared pool,
 * jobs starting together held every connection and waited forever for more.
 */
export async function withScheduledJobLock(jobName: string, task: () => Promise<unknown>): Promise<boolean> {
  if (stopping) return false;
  const run = runLocked(jobName, task);
  running.add(run);
  return run.finally(() => running.delete(run));
}

async function runLocked(jobName: string, task: () => Promise<unknown>): Promise<boolean> {
  const connection = await jobLockConnections().getConnection();
  const lockName = `smartspend:cron:${jobName}`;
  try {
    const [rows] = await connection.query<LockAcquiredRow[]>(
      "SELECT GET_LOCK(?, 0) AS acquired",
      [lockName],
    );
    if (Number(rows[0]?.acquired) !== 1) return false;
    // Only the process that took the lock ran the job, so only it records the run (api/services/job-runs.ts).
    const startedAt = new Date();
    try {
      const outcome = await task();
      const failure = excessiveJobFailure(outcome);
      if (failure) {
        throw new JobPartialFailureError(jobName, failure.done, failure.failed);
      }
      await recordJobRun({
        jobName,
        startedAt,
        durationMs: Date.now() - startedAt.getTime(),
        status: isJobInterrupted(outcome) ? "interrupted" : "ok",
      });
      return true;
    } catch (error) {
      await recordJobRun({ jobName, startedAt, durationMs: Date.now() - startedAt.getTime(), error });
      throw error;
    } finally {
      await connection.query("SELECT RELEASE_LOCK(?)", [lockName]);
    }
  } finally {
    connection.release();
  }
}
