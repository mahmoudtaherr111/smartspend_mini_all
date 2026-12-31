/**
 * The analyst's conversation in one neutral shape, and one step of it on any provider the admin routes the
 * `voice_analyst` purpose to (`api/lib/ai-gateway.ts#resolveAdminRoutes`): Google's REST API (the default, with the
 * server's keys), OpenAI-compatible chat completions with tools (OpenAI, DeepSeek, Groq, OpenRouter, Fireworks…), or
 * Anthropic's messages with tools. Each answer comes back as text and tool calls with its token counts.
 */
import { aiCallCost } from "../../../lib/ai-pricing";
import { resolveAdminRoutes, type AdminRoute } from "../../../lib/ai-gateway";
import { classifyHttpStatus, reportProviderKeyError } from "../../../lib/llm-router";
import { assertSafePublicHttpsUrl } from "../../../lib/ssrf-guard";
import type { ToolDeclaration } from "../engine/types";
import { analystStep as geminiStep, AnalystModelError, type AnalystLevel, type GeminiContent, type GeminiPart } from "./gemini";

export interface AnalystCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export type AnalystTurn =
  | { role: "user"; text: string }
  /** `raw`: Gemini's own parts, kept so its thought signatures go back unchanged. */
  | { role: "model"; text: string; calls: AnalystCall[]; raw?: GeminiPart[] }
  | { role: "tool"; results: Array<{ id: string; name: string; response: Record<string, unknown> }> };

export interface AnalystAnswer {
  provider: string;
  model: string;
  text: string;
  calls: AnalystCall[];
  raw?: GeminiPart[];
  promptTokens: number;
  cachedTokens: number;
  cacheWriteTokens?: number;
  outputTokens: number;
  costUsd: number;
  priced?: boolean;
}

export interface StepInput {
  system: string;
  turns: AnalystTurn[];
  tools: ToolDeclaration[];
  level: AnalystLevel;
  signal: AbortSignal;
  maxOutputTokens: number;
  /** Stable key for provider prompt caching across steps of one analysis. */
  cacheKey?: string;
  /** The route that answered the first step: a conversation stays on one provider and model. */
  pinned?: { provider: string; model: string };
  tier: "free" | "pro" | "ultra";
}

const ATTEMPT_MS = 6_000;

function toGemini(turns: AnalystTurn[]): GeminiContent[] {
  return turns.map((turn) => {
    if (turn.role === "user") return { role: "user", parts: [{ text: turn.text }] };
    if (turn.role === "model") {
      return {
        role: "model",
        parts: turn.raw ?? [
          ...(turn.text ? [{ text: turn.text }] : []),
          ...turn.calls.map((call) => ({ functionCall: { name: call.name, args: call.args, id: call.id } })),
        ],
      };
    }
    return {
      role: "user",
      parts: turn.results.map((result) => ({ functionResponse: { name: result.name, response: result.response, id: result.id } })),
    };
  });
}

function toOpenAi(system: string, turns: AnalystTurn[]): Array<Record<string, unknown>> {
  const messages: Array<Record<string, unknown>> = [{ role: "system", content: system }];
  for (const turn of turns) {
    if (turn.role === "user") messages.push({ role: "user", content: turn.text });
    else if (turn.role === "model")
      messages.push({
        role: "assistant",
        content: turn.text || null,
        ...(turn.calls.length
          ? { tool_calls: turn.calls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } })) }
          : {}),
      });
    else for (const result of turn.results) messages.push({ role: "tool", tool_call_id: result.id, content: JSON.stringify(result.response) });
  }
  return messages;
}

function toAnthropic(turns: AnalystTurn[]): Array<Record<string, unknown>> {
  return turns.map((turn) => {
    if (turn.role === "user") return { role: "user", content: turn.text };
    if (turn.role === "model")
      return {
        role: "assistant",
        content: [
          ...(turn.text ? [{ type: "text", text: turn.text }] : []),
          ...turn.calls.map((call) => ({ type: "tool_use", id: call.id, name: call.name, input: call.args })),
        ],
      };
    return {
      role: "user",
      content: turn.results.map((result) => ({ type: "tool_result", tool_use_id: result.id, content: JSON.stringify(result.response) })),
    };
  });
}

