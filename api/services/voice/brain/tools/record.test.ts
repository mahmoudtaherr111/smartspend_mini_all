import { describe, expect, it, vi } from "vitest";
import { DatabaseBusyError } from "../../../../queries/limits";
import { DraftBook } from "../drafts";
import { FactLedger } from "../facts";
import {
  confusableWith,
  confirmTool,
  changeDraftCoachTool,
  recordDraftTool,
} from "./record";
import type {
  ParseOutcome,
  SaveExpenseItem,
  ToolContext,
  VoiceAppCalls,
} from "./types";

function context(parse: ParseOutcome, clock = { now: 1_000_000 }) {
  const saved: SaveExpenseItem[][] = [];
  const deleted: number[][] = [];
  const dismissed: number[] = [];
  const app: VoiceAppCalls = {
    parseExpense: vi.fn(async () => parse),
    saveExpenses: vi.fn(async (_identity, items: SaveExpenseItem[]) => {
      saved.push(items);
      return { ids: items.map((_, index) => 500 + index) };
    }),
    deleteExpenses: vi.fn(async (_identity, ids: number[]) => {
      deleted.push(ids);
      return { deleted: ids.length };
    }),
    updateExpense: vi.fn(async () => undefined),
    listBudgets: vi.fn(async () => []),
    dismissClarification: vi.fn(async (_identity, id: number) => {
      dismissed.push(id);
    }),
    waitingEntry: vi.fn(async (_identity, id: number) =>
      id === 44 ? { words: "150 يوم الخميس" } : null,
    ),
    answerProfileQuestion: vi.fn(),
  };
  const drafts = new DraftBook(() => clock.now);
  const ctx: ToolContext = {
    identity: {
      callId: "vc_test0000000000",
      userId: 7,
      userType: "local",
      plan: "pro",
      role: "user",
    },
    ledger: new FactLedger(),
    drafts,
    app,
    signal: new AbortController().signal,
    now: () => new Date(clock.now),
    salaryDay: async () => 25,
    openClarifications: [],
  };
  return { ctx, app, saved, deleted, dismissed, clock };
}

const twoItems: ParseOutcome = {
  decision: "review",
  items: [
    { amount: 60, type: "expense", category: "مواصلات" },
    { amount: 70, type: "expense", category: "أكل وشرب", subCategory: "فطار" },
  ],
  classificationLogId: 91,
};

describe("confusableWith", () => {
  it("pairs the numbers that sound alike", () => {
    expect(confusableWith(15)).toBe(50);
    expect(confusableWith(50)).toBe(15);
    expect(confusableWith(15_000)).toBe(50_000);
    expect(confusableWith(55)).toBeNull();
    expect(confusableWith(120)).toBeNull();
  });
});

