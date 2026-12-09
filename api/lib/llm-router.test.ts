import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import {
  classifyHttpStatus,
  classifyThrownError,
  circuitSnapshot,
  executeLlmChain,
  hasCacheBreakpoints,
  isCircuitOpen,
  isOpenAiReasoningModel,
  LlmChainError,
  promptCacheKey,
  resetCircuitBreakers,
  setHealthReporter,
  setPromptCacheStore,
  toJsonSchema,
  type LlmRoute,
} from "./llm-router";
import { buildProviderChain, looksLikeReasoningModel } from "./llm-provider-chain";

const route = (over: Partial<LlmRoute> = {}): LlmRoute => ({
  slug: "groq",
  protocol: "openai",
  baseUrl: "https://api.groq.com/openai/v1",
  apiKey: "k",
  model: "m",
  priority: 0,
  ...over,
});

const req = {
  systemPrompt: "s",
  userPrompt: "u",
  maxOutputTokens: 128,
  timeoutMs: 200,
};

/** An OpenAI-compatible HTTP reply, without a network. */
function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const okBody = {
  choices: [{ message: { content: '{"items":[]}' } }],
  usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
};

describe("llm router", () => {
  beforeEach(() => {
    resetCircuitBreakers();
    setHealthReporter(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("classifies the failures that need opposite responses", () => {
    expect(classifyHttpStatus(429)).toBe("rate_limited");
    expect(classifyHttpStatus(401)).toBe("auth");
    expect(classifyHttpStatus(403)).toBe("auth");
    // A provider that does not implement response_format answers 400 to a request that
    // is otherwise fine — retrying it unchanged elsewhere would fail identically.
    expect(classifyHttpStatus(400)).toBe("unsupported_schema");
    expect(classifyHttpStatus(422)).toBe("unsupported_schema");
    expect(classifyHttpStatus(503)).toBe("server");
  });

  it("reads the condition out of prose when there is no status code", () => {
    expect(classifyThrownError(new Error("429 quota exceeded")).kind).toBe("rate_limited");
    expect(classifyThrownError(new Error("Resource_Exhausted")).kind).toBe("rate_limited");
    expect(classifyThrownError(new Error("API key not valid")).kind).toBe("auth");
    expect(classifyThrownError(Object.assign(new Error("x"), { name: "AbortError" })).kind).toBe(
      "timeout",
    );
    expect(classifyThrownError(new Error("model is overloaded")).kind).toBe("server");
    expect(classifyThrownError(new Error("socket hang up")).kind).toBe("network");
  });

  it("moves to the next provider on a rate limit instead of sleeping on the same one", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(429, { error: "rate limited" }))
      .mockResolvedValueOnce(reply(200, okBody));

    const res = await executeLlmChain(
      [route({ slug: "groq", priority: 0 }), route({ slug: "fireworks", priority: 1 })],
      req,
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.route.slug).toBe("fireworks");
    expect(res.attempts.map((a) => `${a.slug}:${a.ok}`)).toEqual(["groq:false", "fireworks:true"]);
    expect(res.totalTokens).toBe(14);
  });

  it("asks the same provider more loosely on each refusal: json_schema, then json_object, then nothing", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(400, { error: "response_format json_schema unsupported" }))
      .mockResolvedValueOnce(reply(400, { error: "response_format unsupported" }))
      .mockResolvedValueOnce(reply(200, okBody));

    const res = await executeLlmChain([route({ slug: "nvidia" })], {
      ...req,
      schema: { type: "object", properties: { a: { type: "string" } } },
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(res.route.slug).toBe("nvidia");
    // The caller has to know structure was not enforced, so it can validate harder.
    expect(res.degradedSchema).toBe(true);

    const formats = fetchMock.mock.calls.map((call) => JSON.parse(String(call[1]?.body)).response_format?.type);
    expect(formats).toEqual(["json_schema", "json_object", undefined]);
  });

  it("stops at json_object when that is what the provider takes", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(400, { error: "json_schema is not supported" }))
      .mockResolvedValueOnce(reply(200, okBody));

    const res = await executeLlmChain([route({ slug: "nvidia" })], { ...req, schema: { type: "object", properties: {} } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)).response_format).toEqual({ type: "json_object" });
    expect(res.degradedSchema).toBe(true);
  });

  it("remembers the structure a route took, so the next request does not pay for the refusal again", async () => {
    const schemaReq = { ...req, schema: { type: "object", properties: {} } };
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(400, { error: "json_schema is not supported" }))
      .mockResolvedValueOnce(reply(200, okBody))
      .mockResolvedValueOnce(reply(200, okBody));
    await executeLlmChain([route({ slug: "nvidia" })], schemaReq);
    const second = await executeLlmChain([route({ slug: "nvidia" })], schemaReq);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)).response_format).toEqual({ type: "json_object" });
    expect(second.degradedSchema).toBe(true);
    // Another model behind the same provider is not affected.
    fetchMock.mockResolvedValueOnce(reply(200, okBody));
    await executeLlmChain([route({ slug: "nvidia", model: "other" })], schemaReq);
    expect(JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body)).response_format.type).toBe("json_schema");

    // Forgotten with the breakers.
    resetCircuitBreakers();
    fetchMock.mockResolvedValueOnce(reply(200, okBody));
    await executeLlmChain([route({ slug: "nvidia" })], schemaReq);
    expect(JSON.parse(String(fetchMock.mock.calls[4]?.[1]?.body)).response_format.type).toBe("json_schema");
  });

  it("asks with the full schema again half an hour after a refusal, since a 400 is not always about the schema", async () => {
    const schemaReq = { ...req, schema: { type: "object", properties: {} } };
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(400, { error: "prompt is too long" }))
      .mockImplementation(async () => reply(200, okBody));
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1_000_000);
    await executeLlmChain([route({ slug: "fireworks" })], schemaReq);
    now.mockReturnValue(1_000_000 + 31 * 60_000);
    await executeLlmChain([route({ slug: "fireworks" })], schemaReq);
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)).response_format.type).toBe("json_schema");
    now.mockRestore();
  });

  it("does not let a schemaless caller's refusal cost a schema caller on the same route its schema", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(400, { error: "'messages' must contain the word 'json' to use 'response_format' of type 'json_object'" }))
      .mockResolvedValueOnce(reply(200, okBody))
      .mockResolvedValueOnce(reply(200, okBody))
      .mockResolvedValueOnce(reply(200, okBody));
    await executeLlmChain([route({ slug: "nvidia" })], req);
    await executeLlmChain([route({ slug: "nvidia" })], req);
    await executeLlmChain([route({ slug: "nvidia" })], { ...req, schema: { type: "object", properties: {} } });
    const formats = fetchMock.mock.calls.map((call) => JSON.parse(String(call[1]?.body)).response_format?.type);
    // The schemaless caller learnt to send nothing; the schema caller still asks for its schema.
    expect(formats).toEqual(["json_object", undefined, undefined, "json_schema"]);
  });

  it("starts DeepSeek at json_object, the only structure its API lists", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(200, okBody));
    const res = await executeLlmChain(
      [route({ slug: "deepseek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" })],
      { ...req, schema: { type: "object", properties: {} } },
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).response_format).toEqual({ type: "json_object" });
    expect(res.degradedSchema).toBe(true);
  });

  it("counts a route that refuses every structure against its health, and opens it after repeated refusals", async () => {
    const events: string[] = [];
    setHealthReporter((slug, status) => events.push(`${slug}:${status}`));
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(reply(400, { error: "bad request" })));
    const schemaReq = { ...req, schema: { type: "object", properties: {} } };

    const err = await executeLlmChain([route({ slug: "strict" })], schemaReq).catch((e) => e as LlmChainError);
    expect(err).toBeInstanceOf(LlmChainError);
    expect((err as LlmChainError).attempts.map((a) => a.failure)).toEqual(["unsupported_schema", "unsupported_schema", "unsupported_schema"]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(events).toEqual(["strict:degraded"]);

    await expect(executeLlmChain([route({ slug: "strict" })], schemaReq)).rejects.toThrow(LlmChainError);
    expect(isCircuitOpen("strict", Date.now(), "m")).toBe(false);
    await expect(executeLlmChain([route({ slug: "strict" })], schemaReq)).rejects.toThrow(LlmChainError);
    expect(isCircuitOpen("strict", Date.now(), "m")).toBe(true);
    expect(events.at(-1)).toBe("strict:down");
    expect(circuitSnapshot().find((c) => c.slug === "strict")?.lastFailure).toBe("unsupported_schema");
  });

  it("still moves on to the next route after the last refusal", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(400, { error: "bad request" }))
      .mockResolvedValueOnce(reply(400, { error: "bad request" }))
      .mockResolvedValueOnce(reply(200, okBody));
    const res = await executeLlmChain([route({ slug: "strict", priority: 0 }), route({ slug: "fireworks", priority: 1 })], req);
    expect(res.route.slug).toBe("fireworks");
    expect(res.degradedSchema).toBe(false);
  });

  it("opens the breaker immediately on a bad key rather than paying for three tries", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(reply(401, { error: "invalid api key" })));

    await expect(executeLlmChain([route({ slug: "groq" })], req)).rejects.toThrow(LlmChainError);

    expect(isCircuitOpen("groq")).toBe(true);
    expect(circuitSnapshot().find((c) => c.slug === "groq")?.lastFailure).toBe("auth");
  });

  it("needs repeated failures before tripping on a merely flaky provider", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(reply(503, { error: "unavailable" })));

    await expect(executeLlmChain([route({ slug: "groq" })], req)).rejects.toThrow();
    expect(isCircuitOpen("groq")).toBe(false);
    await expect(executeLlmChain([route({ slug: "groq" })], req)).rejects.toThrow();
    expect(isCircuitOpen("groq")).toBe(false);
    await expect(executeLlmChain([route({ slug: "groq" })], req)).rejects.toThrow();
    expect(isCircuitOpen("groq")).toBe(true);
  });

  it("tries an open provider last rather than refusing to answer", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(reply(401, {})));
    await expect(executeLlmChain([route({ slug: "groq" })], req)).rejects.toThrow();
    expect(isCircuitOpen("groq")).toBe(true);

    // groq leads on priority but is open; fireworks answers first and groq is never called.
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() => Promise.resolve(reply(200, okBody)));
    fetchMock.mockClear();

    const res = await executeLlmChain(
      [
        route({ slug: "groq", priority: 0 }),
        route({ slug: "fireworks", priority: 5, baseUrl: "https://api.fireworks.ai/inference/v1" }),
      ],
      req,
    );

    expect(res.route.slug).toBe("fireworks");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("fireworks");
  });

  it("reports health transitions so the dashboard stops showing a permanent green dot", async () => {
    const events: string[] = [];
    setHealthReporter((slug, status) => events.push(`${slug}:${status}`));

    vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(reply(401, {})));
    await expect(executeLlmChain([route({ slug: "groq" })], req)).rejects.toThrow();
    expect(events).toContain("groq:down");

    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(200, okBody));
    await executeLlmChain([route({ slug: "groq" })], req);
    expect(events).toContain("groq:healthy");
  });

  it("treats a 200 with no content as a failure worth trying elsewhere", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(200, { choices: [{ message: { content: "  " } }] }))
      .mockResolvedValueOnce(reply(200, okBody));

    const res = await executeLlmChain(
      [route({ slug: "groq", priority: 0 }), route({ slug: "fireworks", priority: 1 })],
      req,
    );
    expect(res.route.slug).toBe("fireworks");
  });

  it("reports every attempt when the whole chain fails", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(reply(500, { error: "boom" })),
    );

    const err = await executeLlmChain(
      [route({ slug: "groq", priority: 0 }), route({ slug: "fireworks", priority: 1 })],
      req,
    ).catch((e) => e as LlmChainError);

    expect(err).toBeInstanceOf(LlmChainError);
    expect((err as LlmChainError).attempts).toHaveLength(2);
    expect((err as LlmChainError).message).toContain("groq(server 500)");
  });

  it("refuses a chain with nothing usable in it, without calling out", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    await expect(executeLlmChain([route({ apiKey: "" })], req)).rejects.toThrow(/No provider/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the output cap on every request, including the Gemini path", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(200, okBody));
    await executeLlmChain([route()], { ...req, maxOutputTokens: 384 });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).max_tokens).toBe(384);
  });

  it("converts a Gemini schema into one a strict JSON Schema validator accepts", () => {
    const converted = toJsonSchema({
      type: "object",
      properties: {
        type: { type: "string", format: "enum", enum: ["expense", "income"] },
        nested: { type: "object", properties: { a: { type: "string" } } },
      },
      required: ["type"],
    });

    const props = converted.properties as Record<string, Record<string, unknown>>;
    expect(props.type.format).toBeUndefined();
    expect(props.type.enum).toEqual(["expense", "income"]);
    expect(converted.additionalProperties).toBe(false);
    expect(props.nested.additionalProperties).toBe(false);
  });
});

