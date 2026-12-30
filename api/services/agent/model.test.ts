import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async () => [{ address: "1.1.1.1", family: 4 }]),
}));

const routes: Array<Record<string, unknown>> = [];
vi.mock("../../lib/ai-gateway", () => ({ resolveAdminRoutes: vi.fn(async () => ({ preferred: null, routes })) }));
vi.mock("../../lib/settings-cache", () => ({ getSystemSettings: vi.fn(async () => ({})) }));
vi.mock("../voice/analyst/gemini", () => ({ analystKeys: vi.fn(async () => []) }));
vi.mock("../../lib/ai-pricing", () => ({ aiCallCost: vi.fn(async () => ({ usd: 0.001, egp: 0.05, priced: true, rateSource: "published" })) }));

import { setKeyErrorReporter } from "../../lib/llm-router";
import { agentModelStep, AgentModelError, THINKING_ALLOWANCE } from "./model";
import type { AgentStepInput } from "./types";

function sse(lines: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      // Split across chunk boundaries on purpose: a line may arrive in two pieces.
      for (const line of lines) {
        const text = `${line}\n\n`;
        controller.enqueue(encoder.encode(text.slice(0, 5)));
        controller.enqueue(encoder.encode(text.slice(5)));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function input(overrides: Partial<AgentStepInput> = {}): AgentStepInput & { texts: string[] } {
  const texts: string[] = [];
  return {
    system: "sys",
    context: "ctx",
    items: [{ role: "user", text: "صرفت كام؟" }],
    tools: [{ name: "money_query", description: "read", parameters: { type: "object", properties: {} } }],
    maxOutputTokens: 300,
    signal: new AbortController().signal,
    tier: "pro",
    cacheKey: "ss-local-7-chat",
    onText: (delta) => texts.push(delta),
    texts,
    ...overrides,
  };
}

const fetchMock = vi.fn();
beforeEach(() => {
  routes.length = 0;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("agentModelStep", () => {
  it("streams an OpenAI-shaped answer, joins tool-call pieces and reads cached tokens", async () => {
    routes.push({ slug: "openai", protocol: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "k", model: "gpt-x", priority: 1, providerId: 3, suppressReasoning: false });
    fetchMock.mockResolvedValueOnce(
      sse([
        'data: {"choices":[{"delta":{"content":"ثواني "}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"money_","arguments":"{\\"metric\\":"}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"query","arguments":"\\"total\\"}"}}]},"finish_reason":"tool_calls"}]}',
        'data: {"choices":[],"usage":{"prompt_tokens":1200,"completion_tokens":30,"prompt_tokens_details":{"cached_tokens":1024}}}',
        "data: [DONE]",
      ]),
    );
    const request = input();
    const answer = await agentModelStep(request);
    expect(request.texts.join("")).toBe("ثواني ");
    expect(answer.calls).toEqual([{ id: "call_1", name: "money_query", args: { metric: "total" } }]);
    expect(answer).toMatchObject({ promptTokens: 1200, cachedTokens: 1024, outputTokens: 30, providerId: 3 });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.prompt_cache_key).toBe("ss-local-7-chat");
    expect(body.stream).toBe(true);
  });

  it("streams Anthropic text and tool use, caching the tools and the system text", async () => {
    routes.push({ slug: "anthropic", protocol: "anthropic", baseUrl: "https://api.anthropic.com/v1", apiKey: "k", model: "claude-haiku-5-5", priority: 1, providerId: 4, suppressReasoning: false });
    fetchMock.mockResolvedValueOnce(
      sse([
        'data: {"type":"message_start","message":{"usage":{"input_tokens":200,"cache_read_input_tokens":1800,"cache_creation_input_tokens":0,"output_tokens":1}}}',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"صرفت "}}',
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu_1","name":"money_query"}}',
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"metric\\":\\"tot"}}',
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"al\\"}"}}',
        'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":42}}',
      ]),
    );
    const answer = await agentModelStep(input());
    expect(answer.calls).toEqual([{ id: "tu_1", name: "money_query", args: { metric: "total" } }]);
    expect(answer).toMatchObject({ promptTokens: 2000, cachedTokens: 1800, outputTokens: 42 });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.tools[body.tools.length - 1].cache_control).toEqual({ type: "ephemeral" });
    expect(body.system[0].cache_control).toEqual({ type: "ephemeral" });
  });

  it("streams Gemini and keeps its parts (thought signatures) for the next step", async () => {
    routes.push({ slug: "gemini", protocol: "gemini", baseUrl: "", apiKey: "k", model: "gemini-3.5-flash-lite", priority: 1, providerId: 5, suppressReasoning: false });
    fetchMock.mockResolvedValueOnce(
      sse([
        'data: {"candidates":[{"content":{"parts":[{"text":"صرفت "}]}}]}',
        'data: {"candidates":[{"content":{"parts":[{"text":"كتير","thoughtSignature":"sig1"}]}}]}',
        'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"money_query","args":{"metric":"total"}},"thoughtSignature":"sig2"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":900,"candidatesTokenCount":20,"cachedContentTokenCount":700}}',
      ]),
    );
    const request = input();
    const answer = await agentModelStep(request);
    expect(request.texts.join("")).toBe("صرفت كتير");
    expect(answer.calls[0]).toMatchObject({ name: "money_query", args: { metric: "total" } });
    expect(answer.raw).toEqual([
      { text: "صرفت كتير", thoughtSignature: "sig1" },
      { functionCall: { name: "money_query", args: { metric: "total" } }, thoughtSignature: "sig2" },
    ]);
    expect(answer).toMatchObject({ promptTokens: 900, cachedTokens: 700 });
    // Thinking has its own room above the plan's reply cap, so a reply that thought is never left empty or cut.
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.generationConfig.maxOutputTokens).toBe(300 + THINKING_ALLOWANCE);
  });

  it("moves to the next route when one fails before answering, never after words were sent", async () => {
    routes.push({ slug: "a", protocol: "openai", baseUrl: "https://a.example/v1", apiKey: "k", model: "m1", priority: 1, providerId: 1, suppressReasoning: false });
    routes.push({ slug: "b", protocol: "openai", baseUrl: "https://b.example/v1", apiKey: "k", model: "m2", priority: 2, providerId: 2, suppressReasoning: false });
    fetchMock.mockResolvedValueOnce(new Response("quota", { status: 429 }));
    fetchMock.mockResolvedValueOnce(sse(['data: {"choices":[{"delta":{"content":"تمام"}}]}', "data: [DONE]"]));
    const answer = await agentModelStep(input());
    expect(answer).toMatchObject({ provider: "b", text: "تمام" });

    fetchMock.mockReset();
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"نص"}}]}\n\n'));
        // The connection drops after the first words were read.
        setTimeout(() => controller.error(new Error("socket hang up")), 5);
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(broken, { status: 200 }));
    await expect(agentModelStep(input())).rejects.toMatchObject({ streamed: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says so when no route exists", async () => {
    await expect(agentModelStep(input())).rejects.toBeInstanceOf(AgentModelError);
  });

  it("propagates priced: false when aiCallCost finds no price for the model", async () => {
    const { aiCallCost } = await import("../../lib/ai-pricing");
    vi.mocked(aiCallCost).mockResolvedValueOnce({ usd: 0, egp: 0, priced: false, rateSource: null });
    routes.push({ slug: "custom", protocol: "openai", baseUrl: "https://custom.example/v1", apiKey: "k", model: "unpriced-m", priority: 1, providerId: 9, suppressReasoning: false });
    fetchMock.mockResolvedValueOnce(
      sse([
        'data: {"choices":[{"delta":{"content":"تمام"}}]}',
        'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20}}',
        "data: [DONE]",
      ]),
    );
    const answer = await agentModelStep(input());
    expect(answer).toMatchObject({ costUsd: 0, priced: false, provider: "custom", model: "unpriced-m" });
  });

  it("reports auth, billing, and invalid-key 400 errors through the shared key error reporter", async () => {
    const reported: Array<{ slug: string; model: string; kind: string; status?: number }> = [];
    setKeyErrorReporter((info) => reported.push({ slug: info.slug, model: info.model, kind: info.kind, status: info.status }));
    try {
      const cases = [
        { status: 401, body: "invalid api key", expectedCode: "refused" },
        { status: 402, body: "payment required", expectedCode: "refused" },
        { status: 400, body: "API key not valid", expectedCode: "refused" },
        { status: 400, body: "Your credit balance is too low", expectedCode: "refused" },
      ];
      for (const c of cases) {
        routes.length = 0;
        routes.push({ slug: "p", protocol: "openai", baseUrl: "https://p.example/v1", apiKey: "k", model: "m", priority: 1, providerId: 1, suppressReasoning: false });
        fetchMock.mockResolvedValueOnce(new Response(c.body, { status: c.status }));
        await expect(agentModelStep(input())).rejects.toMatchObject({ code: c.expectedCode });
      }
      expect(reported).toEqual([
        { slug: "p", model: "m", kind: "auth", status: 401 },
        { slug: "p", model: "m", kind: "auth", status: 402 },
        { slug: "p", model: "m", kind: "auth", status: 400 },
        { slug: "p", model: "m", kind: "auth", status: 400 },
      ]);
    } finally {
      setKeyErrorReporter(() => {});
    }
  });
});
