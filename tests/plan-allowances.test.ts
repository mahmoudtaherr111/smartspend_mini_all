/**
 * The usage card against a real database: for each thing that can refuse a person there is a row, it stands at zero
 * exactly when the refusal comes, and none of them is written in tokens.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { aiRouter } from "../api/ai-router";
import { getSystemSettings } from "../api/lib/settings-cache";
import { recordingOutputCap } from "../api/lib/ai-usage-policy";
import { businessDateKey, shiftMonthKey } from "../api/lib/app-time";
import { db } from "../api/queries/connection";
import { assertModelAllowed } from "../api/services/agent/channels/chat";
import { planAllowances, type AllowanceKey } from "../api/services/plan-allowances";
import { recordingKey, recordingLimits, reserveRecording } from "../api/services/recording/admission";
import { ordinaryReadingReserve } from "../api/services/recording/read-sentence";
import { aiTokenLedgers, captureUsage, chatConversations, chatMessages, localUsers, recordingRequests, recordingUsageMonthly, voiceCalls, voiceUsage } from "../db/schema";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const withDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const id = 89_301;
const person = { id, type: "local" as const, plan: "free", role: "user" };
const today = businessDateKey();
const month = today.slice(0, 7);

const left = async (key: AllowanceKey) => (await planAllowances(person)).find((row) => row.key === key);

async function clean() {
  const mine = (table: { userId: never; userType: never }) => and(eq(table.userId, id as never), eq(table.userType, "local" as never));
  for (const table of [aiTokenLedgers, captureUsage, chatMessages, chatConversations, recordingRequests, recordingUsageMonthly, voiceCalls, voiceUsage]) {
    if ("userId" in table) await db.delete(table).where(mine(table as never));
  }
  await db.delete(localUsers).where(eq(localUsers.id, id));
}

withDatabase("what is left of the plan", () => {
  beforeEach(async () => {
    await clean();
    await db.insert(localUsers).values({ id, name: "test", phone: `0100${id}`, password: "x", plan: "free", role: "user" });
  });
  afterAll(clean);

  const used = (values: Partial<typeof recordingUsageMonthly.$inferInsert>) =>
    db.insert(recordingUsageMonthly).values({ userId: id, userType: "local", month, requests: 0, chargedTokens: 0, reservedTokens: 0, currentDay: today, dailyRequests: 0, ...values });
  const record = async () => {
    const settings = await getSystemSettings();
    const reservedTokens = ordinaryReadingReserve(settings, recordingOutputCap(settings, "free"));
    return reserveRecording(person, recordingKey("text"), settings, () => ({ reservedTokens, plan: null }));
  };

  it("has room in every row for a new person, and says nothing in tokens", async () => {
    const rows = await planAllowances(person);
    for (const row of rows) if (row.limit !== null) expect(row.remaining, row.key).toBeGreaterThan(0);
    expect(rows.map((row) => row.key)).toEqual(expect.arrayContaining(["recordings_day", "recordings_month", "voice_month", "chat_day", "chat_month", "bank_month"]));
    expect(new Set(rows.map((row) => row.unit))).not.toContain("tokens");
    await expect(record()).resolves.toHaveProperty("lease");
  });

  it("stands at zero when the day's recordings, the month's, or what they cost is used up", async () => {
    const limits = recordingLimits(await getSystemSettings(), person);

    await used({ requests: limits.daily, dailyRequests: limits.daily });
    expect(await left("recordings_day")).toMatchObject({ limit: limits.daily, remaining: 0 });
    await expect(record()).rejects.toMatchObject({ code: "FORBIDDEN" });

    await db.delete(recordingUsageMonthly).where(eq(recordingUsageMonthly.userId, id));
    await used({ requests: limits.monthly });
    expect(await left("recordings_month")).toMatchObject({ limit: limits.monthly, remaining: 0 });
    await expect(record()).rejects.toMatchObject({ code: "FORBIDDEN" });

    await db.delete(recordingUsageMonthly).where(eq(recordingUsageMonthly.userId, id));
    await used({ requests: 20, chargedTokens: limits.tokens - 1_000 });
    expect(await left("recordings_month")).toMatchObject({ limit: 20, remaining: 0 });
    await expect(record()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("counts the month's recordings by what one usually costs, before the first of the month", async () => {
    const monthLeft = async (plan: string, now?: Date) =>
      (await planAllowances({ ...person, plan }, now)).find((row) => row.key === "recordings_month")!.remaining!;
    const settings = await getSystemSettings();
    const expected = (plan: string, tokens: number) => {
      const limits = recordingLimits(settings, { ...person, plan });
      const reserve = ordinaryReadingReserve(settings, recordingOutputCap(settings, plan as never));
      return Math.min(limits.monthly, 1 + Math.floor((limits.tokens - reserve) / tokens));
    };

    // Nobody's recordings to go by, then someone else's: days no other test records on.
    const quiet = new Date("2031-05-10T10:00:00Z");
    const busy = new Date("2031-03-10T10:00:00Z");
    await db.insert(recordingRequests).values({
      userId: id, userType: "oauth", requestKey: "allowance-everyone", day: "2031-03-10", month: "2031-03", status: "done",
      chargedTokens: 3_000, leaseUntil: busy, createdAt: new Date(busy.getTime() - 3_600_000),
    });
    try {
      for (const [now, tokens] of [[quiet, 1_600], [busy, 3_000]] as const) {
        // Everyone's average is measured behind the request that asks for it.
        await vi.waitFor(async () => expect(await monthLeft("free", now)).toBe(expected("free", tokens)));
        for (const plan of ["pro", "ultra"]) expect(await monthLeft(plan, now), plan).toBe(expected(plan, tokens));
      }
    } finally {
      await db.delete(recordingRequests).where(eq(recordingRequests.requestKey, "allowance-everyone"));
    }

    // Their own last month says more than everyone's.
    await used({ month: shiftMonthKey(month, -1), currentDay: `${shiftMonthKey(month, -1)}-20`, requests: 20, chargedTokens: 20 * 2_000 });
    for (const plan of ["free", "pro", "ultra"]) expect(await monthLeft(plan), plan).toBe(expected(plan, 2_000));
  });

  it("counts the assistant's messages and its share of the month", async () => {
    const [conversation] = await db.insert(chatConversations).values({ userId: id, userType: "local", title: "t", messageCount: 0, totalTokens: 0, lastMessageAt: new Date() } as never);
    const daily = (await left("chat_day"))!.limit!;
    await db.insert(chatMessages).values(
      Array.from({ length: daily }, () => ({ conversationId: Number(conversation.insertId), userId: id, userType: "local", role: "user", content: "x" }) as never),
    );
    expect(await left("chat_day")).toMatchObject({ remaining: 0 });
    await expect(assertModelAllowed(person as never, await getSystemSettings(), 0)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    await db.delete(chatMessages).where(eq(chatMessages.conversationId, Number(conversation.insertId)));

    await db.insert(aiTokenLedgers).values({
      traceId: `allowance-${Date.now()}`, userId: id, userType: "local", billingPeriod: month, channel: "chat", providerSlug: "gemini",
      modelId: "m", promptTokens: 1, completionTokens: 0, totalTokens: 1, costEgp: "1000",
    } as never);
    expect(await left("chat_month")).toMatchObject({ unit: "percent", limit: 100, remaining: 0 });
    await expect(assertModelAllowed(person as never, await getSystemSettings(), 0)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  });

  it("counts voice seconds and bank payments", async () => {
    const voice = (await left("voice_month"))!.limit!;
    const bank = (await left("bank_month"))!.limit!;
    await db.insert(voiceUsage).values({ userId: id, userType: "local", month, durationSeconds: voice, source: "test" } as never);
    await db.insert(captureUsage).values({ userId: id, userType: "local", period: month, reserved: bank });
    expect(await left("voice_month")).toMatchObject({ unit: "seconds", remaining: 0 });
    expect(await left("bank_month")).toMatchObject({ remaining: 0 });
  });

  it("counts call minutes by what the dollar caps still pay for", async () => {
    // 0.10 USD a day and 0.50 a month at 7.4 cents a minute.
    expect(await left("call_month")).toEqual({ key: "call_month", unit: "seconds", limit: 405, remaining: 405 });
    expect(await left("calls_day")).toEqual({ key: "calls_day", unit: "seconds", limit: 81, remaining: 81 });
    await db.insert(voiceCalls).values({ id: `vc_allow_${id}`, userId: id, userType: "local", status: "ended", engine: "test", model: "m", month, billedSeconds: 60, costUsd: "0.074" });
    expect(await left("call_month")).toMatchObject({ limit: 405, remaining: 345 });
    expect(await left("calls_day")).toMatchObject({ limit: 81, remaining: 21 });
    await db.update(voiceCalls).set({ costUsd: "0.10" }).where(eq(voiceCalls.id, `vc_allow_${id}`));
    expect(await left("calls_day")).toMatchObject({ remaining: 0 });
  });

  it("answers the app", async () => {
    const caller = aiRouter.createCaller({ user: { ...person, name: "test" }, req: new Request("http://localhost/"), ip: "10.0.0.8" } as never);
    await expect(caller.getAllowances()).resolves.toEqual(await planAllowances(person));
    expect(await caller.getUserLimits()).not.toHaveProperty("ai");
  });
});