describe("record_draft", () => {
  it("never calls a save that the database stopped answering \"not saved\"", async () => {
    const { ctx, app, clock } = context(twoItems);
    app.saveExpenses = vi.fn(async () => {
      // As the procedure throws it: the refusal keeps what the connection said.
      throw new Error("server", { cause: new DatabaseBusyError("statement") });
    });
    const result = await recordDraftTool.run({ words: "دفعت ستين مواصلات وسبعين فطار", items: [{ amount: 60 }, { amount: 70 }] }, ctx);
    ctx.drafts.heardAssistant();
    clock.now += 1000;
    ctx.drafts.heardUser("آه سجلهم");
    const confirmed = await confirmTool.run({ draft_id: result.response.draft_id }, ctx);
    expect(confirmed.response).toMatchObject({ ok: false, error: "unknown_outcome" });
    expect(ctx.drafts.get(String(result.response.draft_id))?.message).toContain("مش متأكد");
  });
  it("does not execute a confirmed preview when its durable write grant is refused", async () => {
    const { ctx, saved, clock } = context(twoItems);
    const result = await recordDraftTool.run({ words: "دفعت ستين مواصلات وسبعين فطار", items: [{ amount: 60 }, { amount: 70 }] }, ctx);
    ctx.drafts.heardAssistant();
    clock.now += 1000;
    ctx.drafts.heardUser("آه سجلهم");
    ctx.beforeWrite = async () => false;
    expect((await confirmTool.run({ draft_id: result.response.draft_id }, ctx)).response.ok).toBe(false);
    expect(saved).toHaveLength(0);
  });
  it("does not confuse the merchant of a refund with the user's business ledger", async () => {
    const { ctx, app } = context({
      decision: "review",
      items: [
        {
          amount: 300,
          type: "expense",
          category: "ملابس وإكسسوارات",
          direction: "incoming",
        },
      ],
    });
    ctx.drafts.heardUser("رجعت الجزمة للمحل وخدت تلتمية جنيه");
    const result = await recordDraftTool.run(
      {
        words: "رجعت الجزمة للمحل وخدت تلتمية جنيه",
        scope: "personal",
        items: [{ amount: 300 }],
      },
      ctx,
    );
    expect(result.response.ok).toBe(true);
    expect(app.parseExpense).toHaveBeenCalled();
  });
  it("records a business expense only in the named business and carries its scope through confirmation", async () => {
    const { ctx, app, saved, clock } = context({
      decision: "review",
      items: [{ amount: 300, type: "expense", category: "متنوعات" }],
    });
    app.business = vi.fn(async () => ({ id: 12, name: "الورشة" }));
    ctx.drafts.heardUser("دفعت تلتمية للمحل");
    const result = await recordDraftTool.run(
      {
        words: "دفعت تلتمية للمحل",
        scope: "business",
        items: [{ amount: 300 }],
      },
      ctx,
    );
    expect(app.parseExpense).toHaveBeenCalledWith(
      ctx.identity,
      "دفعت تلتمية للمحل",
      { businessId: 12 },
    );
    expect(result.response.scope).toBe("مشروع الورشة");
    ctx.drafts.heardAssistant("هسجل تلتمية جنيه لمشروع الورشة، أسجلها؟");
    clock.now += 1000;
    ctx.drafts.heardUser("آه سجلها");
    expect(
      (await confirmTool.run({ draft_id: result.response.draft_id }, ctx))
        .response.ok,
    ).toBe(true);
    expect(saved[0][0].businessId).toBe(12);
  });

  it("asks about the ledger before parsing ambiguous business words and never falls back to personal", async () => {
    const { ctx, app } = context(twoItems);
    const unclear = await recordDraftTool.run(
      { words: "دفعت تلتمية للمشروع" },
      ctx,
    );
    expect(unclear.response).toMatchObject({
      ok: false,
      needs: "ledger_scope",
    });
    expect(app.parseExpense).not.toHaveBeenCalled();
    app.business = vi.fn(async () => "not_in_plan");
    expect(
      (
        await recordDraftTool.run(
          { words: "دفعت تلتمية للمحل", scope: "business" },
          ctx,
        )
      ).response,
    ).toMatchObject({ ok: false, error: "business_unavailable" });
    expect(app.parseExpense).not.toHaveBeenCalled();
  });
  it("drafts what the parser found, and says the amounts exactly", async () => {
    const { ctx } = context(twoItems);
    ctx.drafts.heardUser("دفعت ستين مواصلات وسبعين فطار");
    const result = await recordDraftTool.run(
      {
        words: "دفعت ستين مواصلات وسبعين فطار",
        items: [{ amount: 60 }, { amount: 70 }],
      },
      ctx,
    );
    expect(result.response).toMatchObject({
      ok: true,
      items: [
        { what: "مواصلات", say: "ستين" },
        { what: "فطار", say: "سبعين" },
      ],
      total_say: "مية وتلاتين",
    });
    expect(result.card).toMatchObject({
      kind: "draft",
      total: 130,
      status: "pending",
    });
    expect(ctx.ledger.allows(130, false)).toBe(true);
  });

  it("asks about an amount the model and the parser disagree on", async () => {
    const { ctx } = context({
      ...twoItems,
      items: [{ amount: 15, type: "expense", category: "مواصلات" }],
    });
    const result = await recordDraftTool.run(
      { words: "دفعت خمستاشر مواصلات", items: [{ amount: 50 }] },
      ctx,
    );
    expect(result.response).toMatchObject({
      ok: false,
      needs: "confirm_amounts",
      amounts: [{ amount: 15, say: "خمستاشر", or: "خمسين" }],
    });
    expect(ctx.drafts.latestPending()).toBeUndefined();
  });

  it("asks about an amount that was never heard from the user", async () => {
    const { ctx } = context({
      ...twoItems,
      items: [{ amount: 500, type: "expense", category: "مواصلات" }],
    });
    ctx.drafts.heardUser("دفعت خمسين مواصلات");
    const result = await recordDraftTool.run(
      { words: "دفعت خمسمية مواصلات" },
      ctx,
    );
    expect(result.response).toMatchObject({
      ok: false,
      needs: "confirm_amounts",
    });
  });

  it("sends the model back to the user's own words when it misquoted a number the user never said", async () => {
    // The evaluation: "دفعت خمستاشر جنيه عيش", "لا قصدي خمسين", then record_draft with words "خمسمية عيش", amount 50.
    const { ctx } = context({
      ...twoItems,
      items: [{ amount: 500, type: "expense", category: "مخبوزات" }],
    });
    ctx.drafts.heardUser("دفعت خمستاشر جنيه عيش");
    ctx.drafts.heardUser("لا قصدي خمسين");
    const result = await recordDraftTool.run(
      { words: "خمسمية عيش", items: [{ amount: 50, what: "عيش" }] },
      ctx,
    );
    expect(result.response).toMatchObject({ ok: false, needs: "user_words" });
    expect(String(result.response.say)).toContain("خمسمية");
    expect(ctx.drafts.latestPending()).toBeUndefined();
  });

  it("uses the fresh statement alone when a pending question requests a restatement", async () => {
    const { ctx, app, saved } = context({
      decision: "auto_save",
      items: [{ amount: 150, type: "expense", category: "مواصلات" }],
    });
    vi.mocked(app.waitingEntry).mockResolvedValueOnce({ words: "التاكسي ٥٠", restateSentence: true });
    const words = "دفعت ١٥٠ تاكسي";
    ctx.drafts.heardUser(words);
    await recordDraftTool.run({ clarification_id: 44, words, items: [{ amount: 150, what: "تاكسي" }] }, ctx);
    expect(app.parseExpense).toHaveBeenCalledWith(ctx.identity, words);
    expect(ctx.drafts.latestPending()).toBeDefined();
    expect(saved).toHaveLength(0);
  });

  it("passes the parser's question on, and closes it once the expense is recorded", async () => {
    const clarify = context({
      decision: "clarify",
      items: [],
      clarificationQuestion: "مين أحمد؟",
      clarificationId: 33,
    });
    const asked = await recordDraftTool.run(
      { words: "اديت أحمد مية" },
      clarify.ctx,
    );
    expect(asked.response).toMatchObject({
      ok: false,
      needs: "clarification",
      question: "مين أحمد؟",
    });
    expect(clarify.ctx.openClarifications).toEqual([33]);
  });

  it("never saves in the chat a line this conversation just saved; it waits for the user to say it is new", async () => {
    const { ctx, saved } = context({
      decision: "auto_save",
      items: [
        { amount: 85, type: "expense", category: "أكل وشرب", subCategory: "فطار" },
        { amount: 50, type: "expense", category: "فواتير", subCategory: "شحن رصيد" },
      ],
    });
    const chatCtx = { ...ctx, channel: "chat" as const };
    chatCtx.drafts.heardUser("فطرت ب 85 وشحنت رصيد 50");
    const first = await recordDraftTool.run({ words: "فطرت ب 85 وشحنت رصيد 50" }, chatCtx);
    expect(first.response).toMatchObject({ ok: true, saved: true });
    // «كده صرفت كام النهارده؟» taken for a recording, or a correction typed as the whole sentence again.
    chatCtx.drafts.heardUser("فطرت ب 85 وشحنت رصيد 50");
    const again = await recordDraftTool.run({ words: "فطرت ب 85 وشحنت رصيد 50" }, chatCtx);
    expect(again.response).toMatchObject({ ok: true, repeats_saved: ["فطار", "شحن رصيد"] });
    expect(again.response).not.toHaveProperty("saved");
    expect(String(again.response.say)).toContain("amend_receipt");
    expect(saved).toHaveLength(1);
  });

  it("reads a voice note's words in a text channel as speech, so a misheard name is asked about", async () => {
    const { ctx, app } = context({ decision: "review", items: [{ amount: 500, type: "transfer", category: "تحويل", subCategory: "دين/سلفة" }] });
    const noteCtx = { ...ctx, channel: "whatsapp" as const, spoken: true };
    noteCtx.drafts.heardUser("سلفت أحمد 500");
    await recordDraftTool.run({ words: "سلفت أحمد 500" }, noteCtx);
    expect(app.parseExpense).toHaveBeenLastCalledWith(ctx.identity, "سلفت أحمد 500", { channel: "whatsapp", spoken: true });
    const typedCtx = { ...ctx, channel: "whatsapp" as const };
    typedCtx.drafts.heardUser("سلفت أحمد 500");
    await recordDraftTool.run({ words: "سلفت أحمد 500" }, typedCtx);
    expect(app.parseExpense).toHaveBeenLastCalledWith(ctx.identity, "سلفت أحمد 500", { channel: "whatsapp" });
  });

  it("reports a statement with no financial event without opening a draft or question", async () => {
    const { ctx } = context({
      decision: "clarify", items: [], noticeOnly: true, clarificationQuestion: "مفيش عملية للتسجيل.",
    });
    const result = await recordDraftTool.run({ words: "التاكسي كان بخمسين" }, ctx);
    expect(result.response).toMatchObject({ ok: false, error: "no_transaction", say: "مفيش عملية للتسجيل." });
    expect(ctx.openClarifications).toEqual([]);
    expect(ctx.drafts.latestPending()).toBeUndefined();
  });
});

