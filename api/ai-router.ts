import { z } from "zod";
import { translateLabel, translateText } from "./lib/messages/translate";
import { monthlySummaryPeriod } from "./services/report-language";
import { router, authedProcedure, aiProcedure } from "./middleware";
import { TRPCError } from "@trpc/server";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { db } from "./queries/connection";
import { aiSummaries, userDictionaries } from "../db/schema";
import { reportWaitDays, reportWaitMessage } from "./lib/report-wait";
import { getSystemSettings } from "./lib/settings-cache";
import { eq, and, ne, or } from "drizzle-orm";
import { env } from "./lib/env";
import { recordAiLedger, recordModelCalls } from "./lib/ai-ledger";
import { businessDateKey, businessMonthRange } from "./lib/app-time";
import { reportPeriod } from "./services/financial-month";
import { learnFromClosedMonth, loadMonthlyReportFigures, presentReport, readStoredReport, writeMonthlyReport } from "./services/monthly-report";
import { yearMonths } from "./services/expense-rollups";
import { planAllowances } from "./services/plan-allowances";
import { getVoiceSecondsThisMonth } from "./services/recording/voice-seconds";
import { getSmartProfile } from "./services/user-profile-service";
import { coerceModelForProvider, defaultGeminiModelForPlan, isGroqModel, type AiPlanName, type AiProviderName } from "./lib/model-mapper";
import { resolveSpeechRoutes } from "./lib/speech-routes";
import { createLogger } from "./lib/log";
import { resolveAdminRoutes } from "./lib/ai-gateway";
import { assertAiBudget, asPlan, estimateTokensFromText, trackAiTokens, type AiUsageChannel } from "./lib/ai-usage-policy";
import {
  getFinanceBreakdown,
  getFinanceSummary,
  type FinanceSummary,
} from "./services/finance-semantic-layer";
import { recordAICostMetric, validateNumbersAgainstFacts } from "./services/ai-cost-policy";
import { assertSentenceAllowed, readSentence } from "./services/recording/read-sentence";
import { chargedOnce, getRecordingReply, getRecordingUsage, recordingKey, recordingLimits, recordingPayloadDigest, reserveRecording, settleRecording } from "./services/recording/admission";
import { admitVoiceNote, chargeVoiceSeconds, transcribeVoiceNote, voiceNoteTokens, type HeardVoiceNote } from "./services/recording/speech";
import { planNumber } from "../contracts/plan-features";

const reportLog = createLogger("monthly-report");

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
        asksBeforeSaving: z.boolean().optional(),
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
        asksBeforeSaving: input.asksBeforeSaving,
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
      
      // Everything that can refuse this request runs before anything is paid for.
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
      const voiceNote = await admitVoiceNote(ctx.user, cfg, { audioBase64: pureBase64, mimeType: cleanMimeType });

      // The recording must be permitted before paying for transcription.
      assertSentenceAllowed(ctx.user, cfg);

      const speechAttemptBudget = voiceNoteTokens(voiceNote);
      await assertAiBudget(
        ctx.user,
        "speech",
        speechAttemptBudget,
        cfg,
        { recordingBudget: { limit: recordingLimits(cfg, ctx.user).tokens, used: 0 } },
      );

      const speechRoutes = resolveSpeechRoutes(cfg, ctx.user.plan);
      const speechAdmission = await reserveRecording(
        ctx.user, key, cfg, () => ({ reservedTokens: speechAttemptBudget * Math.max(1, speechRoutes.length), plan: null }), new Date(startTime), payload,
      );
      if (speechAdmission.reply) return speechAdmission.reply;
      const speechLease = speechAdmission.lease;
      let heard: HeardVoiceNote;
      try {
        heard = await transcribeVoiceNote(ctx.user, cfg, voiceNote, speechRoutes);
      } catch (error) {
        // The day's ceiling refused it: nothing was sent.
        await settleRecording(speechLease, 0);
        throw error;
      }
      const speechTokens = heard.tokens;
      if (heard.text === null) {
        await settleRecording(speechLease, chargedOnce(speechLease, speechTokens));
        throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "مش قادرين نسمع التسجيل دلوقتي. جرّب كمان شوية." });
      }
      const transcribedText = heard.text;
      if (!transcribedText.trim()) {
        await settleRecording(speechLease, chargedOnce(speechLease, speechTokens));
        throw new TRPCError({ code: "BAD_REQUEST", message: "مسمعناش كلام في التسجيل. سجّل تاني." });
      }

      void recordAICostMetric({
        userId: ctx.user.id,
        userType: ctx.user.type,
        channel: "speech",
        plan: ctx.user.plan || "free",
        intentKind: "stt",
        model: heard.model,
        inputTokens: heard.inputTokens,
        outputTokens: heard.outputTokens,
        totalTokens: speechTokens,
        embeddingCalls: 0,
        llmCalls: heard.attempts,
        toolCalls: 0,
        latencyMs: Date.now() - startTime,
        metadata: { durationSeconds: voiceNote.seconds, claimedDurationSeconds: input.durationSeconds, mimeType: cleanMimeType, provider: isGroqModel(heard.model) ? "groq" : "gemini" },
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
        stt: { model: heard.model, tokensUsed: speechTokens, seconds: voiceNote.seconds },
        startedAt: startTime,
        recordedAt: input.recordedAt,
        gateChecked: true,
        reservation: speechLease,
      });

      // Charge monthly voice seconds only once the reading succeeded (retries of the completed key replay above).
      await chargeVoiceSeconds(ctx.user, voiceNote.seconds);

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
