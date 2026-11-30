import { previousBusinessMonth } from "../lib/app-time";
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../queries/connection";
import { users, localUsers, monthlyReports, whatsappContacts } from "../../db/schema";
import { enqueueMessage } from "../lib/whatsapp/outbox";
import { monthlyReportMessage } from "../lib/whatsapp/templates";
import { getSmartProfile } from "../services/user-profile-service";
import { buildMonthlyReportFactsPack } from "../services/finance-semantic-layer";
import { recordAICostMetric, resolveAICostPolicy } from "../services/ai-cost-policy";
import { createLogger, phoneTail } from "../lib/log";
import { PLAN_IDS, isPlanFeatureEnabled } from "../../contracts/plan-features";
import { recordModelCalls } from "../lib/ai-ledger";
import { resolveAdminRoutes, type AiTier } from "../lib/ai-gateway";
import { asLlmProtocol, executeLlmChain, LlmChainError, type LlmRoute } from "../lib/llm-router";
import { BUILTIN_BASE_URLS } from "../lib/llm-provider-chain";
import { assertAiBudget, estimateTokensFromText, trackAiTokens } from "../lib/ai-usage-policy";
import { mapModelName } from "../lib/model-mapper";

const log = createLogger("monthly-report");

export const MONTHLY_REPORT_CACHE_VERSION = "semantic_report_v2";

/** The model the report used before the console had report routes, on Fireworks. */
const FIREWORKS_REPORT_MODEL = "accounts/fireworks/models/deepseek-v4-flash";

function reportTierOf(plan: string | null | undefined): AiTier {
  return plan === "ultra" ? "ultra" : plan === "pro" ? "pro" : "free";
}

const isFireworksUrl = (baseUrl: string): boolean => {
  try {
    return new URL(baseUrl).hostname === new URL(BUILTIN_BASE_URLS.fireworks).hostname;
  } catch {
    return false;
  }
};

/**
 * The models that write a plan's WhatsApp report: the admin's "report" routes for that plan, in the console's order.
 * With none, the report's old setup on Fireworks' own URL: the chat's key and model when the chat's connector is
 * Fireworks (no `chatbot_base_url`, or Fireworks' URL), else `fireworks_api_key` with the default model. A key is only
 * ever sent to the base URL it was saved for, so a chat key saved for another host is never posted to Fireworks.
 */
export async function monthlyReportRoutes(tier: AiTier, settings: Record<string, string>): Promise<LlmRoute[]> {
  const admin = await resolveAdminRoutes("report", tier).catch((err: unknown) => {
    log.warn({ err, event: "monthly_report.admin_routes_unavailable", tier }, "Admin report routes unavailable");
    return { preferred: null, routes: [] };
  });
  const routes: LlmRoute[] = admin.routes
    .map((route, index) => ({
      slug: route.slug,
      protocol: asLlmProtocol(route.protocol),
      baseUrl: route.baseUrl,
      apiKey: route.apiKey,
      model: route.model,
      priority: index,
      providerId: route.providerId,
      suppressReasoning: route.suppressReasoning,
    }))
    .filter((route) => route.apiKey && route.model);
  if (routes.length) return routes;

  const chatOnFireworks = !settings.chatbot_base_url || isFireworksUrl(settings.chatbot_base_url);
  const apiKey = (chatOnFireworks && settings.chatbot_api_key) || settings.fireworks_api_key || "";
  if (!apiKey) return [];
  const model = mapModelName((chatOnFireworks && settings.chatbot_model) || FIREWORKS_REPORT_MODEL);
  return [{ slug: "fireworks", protocol: "openai", baseUrl: BUILTIN_BASE_URLS.fireworks, apiKey, model, priority: 0 }];
}

export interface MonthlyReportJobOptions {
  month?: string;
  forceRefresh?: boolean;
  sendWhatsApp?: boolean;
}

type ExistingMonthlyReport = {
  id: number;
  aiReport: string | null;
  insights: string | null;
};

