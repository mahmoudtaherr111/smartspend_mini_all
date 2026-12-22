import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { voiceLineStats, voiceLineWaiters, voiceProjects } from "../db/schema";
import { db } from "../api/queries/connection";

const { sendPushToUser } = vi.hoisted(() => ({ sendPushToUser: vi.fn<(id: number, type: string, item: object) => Promise<object>>(async () => ({})) }));
vi.mock("../api/notification-engine", () => ({
  sendPushToUser,
  getUserNotificationPrefs: vi.fn(async () => ({ lang: "ar", alertsEnabled: true })),
}));

import { peakLine, lineStatsSince } from "../api/services/voice/gateway/line-stats";
import { faultsIn, SLOT_MS } from "../api/services/voice/gateway/line-stats";
import { reportFault, WIDESPREAD } from "../api/services/voice/gateway/project-faults";
import { sealProviderKey } from "../api/lib/provider-key-crypto";
import { alertAdmins, joinWaitList, leaveWaitList, tellWaiters, WAIT_LIST_MS, waitFrom } from "../api/services/voice/gateway/line-watch";
import { invalidateVoiceProjects, markProjectKey } from "../api/services/voice/gateway/projects";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const suite = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");
const TYPE = "local";
const base = 88_960;
const user = (n: number) => ({ id: base + n, type: TYPE });

async function clean() {
  await db.delete(voiceLineWaiters);
  await db.delete(voiceLineStats);
  await db.delete(voiceProjects);
}

it("estimates a wait from a call's usual length and the calls on, between 30 seconds and 5 minutes", () => {
  expect([waitFrom(180, 2), waitFrom(180, 50), waitFrom(1_200, 1), waitFrom(0, 0)]).toEqual([90, 30, 300, 180]);
});

suite("the call lines in MySQL", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await clean();
    invalidateVoiceProjects();
  });
  afterAll(clean);

  it("tells as many as there are free lines, paid plans first, each once", async () => {
    await joinWaitList({ ...user(1), plan: "free" });
    await joinWaitList({ ...user(2), plan: "pro" });
    await joinWaitList({ ...user(3), plan: "free" });
    await joinWaitList({ ...user(3), plan: "free" });
    await leaveWaitList(user(3));
    expect(await tellWaiters(0)).toBe(0);
    expect(await tellWaiters(1)).toBe(1);
    expect(sendPushToUser).toHaveBeenCalledWith(base + 2, TYPE, expect.objectContaining({ type: "voice_line_free", actionUrl: "/ai" }));
    expect(await tellWaiters(5)).toBe(1);
    expect(await tellWaiters(5)).toBe(0);
    // A wish two hours old is dropped, not answered.
    await joinWaitList({ ...user(4), plan: "pro" });
    expect(await tellWaiters(5, new Date(Date.now() + WAIT_LIST_MS + 60_000))).toBe(0);
  });

  it("keeps a quarter hour's highest value, and alerts for short lines and a refused key", async () => {
    const now = Date.now();
    await peakLine("peak_calls", "all", 3, now);
    await peakLine("peak_calls", "all", 7, now);
    await peakLine("peak_calls", "all", 4, now);
    const stats = await lineStatsSince(new Date(now - 3_600_000));
    expect(stats).toMatchObject([{ kind: "peak_calls", project: "all", value: 7 }]);

    const slot = stats[0].slot;
    await db.insert(voiceLineStats).values([
      { slot, project: "p1", kind: "started", value: 40 },
      { slot, project: "all", kind: "refused:pool_full", value: 2 },
    ]);
    const [made] = await db.insert(voiceProjects).values({ label: "مشروع 1", apiKeyEncrypted: sealProviderKey("AIza-test-key") });
    const notify = vi.fn(async () => 1);
    // Two refusals in forty-two is noise.
    expect(await alertAdmins(now, notify)).toEqual([]);
    await db.insert(voiceLineStats).values({ slot, project: "all", kind: "refused:provider_quota", value: 3 });
    expect(await alertAdmins(now, notify)).toEqual(["busy"]);
    // Its only project is out: that is no line at all, not a busy one.
    await markProjectKey(Number(made.insertId), "refused");
    expect(await alertAdmins(now, notify)).toEqual(["down", `key:${made.insertId}`]);
    await markProjectKey(Number(made.insertId), null);
    expect(await alertAdmins(now, notify)).toEqual(["busy"]);
  });

  it("tells the admins when a key is out, does not open, or leaves no line at all", async () => {
    const notify = vi.fn<(...args: unknown[]) => Promise<number>>(async () => 1);
    const [made] = await db.insert(voiceProjects).values({ label: "مشروع 1", apiKeyEncrypted: sealProviderKey("AIza-test-key").replace(/.{6}$/, "AAAAAA") });
    invalidateVoiceProjects();
    expect(await alertAdmins(Date.now(), notify as never)).toEqual(["down", `key:${made.insertId}`]);
    expect(notify.mock.calls[0][0]).toContain("المكالمات واقفة");
    expect(notify.mock.calls[1][0]).toBe("«مشروع 1»: المفتاح مش بيتفتح");
  });

  it("names the project, the kind, its load and Google's words, and calls the same fault everywhere one problem", async () => {
    const notify = vi.fn<(...args: unknown[]) => Promise<number>>(async () => 1);
    const now = Date.now();
    const load = (n: number) => ({ id: `p${n}`, label: `مشروع ${n}`, inUse: 2, maxCalls: 5, input: 12_000, inputTpm: 65_000 });
    const down = { kind: "fault", reason: "http_503", detail: "The service is overloaded. key AIzaSyABCDEFGHIJ" } as const;
    expect(await reportFault(load(1), down, 60_000, now, notify as never)).toBe("provider_down");
    const [title, body, key] = notify.mock.calls[0] as string[];
    expect(title).toBe("«مشروع 1»: عطل عند جوجل");
    for (const part of ["2 من 5", "12,000", "http_503", "The service is overloaded", "[key]"]) expect(body).toContain(part);
    expect(body).not.toContain("AIzaSy");
    expect(key).toBe("voice-fault:p1:provider_down");
    await reportFault(load(1), down, 0, now, notify as never);
    expect(notify.mock.lastCall![1]).toContain("حصل 2 مرات");
    for (let n = 2; n <= WIDESPREAD; n++) await reportFault(load(n), down, 0, now, notify as never);
    expect(notify.mock.lastCall!.slice(0, 3)).toMatchObject([`عطل عند جوجل على ${WIDESPREAD} مفاتيح`, expect.any(String), "voice-fault:all:provider_down"]);
    const stats = await lineStatsSince(new Date(now - SLOT_MS));
    expect(faultsIn(stats)[0]).toMatchObject({ project: "p1", code: "provider_down", count: 2 });
  });

  it("tells a full project from spent tokens from a key used elsewhere", async () => {
    const notify = vi.fn<(...args: unknown[]) => Promise<number>>(async () => 1);
    const quota = { kind: "quota", reason: "provider_quota" } as const;
    const load = { id: "p1", label: "مشروع 1", inUse: 5, maxCalls: 5, input: 20_000, inputTpm: 65_000 };
    expect(await reportFault(load, quota, 0, Date.now(), notify as never)).toBe("quota_sessions");
    expect(await reportFault({ ...load, input: 60_000 }, quota, 0, Date.now(), notify as never)).toBe("quota_tokens");
    expect(await reportFault({ ...load, inUse: 1 }, quota, 0, Date.now(), notify as never)).toBe("quota_other");
  });
});
