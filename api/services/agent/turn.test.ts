import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentStepAnswer, AgentStepInput } from "./types";

const steps: Array<(input: AgentStepInput) => Partial<AgentStepAnswer>> = [];
const seen: AgentStepInput[] = [];

const busyOnce: { pinned: boolean } = { pinned: false };

vi.mock("./model", () => ({
  AgentModelError: class extends Error {
    constructor(
      readonly code: string,
      message: string,
      readonly streamed = false,
      readonly httpStatus = 0,
      readonly attempts: Array<{ provider: string; providerId: number | null; model: string; outcome: string; httpStatus: number; latencyMs: number }> = [],
    ) {
      super(message);
    }
  },
  agentModelStep: vi.fn(async (input: AgentStepInput) => {
    if (busyOnce.pinned && input.pinned) {
      busyOnce.pinned = false;
      const { AgentModelError } = await import("./model");
      throw new AgentModelError("overloaded", "http_503", false, 503, [
        { provider: input.pinned.provider, providerId: null, model: input.pinned.model, outcome: "overloaded", httpStatus: 503, latencyMs: 120 },
      ]);
    }
    seen.push({ ...input, items: [...input.items] });
    const next = steps.shift();
    const answer = next ? next(input) : { text: "تمام." };
    if (answer.text && input.onText) for (const piece of answer.text.match(/.{1,7}/gs) ?? []) input.onText(piece);
    return {
      provider: "fake",
      providerId: null,
      model: "fake-model",
      text: answer.text ?? "",
      calls: answer.calls ?? [],
      promptTokens: 1000,
      cachedTokens: 800,
      cacheWriteTokens: 0,
      outputTokens: 50,
      costUsd: answer.costUsd ?? 0.0001,
      ...(answer.priced !== undefined ? { priced: answer.priced } : {}),
      latencyMs: 10,
      finishReason: answer.finishReason,
      ...(answer.failedAttempts ? { failedAttempts: answer.failedAttempts } : {}),
    };
  }),
}));

vi.mock("../voice/brain/snapshot", () => ({
  loadCallSnapshot: vi.fn(async () => ({ firstName: "منى", title: null, text: "صرف الشهر لحد دلوقتي [f0]", question: null })),
}));

vi.mock("../finance-semantic-layer", () => ({ getProfileSnapshot: vi.fn(async () => ({ salaryDay: 25 })) }));
vi.mock("../../lib/ai-ledger", () => ({ recordAiLedger: vi.fn(async () => undefined) }));

vi.mock("../voice/brain/index", async () => {
  const fakeTools = [
    {
      declaration: { name: "money_query", description: "read", parameters: { type: "object", properties: {} } },
      async run(_args: Record<string, unknown>, ctx: import("../voice/brain/tools/types").ToolContext) {
        ctx.ledger.nextBatch();
        const fact = ctx.ledger.add({ id: "mq_0", label: "مصروف الأكل", value: 2450, source: "ledger" });
        return {
          response: { ok: true, facts: [{ ref: fact.ref, label: fact.label, value: fact.value, say: fact.say }] },
          card: { kind: "fact" as const, id: "mq_1", title: "الأكل", items: [{ label: "الأكل", value: 2450, unit: "EGP" }] },
        };
      },
    },
    {
      declaration: { name: "record_draft", description: "record", parameters: { type: "object", properties: {} } },
      async run(_args: Record<string, unknown>, ctx: import("../voice/brain/tools/types").ToolContext) {
        const draft = ctx.drafts.add({ kind: "expenses", title: "تسجيل مصروف", lines: [{ label: "مواصلات", amount: 120 }], payload: {} });
        ctx.drafts.gate(draft.id, true);
        ctx.drafts.settle(draft.id, "executed", { resultIds: [77] });
        ctx.ledger.nextBatch();
        const fact = ctx.ledger.add({ id: "d_0", label: "مواصلات", value: 120, source: "draft", exact: true });
        return {
          response: { ok: true, saved: true, items: [{ what: "مواصلات", ref: fact.ref }] },
          card: ctx.drafts.card(ctx.drafts.get(draft.id)!),
        };
      },
    },
    {
      declaration: { name: "draft_fake", description: "a goal draft", parameters: { type: "object", properties: {} } },
      async run(_args: Record<string, unknown>, ctx: import("../voice/brain/tools/types").ToolContext) {
        const draft = ctx.drafts.add({ kind: "action", title: "هدف توفير شهري", lines: [{ label: "توفير شهري" }], payload: {} });
        return { response: { ok: true, draft_id: draft.id }, card: ctx.drafts.card(draft) };
      },
    },
    {
      declaration: { name: "app_help", description: "help", parameters: { type: "object", properties: {} } },
      async run() {
        return { response: { ok: true } };
      },
    },
  ];
  return { VOICE_TOOLS: fakeTools };
});

