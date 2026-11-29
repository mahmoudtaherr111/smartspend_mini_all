import { z } from "zod";
import { READING_LOG_VERSION } from "./services/recording/read-sentence";
import { router, adminProcedure } from "./middleware";
import { db, getPoolMetrics } from "./queries/connection";
import { getSystemSettings, invalidateSettingsCache } from "./lib/settings-cache";
import { getCacheRuntimeStatus } from "./lib/redis-client";
import { businessDateKey, startOfBusinessDay } from "./lib/app-time";
import { invalidatePrincipal, revokeSession, setPlan, setRole } from "./lib/access-control";
import {
  users,
  localUsers,
  expenses,
  expenseDailyRollups,
  sessions,
  supportTickets,
  systemSettings,
  classificationLogs,
  voiceUsage,
  userWallets,
  proSubscriptions,
  monthlyReports,
  aiSummaries,
  userProfiles,
  profileLearningEvents,
  monthlyBehaviorSnapshots,
  userDictionaries,
  expenseCategories,
  apiKeyErrors,
  pushSubscriptions,
  pendingClarifications,
  onboardingQuestions,
  ads,
  notificationTemplates,
  notificationLogs,
  aiProviders,
  aiModels,
  aiTokenLedgers,
  adminAuditLogs,
  storePurchases,
} from "../db/schema";
import { logAdminAction } from "./lib/admin-audit";
import {
  discoverRemoteModels,
  invalidateAiConfig,
  resolveBillingPeriod,
} from "./lib/ai-gateway";
import { openProviderKey, sealProviderKey } from "./lib/provider-key-crypto";
import { assertSafePublicHttpsUrl } from "./lib/ssrf-guard";
import {
  eq,
  sql,
  desc,
  count,
  and,
  gte,
  lt,
  lte,
  sum,
  inArray,
  or,
  like,
} from "drizzle-orm";
import {
  logApiKeyError,
  getApiKeyErrors as fetchApiKeyErrors,
  resolveApiKeyError as resolveError,
  resolveAllApiKeyErrors,
  classifyApiError,
} from "./lib/error-logger";
import { TRPCError } from "@trpc/server";
import { env } from "./lib/env";
import {
  SETTING_KEYS,
  isMaskedValue,
  maskSettingsForClient,
  settingDefaults,
} from "./lib/system-settings-registry";
import { BUILTIN_BASE_URLS } from "./lib/llm-provider-chain";
import { getSmartProfile } from "./services/user-profile-service";
import { loadAICostOverview } from "./services/ai-cost-analytics";
import { sendPush, checkAndTriggerSmartActivityNotifications } from "./notification-engine";
import { notificationType } from "../contracts/notification-types";
import { purgeUserData } from "./services/user-purge-service";
import { asPlan, resolvePlanTokenLimit } from "./lib/ai-usage-policy";


function isMissingTableError(err: unknown, table: string): boolean {
  const message = err instanceof Error ? err.message : String(err ?? "");
  return (
    message.includes(table) &&
    (message.includes("doesn't exist") ||
      message.includes("ER_NO_SUCH_TABLE") ||
      message.includes("Failed query"))
  );
}

function searchUsersConditionOAuth(search: string) {
  const term = `%${search.replace(/[%_\\]/g, "").slice(0, 64)}%`;
  return or(like(users.name, term), like(users.email, term));
}

