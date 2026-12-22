import { randomUUID } from "crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

// Ten projects, then a hundred, on real Redis (RUN_REDIS_INTEGRATION=1): only the seats and the meters are under test, so the rows and
// settings are fixed here.
const { first, pool } = vi.hoisted(() => ({ first: 900_000 + Math.floor(Math.random() * 90_000) * 1000, pool: { ids: [] as number[] } }));
const ids = (pool.ids = Array.from({ length: 10 }, (_, i) => first + i));
vi.mock("../../../lib/settings-cache", () => ({
  getSystemSettings: vi.fn(async () => ({ voice_max_calls_per_user: "1", voice_max_concurrent_calls: "0" })),
}));
vi.mock("../../../lib/provider-key-crypto", () => ({ openProviderKey: (stored: string) => ({ key: stored, state: "current" }) }));
vi.mock("./project-faults", () => ({ keyAlert: (id: string) => id, reportFault: vi.fn(async () => "timeout") }));
vi.mock("../../../queries/connection", () => ({
  db: {
    select: () => ({
      from: () => ({
        orderBy: async () =>
          pool.ids.map((id) => ({ id, label: String(id), apiKeyEncrypted: `key-${id}`, tier: "paid", audience: "all", maxCalls: 5, inputTpm: 65_000, isActive: true, priority: 10, keyErrorAt: null })),
      }),
    }),
  },
}));

import { getRedisClient } from "../../../lib/redis-client";
import { admitToProject, invalidateVoiceProjects, poolHealth, projectRefused, projectStatuses, recordProjectInput, releaseProjectSeat } from "./projects";

const model = `load_${randomUUID()}`;
const seat = (n: number) => ({ model, callId: `vc_load_${model}_${n}`, user: { id: n, type: model } });

describe.runIf(process.env.RUN_REDIS_INTEGRATION === "1")("fifty calls on ten projects, on real Redis", () => {
  afterAll(async () => {
    await Promise.all(Array.from({ length: 80 }, (_, n) => releaseProjectSeat(seat(n))));
    const client = await getRedisClient();
    if (client) await client.del(ids.map((id) => `voice:admit:pool:${model}#p${id}`));
  });

  it("ten people at the same moment land on at least eight of ten empty projects", async () => {
    const callers = Array.from({ length: 10 }, (_, n) => seat(5_000 + n));
    const results = await Promise.all(callers.map((caller) => admitToProject(caller)));
    expect(new Set(results.map((r) => r.ok && r.project.id)).size).toBeGreaterThanOrEqual(8);
    await Promise.all(callers.map((caller) => releaseProjectSeat(caller)));
  });

  it("eighty people at the same moment: fifty are in, five a project, and freed seats are taken again", async () => {
    const results = await Promise.all(Array.from({ length: 80 }, (_, n) => admitToProject(seat(n))));
    expect(results.filter((r) => r.ok)).toHaveLength(50);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === "pool_full")).toBe(true);
    const statuses = (await projectStatuses(model)).filter((s) => s.id !== "default");
    expect(statuses.map((s) => s.inUse)).toEqual(Array(10).fill(5));

    const live = results.flatMap((r, n) => (r.ok ? [n] : []));
    const waiting = results.flatMap((r, n) => (r.ok ? [] : [n]));
    await Promise.all(live.slice(0, 7).map((n) => releaseProjectSeat(seat(n))));
    const second = await Promise.all(waiting.map((n) => admitToProject(seat(n))));
    expect(second.filter((r) => r.ok)).toHaveLength(7);
    // Every live call renews its seat at a checkpoint whatever the load.
    const renewed = await Promise.all(live.slice(7).map((n) => admitToProject(seat(n), { live: true })));
    expect(renewed.every((r) => r.ok)).toBe(true);
  });

  it("a hundred projects, ten of them failing: every caller with a line gets one that works", async () => {
    pool.ids = Array.from({ length: 100 }, (_, i) => first + 100 + i);
    const failing = new Set(pool.ids.slice(0, 10).map((id) => `p${id}`));
    invalidateVoiceProjects();
    let failures = 0;
    /** What a call does: takes a seat, and leaves a project that does not answer for another, up to three times. */
    const call = async (n: number): Promise<{ on: string | null; ms: number }> => {
      const started = performance.now();
      let admitted = await admitToProject(seat(n));
      const ms = performance.now() - started;
      for (let moves = 0; admitted.ok && failing.has(admitted.project.id); moves++) {
        failures += 1;
        await projectRefused(seat(n), { kind: "fault", reason: "setup_timeout" });
        if (moves === 3) return { on: null, ms };
        admitted = await admitToProject(seat(n));
      }
      return { on: admitted.ok ? admitted.project.id : null, ms };
    };
    // Pressure in waves, as calls really come: four hundred people in eight waves on 450 working seats.
    const done: Array<{ on: string | null; ms: number }> = [];
    for (let wave = 0; wave < 8; wave++) done.push(...(await Promise.all(Array.from({ length: 50 }, (_, i) => call(10_000 + wave * 50 + i)))));
    expect(done.filter((r) => r.on === null)).toEqual([]);
    const load = new Map<string, number>();
    for (const { on } of done) load.set(on!, (load.get(on!) ?? 0) + 1);
    const slowest = Math.max(...done.map((r) => r.ms));
    console.info(`400 calls on 90 working projects: ${Math.min(...load.values())}-${Math.max(...load.values())} each, ${failures} first tries on a failing one, slowest seat ${Math.round(slowest)} ms`);
    expect(load.size).toBe(90);
    expect(Math.max(...load.values())).toBeLessThanOrEqual(5);
    // Each failing project met the calls of one moment at most, never the whole crowd.
    expect(failures).toBeLessThan(40);
    expect(await poolHealth(model)).toMatchObject({ state: "tight", open: 100, seats: 500, inUse: 400, troubled: 10 });
    await Promise.all(Array.from({ length: 400 }, (_, i) => releaseProjectSeat(seat(10_000 + i))));
    pool.ids = ids;
    invalidateVoiceProjects();
  }, 30_000);

  it("adds every server's tokens to the project's minute", async () => {
    await Promise.all(Array.from({ length: 50 }, () => recordProjectInput(`p${ids[0]}`, 1_000)));
    expect((await projectStatuses(model)).find((s) => s.id === `p${ids[0]}`)?.inputLastMinute).toBe(50_000);
  });
});
