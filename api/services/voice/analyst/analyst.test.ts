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
const routes = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("../../../lib/ai-gateway", () => ({ resolveAdminRoutes: vi.fn(async () => ({ preferred: routes.list[0] ?? null, routes: routes.list })) }));
vi.mock("../../../lib/ai-pricing", () => ({ aiCallCost: vi.fn(async () => ({ usd: 0.001, egp: 0.05, priced: true, rateSource: "published" })) }));
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "1.1.1.1", family: 4 }]) }));

import { setKeyErrorReporter } from "../../../lib/llm-router";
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
  routes.list = [];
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
    expect(result.outcome.response).toMatchObject({ ok: true });
    expect(result.outcome.response).not.toHaveProperty("level");
    expect(result.outcome.response).not.toHaveProperty("assumptions");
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
    expect(result.outcome.response.options).toBeUndefined();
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

  it("runs on the admin's OpenAI-compatible route when one is set for voice_analyst, with tools", async () => {
    routes.list = [{ slug: "deepseek", protocol: "openai", baseUrl: "https://api.deepseek.test/v1", apiKey: "k", model: "deepseek-chat", priority: 0, providerId: 3, suppressReasoning: false }];
    const bodies: Array<Record<string, unknown>> = [];
    const answers = [
      { choices: [{ message: { content: null, tool_calls: [{ id: "t1", function: { name: "money_query", arguments: "{}" } }] } }], usage: { prompt_tokens: 500, completion_tokens: 20 } },
      { choices: [{ message: { content: '{"say":"صرفت 2450 على الأكل."}' } }], usage: { prompt_tokens: 600, completion_tokens: 40 } },
    ];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      bodies.push(JSON.parse(String((init as RequestInit).body)));
      return new Response(JSON.stringify(answers.shift()), { status: 200 });
    });
    const result = await runAnalysis({ question: "الأكل؟", level: "low", tools: [readFood] }, context());
    fetchMock.mockRestore();
    expect(result.model).toBe("deepseek-chat");
    expect(String(result.outcome.response.answer)).toContain("2450");
    expect(bodies[0].tools).toBeDefined();
    // The tool's answer goes back as a tool message tied to its call.
    expect(JSON.stringify(bodies[1].messages)).toContain('"tool_call_id":"t1"');
  });

  it("hands the call what it already read when it cannot finish, and never asks it to talk about the time", async () => {
    // One read succeeds, then the model is unavailable: the answer is built from the figure read.
    steps.answers.push({ parts: [{ functionCall: { name: "money_query", args: {}, id: "c1" } }] });
    const result = await runAnalysis({ question: "الأكل واخد قد إيه؟", level: "medium", tools: [readFood] }, context());
    expect(result.outcome.response).toMatchObject({ ok: false });
    expect(result.outcome.response.read).toEqual([expect.objectContaining({ label: "مصروف الأكل" })]);
    expect(String(result.outcome.response.say)).not.toMatch(/خد وقت أطول من المسموح/);
  });

  it("keeps the last seconds for the answer: a step that starts late has no tools", async () => {
    const realNow = Date.now;
    let clock = realNow();
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    steps.answers.push({ parts: [{ functionCall: { name: "money_query", args: {}, id: "c1" } }] });
    steps.answers.push({ parts: [{ text: '{"say":"صرفت 2450 على الأكل."}' }] });
    const tool: VoiceTool = {
      ...readFood,
      async run(args, ctx) {
        // The read itself takes most of the low level's six seconds.
        clock += 3_000;
        return readFood.run(args, ctx);
      },
    };
    const result = await runAnalysis({ question: "الأكل؟", level: "low", tools: [tool] }, context());
    vi.restoreAllMocks();
    expect((steps.seen.at(-1) as { tools: unknown[] }).tools).toEqual([]);
    expect(result.outcome.response).toMatchObject({ ok: true });
  });

  it("pre-seeds fresh ledger facts into the analyst prompt and excludes stale or draft facts", async () => {
    const ctx = context();
    ctx.ledger.nextBatch();
    ctx.ledger.add({ id: "old", label: "مصروف قديم", value: 111, source: "snapshot", stale: true });
    ctx.ledger.add({ id: "draft", label: "مسودة", value: 222, source: "draft" });
    const fresh = ctx.ledger.add({ id: "cycle", label: "مصروف الدورة", value: 8824.5, source: "snapshot" });
    steps.answers.push({
      parts: [{ text: '{"say":"مصروف الدورة 8824.5 جنيه."}' }],
    });
    const result = await runAnalysis({ question: "صرفي كام؟", level: "medium", tools: [readFood] }, ctx);
    expect(result.outcome.response).toMatchObject({ ok: true });
    const firstTurn = JSON.stringify(steps.seen[0]);
    expect(firstTurn).toContain(`[${fresh.ref}] مصروف الدورة: 8824.5 EGP`);
    expect(firstTurn).not.toContain("مصروف قديم");
    expect(firstTurn).not.toContain("مسودة");
  });

  it("reports auth, billing, and invalid-key 400 failures from admin voice analyst routes", async () => {
    const { analystProviderStep } = await import("./providers");
    const reported: Array<{ slug: string; model: string; kind: string; status?: number }> = [];
    setKeyErrorReporter((info) => reported.push({ slug: info.slug, model: info.model, kind: info.kind, status: info.status }));
    const fetchMock = vi.spyOn(globalThis, "fetch");
    try {
      const cases = [
        { status: 401, body: "unauthorized" },
        { status: 402, body: "payment required" },
        { status: 400, body: "API key not valid" },
        { status: 400, body: "Your credit balance is too low" },
      ];
      for (const c of cases) {
        routes.list = [{ slug: "va-test", protocol: "openai", baseUrl: "https://va.example/v1", apiKey: "k", model: "m1", priority: 0, providerId: 1, suppressReasoning: false }];
        fetchMock.mockResolvedValueOnce(new Response(c.body, { status: c.status }));
        await expect(
          analystProviderStep({
            system: "s",
            turns: [{ role: "user", text: "q" }],
            tools: [],
            level: "low",
            signal: new AbortController().signal,
            maxOutputTokens: 64,
            tier: "pro",
          }),
        ).rejects.toMatchObject({ code: "refused" });
      }
      expect(reported).toEqual([
        { slug: "va-test", model: "m1", kind: "auth", status: 401 },
        { slug: "va-test", model: "m1", kind: "auth", status: 402 },
        { slug: "va-test", model: "m1", kind: "auth", status: 400 },
        { slug: "va-test", model: "m1", kind: "auth", status: 400 },
      ]);
    } finally {
      fetchMock.mockRestore();
      setKeyErrorReporter(() => {});
    }
  });
});
