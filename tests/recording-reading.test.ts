import { filedAsRead } from "../api/services/recording/saved-reading";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../api/queries/connection";
import { setAiConsent } from "../api/lib/ai-consent";
import { aiConsents,
  aiActionAuditLogs, aiActionMemory, aiPendingActions, chatConversations, chatMessages,
  cashflowSettlements, classificationLogs, commitmentHints, commitmentOverrides, commitmentQuestions, commitmentReminders,
  commitmentScheduleItems, expenseDailyRollups, expenses, inAppNotifications, installmentPlans, ledgerCommitmentJobs, localUsers, pendingClarifications, scheduledCashflows,
  recordingRequests, recordingUsageMonthly, systemSettings, userContacts, userPurposeCounts, users,
} from "../db/schema";
import { aiRouter } from "../api/ai-router";
import { commitmentsRouter } from "../api/commitments-router";
import { adminConsoleRouter } from "../api/admin-console-router";
import { commitPartialReadingInTx, expenseRouter } from "../api/expense-router";
import { settleMatchedPayment } from "../api/services/coach/cashflows";
import { sweepLedgerCommitmentJobs } from "../api/services/coach/reminders";
import { createLedgerEntry } from "../api/services/ledger-writer";
import { understand } from "../api/lib/understanding/engine";
import { assembleContext } from "../api/lib/understanding/reading-context";
import type { LlmRoute } from "../api/lib/llm-router";
import { seasonRange } from "../api/lib/seasons";
import type { ParseResponse } from "../api/services/recording/types";
import { addDays } from "../api/services/coach/schedule";
import { businessDateKey } from "../api/lib/app-time";
import { invalidateSettingsCache } from "../api/lib/settings-cache";
import { readSentence } from "../api/services/recording/read-sentence";
import { advanceRecording, completeRecording, getRecordingReply, getRecordingUsage, recordingKey, recordingPayloadDigest, reserveRecording, settleRecording } from "../api/services/recording/admission";
import { activeChatRecordingQuestion, chatRecordingReplay, runChatRecordingTurn } from "../api/services/action-runtime/chat-recording";
import { cancelAction, confirmAction } from "../api/services/action-runtime";
import { m4aOf } from "./helpers/audio-files";
import { TAXONOMY_VERSION } from "../contracts/taxonomy";

vi.mock("../api/services/recording/read-sentence", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/services/recording/read-sentence")>(),
  readSentence: vi.fn(),
}));

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");

const user = { userId: 88_952, userType: "local" };
const context = { user: { id: user.userId, type: "local", role: "user", plan: "free", name: "Reading Test", email: null } } as never;
const commitments = commitmentsRouter.createCaller(context);
const ledger = expenseRouter.createCaller(context);
const today = businessDateKey();

async function seedRetiredSetting() {
  await db.insert(systemSettings).values({ key: "recording_engine", value: "rules" }).onDuplicateKeyUpdate({ set: { value: "rules" } });
  invalidateSettingsCache();
}

async function clean() {
  if (process.env.RUN_DB_INTEGRATION !== "1") return;
  const scope = <T extends { userId: typeof expenses.userId; userType: typeof expenses.userType }>(table: T) =>
    and(eq(table.userId, user.userId), eq(table.userType, user.userType));
  const threads = await db.select({ id: chatConversations.id }).from(chatConversations).where(scope(chatConversations as never));
  if (threads.length) await db.delete(chatMessages).where(inArray(chatMessages.conversationId, threads.map(({ id }) => id)));
  for (const table of [aiActionAuditLogs, aiActionMemory, aiPendingActions, chatConversations] as const) {
    await db.delete(table).where(scope(table as never));
  }
  for (const table of [cashflowSettlements, commitmentHints, commitmentOverrides, commitmentQuestions, commitmentReminders, commitmentScheduleItems,
    scheduledCashflows, installmentPlans, inAppNotifications, ledgerCommitmentJobs, userPurposeCounts, expenses, userContacts, expenseDailyRollups, classificationLogs, pendingClarifications, recordingUsageMonthly, recordingRequests] as const) {
    await db.delete(table).where(scope(table as never));
  }
  await db.delete(aiConsents).where(eq(aiConsents.userId, user.userId));
  await db.delete(localUsers).where(eq(localUsers.id, user.userId));
  await db.delete(systemSettings).where(eq(systemSettings.key, "recording_engine"));
  invalidateSettingsCache();
}

beforeEach(async () => {
  vi.mocked(readSentence).mockReset();
  await clean();
  if (process.env.RUN_DB_INTEGRATION !== "1") return;
  await db.insert(localUsers).values({ id: user.userId, phone: "syn-reading", name: "Synthetic", password: "synthetic" });
  await setAiConsent({ id: user.userId, type: "local" }, true);
});
afterAll(clean);

/** A reading log row as the recording service writes it: the items, each with its reading. */
async function readingLog(text: string, items: Array<Record<string, unknown>>): Promise<number> {
  const [row] = await db.insert(classificationLogs).values({
    userId: user.userId, userType: user.userType, originalText: text, parsedBy: "ai", finalResult: items, decision: "auto_save", confidence: 100,
  });
  return Number(row.insertId);
}

const schoolReading = (commitmentId: number | null) => ({
  amount: 5000, category: "تعليم", subCategory: "مدرسة", type: "expense", description: "مصاريف يوسف",
  reading: { category: "education", sub: "school_fees", kind: "spending", flow: "out", commitmentId, commitmentDueDay: null, installments: 1, walletId: null, flags: [] },
});

const school = () => commitments.create({ shape: "fixed", kind: "school", title: "مدرسة الأولاد", amount: 5000, remainingCount: 3, startDay: addDays(today, 2) });

const savedRow = async (id: number) => (await db.select().from(expenses).where(and(eq(expenses.id, id), eq(expenses.userId, user.userId), eq(expenses.userType, user.userType))))[0];

