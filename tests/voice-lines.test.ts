import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { userProfiles, voiceLineStats, voiceLineWaiters, voiceProjects } from "../db/schema";
import { db } from "../api/queries/connection";

const { sendPushToUser } = vi.hoisted(() => ({ sendPushToUser: vi.fn<(id: number, type: string, item: object) => Promise<object>>(async () => ({})) }));
vi.mock("../api/notification-engine", () => ({
  sendPushToUser,
  getUserNotificationPrefs: vi.fn(async () => ({ lang: "ar", alertsEnabled: true })),
}));

import { hasTrialConsent, saveTrialConsent } from "../api/services/voice/trial-consent";
import { peakLine, lineStatsSince } from "../api/services/voice/gateway/line-stats";
import { alertAdmins, joinWaitList, leaveWaitList, tellWaiters, WAIT_LIST_MS, waitFrom } from "../api/services/voice/gateway/line-watch";
import { markProjectKey } from "../api/services/voice/gateway/projects";
import { savePersona, savedPersona } from "../api/services/personas/choice";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const suite = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");
const TYPE = "local";
const base = 88_960;
const user = (n: number) => ({ id: base + n, type: TYPE });

async function clean() {
  await db.delete(voiceLineWaiters);
  await db.delete(voiceLineStats);
  await db.delete(voiceProjects);
  await db.delete(userProfiles).where(and(eq(userProfiles.userId, base), eq(userProfiles.userType, TYPE)));
}

it("estimates a wait from a call's usual length and the calls on, between 30 seconds and 5 minutes", () => {
  expect([waitFrom(180, 2), waitFrom(180, 50), waitFrom(1_200, 1), waitFrom(0, 0)]).toEqual([90, 30, 300, 180]);
});

suite("the call lines in MySQL", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await clean();
  });
  afterAll(clean);

  it("keeps the trial agreement beside the other preferences, and takes it back", async () => {
    expect(await hasTrialConsent(user(0))).toBe(false);
    await saveTrialConsent(user(0), true);
    expect(await hasTrialConsent(user(0))).toBe(true);
    // The same number as a Google account is another person.
    expect(await hasTrialConsent({ id: base, type: "oauth" })).toBe(false);
    await savePersona(base, TYPE, "hazem");
    expect(await hasTrialConsent(user(0))).toBe(true);
    await saveTrialConsent(user(0), false);
    expect(await hasTrialConsent(user(0))).toBe(false);
    expect(await savedPersona(base, TYPE)).toBe("hazem");
  });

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
    const [made] = await db.insert(voiceProjects).values({ label: "مشروع 1", apiKeyEncrypted: "x" });
    const notify = vi.fn(async () => 1);
    // Two refusals in forty-two is noise.
    expect(await alertAdmins(now, notify)).toEqual([]);
    await db.insert(voiceLineStats).values({ slot, project: "all", kind: "refused:provider_quota", value: 3 });
    await markProjectKey(Number(made.insertId), "refused");
    expect(await alertAdmins(now, notify)).toEqual(["busy", `key:${made.insertId}`]);
    await markProjectKey(Number(made.insertId), null);
    expect(await alertAdmins(now, notify)).toEqual(["busy"]);
  });
});
