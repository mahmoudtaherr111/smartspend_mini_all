/**
 * One Gemini text call grounded in Google Search, through the REST API (the same approach as the call's text model),
 * for the market service. Differences that matter here:
 *
 *   - it keeps every page the answer was grounded on, and the search queries Google ran, so a value can be tied to a
 *     real page and the search can be priced per query;
 *   - it follows the key policy of text-model work: `ai_api_key_3` first, then `_2`, then `ai_api_key`, moving to the
 *     next key only when a key is refused (401/403), never on a quota (429): the limits are the project's, and going
 *     round them is against Google's terms (plan sections 12 and 18). A quota or an overloaded model is followed by the
 *     next model of the chain, whose limit is its own;
 *   - a refusal of Google Search itself (quota, "not available" on the free tier) is told apart from a slow or broken
 *     provider, because the caller answers the first with "search_unavailable" and backs off.
 *
 * Nothing the model said or was asked is logged.
 */
import { env } from "../../lib/env";
import type { MarketConfig } from "./config";

export interface GroundedSource {
  /** Google reports the site's domain as the title of a chunk. */
  title: string;
  url: string;
}

export interface GroundedAnswer {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  sources: GroundedSource[];
  queries: string[];
  latencyMs: number;
}

export type GroundedFailure = "search_unavailable" | "timeout" | "provider_error" | "aborted";

export class GroundedError extends Error {
  constructor(readonly reason: GroundedFailure, readonly status?: number) {
    super(`grounded_${reason}${status ? `_${status}` : ""}`);
  }
}

export interface GroundedRequest {
  prompt: string;
  system?: string;
  config: MarketConfig;
  settings: Record<string, string>;
  signal?: AbortSignal;
  maxTokens?: number;
}

/** The keys for text-model work, in the order they are tried: the third, the second, then the main one. */
export function textModelKeys(settings: Record<string, string>): string[] {
  return [settings.ai_api_key_3 || "", settings.ai_api_key_2 || "", settings.ai_api_key || env.GEMINI_API_KEY || ""].filter(
    (key, index, all) => key && all.indexOf(key) === index,
  );
}

/** The error text of a 400 that says the search tool is not available to this key or model. */
const SEARCH_NOT_AVAILABLE = /google.?search|grounding|search.?tool|tool.*(not|un)supported|not (available|supported|enabled)/i;
/** Project-level zero quota on grounding: retrying other models on the same key burns latency with the same 429. */
const PROJECT_GROUNDING_QUOTA = /check your plan and billing details|free_tier|limit:\s*0/i;

interface GeminiBody {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    groundingMetadata?: {
      groundingChunks?: Array<{ web?: { title?: string; uri?: string } }>;
      webSearchQueries?: string[];
    };
  }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; toolUsePromptTokenCount?: number };
}

export async function askGrounded(request: GroundedRequest): Promise<GroundedAnswer> {
  const { config, settings } = request;
  const keys = textModelKeys(settings);
  if (!keys.length) throw new GroundedError("provider_error");
  const startedAt = Date.now();
  let refused = false;
  let timedOut = false;
  let failed = false;
  let lastStatus: number | undefined;
  // The key in use stays the same across models; it changes only when Google refuses the key itself.
  let keyIndex = 0;

  for (let at = 0; at < config.models.length; at += 1) {
    const model = config.models[at];
    const key = keys[keyIndex];
    if (request.signal?.aborted) throw new GroundedError("aborted");
    const left = startedAt + config.deadlineMs - Date.now();
    if (left < 500) break;
    const timeout = AbortSignal.timeout(Math.min(config.timeoutMs, left));
    const signal = request.signal ? AbortSignal.any([timeout, request.signal]) : timeout;
    let response: Response;
    try {
      response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        signal,
        body: JSON.stringify({
          ...(request.system ? { systemInstruction: { parts: [{ text: request.system }] } } : {}),
          contents: [{ role: "user", parts: [{ text: request.prompt }] }],
          // Google Search cannot be combined with a JSON response mode; the prompt asks for JSON and the caller parses it.
          tools: [{ googleSearch: {} }],
          generationConfig: { temperature: 0, maxOutputTokens: request.maxTokens ?? 1_200 },
        }),
      });
    } catch (error) {
      if (request.signal?.aborted) throw new GroundedError("aborted");
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") timedOut = true;
      else failed = true;
      continue;
    }

    if (!response.ok) {
      const status = response.status;
      lastStatus = status;
      // A refused key: the same model with the next key, if there is one. Never on a quota.
      if (status === 401 || status === 403) {
        if (keyIndex + 1 < keys.length) {
          keyIndex += 1;
          at -= 1;
        } else {
          failed = true;
        }
        continue;
      }
      // A quota: if the project itself has no grounding allowance, fail fast instead of burning round-trips on every model.
      if (status === 429) {
        const detail = await response.text().catch(() => "");
        refused = true;
        if (PROJECT_GROUNDING_QUOTA.test(detail)) break;
        continue;
      }
      if (status === 400) {
        const detail = await response.text().catch(() => "");
        if (SEARCH_NOT_AVAILABLE.test(detail)) refused = true;
        else failed = true;
        continue;
      }
      failed = true;
      continue;
    }

    const body = (await response.json().catch(() => null)) as GeminiBody | null;
    const candidate = body?.candidates?.[0];
    if (!candidate) {
      failed = true;
      continue;
    }
    const text = (candidate.content?.parts ?? [])
      .filter((part) => !part.thought)
      .map((part) => part.text ?? "")
      .join("");
    const sources: GroundedSource[] = [];
    for (const chunk of candidate.groundingMetadata?.groundingChunks ?? []) {
      const url = chunk.web?.uri;
      if (!url || !/^https?:\/\//i.test(url)) continue;
      if (sources.some((source) => source.url === url)) continue;
      sources.push({ title: (chunk.web?.title ?? "").trim().slice(0, 120), url: url.slice(0, 500) });
    }
    return {
      text,
      model,
      inputTokens: (body?.usageMetadata?.promptTokenCount ?? 0) + (body?.usageMetadata?.toolUsePromptTokenCount ?? 0),
      outputTokens: (body?.usageMetadata?.candidatesTokenCount ?? 0) + (body?.usageMetadata?.thoughtsTokenCount ?? 0),
      sources,
      queries: (candidate.groundingMetadata?.webSearchQueries ?? []).filter((query) => typeof query === "string").slice(0, 10),
      latencyMs: Date.now() - startedAt,
    };
  }

  if (refused) throw new GroundedError("search_unavailable", lastStatus);
  if (timedOut && !failed) throw new GroundedError("timeout");
  throw new GroundedError("provider_error", lastStatus);
}
