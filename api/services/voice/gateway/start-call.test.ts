import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockDb } = vi.hoisted(() => ({
  mockDb: {
    select: vi.fn(),
    update: vi.fn(),
    insert: vi.fn(),
  },
}));

vi.mock("../../../queries/connection", () => ({
  db: mockDb,
}));

vi.mock("../../entitlements/voice", () => ({
  getVoiceEntitlements: vi.fn(async () => ({
    blockedReason: null,
    model: "gemini-4-live",
    thinkingLevel: "minimal",
    languageCode: "ar-EG",
    personas: {
      enabled: ["loji", "hazem"],
      voices: { loji: "ar-eg-commercial-9", hazem: "ar-eg-storyteller-8" },
      laughter: true,
    },
    voices: ["ar-eg-commercial-9", "ar-eg-storyteller-8"],
    vocabulary: [],
    silenceMs: 700,
    analysis: { maxLevel: "medium", perCall: 3 },
    searchesPerDay: 5,
    costBudgetUsd: null,
    month: "2026-10",
    allowedCallSeconds: 180,
    remainingSecondsThisMonth: 1200,
  })),
}));

vi.mock("../../../lib/redis-client", () => ({
  executeSlidingWindowRateLimit: vi.fn(async () => ({ allowed: true })),
  getRedisClient: vi.fn(async () => null),
  getCacheRuntimeStatus: vi.fn(() => ({ memoryFallbackAllowed: true })),
}));

vi.mock("../../../lib/settings-cache", () => ({
  getSystemSettings: vi.fn(async () => ({})),
}));

vi.mock("../../personas/choice", async (original) => ({
  ...(await original<typeof import("../../personas/choice")>()),
  savedPersona: vi.fn(async () => null),
}));

vi.mock("./store", () => ({
  callStateAvailable: vi.fn(async () => true),
  putTicket: vi.fn(async () => undefined),
  deleteCallState: vi.fn(async () => undefined),
}));

vi.mock("./persistence", () => ({
  closeAbandonedCalls: vi.fn(async () => 0),
}));

// Which Google project takes the call is ./projects.ts (projects.test.ts); here only whether a seat was given.
vi.mock("./projects", () => ({
  admitToProject: vi.fn(),
  releaseProjectSeat: vi.fn(async () => undefined),
}));

import { admitToProject, releaseProjectSeat } from "./projects";
import { startVoiceCall } from "./start-call";

describe("startVoiceCall multi-device handling", () => {
  const user = { id: 7, type: "local" as const, plan: "pro", role: "user" };

  beforeEach(() => {
    vi.clearAllMocks();
    mockDb.insert.mockReturnValue({ values: vi.fn(async () => undefined) });
  });

  it("admits a new call when no existing call is active", async () => {
    vi.mocked(admitToProject).mockResolvedValueOnce({ ok: true, inUse: 1, project: { id: "p1", label: "p1", keys: ["k"], tier: "free", maxCalls: 5, inputTpm: 65000, priority: 1 } });
    const result = await startVoiceCall(user, { client: "web" });
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.callId).toMatch(/^vc_/);
      expect(result.ticket).toBeTruthy();
    }
  });

  it("automatically reclaims the seat if the user had a reconnecting (disconnected) call on another device", async () => {
    // First attempt fails because Redis seat is held
    vi.mocked(admitToProject)
      .mockResolvedValueOnce({ ok: false, reason: "user_busy", inUse: 1 })
      .mockResolvedValueOnce({ ok: true, inUse: 1, project: { id: "p1", label: "p1", keys: ["k"], tier: "free", maxCalls: 5, inputTpm: 65000, priority: 1 } });

    const updateWhere = vi.fn(async () => undefined);
    const updateSet = vi.fn(() => ({ where: updateWhere }));
    mockDb.update.mockReturnValue({ set: updateSet });

    const selectWhere = vi.fn(async () => [
      { id: "vc_old123", model: "gemini-4-live" },
    ]);
    const selectFrom = vi.fn(() => ({ where: selectWhere }));
    mockDb.select.mockReturnValue({ from: selectFrom });

    const result = await startVoiceCall(user, { client: "web" });

    // Old reconnecting call was closed cleanly and its seat released
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "ended",
        endReason: "device_switched",
      }),
    );
    expect(releaseProjectSeat).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: "vc_old123",
      }),
    );
    // Admitted successfully without blocking the user!
    expect(result.kind).toBe("ok");
  });

  it("keeps a call that is live on another device: the new one is refused, the old one is not ended", async () => {
    vi.mocked(admitToProject).mockResolvedValueOnce({ ok: false, reason: "user_busy", inUse: 1 });
    const selectWhere = vi.fn(async () => []);
    mockDb.select.mockReturnValue({ from: vi.fn(() => ({ where: selectWhere })) });
    const result = await startVoiceCall(user, { client: "web" });
    expect(result.kind).toBe("blocked");
    if (result.kind === "blocked") expect(result.reason).toBe("user_busy");
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("speaks with the voice of the assistant on the call (decision 0085)", async () => {
    vi.mocked(admitToProject).mockResolvedValue({ ok: true, inUse: 1, project: { id: "p1", label: "p1", keys: ["k"], tier: "free", maxCalls: 5, inputTpm: 65000, priority: 1 } });
    // Asked for by name.
    const hazem = await startVoiceCall(user, { client: "android", persona: "hazem" });
    expect(hazem.kind === "ok" && [hazem.persona, hazem.voice]).toEqual(["hazem", "ar-eg-storyteller-8"]);
    // An old app that sends a man's voice gets Hazem; an unknown voice gets Loji.
    const oldMale = await startVoiceCall(user, { client: "android", voice: "ar-eg-csagent-9" });
    expect(oldMale.kind === "ok" && oldMale.persona).toBe("hazem");
    const unknown = await startVoiceCall(user, { client: "android", voice: "Kore" });
    expect(unknown.kind === "ok" && [unknown.persona, unknown.voice]).toEqual(["loji", "ar-eg-commercial-9"]);
  });
});