describe("provider chain", () => {
  const keys = { gemini: "g", groq: "q", fireworks: "f", nvidia: "n" };

  it("puts the requested provider first whatever its priority", () => {
    const chain = buildProviderChain({
      preferred: "fireworks",
      preferredModel: "chosen-model",
      plan: "pro",
      keys,
    });

    expect(chain[0].slug).toBe("fireworks");
    expect(chain[0].model).toBe("chosen-model");
    expect(chain[0].priority).toBe(0);
    // Everything else is still reachable behind it.
    expect(chain.map((r) => r.slug)).toContain("gemini");
    expect(chain.map((r) => r.slug)).toContain("groq");
  });

  it("gives each provider a model appropriate to that provider", () => {
    const chain = buildProviderChain({
      preferred: "gemini",
      preferredModel: "gemini-3.1-pro",
      plan: "ultra",
      keys,
    });

    for (const r of chain) {
      expect(r.model).toBeTruthy();
      if (r.slug === "groq") expect(r.model).not.toMatch(/^gemini/);
      if (r.slug === "fireworks") expect(r.model).toMatch(/^accounts\/fireworks/);
    }
  });

  it("tries the other Gemini models on the same key before another vendor when one is overloaded", () => {
    const chain = buildProviderChain({ preferred: "gemini", preferredModel: "gemini-3.1-flash-lite", plan: "pro", keys });
    const gemini = chain.filter((r) => r.slug === "gemini").map((r) => r.model);
    expect(gemini[0]).toBe("gemini-3.1-flash-lite");
    expect(gemini.length).toBeGreaterThan(1);
    expect(new Set(gemini).size).toBe(gemini.length);
    const firstOther = chain.findIndex((r) => r.slug !== "gemini");
    expect(chain.slice(0, firstOther).every((r) => r.slug === "gemini" && r.apiKey === "g")).toBe(true);
  });

  it("uses a second Gemini key as its own route — it is an independent quota", () => {
    const chain = buildProviderChain({
      preferred: "gemini",
      preferredModel: "gemini-3.1-flash-lite",
      plan: "free",
      keys: { gemini: "primary", geminiSecondary: "secondary" },
    });

    const secondary = chain.find((r) => r.slug === "gemini-secondary");
    expect(secondary?.apiKey).toBe("secondary");
    // Ahead of a different vendor: same model behaviour, different bucket.
    const groqRank = chain.find((r) => r.slug === "groq")?.priority ?? Infinity;
    expect(secondary!.priority).toBeLessThan(groqRank);
  });

  it("ignores a duplicate second key", () => {
    const chain = buildProviderChain({
      preferred: "gemini",
      preferredModel: "m",
      plan: "free",
      keys: { gemini: "same", geminiSecondary: "same" },
    });
    expect(chain.filter((r) => r.slug === "gemini-secondary")).toHaveLength(0);
  });

  it("tries a third Gemini key after the second, and never one that repeats another", () => {
    const chain = buildProviderChain({
      preferred: "gemini", preferredModel: "gemini-3.5-flash-lite", plan: "pro",
      keys: { gemini: "one", geminiSecondary: "two", geminiTertiary: "three" },
    });
    const extra = chain.filter((r) => r.slug.startsWith("gemini-"));
    expect(extra.map((r) => [r.slug, r.apiKey, r.model])).toEqual([
      ["gemini-secondary", "two", "gemini-3.5-flash-lite"],
      ["gemini-tertiary", "three", "gemini-3.5-flash-lite"],
    ]);
    const repeated = buildProviderChain({ preferred: "gemini", preferredModel: "m", plan: "pro", keys: { gemini: "one", geminiSecondary: "two", geminiTertiary: "two" } });
    expect(repeated.filter((r) => r.slug === "gemini-tertiary")).toHaveLength(0);
  });

  it("orders admin-configured providers by the priority column", () => {
    const chain = buildProviderChain({
      preferred: "gemini",
      preferredModel: "m",
      plan: "pro",
      keys: { gemini: "g" },
      dbRoutes: [
        { slug: "openrouter", protocol: "openai", baseUrl: "u", apiKey: "k", model: "x", priority: 5 },
        { slug: "deepseek", protocol: "openai", baseUrl: "u", apiKey: "k", model: "y", priority: 1 },
      ],
    });

    const slugs = chain.map((r) => r.slug);
    expect(slugs.indexOf("deepseek")).toBeLessThan(slugs.indexOf("openrouter"));
    expect(slugs[0]).toBe("gemini");
  });

  it("drops routes with no key or no model instead of failing on them mid-outage", () => {
    const chain = buildProviderChain({
      preferred: "gemini",
      preferredModel: "m",
      plan: "free",
      keys: { gemini: "g", deepseek: "d" },
    });
    // deepseek has a key but no configured model, so it is not a usable route.
    expect(chain.every((r) => r.apiKey && r.model)).toBe(true);
    expect(chain.map((r) => r.slug)).not.toContain("deepseek");
  });

  it("returns an empty chain rather than a broken one when nothing is configured", () => {
    expect(buildProviderChain({ preferred: "gemini", preferredModel: "m", plan: "free", keys: {} }))
      .toHaveLength(0);
  });

  it("knows the reasoning models by name, so their built-in routes ask for the thinking to be off", () => {
    const reasoning = [
      "gpt-5", "gpt-5-mini", "gpt-5.6", "openai/gpt-5-nano", "gpt-6", "o1", "o3-mini", "o4-mini", "openai/o3",
      "deepseek-flash", "deepseek-v4-flash", "deepseek-v4", "deepseek/deepseek-v4-pro", "accounts/fireworks/models/deepseek-v4-flash",
      "deepseek-ai/deepseek-v4-flash-0731", "deepseek-r1", "deepseek-reasoner", "openai/gpt-oss-20b", "qwq-32b",
    ];
    const plain = ["gpt-4.1", "gpt-4o-mini", "openai/gpt-4o", "llama-3.3-70b-versatile", "deepseek-chat", "gemini-3.5-flash-lite", "claude-haiku-5-5"];
    expect(reasoning.filter((model) => !looksLikeReasoningModel(model))).toEqual([]);
    expect(plain.filter(looksLikeReasoningModel)).toEqual([]);

    const chain = buildProviderChain({
      preferred: "gemini",
      preferredModel: "m",
      plan: "pro",
      keys: { gemini: "g" },
      dbRoutes: [
        { slug: "openai", protocol: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "k", model: "gpt-5-mini", priority: 1 },
        { slug: "deepseek", protocol: "openai", baseUrl: "https://api.deepseek.com", apiKey: "k", model: "deepseek-flash", priority: 2 },
        { slug: "openrouter", protocol: "openai", baseUrl: "https://openrouter.ai/api/v1", apiKey: "k", model: "openai/gpt-4.1", priority: 3 },
      ],
    });
    expect(Object.fromEntries(chain.map((r) => [r.model, Boolean(r.suppressReasoning)]))).toMatchObject({
      "gpt-5-mini": true, "deepseek-flash": true, "openai/gpt-4.1": false,
    });
  });
});

