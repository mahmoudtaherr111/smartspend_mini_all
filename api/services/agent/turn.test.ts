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
});