function failure(status: number, body: string): AnalystModelError {
  if (status === 429 || /quota|rate.?limit|RESOURCE_EXHAUSTED/i.test(body)) return new AnalystModelError("quota", `http_${status}`);
  if (status >= 500) return new AnalystModelError("overloaded", `http_${status}`);
  if (status === 401 || status === 402 || status === 403 || classifyHttpStatus(status, body) === "auth") {
    return new AnalystModelError("refused", `http_${status}`);
  }
  return new AnalystModelError("bad_request", `http_${status}`);
}

async function post(
  meta: { slug: string; model: string },
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  try {
    await assertSafePublicHttpsUrl(url);
  } catch (error) {
    throw new AnalystModelError("refused", error instanceof Error ? error.message : "unsafe_url");
  }
  const attempt = AbortSignal.any([signal, AbortSignal.timeout(ATTEMPT_MS)]);
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: attempt, redirect: "error" });
  } catch (error) {
    if (signal.aborted) throw new AnalystModelError("timeout", "analyst_timeout");
    if (attempt.aborted) throw new AnalystModelError("overloaded", "attempt_timeout");
    throw new AnalystModelError("network", error instanceof Error ? error.message : "network");
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    reportProviderKeyError({ slug: meta.slug, model: meta.model, status: res.status, message: text.slice(0, 300) });
    throw failure(res.status, text);
  }
  return (await res.json()) as Record<string, unknown>;
}

const EFFORT: Record<AnalystLevel, string> = { low: "low", medium: "medium", high: "high" };
const BUDGET: Record<AnalystLevel, number> = { low: 1_024, medium: 2_048, high: 4_096 };

function isOpenAi(route: AdminRoute): boolean {
  return route.slug === "openai" || /api\.openai\.com/.test(route.baseUrl);
}

async function openAiStep(route: AdminRoute, input: StepInput): Promise<Omit<AnalystAnswer, "costUsd">> {
  const json = await post(
    { slug: route.slug, model: route.model },
    `${route.baseUrl.replace(/\/$/, "")}/chat/completions`,
    { authorization: `Bearer ${route.apiKey}` },
    {
      model: route.model,
      messages: toOpenAi(input.system, input.turns),
      ...(input.tools.length
        ? { tools: input.tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } })), tool_choice: "auto" }
        : {}),
      max_tokens: input.maxOutputTokens,
      ...(route.suppressReasoning ? { reasoning_effort: EFFORT[input.level] } : { temperature: 0.3 }),
      ...(input.cacheKey && isOpenAi(route) ? { prompt_cache_key: input.cacheKey } : {}),
    },
    input.signal,
  );
  const message = ((json.choices as Array<{ message?: Record<string, unknown> }> | undefined)?.[0]?.message ?? {}) as {
    content?: string | null;
    tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
  };
  const usage = (json.usage ?? {}) as {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_cache_hit_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
  const cachedTokens = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? 0;
  return {
    provider: route.slug,
    model: route.model,
    text: message.content ?? "",
    calls: (message.tool_calls ?? []).map((call) => {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        args = {};
      }
      return { id: call.id, name: call.function.name, args };
    }),
    promptTokens: usage.prompt_tokens ?? 0,
    cachedTokens,
    outputTokens: usage.completion_tokens ?? 0,
  };
}

