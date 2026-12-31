/**
 * One step of the agent on whichever model answers first, streamed: the admin's routes for the `chat` purpose and the
 * user's plan, in the console's order (Anthropic's messages, OpenAI-shaped chat completions for OpenAI, DeepSeek,
 * Fireworks, Groq, OpenRouter…, or Google's REST API), then the older chatbot settings, then Google's Gemini with the
 * server's keys. A route that fails before it has sent any text gives way to the next; one that fails after words
 * reached the user cannot be taken back and fails the step.
 *
 * Prompt caching on every provider (feedback: never Gemini-only): the stable prefix (instructions, tool declarations)
 * comes first and the user's context next. Claude gets `cache_control` breakpoints after the tools, the system text and
 * the user context; OpenAI gets `prompt_cache_key`; Gemini and DeepSeek cache a repeated prefix on their own. Each
 * provider's cached-token count is read back and priced (api/lib/ai-pricing.ts).
 */
import { aiCallCost } from "../../lib/ai-pricing";
import { resolveAdminRoutes, type AdminRoute } from "../../lib/ai-gateway";
import { classifyHttpStatus, reportProviderKeyError } from "../../lib/llm-router";
import { geminiFallbackChain, mapModelName } from "../../lib/model-mapper";
import { getSystemSettings } from "../../lib/settings-cache";
import { assertSafePublicHttpsUrl } from "../../lib/ssrf-guard";
import { analystKeys } from "../voice/analyst/gemini";
import type { ToolDeclaration } from "../voice/engine/types";
import type { AgentFailedAttempt, AgentStepAnswer, AgentStepInput, AgentToolCall, AgentTurnItem } from "./types";

export class AgentModelError extends Error {
  constructor(
    readonly code: "quota" | "overloaded" | "refused" | "bad_request" | "timeout" | "network" | "no_route",
    message: string,
    /** Words already reached the user: the step cannot move to another route. */
    readonly streamed = false,
    readonly httpStatus = 0,
    readonly attempts: AgentFailedAttempt[] = [],
  ) {
    super(message);
  }
}

/**
 * The chat's and WhatsApp's model when the console names none (decision 0081): Gemini 3.5 Flash Lite on every plan,
 * on the server's free keys. 3.1 Flash Lite (decision 0080) chose the right tool, but in whole conversations it
 * mistook which month a figure belonged to, compared a day's food with all spending, and repeated itself. The chain
 * falls back to 3.1 Flash Lite when 3.5 is busy, then to 3.8 Flash.
 */
export const AGENT_DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

/** How long one route may take to start answering before the next one is asked. */
const FIRST_BYTE_MS = 12_000;
/**
 * Room for a model's thinking on top of the reply cap. Gemini (and OpenAI-shaped reasoning models) count thinking
 * in the same output limit as the reply: with the plan's cap alone (600 on Pro, 350 on Free) a reply that thought a
 * little ended empty or cut mid-sentence (`MAX_TOKENS`, three times in fifty chat turns on 2026-12-17). The plan's
 * cap stays the cap of what the user reads.
 */
export const THINKING_ALLOWANCE = 1_024;
/** How long a whole step may stream. */
const STEP_MS = 45_000;

interface Route {
  slug: string;
  providerId: number | null;
  protocol: "openai" | "anthropic" | "gemini";
  baseUrl: string;
  apiKey: string;
  model: string;
  suppressReasoning: boolean;
}

const GEMINI_REST = "https://generativelanguage.googleapis.com/v1beta/models";

function failure(status: number, body: string): AgentModelError {
  if (status === 429 || /quota|rate.?limit|RESOURCE_EXHAUSTED/i.test(body)) return new AgentModelError("quota", `http_${status}`, false, status);
  if (status >= 500) return new AgentModelError("overloaded", `http_${status}`, false, status);
  if (status === 401 || status === 402 || status === 403 || classifyHttpStatus(status, body) === "auth") {
    return new AgentModelError("refused", `http_${status}`, false, status);
  }
  return new AgentModelError("bad_request", `http_${status}`, false, status);
}

/** Reads a server-sent-events body, handing each `data:` payload (with the `event:` before it) to `onData`. */
async function readSse(
  body: ReadableStream<Uint8Array>,
  onData: (data: string, event: string | undefined) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event: string | undefined;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (!line) {
        event = undefined;
        continue;
      }
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) onData(line.slice(5).trimStart(), event);
    }
  }
  const tail = buffer.trim();
  if (tail.startsWith("data:")) onData(tail.slice(5).trimStart(), event);
}