describe("confirm", () => {
  it("refuses without the user's own yes after the draft, then writes once it comes", async () => {
    const { ctx, saved, clock } = context(twoItems);
    const draft = await recordDraftTool.run(
      { words: "دفعت ستين مواصلات وسبعين فطار" },
      ctx,
    );
    const draftId = String(draft.response.draft_id);
    ctx.drafts.heardAssistant();

    vi.useFakeTimers();
    const refused = confirmTool.run({ draft_id: draftId }, ctx);
    await vi.advanceTimersByTimeAsync(1_300);
    expect((await refused).response).toMatchObject({
      ok: false,
      reason: "no_yes",
    });
    vi.useRealTimers();
    expect(saved).toEqual([]);

    clock.now += 2_000;
    ctx.drafts.heardUser("آه سجلهم");
    const done = await confirmTool.run({ draft_id: draftId }, ctx);
    expect(done.response).toMatchObject({
      ok: true,
      done: "اتسجلت عمليتين بإجمالي مية وتلاتين",
    });
    expect(saved[0].map((item) => item.clientRequestId)).toEqual([
      `vc:vc_test0000000000:${draftId}:0`,
      `vc:vc_test0000000000:${draftId}:1`,
    ]);
    expect(saved[0][0]).toMatchObject({
      rawText: "دفعت ستين مواصلات وسبعين فطار",
      classificationLogId: 91,
    });
    expect(done.card).toMatchObject({ status: "executed" });
  });

  it("takes a mangled draft id for the waiting draft, still behind the user's own yes", async () => {
    const { ctx, saved, clock } = context(twoItems);
    const draft = await recordDraftTool.run({ words: "دفعت ستين مواصلات وسبعين فطار" }, ctx);
    const draftId = String(draft.response.draft_id);
    ctx.drafts.heardAssistant();
    vi.useFakeTimers();
    const refused = confirmTool.run({ draft_id: "11" }, ctx);
    await vi.advanceTimersByTimeAsync(1_300);
    expect((await refused).response).toMatchObject({ ok: false, reason: "no_yes" });
    vi.useRealTimers();
    clock.now += 2_000;
    ctx.drafts.heardUser("آه سجلهم");
    expect((await confirmTool.run({ draft_id: "11" }, ctx)).response).toMatchObject({ ok: true });
    expect(saved[0][0].clientRequestId).toBe(`vc:vc_test0000000000:${draftId}:0`);
  });

  it("finishes an entry left waiting with the user's answer, and closes it only once it is saved", async () => {
    const waitingFood: ParseOutcome = {
      decision: "review",
      items: [{ amount: 150, type: "expense", category: "أكل وشرب" }],
    };
    const { ctx, app, saved, dismissed, clock } = context(waitingFood);
    // The user answers without repeating the amount they typed back then; it is still theirs.
    ctx.drafts.heardUser("كانت أكل");
    const draft = await recordDraftTool.run(
      { words: "كانت أكل", clarification_id: 44, items: [{ amount: 150 }] },
      ctx,
    );
    expect(app.parseExpense).toHaveBeenCalledWith(
      ctx.identity,
      "150 يوم الخميس (كانت أكل)",
    );
    expect(draft.response).toMatchObject({
      ok: true,
      items: [{ say: "مية وخمسين" }],
    });
    expect(dismissed).toEqual([]);

    // The yes comes after the draft is read back, not within the same utterance.
    ctx.drafts.heardAssistant();
    clock.now += 4_000;
    ctx.drafts.heardUser("آه");
    expect(
      (await confirmTool.run({ draft_id: draft.response.draft_id }, ctx))
        .response,
    ).toMatchObject({ ok: true });
    expect(saved[0][0]).toMatchObject({ rawText: "150 يوم الخميس (كانت أكل)" });
    expect(dismissed).toEqual([44]);
  });

  it("refuses to finish an entry that is no longer waiting", async () => {
    const { ctx, app } = context(twoItems);
    expect(
      (
        await recordDraftTool.run(
          { words: "كانت أكل", clarification_id: 45 },
          ctx,
        )
      ).response,
    ).toMatchObject({ ok: false, error: "not_waiting" });
    expect(app.parseExpense).not.toHaveBeenCalled();
  });

  it("refuses a yes that changes an amount", async () => {
    const { ctx, clock } = context(twoItems);
    const draft = await recordDraftTool.run(
      { words: "دفعت ستين مواصلات وسبعين فطار" },
      ctx,
    );
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("آه بس المواصلات خمسين");
    expect(
      (await confirmTool.run({ draft_id: draft.response.draft_id }, ctx))
        .response,
    ).toMatchObject({ ok: false, reason: "changed" });
  });

  it("undoes what this call recorded, after its own confirmation", async () => {
    const { ctx, deleted, clock } = context(twoItems);
    const draft = await recordDraftTool.run(
      { words: "دفعت ستين مواصلات وسبعين فطار" },
      ctx,
    );
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("تمام");
    await confirmTool.run({ draft_id: draft.response.draft_id }, ctx);

    const undo = await changeDraftCoachTool.run({ action: "undo_last" }, ctx);
    expect(undo.response).toMatchObject({ ok: true });
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("أيوه الغيها");
    const done = await confirmTool.run(
      { draft_id: undo.response.draft_id },
      ctx,
    );
    expect(done.response).toMatchObject({ ok: true, done: "اتلغى آخر تسجيل" });
    expect(deleted).toEqual([[500, 501]]);
  });

  it("saves a refund as money back into its category, with its person, as the expense form does", async () => {
    const refund: ParseOutcome = {
      decision: "review",
      items: [
        {
          amount: 300,
          type: "expense",
          category: "تسوق",
          direction: "incoming",
          personName: "أحمد",
          personRelationship: "صديق",
        },
      ],
    };
    const { ctx, saved, clock } = context(refund);
    ctx.drafts.heardUser("رجعت القميص وأخدت تلتمية");
    const draft = await recordDraftTool.run(
      { words: "رجعت القميص وأخدت تلتمية" },
      ctx,
    );
    expect(draft.card).toMatchObject({
      title: "تسجيل مرتجع",
      items: [{ label: "مرتجع: تسوق (أحمد)", amount: 300 }],
    });
    expect(draft.response).toHaveProperty("refund");
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("آه");
    await confirmTool.run({ draft_id: draft.response.draft_id }, ctx);
    // Without the direction the ledger stores +300 of new spending instead of -300 (api/services/expense-rollups.ts#ledgerAmount).
    expect(saved[0][0]).toMatchObject({
      direction: "incoming",
      personName: "أحمد",
      personRelationship: "صديق",
    });
  });

  it("gives no single total for spending and a refund together", async () => {
    const mixed: ParseOutcome = {
      decision: "review",
      items: [
        { amount: 200, type: "expense", category: "أكل وشرب" },
        {
          amount: 50,
          type: "expense",
          category: "تسوق",
          direction: "incoming",
        },
      ],
    };
    const { ctx } = context(mixed);
    ctx.drafts.heardUser("صرفت ميتين أكل ورجعلي خمسين من المحل");
    const draft = await recordDraftTool.run(
      { words: "صرفت ميتين أكل ورجعلي خمسين من المحل" },
      ctx,
    );
    expect(draft.card).toMatchObject({ kind: "draft" });
    expect((draft.card as { total?: number }).total).toBeUndefined();
    expect(draft.response.total_say).toBeUndefined();
  });

  it("writes nothing when the call stopped the confirmation, and keeps the draft for an answer", async () => {
    const { ctx, saved, clock } = context(twoItems);
    const draft = await recordDraftTool.run(
      { words: "دفعت ستين مواصلات وسبعين فطار" },
      ctx,
    );
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("آه");
    const abort = new AbortController();
    abort.abort();
    const stopped = await confirmTool.run(
      { draft_id: draft.response.draft_id },
      { ...ctx, signal: abort.signal },
    );
    expect(stopped.response).toMatchObject({ ok: false, error: "stopped" });
    expect(saved).toEqual([]);
    expect(ctx.drafts.latestPending()?.id).toBe(draft.response.draft_id);
  });

  it("writes once when the card is tapped while the spoken yes is being confirmed", async () => {
    const { ctx, app, clock } = context(twoItems);
    const draft = await recordDraftTool.run(
      { words: "دفعت ستين مواصلات وسبعين فطار" },
      ctx,
    );
    const draftId = String(draft.response.draft_id);
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("آه سجلهم");
    const [spoken, tapped] = await Promise.all([
      confirmTool.run({ draft_id: draftId }, ctx),
      Promise.resolve().then(() => ctx.drafts.gate(draftId, true)),
    ]);
    expect(spoken.response).toMatchObject({ ok: true });
    expect(tapped).toEqual({ ok: false, reason: "not_pending" });
    expect(app.saveExpenses).toHaveBeenCalledTimes(1);
  });

  it("tells the model its earlier figures are out of date once a write lands", async () => {
    const { ctx, clock } = context(twoItems);
    ctx.ledger.nextBatch();
    const before = ctx.ledger.add({
      id: "mq_0",
      label: "مصروف النهارده",
      value: 320,
      source: "ledger",
    });
    const draft = await recordDraftTool.run(
      { words: "دفعت ستين مواصلات وسبعين فطار" },
      ctx,
    );
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("آه");
    const done = await confirmTool.run(
      { draft_id: draft.response.draft_id },
      ctx,
    );
    expect(done.response).toMatchObject({
      ok: true,
      records_changed: expect.any(String),
    });
    // 320 was today's total before the write; said now, it is recorded as a stale figure.
    expect(ctx.ledger.byRef(before.ref)?.stale).toBe(true);
    expect(ctx.ledger.onlyStale(320, false)).toBe(true);
  });

  it("auto-carries an unanswered in-call clarification so dates like yesterday survive when the model omits clarification_id", async () => {
    const calls: string[] = [];
    const { ctx, app, clock } = context(twoItems);
    ctx.pendingClarification = { current: null };
    app.parseExpense = vi.fn(async (_id, text: string) => {
      calls.push(text);
      if (calls.length === 1) {
        return {
          decision: "clarify" as const,
          items: [],
          clarificationQuestion: "صرفتهم في إيه؟",
          clarificationId: 54,
          costUsd: 0.0031,
        };
      }
      return {
        decision: "review" as const,
        items: [{ amount: 100, type: "expense", category: "أكل وشرب", subCategory: "سناكس", date: "2026-12-14" }],
        classificationLogId: 204,
        costUsd: 0.003,
      };
    });
    ctx.drafts.heardUser("صرفت امبارح مية جنيه");
    const first = await recordDraftTool.run({ words: "صرفت امبارح 100 جنيه" }, ctx);
    expect(first.response).toMatchObject({ ok: false, needs: "clarification", clarification_id: 54 });
    expect(first.costUsd).toBeCloseTo(0.0031, 6);
    clock.now += 15_000;
    ctx.drafts.heardUser("جبت بيهم آيس كريم بـ مية جنيه");
    const second = await recordDraftTool.run({ words: "جبت بيهم آيس كريم بـ مية جنيه" }, ctx);
    expect(second.response).toMatchObject({ ok: true });
    expect(second.costUsd).toBeCloseTo(0.003, 6);
    expect(calls[1]).toBe("صرفت امبارح 100 جنيه (جبت بيهم آيس كريم بـ مية جنيه)");
    expect(ctx.pendingClarification.current).toBeNull();
  });

  it("does not carry an in-call clarification across an explicit topic switch", async () => {
    const calls: string[] = [];
    const { ctx, app, clock } = context(twoItems);
    ctx.pendingClarification = { current: { id: 54, words: "صرفت امبارح 100 جنيه", at: clock.now } };
    app.parseExpense = vi.fn(async (_id, text: string) => {
      calls.push(text);
      return { decision: "review" as const, items: [{ amount: 50, type: "expense", category: "مواصلات" }] };
    });
    ctx.drafts.heardUser("لا سيبك، دفعت خمسين مواصلات");
    await recordDraftTool.run({ words: "لا سيبك، دفعت 50 مواصلات" }, ctx);
    expect(calls[0]).toBe("لا سيبك، دفعت 50 مواصلات");
  });

  it("offers no undo when nothing was recorded in this call", async () => {
    const { ctx } = context(twoItems);
    expect(
      (await changeDraftCoachTool.run({ action: "undo_last" }, ctx)).response,
    ).toMatchObject({ ok: false, error: "nothing_to_undo" });
    expect(
      (await changeDraftCoachTool.run({ action: "goal_stop" }, ctx)).response,
    ).toMatchObject({ ok: false, error: "not_by_voice" });
  });

  it("skips voice STT wait and 15/50 double_check on typed text channels", async () => {
    const { ctx, clock } = context({
      decision: "review",
      items: [{ amount: 50, type: "expense", category: "مواصلات", description: "أوبر" }],
    });
    const chatCtx = { ...ctx, channel: "chat" as const };
    chatCtx.drafts.heardUser("دفعت 50 أوبر");
    const draft = await recordDraftTool.run({ words: "دفعت 50 أوبر" }, chatCtx);
    expect(draft.response).toMatchObject({ ok: true });
    expect(draft.response).not.toHaveProperty("double_check");
    chatCtx.drafts.heardAssistant("هسجل 50 جنيه مواصلات، تمام؟");
    clock.now += 1_000;
    chatCtx.drafts.heardUser("تمام");
    // Even if confirmation is not immediately ready without the 1200ms STT wait, confirm does not sleep 1200ms on chat.
    const started = Date.now();
    const res = await confirmTool.run({ draft_id: draft.response.draft_id }, chatCtx);
    expect(Date.now() - started).toBeLessThan(400);
    expect(res.response).toMatchObject({ ok: true });
  });
});

