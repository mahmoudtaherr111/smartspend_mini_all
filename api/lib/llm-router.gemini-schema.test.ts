import { afterEach, describe, expect, it, vi } from "vitest";
import { CAPTURE_MODEL_REPLY_SCHEMA } from "./capture/model-contract";
import { executeLlmChain, resetCircuitBreakers, toGeminiSchema, type StructuredSchema } from "./llm-router";

const keysDeep = (node: unknown, found = new Set<string>()): Set<string> => {
  if (Array.isArray(node)) node.forEach((item) => keysDeep(item, found));
  else if (node && typeof node === "object") for (const [key, value] of Object.entries(node)) { found.add(key); keysDeep(value, found); }
  return found;
};

describe("a call Gemini refuses", () => {
  afterEach(() => { vi.unstubAllGlobals(); resetCircuitBreakers(); });
  it.each([401, 503])("keeps the HTTP status %i on the attempt, so the caller knows it was not billed", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: status, message: "synthetic" } }), { status, headers: { "content-type": "application/json" } })));
    const call = executeLlmChain([{ slug: "gemini", protocol: "gemini", baseUrl: "", apiKey: "synthetic", model: "gemini-3.5-flash-lite", priority: 0 }],
      { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 10 });
    await expect(call).rejects.toMatchObject({ attempts: [{ ok: false, status }] });
  });
});

describe("toGeminiSchema", () => {
  it("turns Zod JSON Schema into Gemini's subset instead of letting the chain drop the schema", () => {
    const out = toGeminiSchema(CAPTURE_MODEL_REPLY_SCHEMA as StructuredSchema);
    const keys = keysDeep(out);
    for (const banned of ["$schema", "additionalProperties", "anyOf", "minLength", "maxLength", "pattern"]) expect(keys.has(banned)).toBe(false);
    const props = out.properties as Record<string, Record<string, unknown>>;
    expect(props.direction).toEqual({ type: "string", enum: ["in", "out"], nullable: true });
    // A number label ("N1"): Gemini gets a nullable string; the label's pattern is checked after the reply.
    expect(props.amount).toEqual({ type: "string", nullable: true });
    expect(out.propertyOrdering).toEqual(Object.keys(props));
    expect(out.required).toEqual((CAPTURE_MODEL_REPLY_SCHEMA as { required: string[] }).required);
  });

  it("handles type arrays and const", () => {
    const out = toGeminiSchema({ $schema: "x", type: "object", properties: { a: { type: ["number", "null"] }, b: { const: "v" } } } as unknown as StructuredSchema);
    expect(out.properties).toEqual({ a: { type: "number", nullable: true }, b: { enum: ["v"] } });
  });

  it("leaves hand-written Gemini schemas exactly as they are", () => {
    const schema = { type: "object", properties: { x: { type: "string", nullable: true } }, required: ["x"] } as StructuredSchema;
    expect(toGeminiSchema(schema)).toBe(schema);
  });
});
