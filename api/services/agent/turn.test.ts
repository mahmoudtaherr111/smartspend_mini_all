import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentStepAnswer, AgentStepInput } from "./types";

const steps: Array<(input: AgentStepInput) => Partial<AgentStepAnswer>> = [];
const seen: AgentStepInput[] = [];

vi.mock("./model", () => ({
  AgentModelError: class extends Error {
    code = "network";
  },
  agentModelStep: vi.fn(async (input: AgentStepInput) => {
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
      costUsd: 0.0001,
      latencyMs: 10,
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

  it("drops a figure no fact backs, and says it could not confirm it when nothing is left", async () => {
    steps.push(() => ({ text: "صرفت 9,999 جنيه على الأكل." }));
    const result = await turn("صرفت كام؟").promise;
    expect(result.text).toContain("مقدرتش أأكد الأرقام");
    expect(result.guard.blockedSentences).toBe(1);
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
});