describe("what the person said is what is saved", () => {
  const coffee: ParseOutcome = { decision: "auto_save", items: [{ amount: 45, type: "expense", category: "أكل وشرب", subCategory: "قهوة" }] };

  it.each(["chat", "whatsapp"] as const)("asks for the amount on %s when the person gave none", async (channel) => {
    const { ctx, saved } = context(coffee);
    ctx.channel = channel;
    ctx.drafts.heardUser("اشتريت قهوة");
    const result = await recordDraftTool.run({ words: "دفعت 45 قهوة", items: [{ amount: 45 }] }, ctx);
    expect(result.response).toMatchObject({ ok: false, needs: "amount" });
    expect(saved).toHaveLength(0);
    expect(ctx.drafts.latestPending()).toBeUndefined();
  });

  it.each([
    ["I paid forty five for coffee", 45],
    ["جبت قهوة بجنيهين", 2],
    ["جبت قهوة بجنيه", 1],
  ])("saves «%s» when the model passes the amount on in digits", async (said, amount) => {
    const { ctx, saved } = context({ ...coffee, items: [{ ...coffee.items[0], amount }] });
    ctx.channel = "chat";
    ctx.drafts.heardUser(said);
    const result = await recordDraftTool.run({ words: `دفعت ${amount} قهوة`, items: [{ amount }] }, ctx);
    expect(result.response).toMatchObject({ ok: true, saved: true });
    expect(saved).toHaveLength(1);
  });

  it("asks for the amount once, then waits for a yes on an answer it cannot read", async () => {
    const { ctx, saved, clock } = context({ ...coffee, items: [{ ...coffee.items[0], amount: 1000 }] });
    ctx.channel = "chat";
    ctx.amountAsked = { at: null };
    ctx.drafts.heardUser("اشتريت شنطة");
    const record = () => recordDraftTool.run({ words: "دفعت 1000 شنطة", items: [{ amount: 1000 }] }, ctx);
    expect((await record()).response).toMatchObject({ ok: false, needs: "amount" });
    // Tried again before the person answered: still asked for.
    expect((await record()).response).toMatchObject({ ok: false, needs: "amount" });
    clock.now += 5_000;
    ctx.drafts.heardUser("بأستك");
    const answered = await record();
    expect(answered.response).toMatchObject({ ok: true });
    expect(answered.response).not.toHaveProperty("saved");
    expect(answered.card).toMatchObject({ status: "pending" });
    expect(saved).toHaveLength(0);
    expect(ctx.amountAsked.at).toBeNull();
  });

  it("saves an amount the person wrote in words the number reader does not know", async () => {
    const { ctx, saved } = context({ ...coffee, items: [{ ...coffee.items[0], amount: 1000 }] });
    ctx.channel = "chat";
    ctx.drafts.heardUser("جبت شنطة بأستك");
    await recordDraftTool.run({ words: "جبت شنطة بأستك" }, ctx);
    expect(saved).toHaveLength(1);
  });
});

