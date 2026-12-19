import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, adminProcedure } from "./middleware";
import { db } from "./queries/connection";
import { getSystemSettings, invalidateSettingsCache } from "./lib/settings-cache";
import { businessDateKey } from "./lib/app-time";
import { invalidatePrincipal, revokeSession, setPlan, setRole } from "./lib/access-control";
import {
  users,
  localUsers,
  systemSettings,
  classificationLogs,
  proSubscriptions,
  userDictionaries,
  pushSubscriptions,
  pendingClarifications,
  notificationTemplates,
  notificationLogs,
  aiProviders,
  aiModels,
  aiTokenLedgers,
  adminAuditLogs,
} from "../db/schema";
import { logAdminAction } from "./lib/admin-audit";
import {
  discoverRemoteModels,
  invalidateAiConfig,
} from "./lib/ai-gateway";
import { openProviderKey, sealProviderKey } from "./lib/provider-key-crypto";
import {
  eq,
  sql,
  desc,
  count,
  and,
  gte,
  lte,
  inArray,
  or,
  like,
} from "drizzle-orm";
import {
  getApiKeyErrors as fetchApiKeyErrors,
  resolveApiKeyError as resolveError,
  classifyApiError,
} from "./lib/error-logger";
import { env } from "./lib/env";
import {
  SETTING_KEYS,
  isMaskedValue,
  maskSettingsForClient,
  settingDefaults,
} from "./lib/system-settings-registry";
import { BUILTIN_BASE_URLS } from "./lib/llm-provider-chain";
import { purgeUserData } from "./services/user-purge-service";
import { generalUsageResetKey } from "./lib/ai-usage-policy";


function isMissingTableError(err: unknown, table: string): boolean {
  const message = err instanceof Error ? err.message : String(err ?? "");
  return (
    message.includes(table) &&
    (message.includes("doesn't exist") ||
      message.includes("ER_NO_SUCH_TABLE") ||
      message.includes("Failed query"))
  );
}

/** Counts of classification logs over a period, as one grouped query returns them. */
export interface ClassificationQualityCounts {
  total: number;
  autoSaved: number;
  review: number;
  clarify: number;
  corrected: number;
  autoSavedCorrected: number;
  byModel: number;
  avgTimeMs: number;
}

const percent = (part: number, whole: number): number =>
  whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0;

/**
 * The quality of classification as the users lived it. The share of auto-saved answers the
 * user later changed is the silent-mistake rate: the one number that does not come from the
 * classifier's own opinion of itself.
 */
export function summarizeClassificationQuality(counts: ClassificationQualityCounts) {
  return {
    total: counts.total,
    autoSaveRate: percent(counts.autoSaved, counts.total),
    reviewRate: percent(counts.review, counts.total),
    clarifyRate: percent(counts.clarify, counts.total),
    correctionRate: percent(counts.corrected, counts.total),
    silentMistakeRate: percent(counts.autoSavedCorrected, counts.autoSaved),
    modelShare: percent(counts.byModel, counts.total),
    avgTimeMs: Math.round(counts.avgTimeMs),
  };
}

