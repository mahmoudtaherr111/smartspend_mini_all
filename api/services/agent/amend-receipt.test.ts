import { describe, expect, it, vi } from "vitest";
import { DraftBook } from "../voice/brain/drafts";
import { FactLedger } from "../voice/brain/facts";
import type { ToolContext, VoiceAppCalls } from "../voice/brain/tools/types";
import { amendReceiptTool } from "./amend-receipt";
import { amendedReceipt } from "./channels/chat";

/** A chat that just saved «فطرت ب 85 وركبت اوبر ب 140 وشحنت رصيد 50» (entries 942–944). */
function chatWithReceipt(saved = true) {
  const app = {
    updateExpense: vi.fn(async () => undefined),
    deleteExpenses: vi.fn(async (_identity: unknown, ids: number[]) => ({ deleted: ids.length, rows: ids.map((id) => ({ id })) })),
  } as unknown as VoiceAppCalls;
  const drafts = new DraftBook(() => 1_000_000, 30 * 60_000);
  const ledger = new FactLedger();
  const draft = drafts.add({
    kind: "expenses",
    title: "تسجيل تلات عمليات",
    lines: [
      { label: "فطار", amount: 85 },
      { label: "أوبر/كريم", amount: 140, detail: "اوبر" },
      { label: "شحن رصيد", amount: 50 },
    ],
    total: 275,
    payload: {
      items: [
        { amount: 85, category: "أكل وشرب", subCategory: "فطار" },
        { amount: 140, category: "مواصلات", subCategory: "أوبر/كريم", description: "اوبر" },
        { amount: 50, category: "فواتير", subCategory: "شحن رصيد" },
      ],
    },
  });
  if (saved) {
    drafts.gate(draft.id, true);
    drafts.settle(draft.id, "executed", { resultIds: [942, 943, 944] });
  }
  ledger.nextBatch();
  const refs = draft.lines.map(
    (line, index) => ledger.add({ id: `${draft.id}_${index}`, label: line.label, value: line.amount!, source: "draft", exact: true }).ref,
  );
  const ctx: ToolContext = {
    identity: { callId: "chat:108", userId: 7, userType: "local", plan: "pro", role: "user" },
    channel: "chat",
    ledger,
    drafts,
    app,
    signal: new AbortController().signal,
    now: () => new Date(1_000_000),
    openClarifications: [],
    amended: [],
    removed: [],
    undoMinutes: 10,
    salaryDay: async () => undefined,
  };
  return { ctx, app, draft, refs };
}

