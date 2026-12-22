import { beforeEach, describe, expect, it, vi } from "vitest";

const state = new Map<string, string>();
vi.mock("../../../lib/redis-client", () => ({
  getRedisClient: vi.fn(async () => null),
  getCacheRuntimeStatus: vi.fn(() => ({ memoryFallbackAllowed: true })),
  stateGet: vi.fn(async (key: string) => state.get(key) ?? null),
  stateSet: vi.fn(async (key: string, _ttl: number, value: string) => void state.set(key, value)),
  stateDel: vi.fn(async (key: string) => void state.delete(key)),
}));

let settings: Record<string, string> = {};
vi.mock("../../../lib/settings-cache", () => ({ getSystemSettings: vi.fn(async () => settings) }));

// Rows of voice_projects, as the query returns them (only active ones are asked for).
let rows: Array<Record<string, unknown>> = [];
vi.mock("../../../queries/connection", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ orderBy: async () => rows }) }) }) },
}));
vi.mock("../../../lib/provider-key-crypto", () => ({
  openProviderKey: (stored: string) => ({ key: stored.startsWith("sealed:") ? stored.slice(7) : "", state: "current" }),
}));

import { resetAdmissionMemory } from "./admission";
import {
  admitToProject,
  FIRST_MINUTE_TOKENS,
  InputCounter,
  keysForCall,
  projectOfCall,
  projectQuotaRefused,
  projectStatuses,
  rankProjects,
  recordProjectInput,
  releaseProjectSeat,
  resetProjectMemory,
  type VoiceProject,
} from "./projects";

const MODEL = "gemini-4-live";
const row = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  label: `project ${id}`,
  apiKeyEncrypted: `sealed:key-${id}`,
  tier: "free",
  maxCalls: 5,
  inputTpm: 65_000,
  isActive: true,
  priority: 10,
  note: null,
  ...extra,
});
const seat = (callId: string, userId = Number(callId.replace(/\D/g, "")) || 1) => ({ model: MODEL, callId, user: { id: userId, type: "local" } });
const project = (id: string, extra: Partial<VoiceProject> = {}): VoiceProject => ({
  id,
  label: id,
  keys: [`key-${id}`],
  tier: "free",
  maxCalls: 5,
  inputTpm: 65_000,
  priority: 10,
  ...extra,
});

beforeEach(() => {
  state.clear();
  rows = [];
  settings = { ai_api_key: "settings-key", ai_api_key_2: "settings-key-2", voice_max_calls_per_user: "1", voice_max_concurrent_calls: "0" };
  resetAdmissionMemory();
  resetProjectMemory();
});

describe("new input of each response", () => {
  it("counts a session's first response whole, then only what is new since the previous response", () => {
    const counter = new InputCounter();
    expect(counter.take({ promptTotal: 2_400, responseTotal: 300 })).toBe(2_400);
    // The previous prompt and its answer are context now; 500 tokens are the user's turn.
    expect(counter.take({ promptTotal: 3_200, responseTotal: 200 })).toBe(500);
    // The window trimmed the context: nothing new is counted for that response.
    expect(counter.take({ promptTotal: 1_000, responseTotal: 100 })).toBe(0);
    counter.reset();
    expect(counter.take({ promptTotal: 4_000, responseTotal: 0 })).toBe(4_000);
  });
});

describe("which project takes a call", () => {
  it("prefers free seats, then fewer tokens this minute, then the admin's priority, and skips full projects", () => {
    const ranked = rankProjects([
      { project: project("a", { priority: 1 }), inUse: 3, input: 0 },
      { project: project("b", { priority: 5 }), inUse: 1, input: 20_000 },
      { project: project("c", { priority: 2 }), inUse: 1, input: 5_000 },
      { project: project("full"), inUse: 5, input: 0 },
      { project: project("off", { maxCalls: 0 }), inUse: 0, input: 0 },
    ]);
    expect(ranked.map((c) => c.project.id)).toEqual(["c", "b", "a"]);
  });

  it("stops giving a project calls when its minute would pass 80% of its input tokens", () => {
    const limit = 65_000 * 0.8;
    const ranked = rankProjects([
      { project: project("near"), inUse: 0, input: limit - FIRST_MINUTE_TOKENS + 1 },
      { project: project("room"), inUse: 4, input: limit - FIRST_MINUTE_TOKENS },
      { project: project("no-limit", { inputTpm: 0 }), inUse: 4, input: 10_000_000 },
    ]);
    expect(ranked.map((c) => c.project.id)).toEqual(["room", "no-limit"]);
  });
});