async function open(
  route: Pick<Route, "slug" | "model">,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<Response> {
  try {
    await assertSafePublicHttpsUrl(url);
  } catch (error) {
    throw new AgentModelError("network", error instanceof Error ? error.message : "unsafe_url");
  }
  // The first-byte limit stops a route that never starts answering; once headers arrive, only the step limit and
  // the turn's own signal can stop the stream.
  const attempt = new AbortController();
  let firstByteExpired = false;
  const firstByte = setTimeout(() => {
    firstByteExpired = true;
    attempt.abort();
  }, FIRST_BYTE_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", ...headers },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(STEP_MS), attempt.signal]),
    });
  } catch (error) {
    if (signal.aborted) throw new AgentModelError("timeout", "turn_aborted");
    if (firstByteExpired) throw new AgentModelError("overloaded", "first_byte_timeout");
    throw new AgentModelError("network", error instanceof Error ? error.name : "network");
  } finally {
    clearTimeout(firstByte);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    reportProviderKeyError({ slug: route.slug, model: route.model, status: res.status, message: text.slice(0, 300) });
    throw failure(res.status, text);
  }
  if (!res.body) throw new AgentModelError("network", "empty_body");
  return res;
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw || "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ─── OpenAI-shaped chat completions ───────────────────────────────────────────────────────────────────────────────

function openAiMessages(input: AgentStepInput): Array<Record<string, unknown>> {
  const messages: Array<Record<string, unknown>> = [
    { role: "system", content: input.system },
    { role: "system", content: input.context },
  ];
  for (const item of input.items) {
    if (item.role === "user") messages.push({ role: "user", content: item.text });
    else if (item.role === "model")
      messages.push({
        role: "assistant",
        content: item.text || null,
        ...(item.calls.length
          ? { tool_calls: item.calls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } })) }
          : {}),
      });
    else for (const result of item.results) messages.push({ role: "tool", tool_call_id: result.id, content: JSON.stringify(result.response) });
  }
  return messages;
}

function isOpenAi(route: Route): boolean {
  return route.slug === "openai" || /api\.openai\.com/.test(route.baseUrl);
}

async function openAiStep(route: Route, input: AgentStepInput): Promise<Omit<AgentStepAnswer, "costUsd" | "latencyMs">> {
  const res = await open(
    route,
    `${route.baseUrl.replace(/\/$/, "")}/chat/completions`,
    { authorization: `Bearer ${route.apiKey}` },
    {
      model: route.model,
      messages: openAiMessages(input),
      stream: true,
      stream_options: { include_usage: true },
      ...(input.tools.length
        ? { tools: input.tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } })), tool_choice: "auto" }
        : {}),
      max_tokens: input.maxOutputTokens + (route.suppressReasoning ? THINKING_ALLOWANCE : 0),
      ...(route.suppressReasoning ? { reasoning_effort: "low" } : { temperature: 0.3 }),
      ...(isOpenAi(route) ? { prompt_cache_key: input.cacheKey } : {}),
    },
    input.signal,
  );
  let text = "";
  let finishReason: string | undefined;
  const calls = new Map<number, { id: string; name: string; args: string }>();
  let usage: { prompt_tokens?: number; completion_tokens?: number; prompt_cache_hit_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } = {};
  await readSse(res.body!, (data) => {
    if (data === "[DONE]") return;
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    if (chunk.usage) usage = chunk.usage as typeof usage;
    const choice = (chunk.choices as Array<Record<string, unknown>> | undefined)?.[0];
    if (!choice) return;
    if (typeof choice.finish_reason === "string") finishReason = choice.finish_reason;
    const delta = (choice.delta ?? {}) as { content?: string | null; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> };
    if (delta.content) {
      text += delta.content;
      input.onText?.(delta.content);
    }
    for (const call of delta.tool_calls ?? []) {
      const index = call.index ?? 0;
      const entry = calls.get(index) ?? { id: "", name: "", args: "" };
      if (call.id) entry.id = call.id;
      if (call.function?.name) entry.name += call.function.name;
      if (call.function?.arguments) entry.args += call.function.arguments;
      calls.set(index, entry);
    }
  });
  const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? 0;
  return {
    provider: route.slug,
    providerId: route.providerId,
    model: route.model,
    text,
    calls: [...calls.values()].filter((call) => call.name).map((call, index): AgentToolCall => ({ id: call.id || `call_${index}`, name: call.name, args: parseArgs(call.args) })),
    promptTokens: usage.prompt_tokens ?? 0,
    cachedTokens: cached,
    cacheWriteTokens: 0,
    outputTokens: usage.completion_tokens ?? 0,
    finishReason,
  };
}