describe("amend_receipt", () => {
  it("corrects the amount of the line the user names, and the receipt's draft follows", async () => {
    const { ctx, app, draft } = chatWithReceipt();
    ctx.ledger.noteUserValue(120);
    ctx.ledger.noteUserValue(140);
    const result = await amendReceiptTool.run({ op: "change", what: "الاوبر", amount: 120 }, ctx);
    expect(result.response).toMatchObject({ ok: true, changed: true, what: "أوبر/كريم" });
    expect(app.updateExpense).toHaveBeenCalledWith(ctx.identity, 943, { amount: 120 });
    expect(draft.lines[1].amount).toBe(120);
    expect(draft.total).toBe(255);
    expect(ctx.amended).toEqual([{ expenseId: 943, amount: 120 }]);
    expect(String(result.response.say)).toContain(`{{${String(result.response.ref)}}}`);
  });

  it("finds the line by the ref its save gave", async () => {
    const { ctx, app, refs } = chatWithReceipt();
    ctx.ledger.noteUserValue(60);
    await amendReceiptTool.run({ op: "change", ref: refs[2], amount: 60 }, ctx);
    expect(app.updateExpense).toHaveBeenCalledWith(ctx.identity, 944, { amount: 60 });
  });

  it("changes nothing when the ref and the words name different entries", async () => {
    const { ctx, app, refs } = chatWithReceipt();
    ctx.ledger.noteUserValue(300);
    const ref = refs[0];
    // «الهدوم» of 250 is not here at all, whatever line the ref is.
    for (const args of [{ op: "delete", what: "هدوم", from_amount: 250 }, { op: "delete", from_amount: 250 }, { op: "change", what: "هدوم", amount: 300 }]) {
      expect((await amendReceiptTool.run({ ...args, ref }, ctx)).response).toMatchObject({ ok: false, error: "not_saved_here" });
    }
    // The ref is breakfast and the words are the ride: the user is asked which.
    const asked = await amendReceiptTool.run({ op: "delete", ref, what: "الاوبر" }, ctx);
    expect(asked.response).toMatchObject({ ok: false, error: "which_one", choices: [{ what: "فطار" }, { what: "أوبر/كريم" }] });
    expect(app.updateExpense).not.toHaveBeenCalled();
    expect(app.deleteExpenses).not.toHaveBeenCalled();
    // Agreeing, or words that only point, the ref is enough.
    await amendReceiptTool.run({ op: "delete", ref, what: "الفطار", from_amount: 85 }, ctx);
    await amendReceiptTool.run({ op: "delete", ref: refs[2], what: "the last one I added" }, ctx);
    expect(app.deleteExpenses).toHaveBeenNthCalledWith(1, ctx.identity, [942]);
    expect(app.deleteExpenses).toHaveBeenNthCalledWith(2, ctx.identity, [944]);
  });

  it("keeps each ref on its own entry after a line above it is deleted", async () => {
    const { ctx, app, refs } = chatWithReceipt();
    await amendReceiptTool.run({ op: "delete", ref: refs[0] }, ctx);
    expect((await amendReceiptTool.run({ op: "delete", ref: refs[0] }, ctx)).response).toMatchObject({ ok: false });
    await amendReceiptTool.run({ op: "delete", ref: refs[1] }, ctx);
    expect(vi.mocked(app.deleteExpenses).mock.calls.map(([, ids]) => ids)).toEqual([[942], [943]]);
  });

  it("refuses an amount the user did not write", async () => {
    const { ctx, app } = chatWithReceipt();
    const result = await amendReceiptTool.run({ op: "change", what: "اوبر", amount: 130 }, ctx);
    expect(result.response).toMatchObject({ ok: false, error: "amount_not_said" });
    expect(app.updateExpense).not.toHaveBeenCalled();
  });

  it("deletes one line and keeps the others undoable", async () => {
    const { ctx, app, draft } = chatWithReceipt();
    const result = await amendReceiptTool.run({ op: "delete", what: "شحن الرصيد" }, ctx);
    expect(result.response).toMatchObject({ ok: true, deleted: true });
    expect(app.deleteExpenses).toHaveBeenCalledWith(ctx.identity, [944]);
    expect(draft.resultIds).toEqual([942, 943]);
    expect(draft.lines).toHaveLength(2);
    expect(draft.status).toBe("executed");
  });

  it("asks which line when the words name none of them, and changes nothing", async () => {
    const { ctx, app } = chatWithReceipt();
    const result = await amendReceiptTool.run({ op: "delete" }, ctx);
    expect(result.response).toMatchObject({ ok: false, error: "which_one" });
    expect(app.deleteExpenses).not.toHaveBeenCalled();
  });

  it("changes nothing when the item or the old amount is not one this chat saved, even with one entry saved", async () => {
    const { ctx, app, draft } = chatWithReceipt(false);
    draft.lines.splice(1);
    (draft.payload as { items: unknown[] }).items.splice(1);
    ctx.drafts.gate(draft.id, true);
    ctx.drafts.settle(draft.id, "executed", { resultIds: [942] });
    ctx.ledger.noteUserValue(300);
    for (const args of [
      { op: "change", what: "هدوم", from_amount: 250, amount: 300 },
      { op: "delete", what: "الهدوم اللي سجلتها امبارح" },
      { op: "delete", from_amount: 250 },
      { op: "delete", ref: "f99" },
    ]) {
      const result = await amendReceiptTool.run(args, ctx);
      expect(result.response).toMatchObject({ ok: false });
      expect(["not_saved_here", "which_one"]).toContain(result.response.error);
    }
    expect(app.updateExpense).not.toHaveBeenCalled();
    expect(app.deleteExpenses).not.toHaveBeenCalled();
    // «امسحها» with nothing named still means the one entry there is.
    expect((await amendReceiptTool.run({ op: "delete" }, ctx)).response).toMatchObject({ ok: true, deleted: true });
    expect(app.deleteExpenses).toHaveBeenCalledWith(ctx.identity, [942]);
  });

  it("shows what it deleted with an undo, and keeps what brings it back", async () => {
    const { ctx } = chatWithReceipt();
    const outcome = (await amendReceiptTool.run({ op: "delete", what: "شحن الرصيد" }, ctx)) as { block?: unknown };
    expect(outcome.block).toMatchObject({ kind: "receipt", deleted: true, expenseIds: [944], items: [{ label: "شحن رصيد", amount: 50 }] });
    expect((outcome.block as { undoUntil?: string }).undoUntil).toBe(new Date(1_000_000 + 10 * 60_000).toISOString());
    expect(ctx.removed).toMatchObject([{ expenseId: 944, at: 1_000_000, row: { id: 944 } }]);
  });

  it("says nothing here can be changed when the chat saved nothing", async () => {
    const { ctx } = chatWithReceipt(false);
    const result = await amendReceiptTool.run({ op: "delete", what: "اوبر" }, ctx);
    expect(result.response).toMatchObject({ ok: false, error: "nothing_saved_here" });
  });
});

describe("a stored receipt after a correction", () => {
  const receipt = {
    kind: "receipt" as const,
    title: "اتسجل: تلات عمليات",
    items: [
      { label: "فطار", amount: 85 },
      { label: "أوبر/كريم", amount: 140 },
      { label: "شحن رصيد", amount: 50 },
    ],
    expenseIds: [942, 943, 944],
  };

  it("shows the corrected amount and leaves out a deleted line", () => {
    expect(amendedReceipt(receipt, { expenseId: 943, amount: 120 })).toMatchObject({ items: [{ amount: 85 }, { amount: 120 }, { amount: 50 }] });
    const after = amendedReceipt(receipt, { expenseId: 944, deleted: true });
    expect(after).toMatchObject({ expenseIds: [942, 943], items: [{ label: "فطار" }, { label: "أوبر/كريم" }] });
    expect(after).not.toHaveProperty("undone");
  });

  it("shows a deleted line again once its entry is back, under its new number", () => {
    const after = amendedReceipt(amendedReceipt(receipt, { expenseId: 943, deleted: true }), { expenseId: 943, restoredAs: 950 });
    expect(after).toEqual({ ...receipt, expenseIds: [942, 950, 944] });
    const single = { ...receipt, items: receipt.items.slice(0, 1), expenseIds: [942] };
    const emptied = amendedReceipt(single, { expenseId: 942, deleted: true });
    expect(emptied).toMatchObject({ undone: true, items: [] });
    expect(amendedReceipt(emptied, { expenseId: 942, restoredAs: 951 })).toEqual({ ...single, expenseIds: [951] });
    // One the person cancelled since stays cancelled.
    const cancelled = { ...amendedReceipt(receipt, { expenseId: 943, deleted: true }), undone: true } as typeof receipt;
    expect(amendedReceipt(cancelled, { expenseId: 943, restoredAs: 950 })).toEqual(cancelled);
  });
});
