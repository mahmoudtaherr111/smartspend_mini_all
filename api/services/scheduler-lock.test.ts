import { describe, expect, it, vi } from "vitest";

vi.mock("../queries/connection", () => ({
  jobLockConnections: () => ({
    getConnection: async () => ({ query: async () => [[{ acquired: 1 }]], release: () => {} }),
  }),
}));
const recorded: Array<{ jobName: string; error?: unknown }> = [];
vi.mock("./job-runs", () => ({ recordJobRun: async (run: { jobName: string; error?: unknown }) => { recorded.push(run); } }));

import { finishScheduledJobs, JobPartialFailureError, withScheduledJobLock } from "./scheduler-lock";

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