// ─── Anthropic messages ───────────────────────────────────────────────────────────────────────────────────────────

function anthropicMessages(items: AgentTurnItem[]): Array<Record<string, unknown>> {
  return items.map((item) => {
    if (item.role === "user") return { role: "user", content: item.text };
    if (item.role === "model")
      return {
        role: "assistant",
        content: [
          ...(item.text ? [{ type: "text", text: item.text }] : []),
          ...item.calls.map((call) => ({ type: "tool_use", id: call.id, name: call.name, input: call.args })),
        ],
      };
    return {
      role: "user",
      content: item.results.map((result) => ({ type: "tool_result", tool_use_id: result.id, content: JSON.stringify(result.response) })),
    };
  });
}

async function anthropicStep(route: Route, input: AgentStepInput): Promise<Omit<AgentStepAnswer, "costUsd" | "latencyMs">> {
  const tools = input.tools.map((tool, index) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
    // The last tool closes the first cached block: tools are the most stable part of the prompt.
    ...(index === input.tools.length - 1 ? { cache_control: { type: "ephemeral" } } : {}),
  }));
  const res = await open(
    route,
    `${(route.baseUrl || "https://api.anthropic.com/v1").replace(/\/$/, "")}/messages`,
    { "x-api-key": route.apiKey, "anthropic-version": "2023-06-01" },
    {
      model: route.model,
      stream: true,
      system: [
        { type: "text", text: input.system, cache_control: { type: "ephemeral" } },
        { type: "text", text: input.context, cache_control: { type: "ephemeral" } },
      ],
      messages: anthropicMessages(input.items),
      ...(tools.length ? { tools } : {}),
      max_tokens: input.maxOutputTokens,
      temperature: 0.3,
    },
    input.signal,
  );
  let text = "";
  let finishReason: string | undefined;
  const blocks = new Map<number, { type: string; id?: string; name?: string; json: string }>();
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  await readSse(res.body!, (data) => {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = event.type;
    if (type === "message_start") {
      const u = ((event.message as Record<string, unknown> | undefined)?.usage ?? {}) as Record<string, number>;
      usage.input = u.input_tokens ?? 0;
      usage.cacheRead = u.cache_read_input_tokens ?? 0;
      usage.cacheWrite = u.cache_creation_input_tokens ?? 0;
      usage.output = u.output_tokens ?? 0;
    } else if (type === "content_block_start") {
      const block = (event.content_block ?? {}) as { type: string; id?: string; name?: string };
      blocks.set(Number(event.index), { type: block.type, id: block.id, name: block.name, json: "" });
    } else if (type === "content_block_delta") {
      const delta = (event.delta ?? {}) as { type: string; text?: string; partial_json?: string };
      const block = blocks.get(Number(event.index));
      if (delta.type === "text_delta" && delta.text) {
        text += delta.text;
        input.onText?.(delta.text);
      } else if (delta.type === "input_json_delta" && block) block.json += delta.partial_json ?? "";
    } else if (type === "message_delta") {
      const u = (event.usage ?? {}) as Record<string, number>;
      if (u.output_tokens) usage.output = u.output_tokens;
      const reason = (event.delta as { stop_reason?: string } | undefined)?.stop_reason;
      if (reason) finishReason = reason;
    }
  });
  if (finishReason === "refusal") throw new AgentModelError("bad_request", "refusal", text.length > 0);
  return {
    provider: route.slug,
    providerId: route.providerId,
    model: route.model,
    text,
    calls: [...blocks.values()]
      .filter((block) => block.type === "tool_use" && block.name)
      .map((block, index): AgentToolCall => ({ id: block.id ?? `call_${index}`, name: block.name!, args: parseArgs(block.json) })),
    // Anthropic counts cached and newly cached input apart from `input_tokens`; the ledger wants them inside.
    promptTokens: usage.input + usage.cacheRead + usage.cacheWrite,
    cachedTokens: usage.cacheRead,
    cacheWriteTokens: usage.cacheWrite,
    outputTokens: usage.output,
    finishReason,
  };
}