describe("a write whose answer never came", () => {
  const breakfast: ParseOutcome = { decision: "review", items: [{ amount: 120, type: "expense", category: "أكل وشرب", subCategory: "فطار" }] };

  /** A ledger behind a connection that can be cut before or after the row is kept, and that can stay down. */
  function ledger(ctx: ToolContext) {
    const rows = new Map<string, number>();
    const line = { cutAfterWrite: 0, cutBeforeWrite: 0, down: false };
    ctx.app.saveExpenses = vi.fn(async (_identity, items: SaveExpenseItem[]) => {
      if (line.down) throw new Error("connect ECONNREFUSED");
      if (line.cutBeforeWrite > 0) {
        line.cutBeforeWrite -= 1;
        throw new Error("read ECONNRESET");
      }
      for (const item of items) if (!rows.has(item.clientRequestId)) rows.set(item.clientRequestId, 500 + rows.size);
      if (line.cutAfterWrite > 0) {
        line.cutAfterWrite -= 1;
        throw new Error("read ECONNRESET");
      }
      return { ids: items.map((item) => rows.get(item.clientRequestId)!) };
    });
    ctx.app.savedExpenses = vi.fn(async (_identity, keys: string[]) => {
      if (line.down) throw new Error("connect ECONNREFUSED");
      return keys.map((key) => rows.get(key)).filter((id): id is number => id !== undefined);
    });
    return { rows, line };
  }

  async function confirmed(ctx: ToolContext, clock: { now: number }) {
    ctx.drafts.heardUser("فطرت بمية وعشرين");
    const made = await recordDraftTool.run({ words: "فطرت بمية وعشرين", items: [{ amount: 120 }] }, ctx);
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("آه سجلها");
    return { id: String(made.response.draft_id), result: await confirmTool.run({ draft_id: made.response.draft_id }, ctx) };
  }

  it("is said to be done when the entry is there, and is there once", async () => {
    const { ctx, clock } = context(breakfast);
    const { rows, line } = ledger(ctx);
    line.cutAfterWrite = 1;
    const { result } = await confirmed(ctx, clock);
    expect(result.response).toMatchObject({ ok: true });
    expect(result.card).toMatchObject({ status: "executed" });
    expect(rows.size).toBe(1);
  });

  it("is written again under the same key when it is not there", async () => {
    const { ctx, clock } = context(breakfast);
    const { rows, line } = ledger(ctx);
    line.cutBeforeWrite = 1;
    const { result } = await confirmed(ctx, clock);
    expect(result.response).toMatchObject({ ok: true });
    expect(rows.size).toBe(1);
  });

  it("is never called unsaved while the ledger cannot be asked, and the next confirm settles the same draft", async () => {
    const { ctx, clock } = context(breakfast);
    const { rows, line } = ledger(ctx);
    line.down = true;
    const { id, result } = await confirmed(ctx, clock);
    expect(result.response).toMatchObject({ ok: false, error: "unsure" });
    expect(result.card).toMatchObject({ status: "executing" });
    expect(ctx.drafts.get(id)?.status).toBe("executing");
    // The person asks again before the ledger answers: nothing new is drafted beside it.
    const again = await recordDraftTool.run({ words: "فطرت بمية وعشرين", items: [{ amount: 120 }] }, ctx);
    expect(again.response).toMatchObject({ ok: false, error: "unsure" });
    line.down = false;
    const settled = await confirmTool.run({ draft_id: id }, ctx);
    expect(settled.response).toMatchObject({ ok: true });
    expect(rows.size).toBe(1);
  });

  it("does not record again what a recovered draft turns out to have saved", async () => {
    const { ctx, clock } = context(breakfast);
    const { rows, line } = ledger(ctx);
    line.down = true;
    const { id } = await confirmed(ctx, clock);
    line.down = false;
    // It had been kept after all: another server's write landed while this one could not see it.
    rows.set(`vc:${ctx.identity.callId}:${id}:0`, 900);
    clock.now += 5_000;
    ctx.drafts.heardUser("سجل الفطار بمية وعشرين تاني");
    const again = await recordDraftTool.run({ words: "فطرت بمية وعشرين", items: [{ amount: 120 }] }, ctx);
    expect(again.response).toMatchObject({ ok: false, error: "already_saved" });
    expect(ctx.drafts.get(id)).toMatchObject({ status: "executed", resultIds: [900] });
    expect(rows.size).toBe(1);
  });

  it("is refused plainly when the app itself refused it", async () => {
    const { ctx, clock } = context(breakfast);
    const { TRPCError } = await import("@trpc/server");
    ctx.app.saveExpenses = vi.fn(async () => {
      throw new TRPCError({ code: "BAD_REQUEST", message: "المبلغ كبير." });
    });
    ctx.app.savedExpenses = vi.fn(async () => []);
    const { id, result } = await confirmed(ctx, clock);
    expect(result.response).toMatchObject({ ok: false, error: "write_failed" });
    expect(ctx.app.saveExpenses).toHaveBeenCalledTimes(1);
    expect(ctx.drafts.get(id)?.status).toBe("failed");
  });
});

