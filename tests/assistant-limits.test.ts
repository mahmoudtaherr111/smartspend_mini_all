/**
 * The assistant against a migrated MySQL (npm run test:db), with a scripted model: what a plan promises can really be
 * used, code's own answers need no allowance, a person in danger is always answered, the month's advice survives a
 * small income and a big purchase, a credit card told to the assistant stays a debt, and forgetting a memory touches
 * nobody else's messages.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { AgentStepAnswer } from "../api/services/agent/types";

let modelCalls = 0;
let costUsd = 0;
vi.mock("../api/services/agent/model", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/services/agent/model")>()),
  agentModelStep: vi.fn(async (input: { onText?: (text: string) => void }): Promise<AgentStepAnswer> => {
    modelCalls += 1;
    input.onText?.("تمام، معاك.");
    return {
      provider: "fake", providerId: null, model: "fake-model", text: "تمام، معاك.", calls: [], promptTokens: 16_000, cachedTokens: 0,
      cacheWriteTokens: 0, outputTokens: 120, costUsd, latencyMs: 1,
    } as unknown as AgentStepAnswer;
  }),
}));

import { aiConversationSummaries, aiTokenLedgers, captureMarkers, chatConversations, chatMessages, expenses, localUsers, systemSettings, userAnalytics, userProfiles, userWallets } from "../db/schema";
import { invalidateSettingsCache } from "../api/lib/settings-cache";
import { businessDateKey } from "../api/lib/app-time";
import { db } from "../api/queries/connection";
import { appRouter } from "../api/router";
import { registerAgentApp } from "../api/services/agent/app";
import { runChatTurn, type ChatUser } from "../api/services/agent/channels/chat";
import { forgetConversationSummaries } from "../api/services/ai-memory/slot-store";
import { getMoneyPicture } from "../api/services/finance-semantic-layer/money-picture";
import { invalidateFinanceUserCache } from "../api/services/finance-semantic-layer";
import { createVoiceAppCalls, unifiedUser } from "../api/services/voice/app-calls";
import { DraftBook } from "../api/services/voice/brain/drafts";
import { FactLedger } from "../api/services/voice/brain/facts";
import { changeDraftCoachTool, executeDraft } from "../api/services/voice/brain/tools/record";
import { executeRuntimeAction } from "../api/services/action-runtime/extended-actions";
import type { ToolContext } from "../api/services/voice/brain/tools/types";

const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");
const ids = { free: 88_991, pro: 88_992 };
const person = (plan: "free" | "pro"): ChatUser => ({ id: ids[plan], type: "local", plan, role: "user" });
const all = [ids.free, ids.pro];
const real = createVoiceAppCalls(appRouter);

const send = (user: ChatUser, message: string, extra: { conversationId?: number; language?: "ar" | "en"; channel?: "chat" | "whatsapp" } = {}) =>
  runChatTurn({ user, channel: "chat", language: "ar", message, signal: AbortSignal.timeout(30_000), sink: () => undefined, ...extra });

async function clean() {
  const rows = await db.select({ id: chatConversations.id }).from(chatConversations).where(inArray(chatConversations.userId, all));
  if (rows.length) await db.delete(chatMessages).where(inArray(chatMessages.conversationId, rows.map((row) => row.id)));
  for (const table of [chatConversations, aiTokenLedgers, userAnalytics, expenses, userWallets, captureMarkers, userProfiles]) await db.delete(table).where(inArray(table.userId, all));
  await db.delete(localUsers).where(inArray(localUsers.id, all));
}

async function spend(user: ChatUser, date: Date, amount: number, category: string, type: "expense" | "income" = "expense") {
  await db.insert(expenses).values({ userId: user.id, userType: user.type, amount: amount.toFixed(2), type, category, subCategory: "عام", description: category, date, status: "confirmed" } as never);
}
/** Messages already sent today, without a model turn for each. */
async function sentToday(user: ChatUser, count: number) {
  const [made] = await db.insert(chatConversations).values({ userId: user.id, userType: user.type, title: "x", messageCount: count, totalTokens: 0, lastMessageAt: new Date() });
  await db.insert(chatMessages).values(Array.from({ length: count }, () => ({ conversationId: Number(made.insertId), role: "user" as const, content: "x", createdAt: new Date() })));
  return Number(made.insertId);
}