describe("low thinking for a short Gemini reply", () => {
  it("asks a Gemini 3 model for low thinking, and retries without it when refused", async () => {
    const seen: unknown[] = [];
    vi.resetModules();
    vi.doMock("@google/generative-ai", () => ({
      GoogleGenerativeAI: class {
        getGenerativeModel(opts: { generationConfig: Record<string, unknown> }) {
          seen.push(opts.generationConfig.thinkingConfig ?? null);
          return {
            generateContent: async () => {
              if (opts.generationConfig.thinkingConfig) throw new Error("400 thinking_level is not supported");
              return { response: { text: () => '{"items":[]}', usageMetadata: {}, candidates: [{ finishReason: "STOP" }] } };
            },
          };
        }
      },
    }));
    const { executeLlmChain } = await import("./llm-router");
    const result = await executeLlmChain(
      [{ slug: "gemini", protocol: "gemini", baseUrl: "", apiKey: "k", model: "gemini-3.1-flash-lite", priority: 0 }],
      { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 100, lowThinking: true },
    );
    expect(result.text).toBe('{"items":[]}');
    expect(seen).toEqual([{ thinkingLevel: "LOW" }, null]);
    vi.doUnmock("@google/generative-ai");
  });
});

describe("a Gemini prompt held in the context cache", () => {
  const route = { slug: "gemini", protocol: "gemini" as const, baseUrl: "", apiKey: "k", model: "gemini-3.5-flash-lite", priority: 0 };
  const reply = (cached: number) => ({ response: { text: () => '{"e":[]}', usageMetadata: { promptTokenCount: 12_000, candidatesTokenCount: 20, cachedContentTokenCount: cached, totalTokenCount: 12_020 }, candidates: [{ finishReason: "STOP" }] } });

  async function routerWith(behaviour: { cachedFails?: boolean }) {
    const sent: Array<{ cache: string | null; systemInstruction: unknown }> = [];
    vi.resetModules();
    vi.doMock("@google/generative-ai", () => ({
      GoogleGenerativeAI: class {
        getGenerativeModel(opts: { systemInstruction?: unknown }) {
          return { generateContent: async () => { sent.push({ cache: null, systemInstruction: opts.systemInstruction ?? null }); return reply(0); } };
        }
        getGenerativeModelFromCachedContent(cache: { name: string }, opts: { systemInstruction?: unknown }) {
          return {
            generateContent: async () => {
              sent.push({ cache: cache.name, systemInstruction: opts.systemInstruction ?? null });
              if (behaviour.cachedFails) throw Object.assign(new Error("[403 Forbidden] CachedContent not found (or permission denied)"), { status: 403 });
              return reply(11_000);
            },
          };
        }
      },
    }));
    const router = await import("./llm-router");
    const forget = vi.fn(async () => {});
    const nameFor = vi.fn(async () => "cachedContents/abc");
    router.setPromptCacheStore({ nameFor, forget });
    return { router, sent, nameFor, forget };
  }

  it("names the cache instead of sending the instructions, and reports the cached tokens", async () => {
    const { router, sent, nameFor } = await routerWith({});
    const result = await router.executeLlmChain([route], { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 100, promptCache: { minPerHour: 10 } });
    expect(nameFor).toHaveBeenCalledWith({ apiKey: "k", model: "gemini-3.5-flash-lite", systemPrompt: "s", minPerHour: 10 });
    expect(sent).toEqual([{ cache: "cachedContents/abc", systemInstruction: null }]);
    expect(result.cachedTokens).toBe(11_000);
    vi.doUnmock("@google/generative-ai");
  });

  it("sends the instructions itself when Gemini no longer knows the cache, and forgets it", async () => {
    const { router, sent, forget } = await routerWith({ cachedFails: true });
    const result = await router.executeLlmChain([route], { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 100, promptCache: { minPerHour: 10 } });
    expect(result.text).toBe('{"e":[]}');
    expect(sent).toEqual([{ cache: "cachedContents/abc", systemInstruction: null }, { cache: null, systemInstruction: "s" }]);
    expect(forget).toHaveBeenCalledWith({ apiKey: "k", model: "gemini-3.5-flash-lite", systemPrompt: "s" });
    vi.doUnmock("@google/generative-ai");
  });

  it("asks for no cache when the request does not want one", async () => {
    const { router, sent, nameFor } = await routerWith({});
    await router.executeLlmChain([route], { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 100 });
    expect(nameFor).not.toHaveBeenCalled();
    expect(sent).toEqual([{ cache: null, systemInstruction: "s" }]);
    vi.doUnmock("@google/generative-ai");
  });
});

