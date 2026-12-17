/**
 * Receipt Engine v2: single-call multimodal receipt extraction + deterministic verification.
 *
 * Pure of DB queries (callers handle budgets, ledger writes, and persistence) so the same engine
 * powers `image.parseReceipt`, WhatsApp receipts, and the live evaluation harness (`eval:receipts`).
 */
import { businessDateKey } from "../app-time";
import {
  executeLlmChain,
  LlmChainError,
  type LlmAttempt,
  type LlmRequest,
  type LlmResponse,
  type LlmRoute,
} from "../llm-router";
import { promptCacheOf, routesAfter } from "../understanding/engine";
import { parseReceiptReply, RECEIPT_CONTRACT_VERSION, RECEIPT_SCHEMA } from "./contract";
import { buildReceiptSystemPrompt, buildReceiptUserPrompt, receiptPromptFingerprint } from "./prompt";
import { verifyReceiptReply, type VerifyReceiptResult } from "./verifier";

export const RECEIPT_ENGINE_VERSION = `rcpt-v${RECEIPT_CONTRACT_VERSION}-${receiptPromptFingerprint()}`;

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_DEADLINE_MS = 32_000;
const MIN_RETRY_MS = 1_500;
const DEFAULT_MAX_OUTPUT_TOKENS = 2_500;

export interface ReceiptUsage {
  attempts: LlmAttempt[];
  servedBy: string | null;
  model: string | null;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  latencyMs: number;
}

export class ReceiptUnavailableError extends Error {
  constructor(
    message: string,
    readonly attempts: LlmAttempt[],
    readonly tokens: LlmResponse["attemptTotals"] = {
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
    },
  ) {
    super(message);
    this.name = "ReceiptUnavailableError";
  }
}

export interface ReadReceiptInput {
  /** Pure base64 image without data-URI prefix. */
  imageBase64: string;
  mimeType: string;
  routes: LlmRoute[];
  settings?: Record<string, string>;
  maxOutputTokens?: number;
  today?: string;
  businessCategories?: string[];
  receiptGroupId?: string;
}

export interface ReadReceiptOutput {
  result: VerifyReceiptResult;
  usage: ReceiptUsage;
}

export async function readReceipt(
  input: ReadReceiptInput,
  deps: { execute?: typeof executeLlmChain } = {},
): Promise<ReadReceiptOutput> {
  const execute = deps.execute ?? executeLlmChain;
  const settings = input.settings ?? {};
  const today = input.today ?? businessDateKey();

  const usage: ReceiptUsage = {
    attempts: [],
    servedBy: null,
    model: null,
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    latencyMs: 0,
  };

  const addTotals = (totals: LlmResponse["attemptTotals"]) => {
    usage.promptTokens += totals.promptTokens;
    usage.completionTokens += totals.completionTokens;
    usage.cachedTokens += totals.cachedTokens;
    usage.totalTokens += totals.totalTokens;
  };

  const request: LlmRequest = {
    systemPrompt: buildReceiptSystemPrompt(),
    userPrompt: buildReceiptUserPrompt({ today, businessCategories: input.businessCategories }),
    images: [{ mimeType: input.mimeType, data: input.imageBase64 }],
    schema: RECEIPT_SCHEMA,
    lowThinking: "minimal",
    temperature: 0.1,
    maxOutputTokens: Math.max(512, input.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS),
    timeoutMs: DEFAULT_TIMEOUT_MS,
    deadlineMs: DEFAULT_DEADLINE_MS,
    ...promptCacheOf(settings),
  };

  const startedAt = Date.now();

  const callChain = async (routes: LlmRoute[], req: LlmRequest): Promise<LlmResponse> => {
    try {
      const res = await execute(routes, req);
      usage.attempts.push(...res.attempts);
      addTotals(res.attemptTotals);
      return res;
    } catch (err) {
      if (err instanceof LlmChainError) {
        usage.attempts.push(...err.attempts);
        for (const attempt of err.attempts) {
          usage.promptTokens += attempt.promptTokens ?? 0;
          usage.completionTokens += attempt.completionTokens ?? 0;
          usage.cachedTokens += attempt.cachedTokens ?? 0;
          usage.totalTokens += attempt.totalTokens ?? 0;
        }
      }
      throw new ReceiptUnavailableError("No provider could read the receipt", usage.attempts, {
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        cachedTokens: usage.cachedTokens,
        totalTokens: usage.totalTokens,
      });
    } finally {
      usage.latencyMs = Date.now() - startedAt;
    }
  };

  let res = await callChain(input.routes, request);
  let parsed = parseReceiptReply(res.text);

  if (!parsed) {
    const rest = routesAfter(input.routes, res.route, usage.attempts);
    const left = DEFAULT_DEADLINE_MS - (Date.now() - startedAt);
    if (!rest.length || left < MIN_RETRY_MS) {
      throw new ReceiptUnavailableError("Unusable receipt reply and no fallback route left", usage.attempts, {
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        cachedTokens: usage.cachedTokens,
        totalTokens: usage.totalTokens,
      });
    }
    res = await callChain(rest, { ...request, deadlineMs: left });
    parsed = parseReceiptReply(res.text);
    if (!parsed) {
      throw new ReceiptUnavailableError("No route returned a readable receipt reply", usage.attempts, {
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        cachedTokens: usage.cachedTokens,
        totalTokens: usage.totalTokens,
      });
    }
  }

  usage.servedBy = res.route.slug;
  usage.model = res.route.model;

  const result = verifyReceiptReply(parsed, {
    today,
    receiptGroupId: input.receiptGroupId,
  });

  return { result, usage };
}