function parseReportMetadata(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function isMonthlyReportCacheValid(
  row: ExistingMonthlyReport | undefined,
  cacheVersion = MONTHLY_REPORT_CACHE_VERSION,
): boolean {
  if (!row?.aiReport?.trim()) return false;
  const metadata = parseReportMetadata(row.insights);
  return metadata.cacheVersion === cacheVersion;
}

function valueOfFact(
  facts: Awaited<ReturnType<typeof buildMonthlyReportFactsPack>>["facts"],
  label: string,
): string | number | boolean | null {
  return facts.find((fact) => fact.label === label)?.value ?? null;
}

function numberFact(
  facts: Awaited<ReturnType<typeof buildMonthlyReportFactsPack>>["facts"],
  label: string,
): number {
  const value = valueOfFact(facts, label);
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseTopCategories(value: unknown): Array<{ category: string; amount: number }> {
  if (typeof value !== "string" || !value.trim()) return [];
  return value
    .split("|")
    .map((part) => {
      const [rawName, rawRest] = part.trim().split(":");
      const amount = Number(String(rawRest ?? "").match(/-?\d+(\.\d+)?/)?.[0] ?? 0);
      return {
        category: (rawName || "غير مصنف").trim(),
        amount: Number.isFinite(amount) ? amount : 0,
      };
    })
    .filter((item) => item.category);
}

function fallbackReportText(input: {
  userName: string;
  month: string;
  factsBlock: string;
  totalIncome: number;
  totalExpense: number;
  netFlow: number;
  topCategories: Array<{ category: string; amount: number }>;
}): string {
  const topLine =
    input.topCategories.length > 0
      ? input.topCategories
          .slice(0, 3)
          .map((item) => `${item.category}: ${Math.round(item.amount)} ج`)
          .join("، ")
      : "لا توجد فئات كافية للتحليل";

  return [
    `أهلاً يا ${input.userName}، ده ملخصك المالي لشهر ${input.month}.`,
    `إجمالي الدخل: ${Math.round(input.totalIncome)} ج، إجمالي المصاريف: ${Math.round(input.totalExpense)} ج، والصافي: ${Math.round(input.netFlow)} ج.`,
    `أعلى الفئات: ${topLine}.`,
    input.netFlow >= 0
      ? "وضعك العام إيجابي. حافظ على نفس الإيقاع وحاول تخصص جزء واضح للادخار قبل بداية الشهر."
      : "الصافي سلبي هذا الشهر. أهم خطوة عملية هي تحديد سقف للفئات الأعلى ومراجعته أسبوعيا.",
    "",
    "حقائق التقرير:",
    input.factsBlock,
  ].join("\n");
}

function parseReportText(raw: string): string {
  const trimmed = raw.trim().replace(/```json?/g, "").replace(/```/g, "").trim();
  if (!trimmed) return "";

  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const responseText = parsed.response_text ?? parsed.report ?? parsed.text;
    return typeof responseText === "string" ? responseText.trim() : trimmed;
  } catch {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (!match) return trimmed;
    try {
      const parsed = JSON.parse(match[0]) as Record<string, unknown>;
      const responseText = parsed.response_text ?? parsed.report ?? parsed.text;
      return typeof responseText === "string" ? responseText.trim() : trimmed;
    } catch {
      return trimmed;
    }
  }
}

/**
 * Monthly Report Cron Job (Agentic Workflow)
 *
 * Runs automatically, fetches PRO users, uses the DeepSeek Agentic RAG
 * to generate a comprehensive, personalized monthly report by pulling data dynamically
 * through function calls, then sends the final report via WhatsApp.
 */
/**
 * The switch "إرسال التقرير عبر الواتساب" in Settings. It is on until the user turns it off, as the switch shows it,
 * and the job used to send the report whatever it said.
 */
export function wantsWhatsappReport(preferences: Record<string, unknown> | null | undefined): boolean {
  return preferences?.whatsappReportsEnabled !== false;
}

/**
 * The month a scheduled report describes: the Cairo month that ended before `now`. The job
 * runs early on the 1st, when the current month has barely begun.
 */
export function reportMonthFor(now = new Date()): string {
  return previousBusinessMonth(now);
}

export async function runMonthlyReportJob(targetMonth?: string | MonthlyReportJobOptions) {
  log.info({ event: "monthly_report.start" }, "Monthly report job started");

  const db = getDb();
  const options: MonthlyReportJobOptions =
    typeof targetMonth === "string" ? { month: targetMonth } : targetMonth ?? {};
  const month = options.month || reportMonthFor();
  const forceRefresh = options.forceRefresh === true;
  const sendWhatsApp = options.sendWhatsApp !== false;

  try {
    // 1. Fetch system config for the AI
    const { getSystemSettings } = await import("../lib/settings-cache");
    const settings = await getSystemSettings();
    const s: Record<string, string> = {};
    for (const [key, value] of Object.entries(settings)) {
      if (value) s[key] = value;
    }
    const reportPolicy = resolveAICostPolicy({
      channel: "report",
      plan: "pro",
      intentKind: "report_request",
      settings: s,
    });

    const aiConfig = {
      maxTokens: Math.min(parseInt(s.chatbot_max_tokens_ultra || "5000"), reportPolicy.maxOutputTokens),
    };

    // The routes of each plan, resolved once per run.
    const routesByTier = new Map<AiTier, LlmRoute[]>();
    const reportRoutesFor = async (plan: string | null | undefined): Promise<LlmRoute[]> => {
      const tier = reportTierOf(plan);
      const known = routesByTier.get(tier);
      if (known) return known;
      const routes = await monthlyReportRoutes(tier, s);
      routesByTier.set(tier, routes);
      if (!routes.length) log.warn({ event: "monthly_report.no_ai_key", tier }, "No AI route: deterministic reports will be used");
      return routes;
    };

    // 2. Fetch the users whose plan gets the WhatsApp report (feature_whatsapp_report_<plan>;
    // by default Pro only, as before).
    const reportPlans = PLAN_IDS.filter((plan) => isPlanFeatureEnabled(s, plan, "whatsapp_report"));
    const proOauthUsers = reportPlans.length === 0 ? [] : await db.query.users.findMany({
      where: inArray(users.plan, reportPlans),
    });

    const proLocalUsers = reportPlans.length === 0 ? [] : await db.query.localUsers.findMany({
      where: inArray(localUsers.plan, reportPlans),
    });

    console.log(
      `[MonthlyReportJob] Found ${proOauthUsers.length + proLocalUsers.length} Pro users.`
    );

    // 3. Process each user via Agentic Workflow
    for (const u of [...proOauthUsers, ...proLocalUsers]) {
      const isLocal = "phone" in u;
      const userType = isLocal ? "local" : "oauth";

      let targetPhone: string | null | undefined = isLocal ? (u as { phone?: string | null }).phone : null;
      const profile = await getSmartProfile(u.id, userType);

      if (!targetPhone && profile.basicInfo.phone) {
        targetPhone = String(profile.basicInfo.phone);
      }

      if (!targetPhone) {
        log.warn({ event: "monthly_report.no_phone", userId: u.id }, "Skipped a user without a phone number");
        continue;
      }

      if (!wantsWhatsappReport(profile.preferences)) continue;

      log.info({ event: "monthly_report.prepare", userId: u.id }, "Preparing a report");
      const reportStartedAt = Date.now();

      const [cachedReport] = await db
        .select()
        .from(monthlyReports)
        .where(
          and(
            eq(monthlyReports.userId, u.id),
            eq(monthlyReports.userType, userType),
            eq(monthlyReports.month, month),
          ),
        )
        .limit(1);

      let reportContent =
        !forceRefresh && isMonthlyReportCacheValid(cachedReport as ExistingMonthlyReport | undefined)
          ? cachedReport.aiReport ?? ""
          : "";

      let reportSource = reportContent ? "monthly_report_cache" : "monthly_report_semantic_facts";

      let formattedSpent = "0 ج.م";
      let topCategoryName = "عام";
      if (cachedReport) {
        formattedSpent = `${Math.round(Number(cachedReport.totalAmount || 0))} ج.م`;
        const cats = Array.isArray(cachedReport.topCategories) ? (cachedReport.topCategories as { category?: string }[]) : [];
        topCategoryName = cats[0]?.category || "عام";
      }

      if (reportContent) {
        log.info({ event: "monthly_report.cached", userId: u.id, month }, "Reusing a cached report");
      }

      try {
        if (!reportContent) {
          const factsPack = await buildMonthlyReportFactsPack(
            { userId: u.id, userType },
            month,
            {
              forceLive: forceRefresh,
              skipCache: forceRefresh,
            },
          );
          const facts = factsPack.facts;
          const totalIncome = numberFact(facts, "total_income");
          const totalExpense = numberFact(facts, "total_expense");
          const netFlow = numberFact(facts, "net_flow");
          const dailyAverage = numberFact(facts, "daily_average_expense");
          const topCategories = parseTopCategories(valueOfFact(facts, "top_categories"));
          formattedSpent = `${Math.round(totalExpense)} ج.م`;
          topCategoryName = topCategories[0]?.category || "عام";
          const userName = String((u as { name?: string | null }).name || profile.basicInfo.name || "صديقنا");
          const reportRoutes = await reportRoutesFor((u as { plan?: string | null }).plan);

          if (reportRoutes.length) {
            const systemPrompt =
              "أنت مستشار مالي مصري. اكتب تقرير واتساب شهري مختصر ودقيق. لا تخترع أي رقم خارج الحقائق.";
            const userPrompt = [
              `اكتب تقرير مالي لشهر ${month} للمستخدم ${userName}.`,
              "استخدم الحقائق التالية فقط. لا تستخدم أدوات ولا تطلب بيانات إضافية.",
              factsPack.factsBlock,
              "",
              'Output JSON فقط: {"response_text":"..."}',
            ].join("\n");

            const estimatedInputTokens = estimateTokensFromText(systemPrompt + "\n" + userPrompt);
            let budgetAllowed = false;
            try {
              await assertAiBudget(
                { id: u.id, type: userType, plan: (u as { plan?: string | null }).plan || "pro" },
                "report",
                estimatedInputTokens,
                s,
              );
              budgetAllowed = true;
            } catch {
              log.warn({ event: "monthly_report.budget_exceeded", userId: u.id }, "AI budget exceeded");
            }

            if (budgetAllowed) {
              const answer = await executeLlmChain(reportRoutes, {
                systemPrompt,
                userPrompt,
                // The old Fireworks client's own ceiling, kept so a report is as long as before.
                maxOutputTokens: Math.min(aiConfig.maxTokens, 4096),
                timeoutMs: 25_000,
                deadlineMs: 60_000,
              }).catch((error: unknown) => {
                // Failed attempts that reached a provider still cost it tokens.
                if (error instanceof LlmChainError) recordModelCalls({ id: u.id, type: userType }, "report", error.attempts, { tokens: 0 });
                throw error;
              });
              const modelToUse = answer.route.model;
              const tokensUsed = answer.attemptTotals.totalTokens;
              reportContent = parseReportText(answer.text);
              reportSource = "monthly_report_semantic_llm";
              // One row per paid attempt, each under the provider that served it.
              recordModelCalls({ id: u.id, type: userType }, "report", answer.attempts, {
                model: modelToUse,
                tokens: tokensUsed,
                providerSlug: answer.route.slug,
              });

              if (tokensUsed > 0) {
                await trackAiTokens(
                  { id: u.id, type: userType },
                  tokensUsed,
                  "report",
                  modelToUse,
                );
              }

              void recordAICostMetric({
                userId: u.id,
                userType,
                channel: "report",
                plan: "pro",
                intentKind: "report_request",
                model: modelToUse,
                inputTokens: estimatedInputTokens,
                outputTokens: Math.max(0, tokensUsed - estimatedInputTokens),
                totalTokens: tokensUsed,
                llmCalls: 1,
                toolCalls: 0,
                latencyMs: Date.now() - reportStartedAt,
                metadata: {
                  month,
                  source: reportSource,
                  factsSource: factsPack.source,
                  factsCacheKey: factsPack.cacheKey,
                  maxOutputTokens: aiConfig.maxTokens,
                  cacheVersion: MONTHLY_REPORT_CACHE_VERSION,
                  forceRefresh,
                  cachedPromptTokens: answer.attemptTotals.cachedTokens,
                  provider: answer.route.slug,
                },
              });
              log.info({ event: "monthly_report.tokens", userId: u.id, tokens: tokensUsed }, "Report model call finished");
            }
          }

          if (!reportContent) {
            reportContent = fallbackReportText({
              userName,
              month,
              factsBlock: factsPack.factsBlock,
              totalIncome,
              totalExpense,
              netFlow,
              topCategories,
            });
            reportSource = "monthly_report_deterministic_fallback";
          }

          const metadata = JSON.stringify({
            cacheVersion: MONTHLY_REPORT_CACHE_VERSION,
            source: reportSource,
            factsSource: factsPack.source,
            factsCacheKey: factsPack.cacheKey,
            generatedAt: new Date().toISOString(),
            forceRefresh,
          });

          const reportRow = {
            userId: u.id,
            userType,
            month,
            totalAmount: totalExpense.toFixed(2),
            totalIncome: totalIncome.toFixed(2),
            categoryBreakdown: topCategories,
            topCategories,
            dailyAverage: dailyAverage.toFixed(2),
            highestDay: null,
            insights: metadata,
            aiReport: reportContent,
          };

          if (cachedReport?.id) {
            await db
              .update(monthlyReports)
              .set(reportRow)
              .where(eq(monthlyReports.id, cachedReport.id));
          } else {
            await db.insert(monthlyReports).values(reportRow);
          }
        }
      } catch (err) {
        log.error({ err, event: "monthly_report.failed", userId: u.id }, "Monthly report generation failed");
        // Fallback message
        reportContent = `🌟 *تقريرك الشهري من SmartSpend* 🌟\n\nأهلاً بك!\nتم تجهيز ملخص شهر ${month}. يرجى فتح التطبيق للاطلاع على التفاصيل.`;
      }

      // 4. Send via WhatsApp Cloud API
      if (sendWhatsApp) {
        const [contact] = await db
          .select({ reportsConsent: whatsappContacts.reportsConsent, optedOutAt: whatsappContacts.optedOutAt })
          .from(whatsappContacts)
          .where(and(eq(whatsappContacts.userId, u.id), eq(whatsappContacts.userType, userType)))
          .limit(1);

        if (contact?.reportsConsent && !contact?.optedOutAt) {
          const outcome = await enqueueMessage({
            owner: { userId: u.id, userType: userType as "local" | "oauth" },
            to: targetPhone,
            purpose: "report",
            message: monthlyReportMessage(month, formattedSpent, topCategoryName),
          });
          if (outcome.enqueued) {
            log.info({ event: "monthly_report.enqueued", userId: u.id, phone: phoneTail(targetPhone) }, "Monthly report enqueued to outbox");
          } else {
            log.warn({ event: "monthly_report.enqueue_refused", userId: u.id, error: outcome.error }, "Monthly report enqueue was refused");
          }
        } else {
          log.info({ event: "monthly_report.skipped_consent", userId: u.id }, "User has not consented to WhatsApp reports");
        }
      } else {
        log.info({ event: "monthly_report.send_skipped", userId: u.id }, "Report generated without a WhatsApp send");
      }
    }

    log.info({ event: "monthly_report.done" }, "Monthly report job finished");
  } catch (err) {
    log.error({ event: "monthly_report.failed", err }, "Monthly report job failed");
  }
}