describe("prompt caching on OpenAI-compatible hosts", () => {
  const busyStore = (busy: boolean) => ({ busy: vi.fn(async () => busy), nameFor: vi.fn(async () => null), forget: vi.fn(async () => {}) });
  const openai = (model: string) => route({ slug: "openai", baseUrl: "https://api.openai.com/v1", model });
  const sentBody = (mock: ReturnType<typeof vi.spyOn>, call = 0) => JSON.parse(String((mock.mock.calls[call]?.[1] as RequestInit).body));
  const cachedReq = { ...req, promptCache: { minPerHour: 10 } };

  beforeEach(() => {
    resetCircuitBreakers();
    setHealthReporter(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    setPromptCacheStore(null);
  });

  it("gives an older OpenAI model a stable cache key and nothing else", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(200, okBody));
    await executeLlmChain([openai("gpt-5.4-mini")], cachedReq);
    const body = sentBody(fetchMock);
    expect(body.prompt_cache_key).toBe(promptCacheKey("s"));
    expect(body.prompt_cache_options).toBeUndefined();
    expect(body.messages[0]).toEqual({ role: "system", content: "s" });
  });

  it("puts GPT-5.6's breakpoint after the instructions only when the prompt is busy", async () => {
    setPromptCacheStore(busyStore(true));
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(200, {
      ...okBody, usage: { prompt_tokens: 11_010, completion_tokens: 4, total_tokens: 11_014, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 11_000 } },
    }));
    const res = await executeLlmChain([openai("gpt-5.6-mini")], cachedReq);
    const body = sentBody(fetchMock);
    expect(body.prompt_cache_options).toEqual({ mode: "explicit" });
    expect(body.messages[0]).toEqual({ role: "system", content: [{ type: "text", text: "s", prompt_cache_breakpoint: { mode: "explicit" } }] });
    expect(res.attempts[0]).toMatchObject({ cacheWriteTokens: 11_000 });
  });

  it("writes nothing on GPT-5.6 while the prompt is quiet", async () => {
    setPromptCacheStore(busyStore(false));
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(200, okBody));
    await executeLlmChain([openai("gpt-6")], cachedReq);
    const body = sentBody(fetchMock);
    expect(body.prompt_cache_options).toEqual({ mode: "explicit" });
    expect(body.messages[0]).toEqual({ role: "system", content: "s" });
  });

  it("asks again without the cache fields when the model refuses them", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(400, { error: { message: "Unrecognized request argument supplied: prompt_cache_key" } }))
      .mockResolvedValueOnce(reply(200, okBody));
    const res = await executeLlmChain([openai("gpt-4.1")], cachedReq);
    expect(res.text).toBe('{"items":[]}');
    expect(sentBody(fetchMock, 1).prompt_cache_key).toBeUndefined();
  });

  it("sends no cache fields to another host, and reads DeepSeek's own count of cached tokens", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(200, {
      ...okBody, usage: { prompt_tokens: 11_010, completion_tokens: 4, total_tokens: 11_014, prompt_cache_hit_tokens: 10_944, prompt_cache_miss_tokens: 66 },
    }));
    const res = await executeLlmChain([route({ slug: "deepseek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" })], cachedReq);
    const body = sentBody(fetchMock);
    expect(body.prompt_cache_key).toBeUndefined();
    expect(body.prompt_cache_options).toBeUndefined();
    expect(res.cachedTokens).toBe(10_944);
  });

  it("knows which OpenAI models take explicit breakpoints", () => {
    expect(["gpt-5.6", "gpt-5.6-mini", "gpt-5.10", "gpt-6", "gpt-6.2-sol"].every(hasCacheBreakpoints)).toBe(true);
    expect(["gpt-5.5", "gpt-5", "gpt-4.1-mini", "o4-mini", "deepseek-chat"].some(hasCacheBreakpoints)).toBe(false);
  });
});

