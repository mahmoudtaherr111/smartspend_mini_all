import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, adminProcedure } from "./middleware";
import { db } from "./queries/connection";
import { getSystemSettings, invalidateSettingsCache } from "./lib/settings-cache";
import { businessDateKey } from "./lib/app-time";
import { APP_VERSION, MIN_VERSION_SETTINGS, compareVersions } from "../contracts/app-version";
import { minVersionImpact } from "./lib/client-platform";
import { assertOtherAdminRemains, invalidatePrincipal, revokeSession, setPlan, setRole } from "./lib/access-control";
import {
  users,
  localUsers,
  systemSettings,
  classificationLogs,
  proSubscriptions,
  userCorrectionRules,
  userDictionaries,
  pendingClarifications,
  captureSources,
  notificationTemplates,
  notificationLogs,
  aiProviders,
  aiModels,
  aiTokenLedgers,
  adminAuditLogs,
  recordingRequests,
  recordingUsageMonthly,
  storePurchases,
} from "../db/schema";
import { logAdminAction } from "./lib/admin-audit";
import { parsePausedSources } from "./lib/capture/intake";
import {
  discoverRemoteModels,
  invalidateAiConfig,
} from "./lib/ai-gateway";
import { openProviderKey, sealProviderKey } from "./lib/provider-key-crypto";
import { assertSafePublicHttpsUrl } from "./lib/ssrf-guard";
import {
  eq,
  like,
  or,
  sql,
  desc,
  count,
  and,
  gte,
  lt,
  lte,
  inArray,
} from "drizzle-orm";
import {
  getApiKeyErrors as fetchApiKeyErrors,
  resolveApiKeyError as resolveError,
  classifyApiError,
} from "./lib/error-logger";
import {
  SECRET_KEYS,
  SETTING_KEYS,
  isMaskedValue,
  maskSettingsForClient,
  settingDefaults,
  validateSettingValue,
} from "./lib/system-settings-registry";
import { BUILTIN_BASE_URLS } from "./lib/llm-provider-chain";
import { purgeUserData } from "./services/user-purge-service";
import {
  formatRecordingUsageReset,
  generalUsageResetKey,
  recordingUsageResetKey,
  userLimitKey,
  userRecordingLimitKey,
} from "./lib/ai-usage-policy";
import { PAYING_STATES, entitlementForStoreProduct, grantsAccess, type EntitlementState } from "./lib/store-billing/entitlement";