describe("atomic recording admission in MySQL", () => {
  const owner = { id: user.userId, type: "local" as const, plan: "free" };
  const limits = { free_daily_limit: "5", recording_monthly_request_limit_free: "3", recording_monthly_token_limit_free: "100" };
  const tokens = (reservedTokens: number) => () => ({ reservedTokens, plan: null });

  itWithDatabase("serializes the last tokens across concurrent recordings and returns unused capacity", async () => {
    const attempts = await Promise.allSettled([
      reserveRecording(owner, recordingKey("typed", "a"), limits, tokens(60)),
      reserveRecording(owner, recordingKey("voice", "b"), limits, tokens(60)),
    ]);
    const [approved] = attempts.filter(result => result.status === "fulfilled");
    expect(attempts.filter(result => result.status === "rejected")).toHaveLength(1);
    expect(approved?.value.lease).toBeDefined();
    expect(await getRecordingUsage(owner)).toMatchObject({ requests: 1, chargedTokens: 0, reservedTokens: 60 });
    await settleRecording(approved.value.lease!, 22);
    await reserveRecording(owner, recordingKey("typed", "next"), limits, tokens(60));
    expect(await getRecordingUsage(owner)).toMatchObject({ requests: 2, chargedTokens: 22, reservedTokens: 60 });
  });

  itWithDatabase("charges speech and provider retries separately while counting and replaying one logical request", async () => {
    const key = recordingKey("voice", "clip");
    const config = { ...limits, recording_monthly_request_limit_free: "1" };
    const first = await reserveRecording(owner, key, config, tokens(25));
    await expect(reserveRecording(owner, key, config, tokens(25))).rejects.toMatchObject({ code: "CONFLICT" });
    await advanceRecording(first.lease!, config, 12, tokens(40));
    await settleRecording(first.lease!, 9);
    const retry = await reserveRecording(owner, key, config, tokens(30));
    const response = {
      text: "دفعت عشر جنيه", items: [], model: "test", parsedBy: "ai" as const,
      decision: "clarify" as const, overallConfidence: 0, processingTimeMs: 10,
      classificationLogId: await readingLog("دفعت عشر جنيه", []),
    };
    await settleRecording(retry.lease!, 17, response);
    const replay = await reserveRecording(owner, key, config, () => { throw new Error("Replay re-admitted"); });
    expect(replay.reply).toEqual(response);
    await expect(reserveRecording(owner, recordingKey("typed", "other"), config, tokens(1))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await getRecordingUsage(owner)).toMatchObject({ requests: 1, chargedTokens: 38, reservedTokens: 0 });
  });

  itWithDatabase("binds a request to its original text or audio payload before admitting another attempt", async () => {
    const text = "تاكسي ٨٠";
    const payload = { text, digest: recordingPayloadDigest("text", text, false) };
    const wrong = { text: "دوا ١٢٠", digest: recordingPayloadDigest("text", "دوا ١٢٠", false) };
    const key = recordingKey("parse:text", "bound");
    const now = new Date();
    const admitted = await reserveRecording(owner, key, limits, tokens(30), now, payload);
    await expect(getRecordingReply(owner, key, wrong)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(reserveRecording(owner, key, limits, tokens(30), now, wrong)).rejects.toMatchObject({ code: "CONFLICT" });
    const response = { text, items: [], decision: "review", classificationLogId: await readingLog(text, []) } as ParseResponse;
    await settleRecording(admitted.lease!, 10, response);
    await expect(getRecordingReply(owner, key, payload)).resolves.toMatchObject(response);
    await expect(getRecordingReply(owner, key, wrong)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(getRecordingReply(owner, key, { ...payload, digest: recordingPayloadDigest("text", text, true) }))
      .rejects.toMatchObject({ code: "CONFLICT" });

    const audio = { digest: recordingPayloadDigest("audio/m4a", "clip-one") };
    const voiceKey = recordingKey("voice-note", "same-client-key");
    const voice = await reserveRecording(owner, voiceKey, limits, tokens(30), now, audio);
    await settleRecording(voice.lease!, 20, response);
    await expect(getRecordingReply(owner, voiceKey, audio)).resolves.toMatchObject(response);
    await expect(getRecordingReply(owner, voiceKey, { digest: recordingPayloadDigest("audio/m4a", "clip-two") }))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect(await getRecordingUsage(owner)).toMatchObject({ requests: 2, chargedTokens: 30 });
  });

  itWithDatabase("publishes the reading and question only when the same lease can commit its replay result", async () => {
    const text = "جبت دوا مش فاكر بكام";
    const payload = { text, digest: recordingPayloadDigest(text) };
    const key = recordingKey("parse:text", "atomic");
    const now = new Date();
    const first = await reserveRecording(owner, key, limits, tokens(30), now, payload);
    const persist = async (tx: Parameters<Parameters<typeof completeRecording>[2]>[0]): Promise<ParseResponse> => {
      const [log] = await tx.insert(classificationLogs).values({
        ...user, originalText: text, parsedBy: "ai", decision: "clarify", confidence: 0,
      });
      const [question] = await tx.insert(pendingClarifications).values({
        ...user, originalText: text, question: "الدوا كان بكام؟",
      });
      return { text, items: [], decision: "clarify", classificationLogId: Number(log.insertId), clarificationId: Number(question.insertId) } as ParseResponse;
    };
    await expect(completeRecording(first.lease!, 15, async tx => {
      await persist(tx);
      throw new Error("simulated loss before the replay result commits");
    })).rejects.toThrow("simulated loss");
    expect(await getRecordingReply(owner, key, payload)).toBeNull();
    expect(await db.select().from(classificationLogs).where(eq(classificationLogs.userId, user.userId))).toHaveLength(0);
    expect(await db.select().from(pendingClarifications).where(eq(pendingClarifications.userId, user.userId))).toHaveLength(0);

    await settleRecording(first.lease!, 15);
    const second = await reserveRecording(owner, key, limits, tokens(30), now, payload);
    await expect(completeRecording(first.lease!, 15, persist)).rejects.toMatchObject({ code: "CONFLICT" });
    const completed = await completeRecording(second.lease!, 15, persist);
    expect(await getRecordingReply(owner, key, payload)).toMatchObject(completed);
    expect(await db.select().from(pendingClarifications).where(eq(pendingClarifications.userId, user.userId))).toHaveLength(1);
    expect(await getRecordingUsage(owner)).toMatchObject({ requests: 1, chargedTokens: 30, reservedTokens: 0 });
  });

  itWithDatabase("checks the daily cap and starts a new balance at Cairo midnight on the first", async () => {
    const config = { ...limits, free_daily_limit: "1", recording_monthly_request_limit_free: "1" };
    const priorMonth = new Date("2026-11-30T21:59:59.000Z");
    const newMonth = new Date("2026-11-30T22:00:00.000Z");
    const results = await Promise.allSettled([
      reserveRecording(owner, recordingKey("typed", "month-a"), config, tokens(75), priorMonth),
      reserveRecording(owner, recordingKey("voice", "month-b"), config, tokens(10), priorMonth),
    ]);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    await reserveRecording(owner, recordingKey("typed", "new-month"), config, tokens(100), newMonth);
    expect(await getRecordingUsage(owner, priorMonth)).toMatchObject({ requests: 1 });
    expect(await getRecordingUsage(owner, newMonth)).toMatchObject({ requests: 1, reservedTokens: 100 });
  });

  itWithDatabase("allows retries of the same request key after unbilled provider outages and after the window passes", async () => {
    const key = recordingKey("typed", "outage-retry");
    const now = new Date("2026-12-10T18:00:00.000Z");

    // Two unbilled provider outages (e.g. 503 with 0 charged tokens) must not lock out attempt 3.
    const try1 = await reserveRecording(owner, key, limits, tokens(20), now);
    await settleRecording(try1.lease!, 0);
    const try2 = await reserveRecording(owner, key, limits, tokens(20), new Date(now.getTime() + 1_000));
    await settleRecording(try2.lease!, 0);
    const try3 = await reserveRecording(owner, key, limits, tokens(20), new Date(now.getTime() + 2_000));
    expect(try3.lease?.attempt).toBe(3);

    const response = {
      text: "تاكسي ٦٠", items: [], model: "test", parsedBy: "ai" as const,
      decision: "auto_save" as const, overallConfidence: 95, processingTimeMs: 10,
      classificationLogId: await readingLog("تاكسي ٦٠", []),
    };
    await settleRecording(try3.lease!, 12, response);
    const replay = await reserveRecording(owner, key, limits, () => { throw new Error("Replay re-admitted"); }, new Date(now.getTime() + 3_000));
    expect(replay.reply).toEqual(response);

    // Billed failures still pause inside the short window, then allow a retry once the window ends.
    const billedKey = recordingKey("typed", "billed-retry");
    const b1 = await reserveRecording(owner, billedKey, limits, tokens(20), now);
    await settleRecording(b1.lease!, 10);
    const b2 = await reserveRecording(owner, billedKey, limits, tokens(20), new Date(now.getTime() + 1_000));
    await settleRecording(b2.lease!, 10);
    await expect(reserveRecording(owner, billedKey, limits, tokens(20), new Date(now.getTime() + 2_000)))
      .rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    const b3 = await reserveRecording(owner, billedKey, limits, tokens(20), new Date(now.getTime() + 11 * 60_000));
    expect(b3.lease?.attempt).toBe(3);
  });

  itWithDatabase("names the limit kind on FORBIDDEN admission errors so clients do not confuse daily or token caps with voice seconds", async () => {
    const now = new Date("2026-12-10T18:00:00.000Z");
    const dailyCfg = { ...limits, free_daily_limit: "1", recording_monthly_request_limit_free: "10", recording_monthly_token_limit_free: "1000" };
    const first = await reserveRecording(owner, recordingKey("typed", "d1"), dailyCfg, tokens(10), now);
    await settleRecording(first.lease!, 10);
    await expect(reserveRecording(owner, recordingKey("typed", "d2"), dailyCfg, tokens(10), now))
      .rejects.toMatchObject({ code: "FORBIDDEN", cause: { limitKind: "daily_recordings" } });

    const monthlyCfg = { ...limits, free_daily_limit: "10", recording_monthly_request_limit_free: "1", recording_monthly_token_limit_free: "1000" };
    await expect(reserveRecording(owner, recordingKey("typed", "m2"), monthlyCfg, tokens(10), now))
      .rejects.toMatchObject({ code: "FORBIDDEN", cause: { limitKind: "monthly_recordings" } });

    const tokenCfg = { ...limits, free_daily_limit: "10", recording_monthly_request_limit_free: "10", recording_monthly_token_limit_free: "15" };
    await expect(reserveRecording(owner, recordingKey("typed", "t2"), tokenCfg, tokens(10), now))
      .rejects.toMatchObject({ code: "FORBIDDEN", cause: { limitKind: "recording_tokens" } });
  });
});

describe("chat recording writes", () => {
  const recorder = { id: user.userId, type: "local" as const, plan: "free" };
  const actionContext = { ...user, userPlan: recorder.plan };
  const unstructured = (content: string) => ({ content });
  const failedReply = () => { throw new Error("synthetic reply failure"); };
  const myLedger = () => db.select().from(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType)));
  const myActions = () => db.select().from(aiPendingActions).where(and(eq(aiPendingActions.userId, user.userId), eq(aiPendingActions.userType, user.userType)));

  async function mockChatRead(text: string, partial = false) {
    const item = schoolReading(null);
    const id = await readingLog(text, [item]);
    if (partial) {
      await db.update(classificationLogs).set({ decision: "clarify", reasoningTraceLight: {
        chatRecording: true, partialBooking: { missing: [{ clause: "دفعت رسوم التوصيل", itemId: randomUUID() }], businessId: null },
      } }).where(eq(classificationLogs.id, id));
    } else {
      await db.update(classificationLogs).set({ reasoningTraceLight: { chatRecording: true } }).where(eq(classificationLogs.id, id));
    }
    vi.mocked(readSentence).mockResolvedValue({
      decision: partial ? "clarify" : "auto_save", classificationLogId: id, partialReady: partial,
      items: [item], trace: { totalTokens: 0 },
    } as Awaited<ReturnType<typeof readSentence>>);
  }

  itWithDatabase("rolls back a failed chat reply and serializes retries of the same turn", async () => {
    const input = { message: "دفعت ٥٠٠٠ مصاريف مدرسة", clientTurnId: randomUUID() };
    await mockChatRead(input.message);
    const intent = { kind: "record" as const, sentence: input.message, requireReview: false, includesQuestion: false };
    await expect(runChatRecordingTurn(recorder, input, intent, failedReply)).rejects.toThrow("synthetic reply failure");
    expect(await myLedger()).toHaveLength(0);
    expect(await myActions()).toHaveLength(0);

    const [first, retry] = await Promise.all([
      runChatRecordingTurn(recorder, input, intent, unstructured),
      runChatRecordingTurn(recorder, input, intent, unstructured),
    ]);
    expect(first).toEqual(retry);
    expect(await myLedger()).toHaveLength(1);
    expect(await myActions()).toHaveLength(2);
    expect(await chatRecordingReplay(recorder, input)).toEqual(first);
    await expect(chatRecordingReplay(recorder, { ...input, message: "دفعت ٣٠ جنيه" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await chatRecordingReplay({ ...recorder, type: "oauth" }, input)).toBeNull();
  });

  itWithDatabase("requires explicit consent, books a reviewed turn once, and forbids cross-conversation approval", async () => {
    const input = { message: "سجل مصروف مدرسة ٥٠٠٠", clientTurnId: randomUUID() };
    const sentence = "مصروف مدرسة ٥٠٠٠";
    await mockChatRead(sentence);
    const draft = await runChatRecordingTurn(recorder, input, {
      kind: "record", sentence, requireReview: true, includesQuestion: false,
    }, unstructured);
    expect(draft.actions[0]).toMatchObject({ name: "expense.create", status: "pending_confirmation" });
    expect(await myLedger()).toHaveLength(0);
    const actionId = Number(draft.actions[0].id);
    await expect(confirmAction({ ...actionContext, conversationId: draft.conversationId + 1 }, actionId)).rejects.toThrow();
    await expect(confirmAction({ ...actionContext, userType: "oauth" }, actionId)).rejects.toThrow();
    const confirms = await Promise.all([confirmAction(actionContext, actionId), confirmAction(actionContext, actionId)]);
    expect(confirms[0]).toEqual(confirms[1]);
    expect(await myLedger()).toHaveLength(1);
    const undone = await confirmAction(actionContext, Number(confirms[0].artifacts?.at(-1)?.payload.actionId), {
      phrase: "تراجع عن العملية",
    });
    expect(undone.actionName).toBe("action.undo");
    expect(await myLedger()).toHaveLength(0);

    const second = await runChatRecordingTurn(recorder, { ...input, clientTurnId: randomUUID() }, {
      kind: "record", sentence, requireReview: true, includesQuestion: false,
    }, unstructured);
    await cancelAction(actionContext, Number(second.actions[0].id));
    await expect(confirmAction(actionContext, Number(second.actions[0].id))).rejects.toThrow();
    expect(await myLedger()).toHaveLength(0);
  });

  itWithDatabase("answers a mixed turn from the committed ledger and leaves a replay read-only", async () => {
    const sentence = "دفعت ٥٠٠٠ مصاريف مدرسة";
    await mockChatRead(sentence);
    const input = { message: `${sentence}، وقولي صرفت كام النهارده؟`, clientTurnId: randomUUID() };
    const intent = { kind: "record" as const, sentence, requireReview: false, includesQuestion: false };
    const first = await runChatRecordingTurn(recorder, input, intent, unstructured);
    expect(first.response).toContain("سجّلت عملية.");
    expect(await myLedger()).toHaveLength(1);
    const replay = await chatRecordingReplay(recorder, input);
    expect(replay?.response).toEqual(first.response);
    expect(await myLedger()).toHaveLength(1);
  });

  itWithDatabase("keeps the complete clause and question atomic and rolls back a failed clarification reply", async () => {
    const [previous] = await db.select().from(systemSettings).where(eq(systemSettings.key, "understanding_auto_save"));
    await db.insert(systemSettings).values({ key: "understanding_auto_save", value: "true" }).onDuplicateKeyUpdate({ set: { value: "true" } });
    invalidateSettingsCache();
    try {
      const input = { message: "دفعت ٥٠٠٠ مصاريف مدرسة ودفعت رسوم التوصيل", clientTurnId: randomUUID() };
      const intent = { kind: "record" as const, sentence: input.message, requireReview: false, includesQuestion: false };
      await mockChatRead(input.message, true);
      await expect(runChatRecordingTurn(recorder, input, intent, failedReply)).rejects.toThrow("synthetic reply failure");
      expect(await myLedger()).toHaveLength(0);
      const initial = await runChatRecordingTurn(recorder, input, intent, unstructured);
      expect(await myLedger()).toHaveLength(1);
      expect(await ledger.getPendingClarifications()).toEqual([]);
      const [conversation] = await db.select().from(chatConversations).where(eq(chatConversations.id, initial.conversationId));
      const question = await activeChatRecordingQuestion(recorder, conversation.id, conversation.metadata);
      expect(question?.question).toContain("رسوم التوصيل");
      const answer = { message: "٥٠", clientTurnId: randomUUID(), conversationId: conversation.id };
      await mockChatRead("دفعت رسوم التوصيل (٥٠)");
      const followup = { kind: "answer" as const, questionId: question!.id };
      await expect(runChatRecordingTurn(recorder, answer, followup, failedReply)).rejects.toThrow("synthetic reply failure");
      expect(await myLedger()).toHaveLength(1);
      expect(await activeChatRecordingQuestion(recorder, conversation.id, conversation.metadata)).toEqual(question);
      const recorded = await runChatRecordingTurn(recorder, answer, followup, unstructured);
      expect(recorded.recordedExpenseIds).toHaveLength(1);
      expect(await myLedger()).toHaveLength(2);
      expect(await chatRecordingReplay(recorder, answer)).toEqual(recorded);
      expect(await activeChatRecordingQuestion(recorder, conversation.id, conversation.metadata)).toBeUndefined();
    } finally {
      if (previous) await db.update(systemSettings).set({ value: previous.value }).where(eq(systemSettings.key, previous.key));
      else await db.delete(systemSettings).where(eq(systemSettings.key, "understanding_auto_save"));
      invalidateSettingsCache();
    }
  });

  itWithDatabase("routes a natural mixed purchase and its named amount reply through the same chat booking", async () => {
    const [previous] = await db.select().from(systemSettings).where(eq(systemSettings.key, "understanding_auto_save"));
    await db.insert(systemSettings).values({ key: "understanding_auto_save", value: "true" })
      .onDuplicateKeyUpdate({ set: { value: "true" } });
    invalidateSettingsCache();
    try {
      const text = "ركبت تاكسي بـ٨٠ وجبت دوا مش فاكر بكام";
      const missing = "جبت دوا مش فاكر بكام";
      const missingId = randomUUID();
      const taxi = { amount: 80, type: "expense", category: "مواصلات", subCategory: "تاكسي",
        reading: { category: "transport", sub: "ride_apps", kind: "spending", flow: "out" } };
      const classificationLogId = await readingLog(text, [taxi]);
      await db.update(classificationLogs).set({ reasoningTraceLight: { chatRecording: true,
        partialBooking: { businessId: null, missing: [{ clause: missing, itemId: missingId }] },
      } }).where(and(eq(classificationLogs.id, classificationLogId), eq(classificationLogs.userId, user.userId),
        eq(classificationLogs.userType, user.userType)));
      const reader = vi.mocked(readSentence);
      reader.mockResolvedValueOnce({ decision: "review", partialReady: true, classificationLogId,
        items: [taxi], trace: { totalTokens: 0 }, model: "fixture",
      } as ParseResponse);
      const first = await runChatRecordingTurn(
        recorder,
        { message: text, clientTurnId: randomUUID() },
        { kind: "record", sentence: text, requireReview: false, includesQuestion: false },
        unstructured,
      );
      expect(first.response).toContain(missing);
      expect(await myLedger()).toMatchObject([{ amount: "80.00" }]);

      const [conv] = await db.select().from(chatConversations).where(eq(chatConversations.id, first.conversationId));
      const pendingQ = await activeChatRecordingQuestion(recorder, conv.id, conv.metadata);
      expect(pendingQ?.question).toContain(missing);

      const med = { amount: 120, type: "expense", category: "صحة", subCategory: "صيدلية", readingItemId: missingId,
        reading: { category: "health", sub: "pharmacy", kind: "spending", flow: "out" } };
      const replyLog = await readingLog("الدوا كان ١٢٠", [med]);
      reader.mockResolvedValueOnce({ decision: "auto_save", classificationLogId: replyLog, items: [med],
        trace: { totalTokens: 0 }, model: "fixture",
      } as ParseResponse);
      const answer = { message: "الدوا كان ١٢٠", conversationId: first.conversationId, clientTurnId: randomUUID() };
      const result = await runChatRecordingTurn(recorder, answer, { kind: "answer", questionId: pendingQ!.id }, unstructured);
      expect(result.response).toContain("سجّلت عملية.");
      expect((await chatRecordingReplay(recorder, answer))?.response).toEqual(result.response);
      expect((await myLedger()).map(row => Number(row.amount)).sort((x, y) => x - y)).toEqual([80, 120]);
      expect(reader).toHaveBeenCalledTimes(2);
    } finally {
      if (previous) await db.update(systemSettings).set({ value: previous.value }).where(eq(systemSettings.key, previous.key));
      else await db.delete(systemSettings).where(eq(systemSettings.key, "understanding_auto_save"));
      invalidateSettingsCache();
    }
  });
});

describe("saving what a reading read (docs/decisions/0052-understanding-engine.md)", () => {
  itWithDatabase("keeps the specific grocery purpose on readback until the user refiles the expense", async () => {
    const text = "شيبسي من الكشك بـ 35";
    const item = { amount: 35, category: "أكل وشرب", subCategory: "بقالة", type: "expense" as const };
    const classificationLogId = await readingLog(text, [{ ...item, reading: {
      taxonomyVersion: TAXONOMY_VERSION, category: "groceries", sub: "packaged_snacks", kind: "spending", flow: "out",
    } }]);
    const { id } = await ledger.create({ ...item, rawText: text, source: "ai_parsed", classificationLogId });
    expect(await ledger.getById({ id })).toMatchObject({ ...item, amount: expect.anything(),
      purposeLabels: { categoryAr: "بقالة وتموين", subAr: "سناكس ومشروبات" },
    });
    await ledger.update({ id, category: "أكل وشرب", subCategory: "دليفري" });
    await ledger.update({ id, category: "أكل وشرب", subCategory: "بقالة" });
    expect((await ledger.getById({ id }))?.purposeLabels).toBeUndefined();
  });
  itWithDatabase("attributes a subcategory edit to the saved reading when the same sentence was read twice", async () => {
    const text = "مصاريف المدرسة 5000";
    const item = schoolReading(null);
    const logId = await readingLog(text, [item]);
    const repeatId = await readingLog(text, [item]);
    const saved = await ledger.create({ ...item, rawText: text, type: "expense", source: "ai_parsed", classificationLogId: logId });
    await ledger.update({ id: saved.id, category: "تعليم", subCategory: "دروس خصوصية" });
    const log = async (id: number) => (await db.select().from(classificationLogs).where(eq(classificationLogs.id, id)))[0];
    expect((await log(logId)).wasCorrected).toBeTruthy();
    expect((await log(repeatId)).wasCorrected).toBeFalsy();
    await db.update(classificationLogs).set({ classificationVersion: "u2-p6-t2.0" }).where(eq(classificationLogs.id, logId));
    const admin = adminConsoleRouter.createCaller({ user: { id: 1, type: "local", role: "admin", staffUntil: Date.now() + 3_600_000 }, req: new Request("http://localhost/"), ip: "127.0.0.1" } as never);
    expect((await admin.understandingQuality({ days: 1 })).groups).toEqual(expect.arrayContaining([
      expect.objectContaining({ version: "u2-p6-t2.0", linked: 1, corrected: 1 }),
    ]));
  });
  itWithDatabase("reviews a clarified reading before writing, and accepts its confirmation only once", async () => {
    // A stale database setting does not change how the question is read.
    await seedRetiredSetting();
    const [question] = await db.insert(pendingClarifications).values({
      ...user, originalText: "دفعت اشتراك بالدولار", question: "اكتب العملية بالمصري", status: "pending",
      contextData: { recordingEngine: "understanding", restateSentence: true, source: "ai_parsed" },
    });
    const item = schoolReading(null);
    const text = "دفعت مصاريف المدرسة 5000 جنيه";
    const logId = await readingLog(text, [item]);
    const reader = vi.mocked(readSentence);
    reader.mockResolvedValueOnce({
      text, decision: "review", classificationLogId: logId, items: [item],
    } as Awaited<ReturnType<typeof readSentence>>);
    const clarificationId = Number(question.insertId);
    const review = await ledger.answerClarification({ clarificationId, answer: text });
    expect(reader).toHaveBeenCalledWith(expect.objectContaining({ text }));
    expect(review).toMatchObject({ savedCount: 0, needsClarification: true, clarificationId });
    expect(review.clarificationQuestion).toContain("5000");
    const rows = () => db.select().from(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType)));
    expect(await rows()).toHaveLength(0);
    const replies = await Promise.allSettled([1, 2].map(() => ledger.answerClarification({ clarificationId, answer: "احفظ" })));
    expect(replies.every(reply => reply.status === "fulfilled")).toBe(true);
    const saved = replies.flatMap(reply => reply.status === "fulfilled" ? reply.value.saved : []);
    expect(saved).toHaveLength(2);
    expect(saved[0]?.id).toBe(saved[1]?.id);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(await rows()).toMatchObject([{ classificationLogId: logId, category: item.category }]);
  });
  itWithDatabase("saves the reviewed entries on any plain agreement and keeps the sentence when the reply holds no entry", async () => {
    const item = schoolReading(null);
    const text = "دفعت مصاريف المدرسة 5000 جنيه";
    const reader = vi.mocked(readSentence);
    const ask = async () => {
      const [question] = await db.insert(pendingClarifications).values({
        ...user, originalText: text, question: "خارج 5000 جنيه", status: "pending",
        contextData: { recordingEngine: "understanding", awaitingReadingReview: true, source: "ai_parsed", items: [item],
          classificationLogId: await readingLog(text, [item]) },
      });
      return Number(question.insertId);
    };
    for (const answer of ["تمام", "نعم", "أحفظ", "Save", "أيوه، احفظها"]) {
      expect(await ledger.answerClarification({ clarificationId: await ask(), answer }), answer).toMatchObject({ savedCount: 1 });
    }
    expect(reader).not.toHaveBeenCalled();

    const clarificationId = await ask();
    reader.mockResolvedValueOnce({
      text: "مش عارف", decision: "clarify", items: [], clarificationQuestion: "«مش عارف» كان بكام؟", askAbout: "amount",
    } as unknown as Awaited<ReturnType<typeof readSentence>>);
    const unsure = await ledger.answerClarification({ clarificationId, answer: "مش عارف" });
    expect(unsure).toMatchObject({ needsClarification: true, noEntryInAnswer: true, clarificationId, reviewItems: [{ amount: 5000 }] });
    expect(unsure).not.toHaveProperty("answerQuestion");
    // A full correction the reader has another question about: that question comes back, and the entries stay.
    const inPounds = "الحساب بالجنيه المصري. اكتب العملية تاني.";
    reader.mockResolvedValueOnce({
      text: "دفعت 100 دولار مصاريف المدرسة", decision: "clarify", items: [], clarificationQuestion: inPounds, askAbout: "amount", restateSentence: true,
    } as unknown as Awaited<ReturnType<typeof readSentence>>);
    expect(await ledger.answerClarification({ clarificationId, answer: "دفعت 100 دولار مصاريف المدرسة" })).toMatchObject({
      noEntryInAnswer: true, answerQuestion: inPounds, clarificationQuestion: "خارج 5000 جنيه", reviewItems: [{ amount: 5000 }],
    });
    const [kept] = await db.select().from(pendingClarifications).where(eq(pendingClarifications.id, clarificationId));
    expect(kept).toMatchObject({ status: "pending", originalText: text, question: "خارج 5000 جنيه" });
    expect(await ledger.answerClarification({ clarificationId, answer: "تمام" })).toMatchObject({ savedCount: 1 });
  });
  itWithDatabase("asks about the model's proposed commitment when no words name it and keeps the v2 purpose", async () => {
    const { id: cashflowId } = await school();
    const classificationLogId = await readingLog("دفعت مصاريف يوسف 5000", [schoolReading(cashflowId)]);

    const saved = await ledger.batchCreate([
      { description: "مصاريف يوسف", rawText: "دفعت مصاريف يوسف 5000", amount: 5000, category: "تعليم", subCategory: "مدرسة", type: "expense", source: "ai_parsed", classificationLogId },
    ]);

    expect(saved.commitmentLinks?.[0]).toMatchObject({ status: "ask", candidates: [{ cashflowId, amount: 5000 }] });
    expect(await db.select().from(cashflowSettlements).where(and(eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType)))).toHaveLength(0);
    const row = await savedRow(saved.ids![0]);
    expect(filedAsRead(row.parsedMetadata)).toBe(true);
  });

  itWithDatabase("settles the named school without borrowing its words for a same-value pharmacy item", async () => {
    const first = await commitments.create({ shape: "fixed", kind: "school", title: "مدرسة سلمى", amount: 3000, remainingCount: 2, startDay: today });
    const second = await commitments.create({ shape: "fixed", kind: "school", title: "مدرسة ملك", amount: 3000, remainingCount: 2, startDay: today });
    const schoolClause = "دفعت ٣٠٠٠ قسط مدرسة سلمى";
    const pharmacyClause = "اشتريت دوا بـ٣٠٠٠";
    const original = schoolClause + " و" + pharmacyClause;
    const schoolItem = { ...schoolReading(second.id), amount: 3000, readingItemId: randomUUID(), clause: schoolClause };
    const pharmacyItem = { amount: 3000, type: "expense" as const, category: "صحة", subCategory: "صيدلية",
      clause: pharmacyClause, readingItemId: randomUUID(), reading: { category: "health", sub: "pharmacy", kind: "spending", flow: "out" } };
    const classificationLogId = await readingLog(original, [schoolItem, pharmacyItem]);
    const saved = await ledger.batchCreate([pharmacyItem, schoolItem].map(item => ({
      amount: item.amount, type: "expense", category: item.category, subCategory: item.subCategory,
      rawText: original, readingItemId: item.readingItemId, classificationLogId,
    })));
    const settlements = await db.select().from(cashflowSettlements).where(and(
      eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType),
    ));
    expect(settlements).toHaveLength(1);
    expect(settlements[0]).toMatchObject({ cashflowId: first.id, expenseId: saved.ids![1], amount: "3000.00" });
  });

  itWithDatabase("does not link the same payment without a reading, and ignores a reading the client sends", async () => {
    const { id: cashflowId } = await school();

    const saved = await ledger.create({
      description: "مصاريف يوسف", rawText: "دفعت مصاريف يوسف 5000", amount: 5000, category: "تعليم", subCategory: "مدرسة", type: "expense", source: "ai_parsed",
      parsedMetadata: { reading: { category: "education", sub: "school_fees", kind: "spending", flow: "out", commitmentId: cashflowId } },
    });

    expect(saved.commitmentLinks?.[0]?.status).not.toBe("linked");
    const row = await savedRow(saved.id);
    expect(filedAsRead(row.parsedMetadata)).toBe(false);
  });

  itWithDatabase("leaves the reading out when the person changed the category before saving", async () => {
    const { id: cashflowId } = await school();
    const classificationLogId = await readingLog("دفعت مصاريف يوسف 5000", [schoolReading(cashflowId)]);

    const saved = await ledger.create({
      description: "مصاريف يوسف", rawText: "دفعت مصاريف يوسف 5000", amount: 5000, category: "أطفال", subCategory: "عام", type: "expense", source: "ai_parsed", classificationLogId,
    });

    const row = await savedRow(saved.id);
    expect(filedAsRead(row.parsedMetadata)).toBe(false);
  });

  itWithDatabase("books a mixed reading once under concurrent retries and asks only about the missing purchase", async () => {
    await db.insert(systemSettings).values({ key: "understanding_auto_save", value: "true" }).onDuplicateKeyUpdate({ set: { value: "true" } });
    invalidateSettingsCache();
    const taxi = { amount: 80, category: "مواصلات", subCategory: "تاكسي", type: "expense", description: "تاكسي",
      readingItemId: "f9aa941b-be44-40f2-9907-430504d37a97",
      reading: { category: "transport", sub: "ride_apps", kind: "spending", flow: "out", taxonomyVersion: TAXONOMY_VERSION } };
    const missingId = "f9aa941b-be44-40f2-9907-430504d37a98";
    const id = await readingLog("ركبت تاكسي بـ٨٠ وجبت دوا مش فاكر بكام", [taxi]);
    try {
      await db.update(classificationLogs).set({ reasoningTraceLight: { partialBooking: {
        businessId: null, missing: [{ clause: "جبت دوا مش فاكر بكام", itemId: missingId }],
      } } }).where(eq(classificationLogs.id, id));
      const call = () => ledger.commitPartialReading({ classificationLogId: id });
      const [a, b] = await Promise.all([call(), call()]);
      // The one that found the reading saved leaves the news of the save out: the app asks for it.
      expect([b.savedIds, b.questions]).toEqual([a.savedIds, a.questions]);
      expect(a.savedIds).toHaveLength(1);
      expect(a.questions).toHaveLength(1);
      const clarificationId = a.questions[0].id;
      const read = vi.mocked(readSentence);
      const medicine = { ...taxi, amount: 120, category: "صحة", subCategory: "صيدلية", description: "دوا",
        readingItemId: missingId, reading: { ...taxi.reading, category: "health", sub: "pharmacy" } };
      read.mockResolvedValueOnce({ decision: "auto_save", classificationLogId: await readingLog("دوا ١٢٠", [medicine]),
        items: [medicine] } as unknown as Awaited<ReturnType<typeof readSentence>>);
      const answered = await ledger.answerClarification({ clarificationId, answer: "الدوا كان ١٢٠" });
      expect(read).toHaveBeenCalledWith(expect.objectContaining({ text: "جبت دوا مش فاكر بكام (الدوا كان ١٢٠)", continuationItemId: missingId }));
      await expect(ledger.answerClarification({ clarificationId, answer: "الدوا كان ١٢٠" }))
        .resolves.toMatchObject({ success: true, savedCount: 1, saved: answered.saved });
      await expect(ledger.answerClarification({ clarificationId, answer: "الدوا كان ١٥٠" })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(read).toHaveBeenCalledTimes(1);
      const rows = await db.select().from(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType)));
      expect(rows.map(row => Number(row.amount)).sort((x,y) => x-y)).toEqual([80,120]);
      const rollups = await db.select().from(expenseDailyRollups).where(and(eq(expenseDailyRollups.userId, user.userId), eq(expenseDailyRollups.userType, user.userType)));
      expect(rollups.reduce((sum, rollup) => sum + Number(rollup.expense), 0)).toBe(200);
      expect((await call()).questions).toEqual([]);
      await db.insert(users).values({ id: user.userId, unionId: "synthetic-reading-scope", name: "Scope fixture" });
      const stranger = expenseRouter.createCaller({ user: { ...user, id: user.userId, type: "oauth" } } as never);
      await expect(stranger.commitPartialReading({ classificationLogId: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    } finally {
      await db.delete(users).where(and(eq(users.id, user.userId), eq(users.unionId, "synthetic-reading-scope")));
      await db.delete(systemSettings).where(eq(systemSettings.key, "understanding_auto_save"));
      invalidateSettingsCache();
    }
  });

  itWithDatabase("preserves two equal-amount purposes across reordering, a correction and undo", async () => {
    const pair = [
      { id: "62b1d870-80a1-48f8-9b06-e34c3a7174c0", sub: "vegetables_fruits", text: "فاكهة" },
      { id: "62b1d870-80a1-48f8-9b06-e34c3a7174c1", sub: "packaged_snacks", text: "شيبسي" },
    ];
    const item = { amount: 50, category: "أكل وشرب", subCategory: "بقالة", type: "expense" as const };
    const logId = await readingLog("فاكهة ٥٠ وشيبسي ٥٠", pair.map(({ id, sub, text }) => ({
      ...item, readingItemId: id, clause: text, reading: { taxonomyVersion: TAXONOMY_VERSION, category: "groceries", sub, kind: "spending", flow: "out" },
    })));
    const saved = await ledger.batchCreate([...pair].reverse().map(({ id }) => ({
      ...item, classificationLogId: logId, readingItemId: id, rawText: "فاكهة ٥٠ وشيبسي ٥٠",
    })));
    const [snacks, fruit] = saved.ids!;
    expect((await savedRow(snacks))).toMatchObject({ purposeSubId: pair[1].sub, parsedMetadata: { readingItemId: pair[1].id, asRead: true } });
    expect((await savedRow(fruit))).toMatchObject({ purposeSubId: pair[0].sub, parsedMetadata: { readingItemId: pair[0].id, asRead: true } });
    await ledger.update({ id: snacks, category: "سكن", subCategory: "منظفات" });
    await ledger.delete({ id: snacks });
    expect(await savedRow(snacks)).toBeUndefined();
    expect((await savedRow(fruit)).amount).toEqual("50.00");
    await expect(ledger.create({ ...item, rawText: "فاكهة", classificationLogId: logId, readingItemId: "ef2d9888-ba5a-4401-a556-ee43f331b70c" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  itWithDatabase("recovers a committed partial payment when the request dies before matching its commitment", async () => {
    await db.insert(systemSettings).values({ key: "understanding_auto_save", value: "true" }).onDuplicateKeyUpdate({ set: { value: "true" } });
    invalidateSettingsCache();
    try {
      const commitment = await school();
      const item = schoolReading(commitment.id);
      const id = await readingLog("دفعت قسط مدرسة الأولاد 5000 وتاكسي مش فاكر بكام", [{ ...item, clause: "دفعت قسط مدرسة الأولاد 5000" }]);
      await db.update(classificationLogs).set({
        reasoningTraceLight: { partialBooking: { businessId: null, missing: [{ clause: "تاكسي مش فاكر بكام", itemId: randomUUID() }] } },
      }).where(and(eq(classificationLogs.id, id), eq(classificationLogs.userId, user.userId), eq(classificationLogs.userType, user.userType)));

      // Commit the same transaction as the route, then drop the in-process continuation.
      const committed = await db.transaction(tx => commitPartialReadingInTx(tx, user, id));
      const expenseId = committed.ids[0];
      const queued = () => db.select().from(ledgerCommitmentJobs).where(and(eq(ledgerCommitmentJobs.expenseId, expenseId),
        eq(ledgerCommitmentJobs.userId, user.userId), eq(ledgerCommitmentJobs.userType, user.userType)));
      const allocations = () => db.select().from(cashflowSettlements).where(and(eq(cashflowSettlements.expenseId, expenseId),
        eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType)));
      expect(await queued()).toHaveLength(1);
      expect(await allocations()).toHaveLength(0);
      await Promise.all([sweepLedgerCommitmentJobs(), sweepLedgerCommitmentJobs()]);
      await sweepLedgerCommitmentJobs();
      expect(await queued()).toHaveLength(0);
      expect(await allocations()).toMatchObject([{ cashflowId: commitment.id, amount: "5000.00" }]);
      expect((await ledger.commitPartialReading({ classificationLogId: id })).savedIds).toEqual([expenseId]);
      await ledger.delete({ id: expenseId });
      expect(await allocations()).toHaveLength(0);
    } finally {
      await db.delete(systemSettings).where(eq(systemSettings.key, "understanding_auto_save"));
      invalidateSettingsCache();
    }
  });

  itWithDatabase("rolls back earlier dates when an automatic multi-date allocation cannot finish", async () => {
    const commitment = await school();
    const payment = await ledger.create({ amount: 10000, type: "expense", category: "تعليم", subCategory: "مدرسة", rawText: "دفع عادي" });
    const input = [{ dueDay: addDays(today, 2), amount: 5000 }, { dueDay: addDays(today, 3), amount: 5000 }];
    await expect(settleMatchedPayment(user, commitment.id, payment.id, input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const linked = await db.select().from(cashflowSettlements).where(and(eq(cashflowSettlements.expenseId, payment.id),
      eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType)));
    expect(linked).toHaveLength(0);
  });

  itWithDatabase("does not restore a superseded commitment hint from a queued reading after a user edit", async () => {
    const commitment = await school();
    const item = schoolReading(commitment.id);
    const classificationLogId = await readingLog("دفعت مصاريف يوسف 5000", [item]);
    const created = await createLedgerEntry(user, {
      ...item, date: new Date(), source: "ai_parsed", classificationLogId,
      rawText: "دفعت مصاريف يوسف 5000", matchCommitments: true, parsedMetadata: { reading: item.reading },
    });
    await ledger.update({ id: created.id!, category: "أطفال", subCategory: "عام" });
    await sweepLedgerCommitmentJobs();
    const allocated = await db.select().from(cashflowSettlements).where(and(eq(cashflowSettlements.expenseId, created.id!),
      eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType)));
    expect(allocated).toHaveLength(0);
  });

  itWithDatabase("includes a category with a negative refund net in this season and its comparison", async () => {
    for (const year of [2025, 2026]) {
      const range = seasonRange("ramadan", year)!;
      await db.insert(expenses).values([
        { ...user, type: "expense", amount: "500.00", category: "أكل وشرب", subCategory: "مطعم", date: range.start, source: "manual" },
        { ...user, type: "expense", amount: "-237.00", category: "صحة", subCategory: "نظارات", date: range.start, source: "manual" },
      ]);
    }
    const report = await ledger.getSeasonSpending({ year: 2026, season: "ramadan" });
    expect(report).toMatchObject({ total: 263, count: 2, previous: { total: 263 } });
    expect(report.byCategory).toContainEqual({ category: "صحة", amount: -237, count: 1 });
  });

  itWithDatabase("writes no draft for a superseded amount, then books the fresh statement exactly once", async () => {
    await db.insert(systemSettings).values({ key: "understanding_auto_save", value: "true" })
      .onDuplicateKeyUpdate({ set: { value: "true" } });
    invalidateSettingsCache();
    try {
      const actual = await vi.importActual<typeof import("../api/services/recording/read-sentence")>("../api/services/recording/read-sentence");
      const owner = { id: user.userId, type: "local" as const, plan: "free" };
      const route: LlmRoute = { slug: "fixture", model: "fixture", protocol: "openai", priority: 0, baseUrl: "", apiKey: "fixture" };
      const fixtureReading = (amount: number) => ({
        loadContext: async () => assembleContext({ today, weekday: "Sunday" }),
        resolveRoutes: async () => [route],
        understand: (input: Parameters<typeof understand>[0]) => understand(input, {
          execute: async () => ({
            text: JSON.stringify({
              events: [{ quote: input.text, amount, kind: "spending", flow: "out", category: "transport",
                sub: "ride_apps", what: "تاكسي", person: "", person_role: "none", person_relation: "",
                commitment: "", installments: 0, wallet: "", date: "", doubt: "none" }],
              ignored: [], numbers: [], ask: "", ask_about: "none",
            }),
            route, promptTokens: 1, completionTokens: 1, cachedTokens: 0, totalTokens: 2, latencyMs: 1,
            attempts: [], attemptTotals: { promptTokens: 1, completionTokens: 1, cachedTokens: 0, totalTokens: 2 },
            degradedSchema: false,
          }),
        }),
      });

      const blocked = await actual.readSentence({
        user: owner, text: "دفعت 50 لأ قصدي 150 للتاكسي", channel: "text", requestKey: recordingKey("parse:text", "superseded"),
      }, fixtureReading(50));
      expect(blocked).toMatchObject({ decision: "clarify", restateSentence: true, items: [] });
      expect(blocked.clarificationId).toBeDefined();
      const rows = () => db.select().from(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType)));
      expect(await rows()).toHaveLength(0);

      const reader = vi.mocked(readSentence);
      reader.mockImplementationOnce(input => actual.readSentence(input, fixtureReading(150)));
      const answer = { clarificationId: blocked.clarificationId!, answer: "دفعت 150 للتاكسي" };
      const saved = await ledger.answerClarification(answer);
      expect(reader).toHaveBeenCalledWith(expect.objectContaining({ text: answer.answer }));
      expect(await ledger.answerClarification(answer)).toMatchObject({ saved: saved.saved, savedCount: 1 });
      expect(await rows()).toMatchObject([{ amount: "150.00" }]);
      const [rollup] = await db.select().from(expenseDailyRollups).where(and(
        eq(expenseDailyRollups.userId, user.userId), eq(expenseDailyRollups.userType, user.userType),
      ));
      expect(rollup.expense).toBe("150.00");
    } finally {
      await db.delete(systemSettings).where(eq(systemSettings.key, "understanding_auto_save"));
      invalidateSettingsCache();
    }
  });

  itWithDatabase("dates a partial booking, its question and the answer by when the phone wrote the sentence", async () => {
    await db.insert(systemSettings).values({ key: "understanding_auto_save", value: "true" }).onDuplicateKeyUpdate({ set: { value: "true" } });
    invalidateSettingsCache();
    try {
      const writtenAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 50 * 3_600_000);
      const [item] = [{ ...schoolReading(null), clause: "دفعت مصاريف يوسف 5000" }];
      const id = await readingLog("دفعت مصاريف يوسف 5000 واشتريت دوا", [item]);
      const own = and(eq(classificationLogs.id, id), eq(classificationLogs.userId, user.userId), eq(classificationLogs.userType, user.userType));
      await db.update(classificationLogs).set({ reasoningTraceLight: { recordedAt: writtenAt.toISOString(),
        partialBooking: { businessId: null, missing: [{ clause: "اشتريت دوا", itemId: randomUUID() }] } } }).where(own);

      // Nothing is booked yet, then the lookup finds what a commit saved even when its reply never arrived.
      const lookup = () => ledger.byClientRequestIds({ clientRequestIds: ["phone-item"], partialLogId: id });
      expect(await lookup()).toEqual([]);
      const committed = await ledger.commitPartialReading({ classificationLogId: id });
      expect((await lookup()).map(row => row.id)).toEqual(committed.savedIds);
      expect((await savedRow(committed.savedIds[0])).date).toEqual(writtenAt);

      vi.mocked(readSentence).mockResolvedValueOnce({
        text: "", items: [{ ...item, amount: 120 }], model: "test", parsedBy: "ai", decision: "auto_save", overallConfidence: 100, processingTimeMs: 1,
      } as unknown as ParseResponse);
      const answered = await ledger.answerClarification({ clarificationId: committed.questions[0].id, answer: "120" });
      expect(readSentence).toHaveBeenCalledWith(expect.objectContaining({ asOf: writtenAt }));
      expect((await savedRow(answered.saved[0].id)).date).toEqual(writtenAt);
    } finally {
      await db.delete(systemSettings).where(eq(systemSettings.key, "understanding_auto_save"));
      invalidateSettingsCache();
    }
  });

  itWithDatabase("an update can unlink the person of an entry or link one by name, as a save does", async () => {
    const entry = { amount: 50, type: "expense" as const, category: "أكل وشرب", subCategory: "مطعم", rawText: "غدا" };
    const { id } = await ledger.create({ ...entry, personName: "كريم" });
    const first = (await savedRow(id!)).contactId;
    expect(first).toBeTruthy();
    await ledger.update({ id: id!, category: entry.category, subCategory: entry.subCategory, relinkPerson: true, personName: "منى" });
    const second = (await savedRow(id!)).contactId;
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    await ledger.update({ id: id!, category: entry.category, subCategory: entry.subCategory, relinkPerson: true });
    expect((await savedRow(id!)).contactId).toBeNull();
  });

  itWithDatabase("a voice note waiting out a speech outage does not use up the person's monthly tokens", async () => {
    const voice = aiRouter.createCaller(context);
    const note = { audioBase64: m4aOf(20).toString("base64"), mimeType: "audio/mp4", durationSeconds: 20 };
    const usage = () => getRecordingUsage({ id: user.userId, type: "local" });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.now();
      const again = async (clientRequestId: string, times: number) => {
        for (let i = 0; i < times; i++) {
          vi.setSystemTime(start + i * 11 * 60_000);
          await expect(voice.parseVoiceExpense({ ...note, clientRequestId })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
        }
      };
      // The provider answers with an error: nobody is billed.
      vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
      await again("outage-503", 4);
      expect(fetch).toHaveBeenCalled();
      expect(await usage()).toMatchObject({ requests: 1, chargedTokens: 0, reservedTokens: 0 });

      // The connection drops, which may have been billed: counted once for the recording.
      vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
      await again("outage-dropped", 1);
      const once = (await usage()).chargedTokens;
      expect(once).toBeGreaterThan(0);
      await again("outage-dropped", 4);
      expect((await usage()).chargedTokens).toBe(once);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  itWithDatabase("rejects confirmation of an older stored draft that conflicts with the spoken amount", async () => {
    const item = { ...schoolReading(null), reviewReasons: ["amount_outside_quote"] };
    const [question] = await db.insert(pendingClarifications).values({
      ...user, originalText: "دفعت 50 للمدرسة", question: "أكد اكتب احفظ", status: "pending",
      contextData: { recordingEngine: "understanding", awaitingReadingReview: true, items: [item] },
    });
    await expect(ledger.answerClarification({ clarificationId: Number(question.insertId), answer: "احفظ" }))
      .rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const rows = await db.select().from(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType)));
    expect(rows).toHaveLength(0);
  });

  itWithDatabase("does not offer an installment amount when the recording needs a fresh statement", async () => {
    const commitment = await school();
    const text = "دفعت قسط مدرسة الأولاد";
    await expect(commitments.forSentence({ text })).resolves.toMatchObject({ cashflowId: commitment.id, amount: 5000 });
    await expect(commitments.forSentence({ text: `لو ${text}` })).resolves.toBeNull();
    await expect(commitments.forSentence({ text: `${text} 120` })).resolves.toBeNull();
    await db.insert(pendingClarifications).values({
      ...user, originalText: text, question: "اكتب العملية كاملة", status: "pending",
      contextData: { recordingEngine: "understanding", restateSentence: true },
    });
    await expect(commitments.forSentence({ text })).resolves.toBeNull();
  });

  itWithDatabase("keeps an explicit purpose edit even when both leaves have the same old filing", async () => {
    const result = await ledger.create({ type: "expense", category: "أكل وشرب", subCategory: "بقالة", amount: 75,
      rawText: "طلبات", purpose: { category: "groceries", sub: "vegetables_fruits" } });
    expect(await savedRow(result.id)).toMatchObject({ purposeCategoryId: "groceries", purposeSubId: "vegetables_fruits" });
    await ledger.update({ id: result.id, purpose: { category: "groceries", sub: "packaged_snacks" } });
    expect(await savedRow(result.id)).toMatchObject({ category: "أكل وشرب", subCategory: "بقالة", purposeSubId: "packaged_snacks", amount: "75.00" });
    await expect(ledger.update({ id: result.id, purpose: { category: "salary", sub: "other" } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await savedRow(result.id)).purposeSubId).toBe("packaged_snacks");
  });

  itWithDatabase("keeps old log rows without inventing reading metadata", async () => {
    await seedRetiredSetting();
    const classificationLogId = await readingLog("دفعت مصاريف يوسف 5000", [{ amount: 5000, category: "تعليم", subCategory: "مدرسة", type: "expense" }]);

    const saved = await ledger.create({
      description: "مصاريف يوسف", rawText: "دفعت مصاريف يوسف 5000", amount: 5000, category: "تعليم", subCategory: "مدرسة", type: "expense", source: "ai_parsed", classificationLogId,
    });

    expect(saved.commitmentLinks?.[0]?.status).not.toBe("linked");
    const row = await savedRow(saved.id);
    expect(filedAsRead(row.parsedMetadata)).toBe(false);
  });

  itWithDatabase("refuses a repeated clientRequestId with changed content and lets clients look up saved request ids", async () => {
    const key = "save-idemp-single-1";
    const first = await ledger.create({
      type: "expense", category: "أكل وشرب", subCategory: "قهوة", amount: 100,
      description: "قهوة", rawText: "قهوة 100", source: "ai_parsed", clientRequestId: key,
    });
    // Exact retry succeeds as idempotent duplicate.
    const same = await ledger.create({
      type: "expense", category: "أكل وشرب", subCategory: "قهوة", amount: 100,
      description: "قهوة", rawText: "قهوة 100", source: "ai_parsed", clientRequestId: key,
    });
    expect(same).toMatchObject({ id: first.id, duplicate: true });

    // Changed content under the same key is refused with CONFLICT instead of silently keeping 100.
    await expect(ledger.create({
      type: "expense", category: "أكل وشرب", subCategory: "قهوة", amount: 150,
      description: "قهوة", rawText: "قهوة 100", source: "ai_parsed", clientRequestId: key,
    })).rejects.toMatchObject({ code: "CONFLICT" });

    // Batch save: exact retry is idempotent, changed amount on a known key is refused with CONFLICT.
    const batch = await ledger.batchCreate([
      { type: "expense", category: "أكل وشرب", subCategory: "قهوة", amount: 10, description: "قهوة", rawText: "قهوة 10 وعيش 20", source: "ai_parsed", clientRequestId: "batch-k:0" },
      { type: "expense", category: "أكل وشرب", subCategory: "مخبوزات", amount: 20, description: "عيش", rawText: "قهوة 10 وعيش 20", source: "ai_parsed", clientRequestId: "batch-k:1" },
    ]);
    expect(batch.ids).toHaveLength(2);
    await expect(ledger.batchCreate([
      { type: "expense", category: "أكل وشرب", subCategory: "قهوة", amount: 15, description: "قهوة", rawText: "قهوة 10 وعيش 20", source: "ai_parsed", clientRequestId: "batch-k:0" },
      { type: "expense", category: "أكل وشرب", subCategory: "مخبوزات", amount: 20, description: "عيش", rawText: "قهوة 10 وعيش 20", source: "ai_parsed", clientRequestId: "batch-k:1" },
    ])).rejects.toMatchObject({ code: "CONFLICT" });

    // Lookup returns what the server actually saved for those clientRequestIds.
    const found = await ledger.byClientRequestIds({ clientRequestIds: [key, "batch-k:0", "batch-k:1", "missing-key"] });
    expect(found.map((r) => ({ id: r.id, key: r.clientRequestId, amount: Number(r.amount) }))).toEqual(
      expect.arrayContaining([
        { id: first.id, key, amount: 100 },
        { id: batch.ids![0], key: "batch-k:0", amount: 10 },
        { id: batch.ids![1], key: "batch-k:1", amount: 20 },
      ]),
    );
    expect(found).toHaveLength(3);
  });

  itWithDatabase("dates an offline create or batchCreate from recordedAt within a sane range when no explicit date was sent", async () => {
    // 10 hours ago: well inside the sane range (30 days), simulates queuing at 23:50 and flushing at 09:00 next day.
    const writtenAt = new Date(Date.now() - 10 * 60 * 60 * 1000);
    const saved = await ledger.create({
      type: "expense", category: "مواصلات", subCategory: "تاكسي", amount: 60,
      description: "تاكسي", rawText: "تاكسي 60", source: "ai_parsed",
      recordedAt: writtenAt.toISOString(),
    });
    const row = await savedRow(saved.id);
    expect(Math.abs(row.date.getTime() - writtenAt.getTime())).toBeLessThan(2000);

    // Out-of-range recordedAt (60 days ago or 2 hours in the future) falls back to server now.
    const ancient = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const batch = await ledger.batchCreate([
      { type: "expense", category: "أكل وشرب", subCategory: "قهوة", amount: 25, description: "قهوة", rawText: "قهوة 25", source: "ai_parsed", recordedAt: ancient.toISOString() },
      { type: "expense", category: "أكل وشرب", subCategory: "شاي", amount: 15, description: "شاي", rawText: "شاي 15", source: "ai_parsed", recordedAt: future.toISOString() },
    ]);
    const r0 = await savedRow(batch.ids![0]);
    const r1 = await savedRow(batch.ids![1]);
    expect(Math.abs(Date.now() - r0.date.getTime())).toBeLessThan(60_000);
    expect(Math.abs(Date.now() - r1.date.getTime())).toBeLessThan(60_000);
  });
});
