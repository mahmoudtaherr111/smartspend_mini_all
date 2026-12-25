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

// Rows of voice_projects, as the query returns them.
let rows: Array<Record<string, unknown>> = [];
let loadFails = false;
let reads = 0;
vi.mock("../../../queries/connection", () => ({
  db: {
    select: () => ({
      from: () => ({
        orderBy: async () => {
          reads += 1;
          if (loadFails) throw new Error("db down");
          return rows;
        },
      }),
    }),
    update: () => ({ set: (values: Record<string, unknown>) => ({ where: async () => void Object.assign(rows[0], values) }) }),
  },
}));
const reported: string[] = [];
vi.mock("./project-faults", () => ({
  keyAlert: (id: string) => `voice-fault:${id}:key`,
  reportFault: vi.fn(async (load: { id: string; inUse: number }, failure: { reason: string }) => void reported.push(`${load.id}:${failure.reason}:${load.inUse}`)),
}));
vi.mock("../../admin-alerts", () => ({ rearmAlert: vi.fn(async () => undefined) }));
vi.mock("../../../lib/provider-key-crypto", () => ({
  openProviderKey: (stored: string) => ({ key: stored.startsWith("sealed:") ? stored.slice(7) : "", state: "current" }),
}));

import { resetAdmissionMemory } from "./admission";
import {
  admitToProject,
  FIRST_MINUTE_TOKENS,
  clearProjectTrouble,
  InputCounter,
  invalidateVoiceProjects,
  keysForCall,
  loadVoiceProjects,
  poolHealth,
  projectOfCall,
  projectRefused,
  projectStatuses,
  rankProjects,
  recordProjectInput,
  releaseProjectSeat,
  resetProjectMemory,
  type ProjectAccess,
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
  audience: "all",
  keyError: null,
  keyErrorAt: null,
  note: null,
  ...extra,
});
const seat = (callId: string, userId = Number(callId.replace(/\D/g, "")) || 1) => ({ model: MODEL, callId, user: { id: userId, type: "local" } });
const quota = { kind: "quota", reason: "provider_quota" } as const;
const keyRefused = { kind: "key", reason: "provider_key" } as const;
const fault = (reason: string) => ({ kind: "fault", reason }) as const;
const project = (id: string, extra: Partial<VoiceProject> = {}): VoiceProject => ({
  id,
  label: id,
  keys: [`key-${id}`],
  tier: "free",
  free: true,
  audience: "all",
  open: true,
  maxCalls: 5,
  inputTpm: 65_000,
  priority: 10,
  ...extra,
});