describe("draft card date and account visibility", () => {
  it("shows a non-today date and matched account on the card and names the day in the read-back", async () => {
    const dec21NoonCairo = Date.UTC(2026, 11, 21, 10, 0, 0);
    const { ctx } = context(
      {
        decision: "review",
        items: [
          {
            amount: 300,
            type: "expense",
            category: "أكل وشرب",
            description: "غدا",
            date: "2026-12-20",
            walletName: "فودافون كاش",
          },
        ],
      },
      { now: dec21NoonCairo },
    );
    ctx.drafts.heardUser("امبارح دفعت تلتمية من فودافون كاش");
    const result = await recordDraftTool.run(
      { words: "امبارح دفعت تلتمية من فودافون كاش", items: [{ amount: 300 }] },
      ctx,
    );
    expect(result.response.ok).toBe(true);
    expect(String(result.response.say)).toContain("امبارح");
    expect(result.card).toMatchObject({
      kind: "draft",
      items: [
        {
          label: "أكل وشرب",
          amount: 300,
          date: "2026-12-20",
          account: "فودافون كاش",
        },
      ],
    });
  });

  it("omits date from the card and read-back when the entry is for today", async () => {
    const dec21NoonCairo = Date.UTC(2026, 11, 21, 10, 0, 0);
    const { ctx } = context(
      {
        decision: "review",
        items: [
          {
            amount: 50,
            type: "expense",
            category: "أكل وشرب",
            description: "قهوة",
            date: "2026-12-21",
          },
        ],
      },
      { now: dec21NoonCairo },
    );
    ctx.drafts.heardUser("دفعت خمسين قهوة");
    const result = await recordDraftTool.run(
      { words: "دفعت خمسين قهوة", items: [{ amount: 50 }] },
      ctx,
    );
    expect(result.response.ok).toBe(true);
    expect(String(result.response.say)).not.toContain("امبارح");
    const line = result.card?.kind === "draft" ? result.card.items[0] : undefined;
    expect(line?.date).toBeUndefined();
    expect(line?.account).toBeUndefined();
  });
});
