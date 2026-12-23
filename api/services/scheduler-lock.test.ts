import { describe, expect, it, vi } from "vitest";

vi.mock("../queries/connection", () => ({
  jobLockConnections: () => ({
    getConnection: async () => ({ query: async () => [[{ acquired: 1 }]], release: () => {} }),
  }),
}));
vi.mock("./job-runs", () => ({ recordJobRun: async () => {} }));

import { finishScheduledJobs, withScheduledJobLock } from "./scheduler-lock";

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