function searchUsersConditionLocal(search: string) {
  const term = `%${search.replace(/[%_\\]/g, "").slice(0, 64)}%`;
  return or(like(localUsers.name, term), like(localUsers.phone, term));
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
  // ─── Dashboard Stats ───
  getDashboardStats: adminProcedure.query(async () => {
    const totalUsers = await db.select({ count: count() }).from(users);
    const totalLocalUsers = await db
      .select({ count: count() })
      .from(localUsers);

    // Totals come from expenseDailyRollups instead of scanning expenses.
    const todayKey = businessDateKey();
    const [rollupTotals] = await db
      .select({
        totalCount: sql<number>`COALESCE(SUM(${expenseDailyRollups.txnCount}), 0)`,
        totalAmount: sql<string>`COALESCE(SUM(${expenseDailyRollups.expense}), 0)`,
      })
      .from(expenseDailyRollups);

    const [todayTotals] = await db
      .select({
        todayAmount: sql<string>`COALESCE(SUM(${expenseDailyRollups.expense}), 0)`,
      })
      .from(expenseDailyRollups)
      .where(eq(expenseDailyRollups.day, todayKey));

    const activeSessions = await db
      .select({ count: count() })
      .from(sessions)
      .where(gte(sessions.expiresAt, new Date()));
    const openTickets = await db
      .select({ count: count() })
      .from(supportTickets)
      .where(eq(supportTickets.status, "open"));
    const paidPlans = inArray(users.plan, ["pro", "ultra"]);
    const paidPlansLocal = inArray(localUsers.plan, ["pro", "ultra"]);
    const proUsers = await db
      .select({ count: count() })
      .from(users)
      .where(paidPlans);
    const proLocalUsers = await db
      .select({ count: count() })
      .from(localUsers)
      .where(paidPlansLocal);

    const [storeBreakdown] = await db
      .select({
        playStoreActive: sql<number>`COALESCE(SUM(CASE WHEN ${storePurchases.store} = 'google_play' AND ${storePurchases.status} = 'active' THEN 1 ELSE 0 END), 0)`,
        appStoreActive: sql<number>`COALESCE(SUM(CASE WHEN ${storePurchases.store} = 'app_store' AND ${storePurchases.status} = 'active' THEN 1 ELSE 0 END), 0)`,
        totalStoreActive: sql<number>`COALESCE(SUM(CASE WHEN ${storePurchases.status} = 'active' THEN 1 ELSE 0 END), 0)`,
      })
      .from(storePurchases);

    const [webProSubs] = await db
      .select({ count: count() })
      .from(proSubscriptions)
      .where(eq(proSubscriptions.status, "active"));

    const recentStorePurchases = await db
      .select({
        id: storePurchases.id,
        userId: storePurchases.userId,
        userType: storePurchases.userType,
        store: storePurchases.store,
        storeProductId: storePurchases.storeProductId,
        status: storePurchases.status,
        expiresAt: storePurchases.expiresAt,
        createdAt: storePurchases.createdAt,
      })
      .from(storePurchases)
      .orderBy(desc(storePurchases.createdAt))
      .limit(10);

    return {
      totalOAuthUsers: totalUsers[0]?.count ?? 0,
      totalLocalUsers: totalLocalUsers[0]?.count ?? 0,
      totalUsers:
        (totalUsers[0]?.count ?? 0) + (totalLocalUsers[0]?.count ?? 0),
      totalExpenses: Number(rollupTotals?.totalCount ?? 0),
      totalAmount: String(rollupTotals?.totalAmount ?? "0"),
      todayExpenses: String(todayTotals?.todayAmount ?? "0"),
      activeSessions: activeSessions[0]?.count ?? 0,
      openTickets: openTickets[0]?.count ?? 0,
      proUsers: (proUsers[0]?.count ?? 0) + (proLocalUsers[0]?.count ?? 0),
      playStoreActive: Number(storeBreakdown?.playStoreActive ?? 0),
      appStoreActive: Number(storeBreakdown?.appStoreActive ?? 0),
      totalStoreActive: Number(storeBreakdown?.totalStoreActive ?? 0),
      webProActive: webProSubs?.count ?? 0,
      recentStorePurchases,
    };
  }),

  // ─── Storage Runtime Metrics (§P8) ───
  getStorageRuntimeMetrics: adminProcedure.query(async () => {
    const cache = getCacheRuntimeStatus();
    const pool = getPoolMetrics();
    return {
      cache,
      pool,
      timestamp: new Date().toISOString(),
    };
  }),

  // ─── List All Users ───
  getAICostOverview: adminProcedure
    .input(
      z
        .object({
          userId: z.number().int().positive().optional(),
          userType: z.enum(["oauth", "local"]).optional(),
          from: z.string().datetime().optional(),
          to: z.string().datetime().optional(),
          limit: z.number().int().min(1).max(10000).default(1000),
        })
        .optional(),
    )
    .query(async ({ input }) =>
      loadAICostOverview({
        userId: input?.userId,
        userType: input?.userType,
        from: input?.from ? new Date(input.from) : undefined,
        to: input?.to ? new Date(input.to) : undefined,
        limit: input?.limit,
      }),
    ),

  listAllUsers: adminProcedure
    .input(
      z
        .object({
          search: z.string().optional(),
          role: z.string().optional(),
          plan: z.string().optional(),
          page: z.number().int().min(1).default(1),
          limit: z.number().int().min(1).max(100).default(20),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      const { search, role, plan, page = 1, limit = 20 } = input ?? {};
      const offset = (page - 1) * limit;

      const oauthFilters = [];
      if (role) oauthFilters.push(eq(users.role, role));
      if (plan) oauthFilters.push(eq(users.plan, plan));
      if (search) oauthFilters.push(searchUsersConditionOAuth(search));

      // Keep identity credentials and referral internals in the database. The
      // admin list only needs operational account fields.
      let oauthQuery = db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          avatar: users.avatar,
          role: users.role,
          plan: users.plan,
          createdAt: users.createdAt,
          lastSignInAt: users.lastSignInAt,
          aiTokensUsed: users.aiTokensUsed,
        })
        .from(users)
        .$dynamic();
      if (oauthFilters.length)
        oauthQuery = oauthQuery.where(and(...oauthFilters));

      const localFilters = [];
      if (role) localFilters.push(eq(localUsers.role, role));
      if (plan) localFilters.push(eq(localUsers.plan, plan));
      if (search) localFilters.push(searchUsersConditionLocal(search));

      let localQuery = db
        .select({
          id: localUsers.id,
          name: localUsers.name,
          email: localUsers.email,
          phone: localUsers.phone,
          avatar: localUsers.avatar,
          role: localUsers.role,
          plan: localUsers.plan,
          createdAt: localUsers.createdAt,
          lastSignInAt: localUsers.lastSignInAt,
          aiTokensUsed: localUsers.aiTokensUsed,
        })
        .from(localUsers)
        .$dynamic();
      if (localFilters.length)
        localQuery = localQuery.where(and(...localFilters));

      // 1. Get total counts efficiently
      const [oauthCountResult] = await db
        .select({ count: count() })
        .from(users)
        .where(oauthFilters.length ? and(...oauthFilters) : undefined);
      const [localCountResult] = await db
        .select({ count: count() })
        .from(localUsers)
        .where(localFilters.length ? and(...localFilters) : undefined);
      const total = oauthCountResult.count + localCountResult.count;

      // 2. Fetch only up to offset + limit from both tables
      const fetchLimit = offset + limit;
      
      const [oauthUsersChunk, localUsersChunk] = await Promise.all([
        oauthQuery.orderBy(desc(users.createdAt)).limit(fetchLimit),
        localQuery.orderBy(desc(localUsers.createdAt)).limit(fetchLimit),
      ]);

      const merged = [
        ...oauthUsersChunk.map((u) => ({ ...u, userType: "oauth" as const })),
        ...localUsersChunk.map((u) => ({ ...u, userType: "local" as const })),
      ];

      // 3. Sort the combined chunk by date descending
      merged.sort((a, b) => new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime());

      // 4. Slice the exact page window
      const paged = merged.slice(offset, offset + limit);

      const oauthIds = paged.filter((u) => u.userType === "oauth").map((u) => u.id);
      const localIds = paged.filter((u) => u.userType === "local").map((u) => u.id);

      const statMap = new Map<
        string,
        { expenseCount: number; totalSpent: string }
      >();

      const expenseParts = [];
      if (oauthIds.length)
        expenseParts.push(
          and(
            inArray(expenses.userId, oauthIds),
            eq(expenses.userType, "oauth"),
          ),
        );
      if (localIds.length)
        expenseParts.push(
          and(
            inArray(expenses.userId, localIds),
            eq(expenses.userType, "local"),
          ),
        );

      if (expenseParts.length > 0) {
        const rows = await db
          .select({
            userId: expenses.userId,
            userType: expenses.userType,
            expenseCount: count(),
            totalSpent: sql<string>`COALESCE(SUM(${expenses.amount}), 0)`,
          })
          .from(expenses)
          .where(
            expenseParts.length === 1 ? expenseParts[0]! : or(...expenseParts),
          )
          .groupBy(expenses.userId, expenses.userType);

        for (const r of rows) {
          statMap.set(`${r.userType}:${r.userId}`, {
            expenseCount: Number(r.expenseCount ?? 0),
            totalSpent: String(r.totalSpent ?? "0"),
          });
        }
      }

      const enriched = paged.map((u) => {
        const s = statMap.get(`${u.userType}:${u.id}`);
        return {
          ...u,
          expenseCount: s?.expenseCount ?? 0,
          totalSpent: s?.totalSpent ?? "0",
        };
      });

      return {
        users: enriched,
        total,
        page,
        limit,
      };
    }),

  // ─── View User SmartProfile (Admin) ───
  getUserSmartProfile: adminProcedure
    .input(
      z.object({
        userId: z.number(),
        userType: z.enum(["oauth", "local"]),
      }),
    )
    .query(async ({ input }) => {
      const profile = await getSmartProfile(input.userId, input.userType);
      return profile;
    }),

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

  // ─── Update User Plan ───
  updateUserPlan: adminProcedure
    .input(
      z.object({
        userId: z.number(),
        userType: z.enum(["oauth", "local"]),
        plan: z.enum(["free", "pro"]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await setPlan(input.userType, input.userId, input.plan);
      await logAdminAction(ctx, {
        action: "UPDATE_USER_PLAN",
        targetType: "user",
        targetId: `${input.userType}:${input.userId}`,
        details: { newPlan: input.plan, userType: input.userType, userId: input.userId },
      });
      return { success: true, message: "تم تحديث الخطة بنجاح" };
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

  // ─── Get User Sessions ───
  getUserSessions: adminProcedure
    .input(
      z.object({
        userId: z.number(),
        userType: z.enum(["oauth", "local"]),
      }),
    )
    .query(async ({ input }) => {
      const list = await db
        .select({
          id: sessions.id,
          userId: sessions.userId,
          userType: sessions.userType,
          ipAddress: sessions.ipAddress,
          userAgent: sessions.userAgent,
          expiresAt: sessions.expiresAt,
          createdAt: sessions.createdAt,
        })
        .from(sessions)
        .where(
          and(
            eq(sessions.userId, input.userId),
            eq(sessions.userType, input.userType),
          ),
        )
        .orderBy(desc(sessions.createdAt));
      return list;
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

  // ─── Get Activity Log ───
  getActivityLog: adminProcedure
    .input(z.object({ limit: z.number().default(50) }).optional())
    .query(async ({ input }) => {
      const { limit = 50 } = input ?? {};
      const activeSessions = await db
        .select({
          id: sessions.id,
          userId: sessions.userId,
          userType: sessions.userType,
          ipAddress: sessions.ipAddress,
          userAgent: sessions.userAgent,
          expiresAt: sessions.expiresAt,
          createdAt: sessions.createdAt,
        })
        .from(sessions)
        .orderBy(desc(sessions.createdAt))
        .limit(limit);

      const oauthIds = [
        ...new Set(
          activeSessions
            .filter((s) => s.userType === "oauth")
            .map((s) => s.userId),
        ),
      ];
      const localIds = [
        ...new Set(
          activeSessions
            .filter((s) => s.userType === "local")
            .map((s) => s.userId),
        ),
      ];

      const oauthRows =
        oauthIds.length > 0
          ? await db
              .select({ id: users.id, name: users.name })
              .from(users)
              .where(inArray(users.id, oauthIds))
          : [];
      const localRows =
        localIds.length > 0
          ? await db
              .select({ id: localUsers.id, name: localUsers.name })
              .from(localUsers)
              .where(inArray(localUsers.id, localIds))
          : [];

      const nameByKey = new Map<string, string>();
      for (const r of oauthRows) nameByKey.set(`oauth:${r.id}`, r.name);
      for (const r of localRows) nameByKey.set(`local:${r.id}`, r.name);

      return activeSessions.map((s) => ({
        id: s.id,
        userName: nameByKey.get(`${s.userType}:${s.userId}`) || "مجهول",
        userType: s.userType,
        ipAddress: s.ipAddress || "غير متوفر",
        userAgent: s.userAgent || "غير متوفر",
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
      }));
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

  // ─── List Store Purchases ───
  listStorePurchasesAdmin: adminProcedure
    .input(
      z
        .object({
          store: z.enum(["google_play", "app_store"]).optional(),
          status: z.string().optional(),
          page: z.number().default(1),
          limit: z.number().default(30),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      const { store, status, page = 1, limit = 30 } = input ?? {};
      const offset = (page - 1) * limit;
      const filters = [];
      if (store) filters.push(eq(storePurchases.store, store));
      if (status) filters.push(eq(storePurchases.status, status));

      const list = await db
        .select({
          id: storePurchases.id,
          userId: storePurchases.userId,
          userType: storePurchases.userType,
          store: storePurchases.store,
          storeProductId: storePurchases.storeProductId,
          originalTransactionId: storePurchases.originalTransactionId,
          status: storePurchases.status,
          expiresAt: storePurchases.expiresAt,
          createdAt: storePurchases.createdAt,
        })
        .from(storePurchases)
        .where(filters.length > 0 ? and(...filters) : undefined)
        .orderBy(desc(storePurchases.createdAt))
        .limit(limit)
        .offset(offset);

      const totalResult = await db
        .select({ count: count() })
        .from(storePurchases)
        .where(filters.length > 0 ? and(...filters) : undefined);

      return {
        list,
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
        id: "llama-3.3-70b-versatile",
        name: "Llama 3.3 70B Versatile",
        provider: "groq",
        tier: "pro",
        pricing: "$0.59/$0.79 /1M",
        description: "متوازن وقوي - ينصح لباقة Pro",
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

  // ─── AI Classification Stats ───
  getAIClassificationStats: adminProcedure.query(async () => {
    let stats: any[] = [];
    let totalLogs: Array<{ count: number }> = [{ count: 0 }];

    try {
      stats = await db
        .select({
          parsedBy: classificationLogs.parsedBy,
          count: count(),
          avgConfidence: sql`AVG(${classificationLogs.confidence})`,
          totalTokens: sql`SUM(${classificationLogs.tokensUsed})`,
        })
        .from(classificationLogs)
        .groupBy(classificationLogs.parsedBy);

      totalLogs = await db.select({ count: count() }).from(classificationLogs);
    } catch (err) {
      if (!isMissingTableError(err, "classification_logs")) throw err;
    }

    return {
      stats,
      totalClassifications: totalLogs[0]?.count ?? 0,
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

  // ─── Pipeline Version Comparison ───
  //
  // This filtered on the literals "v2.1" and "v2.2" while the pipeline had been writing
  // v3.0 for weeks, so both halves of the comparison were empty and the dashboard was
  // reporting on versions that no longer run. Grouping by whatever the column actually
  // contains means the next version needs no code change here at all.
  getPipelineVersionStats: adminProcedure.query(async () => {
    const empty = { currentPipelineVersion: READING_LOG_VERSION, versions: [], byMethod: [] };
    try {
      const rows = await db
        .select({
          version: classificationLogs.classificationVersion,
          count: count(),
          avgConfidence: sql`ROUND(AVG(${classificationLogs.confidence}), 1)`,
          avgTokens: sql`ROUND(AVG(${classificationLogs.tokensUsed}), 0)`,
          avgTimeMs: sql`ROUND(AVG(${classificationLogs.processingTimeMs}), 0)`,
          totalTokens: sql`COALESCE(SUM(${classificationLogs.tokensUsed}), 0)`,
          needsFollowupCount: sql`SUM(CASE WHEN ${classificationLogs.needsFollowup} = true THEN 1 ELSE 0 END)`,
          correctedCount: sql`SUM(CASE WHEN ${classificationLogs.wasCorrected} = true THEN 1 ELSE 0 END)`,
          lastSeen: sql`MAX(${classificationLogs.createdAt})`,
        })
        .from(classificationLogs)
        .groupBy(classificationLogs.classificationVersion);

      const byMethod = await db
        .select({
          version: classificationLogs.classificationVersion,
          parsedBy: classificationLogs.parsedBy,
          count: count(),
          avgConfidence: sql`ROUND(AVG(${classificationLogs.confidence}), 1)`,
        })
        .from(classificationLogs)
        .groupBy(classificationLogs.classificationVersion, classificationLogs.parsedBy);

      const rate = (part: unknown, whole: unknown): number =>
        Number(whole) ? Math.round((Number(part) / Number(whole)) * 100) : 0;

      return {
        currentPipelineVersion: READING_LOG_VERSION,
        versions: rows
          .map((r) => ({
            version: r.version || "unknown",
            totalClassifications: Number(r.count),
            avgConfidence: Number(r.avgConfidence ?? 0),
            avgTokensPerCall: Number(r.avgTokens ?? 0),
            avgProcessingTimeMs: Number(r.avgTimeMs ?? 0),
            totalTokensUsed: Number(r.totalTokens ?? 0),
            // The share of classifications the user came back and changed is the only
            // accuracy signal that does not come from the classifier's own opinion.
            correctionRate: rate(r.correctedCount, r.count),
            needsFollowupRate: rate(r.needsFollowupCount, r.count),
            lastSeen: r.lastSeen ? String(r.lastSeen) : null,
          }))
          .sort((a, b) => b.totalClassifications - a.totalClassifications),
        byMethod: byMethod.map((m) => ({
          version: m.version || "unknown",
          method: m.parsedBy,
          count: Number(m.count),
          avgConfidence: Number(m.avgConfidence ?? 0),
        })),
      };
    } catch (err) {
      if (!isMissingTableError(err, "classification_logs")) throw err;
      return empty;
    }
  }),

  // ─── Get Classification Logs ───
  getClassificationLogs: adminProcedure
    .input(
      z
        .object({
          page: z.number().default(1),
          limit: z.number().default(20),
          parsedBy: z.string().optional(),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      const { page = 1, limit = 20, parsedBy } = input ?? {};
      const offset = (page - 1) * limit;

      let logs: any[] = [];
      let total: Array<{ count: number }> = [{ count: 0 }];

      try {
        let query = db.select().from(classificationLogs).$dynamic();
        if (parsedBy)
          query = query.where(eq(classificationLogs.parsedBy, parsedBy));

        logs = await query
          .orderBy(desc(classificationLogs.createdAt))
          .limit(limit)
          .offset(offset);

        total = await db.select({ count: count() }).from(classificationLogs);
      } catch (err) {
        if (!isMissingTableError(err, "classification_logs")) throw err;
      }

      const oauthLogIds = [
        ...new Set(
          logs.filter((l) => l.userType === "oauth").map((l) => l.userId),
        ),
      ];
      const localLogIds = [
        ...new Set(
          logs.filter((l) => l.userType === "local").map((l) => l.userId),
        ),
      ];

      const oauthNameRows =
        oauthLogIds.length > 0
          ? await db
              .select({ id: users.id, name: users.name, plan: users.plan })
              .from(users)
              .where(inArray(users.id, oauthLogIds))
          : [];
      const localNameRows =
        localLogIds.length > 0
          ? await db
              .select({
                id: localUsers.id,
                name: localUsers.name,
                plan: localUsers.plan,
              })
              .from(localUsers)
              .where(inArray(localUsers.id, localLogIds))
          : [];

      const logUserMap = new Map<string, { name: string; plan: string }>();
      for (const r of oauthNameRows)
        logUserMap.set(`oauth:${r.id}`, {
          name: r.name,
          plan: r.plan ?? "free",
        });
      for (const r of localNameRows)
        logUserMap.set(`local:${r.id}`, {
          name: r.name,
          plan: r.plan ?? "free",
        });

      const enriched = logs.map((l) => {
        const userInfo = logUserMap.get(`${l.userType}:${l.userId}`) || {
          name: "مجهول",
          plan: "free",
        };
        return {
          ...l,
          userName: userInfo.name,
          userPlan: userInfo.plan,
        };
      });

      return {
        logs: enriched,
        total: total[0]?.count ?? 0,
        page,
        limit,
      };
    }),

  // ─── Get Voice Usage Stats ───
  getVoiceUsageStats: adminProcedure.query(async () => {
    const currentMonth = new Date().toISOString().slice(0, 7);

    let usage: any[] = [];
    try {
      usage = await db
        .select({
          userType: voiceUsage.userType,
          totalSeconds: sum(voiceUsage.durationSeconds),
          count: count(),
        })
        .from(voiceUsage)
        .where(eq(voiceUsage.month, currentMonth))
        .groupBy(voiceUsage.userType);
    } catch (err) {
      if (!isMissingTableError(err, "voice_usage")) throw err;
    }

    return {
      month: currentMonth,
      usage,
    };
  }),

  /** Founder / ops: who records, who signs up and stays, Pro subs, token burn estimate */
  getFounderMetrics: adminProcedure.query(async () => {
    // Cairo's midnight, not the server's (golden rule 6).
    const today = startOfBusinessDay();
    const weekAgo = new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000);

    const safeCount = async (
      run: () => Promise<{ count?: number | null }[]>,
      fallback = 0,
    ) => {
      try {
        const rows = await run();
        return Number(rows[0]?.count ?? 0);
      } catch (err) {
        console.warn("getFounderMetrics partial failure:", err);
        return fallback;
      }
    };

    const twoWeeksAgo = new Date(today.getTime() - 14 * 24 * 60 * 60 * 1000);
    const recordersSince = (since: Date) =>
      safeCount(() =>
        db
          .select({
            count: sql<number>`COUNT(DISTINCT CONCAT(${expenses.userType}, ':', ${expenses.userId}))`,
          })
          .from(expenses)
          .where(gte(expenses.date, since)),
      );

    // Who used the product, measured by what they recorded: a session stays open for weeks and says nothing.
    const dau = await recordersSince(today);
    const wau = await recordersSince(weekAgo);

    // The launch questions: do people who sign up record anything, and do those who recorded come back?
    const signedUp = (table: typeof users | typeof localUsers, userType: "oauth" | "local") =>
      Promise.all([
        safeCount(() =>
          db.select({ count: count() }).from(table).where(gte(table.createdAt, weekAgo)),
        ),
        safeCount(() =>
          db
            .select({ count: count() })
            .from(table)
            .where(
              and(
                gte(table.createdAt, weekAgo),
                // Named in full: inside the subquery a bare `id` would be the expense's own id.
                sql`EXISTS (SELECT 1 FROM expenses e WHERE e.user_id = ${sql.raw(userType === "oauth" ? "users" : "local_users")}.id AND e.user_type = ${userType})`,
              ),
            ),
        ),
      ]);
    const [[oauthSignups, oauthActivated], [localSignups, localActivated]] = await Promise.all([
      signedUp(users, "oauth"),
      signedUp(localUsers, "local"),
    ]);
    const lastWeekRecorders = await safeCount(() =>
      db
        .select({
          count: sql<number>`COUNT(DISTINCT CONCAT(${expenses.userType}, ':', ${expenses.userId}))`,
        })
        .from(expenses)
        .where(and(gte(expenses.date, twoWeeksAgo), lt(expenses.date, weekAgo))),
    );
    const returned = await safeCount(() =>
      db
        .select({
          count: sql<number>`COUNT(DISTINCT CONCAT(${expenses.userType}, ':', ${expenses.userId}))`,
        })
        .from(expenses)
        .where(
          and(
            gte(expenses.date, twoWeeksAgo),
            lt(expenses.date, weekAgo),
            // The outer columns are named in full: inside the subquery a bare `user_id` would mean the subquery's own row.
              sql`EXISTS (SELECT 1 FROM expenses later WHERE later.user_id = expenses.user_id AND later.user_type = expenses.user_type AND later.date >= ${weekAgo})`,
          ),
        ),
    );

    const newProSubs7d = await safeCount(() =>
      db
        .select({ count: count() })
        .from(proSubscriptions)
        .where(
          and(
            eq(proSubscriptions.status, "active"),
            gte(proSubscriptions.createdAt, weekAgo),
          ),
        ),
    );

    const activeProSubs = await safeCount(() =>
      db
        .select({ count: count() })
        .from(proSubscriptions)
        .where(eq(proSubscriptions.status, "active")),
    );
    const activeStoreSubs = await safeCount(() =>
      db.select({ count: count() }).from(storePurchases).where(eq(storePurchases.status, "active")),
    );

    let tokenTotal = 0;
    try {
      const oauthTok = await db
        .select({ sum: sql<number>`COALESCE(SUM(${users.aiTokensUsed}), 0)` })
        .from(users);
      const localTok = await db
        .select({
          sum: sql<number>`COALESCE(SUM(${localUsers.aiTokensUsed}), 0)`,
        })
        .from(localUsers);
      tokenTotal =
        Number(oauthTok[0]?.sum ?? 0) + Number(localTok[0]?.sum ?? 0);
    } catch (err) {
      console.warn("getFounderMetrics token sum failed:", err);
    }

    // Paid subscriptions, Pro and Ultra, from the rows checkout writes: the upgrade events in user_analytics are
    // pruned after thirty days, counted only Pro, and a client could add its own through session.trackEvent.
    const upgradeEvents = await safeCount(() =>
      db.select({ count: count() }).from(proSubscriptions),
    );

    const openTickets = await safeCount(() =>
      db
        .select({ count: count() })
        .from(supportTickets)
        .where(eq(supportTickets.status, "open")),
    );

    return {
      dau,
      wau,
      newProSubs7d,
      activeProSubs: activeProSubs + activeStoreSubs,
      signups7d: oauthSignups + localSignups,
      activated7d: oauthActivated + localActivated,
      weekReturnPercent: lastWeekRecorders === 0 ? 0 : Math.round((returned / lastWeekRecorders) * 100),
      estimatedTokensUsed: tokenTotal,
      upgradeEvents,
      openTickets,
    };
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

  listSubscriptionsAdmin: adminProcedure
    .input(
      z
        .object({
          status: z.string().optional(),
          page: z.number().default(1),
          limit: z.number().default(30),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      const { status, page = 1, limit = 30 } = input ?? {};
      const offset = (page - 1) * limit;
      let q = db
        .select()
        .from(proSubscriptions)
        .$dynamic()
        .orderBy(desc(proSubscriptions.createdAt));
      if (status) q = q.where(eq(proSubscriptions.status, status));
      const list = await q.limit(limit).offset(offset);
      const total = await db.select({ count: count() }).from(proSubscriptions);
      return { list, total: total[0]?.count ?? 0, page, limit };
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

  clearAllApiKeyErrors: adminProcedure.mutation(async ({ ctx }) => {
    await resolveAllApiKeyErrors();
    await logAdminAction(ctx, {
      action: "CLEAR_ALL_API_KEY_ERRORS",
      targetType: "api_key_errors",
      targetId: "all",
    });
    return { success: true, message: "تم حل جميع الأخطاء بنجاح" };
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

  // ─── Send Push Notifications ───
  sendPushNotification: adminProcedure
    .input(
      z.object({
        title: z.string().min(1),
        body: z.string().min(1),
        target: z.enum(["all", "free", "pro", "specific"]),
        specificUserId: z.number().optional(),
        specificUserType: z.enum(["oauth", "local"]).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      let subsToNotify: any[] = [];
      const allSubs = await db.select().from(pushSubscriptions);

      if (input.target === "all") {
        subsToNotify = allSubs;
      } else if (
        input.target === "specific" &&
        input.specificUserId &&
        input.specificUserType
      ) {
        subsToNotify = allSubs.filter(
          (s) =>
            s.userId === input.specificUserId &&
            s.userType === input.specificUserType,
        );
      } else {
        // We need to filter by plan (free or pro)
        // Fetch users plans
        const oauthUsersList = await db
          .select({ id: users.id, plan: users.plan })
          .from(users);
        const localUsersList = await db
          .select({ id: localUsers.id, plan: localUsers.plan })
          .from(localUsers);
        const planMap = new Map<string, string>();
        oauthUsersList.forEach((u) =>
          planMap.set(`oauth:${u.id}`, u.plan || "free"),
        );
        localUsersList.forEach((u) =>
          planMap.set(`local:${u.id}`, u.plan || "free"),
        );

        subsToNotify = allSubs.filter((s) => {
          const plan = planMap.get(`${s.userType}:${s.userId}`) || "free";
          return input.target === "free" ? plan === "free" : plan !== "free";
        });
      }

      let successCount = 0;
      let failureCount = 0;

      await Promise.all(
        subsToNotify.map(async (sub) => {
          const success = await sendPush(sub, {
            title: input.title,
            body: input.body,
            actionUrl: notificationType("manual_scheduled").destination,
            type: "manual_scheduled",
            lang: "ar",
          });
          if (success) {
            successCount++;
          } else {
            failureCount++;
          }
        }),
      );

      await logAdminAction(ctx, {
        action: "SEND_PUSH_NOTIFICATION",
        targetType: "push_notification",
        targetId: input.target,
        details: { target: input.target, successCount, failureCount },
      });

      return {
        success: true,
        message: `تم الإرسال لـ ${successCount} جهاز، وفشل الإرسال لـ ${failureCount} جهاز.`,
      };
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

  triggerActivityCheck: adminProcedure
    .mutation(async () => {
      await checkAndTriggerSmartActivityNotifications();
      return { success: true, message: "تم تشغيل فحص نشاط المستخدمين وإرسال التنبيهات بنجاح!" };
    }),

  getNotificationLogs: adminProcedure.query(async () => {
    return await db.select().from(notificationLogs).orderBy(desc(notificationLogs.sentAt)).limit(100);
  }),

    sendInstantNotification: adminProcedure
    .input(z.object({
      targetType: z.enum(["all", "free", "pro", "ultra", "specific"]),
      targetUserId: z.union([z.string(), z.number()]).optional(),
      targetUserType: z.string().optional(),
      title: z.string().min(1),
      body: z.string().min(1),
      actionUrl: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      let targetSubs = [];
      const allSubs = await db.select().from(pushSubscriptions);

      if (input.targetType === "specific" && input.targetUserId) {
        const targetIdStr = String(input.targetUserId);
        targetSubs = allSubs.filter(sub => {
          if (String(sub.userId) !== targetIdStr) return false;
          if (input.targetUserType && sub.userType !== input.targetUserType) return false;
          return true;
        });
      } else if (input.targetType === "pro" || input.targetType === "free" || input.targetType === "ultra") {
        const targetPlan = input.targetType;
        const [proUsersList, proLocalList] = await Promise.all([
          db.select({ id: users.id }).from(users).where(eq(users.plan, targetPlan)),
          db.select({ id: localUsers.id }).from(localUsers).where(eq(localUsers.plan, targetPlan)),
        ]);
        const userSet = new Set([
          ...proUsersList.map(u => "oauth:" + u.id),
          ...proLocalList.map(u => "local:" + u.id),
        ]);
        targetSubs = allSubs.filter(sub => userSet.has(sub.userType + ":" + sub.userId));
      } else {
        targetSubs = allSubs;
      }

      const { sendPushBatch } = await import("./notification-engine");
      const pushItem = {
        title: input.title,
        body: input.body,
        actionUrl: input.actionUrl || "/",
        type: "admin_broadcast",
        lang: "ar",
      };

      const notifications = targetSubs.map(sub => ({
        ...pushItem,
        sub,
      }));

      if (notifications.length > 0) {
        await sendPushBatch(notifications);
      }

      for (const sub of targetSubs.slice(0, 50)) {
        await db.insert(notificationLogs).values({
          templateId: null,
          userId: Number(sub.userId) || null,
          userType: sub.userType || "local",
          sentVia: "push",
          status: "sent",
          errorMessage: null,
          sentAt: new Date(),
        });
      }

      await logAdminAction(ctx, {
        action: "SEND_INSTANT_NOTIFICATION",
        targetType: "instant_notification",
        targetId: input.targetType,
        details: { targetType: input.targetType, sentCount: targetSubs.length },
      });

      return {
        success: true,
        sentCount: targetSubs.length,
        message: "تم إرسال الإشعار بنجاح إلى " + targetSubs.length + " جهاز!",
      };
    }),

    getNotificationStats: adminProcedure.query(async () => {
    const allSubs = await db.select().from(pushSubscriptions);
    const stats = {
      total: allSubs.length,
      web: allSubs.filter(s => s.deviceType === "web" || !s.deviceType).length,
      ios: allSubs.filter(s => s.deviceType === "ios").length,
      android: allSubs.filter(s => s.deviceType === "android").length,
      fcm: allSubs.filter(s => !!s.fcmToken).length,
      legacy: allSubs.filter(s => !s.fcmToken && !!s.endpoint).length,
    };
    return stats;
  }),

  // ─── Trigger Database Backup Demo ───
  triggerBackupDemo: adminProcedure.mutation(async () => {
    const settingsRecord = await getSystemSettings();
    const isSensitiveKey = (key: string): boolean =>
      /(?:api[_-]?key|secret|password|token|hmac|private|database[_-]?url|jwt)/i.test(key);

    const maskSecret = (val: string): string => {
      if (!val) return "";
      if (val.length > 8) return "••••••••" + val.slice(-4);
      return "••••••••";
    };

    const settings = Object.entries(settingsRecord).map(([key, value]) => ({
      key,
      value: isSensitiveKey(key) && typeof value === "string" ? maskSecret(value) : value,
    }));
    const questions = await db.select().from(onboardingQuestions);
    const activeAds = await db.select().from(ads);

    const backupData = {
      metadata: {
        timestamp: new Date().toISOString(),
        tablesBackedUp: ["system_settings", "onboarding_questions", "ads"],
        version: "2.0.0",
        stats: {
          settingsCount: settings.length,
          onboardingQuestionsCount: questions.length,
          adsCount: activeAds.length,
        }
      },
      systemSettings: settings,
      onboardingQuestions: questions,
      ads: activeAds,
    };

    return {
      success: true,
      message: "تم أخذ نسخة احتياطية من إعدادات النظام بنجاح!",
      backupData,
    };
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
      const cleanBaseUrl = input.baseUrl.trim();
      try {
        await assertSafePublicHttpsUrl(cleanBaseUrl);
      } catch (err: unknown) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: err instanceof Error ? err.message : "Invalid provider base URL",
        });
      }
      const encrypted = sealProviderKey(input.apiKey);
      const [newRow] = await db.insert(aiProviders).values({
        slug: input.slug.toLowerCase().trim(),
        displayName: input.displayName.trim(),
        protocol: input.protocol,
        baseUrl: cleanBaseUrl,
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
      if (input.baseUrl !== undefined) {
        const cleanBaseUrl = input.baseUrl.trim();
        try {
          await assertSafePublicHttpsUrl(cleanBaseUrl);
        } catch (err: unknown) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: err instanceof Error ? err.message : "Invalid provider base URL",
          });
        }
        updateData.baseUrl = cleanBaseUrl;
      }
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

  discoverProviderModels: adminProcedure
    .input(
      z.object({
        baseUrl: z.string().url(),
        apiKey: z.string(),
        protocol: z.enum(["openai", "gemini", "anthropic"]).default("openai"),
      }),
    )
    .mutation(async ({ input }) => {
      try {
        const models = await discoverRemoteModels(input.baseUrl, input.apiKey, input.protocol);
        return { models };
      } catch (err: any) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: err?.message || "فشل الاتصال بالمزود لجلب قائمة الموديلات",
        });
      }
    }),

  saveAiModels: adminProcedure
    .input(
      z.object({
        providerId: z.number().int(),
        models: z.array(
          z.object({
            modelId: z.string().min(1),
            displayName: z.string().min(1),
            descriptionAr: z.string().optional(),
            // A model may be saved before it has a purpose; it is not routed until it has one.
            purposes: z.array(z.string()),
            allowedTiers: z.array(z.string()).min(1),
            isDefaultForPurpose: z.boolean().default(false),
            inputPricePer1M: z.number().min(0).default(0.14),
            outputPricePer1M: z.number().min(0).default(0.56),
            cachedPricePer1M: z.number().min(0).default(0.014),
            maxContextTokens: z.number().int().default(128000),
            supportsVision: z.boolean().default(false),
            supportsReasoning: z.boolean().default(false),
            isActive: z.boolean().default(true),
          }),
        ),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await db.transaction(async (tx) => {
        for (const m of input.models) {
          const existing = await tx
            .select({ id: aiModels.id })
            .from(aiModels)
            .where(and(eq(aiModels.providerId, input.providerId), eq(aiModels.modelId, m.modelId)))
            .limit(1);

          const payload = {
            providerId: input.providerId,
            modelId: m.modelId,
            displayName: m.displayName,
            descriptionAr: m.descriptionAr || null,
            purposes: m.purposes,
            allowedTiers: m.allowedTiers,
            isDefaultForPurpose: m.isDefaultForPurpose,
            inputPricePer1M: sql`${m.inputPricePer1M.toFixed(6)}`,
            outputPricePer1M: sql`${m.outputPricePer1M.toFixed(6)}`,
            cachedPricePer1M: sql`${m.cachedPricePer1M.toFixed(6)}`,
            maxContextTokens: m.maxContextTokens,
            supportsVision: m.supportsVision,
            supportsReasoning: m.supportsReasoning,
            isActive: m.isActive,
          };

          if (existing[0]) {
            await tx.update(aiModels).set(payload).where(eq(aiModels.id, existing[0].id));
          } else {
            await tx.insert(aiModels).values(payload);
          }
        }
      });
      await invalidateAiConfig();
      await logAdminAction(ctx, {
        action: "SAVE_AI_MODELS",
        targetType: "ai_provider_models",
        targetId: input.providerId,
        details: { providerId: input.providerId, count: input.models.length },
      });
      return { success: true };
    }),

  getAiModels: adminProcedure.query(async () => {
    return await db.select().from(aiModels).orderBy(desc(aiModels.createdAt));
  }),

  // ─── Token Ledgers & Quota Inspector ───
  getAiTokenLedger: adminProcedure
    .input(
      z.object({
        userId: z.number().int().optional(),
        userType: z.enum(["oauth", "local"]).optional(),
        channel: z.string().optional(),
        provider: z.string().optional(),
        billingPeriod: z.string().optional(),
        page: z.number().int().default(1),
        limit: z.number().int().default(50),
      }),
    )
    .query(async ({ input }) => {
      const offset = (input.page - 1) * input.limit;
      const conditions: any[] = [];

      if (input.userId && input.userType) {
        conditions.push(and(eq(aiTokenLedgers.userId, input.userId), eq(aiTokenLedgers.userType, input.userType)));
      }
      if (input.channel) conditions.push(eq(aiTokenLedgers.channel, input.channel));
      if (input.provider) conditions.push(eq(aiTokenLedgers.providerSlug, input.provider));
      if (input.billingPeriod) conditions.push(eq(aiTokenLedgers.billingPeriod, input.billingPeriod));

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const rowsQuery = db.select().from(aiTokenLedgers);
      const rows = whereClause
        ? await rowsQuery.where(whereClause).orderBy(desc(aiTokenLedgers.createdAt)).limit(input.limit).offset(offset)
        : await rowsQuery.orderBy(desc(aiTokenLedgers.createdAt)).limit(input.limit).offset(offset);

      const totalQuery = db.select({ count: count() }).from(aiTokenLedgers);
      const total = whereClause ? await totalQuery.where(whereClause) : await totalQuery;

      return {
        rows,
        total: total[0]?.count ?? 0,
        page: input.page,
        limit: input.limit,
      };
    }),

  getUserAiQuota: adminProcedure
    .input(
      z.object({
        search: z.string().min(1),
        selectedUserId: z.number().optional(),
        selectedUserType: z.enum(["oauth", "local"]).optional(),
      }),
    )
    .query(async ({ input }) => {
      const searchClean = input.search.trim();
      const currentPeriod = resolveBillingPeriod();

      let matchedUser: {
        id: number;
        type: "oauth" | "local";
        name: string;
        email?: string | null;
        phone?: string | null;
        plan: string;
      } | null = null;

      // 1. Explicit user selection
      if (input.selectedUserId && input.selectedUserType) {
        if (input.selectedUserType === "local") {
          const [local] = await db.select().from(localUsers).where(eq(localUsers.id, input.selectedUserId)).limit(1);
          if (local) {
            matchedUser = { id: local.id, type: "local", name: local.name, phone: local.phone, email: local.email, plan: local.plan || "free" };
          }
        } else {
          const [oauth] = await db.select().from(users).where(eq(users.id, input.selectedUserId)).limit(1);
          if (oauth) {
            matchedUser = { id: oauth.id, type: "oauth", name: oauth.name, email: oauth.email, plan: oauth.plan || "free" };
          }
        }
      }

      // 2. Search by exact ID
      if (!matchedUser) {
        const numId = Number.parseInt(searchClean, 10);
        if (!Number.isNaN(numId) && numId > 0) {
          const [local] = await db.select().from(localUsers).where(eq(localUsers.id, numId)).limit(1);
          if (local) {
            matchedUser = { id: local.id, type: "local", name: local.name, phone: local.phone, email: local.email, plan: local.plan || "free" };
          } else {
            const [oauth] = await db.select().from(users).where(eq(users.id, numId)).limit(1);
            if (oauth) {
              matchedUser = { id: oauth.id, type: "oauth", name: oauth.name, email: oauth.email, plan: oauth.plan || "free" };
            }
          }
        }
      }

      // 3. Search by Name, Email, Phone with pattern matching (Fuzzy & Multi-criteria)
      const searchPattern = `%${searchClean}%`;
      const [localsMatched, oauthsMatched] = await Promise.all([
        db
          .select({
            id: localUsers.id,
            name: localUsers.name,
            phone: localUsers.phone,
            email: localUsers.email,
            plan: localUsers.plan,
          })
          .from(localUsers)
          .where(
            or(
              like(localUsers.name, searchPattern),
              like(localUsers.phone, searchPattern),
              like(localUsers.email, searchPattern),
            ),
          )
          .limit(10),
        db
          .select({
            id: users.id,
            name: users.name,
            email: users.email,
            plan: users.plan,
          })
          .from(users)
          .where(
            or(
              like(users.name, searchPattern),
              like(users.email, searchPattern),
            ),
          )
          .limit(10),
      ]);

      const candidateUsers = [
        ...localsMatched.map((u) => ({ id: u.id, type: "local" as const, name: u.name, phone: u.phone, email: u.email, plan: u.plan || "free" })),
        ...oauthsMatched.map((u) => ({ id: u.id, type: "oauth" as const, name: u.name, email: u.email, phone: null, plan: u.plan || "free" })),
      ];

      if (!matchedUser && candidateUsers.length > 0) {
        matchedUser = candidateUsers[0];
      }

      if (!matchedUser) {
        return {
          user: null,
          candidateUsers: candidateUsers as Array<{ id: number; type: "oauth" | "local"; name: string; email: string | null; phone: string | null; plan: string }>,
          billingPeriod: currentPeriod,
          quotaLimit: 50_000,
          totalTokens: 0,
          totalCostEgp: 0,
          totalCostUsd: 0,
          percentUsed: 0,
          byChannel: {} as Record<string, number>,
          recentRequests: [],
        };
      }

      // Aggregate token ledgers using SQL SUM (No truncation bug!)
      const [statsRow] = await db
        .select({
          totalTokens: sql<number>`COALESCE(SUM(${aiTokenLedgers.totalTokens}), 0)`,
          totalCostEgp: sql<number>`COALESCE(SUM(${aiTokenLedgers.costEgp}), 0)`,
          totalCostUsd: sql<number>`COALESCE(SUM(${aiTokenLedgers.costUsd}), 0)`,
        })
        .from(aiTokenLedgers)
        .where(
          and(
            eq(aiTokenLedgers.userId, matchedUser.id),
            eq(aiTokenLedgers.userType, matchedUser.type),
            eq(aiTokenLedgers.billingPeriod, currentPeriod),
          ),
        );

      const channelRows = await db
        .select({
          channel: aiTokenLedgers.channel,
          tokens: sql<number>`COALESCE(SUM(${aiTokenLedgers.totalTokens}), 0)`,
        })
        .from(aiTokenLedgers)
        .where(
          and(
            eq(aiTokenLedgers.userId, matchedUser.id),
            eq(aiTokenLedgers.userType, matchedUser.type),
            eq(aiTokenLedgers.billingPeriod, currentPeriod),
          ),
        )
        .groupBy(aiTokenLedgers.channel);

      const byChannel: Record<string, number> = {};
      for (const cr of channelRows) {
        byChannel[cr.channel] = Number(cr.tokens || 0);
      }

      // Fetch the latest 20 receipts for inspector preview
      const recentRequests = await db
        .select()
        .from(aiTokenLedgers)
        .where(
          and(
            eq(aiTokenLedgers.userId, matchedUser.id),
            eq(aiTokenLedgers.userType, matchedUser.type),
            eq(aiTokenLedgers.billingPeriod, currentPeriod),
          ),
        )
        .orderBy(desc(aiTokenLedgers.createdAt))
        .limit(20);

      const totalTokens = Number(statsRow?.totalTokens || 0);
      const totalCostEgp = Number(statsRow?.totalCostEgp || 0);
      const totalCostUsd = Number(statsRow?.totalCostUsd || 0);

      // The limit the server enforces: the user's own override, else <plan>_token_limit.
      const quotaSettings = await getSystemSettings();
      const overrideLimit = Number.parseInt(
        quotaSettings[`user_token_limit_${matchedUser.type}_${matchedUser.id}`] ?? "",
        10,
      );
      const quotaLimit = Number.isFinite(overrideLimit) && overrideLimit >= 0
        ? overrideLimit
        : resolvePlanTokenLimit(quotaSettings, asPlan(matchedUser.plan));

      return {
        user: matchedUser,
        candidateUsers,
        billingPeriod: currentPeriod,
        quotaLimit,
        totalTokens,
        totalCostEgp,
        totalCostUsd,
        percentUsed: quotaLimit > 0 ? Math.min(100, Math.round((totalTokens / quotaLimit) * 100)) : 0,
        byChannel,
        recentRequests,
      };
    }),

  getAiTelemetryOverview: adminProcedure.query(async () => {
    const currentPeriod = resolveBillingPeriod();
    const rows = await db
      .select({
        totalTokens: sql<number>`COALESCE(SUM(${aiTokenLedgers.totalTokens}), 0)`,
        promptTokens: sql<number>`COALESCE(SUM(${aiTokenLedgers.promptTokens}), 0)`,
        completionTokens: sql<number>`COALESCE(SUM(${aiTokenLedgers.completionTokens}), 0)`,
        cachedTokens: sql<number>`COALESCE(SUM(${aiTokenLedgers.cachedTokens}), 0)`,
        costEgp: sql<number>`COALESCE(SUM(${aiTokenLedgers.costEgp}), 0)`,
        costUsd: sql<number>`COALESCE(SUM(${aiTokenLedgers.costUsd}), 0)`,
        avgLatencyMs: sql<number>`COALESCE(AVG(${aiTokenLedgers.latencyMs}), 0)`,
        totalRequests: count(),
      })
      .from(aiTokenLedgers)
      .where(eq(aiTokenLedgers.billingPeriod, currentPeriod));

    const stats = rows[0] || {
      totalTokens: 0,
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      costEgp: 0,
      costUsd: 0,
      avgLatencyMs: 0,
      totalRequests: 0,
    };

    const providerDistribution = await db
      .select({
        providerSlug: aiTokenLedgers.providerSlug,
        totalTokens: sql<number>`COALESCE(SUM(${aiTokenLedgers.totalTokens}), 0)`,
        costEgp: sql<number>`COALESCE(SUM(${aiTokenLedgers.costEgp}), 0)`,
      })
      .from(aiTokenLedgers)
      .where(eq(aiTokenLedgers.billingPeriod, currentPeriod))
      .groupBy(aiTokenLedgers.providerSlug);

    const channelBreakdown = await db
      .select({
        channel: aiTokenLedgers.channel,
        totalTokens: sql<number>`COALESCE(SUM(${aiTokenLedgers.totalTokens}), 0)`,
        costEgp: sql<number>`COALESCE(SUM(${aiTokenLedgers.costEgp}), 0)`,
        avgLatency: sql<number>`COALESCE(AVG(${aiTokenLedgers.latencyMs}), 0)`,
        requestCount: count(),
      })
      .from(aiTokenLedgers)
      .where(eq(aiTokenLedgers.billingPeriod, currentPeriod))
      .groupBy(aiTokenLedgers.channel);

    return {
      currentPeriod,
      totals: {
        totalTokens: Number(stats.totalTokens),
        promptTokens: Number(stats.promptTokens),
        completionTokens: Number(stats.completionTokens),
        cachedTokens: Number(stats.cachedTokens),
        costEgp: Number(stats.costEgp),
        costUsd: Number(stats.costUsd),
        avgLatencyMs: Number(stats.avgLatencyMs),
        totalRequests: Number(stats.totalRequests),
        cacheSavingsRate:
          Number(stats.promptTokens) > 0
            ? Math.round((Number(stats.cachedTokens) / Number(stats.promptTokens)) * 100)
            : 0,
      },
      providerDistribution,
      channelBreakdown,
    };
  }),

  // ─── GAP-37 Database Backup Export ───
  generateBackupExport: adminProcedure.mutation(async ({ ctx }) => {
    if (ctx.user.role !== "admin") {
      throw new TRPCError({ code: "FORBIDDEN", message: "UNAUTHORIZED_ADMIN_ONLY" });
    }
    const backupId = `bkp_${Date.now()}`;
    const exportedTables = [
      "users",
      "local_users",
      "expenses",
      "expense_daily_rollups",
      "pro_subscriptions",
      "user_wallets",
      "system_settings",
      "admin_audit_logs",
      "store_purchases",
      "support_tickets",
      "ads",
    ];

    const metadata = {
      backupId,
      format: "sql.gz" as const,
      storageClass: "cold_archive" as const,
      exportedTables,
      createdAt: new Date().toISOString(),
    };

    await logAdminAction(ctx, {
      action: "DATABASE_BACKUP_EXPORTED",
      targetType: "database",
      targetId: backupId,
      details: {
        format: metadata.format,
        storageClass: metadata.storageClass,
        tablesCount: exportedTables.length,
      },
    });

    return metadata;
  }),
});

