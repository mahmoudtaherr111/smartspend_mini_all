/**
 * The analyst's model client: Google's REST `generateContent` with native function calling and a thinking level,
 * one request per reasoning step. Keys follow the call's workload split (gateway/index.ts): the text models run on
 * `ai_api_key_3` first; a key that is refused for a reason other than quota is replaced by the next, and a model that
 * is overloaded or out of quota is replaced by the next of the shared chain on the same key (limits are per project
 * and per model; one workload is never spread over projects to get round a quota).
 */
import { env } from "../../../lib/env";
import { classifyHttpStatus, reportProviderKeyError } from "../../../lib/llm-router";
import { geminiFallbackChain, mapModelName } from "../../../lib/model-mapper";
import { getSystemSettings } from "../../../lib/settings-cache";
import { VOICE_ANALYST_MODELS } from "../../../../contracts/voice-models";
import type { ToolDeclaration } from "../engine/types";

export type AnalystLevel = "low" | "medium" | "high";

export interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
  thoughtSignature?: string;
}

export interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

export interface StepAnswer {
  model: string;
  parts: GeminiPart[];
  promptTokens: number;
  cachedTokens: number;
  outputTokens: number;
  thoughtTokens: number;
}

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

/** The analyst's keys in workload order: the text-model key, then the others for a refused (not rate-limited) key. */
export async function analystKeys(): Promise<string[]> {
  const settings = await getSystemSettings();
  const keys = [settings.ai_api_key_3, settings.ai_api_key_2, settings.ai_api_key || env.GEMINI_API_KEY].filter(
    (key): key is string => Boolean(key),
  );
  return [...new Set(keys)];
}

export async function analystModels(): Promise<string[]> {
  const settings = await getSystemSettings();
  const chosen = mapModelName(settings.voice_analyst_model || "gemini-3.8-flash");
  // The chosen model, the other analyst models, then the shared chain: Google overloads models one by one.
  return [...new Set([chosen, ...VOICE_ANALYST_MODELS.map((model) => model.id), ...geminiFallbackChain(chosen)])];
}

export class AnalystModelError extends Error {
  constructor(
    readonly code: "quota" | "overloaded" | "refused" | "bad_request" | "timeout" | "network",
    message: string,
  ) {
    super(message);
  }
}

/** One model gets this long per step; a model that hangs (Google under load) gives way to the next. */
const ATTEMPT_MS = 7_500;

async function callOnce(
  model: string,
  key: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<StepAnswer> {
  let res: Response;
  const attempt = AbortSignal.any([signal, AbortSignal.timeout(ATTEMPT_MS)]);
  try {
    res = await fetch(`${ENDPOINT}/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: attempt,
    });
  } catch (error) {
    // The whole analysis ran out of time: stop. Only this attempt did: the model is too slow now, try the next.
    if (signal.aborted) throw new AnalystModelError("timeout", "analyst_timeout");
    if (attempt.aborted) throw new AnalystModelError("overloaded", "attempt_timeout");
    throw new AnalystModelError("network", error instanceof Error ? error.message : "network");
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    reportProviderKeyError({ slug: "gemini", model, status: res.status, message: text.slice(0, 300) });
    if (res.status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(text)) throw new AnalystModelError("quota", `http_${res.status}`);
    if (res.status >= 500) throw new AnalystModelError("overloaded", `http_${res.status}`);
    if (res.status === 401 || res.status === 402 || res.status === 403 || classifyHttpStatus(res.status, text) === "auth") {
      throw new AnalystModelError("refused", `http_${res.status}`);
    }
    throw new AnalystModelError("bad_request", `http_${res.status}`);
  }
  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
    usageMetadata?: {
      promptTokenCount?: number;
      cachedContentTokenCount?: number;
      candidatesTokenCount?: number;
      thoughtsTokenCount?: number;
    };
  };
  return {
    model,
    parts: json.candidates?.[0]?.content?.parts ?? [],
    promptTokens: json.usageMetadata?.promptTokenCount ?? 0,
    cachedTokens: json.usageMetadata?.cachedContentTokenCount ?? 0,
    outputTokens: json.usageMetadata?.candidatesTokenCount ?? 0,
    thoughtTokens: json.usageMetadata?.thoughtsTokenCount ?? 0,
  };
}

/**
 * One reasoning step on the first model and key that answers. `pinned` keeps a conversation on the model that
 * started it (thought signatures belong to that model).
 */
export async function analystStep(input: {
  system: string;
  contents: GeminiContent[];
  tools: ToolDeclaration[];
  level: AnalystLevel;
  signal: AbortSignal;
  maxOutputTokens: number;
  pinned?: string;
}): Promise<StepAnswer> {
  const keys = await analystKeys();
  if (!keys.length) throw new AnalystModelError("refused", "no_key");
  const models = input.pinned ? [input.pinned] : await analystModels();
  const body = {
    systemInstruction: { parts: [{ text: input.system }] },
    contents: input.contents,
    ...(input.tools.length
      ? {
          tools: [{ functionDeclarations: input.tools }],
          toolConfig: { functionCallingConfig: { mode: "AUTO" } },
        }
      : {}),
    generationConfig: {
      temperature: 0.3,
      maxOutputTokens: input.maxOutputTokens,
      thinkingConfig: { thinkingLevel: input.level.toUpperCase() },
    },
  };
  // A model that does not take a thinking level answers 400: asked again without it once.
  const plainBody = {
    ...body,
    generationConfig: { temperature: body.generationConfig.temperature, maxOutputTokens: body.generationConfig.maxOutputTokens },
  };
  let last: AnalystModelError = new AnalystModelError("network", "no_answer");
  for (const model of models) {
    for (const key of keys) {
      try {
        try {
          return await callOnce(model, key, body, input.signal);
        } catch (error) {
          if (error instanceof AnalystModelError && error.code === "bad_request") return await callOnce(model, key, plainBody, input.signal);
          throw error;
        }
      } catch (error) {
        last = error instanceof AnalystModelError ? error : new AnalystModelError("network", String(error));
        if (last.code === "timeout" || last.code === "bad_request") throw last;
        // A refused key is the key's problem: try the next key. Quota or overload is the model's: next model.
        if (last.code !== "refused") break;
      }
    }
  }
  throw last;
}