const PLAN_RANK: Record<"free" | "pro" | "ultra", number> = { free: 0, pro: 1, ultra: 2 };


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
      let afterCommit: (() => Promise<void>) | undefined;
      await db.transaction(async (tx) => {
        if (input.role !== "admin") {
          await assertOtherAdminRemains({ userType: input.userType, userId: input.userId }, tx);
        }
        const invalidate = await setRole(input.userType, input.userId, input.role, {
          tx,
          deferInvalidation: true,
        });
        if (invalidate) afterCommit = invalidate;
      });
      await afterCommit?.();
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
      if (ctx.user.id === userId && ctx.user.type === userType) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "ماينفعش تمسح حسابك بنفسك من هنا." });
      }

      await db.transaction(async (tx) => {
        await assertOtherAdminRemains({ userType, userId }, tx);
        await purgeUserData(tx, userId, userType);
      });
      invalidateSettingsCache();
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
      const before = await getSystemSettings();

      // A wrong "oldest version allowed" locks people out of an app they cannot update, so it is checked before
      // anything is written (including requiring a valid https:// store link whenever forced update is enabled).
      const storeUrlSettings: Record<"android" | "ios", string> = {
        android: "mobile_store_url_android",
        ios: "mobile_store_url_ios",
      };
      const isHttpsStoreUrl = (raw: string | undefined) => {
        if (!raw) return false;
        try {
          const parsed = new URL(raw);
          return parsed.protocol === "https:" && Boolean(parsed.hostname);
        } catch {
          return false;
        }
      };
      for (const [platform, minKey] of Object.entries(MIN_VERSION_SETTINGS) as ["android" | "ios", string][]) {
        const storeKey = storeUrlSettings[platform];
        const nextStoreUrl = input[storeKey] !== undefined ? input[storeKey].trim() : before[storeKey];
        if (input[storeKey] !== undefined && input[storeKey].trim() !== "" && !isHttpsStoreUrl(nextStoreUrl)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "رابط المتجر لازم يبدأ بـ https:// ويكون رابط صحيح.",
          });
        }
        const value = input[minKey];
        if (value && value !== before[minKey]) {
          if (!APP_VERSION.test(value)) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "رقم الإصدار لازم يبقى بالشكل 1.2.3" });
          }
          const { newest } = await minVersionImpact(platform, value);
          if (newest && compareVersions(value, newest) > 0) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `أحدث إصدار ${platform === "ios" ? "آيفون" : "أندرويد"} شوفناه عند الناس ${newest}. لو طلبت ${value} محدش هيعرف يفتح التطبيق.`,
            });
          }
        }
        const nextMinVersion = input[minKey] !== undefined ? input[minKey] : before[minKey];
        if (nextMinVersion && (input[minKey] !== undefined || input[storeKey] !== undefined) && !isHttpsStoreUrl(nextStoreUrl)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "حط رابط المتجر الصحيح (https://) الأول قبل ما تفعّل أقل إصدار مسموح.",
          });
        }
      }

      // Validate and normalize paused capture sources against known catalog slugs.
      const normalizedInput: Record<string, string> = { ...input };
      if (input.capture_paused_sources !== undefined && !isMaskedValue(input.capture_paused_sources)) {
        const requested = parsePausedSources(input.capture_paused_sources);
        if (requested.length > 0) {
          const knownRows = await db.select({ slug: captureSources.slug }).from(captureSources);
          const knownSlugs = new Set(knownRows.map((row) => row.slug.toLowerCase()));
          const unknown = requested.filter((slug) => !knownSlugs.has(slug));
          if (unknown.length > 0) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `البنك ده مش موجود في القايمة: ${unknown.join("، ")}`,
            });
          }
        }
        normalizedInput.capture_paused_sources = requested.join(",");
      }

      // Validate and normalize every known, unmasked setting before writing anything.
      for (const [key, value] of Object.entries(normalizedInput)) {
        if (!allowedKeys.has(key) || isMaskedValue(value) || value === undefined || value === null) continue;
        const checked = validateSettingValue(key, value);
        if (!checked.ok) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `${checked.message} (${key})`,
          });
        }
        normalizedInput[key] = checked.value;
      }

      // What the audit log keeps: from what to what. A secret is only named, never either of its values.
      const defaults = settingDefaults();
      const changes: Record<string, { from: string; to: string }> = {};
      const secretsChanged: string[] = [];

      for (const [key, value] of Object.entries(normalizedInput)) {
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
          const previous = before[key] ?? defaults[key] ?? "";
          if (value !== previous) {
            if (SECRET_KEYS.has(key)) secretsChanged.push(key);
            else changes[key] = { from: previous, to: value };
          }
        }
      }
      invalidateSettingsCache();
      const reminderDefaults = ["commitments_remind_days_default", "commitments_remind_hour_default", "commitments_overdue_followups"];
      if (reminderDefaults.some((key) => input[key] !== undefined && input[key] !== before[key])) {
        const { remindAllAgain } = await import("./services/coach/reminders");
        await remindAllAgain();
      }
      await logAdminAction(ctx, {
        action: "UPDATE_SYSTEM_SETTINGS",
        targetType: "system_settings",
        targetId: "global",
        details: { changes, secretsChanged },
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
        clearTokenOverrides: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const now = new Date();
      const days = input.durationDays ?? 365;
      let afterCommit: (() => Promise<void>) | undefined;
      let clearedOverrides = false;

      await db.transaction(async (tx) => {
        if (input.userType === "oauth") {
          await tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId)).for("update");
        } else {
          await tx.select({ id: localUsers.id }).from(localUsers).where(eq(localUsers.id, input.userId)).for("update");
        }
        const activeStoreRows = await tx
          .select({
            store: storePurchases.store,
            storeProductId: storePurchases.storeProductId,
            status: storePurchases.status,
            expiresAt: storePurchases.expiresAt,
          })
          .from(storePurchases)
          .where(
            and(
              eq(storePurchases.userId, input.userId),
              eq(storePurchases.userType, input.userType),
              eq(storePurchases.isTest, false),
              inArray(storePurchases.status, [...PAYING_STATES]),
            ),
          );
        let highestStorePlan: "pro" | "ultra" | null = null;
        for (const row of activeStoreRows) {
          if (!(row.expiresAt instanceof Date)) continue;
          if (!grantsAccess(row.status as EntitlementState, row.expiresAt, now)) continue;
          const storePlan = entitlementForStoreProduct(row.storeProductId);
          if (!highestStorePlan || PLAN_RANK[storePlan] > PLAN_RANK[highestStorePlan]) {
            highestStorePlan = storePlan;
          }
        }
        if (highestStorePlan && PLAN_RANK[input.plan] < PLAN_RANK[highestStorePlan]) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `الشخص ده عنده اشتراك متجر شغال على ${highestStorePlan === "ultra" ? "Ultra" : "Pro"}، والمتجر هو اللي بيحدد الباقة لحد ما يخلص أو يتلغي من هناك.`,
          });
        }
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
        if (input.clearTokenOverrides) {
          const owner = { id: input.userId, type: input.userType };
          await tx
            .delete(systemSettings)
            .where(inArray(systemSettings.key, [userLimitKey(owner), userRecordingLimitKey(owner)]));
          clearedOverrides = true;
        }
        const invalidate = await setPlan(input.userType, input.userId, input.plan, {
          tx,
          deferInvalidation: true,
        });
        if (invalidate) afterCommit = invalidate;
      });
      if (clearedOverrides) invalidateSettingsCache();
      await afterCommit?.();

      await logAdminAction(ctx, {
        action: "UPDATE_USER_PLAN",
        targetType: "user",
        targetId: `${input.userType}:${input.userId}`,
        details: {
          newPlan: input.plan,
          durationDays: input.plan === "free" ? 0 : days,
          clearedOverrides,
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
      const day = businessDateKey();
      const month = day.slice(0, 7);
      const owner = { id: input.userId, type: input.userType };
      // The monthly budget reads the ledger: from now on this month only rows after the newest one count.
      const [[last], [recRow]] = await Promise.all([
        db.select({ id: sql<number>`COALESCE(MAX(${aiTokenLedgers.id}), 0)` }).from(aiTokenLedgers),
        db
          .select({
            requests: recordingUsageMonthly.requests,
            chargedTokens: recordingUsageMonthly.chargedTokens,
            currentDay: recordingUsageMonthly.currentDay,
            dailyRequests: recordingUsageMonthly.dailyRequests,
          })
          .from(recordingUsageMonthly)
          .where(
            and(
              eq(recordingUsageMonthly.userId, owner.id),
              eq(recordingUsageMonthly.userType, owner.type),
              eq(recordingUsageMonthly.month, month),
            ),
          )
          .limit(1),
      ]);
      let daily = 0;
      if (recRow) {
        if (recRow.currentDay === day) {
          daily = Number(recRow.dailyRequests);
        } else {
          const [dayRow] = await db
            .select({ daily: count() })
            .from(recordingRequests)
            .where(
              and(
                eq(recordingRequests.userId, owner.id),
                eq(recordingRequests.userType, owner.type),
                eq(recordingRequests.month, month),
                eq(recordingRequests.day, day),
              ),
            );
          daily = Number(dayRow?.daily ?? 0);
        }
      }
      const key = generalUsageResetKey(owner);
      const value = `${month}:${Number(last?.id ?? 0)}`;
      const recordingKey = recordingUsageResetKey(owner);
      const recordingValue = formatRecordingUsageReset(month, day, {
        requests: Number(recRow?.requests ?? 0),
        chargedTokens: Number(recRow?.chargedTokens ?? 0),
        daily,
      });
      await Promise.all([
        db.insert(systemSettings).values({ key, value }).onDuplicateKeyUpdate({ set: { value } }),
        db
          .insert(systemSettings)
          .values({ key: recordingKey, value: recordingValue })
          .onDuplicateKeyUpdate({ set: { value: recordingValue } }),
      ]);
      invalidateSettingsCache();
      await logAdminAction(ctx, {
        action: "RESET_USER_TOKENS",
        targetType: "user",
        targetId: `${input.userType}:${input.userId}`,
        details: { userId: input.userId, userType: input.userType, resetRecording: true },
      });
      return { success: true, message: "تم إعادة تعيين استهلاك الذكاء والتسجيل الذكي" };
    }),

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
        scope: z.enum(["general", "recording"]).default("general"),
        monthlyTokenLimit: z.number().int().min(0).max(10_000_000).nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const owner = { id: input.userId, type: input.userType };
      const key = input.scope === "recording" ? userRecordingLimitKey(owner) : userLimitKey(owner);
      if (input.monthlyTokenLimit === null) {
        await db.delete(systemSettings).where(eq(systemSettings.key, key));
      } else {
        await db
          .insert(systemSettings)
          .values({ key, value: String(input.monthlyTokenLimit) })
          .onDuplicateKeyUpdate({ set: { value: String(input.monthlyTokenLimit) } });
      }
      invalidateSettingsCache();
      await logAdminAction(ctx, {
        action: "SET_USER_TOKEN_LIMIT",
        targetType: "user",
        targetId: `${input.userType}:${input.userId}`,
        details: {
          scope: input.scope,
          limit: input.monthlyTokenLimit,
          cleared: input.monthlyTokenLimit === null,
          userId: input.userId,
          userType: input.userType,
        },
      });
      return { success: true, key, scope: input.scope, limit: input.monthlyTokenLimit };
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



  getPendingClarifications: adminProcedure
    .input(
      z
        .object({
          status: z.enum(["pending", "all"]).default("pending"),
          cursor: z.number().int().positive().nullish(),
          limit: z.number().int().min(1).max(100).default(50),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      const { status = "pending", cursor, limit = 50 } = input ?? {};
      const [rows, [counts]] = await Promise.all([
        db
          .select({
            id: pendingClarifications.id,
            userId: pendingClarifications.userId,
            userType: pendingClarifications.userType,
            expenseId: pendingClarifications.expenseId,
            question: pendingClarifications.question,
            originalText: pendingClarifications.originalText,
            status: pendingClarifications.status,
            createdAt: pendingClarifications.createdAt,
          })
          .from(pendingClarifications)
          .where(and(
            status === "pending" ? eq(pendingClarifications.status, "pending") : undefined,
            cursor ? lt(pendingClarifications.id, cursor) : undefined,
          ))
          .orderBy(desc(pendingClarifications.id))
          .limit(limit + 1),
        db
          .select({
            pending: sql<number>`COALESCE(SUM(CASE WHEN ${pendingClarifications.status} = 'pending' THEN 1 ELSE 0 END), 0)`,
            total: count(),
          })
          .from(pendingClarifications),
      ]);
      const items = rows.slice(0, limit);
      return {
        items,
        nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
        counts: { pending: Number(counts?.pending ?? 0), total: Number(counts?.total ?? 0) },
      };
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

      if (protocol !== "gemini" && baseUrl) {
        try {
          await assertSafePublicHttpsUrl(baseUrl);
        } catch {
          return {
            valid: false,
            status: 0,
            errorType: "config" as const,
            message: "عنوان الموصل لازم يكون رابط HTTPS عام وصحيح.",
            models: [] as string[],
          };
        }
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


  // ─── What the app learned from people ───
  // Both lists the reader takes a person's own answers from (api/lib/understanding/context.ts): the rules their
  // corrections left (`user_correction_rules`, the active ones) and the words they taught (`user_dictionaries`).
  // Rules first, then words, newest first; the cursor is "rule:<id>" or "word:<id>", the last one shown.
  getLearnedRules: adminProcedure
    .input(
      z
        .object({
          person: z.object({ type: z.enum(["oauth", "local"]), id: z.number().int().positive() }).optional(),
          cursor: z.string().regex(/^(rule|word):\d+$/).nullish(),
          limit: z.number().int().min(1).max(100).default(50),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      const { person, cursor, limit = 50 } = input ?? {};
      const [from, last] = cursor ? [cursor.split(":")[0], Number(cursor.split(":")[1])] : ["rule", 0];
      const items: {
        kind: "rule" | "word";
        id: number;
        userId: number;
        userType: string;
        text: string;
        category: string;
        subCategory: string | null;
        createdAt: Date;
      }[] = [];

      if (from === "rule") {
        const rules = await db
          .select()
          .from(userCorrectionRules)
          .where(and(
            eq(userCorrectionRules.isActive, true),
            person ? eq(userCorrectionRules.userId, person.id) : undefined,
            person ? eq(userCorrectionRules.userType, person.type) : undefined,
            last ? lt(userCorrectionRules.id, last) : undefined,
          ))
          .orderBy(desc(userCorrectionRules.id))
          .limit(limit + 1);
        items.push(...rules.map((rule) => ({
          kind: "rule" as const,
          id: rule.id,
          userId: rule.userId,
          userType: rule.userType,
          text: rule.pattern,
          category: rule.purpose?.category ?? rule.category,
          subCategory: rule.purpose?.sub ?? rule.subCategory,
          createdAt: rule.createdAt,
        })));
      }
      if (items.length <= limit) {
        const words = await db
          .select()
          .from(userDictionaries)
          .where(and(
            person ? eq(userDictionaries.userId, person.id) : undefined,
            person ? eq(userDictionaries.userType, person.type) : undefined,
            from === "word" ? lt(userDictionaries.id, last) : undefined,
          ))
          .orderBy(desc(userDictionaries.id))
          .limit(limit + 1 - items.length);
        items.push(...words.map((row) => ({
          kind: "word" as const,
          id: row.id,
          userId: row.userId,
          userType: row.userType,
          text: row.word,
          category: row.category,
          subCategory: row.subCategory,
          createdAt: row.createdAt,
        })));
      }

      const shown = items.slice(0, limit);
      const idsOf = (type: string) => [...new Set(shown.filter((r) => r.userType === type).map((r) => r.userId))];
      const [oauthNameRows, localNameRows] = await Promise.all([
        idsOf("oauth").length ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, idsOf("oauth"))) : [],
        idsOf("local").length ? db.select({ id: localUsers.id, name: localUsers.name }).from(localUsers).where(inArray(localUsers.id, idsOf("local"))) : [],
      ]);
      const userMap = new Map<string, string>();
      for (const r of oauthNameRows) userMap.set(`oauth:${r.id}`, r.name);
      for (const r of localNameRows) userMap.set(`local:${r.id}`, r.name);

      const final = shown.at(-1);
      return {
        rules: shown.map((r) => ({ ...r, userName: userMap.get(`${r.userType}:${r.userId}`) || "مجهول" })),
        nextCursor: items.length > limit && final ? `${final.kind}:${final.id}` : null,
      };
    }),

  // ─── Delete Learned Rule ───
  deleteLearnedRule: adminProcedure
    .input(z.object({ kind: z.enum(["rule", "word"]), id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const table = input.kind === "rule" ? userCorrectionRules : userDictionaries;
      const [row] = await db.select({ userId: table.userId, userType: table.userType }).from(table).where(eq(table.id, input.id)).limit(1);
      if (row) {
        await db.delete(table).where(eq(table.id, input.id));
        // Ids and whose it was: the words themselves are the person's and stay out of the log.
        await logAdminAction(ctx, {
          action: "DELETE_LEARNED_RULE",
          targetType: input.kind === "rule" ? "user_correction_rule" : "user_dictionary",
          targetId: input.id,
          details: { id: input.id, userId: row.userId, userType: row.userType },
        });
      }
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
      if (input.isActive) {
        const { wasSentAtItsTime } = await import("./services/notification-sends");
        if (await wasSentAtItsTime(input.id)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "الإشعار ده اتبعت في معاده. عشان يتبعت تاني، حدّد له معاد جديد الأول." });
        }
      }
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

  /**
   * Keeps a message for the job to send, and answers at once: many people take minutes. One person's, or the admin's own
   * trial, is sent before the answer. The same key again is the same message, never a second one.
   */
  sendInstantNotification: adminProcedure
    .input(z.object({
      requestKey: z.string().min(8).max(64),
      // `self`: the admin's own devices, to check delivery end to end.
      targetType: z.enum(["all", "free", "pro", "ultra", "specific", "self"]),
      targetUserId: z.number().int().positive().optional(),
      targetUserType: z.enum(["oauth", "local"]).optional(),
      title: z.string().trim().min(1).max(120),
      body: z.string().trim().min(1).max(500),
      titleEn: z.string().trim().max(120).optional(),
      bodyEn: z.string().trim().max(500).optional(),
      actionUrl: z.string().max(500).optional(),
      // `offers` reaches only the phones of people who chose offers and news; `service` is about the service itself.
      kind: z.enum(["offers", "service"]).default("offers"),
    }))
    .mutation(async ({ input, ctx }) => {
      if (input.targetType === "specific" && !(input.targetUserId && input.targetUserType)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "اختار الشخص الأول." });
      }
      if (Boolean(input.titleEn) !== Boolean(input.bodyEn)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "اكتب العنوان والنص بالإنجليزي، أو سيبهم الاتنين فاضيين." });
      }
      const person = input.targetType === "self"
        ? { userId: ctx.user.id as number, userType: ctx.user.type }
        : input.targetType === "specific" ? { userId: input.targetUserId!, userType: input.targetUserType! } : null;
      const { queueSend, runSend, sendProgress } = await import("./services/notification-sends");
      const id = await queueSend({
        requestKey: `console:${input.requestKey}`,
        // The admin's own trial checks delivery, whatever their switches say.
        type: input.kind === "service" || input.targetType === "self" ? "service_notice" : "admin_broadcast", titleAr: input.title, bodyAr: input.body, titleEn: input.titleEn, bodyEn: input.bodyEn,
        actionUrl: input.actionUrl || "/notifications", createdBy: ctx.user.id as number,
        audience: person ? { person } : { plan: input.targetType as "all" | "free" | "pro" | "ultra" },
      });
      await logAdminAction(ctx, {
        action: "SEND_INSTANT_NOTIFICATION",
        targetType: "instant_notification",
        targetId: input.targetType,
        details: { targetType: input.targetType, sendId: id, kind: input.kind },
      });
      if (person) await runSend(id);
      return (await sendProgress(id))!;
    }),

  /** The latest messages sent to many people, with how far each one got. */
  getNotificationSends: adminProcedure.query(async () => {
    const { recentSends } = await import("./services/notification-sends");
    return recentSends();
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
      const baseUrl = input.baseUrl.trim();
      try {
        await assertSafePublicHttpsUrl(baseUrl);
      } catch {
        throw new TRPCError({ code: "BAD_REQUEST", message: "عنوان الموصل لازم يكون رابط HTTPS عام وصحيح." });
      }
      const baseSlug = input.slug.toLowerCase().trim();
      const baseDisplayName = input.displayName.trim();
      // Reserve room inside the 50-char column so truncated `-2`, `-10`, ... variants are always matched.
      const searchPrefix = baseSlug.length > 44 ? baseSlug.slice(0, 44) : `${baseSlug}-`;
      const escapedPrefix = searchPrefix.replace(/[%_\\]/g, "\\$&");
      const existing = await db
        .select({ slug: aiProviders.slug, displayName: aiProviders.displayName })
        .from(aiProviders)
        .where(or(eq(aiProviders.slug, baseSlug), like(aiProviders.slug, `${escapedPrefix}%`)));
      const takenSlugs = new Set(existing.map((row) => row.slug));
      let slug = baseSlug;
      let displayName = baseDisplayName;
      if (takenSlugs.has(slug)) {
        let n = 2;
        while (takenSlugs.has(`${baseSlug.slice(0, 50 - `-${n}`.length)}-${n}`)) n += 1;
        const suffix = `-${n}`;
        slug = `${baseSlug.slice(0, 50 - suffix.length)}${suffix}`;
        if (existing.some((row) => row.displayName === baseDisplayName)) {
          displayName = `${baseDisplayName.slice(0, 100 - ` (${n})`.length)} (${n})`;
        }
      }

      const encrypted = sealProviderKey(input.apiKey);
      let newRow: { insertId: number };
      try {
        [newRow] = await db.insert(aiProviders).values({
          slug,
          displayName,
          protocol: input.protocol,
          baseUrl,
          apiKeyEncrypted: encrypted,
          priority: input.priority,
          isActive: true,
        });
      } catch (err: unknown) {
        const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
        if (code === "ER_DUP_ENTRY") {
          throw new TRPCError({ code: "CONFLICT", message: "الموصل ده اتضاف في نفس اللحظة. حدّث الصفحة وجرّب تاني." });
        }
        throw err;
      }
      await invalidateAiConfig();
      await logAdminAction(ctx, {
        action: "ADD_AI_PROVIDER",
        targetType: "ai_provider",
        targetId: slug,
        details: { slug, protocol: input.protocol },
      });
      return { success: true, id: newRow.insertId, slug };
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
      const [existing] = await db.select().from(aiProviders).where(eq(aiProviders.id, input.id)).limit(1);
      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "الموصل ده مش موجود." });
      }
      const nextBaseUrl = input.baseUrl !== undefined ? input.baseUrl.trim() : existing.baseUrl.trim();
      const nextProtocol = input.protocol ?? existing.protocol;
      const addressChanged = input.baseUrl !== undefined && nextBaseUrl !== existing.baseUrl.trim();
      const protocolChanged = input.protocol !== undefined && nextProtocol !== existing.protocol;
      if (input.baseUrl !== undefined) {
        try {
          await assertSafePublicHttpsUrl(nextBaseUrl);
        } catch {
          throw new TRPCError({ code: "BAD_REQUEST", message: "عنوان الموصل لازم يكون رابط HTTPS عام وصحيح." });
        }
      }
      if ((addressChanged || protocolChanged) && !input.apiKey) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "تغيير عنوان الموصل أو نوعه بيحتاج تدخّل المفتاح من جديد.",
        });
      }

      const updateData: Record<string, any> = {};
      if (input.displayName !== undefined) updateData.displayName = input.displayName.trim();
      if (input.protocol !== undefined) updateData.protocol = input.protocol;
      if (input.baseUrl !== undefined) updateData.baseUrl = nextBaseUrl;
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