// ─── Google Gemini REST ───────────────────────────────────────────────────────────────────────────────────────────

interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
  thoughtSignature?: string;
}

function geminiContents(items: AgentTurnItem[]): Array<{ role: string; parts: GeminiPart[] }> {
  return items.map((item) => {
    if (item.role === "user") return { role: "user", parts: [{ text: item.text }] };
    if (item.role === "model")
      return {
        role: "model",
        parts: (item.raw as GeminiPart[] | undefined) ?? [
          ...(item.text ? [{ text: item.text }] : []),
          ...item.calls.map((call) => ({ functionCall: { name: call.name, args: call.args, id: call.id } })),
        ],
      };
    return {
      role: "user",
      parts: item.results.map((result) => ({ functionResponse: { name: result.name, response: result.response, id: result.id } })),
    };
  });
}

/** Google's schema subset: no `additionalProperties`, enums only on strings. */
function geminiTools(tools: ToolDeclaration[]) {
  return tools.length ? { tools: [{ functionDeclarations: tools }], toolConfig: { functionCallingConfig: { mode: "AUTO" } } } : {};
}

async function geminiStep(route: Route, input: AgentStepInput): Promise<Omit<AgentStepAnswer, "costUsd" | "latencyMs">> {
  const res = await open(
    route,
    `${GEMINI_REST}/${route.model}:streamGenerateContent?alt=sse`,
    { "x-goog-api-key": route.apiKey },
    {
      systemInstruction: { parts: [{ text: input.system }, { text: input.context }] },
      contents: geminiContents(input.items),
      ...geminiTools(input.tools),
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: input.maxOutputTokens + THINKING_ALLOWANCE,
        thinkingConfig: { thinkingLevel: "LOW" },
      },
    },
    input.signal,
  );
  const parts: GeminiPart[] = [];
  let text = "";
  let finishReason: string | undefined;
  let usage: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number } = {};
  await readSse(res.body!, (data) => {
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    if (chunk.usageMetadata) usage = chunk.usageMetadata as typeof usage;
    const candidate = (chunk.candidates as Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }> | undefined)?.[0];
    if (candidate?.finishReason) finishReason = candidate.finishReason;
    for (const part of candidate?.content?.parts ?? []) {
      if (part.text !== undefined && !part.thought && !part.functionCall) {
        text += part.text;
        input.onText?.(part.text);
        const last = parts[parts.length - 1];
        // Text arrives in pieces; one text part keeps the signature that came with any of them.
        if (last && last.text !== undefined && !last.thought && !last.functionCall) {
          last.text += part.text;
          if (part.thoughtSignature) last.thoughtSignature = part.thoughtSignature;
        } else parts.push({ ...part });
      } else parts.push(part);
    }
  });
  return {
    provider: "gemini",
    providerId: route.providerId,
    model: route.model,
    text,
    calls: parts
      .filter((part) => part.functionCall)
      .map((part, index): AgentToolCall => ({ id: part.functionCall!.id ?? `call_${index}`, name: part.functionCall!.name, args: part.functionCall!.args ?? {} })),
    raw: parts,
    promptTokens: usage.promptTokenCount ?? 0,
    cachedTokens: usage.cachedContentTokenCount ?? 0,
    cacheWriteTokens: 0,
    outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
    finishReason,
  };
}

// ─── Routes and the step ──────────────────────────────────────────────────────────────────────────────────────────

