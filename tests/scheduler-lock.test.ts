import { afterAll, describe, expect, it } from "vitest";
import { getPoolMetrics, jobLockConnections, mysqlPool } from "../api/queries/connection";
import { withScheduledJobLock } from "../api/services/scheduler-lock";

describe.runIf(process.env.RUN_DB_INTEGRATION === "1")("scheduled job locks against MySQL", () => {
  afterAll(async () => {
    await jobLockConnections().end();
    await mysqlPool.end();
  });

  it("runs more jobs at once than the query pool has connections", async () => {
    // Each job holds its lock for the whole run and needs a query connection of its own meanwhile: when the
    // locks came from the query pool, this many jobs took every connection and then waited forever.
    const jobs = getPoolMetrics().connectionLimit + 5;
    const ran = await Promise.race([
      Promise.all(
        Array.from({ length: jobs }, (_, index) =>
          withScheduledJobLock(`test-pool-${index}`, async () => {
            await mysqlPool.query("SELECT SLEEP(0.2)");
          }),
        ),
      ),
      new Promise<"stuck">((resolve) => setTimeout(() => resolve("stuck"), 15_000)),
    ]);
    expect(ran).toEqual(Array.from({ length: jobs }, () => true));
  }, 20_000);

  it("runs a job once while another run of it holds the lock", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const first = withScheduledJobLock("test-single", () => held);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const second = await withScheduledJobLock("test-single", async () => {});
    release();
    expect(second).toBe(false);
    expect(await first).toBe(true);
  });

  it("supports nested locks for catch-up while blocking concurrent catch-up replicas", async () => {
    let releaseInner!: () => void;
    const innerHeld = new Promise<void>((resolve) => { releaseInner = resolve; });
    let innerRan = false;
    const outer = withScheduledJobLock("job-catch-up", async () => {
      innerRan = await withScheduledJobLock("test-nested-child", () => innerHeld);
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    // A second replica attempting boot or hourly catch-up while outer holds the lock skips immediately.
    const concurrentReplica = await withScheduledJobLock("job-catch-up", async () => {});
    releaseInner();
    expect(concurrentReplica).toBe(false);
    expect(await outer).toBe(true);
    expect(innerRan).toBe(true);
  });
});
