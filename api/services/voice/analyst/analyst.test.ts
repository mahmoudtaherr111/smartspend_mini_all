import { beforeEach, describe, expect, it, vi } from "vitest";

const steps = vi.hoisted(() => ({ answers: [] as Array<{ parts: unknown[] }>, seen: [] as unknown[] }));

vi.mock("./gemini", async () => {
  const actual = await vi.importActual<typeof import("./gemini")>("./gemini");
  return {
    ...actual,
    analystStep: vi.fn(async (input: unknown) => {
      steps.seen.push(input);
      const next = steps.answers.shift();
      if (!next) throw new actual.AnalystModelError("overloaded", "http_503");
      return { model: "gemini-3.8-flash", parts: next.parts, promptTokens: 1_000, outputTokens: 200, thoughtTokens: 100 };
    }),
  };
});
vi.mock("../../../lib/ai-ledger", () => ({ recordAiLedger: vi.fn(async () => undefined) }));

import { DraftBook } from "../brain/drafts";
import { FactLedger } from "../brain/facts";
import type { ToolContext, VoiceTool } from "../brain/tools/types";
import { chooseLevel, runAnalysis } from "./index";

function context(): ToolContext {
  return {
    identity: { callId: "vc_analyst000000", userId: 7, userType: "local", plan: "pro", role: "user" },
    ledger: new FactLedger(),
    drafts: new DraftBook(() => Date.now()),
    app: {} as ToolContext["app"],
    signal: new AbortController().signal,
    now: () => new Date("2026-12-10T10:00:00Z"),
    salaryDay: async () => 25,
    openClarifications: [],
  };
}

/** A read that puts the month's food spending (2,450) in the ledger, as money_query does. */
const readFood: VoiceTool = {
  declaration: { name: "money_query", description: "read", parameters: { type: "object", properties: {} } },
  async run(_args, ctx) {
    ctx.ledger.nextBatch();
    const fact = ctx.ledger.add({ id: "food", label: "مصروف الأكل", value: 2450, source: "ledger" });
    return { response: { ok: true, facts: [{ ref: fact.ref, say: fact.say }] } };
  },
};

beforeEach(() => {
  steps.answers = [];
  steps.seen = [];
});

describe("chooseLevel", () => {
  it("follows the depth asked, never above the plan's", () => {
    expect(chooseLevel("quick", "high")).toBe("low");
    expect(chooseLevel("normal", "high")).toBe("medium");
    expect(chooseLevel("deep", "high")).toBe("high");
    expect(chooseLevel("deep", "medium")).toBe("medium");
    expect(chooseLevel("deep", "off")).toBeNull();
  });
});

describe("runAnalysis", () => {
  it("reads with the call's tools, then answers with figures the ledger holds", async () => {
    steps.answers.push(
      { parts: [{ functionCall: { name: "money_query", args: { metric: "total" }, id: "c1" } }] },
      { parts: [{ text: '{"say":"صرفت 2450 على الأكل الشهر ده. ده أكتر من نص ميزانيتك.","options":[],"assumptions":null,"missing":null,"offer":null}' }] },
    );
    const ctx = context();
    const result = await runAnalysis({ question: "الأكل واخد قد إيه؟", level: "low", tools: [readFood] }, ctx);
    expect(result.outcome.response).toMatchObject({ ok: true, level: "low" });
    expect(String(result.outcome.response.answer)).toContain("2450");
    expect(result.outcome.costUsd).toBeGreaterThan(0);
    expect(result.steps).toBe(1);
  });

  it("drops a sentence with a money figure that nothing read or computed", async () => {
    steps.answers.push(
      { parts: [{ functionCall: { name: "money_query", args: {}, id: "c1" } }] },
      { parts: [{ text: '{"say":"صرفت 2450 على الأكل. لو وفرت 9000 جنيه هتوصل.","options":[{"title":"تقليل","say":"توفر 7777 جنيه"}]}' }] },
    );
    const result = await runAnalysis({ question: "أوفر إزاي؟", level: "medium", tools: [readFood] }, context());
    expect(String(result.outcome.response.answer)).toContain("2450");
    expect(String(result.outcome.response.answer)).not.toContain("9000");
    expect(result.outcome.response.options).toEqual([]);
  });

  it("says plainly when the model is busy, never a guess", async () => {
    const result = await runAnalysis({ question: "أقدر أشتري عربية؟", level: "high", tools: [readFood] }, context());
    expect(result.outcome.response).toMatchObject({ ok: false, error: "analysis_unavailable" });
  });

  it("asks for the answer without tools on the last step", async () => {
    for (let i = 0; i < 3; i++) steps.answers.push({ parts: [{ functionCall: { name: "money_query", args: {}, id: `c${i}` } }] });
    steps.answers.push({ parts: [{ text: '{"say":"صرفت 2450 على الأكل."}' }] });
    await runAnalysis({ question: "حللي الشهر", level: "low", tools: [readFood] }, context());
    const last = steps.seen.at(-1) as { tools: unknown[] };
    expect(last.tools).toEqual([]);
  });
});