describe("a short structured call on any OpenAI-compatible host", () => {
  const bodies = (mock: { mock: { calls: unknown[][] } }) =>
    mock.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>);
  const short = { ...req, lowThinking: true as const, schema: { type: "object", properties: { a: { type: "string" } } } };
  const openai = (model: string, over: Partial<LlmRoute> = {}) => route({ slug: "openai", baseUrl: "https://api.openai.com/v1", model, ...over });
  const openrouter = (model: string) => route({ slug: "openrouter", baseUrl: "https://openrouter.ai/api/v1", model });

  beforeEach(() => {
    resetCircuitBreakers();
    setHealthReporter(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    setPromptCacheStore(null);
  });

  it("knows OpenAI's reasoning models", () => {
    expect(["gpt-5", "gpt-5-mini", "gpt-5.6", "openai/gpt-5-nano", "gpt-6", "o1", "o3-mini", "o4-mini", "openai/o3"].every(isOpenAiReasoningModel)).toBe(true);
    expect(["gpt-4.1", "gpt-4o-mini", "openai/gpt-4o", "omni-moderation-latest", "deepseek-chat"].some(isOpenAiReasoningModel)).toBe(false);
  });

  it("asks an OpenAI reasoning model for little reasoning, with room for it and in the fields it accepts", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply(200, okBody));
    await executeLlmChain([openai("gpt-5-mini", { suppressReasoning: true })], short);
    const [body] = bodies(fetchMock);
    expect(body).toMatchObject({ max_completion_tokens: 128 + 700, reasoning_effort: "low" });
    expect(body.max_tokens).toBeUndefined();
    expect(body.temperature).toBeUndefined();
    expect(body.chat_template_kwargs).toBeUndefined();
    expect(body.response_format).toMatchObject({ type: "json_schema" });
  });

  it("asks for low reasoning when the admin marked the model, and leaves the effort alone otherwise", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply(200, okBody));
    await executeLlmChain([openai("o4-mini", { suppressReasoning: true })], req);
    await executeLlmChain([openai("o3")], req);
    const [marked, unmarked] = bodies(fetchMock);
    expect(marked).toMatchObject({ max_completion_tokens: 128 + 700, reasoning_effort: "low" });
    expect(unmarked).toMatchObject({ max_completion_tokens: 128 });
    expect(unmarked.reasoning_effort).toBeUndefined();
    expect(unmarked.temperature).toBeUndefined();
  });

  it("asks once more without reasoning_effort when OpenAI refuses it", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(400, { error: { message: "Unsupported parameter: 'reasoning_effort' is not supported with this model." } }))
      .mockResolvedValueOnce(reply(200, okBody));
    const res = await executeLlmChain([openai("o1-mini")], short);
    expect(res.text).toBe('{"items":[]}');
    const [first, second] = bodies(fetchMock);
    expect(first.reasoning_effort).toBe("low");
    expect(second.reasoning_effort).toBeUndefined();
    // Same structure: the refusal was about the effort, not the schema.
    expect(second.response_format).toMatchObject({ type: "json_schema" });
    expect(second.max_completion_tokens).toBe(128 + 700);
    expect(res.degradedSchema).toBe(false);
  });

  it("keeps today's shape for gpt-4.x on OpenAI", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply(200, okBody));
    await executeLlmChain([openai("gpt-4.1-mini", { suppressReasoning: true })], short);
    const [body] = bodies(fetchMock);
    expect(body).toMatchObject({ max_tokens: 128, temperature: 0.1 });
    expect(body.max_completion_tokens).toBeUndefined();
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.chat_template_kwargs).toBeUndefined();
  });

  it("turns DeepSeek's thinking off for a short call even when the admin did not mark the model", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply(200, okBody));
    await executeLlmChain([route({ slug: "deepseek", baseUrl: "https://api.deepseek.com", model: "deepseek-chat" })], short);
    expect(bodies(fetchMock)[0]).toMatchObject({ thinking: { type: "disabled" } });
  });

  it("turns thinking off through OpenRouter's own switch, never the vLLM one", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply(200, okBody));
    await executeLlmChain([openrouter("qwen/qwen3-32b")], short);
    const [body] = bodies(fetchMock);
    expect(body.reasoning).toEqual({ effort: "none" });
    expect(body.chat_template_kwargs).toBeUndefined();
  });

  it("asks an OpenRouter model whose reasoning is mandatory for the least of it, kept out of the reply", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(400, { error: { message: "Reasoning is mandatory for this endpoint and cannot be disabled." } }))
      .mockResolvedValueOnce(reply(200, okBody));
    const res = await executeLlmChain([openrouter("openai/gpt-5-mini")], short);
    expect(res.text).toBe('{"items":[]}');
    const [, second] = bodies(fetchMock);
    expect(second.reasoning).toEqual({ effort: "low", exclude: true });
    expect(second.max_tokens).toBe(128 + 700);
    expect(second.response_format).toMatchObject({ type: "json_schema" });
  });

  it("sends nothing about thinking to an unknown host unless the admin marked the model", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply(200, okBody));
    await executeLlmChain([route({ slug: "nvidia", baseUrl: "https://integrate.api.nvidia.com/v1" })], short);
    await executeLlmChain([route({ slug: "groq", model: "llama-3.3-70b-versatile" })], short);
    await executeLlmChain([route({ slug: "groq", model: "openai/gpt-oss-20b" })], short);
    const [nvidia, llama, gptOss] = bodies(fetchMock);
    for (const body of [nvidia, llama]) {
      expect(body.chat_template_kwargs).toBeUndefined();
      expect(body.reasoning_effort).toBeUndefined();
      expect(body.reasoning_format).toBeUndefined();
      expect(body.thinking).toBeUndefined();
    }
    // gpt-oss on Groq reasons whatever it is asked, so a short call gets Groq's own switches for it.
    expect(gptOss).toMatchObject({ reasoning_effort: "low", include_reasoning: false, max_tokens: 128 + 700 });
  });

  it("sends Claude behind OpenRouter no temperature, and marks its busy instructions for the cache", async () => {
    setPromptCacheStore({ busy: vi.fn(async () => true), nameFor: vi.fn(async () => null), forget: vi.fn(async () => {}) });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply(200, okBody));
    await executeLlmChain([openrouter("anthropic/claude-haiku-5.5")], { ...short, promptCache: { minPerHour: 10 } });
    await executeLlmChain([openrouter("anthropic/claude-haiku-5.5")], short);
    const [cached, plain] = bodies(fetchMock);
    expect(cached.temperature).toBeUndefined();
    expect(cached.messages).toEqual([
      { role: "system", content: [{ type: "text", text: "s", cache_control: { type: "ephemeral" } }] },
      { role: "user", content: "u" },
    ]);
    expect(plain.temperature).toBeUndefined();
    expect((plain.messages as unknown[])[0]).toEqual({ role: "system", content: "s" });
  });

  it("leaves a quiet prompt unmarked on Claude behind OpenRouter, and keeps the temperature for other models there", async () => {
    setPromptCacheStore({ busy: vi.fn(async () => false), nameFor: vi.fn(async () => null), forget: vi.fn(async () => {}) });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply(200, okBody));
    await executeLlmChain([openrouter("anthropic/claude-haiku-5.5")], { ...short, promptCache: { minPerHour: 10 } });
    await executeLlmChain([openrouter("qwen/qwen3-32b")], short);
    const [quiet, other] = bodies(fetchMock);
    expect((quiet.messages as unknown[])[0]).toEqual({ role: "system", content: "s" });
    expect(other.temperature).toBe(0.1);
  });

  it("reports the thinking part of the output apart, while the output still includes it", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(200, {
      ...okBody,
      usage: { prompt_tokens: 10, completion_tokens: 304, total_tokens: 314, completion_tokens_details: { reasoning_tokens: 300 } },
    }));
    const res = await executeLlmChain([openai("gpt-5-mini")], short);
    expect(res.completionTokens).toBe(304);
    expect(res.attempts[0]).toMatchObject({ completionTokens: 304, reasoningTokens: 300 });
  });
});

describe("thinking tokens from Gemini", () => {
  it("reports Gemini's thoughts as the thinking part of the output", async () => {
    vi.resetModules();
    vi.doMock("@google/generative-ai", () => ({
      GoogleGenerativeAI: class {
        getGenerativeModel() {
          return {
            generateContent: async () => ({
              response: {
                text: () => '{"items":[]}',
                usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 80, totalTokenCount: 200 },
                candidates: [{ finishReason: "STOP" }],
              },
            }),
          };
        }
      },
    }));
    const { executeLlmChain } = await import("./llm-router");
    const result = await executeLlmChain(
      [{ slug: "gemini", protocol: "gemini", baseUrl: "", apiKey: "k", model: "gemini-3.5-flash-lite", priority: 0 }],
      { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 300 },
    );
    expect(result.completionTokens).toBe(100);
    expect(result.attempts[0]).toMatchObject({ completionTokens: 100, reasoningTokens: 80 });
    vi.doUnmock("@google/generative-ai");
  });
});
