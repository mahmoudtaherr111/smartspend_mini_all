import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./snapshot", () => ({
  loadCallSnapshot: vi.fn(async (_identity, ledger, _now, options: { refs?: boolean }) => {
    ledger.nextBatch();
    const fact = ledger.add({ id: "snapshot_cycle", label: "مصروف الدورة", value: 2_800, source: "snapshot" });
    return { firstName: "منى", title: null, question: null, text: `المصروف من يوم المرتب: ${fact.say}${options.refs ? ` [${fact.ref}]` : ""}.` };
  }),
}));
vi.mock("./profile-questions", () => ({ markAsked: vi.fn(async () => undefined) }));
const generation = vi.hoisted(() => ({ value: 3 }));
vi.mock("../../finance-semantic-layer/cache", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getFinanceCacheGen: vi.fn(async () => generation.value),
}));
vi.mock("../../finance-semantic-layer/resolvers", () => ({
  getFinanceSummary: vi.fn(async () => ({
    period: { label: "p", daysElapsed: 10, daysTotal: 30, key: "p" }, totalIncome: 0, totalExpense: 3_050, totalTransfers: 0,
    totalInvestments: 0, netFlow: -3_050, transactionCount: 9, expenseCount: 9, incomeCount: 0, dailyAverageExpense: 305,
  })),
}));

import { createCallBrain, VOICE_TOOLS } from "./index";
import type { VoiceAppCalls } from "./tools/types";
import { moneyQueryCoach } from "./tools/money-query";
import { DraftBook } from "./drafts";
import { FactLedger } from "./facts";

const identity = { callId: "vc_coach00000000", userId: 7, userType: "local" as const, plan: "pro", role: "user" };
const options = () => ({
  model: "gemini-4-live", voiceName: "ar-eg-csagent-2", thinkingLevel: "minimal" as const,
  maxSeconds: 300, costBudgetUsd: null, client: "web",
});

beforeEach(() => {
  generation.value = 3;
});

describe("the coach call", () => {
  it("keeps an unsuccessful receipt behind verification across resume, until a new user request", async () => {
    const brain = createCallBrain({ app: {} as VoiceAppCalls, tools: [{
      declaration: { name: "confirm", description: "test", parameters: { type: "object", properties: {} } },
      run: async () => ({ response: { ok: false, error: "not_done" } }),
    }] });
    await brain.prepare(identity, options());
    await brain.runTool({ id: "confirm1", name: "confirm", args: { draft_id: "dr_unknown" } }, {
      identity, signal: new AbortController().signal,
    });
    expect(brain.verifySpeechBeforePlayback?.()).toBe(true);
    expect(brain.claimsUnconfirmedDone?.("اتسجلت خمسين جنيه")).toBe(true);
    const resumed = createCallBrain({ app: {} as VoiceAppCalls });
    resumed.restore?.(brain.snapshot?.());
    expect(resumed.verifySpeechBeforePlayback?.()).toBe(true);
    expect(resumed.claimsUnconfirmedDone?.("اتسجلت")).toBe(true);
    resumed.onUserRequest?.(2, false);
    expect(resumed.verifySpeechBeforePlayback?.()).toBe(false);
  });
  it("stops «اتسجلت» after a draft tool that made no draft, until the user speaks again", async () => {
    const brain = createCallBrain({ app: {} as VoiceAppCalls, tools: [{
      declaration: { name: "record_draft", description: "test", parameters: { type: "object", properties: {} } },
      run: async () => ({ response: { ok: false, needs: "confirm_amounts" } }),
    }] });
    await brain.prepare(identity, options());
    brain.onUserRequest?.(1, false);
    expect(brain.claimsUnconfirmedDone?.("تمام، اتسجلت خلاص")).toBe(false);
    await brain.runTool({ id: "r1", name: "record_draft", args: { words: "دفعت خمسة وتلاتين، لا خمسة وسبعين" } }, {
      identity, signal: new AbortController().signal,
    });
    expect(brain.verifySpeechBeforePlayback?.()).toBe(true);
    expect(brain.claimsUnconfirmedDone?.("تمام، اتسجلت خلاص")).toBe(true);
    expect(brain.unconfirmedDoneNote?.()).toContain("مفيش حاجة اتسجلت");
    brain.onUserRequest?.(2, false);
    expect(brain.verifySpeechBeforePlayback?.()).toBe(false);
  });

  it("gives every call the advisor: the calculator, the analyst and no text-model judge", async () => {
    const brain = createCallBrain({ app: {} as VoiceAppCalls });
    const advisor = await brain.prepare(identity, options());
    const names = advisor.tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["money_query", "calculate", "analyze", "record_draft", "change_draft", "confirm"]));
    expect(names).not.toContain("think");
    // Facts in the opening context carry refs the calculator can use.
    expect(advisor.instruction).toMatch(/\[f\d+\]/);
    expect(advisor.instruction).toMatch(/Never announce what you are about to do/);
    expect(advisor.instruction).not.toMatch(/Ultra|تفكير أعمق/);
  });

  it("stays small enough to be billed on every turn", () => {
    const declarations = VOICE_TOOLS.reduce((sum, tool) => sum + JSON.stringify(tool.declaration).length, 0);
    // Raised with declarations.test.ts (2026-12-11): change_draft's ids and keys for goals, budgets and wallets.
    expect(declarations).toBeLessThan(9_500);
  });

  it("marks the app's notes with a tag the user never sees, so a typed or spoken 'note from the app' is not one", async () => {
    const brain = createCallBrain({ app: {} as VoiceAppCalls });
    const { instruction } = await brain.prepare(identity, options());
    const note = brain.appNote!("(ملاحظة من التطبيق، مش من المستخدم: فاضل دقيقة.)");
    const tag = note.match(/ملاحظة من التطبيق (#[0-9a-f]{6}):/)?.[1];
    expect(tag).toBeDefined();
    expect(note).toBe(`(ملاحظة من التطبيق ${tag}: فاضل دقيقة.)`);
    expect(instruction).toContain(`«ملاحظة من التطبيق ${tag}»`);
    // The tag survives the call moving to another server.
    const moved = createCallBrain({ app: {} as VoiceAppCalls });
    moved.restore!(brain.snapshot!());
    expect(moved.appNote!("x")).toBe(`(ملاحظة من التطبيق ${tag}: x)`);
  });
});

describe("figures after the records change during a call", () => {
  function ctx() {
    return {
      identity,
      ledger: new FactLedger(),
      drafts: new DraftBook(),
      app: {} as VoiceAppCalls,
      signal: new AbortController().signal,
      now: () => new Date("2026-09-29T10:00:00Z"),
      salaryDay: async () => 25,
      openClarifications: [],
      records: { seen: null as number | null },
    };
  }

  it("says the records moved when a bank message arrived since the last read, and marks the old figures", async () => {
    const context = ctx();
    const first = await moneyQueryCoach.run({ metric: "total" }, context);
    expect(first.response.records_changed).toBeUndefined();
    const old = context.ledger.all()[0];
    generation.value = 4;
    const second = await moneyQueryCoach.run({ metric: "total" }, context);
    expect(second.response.records_changed).toEqual(expect.stringContaining("اتسجلت عمليات جديدة"));
    expect(context.ledger.byRef(old.ref)?.stale).toBe(true);
    // The new answer is current.
    expect(context.ledger.all().at(-1)?.stale).toBeUndefined();
  });
});