async function anthropicStep(route: AdminRoute, input: StepInput): Promise<Omit<AnalystAnswer, "costUsd">> {
  const thinking = route.suppressReasoning ? { thinking: { type: "enabled", budget_tokens: BUDGET[input.level] } } : {};
  const tools = input.tools.map((tool, index) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
    ...(index === input.tools.length - 1 ? { cache_control: { type: "ephemeral" } } : {}),
  }));
  const json = await post(
    { slug: route.slug, model: route.model },
    `${(route.baseUrl || "https://api.anthropic.com/v1").replace(/\/$/, "")}/messages`,
    { "x-api-key": route.apiKey, "anthropic-version": "2023-06-01" },
    {
      model: route.model,
      system: [{ type: "text", text: input.system, cache_control: { type: "ephemeral" } }],
      messages: toAnthropic(input.turns),
      ...(tools.length ? { tools } : {}),
      max_tokens: input.maxOutputTokens + (route.suppressReasoning ? BUDGET[input.level] : 0),
      ...thinking,
    },
    input.signal,
  );
  const content = (json.content ?? []) as Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
  const usage = (json.usage ?? {}) as {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
  const cachedTokens = usage.cache_read_input_tokens ?? 0;
  const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
  return {
    provider: route.slug,
    model: route.model,
    text: content.filter((block) => block.type === "text").map((block) => block.text ?? "").join(""),
    calls: content
      .filter((block) => block.type === "tool_use")
      .map((block) => ({ id: block.id ?? "", name: block.name ?? "", args: block.input ?? {} })),
    promptTokens: (usage.input_tokens ?? 0) + cachedTokens + cacheWriteTokens,
    cachedTokens,
    cacheWriteTokens,
    outputTokens: usage.output_tokens ?? 0,
  };
}

async function routeStep(route: AdminRoute, input: StepInput): Promise<AnalystAnswer> {
  let answer: Omit<AnalystAnswer, "costUsd">;
  if (route.protocol === "anthropic") answer = await anthropicStep(route, input);
  else if (route.protocol === "gemini") {
    const step = await geminiStep({ ...geminiInput(input), pinned: route.model });
    answer = geminiAnswer(step);
  } else answer = await openAiStep(route, input);
  const cost = await aiCallCost(answer.provider, answer.model, {
    promptTokens: answer.promptTokens,
    completionTokens: answer.outputTokens,
    cachedTokens: answer.cachedTokens,
    cacheWriteTokens: answer.cacheWriteTokens,
  }).catch(() => null);
  return { ...answer, costUsd: cost?.usd ?? 0, priced: cost?.priced ?? false };
}

function geminiInput(input: StepInput) {
  return {
    system: input.system,
    contents: toGemini(input.turns),
    tools: input.tools,
    level: input.level,
    signal: input.signal,
    maxOutputTokens: input.maxOutputTokens,
  };
}

function geminiAnswer(step: Awaited<ReturnType<typeof geminiStep>>): Omit<AnalystAnswer, "costUsd"> {
  return {
    provider: "gemini",
    model: step.model,
    text: step.parts.filter((part) => part.text && !part.thought).map((part) => part.text).join(""),
    calls: step.parts
      .filter((part) => part.functionCall)
      .map((part, index) => ({ id: part.functionCall!.id ?? `call_${index}`, name: part.functionCall!.name, args: part.functionCall!.args ?? {} })),
    raw: step.parts,
    promptTokens: step.promptTokens,
    cachedTokens: step.cachedTokens,
    outputTokens: step.outputTokens + step.thoughtTokens,
  };
}

/**
 * One step on the admin's routes for `voice_analyst` (in their order, the next on quota, overload or a refused key),
 * else on Google with the server's keys and `voice_analyst_model`.
 */
export async function analystProviderStep(input: StepInput): Promise<AnalystAnswer> {
  const { routes } = await resolveAdminRoutes("voice_analyst", input.tier).catch(() => ({ routes: [] as AdminRoute[] }));
  const usable = input.pinned ? routes.filter((route) => route.slug === input.pinned!.provider && route.model === input.pinned!.model) : routes;
  if (usable.length) {
    let last: AnalystModelError = new AnalystModelError("network", "no_answer");
    for (const route of usable) {
      try {
        return await routeStep(route, input);
      } catch (error) {
        last = error instanceof AnalystModelError ? error : new AnalystModelError("network", String(error));
        if (last.code === "timeout") throw last;
      }
    }
    throw last;
  }
  const step = await geminiStep({ ...geminiInput(input), pinned: input.pinned?.provider === "gemini" ? input.pinned.model : undefined });
  const answer = geminiAnswer(step);
  const cost = await aiCallCost("gemini", answer.model, {
    promptTokens: answer.promptTokens,
    completionTokens: answer.outputTokens,
    cachedTokens: answer.cachedTokens,
  }).catch(() => null);
  return { ...answer, costUsd: cost?.usd ?? 0, priced: cost?.priced ?? false };
}
