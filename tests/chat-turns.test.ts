/**
 * What a chat message writes outlives its answer, against a migrated MySQL (npm run test:db): the model failing after
 * a save, the server stopping at any point of it, the same message sent again, a tap or an undo asked twice. The
 * ledger, the drafts and the app's procedures are real; the model's steps and the sentence reader are scripted.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { AgentEvent, AgentStepAnswer } from "../api/services/agent/types";

type Step = () => Partial<AgentStepAnswer> | Promise<Partial<AgentStepAnswer>>;
const steps: Step[] = [];
let modelCalls = 0;

vi.mock("../api/services/agent/model", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/services/agent/model")>()),
  agentModelStep: vi.fn(async (input: { onText?: (text: string) => void }) => {
    modelCalls += 1;
    const answer = await (steps.shift() ?? (() => ({ text: "تمام، معاك." })))();
    if (answer.text) input.onText?.(answer.text);
    return {
      provider: "fake", providerId: null, model: "fake-model", text: "", calls: [], promptTokens: 0, cachedTokens: 0,
      cacheWriteTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: 1, ...answer,
    };
  }),
}));

import { aiConsents, chatConversations, chatMessages, expenseDailyRollups, expenses, localUsers } from "../db/schema";
import { stateDel } from "../api/lib/redis-client";
import { setAiConsent } from "../api/lib/ai-consent";
import { db } from "../api/queries/connection";
import { appRouter } from "../api/router";
import { registerAgentApp } from "../api/services/agent/app";
import { actOnDraft, runChatTurn, turnStatus, undoReceipt, type ChatUser } from "../api/services/agent/channels/chat";
import { createVoiceAppCalls } from "../api/services/voice/app-calls";
import type { ParseOutcome, VoiceAppCalls } from "../api/services/voice/brain/tools/types";

const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const user: ChatUser = { id: 88_976, type: "local", plan: "pro", role: "user" };
const mine = and(eq(expenses.userId, user.id), eq(expenses.userType, user.type));
const real = createVoiceAppCalls(appRouter);

/** «دفعت 60 عصير» as the reader files it; `review` leaves it for the person's yes. */
function parsed(text: string, decision: ParseOutcome["decision"] = "auto_save"): ParseOutcome {
  const items = [...text.matchAll(/(\d+) (\S+)/g)].map((match) => ({ amount: Number(match[1]), type: "expense", category: "أكل وشرب", subCategory: "عام", description: match[2] }));
  return { decision, items };
}
const app = (over: Partial<VoiceAppCalls> = {}) => registerAgentApp({ ...real, parseExpense: async (_identity, text) => parsed(text), ...over });

const call = (name: string, args: Record<string, unknown>) => ({ id: `c_${name}`, name, args });
const records = (words: string, ...others: Array<ReturnType<typeof call>>): Step => () => ({ calls: [...others, call("record_draft", { words })] });
const breaks: Step = () => {
  throw new Error("overloaded");
};
const never = () => new Promise<never>(() => undefined);
const readsToo = call("money_query", { metric: "total", period: "today" });

function send(message: string, extra: { clientTurnId?: string; conversationId?: number } = {}) {
  const events: AgentEvent[] = [];
  const answer = runChatTurn({ user, channel: "chat", message, language: "ar", signal: AbortSignal.timeout(30_000), sink: (event) => events.push(event), ...extra });
  return { answer, events };
}
async function ledger() {
  return db.select().from(expenses).where(mine).orderBy(expenses.id);
}
/** An entry as the person knows it: all but its number, its key and when the row was written. */
const sameEntry = (row: typeof expenses.$inferSelect) => ({ ...row, id: 0, clientRequestId: null, createdAt: null, updatedAt: null });
const amounts = async () => (await ledger()).map((row) => Number(row.amount));
const thread = async (conversationId: number) =>
  db.select().from(chatMessages).where(eq(chatMessages.conversationId, conversationId)).orderBy(chatMessages.id);
/** The process answering this message is gone: its locks run out, and nothing it held in memory is left. */
async function serverStops(clientTurnId: string) {
  await stateDel(`agent:running:${user.type}:${user.id}:${clientTurnId}`);
  await stateDel(`agent:turn:${user.type}:${user.id}`);
}
async function until(check: () => Promise<boolean> | boolean) {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("never happened");
}

async function clean() {
  const rows = await db.select({ id: chatConversations.id }).from(chatConversations).where(and(eq(chatConversations.userId, user.id), eq(chatConversations.userType, user.type)));
  if (rows.length) await db.delete(chatMessages).where(inArray(chatMessages.conversationId, rows.map((row) => row.id)));
  await db.delete(chatConversations).where(and(eq(chatConversations.userId, user.id), eq(chatConversations.userType, user.type)));
  await db.delete(expenses).where(mine);
  await db.delete(expenseDailyRollups).where(and(eq(expenseDailyRollups.userId, user.id), eq(expenseDailyRollups.userType, user.type)));
  await db.delete(aiConsents).where(eq(aiConsents.userId, user.id));
  await db.delete(localUsers).where(eq(localUsers.id, user.id));
}

