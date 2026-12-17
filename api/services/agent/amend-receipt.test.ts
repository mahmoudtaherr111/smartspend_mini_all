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
    deleteExpenses: vi.fn(async (_identity: unknown, ids: number[]) => ({ deleted: ids.length })),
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
});
