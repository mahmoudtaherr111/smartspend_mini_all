import { z } from "zod";
import { translateLabel, translateText } from "./lib/messages/translate";
import { monthlySummaryPeriod, REPORT_IN_ENGLISH, reportSystemPrompt } from "./services/report-language";
import {
  router,
  authedProcedure,
  proProcedure,
  aiProcedure,
} from "./middleware";
import { TRPCError } from "@trpc/server";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { db } from "./queries/connection";
import {
  expenses,
  monthlyReports,
  aiSummaries,
  userProfiles,
  userDictionaries,
  voiceUsage,
  monthlyBehaviorSnapshots,
} from "../db/schema";
import { reportWaitDays, reportWaitMessage } from "./lib/report-wait";
import { getSystemSettings } from "./lib/settings-cache";
import { eq, sql, count, and, gte, isNull, lt, ne, or, sum } from "drizzle-orm";
import { env } from "./lib/env";
import { recordAiLedger, recordModelCalls } from "./lib/ai-ledger";
import { businessDateKey, businessMonthRange } from "./lib/app-time";
import { reportPeriod } from "./services/financial-month";
import { yearMonths } from "./services/expense-rollups";
import { addDays, daysBetween } from "./services/coach/schedule";
import { firstRecordedDay } from "./services/finance-semantic-layer/money-picture";
import { financialBucket } from "../contracts/ledger-movement";
import { voiceMonth } from "./services/entitlements/voice";
import {
  getSmartProfile,
  recordProfileLearningEvent,
  saveSmartProfile,
  summarizeProfileForAI,
} from "./services/user-profile-service";
import { buildBehaviorSnapshot } from "./services/lifestyle-inference-engine";
import {
  buildBackendPersonalizedInsights,
  buildReportPersonalizationContext,
} from "./services/report-personalization-engine";
import {
  buildPersonalContext,
  buildPersonalContextPrompt,
  buildFamilyReportContext,
} from "./services/personal-context-builder";
import { redactSensitiveData } from "./lib/anonymizer";
import {
  coerceModelForProvider,
  defaultGeminiModelForPlan,
  mapModelName,
  isGroqModel,
  isFireworksModel,
  isNvidiaModel,
  type AiPlanName,
  type AiProviderName,
} from "./lib/model-mapper";
import { resolveSpeechRoutes, type SpeechRoute } from "./lib/speech-routes";
import { createLogger } from "./lib/log";

const speechLog = createLogger("speech");
import { callFireworksAPI } from "./lib/fireworks-client";
import { callNvidiaAPI } from "./lib/nvidia-client";
import { resolveAdminRoutes } from "./lib/ai-gateway";
import { asLlmProtocol, executeLlmChain, type LlmRoute } from "./lib/llm-router";
import {
  assertAiBudget,
  asPlan,
  capRequestOutputTokens,
  clampOutputTokens,
  estimateTokensFromText,
  getAiBudget,
  trackAiTokens,
  type AiUsageChannel,
} from "./lib/ai-usage-policy";
import {
  checkVoiceIntake,
  estimateSpeechTokens,
  resolveVoiceLimits,
} from "./lib/voice-intake-gate";
import {
  buildMonthlyReportFactsPack,
  getFinanceBreakdown,
  getFinanceSummary,
  type FinanceSummary,
} from "./services/finance-semantic-layer";
import {
  recordAICostMetric,
  resolveAICostPolicy,
  sanitizeReportTextAgainstFacts,
  validateNumbersAgainstFacts,
} from "./services/ai-cost-policy";
import { assertSentenceAllowed, readSentence } from "./services/recording/read-sentence";
import { chargedOnce, getRecordingReply, getRecordingUsage, recordingKey, recordingLimits, recordingPayloadDigest, reserveRecording, settleRecording } from "./services/recording/admission";
import { planNumber } from "../contracts/plan-features";
import { DISCRETIONARY_CATEGORIES } from "../contracts/categories";

const MONTHLY_REPORT_TRANSACTION_EVIDENCE_LIMIT = 4;

// ────────────────────────────────────────────────────────
// STT Helper (Speech-to-Text)
// ────────────────────────────────────────────────────────
export async function runSTTPipeline(
  base64Audio: string,
  mimeType: string,
  apiKey: string,
  modelName: string,
  mode: string = "standard"
) {
  // ── Gemini STT prompt: optimized for downstream pipeline ──
  // Key requirements for the pipeline:
  //   1. Numbers as DIGITS (50 not خمسين) — extractAmounts() needs /\d+/
  //   2. Egyptian colloquial verbs (اديت not أعطيت) — rule engine patterns
  //   3. Egyptian relationship words (صاحبي not صديقي) — person-resolver aliases
  //   4. Preserve names exactly as spoken — extractPeople() fuzzy match
  const geminiPrompt = "حوّل الصوت لنص مصري عامي. أرقام بأرقام (50 مش خمسين). لا تضف شرح.";

  // ── Groq Whisper prompt: domain-hint keywords (not instructions) ──
  // Whisper's `prompt` param works as context/vocabulary hint, not instruction.
  // We feed it the exact vocabulary our pipeline expects to condition the output.
  const whisperPrompt = "مصاريف مصرية: اوبر كريم بنزين كهربا فودافون فاليو انستاباي. اديت صرفت دفعت ركبت فطرت اكلت اشتريت جبت حولت قبضت سلفت. صاحبي اخويا مراتي بابا ماما. ميه ميتين الف خمسين.";

  const prompt = isGroqModel(modelName) ? whisperPrompt : geminiPrompt;

  if (isGroqModel(modelName)) {
    // ─── Groq Audio API (Whisper) ───
    const audioBuffer = Buffer.from(base64Audio, "base64");
    const blob = new Blob([audioBuffer], { type: mimeType || "audio/webm" });
    const formData = new FormData();
    formData.append("file", blob, "audio.webm");
    formData.append("model", modelName);
    formData.append("prompt", prompt);
    formData.append("language", "ar");
    
    const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
      },
      body: formData as any
    });
    
    if (!res.ok) {
       const errBody = await res.text().catch(() => "");
       console.error(`[Groq STT API Error] HTTP ${res.status}:`, errBody);
       throw Object.assign(new Error(`Groq STT API Error: ${res.status} ${errBody}`), { status: res.status });
    }
    
    const data = (await res.json()) as any;
    return {
       text: data.text || "",
       tokensUsed: 0,
       inputTokens: 0,
       outputTokens: 0,
       cachedTokens: 0,
       modelUsed: modelName,
    };
  }

  // ─── Gemini Audio STT ───
  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({ model: modelName });
  
  const result = await model.generateContent([
    prompt,
    {
      inlineData: {
        data: base64Audio,
        mimeType: mimeType || "audio/webm",
      },
    },
  ]);

  const response = result.response;
  const text = response.text();
  const tokensUsed = response.usageMetadata?.totalTokenCount || 0;

  return {
    text,
    tokensUsed,
    inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
    cachedTokens: response.usageMetadata?.cachedContentTokenCount ?? 0,
    modelUsed: modelName,
  };
}

// ────────────────────────────────────────────────────────
// Groq API Helper
// ────────────────────────────────────────────────────────
export async function callGroqAPI(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  maxTokens: number,
): Promise<{ text: string; tokensUsed: number; promptTokens: number; completionTokens: number; cachedTokens: number }> {
  const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
  const response = await fetch(GROQ_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      max_tokens: Math.min(maxTokens * 2, 4096),
      temperature: 0.2,
      response_format: { type: "json_object" },
    }),
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => "");
    throw new Error(
      `Groq API error ${response.status}: ${errBody.slice(0, 300)}`,
    );
  }

  const data = (await response.json()) as any;
  const text = data?.choices?.[0]?.message?.content ?? "";
  const tokensUsed = data?.usage?.total_tokens ?? 0;
  return {
    text,
    tokensUsed,
    promptTokens: data?.usage?.prompt_tokens ?? 0,
    completionTokens: data?.usage?.completion_tokens ?? 0,
    cachedTokens: data?.usage?.prompt_tokens_details?.cached_tokens ?? 0,
  };
}

// ────────────────────────────────────────────────────────
// Dynamic Routing Config Resolver
// ────────────────────────────────────────────────────────
export interface ResolvedRouting {
  provider: AiProviderName;
  apiKey: string;
  model: string;
  /** Keys of the built-in fallback providers, used after the admin's routes and Gemini. */
  keys: { groq: string; fireworks: string; nvidia: string; geminiSecondary: string };
}

/**
 * The model a plan's parse falls back to when the admin's routes (the "classification"
 * models in the providers tab, `resolveAdminRoutes`) cannot answer: Gemini with the plan's
 * own model (`ai_model_free`, `ai_model_pro`, `ai_model_ultra`), then the built-in providers
 * that have a key. This used to pick a provider by how many tokens the user had spent
 * (`*_routing_ranges`), which sent every free parse to an 8B Groq model, routed Ultra by
 * Pro's ranges, pointed Pro at a retired Gemini model and repeated the plan's token limit
 * as a "block" range. The monthly limit is enforced by `assertAiBudget`.
 */
export async function resolveRoutingConfig(
  userPlan: string,
  cfg: Record<string, string>,
): Promise<ResolvedRouting> {
  const plan: AiPlanName =
    userPlan === "ultra" ? "ultra" : userPlan === "pro" ? "pro" : "free";
  const planModel =
    plan === "ultra" ? cfg.ai_model_ultra : plan === "pro" ? cfg.ai_model_pro : cfg.ai_model_free;
  const primaryKey = cfg.ai_api_key || env.GEMINI_API_KEY || cfg.ai_api_key_2 || "";
  return {
    provider: "gemini",
    apiKey: primaryKey,
    model: coerceModelForProvider(planModel || defaultGeminiModelForPlan(plan), "gemini", plan),
    keys: {
      groq: cfg.groq_api_key || env.GROQ_API_KEY || "",
      fireworks: cfg.fireworks_api_key || env.FIREWORKS_API_KEY || "",
      nvidia: cfg.nvidia_api_key || env.NVIDIA_API_KEY || "",
      geminiSecondary: cfg.ai_api_key_2 || "",
    },
  };
}

/**
 * The user's running token count and usage event (the plan budget reads them). What the call cost goes to the
 * ledger through recordAiLedger, at the provider's price.
 */
async function trackTokens(
  userId: number,
  userType: string,
  tokens: number,
  channel: AiUsageChannel = "parse",
  model?: string,
) {
  await trackAiTokens(
    { id: userId, type: userType as "oauth" | "local" },
    tokens,
    channel,
    model,
  );
}


function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return (
    msg.includes("voice_usage") &&
    (msg.includes("doesn't exist") ||
      msg.includes("ER_NO_SUCH_TABLE") ||
      msg.includes("Failed query:"))
  );
}

/** Seconds of voice transcription used in the current Cairo calendar month. */
async function getVoiceSecondsThisMonth(userId: number, userType: string): Promise<number> {
  try {
    const usageResult = await db
      .select({ total: sql`COALESCE(SUM(duration_seconds), 0)` })
      .from(voiceUsage)
      .where(
        and(
          eq(voiceUsage.userId, userId),
          eq(voiceUsage.userType, userType),
          eq(voiceUsage.month, voiceMonth()),
        ),
      );
    return Number(usageResult[0]?.total || 0);
  } catch (err) {
    if (isMissingTableError(err)) {
      console.warn("voice_usage table is missing. Falling back to 0 usage.");
      return 0;
    }
    throw err;
  }
}

function planValue<T>(values: Record<string, T>, plan: string, fallback: T): T {
  return Object.prototype.hasOwnProperty.call(values, plan)
    ? values[plan]
    : fallback;
}

function materialReportMissingNumbers(missing: string[] | undefined): string[] {
  return (missing ?? []).filter((item) => {
    const parsed = Math.abs(Number(item));
    if (!Number.isFinite(parsed)) return false;
    return parsed >= 10 || !Number.isInteger(parsed);
  });
}

function reportHallucinationRisk(
  missing: string[] | undefined,
  llmCalls: number,
): { risk: "low" | "medium" | "high"; signals: string[] } {
  if (llmCalls <= 0) return { risk: "low", signals: [] };
  const materialMissing = materialReportMissingNumbers(missing);
  if (materialMissing.length === 0) return { risk: "low", signals: [] };
  return {
    risk: materialMissing.length <= 2 ? "medium" : "high",
    signals: materialMissing.map((number) => `missing_number:${number}`),
  };
}