describe("admission across projects", () => {
  it("spreads calls over projects, keeps each call on its project, and says the pool is full after the last seat", async () => {
    rows = [row(1, { maxCalls: 1, priority: 1 }), row(2, { maxCalls: 1, priority: 2 })];
    const first = await admitToProject(seat("vc_1"));
    const second = await admitToProject(seat("vc_2"));
    expect(first.ok && first.project.id).toBe("p1");
    expect(second.ok && second.project.id).toBe("p2");
    expect(await admitToProject(seat("vc_3"))).toMatchObject({ ok: false, reason: "pool_full" });

    // Renewing (the checkpoint, a resumption) keeps the call where it is, with its key.
    const renewed = await admitToProject(seat("vc_1"), { live: true });
    expect(renewed.ok && renewed.project.id).toBe("p1");
    expect(await keysForCall("vc_1")).toEqual(["key-1"]);

    await releaseProjectSeat(seat("vc_1"));
    expect(await projectOfCall("vc_1")).toBeNull();
    const third = await admitToProject(seat("vc_3"));
    expect(third.ok && third.project.id).toBe("p1");
  });

  it("sends a new call away from a project whose minute is nearly spent", async () => {
    rows = [row(1, { priority: 1 }), row(2, { priority: 2 })];
    await recordProjectInput("p1", 50_000);
    const admitted = await admitToProject(seat("vc_1"));
    expect(admitted.ok && admitted.project.id).toBe("p2");
    const statuses = await projectStatuses(MODEL);
    expect(statuses.find((s) => s.id === "p1")?.inputLastMinute).toBe(50_000);
  });

  it("pauses a project after a quota refusal and moves the call's next session to another project", async () => {
    rows = [row(1, { priority: 1 }), row(2, { priority: 2 })];
    const admitted = await admitToProject(seat("vc_1"));
    expect(admitted.ok && admitted.project.id).toBe("p1");
    await projectQuotaRefused(seat("vc_1"));
    expect(await projectOfCall("vc_1")).toBeNull();
    const moved = await admitToProject(seat("vc_1"), { live: true });
    expect(moved.ok && moved.project.id).toBe("p2");
    const fresh = await admitToProject(seat("vc_2"));
    expect(fresh.ok && fresh.project.id).toBe("p2");
    const statuses = await projectStatuses(MODEL);
    expect(statuses.find((s) => s.id === "p1")?.pausedForMs).toBeGreaterThan(0);
  });

  it("says quota when every project is paused", async () => {
    rows = [row(1)];
    await admitToProject(seat("vc_1"));
    await projectQuotaRefused(seat("vc_1"));
    expect(await admitToProject(seat("vc_2"))).toMatchObject({ ok: false, reason: "provider_quota" });
  });

  it("caps every project together with the admin's concurrent calls", async () => {
    rows = [row(1), row(2)];
    settings.voice_max_concurrent_calls = "2";
    expect((await admitToProject(seat("vc_1"))).ok).toBe(true);
    expect((await admitToProject(seat("vc_2"))).ok).toBe(true);
    expect(await admitToProject(seat("vc_3"))).toMatchObject({ ok: false, reason: "pool_full" });
  });

  it("keeps one live call per user across projects", async () => {
    rows = [row(1), row(2)];
    expect((await admitToProject(seat("vc_1", 7))).ok).toBe(true);
    expect(await admitToProject(seat("vc_2", 7))).toMatchObject({ ok: false, reason: "user_busy" });
  });

  it("runs on the admin's settings keys as one project when there is none, with the old seat rule", async () => {
    settings = { ...settings, voice_standard_input_tpm: "65000", voice_standard_reserved_tpm: "20000", voice_max_concurrent_calls: "20" };
    expect((await admitToProject(seat("vc_1"))).ok).toBe(true);
    expect((await admitToProject(seat("vc_2"))).ok).toBe(true);
    // 65k × 0.8 ÷ 20k = two seats, as before projects existed.
    expect(await admitToProject(seat("vc_3"))).toMatchObject({ ok: false, reason: "pool_full" });
    expect(await keysForCall("vc_1")).toEqual(["settings-key", "settings-key-2"]);
    expect(await projectOfCall("vc_1")).toBe("default");
  });

  it("skips a project whose key no longer opens", async () => {
    rows = [row(1, { apiKeyEncrypted: "unreadable", priority: 1 }), row(2, { priority: 2 })];
    const admitted = await admitToProject(seat("vc_1"));
    expect(admitted.ok && admitted.project.id).toBe("p2");
  });
});