import { loadCallSnapshot } from "../voice/brain/snapshot";
import { registerAgentApp } from "./app";
import { runAgentTurn, type AgentTurnInput } from "./turn";

function turn(message: string, overrides: Partial<AgentTurnInput> = {}) {
  const events: AgentEvent[] = [];
  const promise = runAgentTurn({
    user: { id: 7, type: "local", plan: "pro", role: "user" },
    channel: "chat",
    conversationId: 99,
    message,
    history: [],
    signal: new AbortController().signal,
    sink: (event) => events.push(event),
    maxSteps: 4,
    maxOutputTokens: 600,
    analysis: { maxLevel: "medium", perCall: 1 },
    ...overrides,
  });
  return { events, promise };
}

beforeEach(() => {
  steps.length = 0;
  seen.length = 0;
  vi.mocked(loadCallSnapshot).mockReset();
  vi.mocked(loadCallSnapshot).mockResolvedValue({ firstName: "منى", title: null, text: "صرف الشهر لحد دلوقتي [f0]", question: null });
  registerAgentApp({} as never);
});

describe("an agent turn", () => {
  it("reads with a tool, answers with the fact's figure, and shows the tool's card", async () => {
    steps.push(() => ({ calls: [{ id: "c1", name: "money_query", args: {} }] }));
    steps.push(() => ({ text: "صرفت على الأكل {{f1}} الشهر ده." }));
    const { events, promise } = turn("صرفت كام على الأكل؟");
    const result = await promise;
    expect(result.text).toBe("صرفت على الأكل 2,450 جنيه الشهر ده.");
    expect(result.blocks).toMatchObject([{ kind: "fact", title: "الأكل" }]);
    expect(events.map((event) => event.type)).toEqual(["status", "block", "delta"]);
    expect(result.usage).toMatchObject({ steps: 2, cachedTokens: 1600 });
    // The tool's spoken form never reaches a text model; the figure and its ref do.
    const toolTurn = seen[1].items.find((item) => item.role === "tool");
    expect(JSON.stringify(toolTurn)).not.toContain('"say"');
    expect(JSON.stringify(toolTurn)).toContain('"ref":"f1"');
  });

  it("hands a figure no fact backs back to the model once, and shows only the repaired answer", async () => {
    vi.mocked(loadCallSnapshot).mockImplementation(async (_id, ledger) => {
      ledger.nextBatch();
      const fact = ledger.add({ id: "snap_0", label: "مصروف الأكل", value: 1200, source: "snapshot" });
      return { firstName: "منى", title: null, text: `الأكل [${fact.ref}]`, question: null };
    });
    steps.push(() => ({ text: "صرفت على الأكل {{f1}}. يعني 9,999 جنيه في الأسبوع." }));
    steps.push(() => ({ text: "مش متأكد من رقم الأسبوع لسه." }));
    const result = await turn("صرفت كام؟").promise;
    expect(result.text).toBe("صرفت على الأكل 1,200 جنيه. مش متأكد من رقم الأسبوع لسه.");
    expect(result.guard.blockedSentences).toBe(1);
    const note = seen[1].items[seen[1].items.length - 1];
    expect(note.role).toBe("user");
    expect(note.role === "user" ? note.text : "").toContain("9,999");
    expect(seen[1].tools.length).toBeGreaterThan(0);
  });

  it("tells the repair what the reader already saw, and never shows a sentence twice", async () => {
    vi.mocked(loadCallSnapshot).mockImplementation(async (_id, ledger) => {
      ledger.nextBatch();
      const fact = ledger.add({ id: "snap_0", label: "مصروف الأكل", value: 1200, source: "snapshot" });
      return { firstName: "منى", title: null, text: `الأكل [${fact.ref}]`, question: null };
    });
    steps.push(() => ({ text: "فاهمك، خلينا نركز على اللي نقدر نتحكم فيه. الأكل {{f1}} ويعني 9,999 في الشهر." }));
    steps.push(() => ({ text: "فاهمك، خلينا نركز على اللي نقدر نتحكم فيه. الأكل {{f1}} لحد دلوقتي." }));
    const result = await turn("مش هقدر ألغي الاشتراكات").promise;
    expect(result.text).toBe("فاهمك، خلينا نركز على اللي نقدر نتحكم فيه. الأكل 1,200 جنيه لحد دلوقتي.");
    const note = seen[1].items[seen[1].items.length - 1];
    expect(note.role === "user" ? note.text : "").toContain("المستخدم شاف لحد دلوقتي بس");
    expect(note.role === "user" ? note.text : "").toContain("متردش على الرسالة دي");
  });

  it("moves a new turn to another model when the model it was pinned to is busy", async () => {
    steps.push(() => ({ text: "أهلاً." }));
    const first = await turn("أهلا").promise;
    busyOnce.pinned = true;
    steps.push(() => ({ text: "تمام." }));
    const second = await turn("عامل ايه", { state: first.state }).promise;
    expect(second.text).toBe("تمام.");
    expect(seen[seen.length - 1].pinned).toBeUndefined();
  });

  it("never says a draft it just made is done; the repair reads it back instead", async () => {
    registerAgentApp({} as never);
    steps.push(() => ({ calls: [{ id: "c1", name: "draft_fake", args: {} }] }));
    steps.push(() => ({ text: "تمام، كده اتسجل هدف توفير شهري." }));
    steps.push(() => ({ text: "أعملك هدف توفير شهري؟" }));
    const { promise } = turn("اعملي هدف");
    const result = await promise;
    expect(result.text).toBe("أعملك هدف توفير شهري؟");
    const note = seen[2].items[seen[2].items.length - 1];
    expect(note.role === "user" ? note.text : "").toContain("لسه مسودة");
  });

  it("never shows the model's own notes or tool names; the repair writes it plainly", async () => {
    steps.push(() => ({ text: "NB: `change_draft` is available. تحب نعمل ميزانية للأكل؟" }));
    steps.push(() => ({ text: "تحب نعمل ميزانية للأكل؟" }));
    const result = await turn("عايز احط ميزانية للأكل").promise;
    expect(result.text).toBe("تحب نعمل ميزانية للأكل؟");
  });

  it("will not guess when the repaired answer still has no backed figure", async () => {
    steps.push(() => ({ text: "صرفت 9,999 جنيه على الأكل." }));
    steps.push(() => ({ text: "صرفت 8,888 جنيه." }));
    const result = await turn("صرفت كام؟").promise;
    expect(result.text).toContain("مش هقولك رقم مش متأكد منه");
    expect(result.guard.blockedSentences).toBe(2);
  });

  it("asks an empty reply again once", async () => {
    steps.push(() => ({ text: "", finishReason: "MAX_TOKENS" }));
    steps.push(() => ({ text: "أهلاً يا منى." }));
    const result = await turn("عامل ايه").promise;
    expect(result.text).toBe("أهلاً يا منى.");
    expect(seen).toHaveLength(2);
  });

  it("leaves out the unfinished sentence of a reply cut at its limit", async () => {
    steps.push(() => ({ text: "أقدر أتابع معاك مصاريفك. وأحلل وضعك عشان تعرف", finishReason: "MAX_TOKENS" }));
    const result = await turn("إنت بتشتغل إزاي؟").promise;
    expect(result.text).toBe("أقدر أتابع معاك مصاريفك.");
    expect(result.guard.truncatedSentences).toBe(1);
  });

  it("corrects an entry it saved instead of saving it again, and says the ledger changed", async () => {
    const updateExpense = vi.fn(async () => undefined);
    steps.push(() => ({ calls: [{ id: "c1", name: "record_draft", args: { words: "دفعت 120 مواصلات" } }] }));
    const first = await turn("دفعت 120 مواصلات").promise;
    registerAgentApp({ updateExpense } as never);
    steps.push(() => ({ calls: [{ id: "c2", name: "amend_receipt", args: { op: "change", what: "المواصلات", amount: 100 } }] }));
    steps.push(() => ({ text: "اتعدل." }));
    const second = await turn("لا كانت 100 مش 120", { state: first.state }).promise;
    expect(updateExpense).toHaveBeenCalledWith(expect.anything(), 77, { amount: 100 });
    expect(second.amended).toEqual([{ expenseId: 77, amount: 100 }]);
    expect(second.ledgerChanged).toBe(true);
    expect(second.toolsUsed).toEqual(["amend_receipt"]);
  });

  it("answers from what it read when the steps run out", async () => {
    for (let i = 0; i < 4; i += 1) steps.push(() => ({ calls: [{ id: `c${i}`, name: "money_query", args: {} }] }));
    steps.push((input) => ({ text: input.tools.length ? "لسه" : "ده اللي لقيته." }));
    const result = await turn("حلل مصاريفي").promise;
    expect(result.text).toBe("ده اللي لقيته.");
    expect(seen[seen.length - 1].tools).toEqual([]);
  });

  it("turns a recording saved at once into a receipt with its expenses", async () => {
    steps.push(() => ({ calls: [{ id: "c1", name: "record_draft", args: { words: "دفعت 120 مواصلات" } }] }));
    steps.push(() => ({ text: "اتسجل: {{f1}} مواصلات." }));
    const result = await turn("دفعت 120 مواصلات").promise;
    expect(result.text).toBe("اتسجل: 120 جنيه مواصلات.");
    expect(result.blocks[0]).toMatchObject({ kind: "receipt", expenseIds: [77], items: [{ label: "مواصلات", amount: 120 }] });
    expect(result.recordedExpenseIds).toEqual([77]);
    expect(result.ledgerChanged).toBe(true);
  });

  it("starts the model's conversation with the user, and keeps the state for the next turn", async () => {
    steps.push(() => ({ text: "أهلاً." }));
    const result = await turn("أهلا", { history: [{ role: "assistant", content: "أهلاً بيك" }, { role: "user", content: "سؤال" }, { role: "assistant", content: "رد" }] }).promise;
    expect(seen[0].items[0]).toMatchObject({ role: "user", text: "سؤال" });
    expect(result.state.route).toEqual({ provider: "fake", model: "fake-model" });
    expect(seen[0].system).toContain("{{f12}}");
    expect(seen[0].context).toContain("صرف الشهر لحد دلوقتي");
  });

  it("reuses the cached snapshot across turns when the ledger has not changed, and refreshes after a write", async () => {
    vi.mocked(loadCallSnapshot).mockClear();
    vi.mocked(loadCallSnapshot).mockImplementation(async (_id, ledger) => {
      ledger.nextBatch();
      const f = ledger.add({ id: "snap_0", label: "صرف الشهر", value: 1200, source: "ledger" });
      return { firstName: "منى", title: null, text: `صرف الشهر [${f.ref}]`, question: null };
    });
    // Turn 1: loads snapshot once.
    steps.push(() => ({ text: "صرفت {{f1}}." }));
    const first = await turn("صرفت كام؟").promise;
    expect(vi.mocked(loadCallSnapshot)).toHaveBeenCalledTimes(1);
    expect(first.state.cachedSnapshot?.text).toBe("صرف الشهر [f1]");

    // Turn 2 with prior state and unchanged ledger: skips loadCallSnapshot and keeps f1 stable.
    steps.push(() => ({ text: "لسه {{f1}}." }));
    const second = await turn("طيب تاني؟", { state: first.state }).promise;
    expect(vi.mocked(loadCallSnapshot)).toHaveBeenCalledTimes(1);
    expect(second.text).toBe("لسه 1,200 جنيه.");

    // Turn 3 writes an expense -> invalidates cachedSnapshot.
    steps.push(() => ({ calls: [{ id: "c1", name: "record_draft", args: { words: "دفعت 120 مواصلات" } }] }));
    steps.push(() => ({ text: "اتسجل." }));
    const third = await turn("دفعت 120 مواصلات", { state: second.state }).promise;
    expect(third.ledgerChanged).toBe(true);
    expect(third.state.cachedSnapshot).toBeNull();

    // Turn 4 loads a fresh snapshot because turn 3 invalidated the cache.
    steps.push(() => ({ text: "تمام." }));
    await turn("دلوقتي كام؟", { state: third.state }).promise;
    expect(vi.mocked(loadCallSnapshot)).toHaveBeenCalledTimes(2);
  });

  it("runs multiple read-only tool calls in parallel within one step", async () => {
    steps.push(() => ({
      calls: [
        { id: "c1", name: "money_query", args: {} },
        { id: "c2", name: "app_help", args: {} },
      ],
    }));
    steps.push(() => ({ text: "الأكل {{f1}} والميزة شغالة." }));
    const result = await turn("الأكل كام وإزاي أربط البنك؟").promise;
    expect(result.text).toBe("الأكل 2,450 جنيه والميزة شغالة.");
    const toolTurn = seen[1].items.find((item) => item.role === "tool");
    expect(toolTurn && toolTurn.role === "tool" ? toolTurn.results : []).toHaveLength(2);
  });

  it("answers in English for an app in English: its rules, its figures, its receipt and its own cache", async () => {
    steps.push(() => ({ calls: [{ id: "c1", name: "money_query", args: {} }] }));
    steps.push(() => ({ text: "You spent {{f1}} on food this month." }));
    const result = await turn("how much did I spend on food?", { language: "en" }).promise;
    expect(result.text).toBe("You spent EGP 2,450 on food this month.");
    expect(seen[0].system).toContain("LANGUAGE: ENGLISH");
    expect(seen[0].cacheKey).toMatch(/-en$/);
  });

  it("holds an English claim that a waiting draft is done, as it does an Arabic one", async () => {
    steps.push(() => ({ calls: [{ id: "c1", name: "draft_fake", args: {} }] }));
    steps.push(() => ({ text: "All set, I've saved your monthly goal." }));
    steps.push(() => ({ text: "Shall I set up a monthly saving goal?" }));
    const result = await turn("make me a goal", { language: "en" }).promise;
    expect(result.text).toBe("Shall I set up a monthly saving goal?");
  });

  it("records failed chat model attempts to the AI ledger", async () => {
    const { recordAiLedger } = await import("../../lib/ai-ledger");
    const { agentModelStep, AgentModelError } = await import("./model");
    vi.mocked(recordAiLedger).mockClear();
    vi.mocked(agentModelStep).mockRejectedValueOnce(
      new AgentModelError("overloaded", "http_503", false, 503, [
        { provider: "gemini", providerId: null, model: "gemini-3.5-flash-lite", outcome: "overloaded", httpStatus: 503, latencyMs: 250 },
      ]),
    );
    await expect(turn("صرفت كام؟").promise).rejects.toThrow("http_503");
    expect(recordAiLedger).toHaveBeenCalledWith(expect.objectContaining({
      channel: "chat",
      providerSlug: "gemini",
      modelId: "gemini-3.5-flash-lite",
      httpStatus: 503,
      outcome: "overloaded",
    }));
  });

  it("propagates unpriced status to the AI ledger instead of masking it with a zero costUsd", async () => {
    const { recordAiLedger } = await import("../../lib/ai-ledger");
    vi.mocked(recordAiLedger).mockClear();
    steps.push(() => ({ text: "تمام.", costUsd: 0, priced: false }));
    const result = await turn("أهلاً").promise;
    expect(result.text).toBe("تمام.");
    const call = vi.mocked(recordAiLedger).mock.calls[0]?.[0];
    expect(call).toMatchObject({ channel: "chat", priced: false, outcome: "ok" });
    expect(call?.costUsd).toBeUndefined();
  });

  it("records a synthetic no_route attempt when a pinned route unpins and still finds no route", async () => {
    const { recordAiLedger } = await import("../../lib/ai-ledger");
    const { agentModelStep, AgentModelError } = await import("./model");
    steps.push(() => ({ text: "أهلاً." }));
    const first = await turn("أهلا").promise;
    vi.mocked(recordAiLedger).mockClear();
    vi.mocked(agentModelStep)
      .mockRejectedValueOnce(new AgentModelError("no_route", "no_chat_model"))
      .mockRejectedValueOnce(new AgentModelError("no_route", "no_chat_model"));
    await expect(turn("عامل ايه", { state: first.state }).promise).rejects.toThrow("no_chat_model");
    expect(recordAiLedger).toHaveBeenCalledWith(expect.objectContaining({
      channel: "chat",
      providerSlug: "none",
      modelId: "none",
      httpStatus: 0,
      outcome: "no_route",
    }));
  });
});