async function getAiClient(
  taskType: "parse" | "report",
  userPlan: string = "free",
) {
  const cfg = await getSystemSettings();

  let apiKey = cfg.ai_api_key || env.GEMINI_API_KEY;
  let apiKey2 = cfg.ai_api_key_2 || ""; // Loaded from admin settings only

  if (!apiKey || apiKey === "YOUR_GEMINI_API_KEY") {
    apiKey = apiKey2;
  }

  // Model selection based on plan
  let modelName: string;
  let reportProvider = "gemini";
  let reportKeySlot = "key1";

  if (taskType === "parse") {
    if (userPlan === "ultra")
      modelName = cfg.ai_model_ultra || "gemini-2.5-pro";
    else if (userPlan === "pro")
      modelName = cfg.ai_model_pro || env.GEMINI_MODEL_PRO;
    else modelName = cfg.ai_model_free || env.GEMINI_MODEL_FREE;
  } else {
    // Analytics/Reports configuration
    const plan = userPlan === "ultra" ? "pro" : userPlan || "free";
    reportProvider = cfg[`report_provider_${plan}`] || "gemini";
    modelName =
      cfg[`report_model_${plan}`] ||
      cfg.ai_model_reports ||
      env.GEMINI_MODEL_REPORTS;
    reportKeySlot = cfg[`report_key_slot_${plan}`] || "key1";
  }
  modelName = mapModelName(modelName);

  const parseSafeInt = (val: string | undefined, def: string) => {
    const cleaned = String(val || def).replace(/[^\d]/g, "");
    const parsed = parseInt(cleaned, 10);
    return isNaN(parsed) ? parseInt(def, 10) : parsed;
  };

  // Token limits per plan
  const tokenLimits = {
    free: parseSafeInt(cfg.free_token_limit, "50000"),
    pro: parseSafeInt(cfg.pro_token_limit, "500000"),
    ultra: parseSafeInt(cfg.ultra_token_limit, "2000000"),
  };

  // Per-request max tokens
  const maxPerRequest = {
    free: parseSafeInt(cfg.free_max_per_request, "4096"),
    pro: parseSafeInt(cfg.pro_max_per_request, "8192"),
    ultra: parseSafeInt(cfg.ultra_max_per_request, "8192"),
  };

  // Daily limits
  const dailyLimits = {
    free: parseSafeInt(cfg.free_daily_limit, "10"),
    pro: parseSafeInt(cfg.pro_daily_limit, "100"),
    ultra: parseSafeInt(cfg.ultra_daily_limit, "500"),
  };

  // Feature check
  const canUseAnalysis = cfg[`${userPlan}_ai_analysis`] !== "false";
  const canUseParse = cfg[`${userPlan}_ai_parse`] !== "false";

  if (!apiKey || apiKey === "YOUR_GEMINI_API_KEY") {
    throw new Error("Demo Mode");
  }

  const plan = userPlan as "free" | "pro" | "ultra";

  // Report-specific settings (per-plan token limits + word targets from admin)
  const reportMaxTokens = {
    free: parseSafeInt(cfg.report_max_tokens_free, "1800"),
    pro: parseSafeInt(cfg.report_max_tokens_pro, "3500"),
    ultra: parseSafeInt(cfg.report_max_tokens_ultra, "8192"),
  };
  const reportWords = {
    free: parseSafeInt(cfg.report_words_free, "550"),
    pro: parseSafeInt(cfg.report_words_pro, "850"),
    ultra: parseSafeInt(cfg.report_words_ultra, "1500"),
  };
  const reportSubcats = {
    free: parseSafeInt(cfg.report_subcats_free, "15"),
    pro: parseSafeInt(cfg.report_subcats_pro, "20"),
    ultra: parseSafeInt(cfg.report_subcats_ultra, "20"),
  };
  const reportTopItems = {
    free: 0, // Free plan: no individual item descriptions
    pro: parseSafeInt(cfg.report_top_items_pro, "10"),
    ultra: parseSafeInt(cfg.report_top_items_ultra, "10"),
  };

  const channel: AiUsageChannel = taskType === "report" ? "report" : "parse";
  let safeMaxTokens: number;
  if (taskType === "report") {
    safeMaxTokens = capRequestOutputTokens(
      plan,
      "report",
      reportMaxTokens[plan] || 3500,
    );
  } else {
    const raw = maxPerRequest[plan] || 1024;
    safeMaxTokens = capRequestOutputTokens(plan, "parse", raw);
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const aiModel = genAI.getGenerativeModel({
    model: modelName,
    generationConfig: {
      temperature: taskType === "report" ? 0.7 : 0.3,
      maxOutputTokens: safeMaxTokens,
    },
  });

  const groqApiKey = cfg.groq_api_key || "";
  const fireworksApiKey = cfg.fireworks_api_key || env.FIREWORKS_API_KEY || "";
  const nvidiaApiKey = cfg.nvidia_api_key || env.NVIDIA_API_KEY || "";

  return {
    aiModel,
    modelName,
    apiKey,
    apiKey2,
    groqApiKey,
    fireworksApiKey,
    nvidiaApiKey,
    reportProvider,
    reportKeySlot,
    tokenLimit: tokenLimits[plan] || 50000,
    dailyLimit: dailyLimits[plan] || 10,
    maxPerRequest: maxPerRequest[plan] || 512,
    canUseAnalysis,
    canUseParse,
    freeTokenLimit: tokenLimits.free,
    proTokenLimit: tokenLimits.pro,
    // Report-specific config
    reportTargetWords: reportWords[plan] || 550,
    reportSubcatsLimit: reportSubcats[plan] || 15,
    reportTopItemsLimit: reportTopItems[plan] || 0,
    // Full cfg for dynamic routing resolution
    cfg,
  };
}

// Legacy parse functions have been removed.

/**
 * The user's active business and its categories, for scoring a parse in business mode. A
 * failure loads nothing rather than blocking the parse.
 */
export const aiRouter = router({
  // ─── Voice Settings ───

  // ─── Parse Expense (New Pipeline) ───
  parseExpense: aiProcedure
    .input(
      z.object({
        text: z.string(),
        model: z.enum(["flash", "pro", "ultra", "gemma"]).default("flash"),
        skipClarification: z.boolean().optional(),
        inputChannel: z.enum(["text", "voice"]).default("text"),
        voiceModelUsed: z.string().optional(),
        sttTokensUsed: z.number().optional(),
        partialBooking: z.boolean().optional(),
        skipRestatementClarification: z.boolean().optional(),
        clientRequestId: z.string().min(1).max(64).optional(),
        businessMode: z.boolean().optional(),
        recordedAt: z.string().max(40).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const startTime = Date.now();
      return readSentence({
        user: ctx.user,
        text: input.text,
        channel: input.inputChannel,
        partialBooking: input.partialBooking,
        skipRestatementClarification: input.skipRestatementClarification,
        requestKey: input.clientRequestId ? recordingKey(`parse:${input.inputChannel}`, input.clientRequestId) : undefined,
        businessMode: input.businessMode,
        skipClarification: input.skipClarification,
        ...(input.voiceModelUsed ? { stt: { model: input.voiceModelUsed, tokensUsed: input.sttTokensUsed ?? 0, seconds: 0 } } : {}),
        startedAt: startTime,
        recordedAt: input.recordedAt,
      });
    }),

  // ─── Get User Limits (Voice, AI) ───
  getUserLimits: authedProcedure.query(async ({ ctx }) => {
    const cfg = await getSystemSettings();
    const voiceLimits: Record<string, number> = {
      free: parseInt(cfg.voice_limit_free || "300"),
      pro: parseInt(cfg.voice_limit_pro || "1800"),
      ultra: parseInt(cfg.voice_limit_ultra || "0"),
    };

    const voicePerReq: Record<string, number> = {
      free: parseInt(cfg.voice_per_req_free || "60"),
      pro: parseInt(cfg.voice_per_req_pro || "180"),
      ultra: parseInt(cfg.voice_per_req_ultra || "300"),
    };

    // One voice month for every path: the Cairo calendar month the usage rows are keyed by
    // (api/services/entitlements/voice.ts#voiceMonth). The subscription-day cycle that used to be
    // computed here was never what the count read.
    const usedVoiceSeconds = await getVoiceSecondsThisMonth(ctx.user.id, ctx.user.type);
    const voiceLimit = planValue(voiceLimits, ctx.user.plan, 300);
    const recording = await getRecordingUsage(ctx.user);
    const limits = recordingLimits(cfg, ctx.user);
    const aiBudget = await getAiBudget(ctx.user, "parse", cfg, {
      recordingQuality: true,
      recordingBudget: { limit: limits.tokens, used: recording.chargedTokens + recording.reservedTokens },
    });
    // offline_limit_<plan>; Ultra used to read Pro's value because it had no key.
    const offlineLimit = planNumber(cfg, ctx.user.plan, "offline_limit");

    return {
      ai: {
        limit: aiBudget.limit,
        used: aiBudget.used,
        remaining: aiBudget.remaining,
        maxPerRequest: aiBudget.perRequestMax,
      },
      recording: { ...recording, limits, resetDate: businessMonthRange().endExclusive.toISOString() },
      voice: {
        limit: voiceLimit,
        used: usedVoiceSeconds,
        remaining:
          voiceLimit > 0 ? Math.max(0, voiceLimit - usedVoiceSeconds) : -1,
        resetDate: businessMonthRange().endExclusive.toISOString(),
        maxPerRequest: planValue(voicePerReq, ctx.user.plan, 60),
      },
      offline: {
        limit: offlineLimit,
      },
      goals: {
        limit: planNumber(cfg, ctx.user.plan, "goals_active_limit"),
      },
      commitments: {
        limit: planNumber(cfg, ctx.user.plan, "commitments_active_limit"),
      },
      capture: {
        monthlyLimit: planNumber(cfg, ctx.user.plan, "capture_monthly_limit"),
        devicesLimit: planNumber(cfg, ctx.user.plan, "capture_devices"),
      },
    };
  }),

  // ─── Speech-to-Text via Gemini ───
  speechToText: aiProcedure
    .input(
      z.object({
        audioBase64: z.string(),
        mimeType: z.string().default("audio/webm"),
        durationSeconds: z.number().default(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Size, media type and duration are settled by the shared gate below, which runs
      // once the cycle's usage is known. Everything this endpoint used to do inline is
      // still done — the point of moving it is that `parseVoiceExpense` now does the
      // same things, in the same order, from the same source.

      // Voice usage is counted per Cairo calendar month, the same month parseVoiceExpense and
      // getUserLimits count (voiceMonth).
      const usedSeconds = await getVoiceSecondsThisMonth(ctx.user.id, ctx.user.type);

      // Get voice limits from settings
      const cfg = await getSystemSettings();
      const voiceLimits = resolveVoiceLimits(cfg, ctx.user.plan || "free");
      const limit = voiceLimits.monthly;

      const voiceVerdict = checkVoiceIntake({
        plan: ctx.user.plan || "free",
        mimeType: input.mimeType,
        audioBase64: input.audioBase64,
        claimedDurationSeconds: input.durationSeconds,
        usedSeconds,
        limits: voiceLimits,
      });

      if (!voiceVerdict.allowed) {
        const limitKind =
          voiceVerdict.reason === "monthly_limit_reached" || voiceVerdict.reason === "monthly_limit_exceeded"
            ? "voice_seconds"
            : voiceVerdict.reason === "per_request_limit"
              ? "voice_duration"
              : undefined;
        throw new TRPCError({
          code:
            voiceVerdict.reason === "payload_too_large" ||
            voiceVerdict.reason === "unsupported_media_type"
              ? "BAD_REQUEST"
              : "FORBIDDEN",
          message: voiceVerdict.message || "لا يمكن معالجة هذا التسجيل الآن.",
          ...(limitKind ? { cause: { limitKind } } : {}),
        });
      }

      // Reserved before the network call. The estimate is shared, so the two endpoints
      // cannot charge different amounts for the same recording.
      await assertAiBudget(
        ctx.user,
        "speech",
        estimateSpeechTokens(input.audioBase64, voiceVerdict.billableSeconds),
      );

      // The console's speech settings for this plan, then its fallback model (api/lib/speech-routes.ts).
      const speechRoutes = resolveSpeechRoutes(cfg, ctx.user.plan);

      const cleanMimeType = input.mimeType.split(";")[0];
      const sttMode = cfg.stt_processing_mode || "standard";

      // Remove base64 data URI prefix if present (Gemini expects raw base64 string)
      const pureBase64 = input.audioBase64.includes(",")
        ? input.audioBase64.split(",")[1]
        : input.audioBase64;

      let result = null;
      let lastError = "Unknown error";

      for (const route of speechRoutes) {
        try {
          result = await runSTTPipeline(pureBase64, cleanMimeType, route.apiKey, route.model, sttMode);
          break;
        } catch (e: any) {
          lastError = e.message;
          speechLog.warn({ event: "speech.route_failed", provider: route.provider, model: route.model }, "Speech route failed");
        }
      }

      if (!result) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "فشل تحويل الصوت: " + lastError,
        });
      }

      const currentMonthStr = voiceMonth();
      // Track voice usage
      try {
        await db.insert(voiceUsage).values({
          userId: ctx.user.id,
          userType: ctx.user.type,
          // Charged on what the gate measured, not on the client's claim, so the quota
          // is consumed in the same units it is enforced in.
          durationSeconds: voiceVerdict.billableSeconds,
          month: currentMonthStr,
          source: "gemini_stt",
        });
      } catch (insertErr) {
        console.error("Failed to insert voice usage:", insertErr);
      }

      // Track tokens
      if (result.tokensUsed > 0) {
        await trackTokens(
          ctx.user.id,
          ctx.user.type,
          result.tokensUsed,
          "speech",
        );
      }
      // Speech is billed on the audio sent; the provider reports it as one count.
      recordModelCalls(ctx.user, "speech", undefined, {
        model: result.modelUsed,
        tokens: result.tokensUsed,
        providerSlug: isGroqModel(result.modelUsed) ? "groq" : "gemini",
      });

      const remaining =
        limit > 0
          ? Math.max(0, limit - usedSeconds - input.durationSeconds)
          : -1;

      return {
        text: result.text,
        tokensUsed: result.tokensUsed,
        modelUsed: result.modelUsed,
        remainingSeconds: remaining,
        remainingFormatted:
          remaining >= 0
            ? `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`
            : "غير محدود",
      };
    }),

  // ─── STT + Parse Combined (Best Performance) ───
  parseVoiceExpense: aiProcedure
    .input(
      z.object({
        partialBooking: z.boolean().optional(),
        skipRestatementClarification: z.boolean().optional(),
        clientRequestId: z.string().min(1).max(64).optional(),
        audioBase64: z.string(),
        mimeType: z.string().default("audio/webm"),
        durationSeconds: z.number().default(0),
        model: z.enum(["flash", "pro", "ultra", "gemma"]).default("flash"),
        /** The same switch the typed entry sends: file this recording under the user's business. */
        businessMode: z.boolean().optional(),
        recordedAt: z.string().max(40).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const startTime = Date.now();
      
      // Everything that can refuse this request runs BEFORE anything is bought.
      //
      // What stood here checked the payload size, computed `usedSeconds`, and then never
      // compared it to anything; read `voice_limit_free` for every plan, so a Pro
      // subscription bought no extra seconds on the endpoint the app actually calls;
      // trusted `durationSeconds` from the client, so sending 0 made the quota free; and
      // asserted the AI budget only after the transcription had already been paid for.
      //
      // `speechToText` did all four correctly. There is now one policy instead of two
      // — see api/lib/voice-intake-gate.ts.
      const key = recordingKey("voice-note", input.clientRequestId);
      const cleanMimeType = input.mimeType.split(";")[0];
      const pureBase64 = input.audioBase64.includes(",") ? input.audioBase64.split(",")[1] : input.audioBase64;
      const payload = {
        digest: recordingPayloadDigest(cleanMimeType.toLowerCase(), pureBase64, input.durationSeconds,
          Boolean(input.businessMode), Boolean(input.partialBooking),
          ...(input.skipRestatementClarification ? [true] : [])),
      };
      if (input.clientRequestId) {
        const reply = await getRecordingReply(ctx.user, key, payload);
        if (reply) return reply;
      }
      const cfg = await getSystemSettings();
      const usedSeconds = await getVoiceSecondsThisMonth(ctx.user.id, ctx.user.type);
      const voiceVerdict = checkVoiceIntake({
        plan: ctx.user.plan || "free",
        mimeType: input.mimeType,
        audioBase64: input.audioBase64,
        claimedDurationSeconds: input.durationSeconds,
        usedSeconds,
        limits: resolveVoiceLimits(cfg, ctx.user.plan || "free"),
      });

      if (!voiceVerdict.allowed) {
        const limitKind =
          voiceVerdict.reason === "monthly_limit_reached" || voiceVerdict.reason === "monthly_limit_exceeded"
            ? "voice_seconds"
            : voiceVerdict.reason === "per_request_limit"
              ? "voice_duration"
              : undefined;
        throw new TRPCError({
          code:
            voiceVerdict.reason === "payload_too_large" ||
            voiceVerdict.reason === "unsupported_media_type"
              ? "BAD_REQUEST"
              : "FORBIDDEN",
          message: voiceVerdict.message || "لا يمكن معالجة هذا التسجيل الآن.",
          ...(limitKind ? { cause: { limitKind } } : {}),
        });
      }

      // The recording must be permitted before paying for transcription.
      assertSentenceAllowed(ctx.user, cfg);

      const estimated = estimateSpeechTokens(input.audioBase64, voiceVerdict.billableSeconds);
      const speechAttemptBudget = Math.max(estimated, Math.ceil(voiceVerdict.billableSeconds * 32) + 256);
      await assertAiBudget(
        ctx.user,
        "speech",
        estimated,
        cfg,
        { recordingBudget: { limit: recordingLimits(cfg, ctx.user).tokens, used: 0 } },
      );

      // The same speech settings as `ai.speechToText`: this plan's service, model and key, then the fallback model.
      const speechRoutes = resolveSpeechRoutes(cfg, ctx.user.plan);
      const speechAdmission = await reserveRecording(
        ctx.user, key, cfg, () => ({ reservedTokens: speechAttemptBudget * Math.max(1, speechRoutes.length), plan: null }), new Date(startTime), payload,
      );
      if (speechAdmission.reply) return speechAdmission.reply;
      const speechLease = speechAdmission.lease;
      let speechTokens = 0;
      let speechAttempts = 0;

      const transcribe = async (route: SpeechRoute) => {
        const { model, apiKey, provider: providerSlug } = route;
        const started = Date.now();
        if (!apiKey) throw new Error("STT provider unavailable");
        const attempt = ++speechAttempts;
        const usage = { userId: ctx.user.id, userType: ctx.user.type, channel: "speech", providerSlug, modelId: model };
        try {
          const result = await runSTTPipeline(pureBase64, cleanMimeType, apiKey, model, "standard");
          speechTokens += result.tokensUsed || estimated;
          const inputTokens = result.inputTokens || (result.tokensUsed ? 0 : estimated);
          void recordAiLedger({ ...usage, promptTokens: inputTokens,
            completionTokens: Math.max(result.outputTokens, result.tokensUsed - inputTokens), cachedTokens: result.cachedTokens,
            latencyMs: Date.now() - started, metadata: { attempt, estimated: result.tokensUsed === 0 } });
          return result;
        } catch (error) {
          // An HTTP error is an answer nobody is billed for; anything else (a timeout, a dropped connection) may have been
          // paid, so it keeps the reserved estimate.
          const status = (error as { status?: unknown }).status;
          const refused = typeof status === "number" && status >= 400;
          const promptTokens = refused ? 0 : speechAttemptBudget;
          speechTokens += promptTokens;
          void recordAiLedger({ ...usage, promptTokens, completionTokens: 0, httpStatus: refused ? status : 0,
            latencyMs: Date.now() - started, finishReason: "failed", metadata: { attempt, estimated: !refused } });
          throw error;
        }
      };

      let sttResult: Awaited<ReturnType<typeof transcribe>> | null = null;
      for (const route of speechRoutes) {
        try {
          sttResult = await transcribe(route);
          break;
        } catch {
          // The next route; every paid attempt is already on the ledger.
        }
      }
      if (!sttResult) {
        await settleRecording(speechLease, chargedOnce(speechLease, speechTokens));
        throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "مش قادرين نسمع التسجيل دلوقتي. جرّب كمان شوية." });
      }

      const transcribedText = sttResult.text;

      if (!transcribedText || transcribedText.trim() === "") {
        await settleRecording(speechLease, chargedOnce(speechLease, speechTokens));
        throw new TRPCError({ code: "BAD_REQUEST", message: "لم نتمكن من سماع شيء. حاول مرة أخرى." });
      }

      const sttProvider = isGroqModel(sttResult.modelUsed) ? "groq" : "gemini";
      void recordAICostMetric({
        userId: ctx.user.id,
        userType: ctx.user.type,
        channel: "speech",
        plan: ctx.user.plan || "free",
        intentKind: "stt",
        model: sttResult.modelUsed,
        inputTokens: sttResult.inputTokens,
        outputTokens: sttResult.outputTokens,
        totalTokens: speechTokens,
        embeddingCalls: 0,
        llmCalls: speechAttempts,
        toolCalls: 0,
        latencyMs: Date.now() - startTime,
        metadata: { durationSeconds: voiceVerdict.billableSeconds, claimedDurationSeconds: input.durationSeconds, mimeType: cleanMimeType, provider: sttProvider },
      });
      // The same logical request now reserves the reading stage.
      const parsed = await readSentence({
        user: ctx.user,
        text: transcribedText,
        channel: "voice",
        partialBooking: input.partialBooking,
        skipRestatementClarification: input.skipRestatementClarification,
        businessMode: input.businessMode,
        skipClarification: false,
        stt: { model: sttResult.modelUsed, tokensUsed: speechTokens, seconds: voiceVerdict.billableSeconds },
        startedAt: startTime,
        recordedAt: input.recordedAt,
        gateChecked: true,
        reservation: speechLease,
      });

      // Charge monthly voice seconds only once the reading succeeded (retries of the completed key replay above).
      try {
        await db.insert(voiceUsage).values({
          userId: ctx.user.id,
          userType: ctx.user.type,
          // The duration the gate CHARGED, not the one the client claimed — enforcing
          // the quota on one number and consuming it with another is how a client
          // sending 0 transcribed for free indefinitely.
          durationSeconds: voiceVerdict.billableSeconds,
          month: voiceMonth(),
          source: "gemini_stt",
        });
      } catch (e) {}

      return parsed;
    }),

  // ─── Financial Copilot: Personal Learning ───
  learnWord: authedProcedure
    .input(
      z.object({
        word: z.string(),
        category: z.string(),
        subCategory: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Upsert into user_dictionaries
      await db
        .insert(userDictionaries)
        .values({
          userId: ctx.user.id,
          userType: ctx.user.type,
          word: input.word.trim().toLowerCase(),
          category: input.category,
          subCategory: input.subCategory || "عام",
        })
        .onDuplicateKeyUpdate({
          set: {
            category: input.category,
            subCategory: input.subCategory || "عام",
          },
        });
      return { success: true };
    }),

  // ─── Financial Copilot: Monthly Insights ───
  generateMonthlyInsights: aiProcedure
    .input(
      z.object({
        month: z.string(),
        model: z.enum(["flash", "pro", "ultra", "gemma"]).default("flash"),
        forceRefresh: z.boolean().optional().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // The report is written, and kept, in the app's language (decision 0088): each language has its own row.
      const language = ctx.language ?? "ar";
      const userProfile = await getSmartProfile(ctx.user.id, ctx.user.type);
      const salaryDay = Number((userProfile.financialInfo as any).salaryDay) || 0;

      // The month and the one before it as Cairo days, from payday to payday when there is one (golden rule 6).
      const period = reportPeriod(input.month, salaryDay);
      const startDate = period.current.startUtc;
      const endDate = period.current.endUtc;
      const prevStart = period.previous.startUtc;
      const prevEnd = period.previous.endUtc;
      const daysInMonth = period.days;
      const today = new Date();
      const todayDay = businessDateKey(today);
      const isClosedMonth = todayDay > period.current.endDay;
      const isRunningMonth = todayDay >= period.current.startDay && todayDay <= period.current.endDay;

      // Check if we already have a cached non-fallback summary for this specific month & language
      const existingSummary = await db
        .select()
        .from(aiSummaries)
        .where(
          and(
            eq(aiSummaries.userId, ctx.user.id),
            eq(aiSummaries.userType, ctx.user.type),
            eq(aiSummaries.period, monthlySummaryPeriod(language)),
            eq(aiSummaries.periodValue, input.month),
          ),
        )
        .limit(1);

      const savedRow = existingSummary[0];
      const savedIsReal = Boolean(savedRow && savedRow.model !== "backend");
      const savedAfterClose = Boolean(
        savedRow?.createdAt && savedRow.createdAt.getTime() >= endDate.getTime(),
      );

      if (savedRow && savedIsReal && !input.forceRefresh && (!isClosedMonth || savedAfterClose)) {
        let trace: unknown = null;
        try {
          const parsed = JSON.parse(savedRow.content);
          trace = parsed?.ai_trace ?? null;
        } catch {
          trace = null;
        }
        return {
          insights: savedRow.content,
          cached: true,
          model: savedRow.model,
          trace,
        };
      }

      // ── 0. Rate Limiting Foundation (Reports Generation Limits) ──
      // One report per closed month is free of the wait (including when an earlier mid-month draft existed before
      // the month closed); switching language or upgrading to a higher plan is also free. The wait applies only to
      // remaking a month that already has a paid report in this language at the same (or higher) plan.
      const planRank = (plan: string | undefined): number =>
        plan === "ultra" ? 2 : plan === "pro" ? 1 : 0;
      const shouldEnforceWait =
        savedIsReal && (!isClosedMonth || savedAfterClose);

      if (shouldEnforceWait && savedRow) {
        let savedPlan = "free";
        try {
          const parsed = JSON.parse(savedRow.content);
          if (typeof parsed?.ai_trace?.plan === "string") savedPlan = parsed.ai_trace.plan;
        } catch {
          savedPlan = "free";
        }
        if (planRank(ctx.user.plan) <= planRank(savedPlan)) {
          const allowedDays = reportWaitDays(await getSystemSettings(), ctx.user.plan);
          const daysSinceLast =
            (Date.now() - (savedRow.createdAt?.getTime() || 0)) /
            (1000 * 3600 * 24);

          if (allowedDays > 0 && daysSinceLast < allowedDays) {
            throw new TRPCError({
              code: "TOO_MANY_REQUESTS",
              message: reportWaitMessage(Math.ceil(allowedDays - daysSinceLast)),
            });
          }
        }
      }

      // ── 1. Backend Preprocessing (saves 80% tokens) ──
      const semanticReportFacts = await buildMonthlyReportFactsPack(
        {
          userId: ctx.user.id,
          userType: ctx.user.type,
          salaryDay,
        },
        input.month,
        {
          forceLive: input.forceRefresh,
          skipCache: input.forceRefresh,
        },
      ).catch((error: unknown) => {
        console.warn(
          "[Monthly Report Semantic Facts] failed",
          error instanceof Error ? error.message : String(error),
        );
        return null;
      });

      // Confirmed personal ledger rows only (matches the finance layer and Home)
      const personalConfirmed = and(
        eq(expenses.userId, ctx.user.id),
        eq(expenses.userType, ctx.user.type),
        or(isNull(expenses.businessId), eq(expenses.businessId, 0)),
        eq(expenses.status, "confirmed"),
      );

      // Current month expenses
      const userExpenses = await db
        .select()
        .from(expenses)
        .where(
          and(
            personalConfirmed,
            gte(expenses.date, startDate),
            lt(expenses.date, endDate),
          ),
        );

      if (userExpenses.length === 0) {
        return {
          insights: JSON.stringify({
            response_text: translateText(
              "مفيش مصاريف مسجلة الشهر ده لسه. ابدأ سجل وهنحللك كل حاجة! 💰",
              language,
            ),
            alerts: [],
            personality_flag: "new_user",
            data_table: null,
          }),
          cached: false,
          model: "backend",
        };
      }

      // Previous month for comparison + first recorded day (skip comparison when previous month is partial)
      const [prevExpenses, firstDay] = await Promise.all([
        db
          .select()
          .from(expenses)
          .where(
            and(
              personalConfirmed,
              gte(expenses.date, prevStart),
              lt(expenses.date, prevEnd),
            ),
          ),
        firstRecordedDay({ userId: ctx.user.id, userType: ctx.user.type }),
      ]);

      const elapsedDays = isRunningMonth
        ? Math.min(daysInMonth, Math.max(1, daysBetween(period.current.startDay, todayDay) + 1))
        : isClosedMonth
          ? daysInMonth
          : 0;
      const previousPartial = !firstDay || firstDay > period.previous.startDay;
      // When the month is still running, compare only against the same number of elapsed days of the previous period.
      const prevCompareCutoff =
        isRunningMonth && elapsedDays > 0 && elapsedDays < daysInMonth
          ? (() => {
              const candidate = addDays(period.previous.startDay, elapsedDays - 1);
              return candidate > period.previous.endDay ? period.previous.endDay : candidate;
            })()
          : period.previous.endDay;
      const prevCompareExpenses =
        isRunningMonth && elapsedDays < daysInMonth
          ? prevExpenses.filter((e) => businessDateKey(e.date) <= prevCompareCutoff)
          : prevExpenses;

      const previousAiAttributes = userProfile.aiInferredAttributes;
      const behaviorSnapshot = buildBehaviorSnapshot(
        userExpenses,
        prevCompareExpenses,
        userProfile,
        { comparePrevious: !previousPartial },
      );
      const reportPersonalizationContext = buildReportPersonalizationContext(
        userProfile,
        behaviorSnapshot,
      );
      const personalCtx = buildPersonalContext(userProfile);
      const familyReportContext = buildFamilyReportContext(personalCtx);
      const personalContextForClassification =
        buildPersonalContextPrompt(personalCtx);

      // Financial month context — salary day awareness for AI reports
      let financialMonthContext = "";
      if (salaryDay > 0) {
        const { buildFinancialMonthPrompt } =
          await import("./services/financial-month");
        financialMonthContext = buildFinancialMonthPrompt(
          salaryDay,
          input.month,
        );
      }

      // ── 2. Backend Calculations (shared financialBucket, personal confirmed ledger only) ──
      const spendingRows = userExpenses.filter((e) => financialBucket(e) === "expense");
      const incomeRows = userExpenses.filter((e) => financialBucket(e) === "income");
      const prevSpendingRows = prevCompareExpenses.filter((e) => financialBucket(e) === "expense");

      const totalExpense = spendingRows.reduce((s, e) => s + Number(e.amount), 0);
      const totalIncome = incomeRows.reduce((s, e) => s + Number(e.amount), 0);
      const prevTotal = prevSpendingRows.reduce((s, e) => s + Number(e.amount), 0);
      const dailyAvg = Math.round(totalExpense / Math.max(1, elapsedDays || daysInMonth));

      // Category breakdown
      const byCategory: Record<string, number> = {};
      spendingRows.forEach((e) => {
        byCategory[e.category] =
          (byCategory[e.category] || 0) + Number(e.amount);
      });
      const sortedCats = Object.entries(byCategory).sort((a, b) => b[1] - a[1]);
      const topCategory = sortedCats[0];
      const topCategoryPercent =
        topCategory && totalExpense > 0
          ? Math.round((topCategory[1] / totalExpense) * 100)
          : 0;

      // ── Subcategory breakdown (PRIMARY focus for reports) ──
      const bySubCategory: Record<string, { amount: number; mainCat: string }> =
        {};
      spendingRows.forEach((e) => {
        const subKey =
          e.subCategory && e.subCategory !== "عام"
            ? `${e.category} > ${e.subCategory}`
            : e.category;
        if (!bySubCategory[subKey])
          bySubCategory[subKey] = { amount: 0, mainCat: e.category };
        bySubCategory[subKey].amount += Number(e.amount);
      });
      const sortedSubs = Object.entries(bySubCategory).sort(
        (a, b) => b[1].amount - a[1].amount,
      );
      const topSubCategories = sortedSubs.map(([name, data]) => ({
        name,
        amount: data.amount,
        mainCat: data.mainCat,
        percent:
          totalExpense > 0 ? Math.round((data.amount / totalExpense) * 100) : 0,
      }));

      // Previous month category comparison (equal days when running; omitted when previous month is partial)
      const prevByCategory: Record<string, number> = {};
      prevSpendingRows.forEach((e) => {
        prevByCategory[e.category] =
          (prevByCategory[e.category] || 0) + Number(e.amount);
      });
      const canComparePrevious = !previousPartial && prevTotal > 0;
      const catChanges: Array<{
        cat: string;
        current: number;
        prev: number;
        changePercent: number;
      }> = [];
      for (const [cat, amount] of sortedCats) {
        const prev = prevByCategory[cat] || 0;
        const change =
          canComparePrevious && prev > 0
            ? Math.round(((amount - prev) / prev) * 100)
            : 0;
        catChanges.push({ cat, current: amount, prev, changePercent: change });
      }

      // Monthly change (equal days for a running month; null/0 when previous period was partial)
      const monthlyChange = canComparePrevious
        ? Math.round(((totalExpense - prevTotal) / prevTotal) * 100)
        : 0;

      // ── 3. Financial Personality Detection (Backend) ──
      const flexCats = [...DISCRETIONARY_CATEGORIES];
      const currentFlexSpend = sortedCats
        .filter(([k]) => flexCats.includes(k))
        .reduce((s, [, v]) => s + v, 0);
      const flexPercent =
        totalExpense > 0
          ? Math.round((currentFlexSpend / totalExpense) * 100)
          : 0;
      let personality = "balanced";
      if (flexPercent > 45) personality = "impulsive";
      else if (flexPercent < 15 && totalExpense > 0)
        personality = "conservative";
      if (canComparePrevious && monthlyChange > 30) personality = "stressed";

      // ── 4. Smart Alerts (Backend) ──
      const alerts: string[] = [];
      if (topCategory && topCategoryPercent > 60) {
        alerts.push(translateText(`⚠️ ${topCategory[0]} واخد ${topCategoryPercent}% من مصاريفك الشهر ده: بند واحد شايل أغلب الصرف`, language));
      }
      if (canComparePrevious && monthlyChange > 20)
        alerts.push(translateText(`📈 مصاريفك زادت ${monthlyChange}% عن الشهر اللي فات`, language));
      if (canComparePrevious && monthlyChange < -15)
        alerts.push(translateText(`✅ أحسنت! مصاريفك قلت ${Math.abs(monthlyChange)}% عن الشهر اللي فات`, language));

      const comparisonIncome =
        totalIncome > 0
          ? totalIncome
          : Number(
              userProfile.financialInfo.averageMonthlyIncome ||
                userProfile.legacy.monthlyIncome ||
                0,
            );
      const incomeRatio =
        comparisonIncome > 0
          ? Math.round((totalExpense / comparisonIncome) * 100)
          : null;
      const savingsRate =
        incomeRatio !== null && incomeRatio <= 100
          ? 100 - incomeRatio
          : null;

      if (incomeRatio && incomeRatio > 90)
        alerts.push(translateText(`🚨 صرفت ${incomeRatio}% من دخلك - خطر على الميزانية!`, language));
      if (incomeRatio && incomeRatio < 50 && totalExpense > 0)
        alerts.push(translateText(`💰 مذهل! أنت بتوفر أكتر من نص دخلك.`, language));

      // ── 4.5. Perfect AI Mimicry & Memory (Recurring, Pattern, Forecast) ──
      // Recurring Detection (Bills & Subscriptions)
      const recurringBills: string[] = [];
      const billCategories = ["فواتير", "اشتراكات", "سكن"];
      const currentBills = spendingRows.filter(
        (e) =>
          billCategories.includes(e.category) ||
          (e.subCategory && e.subCategory.includes("اشتراك")),
      );
      const prevBills = prevExpenses.filter(
        (e) =>
          financialBucket(e) === "expense" &&
          (billCategories.includes(e.category) ||
            (e.subCategory && e.subCategory.includes("اشتراك"))),
      );

      prevBills.forEach((pb) => {
        // Check if a similar bill was paid this month (by category/description match)
        const isPaid = currentBills.some(
          (cb) =>
            cb.category === pb.category &&
            (cb.description === pb.description ||
              Math.abs(Number(cb.amount) - Number(pb.amount)) < 50),
        );
        if (!isPaid && !recurringBills.some((r) => r.includes(pb.category))) {
          recurringBills.push(
            `${pb.description || pb.category} (~${pb.amount} ج.م)`,
          );
        }
      });

      // Pattern Memory
      const prevFlexSpend = prevSpendingRows
        .filter((e) => flexCats.includes(e.category))
        .reduce((s, e) => s + Number(e.amount), 0);
      let patternMemory = "";
      if (canComparePrevious && prevFlexSpend > 0) {
        if (currentFlexSpend > prevFlexSpend + 100) {
          patternMemory = `تنبيه نمط سلوكي: إنفاق المستخدم على "الرفاهيات" (المطاعم/التسوق) ارتفع هذا الشهر بشكل ملحوظ مقارنة بالشهر الماضي (${currentFlexSpend} ج.م مقابل ${prevFlexSpend} ج.م).`;
        } else if (currentFlexSpend < prevFlexSpend - 100) {
          patternMemory = `نمط إيجابي: المستخدم نجح في تقليل إنفاقه على "الرفاهيات" بشكل ممتاز مقارنة بالشهر الماضي (${currentFlexSpend} ج.م مقابل ${prevFlexSpend} ج.م).`;
        } else {
          patternMemory = `نمط مستقر: إنفاق المستخدم على "الرفاهيات" شبه ثابت حول مستوى ${currentFlexSpend} ج.م.`;
        }
      }

      // Financial Forecasting
      let forecast = "";
      // Only forecast while the month is running: today's Cairo day counted from the month's first day (payday).
      if (isRunningMonth && elapsedDays > 0) {
        const currentDay = elapsedDays;
        const runRate = Math.round((totalExpense / currentDay) * daysInMonth);
        if (comparisonIncome > 0) {
          if (runRate > comparisonIncome && totalExpense > 0) {
            const runwayDays = Math.floor(
              comparisonIncome / (totalExpense / currentDay),
            );
            forecast = `تحذير سيولة (Burn Rate): استمرار الإنفاق بهذا المعدل سيؤدي إلى نفاد الميزانية المتبقية في يوم ${runwayDays} من الشهر (الاستهلاك المتوقع ${runRate}، الدخل ${comparisonIncome}).`;
          } else {
            const projectedSavings = comparisonIncome - runRate;
            forecast = `توقع مالي آمن: المعدل الحالي ممتاز، المتوقع بنهاية الشهر توفير حوالي ${projectedSavings} ج.م.`;
          }
        }
      }

      // ── 5. Build summary for AI (DYNAMIC per plan - controlled from dashboard) ──
      // Get report config from the client (set in getAiClient based on admin dashboard settings)
      let reportTargetWords = 550;
      let reportSubcatsLimit = 15;
      let reportTopItemsLimit = 0;
      let aiModel: any;
      let reportProvider = "gemini";
      let reportApiKey = env.GEMINI_API_KEY;
      let groqApiKey = "";
      let fireworksApiKey = "";
      let nvidiaApiKey = "";
      let modelName = "backend";
      let aiResponseLength = "medium";
      let aiFocus = "balanced";
      /** Why the report is the basic one: only "tokens" is the user's own limit. */
      let basicReportReason: "tokens" | "unavailable" = "unavailable";
      let aiSystemPrompt =
        "[Persona] مستشار مالي مصري ذكي ومتعاطف. لغتك عامية مصرية راقية ومبسطة، وتتحدث وكأنك إنسان حقيقي.\n[Rules]\n1. لا تستخدم العناوين الآلية (مثل التطبيع أو السببية).\n2. واجه المستخدم بالأرقام الحقيقية.\n3. قدم نصائح عملية مصممة خصيصاً للمستخدم بناءً على سلوكه المالي.";
      let aiAdvancedInstructions = "";
      let aiReportStructureOverride = "";

      try {
        const client = await getAiClient("report", ctx.user.plan);
        if (!client.canUseAnalysis) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "التحليلات الشهرية بالذكاء الاصطناعي غير متاحة في خطتك الحالية.",
          });
        }
        aiModel = client.aiModel;
        modelName = client.modelName;
        reportProvider = client.reportProvider || "gemini";
        reportApiKey = client.apiKey;
        groqApiKey = client.groqApiKey;
        fireworksApiKey = client.fireworksApiKey;
        nvidiaApiKey = client.nvidiaApiKey;
        reportTargetWords = client.reportTargetWords;
        reportSubcatsLimit = client.reportSubcatsLimit;
        reportTopItemsLimit = client.reportTopItemsLimit;

        const settings = await getSystemSettings();
        if (settings.ai_response_length) aiResponseLength = settings.ai_response_length;
        if (settings.ai_focus) aiFocus = settings.ai_focus;
        if (settings.ai_system_prompt) aiSystemPrompt = settings.ai_system_prompt;
        if (settings.ai_advanced_instructions) aiAdvancedInstructions = settings.ai_advanced_instructions;
        if (settings.ai_report_structure_override) aiReportStructureOverride = settings.ai_report_structure_override;

        if (semanticReportFacts) {
          reportTargetWords = Math.min(Math.max(reportTargetWords, 220), 420);
          reportSubcatsLimit = Math.min(reportSubcatsLimit, 8);
          reportTopItemsLimit = 0;
          aiResponseLength = "short";
          aiFocus = "statistics";
          const factPromptSuffix =
            "\nاكتب تقريرا شهريا مختصرا ودقيقا من الحقائق المرسلة فقط، ولا تخترع أي رقم.";
          aiSystemPrompt = (settings.ai_system_prompt || aiSystemPrompt) + factPromptSuffix;
          const factInstructions =
            "- استخدم SEMANTIC_REPORT_FACTS فقط كمصدر للأرقام.\n- لا تقرب الأرقام المالية؛ انسخ القيم العشرية كما هي مثل 2337.5.\n- لا تطلب أدوات ولا بيانات إضافية.\n- اكتب توصيات عملية قصيرة مبنية على أعلى الفئات والصافي والأهداف إن وجدت.";
          aiAdvancedInstructions = settings.ai_advanced_instructions
            ? `${settings.ai_advanced_instructions}\n${factInstructions}`
            : factInstructions;
          if (!settings.ai_report_structure_override) {
            aiReportStructureOverride = "";
          }
        }

        // This month's general AI budget, with the person's own limit when the admin set one.
        const reportBudget = await getAiBudget(ctx.user, "report");
        if (reportBudget.limit > 0 && reportBudget.remaining <= 0) {
          aiModel = null;
          modelName = "backend";
          reportProvider = "backend";
          basicReportReason = "tokens";
        }
      } catch (e) {
        if (e instanceof TRPCError) throw e;
        // Without a client the plan's switch was never read, so a plan without AI analysis got the basic report
        // instead of being told it is not in the plan.
        const settings = await getSystemSettings();
        if (settings[`${ctx.user.plan || "free"}_ai_analysis`] === "false") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "التحليلات الشهرية بالذكاء الاصطناعي غير متاحة في خطتك الحالية.",
          });
        }
      }

      // ── Dynamic Data Feed (subcategories depth + item descriptions based on plan) ──
      const subCatSummary = topSubCategories
        .slice(0, reportSubcatsLimit)
        .map((s) => `${s.name}: ${s.amount}ج (${s.percent}%)`)
        .join(" | ");

      // Build a small evidence pack only. Never send a raw transaction dump to the report LLM.
      let topItemsContext = "";
      const reportEvidenceLimit = Math.min(
        reportTopItemsLimit,
        MONTHLY_REPORT_TRANSACTION_EVIDENCE_LIMIT,
      );
      if (reportEvidenceLimit > 0) {
        const expenseItems = spendingRows;
        const biggestLimit = Math.max(1, Math.ceil(reportEvidenceLimit / 2));
        // Top items by amount - locally anonymized and hard-capped as evidence.
        const biggestItems = [...expenseItems]
          .sort((a, b) => Number(b.amount) - Number(a.amount))
          .slice(0, biggestLimit)
          .map((e) =>
            redactSensitiveData(
              `${e.description || e.category}${e.subCategory && e.subCategory !== "عام" ? ` (${e.subCategory})` : ""}: ${e.amount}ج [${e.category}]`,
            ),
          );
        const recurringLimit = Math.max(0, reportEvidenceLimit - biggestItems.length);
        // Most recurring items - aggregated by description and hard-capped as evidence.
        const descFreq: Record<
          string,
          { count: number; total: number; cat: string; subCat: string }
        > = {};
        expenseItems.forEach((e) => {
          const key = e.description || e.category;
          if (!descFreq[key])
            descFreq[key] = {
              count: 0,
              total: 0,
              cat: e.category,
              subCat: e.subCategory || "عام",
            };
          descFreq[key].count++;
          descFreq[key].total += Number(e.amount);
        });
        const recurringItemsList = Object.entries(descFreq)
          .filter(([, v]) => v.count >= 2)
          .sort((a, b) => b[1].count - a[1].count)
          .slice(0, recurringLimit)
          .map(([name, v]) =>
            redactSensitiveData(
              `${name} (${v.subCat}): ${v.count} مرات، إجمالي ${v.total}ج [${v.cat}]`,
            ),
          );

        if (biggestItems.length > 0 || recurringItemsList.length > 0) {
          topItemsContext = `\n--- LIMITED_TRANSACTION_EVIDENCE: max_${MONTHLY_REPORT_TRANSACTION_EVIDENCE_LIMIT}_items ---`;
          if (biggestItems.length > 0)
            topItemsContext += `\nأكبر evidence محدود هذا الشهر: ${biggestItems.join(" | ")}`;
          if (recurringItemsList.length > 0)
            topItemsContext += `\nأنماط متكررة مجمعة: ${recurringItemsList.join(" | ")}`;
        }
      }

      const summaryForAI = `الشهر: ${input.month}
إجمالي المصاريف: ${totalExpense} ج.م | الدخل: ${comparisonIncome} ج.م
${canComparePrevious ? `تغير إجمالي المصاريف عن الشهر السابق: ${monthlyChange > 0 ? "+" : ""}${monthlyChange}%` : "لا توجد مقارنة مع الشهر السابق"}
أكبر بند إنفاق رئيسي: ${topCategory ? `${topCategory[0]} (${topCategoryPercent}%)` : "لا يوجد"}
تفاصيل الفئات الفرعية (الأكثر استهلاكاً): ${subCatSummary}
تغيرات الفئات عن الشهر السابق: ${catChanges
        .slice(0, 6)
        .map(
          (c) =>
            `${c.cat}: ${c.current}ج ${canComparePrevious && c.prev > 0 ? `(${c.changePercent > 0 ? "+" : ""}${c.changePercent}%)` : ""}`,
        )
        .join(" | ")}
متوسط الإنفاق اليومي الفعلي: ${dailyAvg} ج.م
الشخصية المالية التحليلية: ${personality}
عدد المعاملات: ${userExpenses.length}${topItemsContext}
---
الذكاء المالي المتقدم (Perfect Memory & Mimicry):
- ذاكرة الأنماط: ${patternMemory || "لا يوجد بيانات كافية للمقارنة التاريخية"}
- فواتير واشتراكات متوقعة قريباً: ${recurringBills.length > 0 ? recurringBills.join(" | ") : "لا يوجد فواتير معلقة مكتشفة بناءً على السجل السابق"}
- التوقع المالي المستقبلي (Forecasting): ${forecast || "غير متاح لعدم كفاية بيانات الدخل/الأيام"}`;

      // Server-computed percentages and comparisons passed to both the model and the number verifier
      const derivedReportFacts: Record<string, string | number> = {
        month: input.month,
        days_elapsed: elapsedDays,
        days_in_month: daysInMonth,
        total_expense: totalExpense,
        total_income: totalIncome,
        comparison_income: comparisonIncome,
        daily_average_expense: dailyAvg,
        discretionary_percent: `${flexPercent}%`,
        ...(topCategory ? { top_category_percent: `${topCategoryPercent}%`, top_category_amount: topCategory[1] } : {}),
        ...(incomeRatio !== null ? { income_spent_percent: `${incomeRatio}%` } : {}),
        ...(savingsRate !== null ? { savings_rate_percent: `${savingsRate}%` } : {}),
        ...(canComparePrevious
          ? {
              previous_period_expense: prevTotal,
              monthly_change_percent: `${monthlyChange > 0 ? "+" : ""}${monthlyChange}%`,
            }
          : {}),
      };
      const derivedFactsBlock = Object.entries(derivedReportFacts)
        .map(([k, v]) => `${k}: ${v}`)
        .join("\n");

      // ── 6. Try AI, fallback to backend ──
      const compactReportContext = [
        semanticReportFacts?.factsBlock ?? summaryForAI.slice(0, 1200),
        derivedFactsBlock,
        `user_name: ${userProfile.basicInfo.name || ctx.user.name || "SmartSpend user"}`,
        salaryDay > 0 ? `salary_day: ${salaryDay}` : "",
        financialMonthContext ? `financial_month: ${financialMonthContext.slice(0, 280)}` : "",
        familyReportContext ? `family_context: ${familyReportContext.slice(0, 300)}` : "",
        reportPersonalizationContext ? `personalization: ${reportPersonalizationContext.slice(0, 300)}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const personalizedSummaryForAI = compactReportContext;

      let responseJson: any;
      let reportEstimatedInputTokens = 0;
      let reportTotalTokens = 0;
      let reportLlmCalls = 0;
      let reportLatencyMs: number | null = null;
      const semanticNumber = (label: string): number | undefined => {
        const value = semanticReportFacts?.facts.find((fact) => fact.label === label)?.value;
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
      };

      // The admin's report models from the console, in its order. With none, the report settings below answer as they did.
      const reportTier = ctx.user.plan === "ultra" ? "ultra" : ctx.user.plan === "pro" ? "pro" : "free";
      const adminReportRoutes: LlmRoute[] = basicReportReason === "tokens"
        ? []
        : ((await resolveAdminRoutes("report", reportTier).catch(() => null))?.routes ?? []).map((route) => ({ ...route, protocol: asLlmProtocol(route.protocol) }));

      if (adminReportRoutes.length || (modelName !== "backend" && (aiModel || reportProvider === "groq" || isGroqModel(modelName)))) {
        try {
          const planId = asPlan(ctx.user.plan);
          const reportCostPolicy = resolveAICostPolicy({
            channel: "report",
            plan: planId,
            intentKind: "report_request",
          });
          const reportStartedAt = Date.now();
          let lengthInstruction =
              "اكتب تحليلاً متوازناً ومناسباً للشرح بأسلوب مهني.";
            if (aiResponseLength === "short")
              lengthInstruction =
                "اكتب موجزاً تنفيذياً (Executive Summary) مختصراً ومباشراً وضع النقاط الأساسية للقرار المالي.";
            if (aiResponseLength === "detailed")
              lengthInstruction =
                "اكتب تقريراً مالياً (Financial Report) متعمقاً جداً ومفصلاً يشرح كل الجوانب، ويحلل المخاطر، والفرص، والأنماط بشكل دقيق واحترافي.";

            lengthInstruction += ` (ملاحظة: النظام يحتوي على تفاصيل ${userExpenses.length} معاملة. يرجى تكييف كثافة وعمق التقرير ليعكس هذا الحجم من البيانات بدقة).`;

            let focusInstruction =
              "ركز على إعطاء مزيج متوازن بين الإحصائيات، ومؤشرات الأداء، والتوصيات.";
            if (aiFocus === "statistics")
              focusInstruction =
                "ركز بشكل كامل على الأرقام، النسب المئوية، والمقارنات الإحصائية الدقيقة، والمؤشرات المالية مثل معدل الحرق المالي والادخار.";
            if (aiFocus === "tips")
              focusInstruction =
                "ركز بشكل كبير على تقديم توصيات استراتيجية وحلول عملية لإعادة هيكلة الميزانية وتحسين كفاءة الإنفاق.";
            if (aiFocus === "patterns")
              focusInstruction =
                "ركز على اكتشاف الأنماط السلوكية، وتفسير توجهات الإنفاق (Spending Trends)، وتقييم السلوك المالي على المدى الطويل.";

            // ── Dynamic structure instruction based on target word count from admin dashboard ──
            let structureInstruction: string;
            let sectionCount: number = 4;

            if (
              aiReportStructureOverride &&
              aiReportStructureOverride.trim() !== ""
            ) {
              structureInstruction = aiReportStructureOverride;
              sectionCount = 0; // Not explicitly defined when overridden
            } else {
              if (reportTargetWords <= 300) {
                sectionCount = 2;
                structureInstruction = `اكتب ملخصاً مالياً مركزاً (${reportTargetWords} كلمة تقريباً) مقسم إلى ${sectionCount} قسم: (1) الوضع المالي العام بالأرقام، (2) أهم توصية عملية.`;
              } else if (reportTargetWords <= 600) {
                sectionCount = 3;
                structureInstruction = `اكتب تقريراً مالياً (${reportTargetWords} كلمة تقريباً) مقسم إلى ${sectionCount} أقسام مفصلة:
القسم 1 - نظرة عامة: اعرض الأرقام الأساسية (الدخل، المصروف، الصافي، المتوسط اليومي) مع تعليق عليها.
القسم 2 - تحليل الفئات: حلل أعلى 3-5 فئات إنفاق بالتفصيل مع النسب والمقارنة بالشهر السابق.
القسم 3 - التوصيات: قدم نصائح عملية ومباشرة مبنية على الأرقام المعطاة فقط بدون اختراع أرقام أو نسب جديدة.`;
              } else if (reportTargetWords <= 1000) {
                sectionCount = 4;
                structureInstruction = `اكتب تقريراً مالياً شاملاً (${reportTargetWords} كلمة تقريباً) مقسم إلى ${sectionCount} أقسام مفصلة:
القسم 1 - نظرة عامة: الأرقام الأساسية + المقارنة بالشهر السابق إن وُجدت + تقييم الوضع المالي العام.
القسم 2 - تحليل الفئات الفرعية: حلل أعلى الفئات الفرعية فقط من الأرقام المجمعة، واستخدم أمثلة evidence المحدودة إن وُجدت بدون محاولة سرد كل العمليات.
القسم 3 - الأنماط السلوكية: اشرح نمط الإنفاق (اندفاعي؟ محافظ؟) مع نقاط القوة والضعف المالية.
القسم 4 - خطة التحسين: قدم توصيات عملية مبنية على الأرقام المعطاة فقط بدون اختراع أرقام جديدة.`;
              } else {
                sectionCount = 5;
                structureInstruction = `اكتب تقريراً مالياً عميقاً ومشبعاً (لا يقل عن ${reportTargetWords} كلمة) مقسم إجبارياً إلى ${sectionCount} أقسام رئيسية على الأقل:
القسم 1 - نظرة عامة شاملة: الأرقام الدقيقة + المقارنات + نسبة الاستهلاك من الدخل + تقييم السيولة.
القسم 2 - تحليل تفصيلي عميق: أعلى الفئات الفرعية والأنماط المجمعة فقط. لا تسرد كل عملية فردية؛ استخدم evidence محدودا بحد أقصى 4 أمثلة إن كان متاحا.
القسم 3 - الأنماط والتوجهات: تحليل سلوكي عميق مع شرح الأسباب المحتملة والمقارنة التاريخية.
القسم 4 - المخاطر المالية: تحليل السيولة (Burn Rate) + نقاط الضعف + سيناريوهات محتملة.
القسم 5 - خطة تحسين مفصلة: توصيات استراتيجية عملية مبنية على الأرقام المعطاة فقط بدون اختراع أرقام جديدة + خطوات تنفيذ + أولويات الشهر القادم.`;
              }
            }

            const advancedInstructionsStr =
              aiAdvancedInstructions.trim() !== ""
                ? aiAdvancedInstructions
                : `- تحدث بضمير المخاطب المباشر (أنت) كأنك تجلس مع المستخدم وجهاً لوجه.
- ادمج الأرقام الحقيقية من البيانات في التحليل بشكل طبيعي.
- إذا وُجد LIMITED_TRANSACTION_EVIDENCE فاستخدمه كأمثلة داعمة فقط، ولا تحوله إلى سرد خام لكل العمليات أو تستنتج منه عمليات غير موجودة.
- كل قسم يجب أن يكون فقرة طويلة كاملة (ليس مجرد جملة أو جملتين).`;

            const prompt = `${aiSystemPrompt}

**[تعليمة حاسمة]**: يجب أن يكون طول response_text حوالي ${reportTargetWords} كلمة عربية. هذا شرط غير قابل للتفاوض. إذا كان ردك أقصر من ${Math.round(reportTargetWords * 0.7)} كلمة، فأنت تخالف التعليمات.

[Instructions]
- ${lengthInstruction}
- ${focusInstruction}
- قاعدة بيانات إلزامية: لا تستخدم raw transactions في الرد. الأرقام تأتي من facts المجمعة فقط، وأي تفاصيل عمليات فردية مسموحة فقط إذا ظهرت داخل LIMITED_TRANSACTION_EVIDENCE وبحد أقصى ${MONTHLY_REPORT_TRANSACTION_EVIDENCE_LIMIT} أمثلة داعمة.
- **الهيكل الإلزامي**: ${structureInstruction}
${advancedInstructionsStr}

[Context]
- تاريخ اليوم: ${new Date().toLocaleDateString("ar-EG", { weekday: "long", year: "numeric", month: "long", day: "numeric" })}
- الشهر الذي يتم تحليله: ${input.month}

[Data]
${personalizedSummaryForAI}

[Output format] رد بصيغة JSON فقط. تذكر: response_text يجب أن يكون نصاً طويلاً ومفصلاً (حوالي ${reportTargetWords} كلمة):
{
  "response_text": "التقرير المالي المفصل هنا — يجب أن يكون ${reportTargetWords} كلمة تقريباً",
  "alerts": ["تنبيه 1", "تنبيه 2"],
  "personality_flag": "${personality}",
  "data_table": []
}${language === "en" ? REPORT_IN_ENGLISH : ""}`;

            const estimatedInputTokens = estimateTokensFromText(prompt);
            await assertAiBudget(
              { id: ctx.user.id, type: ctx.user.type, plan: ctx.user.plan },
              "report",
              estimatedInputTokens,
              await getSystemSettings(),
            );

            let raw = "";
            let tokens = 0;
            // What the report's one model call used, split so it is priced at the provider's input and output rates.
            let usage = { prompt: 0, completion: 0, cached: 0 };
            let reportSlug = "gemini";
            if (adminReportRoutes.length) {
              const answer = await executeLlmChain(adminReportRoutes, {
                systemPrompt: reportSystemPrompt(aiSystemPrompt, language),
                userPrompt: prompt,
                maxOutputTokens: capRequestOutputTokens(
                  ctx.user.plan,
                  "report",
                  Math.min(reportTargetWords * 4, reportCostPolicy.maxOutputTokens),
                ),
                timeoutMs: 60_000,
                deadlineMs: 120_000,
              });
              raw = answer.text.replace(/```json?/g, "").replace(/```/g, "").trim();
              tokens = answer.totalTokens;
              usage = { prompt: answer.promptTokens, completion: answer.completionTokens, cached: answer.cachedTokens };
              reportSlug = answer.route.slug;
              modelName = answer.route.model;
            } else if (reportProvider === "nvidia" || isNvidiaModel(modelName)) {
              reportSlug = "nvidia";
              const res = await callNvidiaAPI(
                nvidiaApiKey || reportApiKey,
                modelName,
                reportSystemPrompt(aiSystemPrompt, language),
                prompt,
                capRequestOutputTokens(
                  ctx.user.plan,
                  "report",
                  Math.min(reportTargetWords * 4, reportCostPolicy.maxOutputTokens),
                ),
              );
              raw = res.text;
              tokens = res.tokensUsed;
              usage = { prompt: res.promptTokens ?? 0, completion: res.completionTokens ?? 0, cached: res.cachedTokens ?? 0 };
            } else if (reportProvider === "fireworks" || isFireworksModel(modelName)) {
              reportSlug = "fireworks";
              const res = await callFireworksAPI(
                fireworksApiKey || reportApiKey,
                modelName,
                reportSystemPrompt(aiSystemPrompt, language),
                prompt,
                capRequestOutputTokens(
                  ctx.user.plan,
                  "report",
                  Math.min(reportTargetWords * 4, reportCostPolicy.maxOutputTokens),
                ),
              );
              raw = res.text;
              tokens = res.tokensUsed;
              usage = { prompt: res.promptTokens ?? 0, completion: res.completionTokens ?? 0, cached: res.cachedTokens ?? 0 };
            } else if (reportProvider === "groq" || isGroqModel(modelName)) {
              reportSlug = "groq";
              const res = await callGroqAPI(
                groqApiKey || reportApiKey,
                modelName,
                reportSystemPrompt(aiSystemPrompt, language),
                prompt,
                capRequestOutputTokens(
                  ctx.user.plan,
                  "report",
                  Math.min(reportTargetWords * 4, reportCostPolicy.maxOutputTokens),
                ),
              );
              raw = res.text;
              tokens = res.tokensUsed;
              usage = { prompt: res.promptTokens ?? 0, completion: res.completionTokens ?? 0, cached: res.cachedTokens ?? 0 };
            } else if (aiModel) {
              const result = await aiModel.generateContent(prompt);
              raw = result.response
                .text()
                .replace(/```json?/g, "")
                .replace(/```/g, "")
                .trim();
              tokens = result.response.usageMetadata?.totalTokenCount || 0;
              const meta = result.response.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number } | undefined;
              usage = {
                prompt: meta?.promptTokenCount ?? 0,
                completion: (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0),
                cached: meta?.cachedContentTokenCount ?? 0,
              };
            }
            await trackTokens(
              ctx.user.id,
              ctx.user.type,
              tokens,
              "report",
              modelName,
            );
            if (usage.prompt + usage.completion > 0) {
              void recordAiLedger({
                userId: ctx.user.id,
                userType: ctx.user.type,
                channel: "report",
                providerSlug: reportSlug,
                modelId: modelName,
                promptTokens: usage.prompt,
                completionTokens: usage.completion,
                cachedTokens: usage.cached,
              });
            } else {
              recordModelCalls(ctx.user, "report", undefined, { model: modelName, tokens, providerSlug: reportSlug });
            }
            reportEstimatedInputTokens = estimatedInputTokens;
            reportTotalTokens = tokens;
            reportLlmCalls = tokens > 0 ? 1 : 0;
            reportLatencyMs = Date.now() - reportStartedAt;
            void recordAICostMetric({
              userId: ctx.user.id,
              userType: ctx.user.type,
              channel: "report",
              plan: planId,
              intentKind: "report_request",
              model: modelName,
              inputTokens: estimatedInputTokens,
              outputTokens: Math.max(0, tokens - estimatedInputTokens),
              totalTokens: tokens,
              llmCalls: reportLlmCalls,
              toolCalls: 0,
              latencyMs: reportLatencyMs,
              metadata: {
                month: input.month,
                source: "monthly_report_endpoint",
                provider: reportProvider,
                factsSource: semanticReportFacts?.source ?? null,
                factsCacheKey: semanticReportFacts?.cacheKey ?? null,
                semanticFactsAvailable: Boolean(semanticReportFacts),
                maxOutputTokens: reportCostPolicy.maxOutputTokens,
              },
            });

            try {
              responseJson = JSON.parse(raw);
            } catch (e: any) {
              const match = raw.match(/\{[\s\S]*\}/);
              if (match) {
                try {
                  responseJson = JSON.parse(match[0]);
                } catch (e2: any) {
                  console.error(
                    `Regex Parse Error: ${e2.message}\nRaw:\n${raw}`,
                  );
                }
              } else {
                console.error(
                  `No JSON matched.\nParse Error: ${e.message}\nRaw:\n${raw}`,
                );
              }
            }
        } catch (err: any) {
          if (
            err instanceof TRPCError &&
            err.code === "FORBIDDEN" &&
            (err.cause as { limitKind?: string } | undefined)?.limitKind === "ai_tokens"
          ) {
            basicReportReason = "tokens";
          }
          // The provider's error is for the logs; the user reads the honest reason in the basic report.
          console.error(`AI Insights Error: ${err.message}\n${err.stack}`);
        }
      }

      // ── 7. Backend Fallback (still smart!) ──
      if (!responseJson) {
        modelName = "backend";
        reportProvider = "backend";
        let text = "";
        const fallbackDailyAvg = semanticNumber("daily_average_expense") ?? dailyAvg;
        const fallbackTotalExpense = semanticNumber("total_expense") ?? totalExpense;

        const basicNote =
          basicReportReason === "tokens"
            ? translateText("💡 (ملاحظة: ده التحليل الأساسي، لأن رصيد الذكاء الاصطناعي بتاعك للشهر ده خلص. تقدر ترقّي باقتك لو عايز حدود أعلى.)", language)
            : translateText("💡 (ملاحظة: الذكاء الاصطناعي مش متاح دلوقتي، فده التحليل الأساسي من أرقامك. جرّب تاني بعد شوية.)", language);
        text += `${basicNote}\n\n`;

        if (topCategory && topCategoryPercent > 50) {
          text += `${translateText(`عندك اعتماد عالي جداً على بند "${topCategory[0]}" (${topCategoryPercent}% من صرفك). أي زيادة بسيطة في البند ده ممكن تضغط ميزانيتك بشكل واضح.`, language)}\n\n`;
        }
        if (canComparePrevious && monthlyChange > 0) {
          text += translateText(`مصاريفك زادت ${monthlyChange}% عن الشهر اللي فات.`, language);
          const biggestIncrease = catChanges.find(
            (c) => c.changePercent > 20 && c.prev > 0,
          );
          if (biggestIncrease)
            text += ` ${translateText(`أكبر زيادة كانت في "${biggestIncrease.cat}" (${biggestIncrease.changePercent}%).`, language)}`;
          text += "\n\n";
        } else if (canComparePrevious && monthlyChange < 0) {
          text += `${translateText(`أحسنت! وفرت ${Math.abs(monthlyChange)}% عن الشهر اللي فات. كمل على كده! 💪`, language)}\n\n`;
        }
        if (incomeRatio && incomeRatio > 80) {
          text += `${translateText(`⚠️ صرفت ${incomeRatio}% من دخلك. لازم تسيب هامش أمان 20% على الأقل.`, language)}\n\n`;
        }
        text += translateText(`متوسط صرفك اليومي ${fallbackDailyAvg} ج.م (${fallbackTotalExpense} ج.م إجمالي الشهر).`, language);
        if (personality === "impulsive")
          text += `\n\n${translateText("لاحظ إن نسبة كبيرة من صرفك على حاجات مرنة (ترفيه/تسوق). حاول تحط ليها حد شهري.", language)}`;

        responseJson = {
          response_text: text,
          alerts,
          personality_flag: personality,
          personalization: buildBackendPersonalizedInsights(
            userProfile,
            behaviorSnapshot,
          ),
          data_table: sortedCats.slice(0, 5).map(([cat, amt]) => ({
            category: cat,
            amount: amt,
            percent: totalExpense > 0 ? Math.round((amt / totalExpense) * 100) : 0,
            change:
              canComparePrevious && prevByCategory[cat]
                ? `${Math.round(((amt - prevByCategory[cat]) / prevByCategory[cat]) * 100)}%`
                : canComparePrevious
                  ? translateText("جديد", language)
                  : "-",
          })),
        };
      }

      const learnedAttributes = {
        ...behaviorSnapshot.inferredAttributes,
        financialPersonality: personality,
      };
      if (responseJson && typeof responseJson === "object") {
        const reportText = String(responseJson.response_text ?? "");
        const validationFacts = {
          semanticFacts: semanticReportFacts?.facts ?? [],
          derivedReportFacts,
          categories: sortedCats.slice(0, 10).map(([cat, amt]) => ({
            cat,
            amount: amt,
            percent: totalExpense > 0 ? Math.round((amt / totalExpense) * 100) : 0,
          })),
          subCategories: topSubCategories.slice(0, 10),
        };
        const numericAccuracy = semanticReportFacts
          ? validateNumbersAgainstFacts(reportText, validationFacts)
          : { accuracy: 1, numbers: [], supported: [], missing: [] };
        const hallucination = reportHallucinationRisk(numericAccuracy.missing, reportLlmCalls);

        if (reportLlmCalls > 0) {
          const sanitized = sanitizeReportTextAgainstFacts(reportText, validationFacts);
          if (sanitized.replaced) {
            const fallbackDailyAvg = semanticNumber("daily_average_expense") ?? dailyAvg;
            const fallbackTotalExpense = semanticNumber("total_expense") ?? totalExpense;
            const safe = [
              translateText("💡 (ملاحظة: تم استخدام الأرقام المؤكدة فقط لحماية دقة التقرير المالي)", language),
              translateText(`إجمالي المصاريف المؤكدة لشهر ${input.month}: ${fallbackTotalExpense} ج.م بمتوسط يومي ${fallbackDailyAvg} ج.م.`, language),
            ];
            if (topCategory) {
              safe.push(translateText(`أعلى بند إنفاق: ${topCategory[0]} بنسبة ${topCategoryPercent}% (${topCategory[1]} ج.م).`, language));
            }
            if (canComparePrevious && monthlyChange > 0) {
              safe.push(translateText(`مقارنة بالشهر السابق: المصاريف زادت بنسبة ${monthlyChange}%.`, language));
            } else if (canComparePrevious && monthlyChange < 0) {
              safe.push(translateText(`مقارنة بالشهر السابق: المصاريف قلت بنسبة ${Math.abs(monthlyChange)}%.`, language));
            }
            safe.push(translateText("التوصية: تم إخفاء الأرقام غير المؤكدة حفاظاً على دقة تحليلاتك المالية. راجع تفاصيل العمليات من تبويب الإحصائيات.", language));
            responseJson.response_text = safe.join("\n\n");
            responseJson.hallucination_blocked = true;
          } else if (sanitized.droppedSentences > 0) {
            responseJson.response_text = [
              sanitized.text,
              translateText("ملحوظة: شلنا من التقرير جُمل كان فيها أرقام مش من سجلاتك.", language),
            ].join("\n\n");
          }
        }
        responseJson.semantic_facts = {
          source: semanticReportFacts?.source ?? "unavailable",
          factCount: semanticReportFacts?.facts.length ?? 0,
          artifactCount: semanticReportFacts?.artifacts.length ?? 0,
        };
        responseJson.ai_trace = {
          route: "report_request",
          plan: asPlan(ctx.user.plan),
          tools: ["monthly_report.facts"],
          factsSource: semanticReportFacts?.source ?? "unavailable",
          factCount: semanticReportFacts?.facts.length ?? 0,
          artifactCount: semanticReportFacts?.artifacts.length ?? 0,
          model: modelName,
          provider: reportProvider,
          llmCalls: reportLlmCalls,
          embeddingCalls: 0,
          inputTokens: reportEstimatedInputTokens,
          totalTokens: reportTotalTokens,
          latencyMs: reportLatencyMs,
          numericAccuracy: {
            accuracy: numericAccuracy.accuracy,
            numbers: numericAccuracy.numbers,
            supported: numericAccuracy.supported,
            missing: numericAccuracy.missing,
          },
          hallucinationRisk: hallucination.risk,
          hallucinationSignals: hallucination.signals,
        };
      }
      await saveSmartProfile(ctx.user.id, ctx.user.type, {
        ...userProfile,
        aiInferredAttributes: {
          ...userProfile.aiInferredAttributes,
          ...learnedAttributes,
        },
        lastAiRefreshAt: new Date(),
      }).catch(() => {});
      await db
        .insert(monthlyBehaviorSnapshots)
        .values({
          userId: ctx.user.id,
          userType: ctx.user.type,
          month: input.month,
          totalIncome: behaviorSnapshot.totalIncome.toString(),
          totalExpense: behaviorSnapshot.totalExpense.toString(),
          netFlow: behaviorSnapshot.netFlow.toString(),
          topCategories: behaviorSnapshot.topCategories.slice(0, 10),
          topSubCategories: behaviorSnapshot.topSubCategories.slice(0, 10),
          spendingByDay: behaviorSnapshot.spendingByDay,
          spendingByWeekday: behaviorSnapshot.spendingByWeekday,
          behaviorFlags: behaviorSnapshot.behaviorFlags,
          inferredAttributes: learnedAttributes,
        })
        .onDuplicateKeyUpdate({
          set: {
            totalIncome: behaviorSnapshot.totalIncome.toString(),
            totalExpense: behaviorSnapshot.totalExpense.toString(),
            netFlow: behaviorSnapshot.netFlow.toString(),
            topCategories: behaviorSnapshot.topCategories.slice(0, 10),
            topSubCategories: behaviorSnapshot.topSubCategories.slice(0, 10),
            spendingByDay: behaviorSnapshot.spendingByDay,
            spendingByWeekday: behaviorSnapshot.spendingByWeekday,
            behaviorFlags: behaviorSnapshot.behaviorFlags,
            inferredAttributes: learnedAttributes,
          },
        })
        .catch(() => {});
      await recordProfileLearningEvent({
        userId: ctx.user.id,
        userType: ctx.user.type,
        eventType: "report_generation",
        previousAttributes: previousAiAttributes,
        newAttributes: learnedAttributes,
        metadata: {
          month: input.month,
          model: modelName,
          transactionCount: userExpenses.length,
        },
      });

      const insightsStr = JSON.stringify(responseJson);
      // Fallback and replaced reports are never stored in ai_summaries so they never consume the user's wait or overwrite a real report.
      const shouldPersistSummary = modelName !== "backend" && !responseJson?.hallucination_blocked;
      if (shouldPersistSummary) {
        if (existingSummary[0]?.id) {
          await db
            .update(aiSummaries)
            .set({
              model: modelName,
              content: insightsStr,
              createdAt: new Date(),
            })
            .where(eq(aiSummaries.id, existingSummary[0].id))
            .catch(() => {});
        } else {
          await db
            .insert(aiSummaries)
            .values({
              userId: ctx.user.id,
              userType: ctx.user.type,
              period: monthlySummaryPeriod(language),
              periodValue: input.month,
              model: modelName,
              content: insightsStr,
            })
            .catch(() => {});
        }
      }

      return {
        insights: insightsStr,
        cached: false,
        model: modelName,
        persisted: shouldPersistSummary,
        trace: responseJson?.ai_trace ?? null,
      };
    }),

  // ─── Compare Months ───
  compareMonths: aiProcedure
    .input(
      z.object({
        month1: z.string(),
        month2: z.string(),
        model: z.enum(["flash", "pro", "ultra", "gemma"]).default("flash"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const startedAt = Date.now();
      const settings = await getSystemSettings();

      const plan = asPlan(ctx.user.plan);
      if (settings[`${plan}_ai_analysis`] === "false") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "تحليلات المقارنة غير متاحة في خطتك الحالية.",
        });
      }

      const userProfile = await getSmartProfile(ctx.user.id, ctx.user.type).catch(() => null);
      const salaryDay = Number((userProfile?.financialInfo as any)?.salaryDay) || 0;
      const financeCtx = {
        userId: ctx.user.id,
        userType: ctx.user.type,
        salaryDay,
      };

      const language = ctx.language ?? "ar";
      const [month1, month2] = await Promise.all([
        getFinanceSummary(financeCtx, { period: "current_month", month: input.month1 }),
        getFinanceSummary(financeCtx, { period: "current_month", month: input.month2 }),
      ]);

      const roundMoney = (value: number) => Math.round((Number(value) || 0) * 100) / 100;
      const formatMoney = (value: number) => `${roundMoney(value).toLocaleString("en-US")} جنيه`;
      const formatPercent = (value: number | null) =>
        value === null || !Number.isFinite(value)
          ? translateText("غير محسوبة", language)
          : `${roundMoney(value)}%`;
      const periodDateLabel = (value: Date | string | number) => {
        // The business day the boundary falls on (golden rule 6), not the UTC date before Cairo's midnight.
        if (value instanceof Date) return businessDateKey(value);
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime())
          ? String(value).slice(0, 10)
          : businessDateKey(parsed);
      };
      const periodLabel = (summary: FinanceSummary) =>
        `${periodDateLabel(summary.period.startDate as Date | string | number)}..${periodDateLabel(summary.period.endDate as Date | string | number)}`;
      const expenseDifference = month1.totalExpense - month2.totalExpense;
      const incomeDifference = month1.totalIncome - month2.totalIncome;
      const netFlowDifference = month1.netFlow - month2.netFlow;
      const expenseChangePercent =
        month2.totalExpense === 0
          ? month1.totalExpense === 0
            ? 0
            : null
          : (expenseDifference / month2.totalExpense) * 100;
      const direction =
        expenseDifference > 0
          ? translateText("أعلى", language)
          : expenseDifference < 0
            ? translateText("أقل", language)
            : translateText("نفس المستوى", language);

      const comparison = [
        translateText(`مقارنة ${input.month1} مع ${input.month2}:`, language),
        translateText(`- المصروفات: ${formatMoney(month1.totalExpense)} مقابل ${formatMoney(month2.totalExpense)}. شهر ${input.month1} ${direction} بفارق ${formatMoney(Math.abs(expenseDifference))} (${formatPercent(expenseChangePercent)}).`, language),
        translateText(`- الدخل: ${formatMoney(month1.totalIncome)} مقابل ${formatMoney(month2.totalIncome)}. الفرق ${formatMoney(incomeDifference)}.`, language),
        translateText(`- الصافي: ${formatMoney(month1.netFlow)} مقابل ${formatMoney(month2.netFlow)}. الفرق ${formatMoney(netFlowDifference)}.`, language),
        translateText(`- عدد العمليات: ${month1.transactionCount} مقابل ${month2.transactionCount}.`, language),
      ].join("\n");

      const numericAccuracy = validateNumbersAgainstFacts(comparison, {
        month1: input.month1,
        month2: input.month2,
        month1Period: periodLabel(month1),
        month2Period: periodLabel(month2),
        month1TotalExpense: roundMoney(month1.totalExpense),
        month2TotalExpense: roundMoney(month2.totalExpense),
        month1TotalIncome: roundMoney(month1.totalIncome),
        month2TotalIncome: roundMoney(month2.totalIncome),
        month1NetFlow: roundMoney(month1.netFlow),
        month2NetFlow: roundMoney(month2.netFlow),
        expenseDifference: roundMoney(expenseDifference),
        absoluteExpenseDifference: roundMoney(Math.abs(expenseDifference)),
        incomeDifference: roundMoney(incomeDifference),
        netFlowDifference: roundMoney(netFlowDifference),
        expenseChangePercent:
          expenseChangePercent === null ? null : roundMoney(expenseChangePercent),
        month1TransactionCount: month1.transactionCount,
        month2TransactionCount: month2.transactionCount,
      });
      const hallucination = reportHallucinationRisk(numericAccuracy.missing, 0);
      const inputTokens = estimateTokensFromText(
        JSON.stringify({
          month1: input.month1,
          month2: input.month2,
          month1Expense: month1.totalExpense,
          month2Expense: month2.totalExpense,
          month1Income: month1.totalIncome,
          month2Income: month2.totalIncome,
          month1NetFlow: month1.netFlow,
          month2NetFlow: month2.netFlow,
        }),
      );
      const outputTokens = estimateTokensFromText(comparison);
      const trace = {
        route: "finance_period_comparison",
        tools: ["finance.summary"],
        factsSource: "semantic_live",
        factCount: 10,
        artifactCount: 0,
        model: "semantic-deterministic",
        provider: "backend",
        llmCalls: 0,
        embeddingCalls: 0,
        inputTokens,
        totalTokens: inputTokens + outputTokens,
        latencyMs: Date.now() - startedAt,
        numericAccuracy: {
          accuracy: numericAccuracy.accuracy,
          numbers: numericAccuracy.numbers,
          supported: numericAccuracy.supported,
          missing: numericAccuracy.missing,
        },
        hallucinationRisk: hallucination.risk,
        hallucinationSignals: hallucination.signals,
      };

      void recordAICostMetric({
        userId: ctx.user.id,
        userType: ctx.user.type,
        channel: "report",
        plan,
        intentKind: "finance.period_comparison",
        model: "semantic-deterministic",
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        embeddingCalls: 0,
        llmCalls: 0,
        toolCalls: 2,
        latencyMs: trace.latencyMs,
        metadata: {
          route: trace.route,
          factsSource: trace.factsSource,
          factCount: trace.factCount,
          numericAccuracy: numericAccuracy.accuracy,
        },
      });

      return {
        comparison,
        model: "semantic-deterministic",
        trace,
        data: {
          month1,
          month2,
          expenseDifference,
          expenseChangePercent,
          incomeDifference,
          netFlowDifference,
        },
      };
    }),

  // ─── Generate Yearly Insights ───
  generateYearlyInsights: aiProcedure
    .input(
      z.object({
        year: z.string(),
        model: z.enum(["flash", "pro", "ultra", "gemma"]).default("pro"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const startedAt = Date.now();
      const year = Number.parseInt(input.year, 10);
      if (!Number.isFinite(year) || year < 2000 || year > 2100) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "سنة التقرير غير صحيحة.",
        });
      }

      const settings = await getSystemSettings();

      const plan = asPlan(ctx.user.plan);
      if (settings[`${plan}_ai_analysis`] === "false") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "التحليلات السنوية غير متاحة في خطتك الحالية.",
        });
      }

      const userProfile = await getSmartProfile(ctx.user.id, ctx.user.type).catch(() => null);
      const payday = userProfile?.financialInfo as { salaryDay?: unknown; hasFixedSalary?: boolean } | undefined;
      const salaryDay = payday?.hasFixedSalary ? Number(payday.salaryDay) || 0 : 0;
      const financeCtx = {
        userId: ctx.user.id,
        userType: ctx.user.type,
        salaryDay,
      };
      // The same months as the year chart: payday to payday when there is one, Cairo calendar months otherwise.
      const { startDay: startDate, endDay: endDate, months } = await yearMonths(
        { userId: ctx.user.id, userType: ctx.user.type },
        year,
        salaryDay > 1 ? salaryDay : null,
      );

      const language = ctx.language ?? "ar";
      const [summary, categoryBreakdown] = await Promise.all([
        getFinanceSummary(financeCtx, { period: "custom", startDate, endDate }),
        getFinanceBreakdown(financeCtx, {
          period: "custom",
          startDate,
          endDate,
          granularity: "category",
          limit: 5,
        }),
      ]);

      const roundMoney = (value: number) => Math.round((Number(value) || 0) * 100) / 100;
      const formatMoney = (value: number) => `${roundMoney(value).toLocaleString("en-US")} جنيه`;
      const MONTH_NAMES = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
      // "2026-03" → "مارس"; any other label is kept as the chart gave it.
      const monthName = (label: string) => {
        const match = /^\d{4}-(\d{2})$/.exec(label);
        return match ? MONTH_NAMES[Number(match[1]) - 1] ?? label : label;
      };
      const monthlyPoints = months.map((month) => ({ label: month.monthKey, value: month.expense, count: month.count }));
      const peakMonth = monthlyPoints.reduce(
        (best, point) => (Number(point.value) > Number(best.value) ? point : best),
        monthlyPoints[0] ?? { label: String(year), value: 0, count: 0 },
      );
      const activeMonths = monthlyPoints.filter((point) => Number(point.value) > 0).length;
      const topCategory = categoryBreakdown.items[0];
      const monthlyLine = monthlyPoints
        .map((point) => `${translateLabel(monthName(point.label), language)}: ${roundMoney(Number(point.value) || 0)}`)
        .join(" | ");
      const categoryLine =
        categoryBreakdown.items.length > 0
          ? categoryBreakdown.items
              .map((item) => `${translateLabel(item.name, language)}: ${roundMoney(item.amount)} (${item.percent}%)`)
              .join(" | ")
          : translateText("مفيش فئات مصروفات متسجلة", language);

      const insights = [
        translateText(`ملخص سنة ${year}:`, language),
        translateText(`- صرفت ${formatMoney(summary.totalExpense)} في ${summary.expenseCount} عملية.`, language),
        translateText(`- دخلك ${formatMoney(summary.totalIncome)}، والصافي ${formatMoney(summary.netFlow)}.`, language),
        translateText(`- في المتوسط صرفت ${formatMoney(summary.dailyAverageExpense)} في اليوم.`, language),
        translateText(`- أكتر شهر صرفت فيه: ${monthName(peakMonth.label)}، ${formatMoney(Number(peakMonth.value) || 0)}.`, language),
        translateText(`- صرفت في ${activeMonths} شهور من 12.`, language),
        topCategory
          ? translateText(`- أكتر فئة: ${topCategory.name}، ${formatMoney(topCategory.amount)} (${topCategory.percent}%).`, language)
          : translateText("- لسه مفيش فئات كفاية نعرف منها أكتر فئة.", language),
        translateText(`- الصرف كل شهر: ${monthlyLine || translateText("مفيش أرقام للشهور لسه", language)}.`, language),
        translateText(`- أكتر الفئات: ${categoryLine}.`, language),
      ].join("\n");

      const numericAccuracy = validateNumbersAgainstFacts(insights, {
        year,
        totalExpense: roundMoney(summary.totalExpense),
        expenseCount: summary.expenseCount,
        totalIncome: roundMoney(summary.totalIncome),
        netFlow: roundMoney(summary.netFlow),
        dailyAverageExpense: roundMoney(summary.dailyAverageExpense),
        peakMonthLabel: peakMonth.label,
        peakMonthValue: roundMoney(Number(peakMonth.value) || 0),
        activeMonths,
        monthsInYear: 12,
        topCategoryName: topCategory?.name,
        topCategoryAmount: topCategory ? roundMoney(topCategory.amount) : null,
        topCategoryPercent: topCategory?.percent ?? null,
        monthlyPoints: monthlyPoints.map((point) => ({
          label: point.label,
          value: roundMoney(Number(point.value) || 0),
          count: point.count,
        })),
        categoryBreakdown: categoryBreakdown.items.map((item) => ({
          name: item.name,
          amount: roundMoney(item.amount),
          percent: item.percent,
          count: item.count,
        })),
      });
      const hallucination = reportHallucinationRisk(numericAccuracy.missing, 0);
      const inputTokens = estimateTokensFromText(
        JSON.stringify({
          year,
          summary: {
            totalExpense: summary.totalExpense,
            totalIncome: summary.totalIncome,
            netFlow: summary.netFlow,
            transactionCount: summary.transactionCount,
          },
          monthlyPoints,
          categoryBreakdown: categoryBreakdown.items,
        }),
      );
      const outputTokens = estimateTokensFromText(insights);
      const trace = {
        route: "yearly_report",
        tools: ["finance.summary", "rollups.year_months", "finance.breakdown"],
        factsSource: "semantic_live",
        factCount: 8 + monthlyPoints.length + categoryBreakdown.items.length,
        artifactCount: 1,
        model: "semantic-deterministic",
        provider: "backend",
        llmCalls: 0,
        embeddingCalls: 0,
        inputTokens,
        totalTokens: inputTokens + outputTokens,
        latencyMs: Date.now() - startedAt,
        numericAccuracy: {
          accuracy: numericAccuracy.accuracy,
          numbers: numericAccuracy.numbers,
          supported: numericAccuracy.supported,
          missing: numericAccuracy.missing,
        },
        hallucinationRisk: hallucination.risk,
        hallucinationSignals: hallucination.signals,
      };

      void recordAICostMetric({
        userId: ctx.user.id,
        userType: ctx.user.type,
        channel: "report",
        plan,
        intentKind: "yearly_report",
        model: "semantic-deterministic",
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        embeddingCalls: 0,
        llmCalls: 0,
        toolCalls: 3,
        latencyMs: trace.latencyMs,
        metadata: {
          route: trace.route,
          factsSource: trace.factsSource,
          factCount: trace.factCount,
          numericAccuracy: numericAccuracy.accuracy,
        },
      });

      return {
        insights,
        model: "semantic-deterministic",
        total: summary.totalExpense,
        trace,
        data: {
          summary,
          monthlyPoints,
          categoryBreakdown,
        },
      };
    }),

  // ─── Financial Copilot: Get Cached Monthly Insights (Premium UX) ───
  getCachedMonthlyInsights: authedProcedure
    .input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }))
    .query(async ({ ctx, input }) => {
      const summary = await db
        .select()
        .from(aiSummaries)
        .where(
          and(
            eq(aiSummaries.userId, ctx.user.id),
            eq(aiSummaries.userType, ctx.user.type),
            eq(aiSummaries.period, monthlySummaryPeriod(ctx.language ?? "ar")),
            eq(aiSummaries.periodValue, input.month),
            ne(aiSummaries.model, "backend"),
          ),
        )
        .limit(1);

      if (summary[0]) {
        const userProfile = await getSmartProfile(ctx.user.id, ctx.user.type).catch(() => null);
        const salaryDay = Number((userProfile?.financialInfo as { salaryDay?: unknown } | undefined)?.salaryDay) || 0;
        const period = reportPeriod(input.month, salaryDay);
        const isClosedMonth = businessDateKey(new Date()) > period.current.endDay;
        const savedAfterClose = Boolean(
          summary[0].createdAt && summary[0].createdAt.getTime() >= period.current.endUtc.getTime(),
        );
        return {
          insights: summary[0].content,
          model: summary[0].model,
          createdAt: summary[0].createdAt,
          isPreCloseDraft: isClosedMonth && !savedAfterClose,
          exists: true,
        };
      }
      return { exists: false, insights: null, isPreCloseDraft: false };
    }),
});
