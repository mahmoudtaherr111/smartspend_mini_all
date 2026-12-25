import { describe, expect, it, vi } from "vitest";

const writes = vi.hoisted(() => ({ inserted: [] as unknown[], updated: [] as unknown[] }));

vi.mock("../../../../lib/capture/wallet-links", () => ({ walletFactsOf: async () => ({ kind: "bank", creditPosition: false, limit: null }) }));
vi.mock("../../../../queries/connection", () => ({
  db: {
    insert: () => ({ values: (row: unknown) => { writes.inserted.push(row); return Promise.resolve(); } }),
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ name: "CIB", provider: "bank", lastFourDigits: "1234", balance: "900.00" }] }) }) }),
    update: () => ({ set: (row: unknown) => ({ where: () => { writes.updated.push(row); return Promise.resolve(); } }) }),
  },
}));
vi.mock("../../../finance-semantic-layer/cache", () => ({ getFinanceCacheGen: vi.fn(async () => 1) }));

import { DraftBook } from "../drafts";
import { FactLedger } from "../facts";
import { executeDraft } from "./record";
import { runAppAction } from "./app-actions";
import type { ToolContext, VoiceAppCalls } from "./types";

function context(): ToolContext {
  return {
    identity: { callId: "vc_undomemory0000", userId: 7, userType: "local", plan: "pro", role: "user" },
    ledger: new FactLedger(),
    drafts: new DraftBook(() => Date.now()),
    app: {
      saveExpenses: async () => ({ ids: [101, 102] }),
      deleteExpenses: async () => ({ deleted: 2 }),
      dismissClarification: async () => undefined,
    } as unknown as VoiceAppCalls,
    signal: new AbortController().signal,
    now: () => new Date(),
    salaryDay: async () => 25,
    openClarifications: [],
  };
}

describe("a call's expense write in the AI action memory", () => {
  it("is kept like the chat's, so the chat can undo it, and marked undone when the call undoes it", async () => {
    const ctx = context();
    const draft = ctx.drafts.add({
      kind: "expenses",
      title: "تسجيل",
      lines: [{ label: "مواصلات", amount: 50 }],
      payload: { items: [{ amount: 50, type: "expense", category: "مواصلات" }, { amount: 70, type: "expense", category: "أكل" }], rawText: "خمسين مواصلات وسبعين فطار" },
    });
    expect((await executeDraft(draft, ctx)).ok).toBe(true);
    expect(writes.inserted[0]).toMatchObject({
      actionName: "expense.create",
      status: "executed",
      payload: { expenseIds: [101, 102], source: "voice_call", draftId: draft.id },
    });

    const undo = ctx.drafts.add({ kind: "undo", title: "إلغاء", lines: [{ label: "آخر تسجيل" }], payload: { ids: [101, 102] } });
    expect((await executeDraft(undo, ctx)).ok).toBe(true);
    expect(writes.updated).toContainEqual({ status: "undone" });
  });

  it("keeps a budget or wallet the call wrote through the app, with what the chat's undo needs", async () => {
    const ctx = context();
    ctx.app = {
      ...ctx.app,
      createBudget: async () => ({ budgetId: 41 }),
      updateWallet: async () => undefined,
    } as unknown as VoiceAppCalls;
    writes.inserted = [];
    expect(await runAppAction("budget.create", { title: "أكل", monthlyLimit: 3000 }, ctx)).toContain("ميزانية أكل");
    expect(await runAppAction("wallet.update", { walletId: 9, balance: 1200 }, ctx)).toContain("اتعدل");
    expect(writes.inserted).toMatchObject([
      { actionName: "budget.create", payload: { budgetId: 41, source: "voice_call" } },
      { actionName: "wallet.update", payload: { walletId: 9, previous: { balance: "900.00", facts: { kind: "bank" } } } },
    ]);
    // A kind with no entry is left to the action runtime.
    expect(await runAppAction("goal.create", {}, ctx)).toBeNull();
  });
});
