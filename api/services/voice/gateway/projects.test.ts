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
vi.mock("../../../queries/connection", () => ({
  db: {
    select: () => ({ from: () => ({ orderBy: async () => rows }) }),
    update: () => ({ set: (values: Record<string, unknown>) => ({ where: async () => void Object.assign(rows[0], values) }) }),
  },
}));
const counted: string[] = [];
vi.mock("./line-stats", () => ({ countLine: (kind: string, project = "all") => void counted.push(`${kind}:${project}`) }));
vi.mock("../../../lib/provider-key-crypto", () => ({
  openProviderKey: (stored: string) => ({ key: stored.startsWith("sealed:") ? stored.slice(7) : "", state: "current" }),
}));

import { resetAdmissionMemory } from "./admission";
import {
  admitToProject,
  FIRST_MINUTE_TOKENS,
  freeSeats,
  InputCounter,
  invalidateVoiceProjects,
  keysForCall,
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
const project = (id: string, extra: Partial<VoiceProject> = {}): VoiceProject => ({
  id,
  label: id,
  keys: [`key-${id}`],
  tier: "free",
  trial: true,
  audience: "all",
  open: true,
  maxCalls: 5,
  inputTpm: 65_000,
  priority: 10,
  ...extra,
});

beforeEach(() => {
  state.clear();
  counted.length = 0;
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
    await projectRefused(seat("vc_1"), "quota");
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
    await projectRefused(seat("vc_1"), "quota");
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

  it("does not fall back to the settings key when every project's key is refused", async () => {
    rows = [row(1, { keyErrorAt: new Date() })];
    expect(await admitToProject(seat("vc_1"))).toMatchObject({ ok: false, reason: "unavailable" });
  });

  it("closes a project whose key Google refused and sends the call elsewhere", async () => {
    rows = [row(1, { priority: 1 }), row(2, { priority: 2 })];
    await admitToProject(seat("vc_1"));
    expect(await projectRefused(seat("vc_1"), "key")).toBe(true);
    expect(rows[0].keyError).toBe("refused");
    expect(counted).toContain("key:p1");
    const moved = await admitToProject(seat("vc_1"));
    expect(moved.ok && moved.project.id).toBe("p2");
  });

  it("says a call on the settings keys has no other project to go to", async () => {
    await admitToProject(seat("vc_1"));
    expect(await projectRefused(seat("vc_1"), "quota")).toBe(false);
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
  const access = (plan: string, agreed: boolean, extra: Partial<ProjectAccess> = {}): ProjectAccess => ({
    plan,
    trialConsent: async () => agreed,
    ...extra,
  });

  it("asks for agreement before a free project, never before a paid one", async () => {
    rows = [row(1)];
    expect(await admitToProject(seat("vc_1"), { access: access("free", false) })).toMatchObject({ ok: false, reason: "trial_consent" });
    expect((await admitToProject(seat("vc_1"), { access: access("free", true) })).ok).toBe(true);
    rows = [row(1), row(2, { tier: "paid", priority: 99 })];
    invalidateVoiceProjects();
    const paid = await admitToProject(seat("vc_2"), { access: access("free", false) });
    expect(paid.ok && paid.project.id).toBe("p2");
  });

  it("does not ask on the settings keys, nor when the admin turned the question off", async () => {
    const asked = vi.fn(async () => false);
    expect((await admitToProject(seat("vc_1"), { access: { plan: "free", trialConsent: asked } })).ok).toBe(true);
    rows = [row(1)];
    invalidateVoiceProjects();
    settings.voice_trial_consent_required = "false";
    expect((await admitToProject(seat("vc_2"), { access: { plan: "free", trialConsent: asked } })).ok).toBe(true);
    expect(asked).not.toHaveBeenCalled();
  });

  it("never moves a live call to a free project its user did not agree to", async () => {
    rows = [row(1, { tier: "paid" }), row(2)];
    await admitToProject(seat("vc_1"), { access: access("pro", false) });
    await projectRefused(seat("vc_1"), "quota");
    expect(await admitToProject(seat("vc_1"), { live: false, access: access("pro", false) })).toMatchObject({ ok: false, reason: "trial_consent" });
  });

  it("keeps a project to the plans the admin chose", async () => {
    rows = [row(1, { audience: "paid_plans", priority: 1 }), row(2, { audience: "free_plan", priority: 2 })];
    const free = await admitToProject(seat("vc_1"), { access: access("free", true) });
    const pro = await admitToProject(seat("vc_2"), { access: access("pro", true) });
    expect([free.ok && free.project.id, pro.ok && pro.project.id]).toEqual(["p2", "p1"]);
  });

  it("holds the reserved seats for paid plans", async () => {
    rows = [row(1, { maxCalls: 2 })];
    settings.voice_reserved_paid_seats = "1";
    expect((await admitToProject(seat("vc_1"), { access: access("free", true) })).ok).toBe(true);
    expect(await admitToProject(seat("vc_2"), { access: access("free", true) })).toMatchObject({ ok: false, reason: "pool_full" });
    expect((await admitToProject(seat("vc_3"), { access: access("pro", true) })).ok).toBe(true);
  });

  it("sends a user past their dollar cap to free projects only", async () => {
    rows = [row(1, { tier: "paid", priority: 1 }), row(2, { priority: 2 })];
    const admitted = await admitToProject(seat("vc_1"), { access: access("pro", true, { trialOnly: true }) });
    expect(admitted.ok && admitted.project.id).toBe("p2");
  });

  it("counts free seats without paused, full or token-short projects", async () => {
    rows = [row(1), row(2), row(3, { maxCalls: 2 })];
    await admitToProject(seat("vc_1"));
    await projectRefused(seat("vc_1"), "quota");
    await recordProjectInput("p2", 60_000);
    expect(await freeSeats(MODEL)).toEqual({ free: 2, inUse: 0 });
  });
});