export const adminRouter = router({
  // ─── Update User Role ───
  updateUserRole: adminProcedure
    .input(
      z.object({
        userId: z.number(),
        userType: z.enum(["oauth", "local"]),
        role: z.enum(["user", "moderator", "admin"]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await setRole(input.userType, input.userId, input.role);
      await logAdminAction(ctx, {
        action: "UPDATE_USER_ROLE",
        targetType: "user",
        targetId: `${input.userType}:${input.userId}`,
        details: { newRole: input.role, userType: input.userType, userId: input.userId },
      });
      return { success: true, message: "تم تحديث الدور بنجاح" };
    }),

  // ─── Delete User ───
  deleteUser: adminProcedure
    .input(
      z.object({
        userId: z.number(),
        userType: z.enum(["oauth", "local"]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { userId, userType } = input;

      await db.transaction(async (tx) => {
        await purgeUserData(tx, userId, userType);
      });
      // The rows are gone, but a principal resolved a minute ago is still cached: without this the deleted
      // account keeps answering for up to fifteen minutes.
      await invalidatePrincipal(userType, userId);

      await logAdminAction(ctx, {
        action: "DELETE_USER",
        targetType: "user",
        targetId: `${userType}:${userId}`,
        details: { userId, userType },
      });

      return { success: true, message: "تم حذف المستخدم بنجاح" };
    }),

  // ─── Revoke Session ───
  revokeSession: adminProcedure
    .input(z.object({ sessionId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      // Ends the session everywhere it is remembered, not only in the table: see api/lib/access-control.ts.
      const revoked = await revokeSession({ sessionId: input.sessionId });
      if (revoked) {
        await logAdminAction(ctx, {
          action: "REVOKE_SESSION",
          targetType: "session",
          targetId: input.sessionId,
          details: { sessionId: input.sessionId },
        });
      }
      return revoked
        ? { success: true, message: "تم إلغاء الجلسة" }
        : { success: false, message: "الجلسة دي مش موجودة أصلاً" };
    }),

  // ─── Get Admin Audit Logs (GAP-36) ───
  getAuditLogs: adminProcedure
    .input(
      z
        .object({
          action: z.string().optional(),
          targetType: z.string().optional(),
          targetId: z.string().optional(),
          adminId: z.number().optional(),
          startDate: z.string().optional(),
          endDate: z.string().optional(),
          page: z.number().min(1).default(1),
          limit: z.number().min(1).max(200).default(50),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      const {
        action,
        targetType,
        targetId,
        adminId,
        startDate,
        endDate,
        page = 1,
        limit = 50,
      } = input ?? {};
      const offset = (page - 1) * limit;

      const filters = [];
      if (action) filters.push(eq(adminAuditLogs.action, action));
      if (targetType) filters.push(eq(adminAuditLogs.targetType, targetType));
      if (targetId) filters.push(eq(adminAuditLogs.targetId, targetId));
      if (adminId) filters.push(eq(adminAuditLogs.adminId, adminId));
      if (startDate) filters.push(gte(adminAuditLogs.createdAt, new Date(startDate)));
      if (endDate) filters.push(lte(adminAuditLogs.createdAt, new Date(endDate)));

      const rows = await db
        .select()
        .from(adminAuditLogs)
        .where(filters.length > 0 ? and(...filters) : undefined)
        .orderBy(desc(adminAuditLogs.createdAt))
        .limit(limit)
        .offset(offset);

      const totalResult = await db
        .select({ count: count() })
        .from(adminAuditLogs)
        .where(filters.length > 0 ? and(...filters) : undefined);

      const oauthAdminIds = [...new Set(rows.filter((r) => r.adminType === "oauth").map((r) => r.adminId))];
      const localAdminIds = [...new Set(rows.filter((r) => r.adminType === "local").map((r) => r.adminId))];

      const nameMap = new Map<string, string>();
      if (oauthAdminIds.length > 0) {
        const oauthAdmins = await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, oauthAdminIds));
        for (const a of oauthAdmins) nameMap.set(`oauth:${a.id}`, a.name);
      }
      if (localAdminIds.length > 0) {
        const localAdmins = await db.select({ id: localUsers.id, name: localUsers.name }).from(localUsers).where(inArray(localUsers.id, localAdminIds));
        for (const a of localAdmins) nameMap.set(`local:${a.id}`, a.name);
      }

      const enriched = rows.map((r) => ({
        ...r,
        adminName: nameMap.get(`${r.adminType}:${r.adminId}`) || "إداري",
      }));

      return {
        logs: enriched,
        total: totalResult[0]?.count ?? 0,
        page,
        limit,
      };
    }),

  // ─── AI System Settings (Professional) ───
  getSettings: adminProcedure.query(async () => {
    const settings = await getSystemSettings();
    // Defaults come from the registry, so a key the UI can edit is a key the server
    // knows about — the two lists cannot drift apart because there is only one.
    const config: Record<string, string> = settingDefaults();

    for (const [key, value] of Object.entries(settings)) {
      if (value) config[key] = value;
    }

    // Secrets leave as dots plus the last four characters. This response used to carry
    // every production API key in cleartext to the browser.
    return maskSettingsForClient(config);
  }),

  updateSettings: adminProcedure
    .input(z.record(z.string(), z.string()))
    .mutation(async ({ ctx, input }) => {
      // The allowlist IS the registry. Eight keys the UI renders (nvidia_api_key,
      // chatbot_*) were absent from the hand-written set this
      // replaces: the admin saw "saved" and the value was dropped on the floor.
      const allowedKeys = SETTING_KEYS;

      for (const [key, value] of Object.entries(input)) {
        if (!allowedKeys.has(key)) {
          console.warn(`[Admin] Rejected unknown setting key: ${key}`);
          continue;
        }
        // The client was sent dots for this key and has sent the dots back, which means
        // the admin did not touch the field. Writing it would replace a working API key
        // with the literal string "••••••••" — masking the response would otherwise turn
        // "edit one unrelated setting and save" into a site-wide outage.
        if (isMaskedValue(value)) {
          continue;
        }
        if (value !== undefined && value !== null) {
          await db
            .insert(systemSettings)
            .values({ key, value })
            .onDuplicateKeyUpdate({ set: { value } });
        }
      }
      invalidateSettingsCache();
      await logAdminAction(ctx, {
        action: "UPDATE_SYSTEM_SETTINGS",
        targetType: "system_settings",
        targetId: "global",
        details: {
          updatedKeys: Object.keys(input).filter(
            (k) => allowedKeys.has(k) && !isMaskedValue(input[k]),
          ),
        },
      });
      return { success: true, message: "تم تحديث الإعدادات بنجاح" };
    }),

  // ─── Update User Plan (with Ultra & persistent admin grant record) ───
  updateUserPlanV2: adminProcedure
    .input(
      z.object({
        userId: z.number(),
        userType: z.enum(["oauth", "local"]),
        plan: z.enum(["free", "pro", "ultra"]),
        durationDays: z.number().int().min(1).max(3650).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const now = new Date();
      const days = input.durationDays ?? 365;
      let afterCommit: (() => Promise<void>) | undefined;

      await db.transaction(async (tx) => {
        if (input.plan === "free") {
          await tx
            .update(proSubscriptions)
            .set({ status: "expired", autoRenew: false, endDate: now })
            .where(
              and(
                eq(proSubscriptions.userId, input.userId),
                eq(proSubscriptions.userType, input.userType),
                inArray(proSubscriptions.status, ["active", "cancelled"]),
              ),
            );
        } else {
          await tx
            .update(proSubscriptions)
            .set({ status: "expired", autoRenew: false, endDate: now })
            .where(
              and(
                eq(proSubscriptions.userId, input.userId),
                eq(proSubscriptions.userType, input.userType),
                eq(proSubscriptions.paymentMethod, "admin_grant"),
                inArray(proSubscriptions.status, ["active", "cancelled"]),
              ),
            );
          const endDate = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
          await tx.insert(proSubscriptions).values({
            userId: input.userId,
            userType: input.userType,
            plan: input.plan === "ultra" ? "ultra_monthly" : "pro_monthly",
            status: "active",
            autoRenew: false,
            startDate: now,
            endDate,
            paymentMethod: "admin_grant",
            transactionId: `admin_grant:${input.userType}:${input.userId}:${now.getTime()}`,
          });
        }
        const invalidate = await setPlan(input.userType, input.userId, input.plan, {
          tx,
          deferInvalidation: true,
        });
        if (invalidate) afterCommit = invalidate;
      });
      await afterCommit?.();

      await logAdminAction(ctx, {
        action: "UPDATE_USER_PLAN",
        targetType: "user",
        targetId: `${input.userType}:${input.userId}`,
        details: {
          newPlan: input.plan,
          durationDays: input.plan === "free" ? 0 : days,
          userType: input.userType,
          userId: input.userId,
        },
      });
      return { success: true, message: "تم تحديث الخطة بنجاح" };
    }),

  // ─── Reset User Tokens ───
  resetUserTokens: adminProcedure
    .input(
      z.object({
        userId: z.number(),
        userType: z.enum(["oauth", "local"]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const table = input.userType === "oauth" ? users : localUsers;
      await db
        .update(table)
        .set({ aiTokensUsed: 0 })
        .where(eq(table.id, input.userId));
      // The monthly budget reads the ledger: from now on this month only rows after the newest one count.
      const [last] = await db.select({ id: sql<number>`COALESCE(MAX(${aiTokenLedgers.id}), 0)` }).from(aiTokenLedgers);
      const key = generalUsageResetKey({ id: input.userId, type: input.userType });
      const value = `${businessDateKey().slice(0, 7)}:${Number(last?.id ?? 0)}`;
      await db.insert(systemSettings).values({ key, value }).onDuplicateKeyUpdate({ set: { value } });
      invalidateSettingsCache();
      await logAdminAction(ctx, {
        action: "RESET_USER_TOKENS",
        targetType: "user",
        targetId: `${input.userType}:${input.userId}`,
        details: { userId: input.userId, userType: input.userType },
      });
      return { success: true, message: "تم إعادة تعيين التوكنز" };
    }),

  getAvailableModels: adminProcedure.query(async () => {
    // 1. Fetch configured API key from database or env
    let apiKey = env.GEMINI_API_KEY || "";
    try {
      const cfg = await getSystemSettings();
      if (cfg.ai_api_key && cfg.ai_api_key !== "YOUR_GEMINI_API_KEY") {
        apiKey = cfg.ai_api_key;
      } else if (cfg.ai_api_key_2) {
        apiKey = cfg.ai_api_key_2;
      }
    } catch (err) {
      console.warn("Failed to load api key from DB, using env fallback:", err);
    }

    const fallbackGeminiModels = [
      {
        id: "gemini-3.5-flash",
        name: "Gemini 3.5 Flash",
        provider: "gemini",
        tier: "free",
        pricing: "مجاني / Free Tier",
        description: "أحدث الموديلات السريعة الفائقة لتحويل الصوت والتصنيف والتحليل السريع",
      },
      {
        id: "gemini-3.1-flash-lite",
        name: "Gemini 3.1 Flash-Lite",
        provider: "gemini",
        tier: "free",
        pricing: "مجاني / Free Tier",
        description: "سريع واقتصادي للغاية - مثالي للمهام السريعة وتحويل الصوت",
      },
      {
        id: "gemini-3.5-pro",
        name: "Gemini 3.5 Pro",
        provider: "gemini",
        tier: "pro",
        pricing: "ذكي للغاية ودقيق جداً",
        description: "النموذج الاحترافي الأحدث عالي الذكاء والدقة للمهام المركبة والتقارير",
      },
      {
        id: "gemini-2.0-flash-lite",
        name: "Gemini 2.0 Flash-Lite",
        provider: "gemini",
        tier: "free",
        pricing: "خفيف وسريع",
        description: "موديل خفيف وسريع جداً",
      },
      {
        id: "gemini-2.0-flash",
        name: "Gemini 2.0 Flash",
        provider: "gemini",
        tier: "free",
        pricing: "$0.10/$0.40 /1M",
        description: "سريع وقوي",
      },
    ];

    const fallbackGroqModels = [
      {
        id: "whisper-large-v3",
        name: "Whisper Large V3 (Groq)",
        provider: "groq",
        tier: "free",
        pricing: "مجاني / Free",
        description: "المحرك الصوتي الفائق لتحويل الصوت لنص",
      },
      {
        id: "whisper-large-v3-turbo",
        name: "Whisper V3 Turbo (Groq)",
        provider: "groq",
        tier: "free",
        pricing: "مجاني / Free",
        description: "المحرك الصوتي الأسرع لتحويل الصوت لنص",
      },
      {
        id: "llama-3.1-8b-instant",
        name: "Llama 3.1 8B Instant",
        provider: "groq",
        tier: "free",
        pricing: "$0.05/$0.08 /1M",
        description: "الأسرع والأرخص - ينصح لأول نطاق Free",
      },
      {
        id: "openai/gpt-oss-120b",
        name: "GPT-OSS 120B (Groq)",
        provider: "groq",
        tier: "pro",
        pricing: "حسب أسعار Groq",
        description: "بديل Gemini لما يقع - محتاج مفتاح Groq مدفوع (Dev tier) عشان يقرا التسجيلات",
      },
      {
        id: "deepseek-r1-distill-llama-70b",
        name: "DeepSeek R1 Distill (Groq)",
        provider: "groq",
        tier: "free",
        pricing: "مجاني / Free",
        description: "موديل تفكير قوي وسريع للتحليل المعقد",
      },
      {
        id: "qwen/qwen3-32b",
        name: "Qwen3 32B (Groq)",
        provider: "groq",
        tier: "pro",
        pricing: "$0.29/$0.59 /1M",
        description: "قوي وأرخص من 70B",
      },
      {
        id: "gemma2-9b-it",
        name: "Gemma2 9B (Groq)",
        provider: "groq",
        tier: "free",
        pricing: "$0.20/$0.20 /1M",
        description: "مفتوح المصدر على Groq",
      },
      {
        id: "openai/gpt-oss-120b",
        name: "GPT-OSS 120B (Groq)",
        provider: "groq",
        tier: "ultra",
        pricing: "مخصص",
        description: "الأقوى على Groq - للحالات الصعبة",
      },
      {
        id: "openai/gpt-oss-20b",
        name: "GPT-OSS 20B (Groq)",
        provider: "groq",
        tier: "pro",
        pricing: "$0.40/$0.60 /1M",
        description: "موديل ممتاز للتصنيف مفتوح المصدر",
      },
    ];

    let geminiModels = [...fallbackGeminiModels];

    if (apiKey && apiKey !== "YOUR_GEMINI_API_KEY" && apiKey !== "your_api_key_here") {
      try {
        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`);
        if (response.ok) {
          const data = await response.json();
          const apiModels = data.models || [];
          const dynamicModels = apiModels
            .filter((m: any) => {
              const name = m.name || "";
              const supportsGen = m.supportedGenerationMethods?.includes("generateContent") || false;
              return supportsGen && 
                     !name.includes("embedding") && 
                     !name.includes("aqa") &&
                     !name.includes("imagen") &&
                     !name.includes("veo") &&
                     !name.includes("1.5-preview") &&
                     !name.includes("1.6-preview") &&
                     !name.includes("robotics");
            })
            .map((m: any) => {
              const id = m.name.replace("models/", "");
              const isPro = id.includes("pro") || id.includes("ultra");
              return {
                id,
                name: m.displayName || id,
                provider: "gemini",
                tier: isPro ? "pro" : "free",
                pricing: isPro ? "Professional Tier" : "مجاني / Free Tier",
                description: m.description || "نموذج مستخرج ديناميكياً من الـ API key الخاص بك",
              };
            });
            
          if (dynamicModels.length > 0) {
            const seen = new Set<string>();
            const merged: typeof fallbackGeminiModels = [];
            dynamicModels.forEach((m: any) => {
              if (!seen.has(m.id)) {
                seen.add(m.id);
                merged.push(m);
              }
            });
            fallbackGeminiModels.forEach((m) => {
              if (!seen.has(m.id)) {
                seen.add(m.id);
                merged.push(m);
              }
            });
            geminiModels = merged;
          }
        }
      } catch (err) {
        console.warn("Failed to fetch dynamic models list from Google API:", err);
      }
    }

    const fallbackFireworksModels = [
      {
        id: "accounts/fireworks/models/deepseek-v4-flash",
        name: "DeepSeek V4 Flash (Fireworks)",
        provider: "fireworks",
        tier: "free",
        pricing: "سريع واقتصادي / Fast",
        description: "موديل تفكير خفيف وسريع جداً مع ذاكرة 1M توكن",
      },
      {
        id: "accounts/fireworks/models/deepseek-v4-pro",
        name: "DeepSeek V4 Pro (Fireworks)",
        provider: "fireworks",
        tier: "pro",
        pricing: "ذكي للغاية / Smart",
        description: "موديل تفكير متطور للمهام المعقدة والتحليل المتقدم مع ذاكرة 1M توكن",
      }
    ];

    return {
      models: [...geminiModels, ...fallbackGroqModels, ...fallbackFireworksModels],
    };
  }),

  // ─── Classification quality, as users lived it ───
  // Decisions, corrections and model use over the last days, current and previous period.
  getClassificationQuality: adminProcedure
    .input(z.object({ days: z.number().int().min(1).max(90).default(30) }).optional())
    .query(async ({ input }) => {
      const days = input?.days ?? 30;
      const now = Date.now();
      const periodOf = async (from: Date, to: Date) => {
        const [row] = await db
          .select({
            total: count(),
            autoSaved: sql<number>`SUM(CASE WHEN ${classificationLogs.decision} = 'auto_save' THEN 1 ELSE 0 END)`,
            review: sql<number>`SUM(CASE WHEN ${classificationLogs.decision} = 'review' THEN 1 ELSE 0 END)`,
            clarify: sql<number>`SUM(CASE WHEN ${classificationLogs.decision} = 'clarify' THEN 1 ELSE 0 END)`,
            corrected: sql<number>`SUM(CASE WHEN ${classificationLogs.wasCorrected} = true THEN 1 ELSE 0 END)`,
            autoSavedCorrected: sql<number>`SUM(CASE WHEN ${classificationLogs.wasCorrected} = true AND ${classificationLogs.decision} = 'auto_save' THEN 1 ELSE 0 END)`,
            byModel: sql<number>`SUM(CASE WHEN ${classificationLogs.parsedBy} IN ('ai', 'hybrid') THEN 1 ELSE 0 END)`,
            avgTimeMs: sql<number>`AVG(${classificationLogs.processingTimeMs})`,
          })
          .from(classificationLogs)
          .where(and(gte(classificationLogs.createdAt, from), lte(classificationLogs.createdAt, to)));
        return summarizeClassificationQuality({
          total: Number(row?.total ?? 0),
          autoSaved: Number(row?.autoSaved ?? 0),
          review: Number(row?.review ?? 0),
          clarify: Number(row?.clarify ?? 0),
          corrected: Number(row?.corrected ?? 0),
          autoSavedCorrected: Number(row?.autoSavedCorrected ?? 0),
          byModel: Number(row?.byModel ?? 0),
          avgTimeMs: Number(row?.avgTimeMs ?? 0),
        });
      };
      const span = days * 24 * 60 * 60 * 1000;
      try {
        return {
          days,
          current: await periodOf(new Date(now - span), new Date(now)),
          previous: await periodOf(new Date(now - 2 * span), new Date(now - span)),
        };
      } catch (err) {
        if (!isMissingTableError(err, "classification_logs")) throw err;
        const empty = summarizeClassificationQuality({ total: 0, autoSaved: 0, review: 0, clarify: 0, corrected: 0, autoSavedCorrected: 0, byModel: 0, avgTimeMs: 0 });
        return { days, current: empty, previous: empty };
      }
    }),

  setUserTokenLimit: adminProcedure
    .input(
      z.object({
        userId: z.number(),
        userType: z.enum(["oauth", "local"]),
        monthlyTokenLimit: z.number().min(0).max(10_000_000),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const key = `user_token_limit_${input.userType}_${input.userId}`;
      const existing = await db
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.key, key))
        .limit(1);
      if (existing[0]) {
        await db
          .update(systemSettings)
          .set({ value: String(input.monthlyTokenLimit) })
          .where(eq(systemSettings.key, key));
      } else {
        await db
          .insert(systemSettings)
          .values({ key, value: String(input.monthlyTokenLimit) });
      }
      invalidateSettingsCache();
      await logAdminAction(ctx, {
        action: "SET_USER_TOKEN_LIMIT",
        targetType: "user",
        targetId: `${input.userType}:${input.userId}`,
        details: { limit: input.monthlyTokenLimit, userId: input.userId, userType: input.userType },
      });
      return { success: true, key, limit: input.monthlyTokenLimit };
    }),

  // ─── API Key Error Monitoring ───
  getApiKeyErrors: adminProcedure
    .input(
      z
        .object({
          unresolvedOnly: z.boolean().default(false),
          limit: z.number().default(100),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      const { unresolvedOnly = false, limit = 100 } = input ?? {};
      try {
        return await fetchApiKeyErrors({ unresolvedOnly, limit });
      } catch (err: any) {
        // If table doesn't exist yet, return empty
        if (
          err?.message?.includes("doesn't exist") ||
          err?.message?.includes("no such table")
        ) {
          return [];
        }
        throw err;
      }
    }),



  getPendingClarifications: adminProcedure.query(async () => {
    return await db.select().from(pendingClarifications).orderBy(desc(pendingClarifications.createdAt));
  }),

  resolveClarification: adminProcedure
    .input(z.object({ id: z.number(), status: z.enum(["resolved", "ignored"]) }))
    .mutation(async ({ ctx, input }) => {
      await db.update(pendingClarifications).set({ status: input.status }).where(eq(pendingClarifications.id, input.id));
      await logAdminAction(ctx, {
        action: "RESOLVE_CLARIFICATION",
        targetType: "pending_clarification",
        targetId: input.id,
        details: { status: input.status },
      });
      return { success: true };
    }),

  resolveApiKeyError: adminProcedure
    .input(z.object({ errorId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await resolveError(input.errorId);
      await logAdminAction(ctx, {
        action: "RESOLVE_API_KEY_ERROR",
        targetType: "api_key_error",
        targetId: input.errorId,
      });
      return { success: true };
    }),

  // ─── Test/Validate API Key ───
  /**
   * Check a key against any provider, not a fixed list of four.
   *
   * This replaces four branches that were identical apart from a URL - and whose
   * enum made it impossible to test a key for OpenRouter, DeepSeek, or anything else
   * the admin adds, even though `ai_providers` accepts arbitrary providers and the
   * default base URL in the provider manager is OpenRouter's.
   *
   * It also returns the models the key can actually reach, so the model dropdowns stop
   * being hand-maintained lists that go stale the week a provider ships something new.
   */
  validateApiKey: adminProcedure
    .input(
      z.object({
        provider: z.string().min(1),
        apiKey: z.string().min(1),
        /** Required only for a provider the product does not ship a URL for. */
        baseUrl: z.string().optional(),
        protocol: z.enum(["openai", "gemini", "anthropic"]).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const protocol =
        input.protocol || (input.provider === "gemini" ? "gemini" : input.provider === "anthropic" ? "anthropic" : "openai");
      const baseUrl = input.baseUrl || BUILTIN_BASE_URLS[input.provider] || "";

      if (protocol === "openai" && !baseUrl) {
        return {
          valid: false,
          status: 0,
          errorType: "config" as const,
          message: "مزود غير معروف: أضف عنوان الـ API (baseUrl) أولاً",
          models: [] as string[],
        };
      }

      try {
        // Listing models is the cheapest call that proves a key works, and it is the
        // one piece of information the admin needs next anyway.
        const discovered = await discoverRemoteModels(baseUrl, input.apiKey, protocol);
        return {
          valid: true,
          status: 200,
          errorType: null,
          message: `المفتاح يعمل بشكل سليم ✅ (${discovered.length} موديل متاح)`,
          models: discovered.map((m) => m.id),
        };
      } catch (err: any) {
        const raw = String(err?.message || "");
        const status = Number(raw.match(/\((\d{3})\)/)?.[1] || 0);
        return {
          valid: false,
          status,
          errorType: classifyApiError(status || undefined, raw),
          message: raw.substring(0, 300) || "خطأ غير متوقع",
          models: [] as string[],
        };
      }
    }),

  /**
   * Live health for every configured provider, replacing a dot that was always green.
   *
   * `ai_providers.healthStatus` now has two writers: the classification circuit breaker
   * records what it learns during real traffic, and this records a deliberate check.
   */
  checkProviderHealth: adminProcedure.mutation(async () => {
    const providers = await db
      .select()
      .from(aiProviders)
      .where(eq(aiProviders.isActive, true))
      .orderBy(aiProviders.priority);

    const results = await Promise.all(
      providers.map(async (provider) => {
        const startedAt = Date.now();
        const apiKey = openProviderKey(provider.apiKeyEncrypted).key;
        if (!apiKey) {
          return {
            slug: provider.slug,
            displayName: provider.displayName,
            status: "down" as const,
            latencyMs: 0,
            modelCount: 0,
            message: "لا يوجد مفتاح صالح (قد يحتاج إعادة إدخال)",
          };
        }

        try {
          const models = await discoverRemoteModels(
            provider.baseUrl,
            apiKey,
            provider.protocol,
          );
          return {
            slug: provider.slug,
            displayName: provider.displayName,
            status: "healthy" as const,
            latencyMs: Date.now() - startedAt,
            modelCount: models.length,
            message: "يعمل",
          };
        } catch (err: any) {
          return {
            slug: provider.slug,
            displayName: provider.displayName,
            status: "down" as const,
            latencyMs: Date.now() - startedAt,
            modelCount: 0,
            message: String(err?.message || "").substring(0, 200),
          };
        }
      }),
    );

    // One write per provider, reflecting what was just observed rather than a default.
    await Promise.all(
      results.map((r) =>
        db
          .update(aiProviders)
          .set({ healthStatus: r.status, lastHealthCheck: new Date() })
          .where(eq(aiProviders.slug, r.slug)),
      ),
    );

    return { checkedAt: new Date().toISOString(), providers: results };
  }),


  // ─── Get Learned Rules (Muscle Memory / Auto-Learning) ───
  getLearnedRules: adminProcedure
    .input(
      z
        .object({
          page: z.number().default(1),
          limit: z.number().default(50),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      const { page = 1, limit = 50 } = input ?? {};
      const offset = (page - 1) * limit;

      const rules = await db
        .select()
        .from(userDictionaries)
        .orderBy(desc(userDictionaries.createdAt))
        .limit(limit)
        .offset(offset);

      const total = await db.select({ count: count() }).from(userDictionaries);

      const oauthIds = [
        ...new Set(
          rules.filter((r) => r.userType === "oauth").map((r) => r.userId),
        ),
      ];
      const localIds = [
        ...new Set(
          rules.filter((r) => r.userType === "local").map((r) => r.userId),
        ),
      ];

      const oauthNameRows =
        oauthIds.length > 0
          ? await db
              .select({ id: users.id, name: users.name })
              .from(users)
              .where(inArray(users.id, oauthIds))
          : [];
      const localNameRows =
        localIds.length > 0
          ? await db
              .select({ id: localUsers.id, name: localUsers.name })
              .from(localUsers)
              .where(inArray(localUsers.id, localIds))
          : [];

      const userMap = new Map<string, string>();
      for (const r of oauthNameRows) userMap.set(`oauth:${r.id}`, r.name);
      for (const r of localNameRows) userMap.set(`local:${r.id}`, r.name);

      const enriched = rules.map((r) => ({
        ...r,
        userName: userMap.get(`${r.userType}:${r.userId}`) || "مجهول",
      }));

      return {
        rules: enriched,
        total: total[0]?.count ?? 0,
        page,
        limit,
      };
    }),

  // ─── Delete Learned Rule ───
  deleteLearnedRule: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await db
        .delete(userDictionaries)
        .where(eq(userDictionaries.id, input.id));
      await logAdminAction(ctx, {
        action: "DELETE_LEARNED_RULE",
        targetType: "user_dictionary",
        targetId: input.id,
        details: { id: input.id },
      });
      return { success: true, message: "تم حذف القاعدة بنجاح" };
    }),

  // ─── Notification Templates CRUD ───
  getNotificationTemplates: adminProcedure.query(async () => {
    return await db.select().from(notificationTemplates).orderBy(desc(notificationTemplates.createdAt));
  }),

  createNotificationTemplate: adminProcedure
    .input(z.object({
      name: z.string().min(1),
      eventType: z.string().min(1),
      titleTemplate: z.string().optional(),
      bodyTemplate: z.string().optional(),
      titleTemplateAr: z.string().optional(),
      bodyTemplateAr: z.string().optional(),
      titleTemplateEn: z.string().optional(),
      bodyTemplateEn: z.string().optional(),
      targetSegment: z.any().optional(),
      sendAt: z.string().optional()
    }))
    .mutation(async ({ input, ctx }) => {
      await db.insert(notificationTemplates).values({
        name: input.name,
        eventType: input.eventType,
        titleTemplate: input.titleTemplate || input.titleTemplateAr || "",
        bodyTemplate: input.bodyTemplate || input.bodyTemplateAr || "",
        titleTemplateAr: input.titleTemplateAr || input.titleTemplate || "",
        bodyTemplateAr: input.bodyTemplateAr || input.bodyTemplate || "",
        titleTemplateEn: input.titleTemplateEn || "",
        bodyTemplateEn: input.bodyTemplateEn || "",
        targetSegment: input.targetSegment ? JSON.stringify(input.targetSegment) : null,
        sendAt: input.sendAt ? new Date(input.sendAt) : null,
        createdBy: ctx.user.id
      });
      await logAdminAction(ctx, {
        action: "CREATE_NOTIFICATION_TEMPLATE",
        targetType: "notification_template",
        targetId: input.name,
        details: { name: input.name, eventType: input.eventType },
      });
      return { success: true };
    }),

  updateNotificationTemplate: adminProcedure
    .input(z.object({
      id: z.number(),
      name: z.string().min(1),
      titleTemplateAr: z.string().min(1),
      bodyTemplateAr: z.string().min(1),
      titleTemplateEn: z.string().optional(),
      bodyTemplateEn: z.string().optional(),
      targetSegment: z.any().optional(),
      sendAt: z.string().optional()
    }))
    .mutation(async ({ ctx, input }) => {
      await db.update(notificationTemplates)
        .set({
          name: input.name,
          titleTemplate: input.titleTemplateAr,
          bodyTemplate: input.bodyTemplateAr,
          titleTemplateAr: input.titleTemplateAr,
          bodyTemplateAr: input.bodyTemplateAr,
          titleTemplateEn: input.titleTemplateEn || "",
          bodyTemplateEn: input.bodyTemplateEn || "",
          targetSegment: input.targetSegment ? JSON.stringify(input.targetSegment) : null,
          sendAt: input.sendAt ? new Date(input.sendAt) : null,
        })
        .where(eq(notificationTemplates.id, input.id));
      await logAdminAction(ctx, {
        action: "UPDATE_NOTIFICATION_TEMPLATE",
        targetType: "notification_template",
        targetId: input.id,
        details: { id: input.id, name: input.name },
      });
      return { success: true };
    }),

  toggleNotificationTemplate: adminProcedure
    .input(z.object({ id: z.number(), isActive: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await db.update(notificationTemplates).set({ isActive: input.isActive }).where(eq(notificationTemplates.id, input.id));
      await logAdminAction(ctx, {
        action: "TOGGLE_NOTIFICATION_TEMPLATE",
        targetType: "notification_template",
        targetId: input.id,
        details: { id: input.id, isActive: input.isActive },
      });
      return { success: true };
    }),

  deleteNotificationTemplate: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await db.delete(notificationTemplates).where(eq(notificationTemplates.id, input.id));
      await logAdminAction(ctx, {
        action: "DELETE_NOTIFICATION_TEMPLATE",
        targetType: "notification_template",
        targetId: input.id,
        details: { id: input.id },
      });
      return { success: true, message: "تم حذف الحملة بنجاح" };
    }),

  getNotificationLogs: adminProcedure.query(async () => {
    return await db.select().from(notificationLogs).orderBy(desc(notificationLogs.sentAt)).limit(100);
  }),

    sendInstantNotification: adminProcedure
    .input(z.object({
      // `self`: the admin's own devices, to check delivery end to end.
      targetType: z.enum(["all", "free", "pro", "ultra", "specific", "self"]),
      targetUserId: z.union([z.string(), z.number()]).optional(),
      targetUserType: z.string().optional(),
      title: z.string().min(1).max(120),
      body: z.string().min(1).max(500),
      actionUrl: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      // The devices are chosen in SQL: never every subscription loaded to be filtered here.
      const planIn = (plan: string) => or(
        and(eq(pushSubscriptions.userType, "oauth"), inArray(pushSubscriptions.userId, db.select({ id: users.id }).from(users).where(eq(users.plan, plan)))),
        and(eq(pushSubscriptions.userType, "local"), inArray(pushSubscriptions.userId, db.select({ id: localUsers.id }).from(localUsers).where(eq(localUsers.plan, plan)))),
      );
      const specificId = Number(input.targetUserId);
      if (input.targetType === "specific" && !(Number.isInteger(specificId) && specificId > 0)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "اختار الشخص الأول." });
      }
      const where =
        input.targetType === "self"
          ? and(eq(pushSubscriptions.userId, ctx.user.id as number), eq(pushSubscriptions.userType, ctx.user.type))
          : input.targetType === "specific"
            ? and(eq(pushSubscriptions.userId, specificId), input.targetUserType ? eq(pushSubscriptions.userType, input.targetUserType) : undefined)
            : input.targetType === "all"
              ? undefined
              : planIn(input.targetType);
      const targetSubs = await db.select().from(pushSubscriptions).where(where);

      const { sendPushBatch } = await import("./notification-engine");
      const report = await sendPushBatch(targetSubs.map((sub) => ({
        sub,
        title: input.title,
        body: input.body,
        actionUrl: input.actionUrl || "/notifications",
        type: "admin_broadcast",
        lang: "ar",
      })));

      // One log row per person, saying whether any of their devices took it.
      const people = new Map<string, { userId: number; userType: string }>();
      for (const sub of targetSubs) people.set(`${sub.userType}:${sub.userId}`, { userId: sub.userId, userType: sub.userType });
      const errorMessage = Object.entries(report.errors).map(([code, count]) => `${code} x${count}`).join(", ").slice(0, 500) || null;
      const rows = [...people.entries()].map(([key, person]) => {
        const reached = report.reachedUsers.has(key);
        return { templateId: null, ...person, sentVia: "push", status: reached ? "sent" : "failed", errorMessage: reached ? null : errorMessage, sentAt: new Date() };
      });
      for (let i = 0; i < rows.length; i += 500) await db.insert(notificationLogs).values(rows.slice(i, i + 500));

      await logAdminAction(ctx, {
        action: "SEND_INSTANT_NOTIFICATION",
        targetType: "instant_notification",
        targetId: input.targetType,
        details: { targetType: input.targetType, devices: report.devices, sent: report.sent, failed: report.failed, removed: report.removed },
      });

      return {
        success: report.sent > 0,
        people: people.size,
        devices: report.devices,
        sent: report.sent,
        failed: report.failed,
        removed: report.removed,
        errors: report.errors,
        // Kept for the console builds that read it.
        sentCount: report.sent,
        message:
          report.devices === 0
            ? "مفيش ولا جهاز متسجّل للإشعارات عند اللي اخترتهم."
            : `وصل لـ ${report.sent} من ${report.devices} جهاز` + (report.removed ? `، واتشال ${report.removed} جهاز التطبيق اتمسح منه` : "") + ".",
      };
    }),

    getNotificationStats: adminProcedure.query(async () => {
    // Counted in SQL: the tokens never leave the database for a number.
    const { pushDeviceStats } = await import("./notification-engine");
    return pushDeviceStats();
  }),

  // ─── Universal AI Provider & Model Management ───
  getAiProviders: adminProcedure.query(async () => {
    const list = await db.select().from(aiProviders).orderBy(aiProviders.priority);
    return list.map((p) => {
      // Which secret the key is on is what the card shows: an unreadable key has to be entered again, and a
      // key still on JWT_SECRET is lost if JWT_SECRET is rotated before AI_GATEWAY_SECRET is set.
      const key = openProviderKey(p.apiKeyEncrypted);
      const mask = key.key.length >= 4 ? "••••••••" + key.key.slice(-4) : "••••••••";
      return {
        id: p.id,
        slug: p.slug,
        displayName: p.displayName,
        protocol: p.protocol,
        baseUrl: p.baseUrl,
        apiKeyMasked: mask,
        keyState: key.state,
        keySecret: key.secret ?? null,
        supportsModelDiscovery: p.supportsModelDiscovery,
        isActive: p.isActive,
        priority: p.priority,
        healthStatus: p.healthStatus,
        lastHealthCheck: p.lastHealthCheck,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      };
    });
  }),

  addAiProvider: adminProcedure
    .input(
      z.object({
        slug: z.string().min(2).max(50),
        displayName: z.string().min(2).max(100),
        protocol: z.enum(["openai", "gemini", "anthropic"]).default("openai"),
        baseUrl: z.string().url(),
        apiKey: z.string().min(1),
        priority: z.number().int().default(10),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const encrypted = sealProviderKey(input.apiKey);
      const [newRow] = await db.insert(aiProviders).values({
        slug: input.slug.toLowerCase().trim(),
        displayName: input.displayName.trim(),
        protocol: input.protocol,
        baseUrl: input.baseUrl.trim(),
        apiKeyEncrypted: encrypted,
        priority: input.priority,
        isActive: true,
      });
      await invalidateAiConfig();
      await logAdminAction(ctx, {
        action: "ADD_AI_PROVIDER",
        targetType: "ai_provider",
        targetId: input.slug,
        details: { slug: input.slug, protocol: input.protocol },
      });
      return { success: true, id: newRow.insertId };
    }),

  updateAiProvider: adminProcedure
    .input(
      z.object({
        id: z.number().int(),
        displayName: z.string().min(2).max(100).optional(),
        protocol: z.enum(["openai", "gemini", "anthropic"]).optional(),
        baseUrl: z.string().url().optional(),
        apiKey: z.string().min(1).optional(),
        priority: z.number().int().optional(),
        isActive: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const updateData: Record<string, any> = {};
      if (input.displayName !== undefined) updateData.displayName = input.displayName.trim();
      if (input.protocol !== undefined) updateData.protocol = input.protocol;
      if (input.baseUrl !== undefined) updateData.baseUrl = input.baseUrl.trim();
      if (input.apiKey !== undefined) updateData.apiKeyEncrypted = sealProviderKey(input.apiKey);
      if (input.priority !== undefined) updateData.priority = input.priority;
      if (input.isActive !== undefined) updateData.isActive = input.isActive;

      if (Object.keys(updateData).length === 0) {
        return { success: true };
      }

      await db.update(aiProviders).set(updateData).where(eq(aiProviders.id, input.id));
      await invalidateAiConfig();
      const safeDetails = { ...updateData };
      delete safeDetails.apiKeyEncrypted;
      await logAdminAction(ctx, {
        action: "UPDATE_AI_PROVIDER",
        targetType: "ai_provider",
        targetId: input.id,
        details: { id: input.id, ...safeDetails },
      });
      return { success: true };
    }),

  deleteAiProvider: adminProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      await db.transaction(async (tx) => {
        await tx.delete(aiModels).where(eq(aiModels.providerId, input.id));
        await tx.delete(aiProviders).where(eq(aiProviders.id, input.id));
      });
      await invalidateAiConfig();
      await logAdminAction(ctx, {
        action: "DELETE_AI_PROVIDER",
        targetType: "ai_provider",
        targetId: input.id,
        details: { id: input.id },
      });
      return { success: true };
    }),

  getAiModels: adminProcedure.query(async () => {
    return await db.select().from(aiModels).orderBy(desc(aiModels.createdAt));
  }),

});

