import { describe, expect, it, vi } from "vitest";

vi.mock("../queries/connection", () => ({
  jobLockConnections: () => ({
    getConnection: async () => ({ query: async () => [[{ acquired: 1 }]], release: () => {} }),
  }),
}));
const recorded: Array<{ jobName: string; status?: string; error?: unknown }> = [];
vi.mock("./job-runs", () => ({
  recordJobRun: async (run: { jobName: string; status?: string; error?: unknown }) => { recorded.push(run); },
}));

import { excessiveJobFailure, finishScheduledJobs, JobPartialFailureError, withScheduledJobLock } from "./scheduler-lock";

describe("a job run whose work failed", () => {
  it("records the run as failed when every item or a large share fails", async () => {
    recorded.length = 0;
    await expect(withScheduledJobLock("monthly-behavior-snapshots", async () => ({ usersProcessed: 0, errors: 5 })))
      .rejects.toBeInstanceOf(JobPartialFailureError);
    expect(recorded.at(-1)).toMatchObject({ jobName: "monthly-behavior-snapshots" });
    expect(recorded.at(-1)?.error).toBeInstanceOf(JobPartialFailureError);

    recorded.length = 0;
    await expect(withScheduledJobLock("subscription-expiry", async () => ({ expiredCount: 9, failed: 2 })))
      .rejects.toBeInstanceOf(JobPartialFailureError);
    expect(recorded.at(-1)?.error).toBeInstanceOf(JobPartialFailureError);

    recorded.length = 0;
    expect(await withScheduledJobLock("rollup-ok", async () => ({ usersProcessed: 50, failed: 1 }))).toBe(true);
    expect(recorded.at(-1)?.error).toBeUndefined();
    expect(recorded.at(-1)?.status).toBe("ok");
  });

  it("evaluates template failures, yearly report failures, and exact 10% rollup failures", async () => {
    // 2 of 3 smart-activity templates failed even though 1 template notified 20 users.
    expect(excessiveJobFailure({ ok: 20, failed: 2, templatesOk: 1, templatesFailed: 2 })).toEqual({ done: 1, failed: 2 });
    recorded.length = 0;
    await expect(
      withScheduledJobLock("smart-activity-notifications", async () => ({ ok: 20, failed: 2, templatesOk: 1, templatesFailed: 2 })),
    ).rejects.toBeInstanceOf(JobPartialFailureError);
    expect(recorded.at(-1)?.error).toBeInstanceOf(JobPartialFailureError);

    // Yearly report failures: 1 of 10 fails (exact 10%).
    expect(excessiveJobFailure({ due: 10, queued: 9, failed: 1 })).toEqual({ done: 9, failed: 1 });
    expect(excessiveJobFailure({ due: 1, queued: 0, failed: 1 })).toEqual({ done: 0, failed: 1 });

    // Rollup reconciliation: 10 failed out of 100 total (90 succeeded, 10 failed) is exact 10%.
    expect(excessiveJobFailure({ usersProcessed: 90, failed: 10 })).toEqual({ done: 90, failed: 10 });
    expect(excessiveJobFailure({ usersProcessed: 91, failed: 9 })).toBeNull();

    // Memory embedding backfill: tracks inserted vs failed with the same 10% threshold.
    expect(excessiveJobFailure({ scanned: 40, inserted: 39, failed: 1 })).toBeNull();
    expect(excessiveJobFailure({ scanned: 10, inserted: 9, failed: 1 })).toEqual({ done: 9, failed: 1 });
    expect(excessiveJobFailure({ scanned: 5, inserted: 0, failed: 1 })).toEqual({ done: 0, failed: 1 });
  });

  it("records interrupted status instead of ok when a job stops early for shutdown", async () => {
    recorded.length = 0;
    expect(
      await withScheduledJobLock("monthly-behavior-snapshots", async () => ({ usersProcessed: 5, failed: 0, interrupted: true })),
    ).toBe(true);
    expect(recorded.at(-1)).toMatchObject({ jobName: "monthly-behavior-snapshots", status: "interrupted" });
    expect(recorded.at(-1)?.error).toBeUndefined();
  });
});

describe("a process that stops", () => {
  it("waits for the running job and starts no other", async () => {
    let end = () => {};
    const job = withScheduledJobLock("one", () => new Promise((resolve) => (end = resolve)));
    await new Promise((resolve) => setTimeout(resolve, 10));
    let finished = false;
    const stop = finishScheduledJobs().then(() => (finished = true));
    const late = vi.fn(async () => {});
    expect(await withScheduledJobLock("two", late)).toBe(false);
    expect(late).not.toHaveBeenCalled();
    expect(finished).toBe(false);
    end();
    expect(await job).toBe(true);
    await stop;
  });
});