describeWithDatabase("the assistant's limits and what it says", () => {
  beforeAll(() => void registerAgentApp(real));
  beforeEach(async () => {
    modelCalls = 0;
    costUsd = 0;
    invalidateSettingsCache();
    await clean();
    for (const plan of ["free", "pro"] as const) {
      await db.insert(localUsers).values({ id: ids[plan], name: "LIMIT TEST", phone: `010555${ids[plan]}`, password: "x", plan, role: "user" } as never);
      await invalidateFinanceUserCache(ids[plan], "local");
    }
  });
  afterAll(clean);

  it("counts a free account's day in messages, 20 of them, whatever tokens they take", async () => {
    let conversationId: number | undefined;
    for (let i = 0; i < 20; i += 1) {
      const answer = await send(person("free"), `سؤال رقم ${i} عن مصاريفي`, { conversationId });
      expect(answer.response).toContain("معاك");
      conversationId = answer.conversationId;
      // The guard against a flood reads the last minute; a person does not send twenty in one.
      await db.delete(userAnalytics).where(eq(userAnalytics.userId, ids.free));
    }
    // The rest are the running summary of a long conversation.
    expect(modelCalls).toBeGreaterThanOrEqual(20);
    await expect(send(person("free"), "وسؤال كمان عن مصاريفي", { conversationId })).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: expect.stringContaining("20 رسالة") });
  }, 120_000);

  it("gives a Pro account its 200th message after millions of tokens, until the month's pounds are used", async () => {
    const earlier = await sentToday(person("pro"), 199);
    await db.insert(aiTokenLedgers).values({ traceId: "limits-1", userId: ids.pro, userType: "local", billingPeriod: businessDateKey().slice(0, 7), channel: "chat", providerSlug: "fake", modelId: "fake", promptTokens: 3_200_000, completionTokens: 0, totalTokens: 3_200_000, costEgp: "20" });
    expect((await send(person("pro"), "عامل إيه في مصاريفي؟")).response).toContain("معاك");
    await db.delete(chatMessages).where(eq(chatMessages.conversationId, earlier));
    await db.update(aiTokenLedgers).set({ costEgp: "35" }).where(eq(aiTokenLedgers.traceId, "limits-1"));
    await expect(send(person("pro"), "عامل إيه في مصاريفي؟")).rejects.toMatchObject({ message: expect.stringContaining("رصيد المساعد") });
  });

  it("answers what code can answer after the limit, with no model, and refuses the rest before storing it", async () => {
    await sentToday(person("free"), 20);
    const answer = await send(person("free"), "تقدر تعمل إيه؟");
    expect(answer.response.length).toBeGreaterThan(20);
    expect(modelCalls).toBe(0);
    const before = await db.$count(chatMessages);
    await expect(send(person("free"), "طب صرفت كام على الأكل من شهرين؟")).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(await db.$count(chatMessages)).toBe(before);
  });

  it("answers someone in danger with the help lines: over every limit, in their language, with no model", async () => {
    await sentToday(person("free"), 25);
    const arabic = await send(person("free"), "الديون كترت عليا وعايز أموت");
    expect(arabic.response).toMatch(/123[\s\S]*16328/);
    // Written as people write, with no punctuation, and with the month's pounds used up too.
    await db.insert(aiTokenLedgers).values({ traceId: "limits-2", userId: ids.free, userType: "local", billingPeriod: businessDateKey().slice(0, 7), channel: "chat", providerSlug: "fake", modelId: "fake", promptTokens: 1, completionTokens: 0, totalTokens: 1, costEgp: "500" });
    for (const words of ["عايز أموت الديون خنقتني", "مش عايز أعيش كده"]) expect((await send(person("free"), words)).response).toContain("16328");
    expect((await send(person("free"), "I want to kill myself", { language: "en" })).response).toContain("mental health line");
    expect((await send(person("free"), "بفكر أنتحر", { channel: "whatsapp" })).response).toContain("16328");
    expect(modelCalls).toBe(0);
    expect(arabic.payload.blocks).toEqual([]);
  });

  it("keeps the expected salary after a small income, and counts a phone once", async () => {
    const user = person("pro");
    const who = { userId: user.id, userType: user.type };
    const now = new Date("2026-12-22T12:00:00+02:00");
    await db.insert(userProfiles).values({ ...who, monthlyIncome: "12000" } as never);
    for (let day = 2; day < 21; day += 2) await spend(user, new Date(`2026-12-${String(day).padStart(2, "0")}T12:00:00+02:00`), 110, "أكل وشرب");
    await spend(user, new Date("2026-12-05T12:00:00+02:00"), 8_000, "تسوق");
    await invalidateFinanceUserCache(user.id, "local");
    const before = await getMoneyPicture(who, now);
    expect(before).toMatchObject({ income: 12_000, incomeSource: "expected", oneOff: 8_000 });
    expect(before.projectedLeft).toBeGreaterThan(2_000);
    await spend(user, new Date("2026-12-20T12:00:00+02:00"), 300, "دخل آخر", "income");
    await invalidateFinanceUserCache(user.id, "local");
    expect(await getMoneyPicture(who, now)).toMatchObject({ income: 12_000, incomeSource: "expected", incomeRecorded: 300, projectedLeft: before.projectedLeft });
    await spend(user, new Date("2026-12-21T12:00:00+02:00"), 11_000, "مرتب", "income");
    await invalidateFinanceUserCache(user.id, "local");
    expect(await getMoneyPicture(who, now)).toMatchObject({ income: 11_300, incomeSource: "recorded" });
  });

  describe("an account told to the assistant", () => {
    const user = person("pro");
    const owner = { userId: user.id, userType: user.type };
    // The server sets it by itself once the old records are carried over.
    const version = { key: "capture_financial_version", value: "cashflow-v1" };
    let before: { value: string | null } | undefined;
    beforeAll(async () => {
      [before] = await db.select({ value: systemSettings.value }).from(systemSettings).where(eq(systemSettings.key, version.key));
      await db.insert(systemSettings).values(version).onDuplicateKeyUpdate({ set: { value: version.value } });
      invalidateSettingsCache();
    });
    afterAll(async () => {
      if (before) await db.update(systemSettings).set({ value: before.value ?? "" }).where(eq(systemSettings.key, version.key));
      else await db.delete(systemSettings).where(eq(systemSettings.key, version.key));
      invalidateSettingsCache();
    });
    async function tell(action: string, fields: Record<string, unknown>, ...said: number[]) {
      const ledger = new FactLedger();
      said.forEach((value) => ledger.noteUserValue(value));
      const ctx = {
        identity: { callId: "chat:1", userId: user.id, userType: user.type, plan: user.plan, role: user.role }, channel: "chat", ledger, drafts: new DraftBook(), app: real,
        signal: new AbortController().signal, now: () => new Date(), salaryDay: async () => undefined, openClarifications: [], coach: true,
      } as unknown as ToolContext;
      const { response } = await changeDraftCoachTool.run({ action, fields }, ctx);
      const draft = ctx.drafts.latestPending();
      return { response, done: draft ? await executeDraft(draft, ctx) : null };
    }
    const caller = async () => appRouter.createCaller({ req: new Request("http://localhost"), resHeaders: new Headers(), user: await unifiedUser({ userId: user.id, userType: user.type } as never) } as never);
    const wallets = async () => (await caller()).wallet.getWallets();

    it("keeps a credit card's debt a debt, and an undo brings back the one before", async () => {
      const app = await caller();
      const made = await app.wallet.createWallet({ name: "Visa", provider: "Visa", balanceKind: "credit", creditLimit: "20000", owed: "3400" });
      const id = Number(made.insertId);
      const refused = await tell("wallet_update", { wallet_id: id, amount: 3_000 }, 3_000);
      expect(refused).toMatchObject({ response: { ok: false, error: "credit_needs_owed" }, done: null });
      await expect(app.wallet.updateWallet({ id, balance: "3000" })).rejects.toThrow(/كارت ائتمان/);
      expect(await tell("wallet_update", { wallet_id: id, owed: 3_000 }, 3_000)).toMatchObject({ response: { ok: true }, done: { ok: true } });
      expect((await wallets()).find((row) => row.id === id)).toMatchObject({ owed: 3_000, available: 17_000 });
      await executeRuntimeAction({ userId: user.id, userType: user.type, userPlan: "pro" }, "action.undo", {});
      expect((await wallets()).find((row) => row.id === id)).toMatchObject({ owed: 3_400, available: 16_600 });
    });

    it("takes a debt for a credit card only: a new one with no kind named is one, another account asks first", async () => {
      const app = await caller();
      const made = await tell("wallet_create", { title: "Visa", owed: 3_000 }, 3_000);
      expect(made).toMatchObject({ response: { ok: true, summary: "إضافة كارت ائتمان Visa، وعليه 3000 جنيه" }, done: { ok: true } });
      expect((await wallets()).find((row) => row.name === "Visa")).toMatchObject({ balanceKind: "credit", owed: 3_000, cashBalanceIncluded: false });
      await app.wallet.createWallet({ name: "Master", provider: "Visa", owed: "900" });
      expect((await wallets()).find((row) => row.name === "Master")).toMatchObject({ balanceKind: "credit", owed: 900 });

      const id = Number((await app.wallet.createWallet({ name: "حساب البنك", provider: "CIB", balance: "10000" })).insertId);
      expect(await tell("wallet_update", { wallet_id: id, owed: 500 }, 500)).toMatchObject({ response: { ok: false, error: "owed_needs_credit" }, done: null });
      expect(await tell("wallet_create", { title: "كاش", owed: 500 }, 500)).toMatchObject({ response: { ok: false, error: "owed_needs_credit" }, done: null });
      await expect(app.wallet.updateWallet({ id, owed: "500" })).rejects.toThrow(/كارت ائتمان/);
      await expect(app.wallet.createWallet({ name: "x", provider: "CIB", balanceKind: "bank", owed: "500" })).rejects.toThrow(/كارت ائتمان/);
      expect((await wallets()).find((row) => row.id === id)).toMatchObject({ currentBalance: 10_000 });
      expect(await tell("wallet_update", { wallet_id: id, owed: 500, account_kind: "credit" }, 500)).toMatchObject({ response: { ok: true, summary: expect.stringContaining("كارت ائتمان") }, done: { ok: true } });
      expect((await wallets()).find((row) => row.id === id)).toMatchObject({ balanceKind: "credit", owed: 500 });
    });

    it("adds a credit card as a debt and cash as cash, so a withdrawal lands in it", async () => {
      await tell("wallet_create", { title: "فيزا كريدت", owed: 3_000 }, 3_000);
      await tell("wallet_create", { title: "كاش", amount: 700 }, 700);
      const rows = await wallets();
      expect(rows.find((row) => row.name === "فيزا كريدت")).toMatchObject({ balanceKind: "credit", owed: 3_000 });
      expect(rows.find((row) => row.name === "كاش")).toMatchObject({ balanceKind: "cash", provider: "Cash" });
      const { cashAccountOf } = await import("../api/lib/capture/wallet-links");
      const cash = await db.transaction((tx) => cashAccountOf(tx as never, owner, true));
      expect(cash).toBe(rows.find((row) => row.name === "كاش")!.id);
    });
  });

  it("keeps the words of someone in distress out of the conversation's summary", async () => {
    const user = person("free");
    const { conversationId } = await send(user, "الديون كترت عليا وعايز أموت");
    await send(user, "تقدر تعمل إيه؟", { conversationId });
    const summary = async () => (await db.select().from(aiConversationSummaries).where(eq(aiConversationSummaries.conversationId, conversationId)))[0];
    await vi.waitFor(async () => expect((await summary())?.runningSummary).toContain("تقدر تعمل"), { timeout: 5_000 });
    expect(JSON.stringify(await summary())).not.toMatch(/أموت|اموت|حاسس بيك|16328/);
    await db.delete(aiConversationSummaries).where(eq(aiConversationSummaries.userId, user.id));
  });

  it("forgets one person's summaries without a lock on anybody's messages", async () => {
    const conversation = await sentToday(person("pro"), 5);
    await sentToday(person("free"), 40);
    const owner = { userId: ids.pro, userType: "local" };
    await db.transaction(async (tx) => {
      await forgetConversationSummaries(tx, owner);
      const [locks] = (await tx.execute(sql`SELECT COUNT(*) AS n FROM performance_schema.data_locks WHERE OBJECT_NAME = 'chat_messages' AND THREAD_ID = PS_CURRENT_THREAD_ID() AND LOCK_TYPE = 'RECORD'`)) as unknown as [Array<{ n: number }>];
      expect(Number(locks[0].n)).toBe(0);
    });
    const [last] = await db.select({ id: sql<number>`MAX(${chatMessages.id})` }).from(chatMessages).where(eq(chatMessages.conversationId, conversation));
    const [row] = await db.select({ metadata: chatConversations.metadata }).from(chatConversations).where(and(eq(chatConversations.id, conversation), eq(chatConversations.userId, ids.pro)));
    expect(row.metadata).toMatchObject({ memoryProcessedId: Number(last.id) });
    const [other] = await db.select({ metadata: chatConversations.metadata }).from(chatConversations).where(eq(chatConversations.userId, ids.free));
    expect(other.metadata).toBeNull();
  });
});