describeWithDatabase("a chat message and what it writes", () => {
  let turn = 0;
  const newKey = () => `turn_${Date.now()}_${++turn}`;

  beforeEach(async () => {
    steps.length = 0;
    modelCalls = 0;
    await stateDel(`agent:turn:${user.type}:${user.id}`);
    await clean();
    await db.insert(localUsers).values({ id: user.id, name: "CHAT TEST", phone: "01055553333", password: "x", plan: "pro", role: "user" } as never);
    await setAiConsent({ id: user.id, type: "local" }, true);
    app();
  });
  afterAll(clean);

  it("keeps the receipt when the model fails after the save, and a second send asks before saving again", async () => {
    const key = newKey();
    steps.push(records("دفعت 60 عصير", readsToo), breaks);
    const { answer, events } = send("دفعت 60 عصير وصرفت كام النهارده؟", { clientTurnId: key });
    const first = await answer;
    expect(first.response).toContain("اتسجل: 60 جنيه");
    expect(first.response).toContain("مقدرتش أكمل باقي الرد");
    expect(first).toMatchObject({ ledgerChanged: true, interrupted: true });
    expect(first.payload.blocks).toContainEqual(expect.objectContaining({ kind: "receipt", expenseIds: first.recordedExpenseIds }));
    expect(events[0]).toEqual({ type: "accepted", conversationId: first.conversationId });
    expect(await amounts()).toEqual([60]);

    steps.push(records("دفعت 60 عصير", readsToo), () => ({ text: "دي غير اللي سجلناه من شوية؟" }));
    const second = await send("دفعت 60 عصير وصرفت كام النهارده يا ترى؟", { clientTurnId: newKey(), conversationId: first.conversationId }).answer;
    expect(second.recordedExpenseIds).toEqual([]);
    expect(await amounts()).toEqual([60]);

    const undone = await undoReceipt(user, { conversationId: first.conversationId, expenseIds: first.recordedExpenseIds, deleted: false });
    expect(undone.ok).toBe(true);
    expect(await undoReceipt(user, { conversationId: first.conversationId, expenseIds: first.recordedExpenseIds, deleted: false })).toMatchObject({ ok: true });
    expect(await amounts()).toEqual([]);
  });

  it("answers the same message again from its record, also when the quick copy is gone and the app never heard which conversation", async () => {
    const key = newKey();
    steps.push(records("دفعت 45 قهوة"));
    const first = await send("دفعت 45 قهوة", { clientTurnId: key }).answer;
    await stateDel(`agent:replay:${user.type}:${user.id}:${key}`);
    const again = await send("دفعت 45 قهوة", { clientTurnId: key }).answer;
    expect(again).toMatchObject({ messageId: first.messageId, conversationId: first.conversationId, response: first.response, recordedExpenseIds: first.recordedExpenseIds });
    expect(modelCalls).toBe(1);
    expect(await amounts()).toEqual([45]);
    expect(await turnStatus(user, { clientTurnId: key })).toMatchObject({ state: "done", answer: { messageId: first.messageId } });
    expect(await turnStatus({ ...user, type: "oauth" }, { clientTurnId: key })).toEqual({ state: "none" });
  });

  it("tells what was saved when the server stopped before the answer, on the first resend", async () => {
    const key = newKey();
    steps.push(records("دفعت 90 غدا", readsToo), never);
    void send("دفعت 90 غدا وصرفت كام النهارده؟", { clientTurnId: key }).answer.catch(() => undefined);
    await until(async () => modelCalls === 2);
    expect(await turnStatus(user, { clientTurnId: key })).toEqual({ state: "running" });
    await expect(send("دفعت 90 غدا وصرفت كام النهارده؟", { clientTurnId: key }).answer).rejects.toMatchObject({ code: "CONFLICT" });

    await serverStops(key);
    expect(await turnStatus(user, { clientTurnId: key })).toEqual({ state: "stopped" });
    const resent = await send("دفعت 90 غدا وصرفت كام النهارده؟", { clientTurnId: key }).answer;
    expect(resent.response).toContain("اتسجل: 90 جنيه");
    expect(resent.recordedExpenseIds).toHaveLength(1);
    expect(modelCalls).toBe(2);
    expect(await amounts()).toEqual([90]);
    // One message and one answer in the thread, not two of either.
    expect((await thread(resent.conversationId)).map((row) => row.role)).toEqual(["user", "assistant"]);
  });

  it.each([
    ["after the entry was kept", true],
    ["before the entry was kept", false],
  ])("ends with one entry when the server stopped %s", async (_when, kept) => {
    const key = newKey();
    let reached = false;
    app({
      saveExpenses: async (identity, items, options) => {
        if (kept) await real.saveExpenses(identity, items, options);
        reached = true;
        return never();
      },
    });
    steps.push(records("دفعت 65 غدا"));
    void send("دفعت 65 غدا", { clientTurnId: key }).answer.catch(() => undefined);
    await until(() => reached);
    await serverStops(key);
    // The next server has its own memory: the write in the stopped one is nobody's now.
    vi.resetModules();
    const next = await import("../api/services/agent/channels/chat");
    (await import("../api/services/agent/app")).registerAgentApp({ ...real, parseExpense: async (_identity, text) => parsed(text) });
    const resent = await next.runChatTurn({ user, channel: "chat", message: "دفعت 65 غدا", language: "ar", clientTurnId: key, signal: AbortSignal.timeout(30_000), sink: () => undefined });
    expect(resent.response).toContain("اتسجل: 65 جنيه");
    expect(await amounts()).toEqual([65]);
  });

  it("finds a stopped message's entry when a different message comes first", async () => {
    const key = newKey();
    steps.push(records("دفعت 70 غدا", readsToo), never);
    const lost = send("دفعت 70 غدا وصرفت كام؟", { clientTurnId: key });
    void lost.answer.catch(() => undefined);
    await until(async () => modelCalls === 2);
    await serverStops(key);
    const { conversationId } = lost.events[0] as { conversationId: number };
    steps.push(records("دفعت 20 مواصلات"));
    await send("دفعت 20 مواصلات", { clientTurnId: newKey(), conversationId }).answer;
    const resent = await send("دفعت 70 غدا وصرفت كام؟", { clientTurnId: key, conversationId }).answer;
    expect(resent.response).toContain("70");
    expect(await amounts()).toEqual([70, 20]);
  });

  it("lets a message that failed with nothing done be sent again", async () => {
    const key = newKey();
    steps.push(breaks);
    const failed = await send("صرفت كام؟", { clientTurnId: key }).answer;
    expect(failed.response).toContain("حصلت مشكلة");
    expect(await turnStatus(user, { clientTurnId: key, conversationId: failed.conversationId })).toEqual({ state: "none" });
    steps.push(() => ({ text: "مصرفتش حاجة النهارده." }));
    const again = await send("صرفت كام؟", { clientTurnId: key, conversationId: failed.conversationId }).answer;
    expect(again.response).toContain("مصرفتش");
  });

  it("carries out a draft once however often its confirmation is tapped", async () => {
    app({ parseExpense: async (_identity, text) => parsed(text, "review") });
    steps.push(records("دفعت 300 كورس"), () => ({ text: "أسجّلها؟" }));
    const { conversationId, payload } = await send("دفعت 300 كورس").answer;
    const draft = payload.blocks.find((block) => block.kind === "draft") as { draftId: string };
    const taps = [];
    for (let i = 0; i < 3; i += 1) taps.push(await actOnDraft(user, { conversationId, draftId: draft.draftId, action: "confirm" }));
    expect(taps.map((tap) => tap.ok)).toEqual([true, true, true]);
    expect(await amounts()).toEqual([300]);
    await expect(actOnDraft(user, { conversationId, draftId: draft.draftId, action: "cancel" })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("deletes only the entry that was named, and brings back the same entry once", async () => {
    steps.push(records("دفعت 80 غدا"));
    const { conversationId } = await send("دفعت 80 غدا").answer;
    const [before] = await ledger();
    const [day] = await db.select().from(expenseDailyRollups).where(eq(expenseDailyRollups.userId, user.id));

    steps.push(() => ({ calls: [call("amend_receipt", { op: "delete", what: "هدوم" })] }), () => ({ text: "الهدوم مش من اللي اتسجل هنا." }));
    await send("امسح الهدوم اللي سجلتها امبارح", { conversationId }).answer;
    expect(await amounts()).toEqual([80]);

    steps.push(() => ({ calls: [call("amend_receipt", { op: "delete", what: "الغدا" })] }), () => ({ text: "اتمسح الغدا." }));
    const deleted = await send("امسح الغدا", { conversationId }).answer;
    expect(await amounts()).toEqual([]);
    expect(deleted.payload.blocks).toContainEqual(expect.objectContaining({ kind: "receipt", deleted: true, expenseIds: [before.id] }));

    for (let i = 0; i < 2; i += 1) {
      expect(await undoReceipt(user, { conversationId, expenseIds: [before.id], deleted: true })).toMatchObject({ ok: true, message: "العملية رجعت." });
    }
    const rows = await ledger();
    expect(rows).toHaveLength(1);
    expect(sameEntry(rows[0])).toEqual(sameEntry(before));
    const [after] = await db.select().from(expenseDailyRollups).where(eq(expenseDailyRollups.userId, user.id));
    expect(Number(after.expense)).toBe(Number(day.expense));
    const [last] = await db.select().from(chatMessages).where(and(eq(chatMessages.conversationId, conversationId), eq(chatMessages.role, "assistant"))).orderBy(desc(chatMessages.id)).limit(1);
    expect(JSON.stringify(last.toolResults)).toContain('"undone":true');
  });

  describe("a receipt whose entry was deleted since", () => {
    type Receipt = { kind: string; deleted?: boolean; undone?: boolean; expenseIds: number[]; items: Array<{ amount: number }> };
    const cards = async (conversationId: number) =>
      (await thread(conversationId)).flatMap((row) => ((row.toolResults as { agent?: { blocks: Receipt[] } } | null)?.agent?.blocks ?? []).filter((block) => block.kind === "receipt"));
    async function deletes(what: string, conversationId: number) {
      steps.push(() => ({ calls: [call("amend_receipt", { op: "delete", what })] }), () => ({ text: "اتمسح." }));
      return send(`امسح ${what}`, { conversationId }).answer;
    }

    it("undone, cancels the recording and never brings the entry back", async () => {
      steps.push(records("دفعت 80 غدا"));
      const first = await send("دفعت 80 غدا").answer;
      const { conversationId, recordedExpenseIds: ids } = first;
      expect(first).not.toHaveProperty("receiptsChanged");
      expect(await deletes("الغدا", conversationId)).toMatchObject({ receiptsChanged: true });
      expect(await undoReceipt(user, { conversationId, expenseIds: ids, deleted: false })).toMatchObject({ ok: true, message: "اتلغى التسجيل." });
      expect(await amounts()).toEqual([]);

      // Its own card brings it back, and the receipt shows the line again, with an undo that cancels it.
      await undoReceipt(user, { conversationId, expenseIds: ids, deleted: true });
      expect(await amounts()).toEqual([80]);
      const [receipt, deletion] = await cards(conversationId);
      expect(receipt).toMatchObject({ expenseIds: [(await ledger())[0].id], items: [{ amount: 80 }] });
      expect(receipt).not.toHaveProperty("undone");
      expect(deletion).toMatchObject({ deleted: true, undone: true });
      // By the number the first receipt had, as WhatsApp's button still carries it.
      expect(await undoReceipt(user, { conversationId, expenseIds: ids, deleted: false })).toMatchObject({ ok: true });
      expect(await amounts()).toEqual([]);
      await expect(undoReceipt(user, { conversationId, expenseIds: ids, deleted: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await amounts()).toEqual([]);
    });

    it("cancels the entries that are left of it", async () => {
      steps.push(records("دفعت 80 غدا و 30 عصير"));
      const { conversationId, recordedExpenseIds: ids } = await send("دفعت 80 غدا و 30 عصير").answer;
      await deletes("العصير", conversationId);
      expect(await amounts()).toEqual([80]);
      await undoReceipt(user, { conversationId, expenseIds: ids, deleted: false });
      expect(await amounts()).toEqual([]);
    });

    it("cancels everything it lists when one line had been deleted and brought back", async () => {
      steps.push(records("دفعت 80 غدا و 30 عصير"));
      const { conversationId, recordedExpenseIds: ids } = await send("دفعت 80 غدا و 30 عصير").answer;
      await deletes("العصير", conversationId);
      await undoReceipt(user, { conversationId, expenseIds: [ids[1]], deleted: true });
      expect((await amounts()).sort()).toEqual([30, 80]);
      const [receipt] = await cards(conversationId);
      expect(receipt.items.map((item) => item.amount)).toEqual([80, 30]);
      expect(await undoReceipt(user, { conversationId, expenseIds: receipt.expenseIds, deleted: false })).toMatchObject({ ok: true, deleted: 2 });
      expect(await amounts()).toEqual([]);
      expect((await cards(conversationId))[0]).toMatchObject({ undone: true });
    });
  });

  it("says that only what the receipt lists was recorded when the model fails between two recordings", async () => {
    steps.push(records("دفعت 60 غدا", readsToo), breaks);
    const answer = await send("دفعت 60 غدا ودفعت 40 مواصلات وصرفت كام؟").answer;
    expect(answer.response).toContain("ده بس اللي اتسجل");
    expect(answer.response).toContain("مصروف تاني");
    expect(await amounts()).toEqual([60]);
  });
});
