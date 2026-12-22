import { randomUUID } from "crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

// Ten projects on real Redis (RUN_REDIS_INTEGRATION=1): only the seats and the meters are under test, so the rows and
// settings are fixed here.
const ids = Array.from({ length: 10 }, (_, i) => 900_000 + Math.floor(Math.random() * 90_000) * 10 + i);
vi.mock("../../../lib/settings-cache", () => ({
  getSystemSettings: vi.fn(async () => ({ voice_max_calls_per_user: "1", voice_max_concurrent_calls: "0" })),
}));
vi.mock("../../../lib/provider-key-crypto", () => ({ openProviderKey: (stored: string) => ({ key: stored, state: "current" }) }));
vi.mock("./line-stats", () => ({ countLine: vi.fn() }));
vi.mock("../../../queries/connection", () => ({
  db: {
    select: () => ({
      from: () => ({
        orderBy: async () =>
          ids.map((id) => ({ id, label: String(id), apiKeyEncrypted: `key-${id}`, tier: "paid", audience: "all", maxCalls: 5, inputTpm: 65_000, isActive: true, priority: 10, keyErrorAt: null })),
      }),
    }),
  },
}));

import { getRedisClient } from "../../../lib/redis-client";
import { admitToProject, projectStatuses, recordProjectInput, releaseProjectSeat } from "./projects";

const model = `load_${randomUUID()}`;
const seat = (n: number) => ({ model, callId: `vc_load_${model}_${n}`, user: { id: n, type: model } });

describe.runIf(process.env.RUN_REDIS_INTEGRATION === "1")("fifty calls on ten projects, on real Redis", () => {
  afterAll(async () => {
    await Promise.all(Array.from({ length: 80 }, (_, n) => releaseProjectSeat(seat(n))));
    const client = await getRedisClient();
    if (client) await client.del(ids.map((id) => `voice:admit:pool:${model}#p${id}`));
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

  it("adds every server's tokens to the project's minute", async () => {
    await Promise.all(Array.from({ length: 50 }, () => recordProjectInput(`p${ids[0]}`, 1_000)));
    expect((await projectStatuses(model)).find((s) => s.id === `p${ids[0]}`)?.inputLastMinute).toBe(50_000);
  });
});
