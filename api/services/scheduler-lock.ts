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

/**
 * Holds a MySQL advisory lock on a dedicated connection while one scheduled
 * job runs.  Every replica may register the cron expression safely; at most
 * one will execute the named job at a time.  The lock's connection comes from
 * its own pool, never from the one the job's queries use: from a shared pool,
 * jobs starting together held every connection and waited forever for more.
 */
export async function withScheduledJobLock(jobName: string, task: () => Promise<void>): Promise<boolean> {
  if (stopping) return false;
  const run = runLocked(jobName, task);
  running.add(run);
  return run.finally(() => running.delete(run));
}

async function runLocked(jobName: string, task: () => Promise<void>): Promise<boolean> {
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
      await task();
      await recordJobRun({ jobName, startedAt, durationMs: Date.now() - startedAt.getTime() });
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
