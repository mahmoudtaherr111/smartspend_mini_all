/**
 * What a voice note may cost, against a real database with the providers stubbed: its length is read from the file, the
 * month is charged that length, and nothing is sent when the plan or the day has no room for it.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { aiRouter } from "../api/ai-router";
import { businessDateKey } from "../api/lib/app-time";
import { forgetDailyCostReading } from "../api/lib/feature-switches";
import { cacheDel } from "../api/lib/redis-client";
import { appRouter } from "../api/router";
import { db } from "../api/queries/connection";
import { getSystemSettings } from "../api/lib/settings-cache";
import { ceilingNeed, loadAiCeilingNeeds } from "../api/services/ai-ceiling";
import { addDays } from "../api/services/coach/schedule";
import { admitVoiceNote, hearVoiceNote, transcribeVoiceNote } from "../api/services/recording/speech";
import { getVoiceSecondsThisMonth } from "../api/services/recording/voice-seconds";
import { setAiConsent } from "../api/lib/ai-consent";
import { aiTokenLedgers, expenseDailyRollups, localUsers, recordingRequests, recordingUsageMonthly, voiceUsage } from "../db/schema";
import { m4aOf, oggOf } from "./helpers/audio-files";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const withDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const id = 89_377;
const person = { id, type: "local" as const, plan: "free" };
const route = { provider: "gemini" as const, model: "gemini-3.5-flash-lite", apiKey: "k", slot: "key1" as const };

async function clean() {
  for (const table of [aiTokenLedgers, expenseDailyRollups, recordingRequests, recordingUsageMonthly, voiceUsage]) {
    await db.delete(table).where(and(eq(table.userId, id), eq(table.userType, "local")));
  }
  await db.delete(localUsers).where(eq(localUsers.id, id));
}

function google(text: string, tokens: number) {
  const answer = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: tokens, candidatesTokenCount: 10, totalTokenCount: tokens + 10 } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
  vi.stubGlobal("fetch", answer);
  return answer;
}

withDatabase("a voice note is paid for by its real length", () => {
  beforeEach(async () => {
    await clean();
    forgetDailyCostReading();
    await db.insert(localUsers).values({ id, name: "test", phone: `0100${id}`, password: "x", plan: "free", role: "user" });
    await setAiConsent({ id, type: "local" }, true);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  afterAll(clean);

  it("has no way in that takes a length from the caller", () => {
    expect(Object.keys(appRouter._def.procedures)).not.toContain("ai.speechToText");
  });

  it("refuses an hour said to be one second, before any model is asked", async () => {
    const asked = google("قهوة 50", 115_000);
    const caller = aiRouter.createCaller({ user: { ...person, role: "user", name: "test" }, req: new Request("http://localhost/"), ip: "10.0.0.9" } as never);
    const hour = m4aOf(3_600, 1_500).toString("base64");
    await expect(caller.parseVoiceExpense({ audioBase64: hour, mimeType: "audio/mp4", durationSeconds: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.parseVoiceExpense({ audioBase64: Buffer.alloc(900_000, 7).toString("base64"), mimeType: "audio/ogg", durationSeconds: 1 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(hearVoiceNote(person, { bytes: oggOf(600), mimeType: "audio/ogg; codecs=opus" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(asked).not.toHaveBeenCalled();
    expect(await getVoiceSecondsThisMonth(id, "local")).toBe(0);
  });

  it("hears a WhatsApp voice note and charges the month its length", async () => {
    google("قهوة 50", 460);
    await expect(hearVoiceNote(person, { bytes: oggOf(12), mimeType: "audio/ogg; codecs=opus" })).resolves.toBe("قهوة 50");
    expect(await getVoiceSecondsThisMonth(id, "local")).toBe(12);
  });

  it("stops notes sent together at the day's ceiling", async () => {
    const asked = google("قهوة 50", 1_900);
    const base = await getSystemSettings();
    const spent = await loadToday();
    const note = await admitVoiceNote(person, base, { audioBase64: m4aOf(58).toString("base64"), mimeType: "audio/mp4" });
    // Room for a few of them above what the day already holds.
    const settings = { ...base, ai_daily_cost_cap_usd: String(spent + 0.005), ai_daily_free_share_percent: "100" };
    const results = await Promise.allSettled(Array.from({ length: 40 }, () => transcribeVoiceNote(person, settings, note, [route])));
    const heard = results.filter((result) => result.status === "fulfilled").length;
    expect(heard).toBeGreaterThan(0);
    expect(heard).toBeLessThan(10);
    expect(asked).toHaveBeenCalledTimes(heard);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await loadToday()).toBeLessThanOrEqual(spent + 0.005);
  });

  it("shows the console what the ceilings would need for the active accounts", async () => {
    const yesterday = new Date(Date.now() - 86_400_000);
    await db.insert(aiTokenLedgers).values({
      traceId: randomUUID(), userId: id, userType: "local", billingPeriod: "2026-01", channel: "parse", providerSlug: "gemini", modelId: "m",
      costUsd: "0.02000000", createdAt: yesterday,
    });
    await db.insert(expenseDailyRollups).values({ userId: id, userType: "local", day: businessDateKey(yesterday), txnCount: 1 });
    for (const key of await kept()) await cacheDel(key);
    const needs = await loadAiCeilingNeeds({ ai_daily_cost_cap_usd: "50" });
    expect(needs.general.capUsd).toBe(50);
    expect(needs.general.personDayUsd).toBeGreaterThan(0);
    expect(needs.bank.capUsd).toBe(50);
    expect(needs.activeAccounts).toBeGreaterThanOrEqual(1);

    // A finished day is read once.
    await db.delete(aiTokenLedgers).where(and(eq(aiTokenLedgers.userId, id), eq(aiTokenLedgers.userType, "local")));
    expect((await loadAiCeilingNeeds({ ai_daily_cost_cap_usd: "50" })).general.personDayUsd).toBe(needs.general.personDayUsd);
    for (const key of await kept()) await cacheDel(key);
  });
});

/** What `loadAiCeilingNeeds` keeps between openings of the page. */
async function kept(): Promise<string[]> {
  const today = businessDateKey(new Date());
  return [`admin:active-accounts:${today}`, ...[1, 2, 3, 4, 5, 6, 7].map((days) => `admin:ai-day-cost:${addDays(today, -days)}`)];
}

async function loadToday(): Promise<number> {
  const { generalCostUsdSince } = await import("../api/lib/ai-ledger");
  const { startOfBusinessDay } = await import("../api/lib/app-time");
  return generalCostUsdSince(startOfBusinessDay(new Date()));
}

describe("what a ceiling needs", () => {
  it("is every active account at what a person costs on a day", () => {
    // 35,000 people at four readings of 0.2 cents.
    expect(ceilingNeed(50, 35_000, [{ usd: 8, people: 1_000 }])).toMatchObject({ neededUsd: 280, short: true });
    expect(ceilingNeed(300, 35_000, [{ usd: 8, people: 1_000 }]).short).toBe(false);
    expect(ceilingNeed(50, 100, [])).toMatchObject({ neededUsd: null, short: false });
    expect(ceilingNeed(0, 35_000, [{ usd: 8, people: 1_000 }]).short).toBe(false);
  });
});
