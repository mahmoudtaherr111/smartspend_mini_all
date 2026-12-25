import { z } from "zod";
import { translateLabel, translateText } from "./lib/messages/translate";
import { monthlySummaryPeriod } from "./services/report-language";
import { router, authedProcedure, aiProcedure } from "./middleware";
import { TRPCError } from "@trpc/server";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { db } from "./queries/connection";
import { aiSummaries, userDictionaries, voiceUsage } from "../db/schema";
import { reportWaitDays, reportWaitMessage } from "./lib/report-wait";
import { getSystemSettings } from "./lib/settings-cache";
import { eq, and, ne, or } from "drizzle-orm";
import { env } from "./lib/env";
import { recordAiLedger, recordModelCalls } from "./lib/ai-ledger";
import { businessDateKey, businessMonthRange } from "./lib/app-time";
import { reportPeriod } from "./services/financial-month";
import { learnFromClosedMonth, loadMonthlyReportFigures, presentReport, readStoredReport, writeMonthlyReport } from "./services/monthly-report";
import { yearMonths } from "./services/expense-rollups";
import { voiceMonth } from "./services/entitlements/voice";
import { planAllowances } from "./services/plan-allowances";
import { getVoiceSecondsThisMonth } from "./services/recording/voice-seconds";
import { getSmartProfile } from "./services/user-profile-service";
import { coerceModelForProvider, defaultGeminiModelForPlan, isGroqModel, type AiPlanName, type AiProviderName } from "./lib/model-mapper";
import { resolveSpeechRoutes, type SpeechRoute } from "./lib/speech-routes";
import { createLogger } from "./lib/log";

const speechLog = createLogger("speech");
const reportLog = createLogger("monthly-report");
import { resolveAdminRoutes } from "./lib/ai-gateway";
import { assertAiBudget, asPlan, estimateTokensFromText, trackAiTokens, type AiUsageChannel } from "./lib/ai-usage-policy";
import {
  checkVoiceIntake,
  estimateSpeechTokens,
  resolveVoiceLimits,
} from "./lib/voice-intake-gate";
import {
  getFinanceBreakdown,
  getFinanceSummary,
  type FinanceSummary,
} from "./services/finance-semantic-layer";
import { recordAICostMetric, validateNumbersAgainstFacts } from "./services/ai-cost-policy";
import { assertSentenceAllowed, readSentence } from "./services/recording/read-sentence";
import { chargedOnce, getRecordingReply, getRecordingUsage, recordingKey, recordingLimits, recordingPayloadDigest, reserveRecording, settleRecording } from "./services/recording/admission";
import { planNumber } from "../contracts/plan-features";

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

function planValue<T>(values: Record<string, T>, plan: string, fallback: T): T {
  return Object.prototype.hasOwnProperty.call(values, plan)
    ? values[plan]
    : fallback;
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
    // offline_limit_<plan>; Ultra used to read Pro's value because it had no key.
    const offlineLimit = planNumber(cfg, ctx.user.plan, "offline_limit");

    return {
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

  /** What is left of everything the plan limits, in numbers a person can count (the usage card). */
  getAllowances: authedProcedure.query(({ ctx }) => planAllowances(ctx.user)),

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
      const settings = await getSystemSettings();
      if (settings[`${asPlan(ctx.user.plan)}_ai_analysis`] === "false") {
        throw new TRPCError({ code: "FORBIDDEN", message: "التحليلات الشهرية بالذكاء الاصطناعي غير متاحة في خطتك الحالية." });
      }
      // The report is written, and kept, in the app's language (decision 0088): each language has its own row.
      const language = ctx.language ?? "ar";
      const userProfile = await getSmartProfile(ctx.user.id, ctx.user.type);
      const salaryDay = Number((userProfile.financialInfo as any).salaryDay) || 0;

      // The month and the one before it as Cairo days, from payday to payday when there is one (golden rule 6).
      const period = reportPeriod(input.month, salaryDay);
      const endDate = period.current.endUtc;
      const isClosedMonth = businessDateKey(new Date()) > period.current.endDay;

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
        const { figures } = await loadMonthlyReportFigures({ userId: ctx.user.id, userType: ctx.user.type, salaryDay }, input.month);
        return {
          insights: JSON.stringify(presentReport(readStoredReport(savedRow.content), figures, language, savedRow.createdAt ?? new Date())),
          cached: true,
          model: savedRow.model,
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
        const savedPlan = readStoredReport(savedRow.content).ai_trace?.plan ?? "free";
        if (planRank(ctx.user.plan) <= planRank(savedPlan)) {
          const allowedDays = reportWaitDays(settings, ctx.user.plan);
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

      const { figures, rows, previousRows } = await loadMonthlyReportFigures(
        { userId: ctx.user.id, userType: ctx.user.type, salaryDay },
        input.month,
      );

      if (rows.length === 0) {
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
          persisted: false,
        };
      }

      const { stored, model } = await writeMonthlyReport({ owner: ctx.user, profile: userProfile, figures, settings, language });

      // What a month says about the person is learned once it is over: half a month is no habit.
      if (isClosedMonth) await learnFromClosedMonth(ctx.user, userProfile, input.month, figures, rows, previousRows);

      // Fallback and replaced reports are never stored in ai_summaries so they never consume the user's wait or overwrite a real report.
      const persisted = model !== "backend";
      const writtenAt = new Date();
      if (persisted) {
        const content = JSON.stringify(stored);
        await (savedRow
          ? db.update(aiSummaries).set({ model, content, createdAt: writtenAt }).where(eq(aiSummaries.id, savedRow.id))
          : db.insert(aiSummaries).values({
              userId: ctx.user.id,
              userType: ctx.user.type,
              period: monthlySummaryPeriod(language),
              periodValue: input.month,
              model,
              content,
            })
        ).catch((err: unknown) => reportLog.error({ err, event: "monthly_report.save_failed", userId: ctx.user.id }, "The report could not be kept"));
      }

      return {
        insights: JSON.stringify(presentReport(stored, figures, language, writtenAt)),
        cached: false,
        model,
        persisted,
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
        hallucinationRisk: "low",
        hallucinationSignals: [],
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
        hallucinationRisk: "low",
        hallucinationSignals: [],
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
        const { figures } = await loadMonthlyReportFigures({ userId: ctx.user.id, userType: ctx.user.type, salaryDay }, input.month);
        return {
          insights: JSON.stringify(presentReport(readStoredReport(summary[0].content), figures, ctx.language ?? "ar", summary[0].createdAt ?? new Date())),
          model: summary[0].model,
          createdAt: summary[0].createdAt,
          isPreCloseDraft: isClosedMonth && !savedAfterClose,
          exists: true,
        };
      }
      return { exists: false, insights: null, isPreCloseDraft: false };
    }),
});
