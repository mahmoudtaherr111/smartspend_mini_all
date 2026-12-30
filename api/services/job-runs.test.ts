import { beforeEach, describe, expect, it, vi } from "vitest";

const inserted: unknown[] = [];
const insert = vi.fn(() => ({ values: (row: unknown) => { inserted.push(row); return Promise.resolve(); } }));
vi.mock("../queries/connection", () => ({ db: { insert: (...args: unknown[]) => insert(...(args as [])) } }));

const { catchUpMissedJobs, cronIntervalMinutes, errorClass, lastScheduledFireAt, recordJobRun } = await import("./job-runs");

describe("what a background job's run leaves behind", () => {
  beforeEach(() => {
    inserted.length = 0;
    insert.mockClear();
  });

  it("records a failure by the error's class, never its message", async () => {
    const error = Object.assign(new Error("Duplicate entry '01012345678' for key 'phone'"), { code: "ER_DUP_ENTRY" });
    await recordJobRun({ jobName: "whatsapp-outbox", startedAt: new Date("2026-11-05T10:00:00Z"), durationMs: 12.4, error });
    expect(inserted[0]).toMatchObject({ jobName: "whatsapp-outbox", status: "failed", errorName: "ER_DUP_ENTRY", durationMs: 12 });
    expect(JSON.stringify(inserted[0])).not.toContain("0101234");
    expect(errorClass(new TypeError("x"))).toBe("TypeError");
  });

  it("records a clean shutdown interruption without marking ok or failed", async () => {
    await recordJobRun({
      jobName: "monthly-behavior-snapshots",
      startedAt: new Date("2026-12-01T01:00:00Z"),
      durationMs: 320,
      status: "interrupted",
    });
    expect(inserted[0]).toMatchObject({
      jobName: "monthly-behavior-snapshots",
      status: "interrupted",
      errorName: null,
      durationMs: 320,
    });
  });

  it("never breaks the job when the run cannot be written", async () => {
    insert.mockImplementationOnce(() => { throw new Error("Table 'scheduled_job_runs' doesn't exist"); });
    await expect(recordJobRun({ jobName: "capture-ai-sweep", startedAt: new Date(), durationMs: 5 })).resolves.toBeUndefined();
  });

  it("reads the intervals of the schedules this server uses, and guesses no other", () => {
    expect(cronIntervalMinutes("* * * * *")).toBe(1);
    expect(cronIntervalMinutes("*/15 * * * *")).toBe(15);
    expect(cronIntervalMinutes("0 20 * * *")).toBe(1440);
    expect(cronIntervalMinutes("0 3 * * 0")).toBe(10080);
    expect(cronIntervalMinutes("0 2 1 * *")).toBe(44640);
    expect(cronIntervalMinutes("0 9-17 * * 1-5")).toBeNull();
  });

  it("reads fixed-minute hourly and daily window schedules", () => {
    expect(cronIntervalMinutes("5 * * * *")).toBe(60);
    expect(cronIntervalMinutes("10 * * * *")).toBe(60);
    expect(cronIntervalMinutes("15 * * * *")).toBe(60);
    expect(cronIntervalMinutes("17 * * * *")).toBe(60);
    expect(cronIntervalMinutes("20 * * * *")).toBe(60);
    expect(cronIntervalMinutes("* 20-21 * * *")).toBe(1440);
  });

  it("computes the latest scheduled Cairo fire time for fixed and evening-window schedules", () => {
    // 2026-12-01 01:10 Cairo (UTC+2 in winter) = 2026-11-30T23:10:00Z
    const dec1At0110 = new Date("2026-11-30T23:10:00Z");
    expect(lastScheduledFireAt("0 1 1 * *", dec1At0110)?.toISOString()).toBe("2026-11-30T23:00:00.000Z");
    expect(lastScheduledFireAt("0 4 * * *", dec1At0110)?.toISOString()).toBe("2026-11-30T02:00:00.000Z");
    expect(lastScheduledFireAt("5 * * * *", dec1At0110)?.toISOString()).toBe("2026-11-30T23:05:00.000Z");
    expect(lastScheduledFireAt("*/15 * * * *", dec1At0110)).toBeNull();
    // Evening window "* 20-21 * * *" in Cairo (UTC+2 in winter):
    // 2026-12-01 20:16 Cairo = 2026-12-01T18:16:00Z -> 20:16 Cairo
    expect(lastScheduledFireAt("* 20-21 * * *", new Date("2026-12-01T18:16:30Z"))?.toISOString()).toBe("2026-12-01T18:16:00.000Z");
    // 2026-12-01 22:10 Cairo = 2026-12-01T20:10:00Z -> 2026-12-01 21:59 Cairo (19:59Z)
    expect(lastScheduledFireAt("* 20-21 * * *", new Date("2026-12-01T20:10:00Z"))?.toISOString()).toBe("2026-12-01T19:59:00.000Z");
    // 2026-12-01 15:00 Cairo = 2026-12-01T13:00:00Z -> 2026-11-30 21:59 Cairo (19:59Z)
    expect(lastScheduledFireAt("* 20-21 * * *", new Date("2026-12-01T13:00:00Z"))?.toISOString()).toBe("2026-11-30T19:59:00.000Z");
    expect(typeof catchUpMissedJobs).toBe("function");
  });
});