function fromAdmin(route: AdminRoute): Route | null {
  if (route.protocol !== "openai" && route.protocol !== "anthropic" && route.protocol !== "gemini") return null;
  return {
    slug: route.slug,
    providerId: route.providerId,
    protocol: route.protocol,
    baseUrl: route.baseUrl,
    apiKey: route.apiKey,
    model: route.protocol === "anthropic" ? route.model : mapModelName(route.model.replace(/^models\//, "")),
    suppressReasoning: route.suppressReasoning,
  };
}

/**
 * The routes to ask, in order: the admin's `chat` routes for the plan, the older chatbot key (OpenAI-shaped,
 * Fireworks by default), then Gemini on the server's keys along the shared model chain from `agent_gemini_model`
 * (default: the plan's Gemini model).
 */
export async function agentRoutes(tier: AgentStepInput["tier"]): Promise<Route[]> {
  const [admin, settings, keys] = await Promise.all([
    resolveAdminRoutes("chat", tier).catch(() => ({ routes: [] as AdminRoute[] })),
    getSystemSettings(),
    analystKeys().catch(() => [] as string[]),
  ]);
  const routes: Route[] = admin.routes.map(fromAdmin).filter((route): route is Route => route !== null);
  const legacyKey = settings.chatbot_api_key || settings.fireworks_api_key || "";
  if (legacyKey) {
    routes.push({
      slug: settings.chatbot_api_key ? "chatbot" : "fireworks",
      providerId: null,
      protocol: "openai",
      baseUrl: settings.chatbot_base_url || "https://api.fireworks.ai/inference/v1",
      apiKey: legacyKey,
      model: mapModelName(settings.chatbot_model || "accounts/fireworks/models/deepseek-v4-flash"),
      suppressReasoning: false,
    });
  }
  const chosen = settings[`agent_gemini_model_${tier}`] || settings.agent_gemini_model || AGENT_DEFAULT_GEMINI_MODEL;
  for (const model of geminiFallbackChain(chosen).slice(0, 3)) {
    for (const key of keys.slice(0, 2)) {
      routes.push({ slug: "gemini", providerId: null, protocol: "gemini", baseUrl: GEMINI_REST, apiKey: key, model, suppressReasoning: false });
    }
  }
  return routes;
}

async function stepOn(route: Route, input: AgentStepInput): Promise<AgentStepAnswer> {
  const started = Date.now();
  let streamed = false;
  const guarded: AgentStepInput = {
    ...input,
    onText: input.onText
      ? (delta) => {
          streamed = true;
          input.onText!(delta);
        }
      : undefined,
  };
  try {
    const answer =
      route.protocol === "anthropic"
        ? await anthropicStep(route, guarded)
        : route.protocol === "gemini"
          ? await geminiStep(route, guarded)
          : await openAiStep(route, guarded);
    const cost = await aiCallCost(answer.provider, answer.model, {
      promptTokens: answer.promptTokens,
      completionTokens: answer.outputTokens,
      cachedTokens: answer.cachedTokens,
      cacheWriteTokens: answer.cacheWriteTokens,
    }).catch(() => null);
    return { ...answer, costUsd: cost?.usd ?? 0, priced: cost?.priced ?? false, latencyMs: Date.now() - started };
  } catch (error) {
    if (error instanceof AgentModelError) {
      if (streamed && !error.streamed) throw new AgentModelError(error.code, error.message, true, error.httpStatus);
      throw error;
    }
    if (input.signal.aborted) throw new AgentModelError("timeout", "turn_aborted", streamed);
    throw new AgentModelError("network", error instanceof Error ? error.name : "network", streamed);
  }
}

/**
 * One step on the first route that answers. `pinned` keeps a turn on the route that answered its first step; the
 * first route that fails before any text gives way to the next (quota, overload, a refused key, a timeout).
 */
export async function agentModelStep(input: AgentStepInput): Promise<AgentStepAnswer> {
  const routes = await agentRoutes(input.tier);
  const usable = input.pinned
    ? routes.filter((route) => route.slug === input.pinned!.provider && route.model === input.pinned!.model)
    : routes;
  if (!usable.length) throw new AgentModelError("no_route", "no_chat_model");
  let last = new AgentModelError("no_route", "no_answer");
  const failedAttempts: AgentFailedAttempt[] = [];
  for (const route of usable) {
    const started = Date.now();
    try {
      const answer = await stepOn(route, input);
      return failedAttempts.length ? { ...answer, failedAttempts } : answer;
    } catch (error) {
      const err = error instanceof AgentModelError ? error : new AgentModelError("network", "unknown");
      failedAttempts.push({
        provider: route.slug,
        providerId: route.providerId,
        model: route.model,
        outcome: err.code,
        httpStatus: err.httpStatus,
        latencyMs: Date.now() - started,
      });
      last = new AgentModelError(err.code, err.message, err.streamed, err.httpStatus, [...failedAttempts]);
      if (last.streamed || last.code === "timeout" || input.signal.aborted) throw last;
    }
  }
  throw last;
}