beforeEach(() => {
  state.clear();
  reported.length = 0;
  loadFails = false;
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

describe("calls where Google is not paid", () => {
  const caller = { access: { plan: "pro" } };
  it("takes only the staff's calls once the admin says so, and everyone's on a paid project", async () => {
    rows = [row(1)];
    invalidateVoiceProjects();
    expect(await admitToProject(seat("vc_1"), caller)).toMatchObject({ ok: true, project: { id: "p1" } });

    settings = { ...settings, voice_free_projects_for: "staff" };
    expect(await admitToProject(seat("vc_2"), caller)).toMatchObject({ ok: false, reason: "unavailable" });
    expect(await admitToProject(seat("vc_3"), { access: { plan: "free", staff: true } })).toMatchObject({ ok: true });

    rows = [row(1), row(2, { tier: "paid" })];
    invalidateVoiceProjects();
    expect(await admitToProject(seat("vc_4"), caller)).toMatchObject({ ok: true, project: { id: "p2" } });
  });

  it("leaves the staff's projects out of the seats kept for paid plans and of the lines the public has", async () => {
    settings = { ...settings, voice_free_projects_for: "staff", voice_reserved_paid_seats: "2" };
    rows = [row(1, { maxCalls: 10 }), row(2, { tier: "paid", maxCalls: 2 })];
    invalidateVoiceProjects();
    const free = { access: { plan: "free" } };
    expect(await admitToProject(seat("vc_1"), free)).toMatchObject({ ok: false, reason: "pool_full" });
    // The staff's own project keeps no seat for a paid plan.
    expect(await admitToProject(seat("vc_2"), { access: { plan: "free", staff: true } })).toMatchObject({ ok: true, project: { id: "p1" } });
    expect(await poolHealth(MODEL)).toMatchObject({ state: "ok", open: 1, active: 2, seats: 2, inUse: 0, free: 2, staffOnly: 1, broken: 0 });
    for (const call of ["vc_3", "vc_4"]) expect(await admitToProject(seat(call), caller)).toMatchObject({ ok: true, project: { id: "p2" } });
    expect(await poolHealth(MODEL)).toMatchObject({ state: "full", inUse: 2, free: 0 });
  });

  it("counts the AI setup's own keys as unpaid until the admin confirms them", async () => {
    settings = { ...settings, voice_free_projects_for: "staff" };
    invalidateVoiceProjects();
    expect(await admitToProject(seat("vc_5"), caller)).toMatchObject({ ok: false, reason: "unavailable" });
    settings = { ...settings, voice_settings_keys_paid: "true" };
    invalidateVoiceProjects();
    expect(await admitToProject(seat("vc_6"), caller)).toMatchObject({ ok: true, project: { id: "default" } });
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
    await projectRefused(seat("vc_1"), quota);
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
    await projectRefused(seat("vc_1"), quota);
    expect(await admitToProject(seat("vc_2"))).toMatchObject({ ok: false, reason: "provider_quota" });
  });

  it("grows with the projects: the settings key's cap does not hold them, and a new row is new lines at once", async () => {
    rows = [row(1, { maxCalls: 1 }), row(2, { maxCalls: 1 })];
    settings.voice_max_concurrent_calls = "1";
    expect((await admitToProject(seat("vc_1"))).ok).toBe(true);
    expect((await admitToProject(seat("vc_2"))).ok).toBe(true);
    expect(await admitToProject(seat("vc_3"))).toMatchObject({ ok: false, reason: "pool_full" });
    rows.push(row(3));
    invalidateVoiceProjects();
    const third = await admitToProject(seat("vc_3"));
    expect(third.ok && third.project.id).toBe("p3");
  });

  it("gives callers of the same moment a project each", async () => {
    rows = Array.from({ length: 10 }, (_, i) => row(i + 1));
    const seen = await Promise.all(Array.from({ length: 8 }, (_, i) => admitToProject(seat(`vc_${i + 1}`))));
    expect(new Set(seen.map((a) => a.ok && a.project.id)).size).toBe(8);
  });

  it("fills a project of five and one of a hundred together, by their share", () => {
    const ranked = rankProjects([
      { project: project("big", { maxCalls: 100 }), inUse: 50, input: 0 },
      { project: project("small"), inUse: 1, input: 0 },
    ]);
    expect(ranked.map((c) => c.project.id)).toEqual(["small", "big"]);
  });

  it("does not let a project that fails calls draw every new one, and still uses it when nothing else has room", async () => {
    rows = [row(1, { priority: 1 }), row(2, { priority: 2, maxCalls: 1 })];
    await admitToProject(seat("vc_1"));
    expect(await projectRefused(seat("vc_1"), fault("setup_timeout"))).toBe(true);
    // The failed call goes on elsewhere, and so does the next one while there is a seat.
    const moved = await admitToProject(seat("vc_1"));
    expect(moved.ok && moved.project.id).toBe("p2");
    expect(await poolHealth(MODEL)).toMatchObject({ state: "faulty", troubled: 1, free: 5 });
    const last = await admitToProject(seat("vc_2"));
    expect(last.ok && last.project.id).toBe("p1");
    // The admin tested the key and it works: it is an equal again.
    await clearProjectTrouble(1, MODEL);
    expect(await poolHealth(MODEL)).toMatchObject({ troubled: 0 });
  });

  it("keeps the projects it knew when the database does not answer, and reads them once for a burst", async () => {
    rows = [row(1)];
    reads = 0;
    await Promise.all(Array.from({ length: 20 }, () => loadVoiceProjects()));
    expect(reads).toBe(1);
    loadFails = true;
    const later = await loadVoiceProjects(Date.now() + 60_000);
    expect(later.map((p) => p.id)).toEqual(["p1"]);
  });

  it("says how the lines are: fine, nearly full, full, or with no project left", async () => {
    rows = [row(1)];
    for (const n of [1, 2, 3]) await admitToProject(seat(`vc_${n}`));
    expect((await poolHealth(MODEL)).state).toBe("ok");
    await admitToProject(seat("vc_4"));
    expect((await poolHealth(MODEL)).state).toBe("tight");
    await admitToProject(seat("vc_5"));
    expect((await poolHealth(MODEL)).state).toBe("full");
    rows[0].keyErrorAt = new Date();
    invalidateVoiceProjects();
    expect(await poolHealth(MODEL)).toMatchObject({ state: "down", open: 0, active: 1, broken: 1, inUse: 5 });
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

  it("does not fall back to the settings key when every project's key is refused", async () => {
    rows = [row(1, { keyErrorAt: new Date() })];
    expect(await admitToProject(seat("vc_1"))).toMatchObject({ ok: false, reason: "unavailable" });
  });

  it("closes a project whose key Google refused and sends the call elsewhere", async () => {
    rows = [row(1, { priority: 1 }), row(2, { priority: 2 })];
    await admitToProject(seat("vc_1"));
    expect(await projectRefused(seat("vc_1"), keyRefused)).toBe(true);
    expect(rows[0].keyError).toBe("refused");
    expect(reported).toEqual(["p1:provider_key:1"]);
    const moved = await admitToProject(seat("vc_1"));
    expect(moved.ok && moved.project.id).toBe("p2");
  });

  it("says a call on the settings keys has no other project to go to", async () => {
    await admitToProject(seat("vc_1"));
    expect(await projectRefused(seat("vc_1"), quota)).toBe(false);
  });

  it("keeps a live call on a project the admin turned off, with its key, and sends new calls elsewhere", async () => {
    rows = [row(1, { priority: 1 }), row(2, { priority: 2 })];
    await admitToProject(seat("vc_1"));
    rows[0].isActive = false;
    invalidateVoiceProjects();
    const kept = await admitToProject(seat("vc_1"), { live: true });
    expect(kept.ok && kept.project.id).toBe("p1");
    expect(await keysForCall("vc_1")).toEqual(["key-1"]);
    const fresh = await admitToProject(seat("vc_2"));
    expect(fresh.ok && fresh.project.id).toBe("p2");
  });

  it("skips a project whose key no longer opens", async () => {
    rows = [row(1, { apiKeyEncrypted: "unreadable", priority: 1 }), row(2, { priority: 2 })];
    const admitted = await admitToProject(seat("vc_1"));
    expect(admitted.ok && admitted.project.id).toBe("p2");
  });
});

describe("who may use which project (decision 0087)", () => {
  const access = (plan: string, extra: Partial<ProjectAccess> = {}): ProjectAccess => ({ plan, ...extra });

  it("keeps a project to the plans the admin chose", async () => {
    rows = [row(1, { audience: "paid_plans", priority: 1 }), row(2, { audience: "free_plan", priority: 2 })];
    const free = await admitToProject(seat("vc_1"), { access: access("free") });
    const pro = await admitToProject(seat("vc_2"), { access: access("pro") });
    expect([free.ok && free.project.id, pro.ok && pro.project.id]).toEqual(["p2", "p1"]);
  });

  it("holds the reserved seats for paid plans", async () => {
    rows = [row(1, { maxCalls: 2 })];
    settings.voice_reserved_paid_seats = "1";
    expect((await admitToProject(seat("vc_1"), { access: access("free") })).ok).toBe(true);
    expect(await admitToProject(seat("vc_2"), { access: access("free") })).toMatchObject({ ok: false, reason: "pool_full" });
    expect((await admitToProject(seat("vc_3"), { access: access("pro") })).ok).toBe(true);
  });

  it("sends a user past their dollar cap to free projects only", async () => {
    rows = [row(1, { tier: "paid", priority: 1 }), row(2, { priority: 2 })];
    const admitted = await admitToProject(seat("vc_1"), { access: access("pro", { freeOnly: true }) });
    expect(admitted.ok && admitted.project.id).toBe("p2");
  });

  it("counts free seats without paused, full or token-short projects", async () => {
    // Equal projects are picked at random; the priority makes the first one take the call that is then refused.
    rows = [row(1, { priority: 1 }), row(2), row(3, { maxCalls: 2 })];
    await admitToProject(seat("vc_1"));
    await projectRefused(seat("vc_1"), quota);
    await recordProjectInput("p2", 60_000);
    expect(await poolHealth(MODEL)).toEqual({ state: "faulty", open: 3, active: 3, seats: 12, inUse: 0, free: 2, paused: 1, tokenFull: 1, troubled: 0, broken: 0, staffOnly: 0 });
  });
});
