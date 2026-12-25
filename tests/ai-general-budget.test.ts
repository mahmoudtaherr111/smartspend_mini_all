/**
 * The general monthly AI budget against a real `ai_token_ledgers`: it counts this Cairo month's receipts,
 * goals, reports and business calls of the caller only, never the assistant, recordings, bank messages or the live
 * call (they have allowances of their own), restarts with the month, and an admin's reset counts only what follows it.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../api/queries/connection";
import { businessDateKey } from "../api/lib/app-time";
import { generalUsageResetKey, getAiBudget, getMonthlyGeneralUsage } from "../api/lib/ai-usage-policy";
import { aiTokenLedgers } from "../db/schema";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const withDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const user = { id: 88_971, type: "local" as const };
const stranger = { id: 88_972, type: "local" as const };
const period = businessDateKey().slice(0, 7);
const lastPeriod = (() => {
  const [year, month] = period.split("-").map(Number);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
})();

async function clean() {
  for (const who of [user, stranger]) {
    await db.delete(aiTokenLedgers).where(and(eq(aiTokenLedgers.userId, who.id), eq(aiTokenLedgers.userType, who.type)));
  }
}

async function spend(who: typeof user, channel: string, tokens: number, billingPeriod = period) {
  await db.insert(aiTokenLedgers).values({
    traceId: randomUUID(),
    userId: who.id,
    userType: who.type,
    billingPeriod,
    channel,
    providerSlug: "gemini",
    modelId: "gemini-3.1-flash-lite",
    promptTokens: tokens,
    completionTokens: 0,
    totalTokens: tokens,
  });
}

withDatabase("general monthly AI budget", () => {
  beforeEach(clean);
  afterAll(clean);

  it("counts this month's general features and nothing with its own allowance", async () => {
    await spend(user, "image", 1_500);
    await spend(user, "goal", 120);
    await spend(user, "report", 200);
    await spend(user, "business", 80);
    // The assistant has its messages a day and pounds a month.
    for (const channel of ["chat", "whatsapp", "chat_analyst", "whatsapp_memory", "chat_market_search"]) await spend(user, channel, 16_000);
    // Recordings, a voice note's transcription, bank messages and the live call are counted elsewhere.
    await spend(user, "parse", 9_000);
    await spend(user, "speech", 800);
    await spend(user, "capture", 700);
    await spend(user, "voice", 300);
    await spend(user, "voice_call", 400);
    await spend(user, "voice_memory", 60);
    // Last month and another person never count.
    await spend(user, "image", 5_000, lastPeriod);
    await spend(stranger, "image", 999);

    expect(await getMonthlyGeneralUsage(user, {})).toBe(1_900);
  });

  it("is what the plan's budget compares with its monthly limit", async () => {
    await spend(user, "goal", 1_700);
    await spend(user, "parse", 40_000);
    const budget = await getAiBudget({ ...user, plan: "free" }, "report", { free_token_limit: "2000" });
    expect(budget.used).toBe(1_700);
    expect(budget.remaining).toBe(300);
  });

  it("counts only what follows an admin's reset in the same month", async () => {
    await spend(user, "image", 1_000);
    const [last] = await db.select({ id: sql<number>`COALESCE(MAX(${aiTokenLedgers.id}), 0)` }).from(aiTokenLedgers);
    await spend(user, "image", 50);
    const key = generalUsageResetKey(user);
    expect(await getMonthlyGeneralUsage(user, { [key]: `${period}:${Number(last.id)}` })).toBe(50);
    // A marker from another month changes nothing.
    expect(await getMonthlyGeneralUsage(user, { [key]: `${lastPeriod}:${Number(last.id)}` })).toBe(1_050);
  });
});
