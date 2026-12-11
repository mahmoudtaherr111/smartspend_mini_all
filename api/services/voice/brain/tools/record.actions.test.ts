import { describe, expect, it, vi } from "vitest";

// The action runtime is the durable side of a voice action; here it counts what the call asks of it.
const runtime = vi.hoisted(() => ({ created: 0, confirmed: [] as number[], cancelled: [] as number[], validated: [] as Array<{ name: string; payload: unknown }> }));
vi.mock("../../../action-runtime", () => ({
  actionSummary: () => "ميزانية أكل بألفين",
  goalSummary: () => "هدف",
  createGoalPayloadFromMessage: () => null,
  createPhase8PayloadFromMessage: () => null,
  validateGoalCreate: async (_ctx: unknown, payload: unknown) => {
    runtime.validated.push({ name: "goal.create", payload });
    return payload;
  },
  validateRuntimeAction: async (_ctx: unknown, name: string, payload: unknown) => {
    runtime.validated.push({ name, payload });
    return payload;
  },
  createPendingGoalAction: async () => ({ action: { id: String(70 + ++runtime.created) } }),
  createPendingRuntimeAction: async () => ({ action: { id: String(70 + ++runtime.created) } }),
  confirmAction: async (_ctx: unknown, id: number, _proof: unknown, options: { suggestFollowUp?: boolean }) => {
    runtime.confirmed.push(id);
    expect(options).toEqual({ suggestFollowUp: false });
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { message: "اتعملت الميزانية" };
  },
  cancelAction: async (_ctx: unknown, id: number) => { runtime.cancelled.push(id); },
}));

import { DraftBook } from "../drafts";
import { FactLedger } from "../facts";
import { cancelTool, changeDraftTool, confirmTool } from "./record";
import type { ToolContext, VoiceAppCalls } from "./types";

function context(clock = { now: 1_000_000 }): ToolContext {
  const ledger = new FactLedger();
  // The amounts the user says in these calls ("ميزانية أكل بألفين", "هدف عربية بتلتمية ألف").
  for (const value of [2_000, 300_000, 4_500]) ledger.noteUserValue(value);
  return {
    identity: { callId: "vc_test0000000000", userId: 7, userType: "local", plan: "pro", role: "user" },
    ledger,
    drafts: new DraftBook(() => clock.now),
    app: { createBudget: async () => { budgets.push(1); return { budgetId: 9 }; } } as unknown as VoiceAppCalls,
    signal: new AbortController().signal,
    now: () => new Date(clock.now),
    salaryDay: async () => 25,
    openClarifications: [],
  };
}

const budgets: number[] = [];

describe("an action drafted in a call", () => {
  it("is made durable once, with the draft, and runs once however confirmation arrives", async () => {
    runtime.created = 0;
    runtime.confirmed = [];
    const clock = { now: 1_000_000 };
    const ctx = context(clock);
    const drafted = await changeDraftTool.run({ action: "budget_create", fields: { category: "أكل", monthlyLimit: 2000 } }, ctx);
    expect(drafted.response).toMatchObject({ ok: true });
    expect(runtime.created).toBe(1);

    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("آه اعملها");
    const draftId = String(drafted.response.draft_id);
    // Before, each confirmation made a new pending action and confirmed it, so this ran twice.
    const results = await Promise.all([
      confirmTool.run({ draft_id: draftId }, ctx),
      confirmTool.run({ draft_id: draftId }, ctx),
    ]);
    expect(results.map((result) => result.response.ok)).toEqual([true, false]);
    expect(runtime.created).toBe(1);
    // A budget is written once, by the budget screen's own procedure, never by the runtime's copy of it.
    expect(budgets).toHaveLength(1);
    expect(runtime.confirmed).toEqual([]);
  });

  it("drops its pending action when the user cancels it", async () => {
    runtime.created = 0;
    runtime.cancelled = [];
    const ctx = context();
    const drafted = await changeDraftTool.run({ action: "budget_create", fields: { category: "أكل", monthlyLimit: 2000 } }, ctx);
    await cancelTool.run({ draft_id: drafted.response.draft_id }, ctx);
    expect(runtime.cancelled).toEqual([71]);
  });
});

describe("change_draft fields as the live call sends them", () => {
  it("turns the call's keys into the runtime's, so a goal keeps its amount and date", async () => {
    runtime.validated = [];
    const drafted = await changeDraftTool.run(
      { action: "goal_create", fields: { title: "عربية", amount: 300_000, end_day: "2027-12-01" } },
      context(),
    );
    expect(drafted.response).toMatchObject({ ok: true });
    // Before, the call's keys went through as they came: the goal was saved with no amount and no date.
    expect(runtime.validated).toEqual([
      { name: "goal.create", payload: { title: "عربية", targetAmount: 300_000, targetDate: "2027-12-01" } },
    ]);
  });

  it("makes a budget from category and limit, and changes a wallet named by its id from a read", async () => {
    runtime.validated = [];
    const ctx = context();
    expect((await changeDraftTool.run({ action: "budget_create", fields: { category: "أكل", limit: 2_000 } }, ctx)).response)
      .toMatchObject({ ok: true });
    expect((await changeDraftTool.run({ action: "wallet_update", fields: { wallet_id: 4, amount: 4_500 } }, ctx)).response)
      .toMatchObject({ ok: true });
    expect(runtime.validated).toEqual([
      { name: "budget.create", payload: { title: "ميزانية أكل", category: "أكل", monthlyLimit: 2_000 } },
      { name: "wallet.update", payload: { walletId: 4, balance: "4500" } },
    ]);
  });

  it("refuses an amount nobody said or read, before anything is made durable", async () => {
    runtime.created = 0;
    runtime.validated = [];
    const result = await changeDraftTool.run({ action: "budget_create", fields: { category: "أكل", limit: 2_750 } }, context());
    expect(result.response).toMatchObject({ ok: false, error: "unknown_amount" });
    expect(runtime.validated).toEqual([]);
    expect(runtime.created).toBe(0);
  });
});
