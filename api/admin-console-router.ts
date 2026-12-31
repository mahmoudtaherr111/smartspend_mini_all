import { and, count, desc, eq, gt, gte, inArray, isNull, like, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { promptCacheBreakEvenPerHour } from "../contracts/ai-models";
import { BILLING_PLANS } from "../contracts/plans";
import { APP_VERSION } from "../contracts/app-version";
import { PAYING_STATES, RENEWAL_MARGIN_MS, entitlementForStoreProduct, grantsAccess, type EntitlementState } from "./lib/store-billing/entitlement";
import {
  aiCostMonthly,
  aiTokenLedgers,
  apiKeyErrors,
  captureAiDays,
  captureDevices,
  classificationLogs,
  expenseDailyRollups,
  expenses,
  localUsers,
  proSubscriptions,
  recordingActivityDaily,
  sessions,
  storeEvents,
  storePurchases,
  supportAssignments,
  supportTickets,
  userAnalytics,
  users,
  whatsappMessages,
} from "../db/schema";
import { hasAiConsent } from "./lib/ai-consent";
import { cachedInputShareSince, generalCostUsdSince, voiceCostUsdSince } from "./lib/ai-ledger";
import { captureDailyCaps } from "./lib/capture/model-reader";
import { arabicToEnglishNumbers } from "./lib/text-normalizer";
import { costAtRates, ratesFor, type ModelRates } from "./lib/ai-pricing";
import {
  asPlan,
  getMonthlyGeneralUsage,
  parseSafeInt,
  recordingOutputCap,
  resolvePlanTokenLimit,
  userLimitKey,
  userRecordingLimitKey,
} from "./lib/ai-usage-policy";
import { changedAfterAutoSave } from "./services/recording/auto-save-watch";
import { paceOf } from "./lib/understanding/pace";
import { resolveUnderstandingRoutes } from "./lib/understanding/routes";
import { ordinaryReadingReserve } from "./services/recording/read-sentence";
import { minVersionImpact, readClient } from "./lib/client-platform";
import { dailyAiCapUsd, dailyVoiceCapUsd } from "./lib/feature-switches";
import { businessDateKey, businessDayRange, businessMonthRange, shiftMonthKey, startOfBusinessDay } from "./lib/app-time";
import { getCacheRuntimeStatus, withCache } from "./lib/redis-client";
import { getSystemSettings } from "./lib/settings-cache";
import { getRecordingUsage, recordingLimits } from "./services/recording/admission";
import { averageRecordingTokens } from "./services/usual-costs";
import { isAppStoreConfigured, isGooglePlayConfigured } from "./lib/store-billing";
import { SETTINGS } from "./lib/system-settings-registry";
import { logAdminAction } from "./lib/admin-audit";
import { adminProcedure, moderatorProcedure, router } from "./middleware";
import { listAdminAlerts, markAdminAlertsRead } from "./services/admin-alerts";
import { loadAiCeilingNeeds } from "./services/ai-ceiling";
import { loadJobOverview } from "./services/job-runs";
import { loadServerStatus } from "./services/server-status";
import { db } from "./queries/connection";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A ledger row whose provider call failed: recorded via `outcome`, plus any older row with HTTP status 0 or >= 400. */
const aiCallFailed = or(ne(aiTokenLedgers.outcome, "ok"), eq(aiTokenLedgers.httpStatus, 0), gte(aiTokenLedgers.httpStatus, 400));
const aiCallFailedCase = sql<number>`COALESCE(SUM(CASE WHEN ${aiTokenLedgers.outcome} <> 'ok' OR ${aiTokenLedgers.httpStatus} = 0 OR ${aiTokenLedgers.httpStatus} >= 400 THEN 1 ELSE 0 END), 0)`;
const aiCallUnpriced = sql`JSON_UNQUOTE(JSON_EXTRACT(${aiTokenLedgers.metadata}, '$.priced')) = 'false'`;

function aiChannelBucket(channel: string): "recording" | "capture" | "voice" | "other" {
  if (channel === "parse" || channel === "speech") return "recording";
  if (channel === "capture" || channel === "sms") return "capture";
  if (channel === "voice" || channel.startsWith("voice_")) return "voice";
  return "other";
}

function monthlyPoundsOf(product: string): number {
  const plan = BILLING_PLANS[product as keyof typeof BILLING_PLANS];
  if (!plan) return 0;
  return plan.duration === "year" ? plan.amountCents / 100 / 12 : plan.amountCents / 100;
}

/** The store subscriptions a person is paying in at `now`: `grantsAccess` (api/lib/store-billing/entitlement.ts) as SQL. */
function payingStorePurchases(now: Date) {
  const margin = new Date(now.getTime() - RENEWAL_MARGIN_MS);
  return and(
    eq(storePurchases.isTest, false),
    inArray(storePurchases.status, [...PAYING_STATES]),
    gt(storePurchases.expiresAt, margin),
    or(ne(storePurchases.status, "cancelled"), gt(storePurchases.expiresAt, now)),
  );
}

/**
 * A typed or pasted phone number as accounts store it (01xxxxxxxxx): Arabic digits, spaces, dashes and the country
 * code, and the hidden marks and other dashes a paste carries, are all the same number. Anything that is not a number
 * is left as typed.
 */
export function phoneSearchText(query: string): string {
  const latin = arabicToEnglishNumbers(query).replace(/\p{Cf}/gu, "");
  if (!/^\+?[\d\s().\p{Pd}\u2212]+$/u.test(latin)) return query;
  // "+2 01…" and "+20 01…" both name the local number 01…
  return latin.replace(/[^\d+]/g, "").replace(/^(?:\+|00)?20?(?=01)/, "");
}

const personRef = z.object({ type: z.enum(["oauth", "local"]), id: z.number().int().positive() });

/** A count that cannot break the page: a failed query reads as null, which the console shows as unknown, never as 0. */
async function countOrNull(run: () => Promise<{ count?: number | string | null }[]>): Promise<number | null> {
  try {
    const rows = await run();
    return Number(rows[0]?.count ?? 0);
  } catch {
    return null;
  }
}

const distinctRecordersOf = (table: typeof recordingActivityDaily | typeof expenseDailyRollups) =>
  sql<number>`COUNT(DISTINCT CONCAT(${table.userType}, ':', ${table.userId}))`;

function dayKeyToEpochDay(dayKey: string): number {
  const [year, month, day] = dayKey.split("-").map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
}

/**
 * Weekly retention cohorts bucketed strictly by Cairo calendar days (no UTC `DATE()` or MySQL tz-table dependency).
 * Each cohort row covers people who signed up during a 7-Cairo-day window starting at `cohortStart`.
 */
export function computeCairoCohorts(
  cohortUsers: ReadonlyArray<{ id: number; userType: "oauth" | "local"; createdAt: Date }>,
  activeDaysByUser: ReadonlyMap<string, ReadonlyArray<string>>,
  cohortStart: Date,
  todayDay: string,
) {
  const cohortStartDay = businessDateKey(cohortStart);
  const cohortStartEpochDay = dayKeyToEpochDay(cohortStartDay);
  const todayEpochDay = dayKeyToEpochDay(todayDay);
  const sizes = new Map<number, number>();
  const activeByCohortAge = new Map<string, number>();

  for (const user of cohortUsers) {
    const signupDay = businessDateKey(new Date(user.createdAt));
    const signupEpochDay = dayKeyToEpochDay(signupDay);
    const cohort = Math.floor((signupEpochDay - cohortStartEpochDay) / 7);
    if (cohort < 0) continue;
    sizes.set(cohort, (sizes.get(cohort) ?? 0) + 1);
    const days = activeDaysByUser.get(`${user.userType}:${user.id}`);
    if (!days || days.length === 0) continue;
    const seenAges = new Set<number>();
    for (const day of days) {
      const diff = dayKeyToEpochDay(day) - signupEpochDay;
      if (diff < 0) continue;
      const age = Math.floor(diff / 7);
      if (age <= 5) seenAges.add(age);
    }
    for (const age of seenAges) {
      const key = `${cohort}:${age}`;
      activeByCohortAge.set(key, (activeByCohortAge.get(key) ?? 0) + 1);
    }
  }

  return [...sizes.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([cohort, size]) => {
      const weekStart = startOfBusinessDay(new Date(cohortStart.getTime() + DAY_MS / 2 + cohort * 7 * DAY_MS));
      const weekStartEpochDay = cohortStartEpochDay + cohort * 7;
      // Weeks that have begun for this cohort; later ones have not happened yet.
      const maxAge = Math.floor((todayEpochDay - weekStartEpochDay) / 7);
      const weeks: (number | null)[] = [];
      for (let age = 0; age <= 5; age++) {
        if (age > maxAge) {
          weeks.push(null);
          continue;
        }
        const active = activeByCohortAge.get(`${cohort}:${age}`) ?? 0;
        weeks.push(size ? Math.round((active / size) * 100) : 0);
      }
      return { weekStart: weekStart.toISOString(), size, weeks };
    });
}

function classificationWindow(days: number) {
  const { start: today, endExclusive } = businessDayRange();
  const from = startOfBusinessDay(new Date(today.getTime() + DAY_MS / 2 - (days - 1) * DAY_MS));
  return and(gte(classificationLogs.createdAt, from), lt(classificationLogs.createdAt, endExclusive));
}

// The admin console (admin/): what its pages need that no other router answers, each shaped for one screen.
/** Cairo day boundaries for the admin "Today" summary, anchored at Cairo noon so DST transitions never shift a day. */
export function adminRollupDayKeys(now = new Date()) {
  const today = startOfBusinessDay(now);
  const cairoNoonMs = today.getTime() + 12 * 60 * 60 * 1000;
  const weekAgo = startOfBusinessDay(new Date(cairoNoonMs - 7 * DAY_MS));
  return {
    today,
    weekAgo,
    todayDay: businessDateKey(new Date(cairoNoonMs)),
    yesterdayDay: businessDateKey(new Date(cairoNoonMs - DAY_MS)),
    weekAgoDay: businessDateKey(new Date(cairoNoonMs - 7 * DAY_MS)),
    twoWeeksAgoDay: businessDateKey(new Date(cairoNoonMs - 14 * DAY_MS)),
  };
}

/**
 * Admin Growth source breakdown: exact totals per source by Cairo recording day from
 * `recording_source_daily` (zero scan of `expenses`).
 */
export function adminGrowthSourcesQuery(fromDay: string) {
  return sql`
    SELECT source, SUM(cnt) AS count
    FROM recording_source_daily
    WHERE day >= ${fromDay}
    GROUP BY source
  `;
}

export const adminConsoleRouter = router({
  // Who is signed in to the console, and what they may open: moderators answer support only.
  session: moderatorProcedure.query(({ ctx }) => ({
    id: ctx.user.id,
    type: ctx.user.type,
    name: ctx.user.name ?? "",
    role: ctx.user.role,
  })),

  // The home page: today's numbers, what needs the admin, and whether the system is really up.
  today: adminProcedure.query(async () => {
    const now = new Date();
    const settings = await getSystemSettings();

    const summary = await withCache("admin:today", 60, async () => {
      const { today, weekAgo, todayDay, yesterdayDay, weekAgoDay, twoWeeksAgoDay } = adminRollupDayKeys(now);
      const hourAgo = new Date(now.getTime() - 60 * 60 * 1000);

      const recorders = (fromDay: string, toDay?: string) =>
        countOrNull(() =>
          db
            .select({ count: distinctRecordersOf(recordingActivityDaily) })
            .from(recordingActivityDaily)
            .where(
              toDay
                ? and(gte(recordingActivityDaily.day, fromDay), lt(recordingActivityDaily.day, toDay))
                : gte(recordingActivityDaily.day, fromDay),
            ),
        );
      const signups = async (from: Date) => {
        const [g, l] = await Promise.all([
          countOrNull(() => db.select({ count: count() }).from(users).where(gte(users.createdAt, from))),
          countOrNull(() => db.select({ count: count() }).from(localUsers).where(gte(localUsers.createdAt, from))),
        ]);
        return g === null || l === null ? null : g + l;
      };

      const [recordedToday, recordedYesterday, recordedWeek, signupsWeek, lastWeek, returned] = await Promise.all([
        recorders(todayDay),
        recorders(yesterdayDay, todayDay),
        recorders(weekAgoDay),
        signups(weekAgo),
        recorders(twoWeeksAgoDay, weekAgoDay),
        countOrNull(() =>
          db
            .select({ count: distinctRecordersOf(recordingActivityDaily) })
            .from(recordingActivityDaily)
            .where(
              and(
                gte(recordingActivityDaily.day, twoWeeksAgoDay),
                lt(recordingActivityDaily.day, weekAgoDay),
                sql`EXISTS (SELECT 1 FROM recording_activity_daily later WHERE later.user_id = recording_activity_daily.user_id AND later.user_type = recording_activity_daily.user_type AND later.day >= ${weekAgoDay})`,
              ),
            ),
        ),
      ]);

      let aiCostToday: number | null = null;
      try {
        aiCostToday = await generalCostUsdSince(today);
      } catch {
        aiCostToday = null;
      }

      let captureCostToday: number | null = null;
      try {
        const [captureRow] = await db
          .select({ costUsd: captureAiDays.costUsd })
          .from(captureAiDays)
          .where(eq(captureAiDays.day, todayDay))
          .limit(1);
        captureCostToday = Number(captureRow?.costUsd ?? 0);
      } catch {
        captureCostToday = null;
      }

      let voiceCostToday: number | null = null;
      try {
        voiceCostToday = await voiceCostUsdSince(today);
      } catch {
        voiceCostToday = null;
      }

      const [openTickets, oldestTicket, failedCallsHour, callsHour, unpricedCallsDay, keyErrors, recordingRefusalsDay] = await Promise.all([
        countOrNull(() => db.select({ count: count() }).from(supportTickets).where(eq(supportTickets.status, "open"))),
        db
          .select({ createdAt: supportTickets.createdAt })
          .from(supportTickets)
          .where(eq(supportTickets.status, "open"))
          .orderBy(supportTickets.createdAt)
          .limit(1)
          .then((rows) => rows[0]?.createdAt ?? null)
          .catch(() => null),
        countOrNull(() =>
          db
            .select({ count: count() })
            .from(aiTokenLedgers)
            .where(and(gte(aiTokenLedgers.createdAt, hourAgo), aiCallFailed)),
        ),
        countOrNull(() => db.select({ count: count() }).from(aiTokenLedgers).where(gte(aiTokenLedgers.createdAt, hourAgo))),
        countOrNull(() =>
          db
            .select({ count: count() })
            .from(aiTokenLedgers)
            .where(and(gte(aiTokenLedgers.createdAt, new Date(now.getTime() - DAY_MS)), aiCallUnpriced)),
        ),
        countOrNull(() => db.select({ count: count() }).from(apiKeyErrors).where(eq(apiKeyErrors.resolved, false))),
        db
          .select({
            reason: sql<string>`COALESCE(JSON_UNQUOTE(JSON_EXTRACT(${userAnalytics.metadata}, '$.reason')), 'unknown')`,
            count: count(),
          })
          .from(userAnalytics)
          .where(and(eq(userAnalytics.event, "recording_refused"), gte(userAnalytics.createdAt, today)))
          .groupBy(sql`COALESCE(JSON_UNQUOTE(JSON_EXTRACT(${userAnalytics.metadata}, '$.reason')), 'unknown')`)
          .then((rows) => {
            const byReason: Record<string, number> = {};
            let total = 0;
            for (const row of rows) {
              const n = Number(row.count ?? 0);
              total += n;
              byReason[row.reason] = n;
            }
            return { total, byReason };
          })
          .catch(() => null),
      ]);

      const latestCall = await db
        .select({ createdAt: aiTokenLedgers.createdAt })
        .from(aiTokenLedgers)
        .orderBy(desc(aiTokenLedgers.createdAt))
        .limit(1)
        .then((rows) => rows[0]?.createdAt ?? null)
        .catch(() => null);

      return {
        recordedToday,
        recordedYesterday,
        recordedWeek,
        signupsWeek,
        returnedPercent:
          lastWeek === null || returned === null || lastWeek === 0 ? null : Math.round((returned / lastWeek) * 100),
        aiCostToday,
        captureCostToday,
        voiceCostToday,
        openTickets,
        oldestTicketAt: oldestTicket ? new Date(oldestTicket).toISOString() : null,
        failedCallsHour,
        callsHour,
        unpricedCallsDay,
        unresolvedKeyErrors: keyErrors,
        recordingRefusalsDay,
        latestAiCallAt: latestCall ? new Date(latestCall).toISOString() : null,
      };
    });

    const [activeStoreSubs, database] = await Promise.all([
      countOrNull(() => db.select({ count: count() }).from(storePurchases).where(payingStorePurchases(now))),
      db
        .execute(sql`SELECT 1`)
        .then(() => true)
        .catch(() => false),
    ]);
    const cache = getCacheRuntimeStatus();

    return {
      checkedAt: now.toISOString(),
      ...summary,
      activeStoreSubs,
      aiDailyCapUsd: dailyAiCapUsd(settings),
      captureDailyCapUsd: captureDailyCaps(settings)?.all ?? null,
      voiceDailyCapUsd: dailyVoiceCapUsd(settings),
      health: {
        database,
        redis: cache.redisConfigured ? cache.redisConnected : null,
      },
    };
  }),

  // How many accounts are on each plan (for confirming plan-wide switches).
  planCounts: adminProcedure.query(() =>
    withCache("admin:plan-counts", 60, async () => {
      const [google, local] = await Promise.all([
        db.select({ plan: users.plan, count: count() }).from(users).groupBy(users.plan),
        db.select({ plan: localUsers.plan, count: count() }).from(localUsers).groupBy(localUsers.plan),
      ]);
      const counts = { free: 0, pro: 0, ultra: 0 };
      for (const row of [...google, ...local]) {
        const plan = asPlan(row.plan ?? undefined);
        counts[plan] += Number(row.count ?? 0);
      }
      return counts;
    }),
  ),

  // Find a person by name, phone or email, or list those of a role or a plan, across Google and phone accounts,
  // newest first. A page at a time: the cursor is the lowest id already shown of each kind of account.
  searchPeople: adminProcedure
    .input(
      z.object({
        query: z.string().trim().max(80).default(""),
        /** "staff" is everyone who may open the console: admins and support. */
        role: z.enum(["staff", "admin", "moderator"]).optional(),
        plan: z.enum(["free", "pro", "ultra"]).optional(),
        cursor: z.string().regex(/^\d*:\d*$/).nullish(),
        limit: z.number().int().min(1).max(100).default(30),
      }),
    )
    .query(async ({ ctx, input }) => {
      // Direction marks arrive with a paste and are no part of a name or an email.
      const text = input.query.replace(/\p{Bidi_Control}/gu, "").trim();
      await logAdminAction(ctx, {
        action: "SEARCH_PEOPLE",
        targetType: "users",
        targetId: "search",
        details: { hasQuery: Boolean(text), role: input.role ?? null, plan: input.plan ?? null, limit: input.limit },
      });
      // %, _ and \ are searched for as themselves.
      const contains = (value: string) => `%${value.replace(/[%_\\]/g, "\\$&")}%`;
      const term = contains(text);
      const phoneTerm = contains(phoneSearchText(text));
      const roles = input.role === "staff" ? ["admin", "moderator"] : input.role ? [input.role] : null;
      const [googleBefore, phoneBefore] = (input.cursor ?? ":").split(":").map((id) => (id ? Number(id) : null));
      const [google, phone] = await Promise.all([
        db
          .select({ id: users.id, name: users.name, contact: users.email, plan: users.plan, role: users.role, createdAt: users.createdAt, lastSignInAt: users.lastSignInAt })
          .from(users)
          .where(and(
            text ? or(like(users.name, term), like(users.email, term)) : undefined,
            roles ? inArray(users.role, roles) : undefined,
            input.plan ? eq(users.plan, input.plan) : undefined,
            googleBefore ? lt(users.id, googleBefore) : undefined,
          ))
          .orderBy(desc(users.id))
          .limit(input.limit + 1),
        db
          .select({ id: localUsers.id, name: localUsers.name, contact: localUsers.phone, plan: localUsers.plan, role: localUsers.role, createdAt: localUsers.createdAt, lastSignInAt: localUsers.lastSignInAt })
          .from(localUsers)
          .where(and(
            text ? or(like(localUsers.name, term), like(localUsers.phone, phoneTerm), like(localUsers.email, term)) : undefined,
            roles ? inArray(localUsers.role, roles) : undefined,
            input.plan ? eq(localUsers.plan, input.plan) : undefined,
            phoneBefore ? lt(localUsers.id, phoneBefore) : undefined,
          ))
          .orderBy(desc(localUsers.id))
          .limit(input.limit + 1),
      ]);
      // Merge the two lists from their heads, so each kind is taken in id order and the cursor skips nobody.
      const people: ((typeof google)[number] & { type: "oauth" | "local" })[] = [];
      let g = 0;
      let l = 0;
      while (people.length < input.limit && (g < google.length || l < phone.length)) {
        const takeGoogle = l >= phone.length || (g < google.length && google[g].createdAt >= phone[l].createdAt);
        people.push(takeGoogle ? { ...google[g++], type: "oauth" } : { ...phone[l++], type: "local" });
      }
      const more = g < google.length || l < phone.length;
      const lastGoogle = g ? google[g - 1].id : googleBefore;
      const lastPhone = l ? phone[l - 1].id : phoneBefore;
      return { people, nextCursor: more ? `${lastGoogle ?? ""}:${lastPhone ?? ""}` : null };
    }),

  // How many of the people using a platform's app now would be stopped by requiring this version.
  minVersionImpact: adminProcedure
    .input(z.object({ platform: z.enum(["android", "ios"]), version: z.string().regex(APP_VERSION) }))
    .query(({ input }) => minVersionImpact(input.platform, input.version)),

  // Everything about one person on one page: who they are, what they recorded, what the AI cost for them, their
  // devices, subscriptions and tickets.
  person: adminProcedure.input(personRef).query(async ({ ctx, input }) => {
    await logAdminAction(ctx, {
      action: "VIEW_PERSON",
      targetType: "user",
      targetId: `${input.type}:${input.id}`,
      details: { userType: input.type, userId: input.id },
    });
    const table = input.type === "oauth" ? users : localUsers;
    const [profile] = await db.select().from(table).where(eq(table.id, input.id)).limit(1);
    if (!profile) return null;
    const mine = <T extends { userId: unknown; userType: unknown }>(t: T) =>
      and(eq(t.userId as never, input.id), eq(t.userType as never, input.type));
    // The Cairo month (golden rule 6).
    const monthStart = businessMonthRange().start;

    const recordingOwner = { id: input.id, type: input.type, plan: profile.plan ?? undefined };
    const now = new Date();
    const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
    const [recent, totals, monthCount, aiMonth, aiCalls, devices, captures, purchases, manualSubscriptions, tickets, settings, recentRefusals, aiConsentGranted] = await Promise.all([
      db
        .select({
          id: expenses.id,
          date: expenses.date,
          type: expenses.type,
          amount: expenses.amount,
          category: expenses.category,
          description: expenses.description,
          rawText: expenses.rawText,
          source: expenses.source,
          classificationLogId: expenses.classificationLogId,
        })
        .from(expenses)
        .where(mine(expenses))
        .orderBy(desc(expenses.date))
        .limit(20),
      db.select({ count: count(), last: sql<Date | null>`MAX(${expenses.date})` }).from(expenses).where(mine(expenses)),
      countOrNull(() => db.select({ count: count() }).from(expenses).where(and(mine(expenses), gte(expenses.date, monthStart)))),
      db
        .select({
          calls: count(),
          input: sql<number>`COALESCE(SUM(${aiTokenLedgers.promptTokens}), 0)`,
          output: sql<number>`COALESCE(SUM(${aiTokenLedgers.completionTokens}), 0)`,
          usd: sql<number>`COALESCE(SUM(${aiTokenLedgers.costUsd}), 0)`,
        })
        .from(aiTokenLedgers)
        .where(and(mine(aiTokenLedgers), gte(aiTokenLedgers.createdAt, monthStart))),
      db
        .select({
          id: aiTokenLedgers.id,
          createdAt: aiTokenLedgers.createdAt,
          channel: aiTokenLedgers.channel,
          provider: aiTokenLedgers.providerSlug,
          model: aiTokenLedgers.modelId,
          input: aiTokenLedgers.promptTokens,
          output: aiTokenLedgers.completionTokens,
          usd: aiTokenLedgers.costUsd,
          httpStatus: aiTokenLedgers.httpStatus,
          outcome: aiTokenLedgers.outcome,
        })
        .from(aiTokenLedgers)
        .where(mine(aiTokenLedgers))
        .orderBy(desc(aiTokenLedgers.createdAt))
        .limit(10),
      db
        .select({ id: sessions.id, userAgent: sessions.userAgent, createdAt: sessions.createdAt, expiresAt: sessions.expiresAt })
        .from(sessions)
        .where(and(mine(sessions), gte(sessions.expiresAt, new Date())))
        .orderBy(desc(sessions.createdAt))
        .limit(20),
      db
        .select({
          platform: captureDevices.platform,
          appVersion: captureDevices.appVersion,
          lastSeenAt: captureDevices.lastSeenAt,
          lastHeartbeatAt: captureDevices.lastHeartbeatAt,
          silentNoticeAt: captureDevices.silentNoticeAt,
          health: captureDevices.health,
        })
        .from(captureDevices)
        .where(and(mine(captureDevices), isNull(captureDevices.revokedAt))),
      db
        .select({ store: storePurchases.store, product: storePurchases.storeProductId, status: storePurchases.status, isTest: storePurchases.isTest, expiresAt: storePurchases.expiresAt })
        .from(storePurchases)
        .where(mine(storePurchases))
        .orderBy(desc(storePurchases.createdAt)),
      db
        .select({
          id: proSubscriptions.id,
          plan: proSubscriptions.plan,
          status: proSubscriptions.status,
          paymentMethod: proSubscriptions.paymentMethod,
          startDate: proSubscriptions.startDate,
          endDate: proSubscriptions.endDate,
        })
        .from(proSubscriptions)
        .where(mine(proSubscriptions))
        .orderBy(desc(proSubscriptions.createdAt))
        .limit(10),
      db
        .select({ id: supportTickets.id, subject: supportTickets.subject, status: supportTickets.status, createdAt: supportTickets.createdAt, respondedAt: supportTickets.respondedAt })
        .from(supportTickets)
        .where(mine(supportTickets))
        .orderBy(desc(supportTickets.createdAt))
        .limit(10),
      getSystemSettings().catch(() => ({} as Record<string, string>)),
      db
        .select({
          createdAt: userAnalytics.createdAt,
          reason: sql<string>`COALESCE(JSON_UNQUOTE(JSON_EXTRACT(${userAnalytics.metadata}, '$.reason')), 'unknown')`,
        })
        .from(userAnalytics)
        .where(and(mine(userAnalytics), eq(userAnalytics.event, "recording_refused"), gte(userAnalytics.createdAt, weekAgo)))
        .orderBy(desc(userAnalytics.createdAt))
        .limit(50)
        .catch(() => [] as { createdAt: Date; reason: string }[]),
      hasAiConsent({ id: input.id, type: input.type }),
    ]);

    const recordingUsage = await getRecordingUsage(recordingOwner, now, settings);
    const recLimits = recordingLimits(settings, recordingOwner);
    const overrideLimit = parseSafeInt(settings[userLimitKey(recordingOwner)], -1);
    const recordingOverrideLimit = parseSafeInt(settings[userRecordingLimitKey(recordingOwner)], -1);
    const userPlan = asPlan(profile.plan ?? undefined);
    const effectiveTokenLimit =
      overrideLimit >= 0 ? overrideLimit : resolvePlanTokenLimit(settings, userPlan);
    const generalUsedThisMonth = await getMonthlyGeneralUsage({ id: input.id, type: input.type }, settings, now);

    const planRank: Record<"free" | "pro" | "ultra", number> = { free: 0, pro: 1, ultra: 2 };
    let activeStoreSubscription: {
      store: string;
      product: string;
      status: string;
      plan: "pro" | "ultra";
      expiresAt: Date;
    } | null = null;
    for (const purchase of purchases) {
      if (purchase.isTest || !(purchase.expiresAt instanceof Date)) continue;
      if (!grantsAccess(purchase.status as EntitlementState, purchase.expiresAt, now)) continue;
      const storePlan = entitlementForStoreProduct(purchase.product);
      if (!activeStoreSubscription || planRank[storePlan] > planRank[activeStoreSubscription.plan]) {
        activeStoreSubscription = {
          store: purchase.store,
          product: purchase.product,
          status: purchase.status,
          plan: storePlan,
          expiresAt: purchase.expiresAt,
        };
      }
    }

    const blockedReasons: { kind: string; label: string }[] = [];
    if (!aiConsentGranted) {
      blockedReasons.push({ kind: "ai_consent", label: "ما وافقش على قراءة الذكاء الاصطناعي لبياناته (الموافقة مقفولة)" });
    }
    if (settings.ai_off_parse === "true" || settings[`${userPlan}_ai_parse`] === "false" || recLimits.tokens === 0) {
      blockedReasons.push({
        kind: "feature_parse",
        label:
          settings.ai_off_parse === "true"
            ? "التسجيل الذكي مقفول على مستوى النظام دلوقتي"
            : "التسجيل الذكي مقفول على باقته دلوقتي",
      });
    }
    if (recLimits.daily > 0 && recordingUsage.daily >= recLimits.daily) {
      blockedReasons.push({ kind: "daily_recordings", label: `وصل لحد التسجيلات اليومية (${recordingUsage.daily} / ${recLimits.daily})` });
    }
    if (recLimits.monthly > 0 && recordingUsage.requests >= recLimits.monthly) {
      blockedReasons.push({ kind: "monthly_recordings", label: `وصل لحد التسجيلات الشهرية (${recordingUsage.requests} / ${recLimits.monthly})` });
    }
    if (recLimits.tokens > 0 && recordingUsage.chargedTokens + recordingUsage.reservedTokens >= recLimits.tokens) {
      blockedReasons.push({ kind: "recording_tokens", label: "خلص توكنز التسجيل الذكي الشهر ده" });
    }
    if (effectiveTokenLimit === 0 || (effectiveTokenLimit > 0 && generalUsedThisMonth >= effectiveTokenLimit)) {
      blockedReasons.push({ kind: "ai_tokens", label: "خلص رصيد توكنز الذكاء العام الشهر ده (الإيصالات والأهداف والتقارير)" });
    }
    const captureDevicesWithState = captures.map((device) => {
      const report =
        device.health && typeof device.health === "object"
          ? (device.health as { access?: unknown; listenerSeenAt?: unknown })
          : null;
      const listenerAt =
        typeof report?.listenerSeenAt === "string" ? Date.parse(report.listenerSeenAt) : Number.NaN;
      const asleep = Number.isFinite(listenerAt) && now.getTime() - listenerAt > DAY_MS;
      const lastBeat = device.lastHeartbeatAt ?? device.lastSeenAt;
      const silent =
        Boolean(device.silentNoticeAt) ||
        (device.platform === "android" && lastBeat instanceof Date && now.getTime() - lastBeat.getTime() > 2 * DAY_MS);
      const healthState =
        report?.access === false
          ? "permission_lost"
          : asleep
            ? "asleep"
            : silent
              ? "silent"
              : report?.access === true
                ? "ok"
                : "unknown";
      return { ...device, healthState };
    });
    const problemDevice = captureDevicesWithState.find(
      (d) => d.healthState === "permission_lost" || d.healthState === "asleep" || d.healthState === "silent",
    );
    if (problemDevice) {
      blockedReasons.push({
        kind: "capture_device_silent",
        label:
          problemDevice.healthState === "permission_lost"
            ? "صلاحية قراءة إشعارات البنك اتشالت من الموبايل"
            : problemDevice.healthState === "asleep"
              ? "خدمة قراءة إشعارات البنك نايمة على الموبايل"
              : "موبايل رسايل البنك ساكت ومش بيبعت تقارير",
      });
    }

    const refusalByReason: Record<string, number> = {};
    for (const r of recentRefusals) refusalByReason[r.reason] = (refusalByReason[r.reason] ?? 0) + 1;

    return {
      type: input.type,
      id: input.id,
      name: profile.name,
      contact: "phone" in profile ? profile.phone : profile.email,
      email: profile.email,
      plan: profile.plan,
      role: profile.role,
      createdAt: profile.createdAt,
      lastSignInAt: profile.lastSignInAt,
      currentStreak: profile.currentStreak,
      recordedTotal: Number(totals[0]?.count ?? 0),
      lastRecordedAt: totals[0]?.last ?? null,
      recordedThisMonth: monthCount,
      aiQuota: {
        used: generalUsedThisMonth,
        limit: effectiveTokenLimit,
        hasCustomLimit: overrideLimit >= 0,
        customLimit: overrideLimit >= 0 ? overrideLimit : null,
      },
      aiThisMonth: {
        calls: Number(aiMonth[0]?.calls ?? 0),
        input: Number(aiMonth[0]?.input ?? 0),
        output: Number(aiMonth[0]?.output ?? 0),
        usd: Number(aiMonth[0]?.usd ?? 0),
      },
      recordingThisMonth: {
        ...recordingUsage,
        limits: recLimits,
        hasCustomLimit: recordingOverrideLimit >= 0,
        customLimit: recordingOverrideLimit >= 0 ? recordingOverrideLimit : null,
      },
      activeStoreSubscription,
      blockedReasons,
      recordingRefusals: {
        total: recentRefusals.length,
        byReason: refusalByReason,
        lastAt: recentRefusals[0]?.createdAt ?? null,
        lastReason: recentRefusals[0]?.reason ?? null,
      },
      recent,
      aiCalls,
      devices: devices.map((device) => ({ ...device, ...readClient(device.userAgent) })),
      captureDevices: captureDevicesWithState,
      purchases,
      manualSubscriptions,
      tickets,
    };
  }),
  // Every AI call, newest first, with who asked, what for, which model answered, the tokens each way and the cost;
  // and the totals of the chosen period by what was asked and by model.
  aiCalls: adminProcedure
    .input(
      z.object({
        days: z.number().int().min(1).max(90).default(1),
        channel: z.string().max(40).optional(),
        provider: z.string().max(60).optional(),
        /** One model id, exactly as the ledger records it. */
        model: z.string().trim().max(200).optional(),
        /** One person's calls only (from their page). */
        person: personRef.optional(),
        failedOnly: z.boolean().default(false),
        page: z.number().int().min(1).default(1),
      }),
    )
    .query(async ({ input }) => {
      const since = new Date(startOfBusinessDay().getTime() - (input.days - 1) * DAY_MS);
      const where = and(
        gte(aiTokenLedgers.createdAt, since),
        input.channel ? eq(aiTokenLedgers.channel, input.channel) : undefined,
        input.provider ? eq(aiTokenLedgers.providerSlug, input.provider) : undefined,
        input.model ? eq(aiTokenLedgers.modelId, input.model) : undefined,
        input.person ? and(eq(aiTokenLedgers.userId, input.person.id), eq(aiTokenLedgers.userType, input.person.type)) : undefined,
        input.failedOnly ? aiCallFailed : undefined,
      );
      const pageSize = 50;
      const [rows, byChannel, byModel] = await Promise.all([
        db
          .select({
            id: aiTokenLedgers.id,
            createdAt: aiTokenLedgers.createdAt,
            userId: aiTokenLedgers.userId,
            userType: aiTokenLedgers.userType,
            channel: aiTokenLedgers.channel,
            provider: aiTokenLedgers.providerSlug,
            model: aiTokenLedgers.modelId,
            input: aiTokenLedgers.promptTokens,
            output: aiTokenLedgers.completionTokens,
            cached: aiTokenLedgers.cachedTokens,
            reasoning: aiTokenLedgers.reasoningTokens,
            systemPrompt: aiTokenLedgers.systemPromptTokens,
            memory: aiTokenLedgers.memoryRagTokens,
            history: aiTokenLedgers.historyTokens,
            userInput: aiTokenLedgers.userInputTokens,
            tools: aiTokenLedgers.toolSchemaTokens,
            usd: aiTokenLedgers.costUsd,
            egp: aiTokenLedgers.costEgp,
            latencyMs: aiTokenLedgers.latencyMs,
            httpStatus: aiTokenLedgers.httpStatus,
            finishReason: aiTokenLedgers.finishReason,
            outcome: aiTokenLedgers.outcome,
            priced: sql<number>`CASE WHEN JSON_UNQUOTE(JSON_EXTRACT(${aiTokenLedgers.metadata}, '$.priced')) = 'false' THEN 0 ELSE 1 END`,
            classificationLogId: aiTokenLedgers.classificationLogId,
          })
          .from(aiTokenLedgers)
          .where(where)
          .orderBy(desc(aiTokenLedgers.createdAt))
          .limit(pageSize + 1)
          .offset((input.page - 1) * pageSize),
        db
          .select({
            channel: aiTokenLedgers.channel,
            calls: count(),
            usd: sql<number>`COALESCE(SUM(${aiTokenLedgers.costUsd}), 0)`,
            input: sql<number>`COALESCE(SUM(${aiTokenLedgers.promptTokens}), 0)`,
            output: sql<number>`COALESCE(SUM(${aiTokenLedgers.completionTokens}), 0)`,
            failed: aiCallFailedCase,
          })
          .from(aiTokenLedgers)
          .where(where)
          .groupBy(aiTokenLedgers.channel),
        db
          .select({
            provider: aiTokenLedgers.providerSlug,
            model: aiTokenLedgers.modelId,
            calls: count(),
            usd: sql<number>`COALESCE(SUM(${aiTokenLedgers.costUsd}), 0)`,
            avgLatencyMs: sql<number>`COALESCE(AVG(${aiTokenLedgers.latencyMs}), 0)`,
            failed: aiCallFailedCase,
          })
          .from(aiTokenLedgers)
          .where(where)
          .groupBy(aiTokenLedgers.providerSlug, aiTokenLedgers.modelId),
      ]);
      const names = await namesOf(rows.slice(0, pageSize));
      const number = (value: unknown) => Number(value ?? 0);
      return {
        rows: rows.slice(0, pageSize).map((row) => ({
          ...row,
          usd: number(row.usd),
          egp: number(row.egp),
          priced: Number(row.priced) !== 0,
          who: names.get(`${row.userType}:${row.userId}`) ?? null,
        })),
        hasMore: rows.length > pageSize,
        byChannel: byChannel.map((row) => ({
          ...row,
          usd: number(row.usd),
          input: number(row.input),
          output: number(row.output),
          failed: number(row.failed),
        })),
        byModel: byModel
          .map((row) => ({ ...row, usd: number(row.usd), avgLatencyMs: Math.round(number(row.avgLatencyMs)), failed: number(row.failed) }))
          .sort((a, b) => b.usd - a.usd),
      };
    }),

  // Aggregate understanding decisions without returning sentences, amounts, or people.
  understandingQuality: adminProcedure
    .input(z.object({ days: z.number().int().min(1).max(90).default(7) }))
    .query(async ({ input }) => {
      const version = classificationLogs.classificationVersion;
      const trace = classificationLogs.reasoningTraceLight;
      const model = sql<string | null>`NULLIF(JSON_UNQUOTE(JSON_EXTRACT(${trace}, '$.route.model')), 'null')`;
      const decision = classificationLogs.decision;
      const ledgerLink = sql`${expenses.classificationLogId} = ${classificationLogs.id}
        AND ${expenses.userId} = ${classificationLogs.userId}
        AND ${expenses.userType} = ${classificationLogs.userType}`;
      const correction = classificationLogs.correction;
      const correctedLink = sql`${ledgerLink} AND (
        JSON_UNQUOTE(JSON_EXTRACT(${correction}, '$.on')) = 'review'
        OR ${expenses.id} = CAST(JSON_UNQUOTE(JSON_EXTRACT(${correction}, '$.expenseId')) AS UNSIGNED)
      )`;
      const rows = await db.select({
        version,
        model,
        total: count(),
        autoSave: sql<number>`SUM(CASE WHEN ${decision} = 'auto_save' THEN 1 ELSE 0 END)`,
        review: sql<number>`SUM(CASE WHEN ${decision} = 'review' THEN 1 ELSE 0 END)`,
        clarify: sql<number>`SUM(CASE WHEN ${decision} = 'clarify' THEN 1 ELSE 0 END)`,
        linked: sql<number>`SUM(CASE WHEN EXISTS (SELECT 1 FROM ${expenses} WHERE ${ledgerLink}) THEN 1 ELSE 0 END)`,
        corrected: sql<number>`SUM(CASE WHEN ${classificationLogs.wasCorrected} = true
          AND EXISTS (SELECT 1 FROM ${expenses} WHERE ${correctedLink}) THEN 1 ELSE 0 END)`,
        changed: sql<number>`COALESCE(SUM(${changedAfterAutoSave}), 0)`,
      }).from(classificationLogs)
        .where(and(
          classificationWindow(input.days),
          sql`${version} REGEXP '^u[0-9]+-p[0-9]+-t[0-9]+([.][0-9]+)*$'`,
          sql`COALESCE(JSON_UNQUOTE(JSON_EXTRACT(${trace}, '$.clarificationSuppressed')), 'false') <> 'true'`,
        ))
        .groupBy(version, model)
        .orderBy(desc(count()), version, model);

      const groups = rows.map((row) => ({
        version: row.version,
        model: row.model,
        total: Number(row.total),
        autoSave: Number(row.autoSave),
        review: Number(row.review),
        clarify: Number(row.clarify),
        linked: Number(row.linked),
        corrected: Number(row.corrected),
        changed: Number(row.changed),
      }));
      return {
        groups,
        totals: groups.reduce((totals, row) => ({
          total: totals.total + row.total,
          autoSave: totals.autoSave + row.autoSave,
          review: totals.review + row.review,
          clarify: totals.clarify + row.clarify,
          linked: totals.linked + row.linked,
          corrected: totals.corrected + row.corrected,
          changed: totals.changed + row.changed,
        }), { total: 0, autoSave: 0, review: 0, clarify: 0, linked: 0, corrected: 0, changed: 0 }),
      };
    }),

  // The sentences people recorded and how each was read: the items, whether a rule or the model decided, the
  // confidence, what matched, and whether the person corrected it afterwards.
  classifications: adminProcedure
    .input(
      z.object({
        days: z.number().int().min(1).max(90).default(7),
        by: z.enum(["all", "rules", "model", "corrected", "unsure"]).default("all"),
        page: z.number().int().min(1).default(1),
        /** One person's sentences only (from their page). */
        person: personRef.optional(),
        channel: z.enum(["text", "voice"]).optional(),
        /** Part of the model id that read it. */
        model: z.string().trim().min(2).max(120).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      await logAdminAction(ctx, {
        action: "VIEW_CLASSIFICATIONS",
        targetType: "classifications",
        targetId: input.person ? `${input.person.type}:${input.person.id}` : "all",
        details: {
          days: input.days,
          by: input.by,
          page: input.page,
          ...(input.person ? { person: input.person } : {}),
        },
      });
      const filter =
        input.by === "rules"
          ? eq(classificationLogs.parsedBy, "rule_engine")
          : input.by === "model"
            ? inArray(classificationLogs.parsedBy, ["ai", "hybrid"])
            : input.by === "corrected"
              ? eq(classificationLogs.wasCorrected, true)
              : input.by === "unsure"
                ? inArray(classificationLogs.decision, ["review", "clarify"])
                : undefined;
      const pageSize = 30;
      const rows = await db
        .select({
          id: classificationLogs.id,
          createdAt: classificationLogs.createdAt,
          userId: classificationLogs.userId,
          userType: classificationLogs.userType,
          text: classificationLogs.originalText,
          parsedBy: classificationLogs.parsedBy,
          confidence: classificationLogs.confidence,
          decision: classificationLogs.decision,
          channel: classificationLogs.inputChannel,
          model: classificationLogs.modelUsed,
          tokens: classificationLogs.tokensUsed,
          timeMs: classificationLogs.processingTimeMs,
          corrected: classificationLogs.wasCorrected,
          correction: classificationLogs.correction,
          items: classificationLogs.finalResult,
          trace: classificationLogs.reasoningTraceLight,
        })
        .from(classificationLogs)
        .where(and(
          classificationWindow(input.days),
          filter,
          input.person ? and(eq(classificationLogs.userId, input.person.id), eq(classificationLogs.userType, input.person.type)) : undefined,
          input.channel ? eq(classificationLogs.inputChannel, input.channel) : undefined,
          input.model ? like(classificationLogs.modelUsed, `%${input.model.replace(/[%_\\]/g, "")}%`) : undefined,
        ))
        .orderBy(desc(classificationLogs.createdAt))
        .limit(pageSize + 1)
        .offset((input.page - 1) * pageSize);
      const shown = rows.slice(0, pageSize);
      const [names, usage] = await Promise.all([namesOf(shown), Promise.all(shown.map((row) => readingUsage(row.trace, row.tokens)))]);
      return {
        rows: shown.map((row, index) => ({
          ...row,
          // The raw trace stays on the server: the console gets what `readingUsage` read from it.
          trace: undefined,
          who: names.get(`${row.userType}:${row.userId}`) ?? null,
          items: readItems(row.items),
          usage: usage[index],
        })),
        hasMore: rows.length > pageSize,
      };
    }),

  /**
   * What one person's AI work took this Cairo month, by what it was for and the model that did it: calls, input,
   * output, cached and thinking tokens, and the cost the ledger recorded.
   */
  personUsage: adminProcedure.input(personRef).query(async ({ ctx, input }) => {
    await logAdminAction(ctx, {
      action: "VIEW_PERSON_USAGE",
      targetType: "user",
      targetId: `${input.type}:${input.id}`,
      details: { userType: input.type, userId: input.id },
    });
    const period = businessDateKey().slice(0, 7);
    const rows = await db
      .select({
        channel: aiTokenLedgers.channel,
        model: aiTokenLedgers.modelId,
        calls: sql<number>`COUNT(*)`,
        failed: aiCallFailedCase,
        input: sql<number>`COALESCE(SUM(${aiTokenLedgers.promptTokens}), 0)`,
        output: sql<number>`COALESCE(SUM(${aiTokenLedgers.completionTokens}), 0)`,
        cached: sql<number>`COALESCE(SUM(${aiTokenLedgers.cachedTokens}), 0)`,
        thinking: sql<number>`COALESCE(SUM(${aiTokenLedgers.reasoningTokens}), 0)`,
        usd: sql<string>`COALESCE(SUM(${aiTokenLedgers.costUsd}), 0)`,
      })
      .from(aiTokenLedgers)
      .where(and(eq(aiTokenLedgers.userId, input.id), eq(aiTokenLedgers.userType, input.type), eq(aiTokenLedgers.billingPeriod, period)))
      .groupBy(aiTokenLedgers.channel, aiTokenLedgers.modelId);
    return {
      period,
      rows: rows
        .map((row) => ({
          channel: row.channel, model: row.model, calls: Number(row.calls) || 0, failed: Number(row.failed) || 0,
          input: Number(row.input) || 0, output: Number(row.output) || 0, cached: Number(row.cached) || 0,
          thinking: Number(row.thinking) || 0, usd: Number(row.usd) || 0,
        }))
        .sort((a, b) => b.usd - a.usd || b.calls - a.calls),
    };
  }),
  // The growth page: daily activity and sign-ups, how many new people recorded within a day, weekly cohorts, how
  // people record, which platforms and versions they use, and store subscriptions. Days are Cairo days.
  growth: adminProcedure
    .input(z.object({ days: z.number().int().min(7).max(60).default(30) }))
    .query(({ input }) => {
      const todayStart = startOfBusinessDay();
      return withCache(`admin:growth:${businessDateKey(todayStart)}:${input.days}`, 300, async () => {
      // One boundary per day, oldest first, from Cairo's own midnights (a DST change makes a day 23 or 25 hours).
      const starts: Date[] = [];
      for (let back = input.days - 1; back >= 0; back--) {
        starts.push(startOfBusinessDay(new Date(todayStart.getTime() - back * DAY_MS + 12 * 60 * 60 * 1000)));
      }
      const ends = [...starts.slice(1), new Date(todayStart.getTime() + DAY_MS + 12 * 60 * 60 * 1000)].map((value, index) =>
        index === starts.length - 1 ? startOfBusinessDay(value) : value,
      );
      const from = starts[0];

      const dayKeys = starts.map((start) => businessDateKey(start));
      const fromDay = dayKeys[0];
      const toRecord = (values: unknown[]) => Object.fromEntries(values.map((value, index) => [`d${index}`, value])) as Record<string, ReturnType<typeof sql<number>>>;

      const [recorders] = await db
        .select(
          toRecord(
            dayKeys.map(
              (dayKey) =>
                sql<number>`COUNT(DISTINCT CASE WHEN ${recordingActivityDaily.day} = ${dayKey} THEN CONCAT(${recordingActivityDaily.userType}, ':', ${recordingActivityDaily.userId}) END)`,
            ),
          ),
        )
        .from(recordingActivityDaily)
        .where(gte(recordingActivityDaily.day, fromDay));
      const signupsPerDay = async (table: typeof users | typeof localUsers) => {
        const [row] = await db
          .select(toRecord(starts.map((start, index) => sql<number>`COALESCE(SUM(CASE WHEN ${table.createdAt} >= ${start} AND ${table.createdAt} < ${ends[index]} THEN 1 ELSE 0 END), 0)`)))
          .from(table)
          .where(gte(table.createdAt, from));
        return row;
      };
      const [googleSignups, phoneSignups] = await Promise.all([signupsPerDay(users), signupsPerDay(localUsers)]);

      // Who recorded on the day they signed up or the day after (Cairo recording days), and weekly cohorts
      // (both computed from one pass over newcomers since `min(from, cohortStart)` and chunked `recording_activity_daily` lookups).
      const todayDay = businessDateKey(todayStart);
      const cohortStart = startOfBusinessDay(new Date(todayStart.getTime() + DAY_MS / 2 - 6 * 7 * DAY_MS));
      const earliest = from.getTime() < cohortStart.getTime() ? from : cohortStart;
      const earliestDay = businessDateKey(earliest);
      const fetchNewcomers = async (table: typeof users | typeof localUsers, userType: "oauth" | "local") =>
        (await db.select({ id: table.id, createdAt: table.createdAt }).from(table).where(gte(table.createdAt, earliest))).map((row) => ({
          id: row.id,
          userType,
          createdAt: row.createdAt,
        }));
      const allNewcomers = [...(await fetchNewcomers(users, "oauth")), ...(await fetchNewcomers(localUsers, "local"))];
      const activeDaysByUser = new Map<string, string[]>();
      const CHUNK = 1000;
      for (const userType of ["oauth", "local"] as const) {
        const ids = allNewcomers.filter((r) => r.userType === userType).map((r) => r.id);
        for (let i = 0; i < ids.length; i += CHUNK) {
          const slice = ids.slice(i, i + CHUNK);
          const rows = await db
            .select({ userId: recordingActivityDaily.userId, day: recordingActivityDaily.day })
            .from(recordingActivityDaily)
            .where(and(eq(recordingActivityDaily.userType, userType), inArray(recordingActivityDaily.userId, slice), gte(recordingActivityDaily.day, earliestDay)));
          for (const row of rows) {
            const key = `${userType}:${row.userId}`;
            const list = activeDaysByUser.get(key);
            if (list) list.push(row.day);
            else activeDaysByUser.set(key, [row.day]);
          }
        }
      }
      const fromMs = from.getTime();
      const newcomers = allNewcomers
        .filter((row) => new Date(row.createdAt).getTime() >= fromMs)
        .map((row) => {
          const createdMs = new Date(row.createdAt).getTime();
          const startKey = businessDateKey(new Date(createdMs));
          // Anchor to Cairo start-of-day + 36h so a 25-hour DST fall-back day never shrinks the 2-Cairo-day window.
          const endKey = businessDateKey(new Date(startOfBusinessDay(new Date(createdMs)).getTime() + 36 * 3_600_000));
          const days = activeDaysByUser.get(`${row.userType}:${row.id}`) ?? [];
          const activated = days.some((day) => day >= startKey && day <= endKey) ? 1 : 0;
          return { createdAt: row.createdAt, activated };
        });

      const daily = starts.map((start, index) => {
        const key = `d${index}`;
        const signups = Number(googleSignups?.[key] ?? 0) + Number(phoneSignups?.[key] ?? 0);
        const inDay = newcomers.filter((row) => {
          const at = new Date(row.createdAt).getTime();
          return at >= start.getTime() && at < ends[index].getTime();
        });
        return {
          day: start.toISOString(),
          recorders: Number(recorders?.[key] ?? 0),
          signups,
          activated: inDay.filter((row) => Number(row.activated) === 1).length,
        };
      });

      // Weekly cohorts: of the people who signed up in a week, the share who recorded in each later Cairo week.
      const cohortStartMs = cohortStart.getTime();
      const cohortUsers = allNewcomers.filter((row) => new Date(row.createdAt).getTime() >= cohortStartMs);
      const cohorts = computeCairoCohorts(cohortUsers, activeDaysByUser, cohortStart, todayDay);

      const [sourcesRaw, platforms, versions, subscriptions] = await Promise.all([
        db.execute(adminGrowthSourcesQuery(fromDay)),
        db
          .select({
            platform: sql<string>`JSON_UNQUOTE(JSON_EXTRACT(${userAnalytics.metadata}, '$.platform'))`,
            people: sql<number>`COUNT(DISTINCT ${userAnalytics.userType}, ${userAnalytics.userId})`,
          })
          .from(userAnalytics)
          .where(and(eq(userAnalytics.event, "app_seen"), gte(userAnalytics.createdAt, new Date(todayStart.getTime() - 6 * DAY_MS))))
          .groupBy(sql`1`),
        db
          .select({
            platform: sql<string>`JSON_UNQUOTE(JSON_EXTRACT(${userAnalytics.metadata}, '$.platform'))`,
            version: sql<string>`JSON_UNQUOTE(JSON_EXTRACT(${userAnalytics.metadata}, '$.version'))`,
            people: sql<number>`COUNT(DISTINCT ${userAnalytics.userType}, ${userAnalytics.userId})`,
          })
          .from(userAnalytics)
          .where(and(eq(userAnalytics.event, "app_seen"), gte(userAnalytics.createdAt, new Date(todayStart.getTime() - 6 * DAY_MS))))
          .groupBy(sql`1`, sql`2`),
        db
          .select({ store: storePurchases.store, status: storePurchases.status, count: count() })
          .from(storePurchases)
          .where(eq(storePurchases.isTest, false))
          .groupBy(storePurchases.store, storePurchases.status),
      ]);

      const rowsOf = (result: unknown) => ((Array.isArray(result) ? result[0] : result) ?? []) as Record<string, unknown>[];

      return {
        daily,
        cohorts,
        sources: rowsOf(sourcesRaw).map((row) => ({ source: String(row.source ?? "manual"), count: Number(row.count ?? 0) })),
        platforms: platforms.map((row) => ({ platform: row.platform ?? "unknown", people: Number(row.people) })),
        versions: versions
          .filter((row) => row.platform === "android" || row.platform === "ios")
          .map((row) => ({ platform: row.platform, version: row.version && row.version !== "null" ? row.version : "قديم", people: Number(row.people) })),
        subscriptions: subscriptions.map((row) => ({ store: row.store, status: row.status, count: Number(row.count) })),
      };
      });
    }),
  // Money: store subscriptions now and this month, a monthly revenue estimate from the published prices, and the
  // latest subscriptions with who holds them.
  /** The background jobs: what should run, when each last ran, and what failed in the last day. */
  jobs: adminProcedure.query(() => loadJobOverview()),

  /** The day's AI ceilings beside what the active accounts would need of them. Kept ten minutes: it reads a week of calls. */
  aiCeilings: adminProcedure.query(async () => {
    const settings = await getSystemSettings();
    return withCache(`admin:ai-ceilings:${settings.ai_daily_cost_cap_usd}:${settings.capture_ai_daily_cost_cap_usd}`, 600, () => loadAiCeilingNeeds(settings));
  }),

  /**
   * Every setting the server knows (the registry), with its default, so the console can edit any of them. A secret's
   * default is never sent, only whether there is one.
   */
  /**
   * What one smart recording costs in tokens, so the plans page can say how many recordings each plan's monthly tokens
   * allow: the least one reading reserves before the provider answers (with the saved prompt detail and each plan's
   * reply cap), and what finished recordings were really charged in the last 30 days.
   */
  recordingReach: adminProcedure.query(async () => {
    const settings = await getSystemSettings().catch(() => ({} as Record<string, string>));
    const measured = await averageRecordingTokens(new Date(Date.now() - 30 * 86_400_000));
    const plans = ["free", "pro", "ultra"] as const;
    return {
      promptDetail: settings.understanding_prompt_detail === "compact" ? "compact" as const : "full" as const,
      reserve: Object.fromEntries(plans.map((plan) =>
        [plan, ordinaryReadingReserve(settings, recordingOutputCap(settings, plan))])) as Record<(typeof plans)[number], number>,
      // The limits the server applies to a person with no limit of their own, the code's fallbacks included.
      limits: Object.fromEntries(plans.map((plan) =>
        [plan, recordingLimits(settings, { id: 0, type: "local", plan })])) as Record<(typeof plans)[number], ReturnType<typeof recordingLimits>>,
      measured,
    };
  }),

  /**
   * Whether the reader's instructions are being billed at each provider's cached rate: per model, the recording calls
   * of the last 24 hours, their input tokens and how many of those were served from a cache, and for a model whose
   * cache is paid by the hour (Gemini) the recordings an hour from which it costs less than its storage.
   */
  promptCache: adminProcedure.query(async () => {
    const models = await cachedInputShareSince("parse", new Date(Date.now() - 86_400_000));
    return models.slice(0, 5).map((row) => ({ ...row, breakEvenPerHour: promptCacheBreakEvenPerHour(row.model) }));
  }),

  /** The providers a recording may go to, what each takes a minute as the admin wrote it, and the last minute's use. */
  readingPace: adminProcedure.query(async () => {
    const settings = await getSystemSettings();
    return paceOf(await resolveUnderstandingRoutes("free", settings), settings);
  }),

  settingsCatalog: adminProcedure.query(() =>
    SETTINGS.map((def) => {
      const value = typeof def.default === "function" ? def.default() : def.default;
      return { key: def.key, secret: Boolean(def.secret), default: def.secret ? "" : value, hasDefault: Boolean(value) };
    }),
  ),

  /**
   * The support team (admins and moderators) and who holds each ticket. Before migration 0049 there are no
   * assignments to read, and the page says so instead of failing.
   */
  supportTeam: moderatorProcedure.query(async () => {
    const [google, phone] = await Promise.all([
      db.select({ id: users.id, name: users.name, role: users.role }).from(users).where(inArray(users.role, ["admin", "moderator"])),
      db.select({ id: localUsers.id, name: localUsers.name, role: localUsers.role }).from(localUsers).where(inArray(localUsers.role, ["admin", "moderator"])),
    ]);
    const staff = [
      ...google.map((row) => ({ ...row, type: "oauth" as const })),
      ...phone.map((row) => ({ ...row, type: "local" as const })),
    ];
    try {
      const assignments = await db.select().from(supportAssignments).orderBy(desc(supportAssignments.assignedAt)).limit(1000);
      return { staff, assignments, ready: true };
    } catch {
      return { staff, assignments: [], ready: false };
    }
  }),

  /** The signed-in admin's alerts (late jobs, failing checks, stopped banks), newest first. */
  alerts: adminProcedure.query(({ ctx }) => listAdminAlerts(ctx.user)),
  markAlertsRead: adminProcedure.mutation(async ({ ctx }) => {
    await markAdminAlertsRead(ctx.user);
    return { ok: true };
  }),

  /** Whether this server is ready: its database, migrations, cache, jobs and every outside service it depends on. */
  status: adminProcedure.query(() => loadServerStatus()),

  money: adminProcedure.query(async () => {
    const now = new Date();
    const monthStart = businessMonthRange().start;
    const [byStatus, active, newThisMonth, endedThisMonth, latest, activeManualGrants, manualGrants, recentEvents] =
      await Promise.all([
        db
          .select({
            store: storePurchases.store,
            product: storePurchases.storeProductId,
            status: storePurchases.status,
            count: count(),
          })
          .from(storePurchases)
          .where(
            and(
              eq(storePurchases.isTest, false),
              or(
                eq(storePurchases.status, "in_grace_period"),
                gt(storePurchases.expiresAt, now),
                inArray(storePurchases.status, ["expired", "revoked", "refunded", "on_hold", "paused", "pending"]),
              ),
            ),
          )
          .groupBy(storePurchases.store, storePurchases.storeProductId, storePurchases.status),
        db
          .select({ store: storePurchases.store, product: storePurchases.storeProductId, count: count() })
          .from(storePurchases)
          .where(payingStorePurchases(now))
          .groupBy(storePurchases.store, storePurchases.storeProductId),
        countOrNull(() => db.select({ count: count() }).from(storePurchases).where(and(eq(storePurchases.isTest, false), gte(storePurchases.createdAt, monthStart)))),
        countOrNull(() =>
          db
            .select({ count: count() })
            .from(storePurchases)
            .where(and(eq(storePurchases.isTest, false), inArray(storePurchases.status, ["expired", "revoked", "refunded"]), gte(storePurchases.updatedAt, monthStart))),
        ),
        db
          .select({
            id: storePurchases.id,
            userId: storePurchases.userId,
            userType: storePurchases.userType,
            store: storePurchases.store,
            product: storePurchases.storeProductId,
            status: storePurchases.status,
            expiresAt: storePurchases.expiresAt,
            createdAt: storePurchases.createdAt,
          })
          .from(storePurchases)
          .where(eq(storePurchases.isTest, false))
          .orderBy(desc(storePurchases.createdAt))
          .limit(40),
        countOrNull(() =>
          db
            .select({ count: count() })
            .from(proSubscriptions)
            .where(and(inArray(proSubscriptions.status, ["active", "cancelled"]), gt(proSubscriptions.endDate, now))),
        ),
        db
          .select({
            id: proSubscriptions.id,
            userId: proSubscriptions.userId,
            userType: proSubscriptions.userType,
            plan: proSubscriptions.plan,
            status: proSubscriptions.status,
            paymentMethod: proSubscriptions.paymentMethod,
            endDate: proSubscriptions.endDate,
            createdAt: proSubscriptions.createdAt,
          })
          .from(proSubscriptions)
          .orderBy(desc(proSubscriptions.createdAt))
          .limit(20),
        db
          .select({
            id: storeEvents.id,
            store: storeEvents.store,
            eventType: storeEvents.eventType,
            eventTime: storeEvents.eventTime,
          })
          .from(storeEvents)
          .orderBy(desc(storeEvents.eventTime))
          .limit(20)
          .catch(() => []),
      ]);
    // A month's worth of each active subscription at the published price, in pounds. The stores keep their cut, so
    // this is what people pay, not what reaches the bank.
    const names = await namesOf([...latest, ...manualGrants]);
    return {
      gateways: {
        googlePlayConfigured: isGooglePlayConfigured(),
        appStoreConfigured: isAppStoreConfigured(),
      },
      activeByStore: ["google_play", "app_store"].map((store) => ({
        store,
        count: active.filter((row) => row.store === store).reduce((sum, row) => sum + Number(row.count), 0),
      })),
      activeManualGrants: activeManualGrants ?? 0,
      monthlyRevenueEstimate: Math.round(
        active.reduce((sum, row) => sum + monthlyPoundsOf(row.product) * Number(row.count), 0),
      ),
      byStatus: byStatus.map((row) => ({ ...row, count: Number(row.count) })),
      newThisMonth,
      endedThisMonth,
      latest: latest.map((row) => ({ ...row, who: names.get(`${row.userType}:${row.userId}`) ?? null })),
      manualGrants: manualGrants.map((row) => ({ ...row, who: names.get(`${row.userType}:${row.userId}`) ?? null })),
      recentEvents,
    };
  }),

  /**
   * Monthly unit economics across all available Cairo months (up to 24): AI cost from `ai_cost_monthly` plus unrolled
   * `ai_token_ledgers` rows (zero double-counting), split by kind, beside estimated store revenue, billable WhatsApp
   * messages, active recorders and AI cost per active person.
   */
  monthlyEconomics: adminProcedure
    .input(z.object({ limit: z.number().int().min(1).max(24).default(12) }).optional())
    .query(async ({ input }) => {
      const limit = input?.limit ?? 12;
      const now = new Date();
      const currentPeriod = businessDateKey(now).slice(0, 7);
      const oldestPeriod = shiftMonthKey(currentPeriod, -(limit - 1));
      const startDay = `${oldestPeriod}-01`;
      const startInstant = new Date(startOfBusinessDay(new Date(`${startDay}T12:00:00Z`)).getTime() - DAY_MS);

      const [rolledAi, liveAi, activeByMonth] = await Promise.all([
        db
          .select({
            period: aiCostMonthly.billingPeriod,
            channel: aiCostMonthly.channel,
            usd: sql<string>`COALESCE(SUM(${aiCostMonthly.costUsd}), 0)`,
            egp: sql<string>`COALESCE(SUM(${aiCostMonthly.costEgp}), 0)`,
            calls: sql<number>`COALESCE(SUM(${aiCostMonthly.callCount}), 0)`,
          })
          .from(aiCostMonthly)
          .where(gte(aiCostMonthly.billingPeriod, oldestPeriod))
          .groupBy(aiCostMonthly.billingPeriod, aiCostMonthly.channel),
        db
          .select({
            period: aiTokenLedgers.billingPeriod,
            channel: aiTokenLedgers.channel,
            usd: sql<string>`COALESCE(SUM(${aiTokenLedgers.costUsd}), 0)`,
            egp: sql<string>`COALESCE(SUM(${aiTokenLedgers.costEgp}), 0)`,
            calls: count(),
          })
          .from(aiTokenLedgers)
          .where(and(
            gte(aiTokenLedgers.createdAt, startInstant),
            gte(aiTokenLedgers.billingPeriod, oldestPeriod),
            sql`(${aiTokenLedgers.metadata} IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(${aiTokenLedgers.metadata}, '$.rolled_up')) IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(${aiTokenLedgers.metadata}, '$.rolled_up')) <> 'true')`,
          ))
          .groupBy(aiTokenLedgers.billingPeriod, aiTokenLedgers.channel),
        db
          .select({
            period: sql<string>`SUBSTRING(${expenseDailyRollups.day}, 1, 7)`,
            people: distinctRecordersOf(expenseDailyRollups),
          })
          .from(expenseDailyRollups)
          .where(and(gte(expenseDailyRollups.day, startDay), gt(expenseDailyRollups.txnCount, 0)))
          .groupBy(sql`SUBSTRING(${expenseDailyRollups.day}, 1, 7)`),
      ]);

      type MonthAcc = {
        period: string;
        aiTotalUsd: number;
        aiTotalEgp: number;
        aiCalls: number;
        recordingUsd: number;
        captureUsd: number;
        voiceUsd: number;
        otherUsd: number;
        activePeople: number;
      };
      const map = new Map<string, MonthAcc>();
      const ensure = (period: string): MonthAcc => {
        let entry = map.get(period);
        if (!entry) {
          entry = { period, aiTotalUsd: 0, aiTotalEgp: 0, aiCalls: 0, recordingUsd: 0, captureUsd: 0, voiceUsd: 0, otherUsd: 0, activePeople: 0 };
          map.set(period, entry);
        }
        return entry;
      };
      ensure(currentPeriod);

      for (const row of [...rolledAi, ...liveAi]) {
        if (!row.period) continue;
        const acc = ensure(row.period);
        const usd = Number(row.usd) || 0;
        const egp = Number(row.egp) || 0;
        const calls = Number(row.calls) || 0;
        acc.aiTotalUsd += usd;
        acc.aiTotalEgp += egp;
        acc.aiCalls += calls;
        const bucket = aiChannelBucket(row.channel ?? "");
        if (bucket === "recording") acc.recordingUsd += usd;
        else if (bucket === "capture") acc.captureUsd += usd;
        else if (bucket === "voice") acc.voiceUsd += usd;
        else acc.otherUsd += usd;
      }
      for (const row of activeByMonth) {
        if (!row.period) continue;
        ensure(row.period).activePeople = Number(row.people) || 0;
      }

      const periods = [...map.keys()].sort((a, b) => b.localeCompare(a)).slice(0, limit);
      const ranges = periods.map((period) => {
        const [year, month] = period.split("-").map(Number);
        // Mid-month UTC instant unambiguously sits inside that Cairo month.
        const range = businessMonthRange(new Date(Date.UTC(year, month - 1, 15, 12, 0, 0)));
        return { period, start: range.start, endExclusive: range.endExclusive };
      });

      const oldestStart = ranges.at(-1)?.start ?? businessMonthRange(now).start;
      const [waCounts, purchases, activeNow] = await Promise.all([
        ranges.length
          ? db
              .select(
                Object.fromEntries(
                  ranges.map((r, i) => [
                    `m${i}`,
                    sql<number>`COALESCE(SUM(CASE WHEN ${whatsappMessages.sentAt} >= ${r.start} AND ${whatsappMessages.sentAt} < ${r.endExclusive} THEN 1 ELSE 0 END), 0)`,
                  ]),
                ) as Record<string, ReturnType<typeof sql<number>>>,
              )
              .from(whatsappMessages)
              .where(and(eq(whatsappMessages.billable, true), gte(whatsappMessages.sentAt, oldestStart)))
              .then((rows) => rows[0] ?? {})
          : Promise.resolve({} as Record<string, unknown>),
        db
          .select({
            product: storePurchases.storeProductId,
            status: storePurchases.status,
            createdAt: storePurchases.createdAt,
            expiresAt: storePurchases.expiresAt,
          })
          .from(storePurchases)
          .where(and(
            gte(storePurchases.expiresAt, oldestStart),
            sql`${storePurchases.status} NOT IN ('refunded', 'revoked', 'pending')`,
          )),
        db
          .select({ product: storePurchases.storeProductId, count: count() })
          .from(storePurchases)
          .where(payingStorePurchases(now))
          .groupBy(storePurchases.storeProductId),
      ]);

      const currentRevenue = Math.round(activeNow.reduce((sum, row) => sum + monthlyPoundsOf(row.product) * Number(row.count), 0));

      return {
        months: ranges.map((r, index) => {
          const acc = map.get(r.period)!;
          const revenueEgp =
            r.period === currentPeriod
              ? currentRevenue
              : Math.round(
                  purchases
                    .filter((p) => p.createdAt < r.endExclusive && p.expiresAt !== null && p.expiresAt > r.start)
                    .reduce((sum, p) => sum + monthlyPoundsOf(p.product), 0),
                );
          const aiTotalUsd = Number(acc.aiTotalUsd.toFixed(6));
          const aiTotalEgp = Number(acc.aiTotalEgp.toFixed(2));
          return {
            period: r.period,
            revenueEgp,
            aiTotalUsd,
            aiTotalEgp,
            aiCalls: acc.aiCalls,
            aiByKind: {
              recordingUsd: Number(acc.recordingUsd.toFixed(6)),
              captureUsd: Number(acc.captureUsd.toFixed(6)),
              voiceUsd: Number(acc.voiceUsd.toFixed(6)),
              otherUsd: Number(acc.otherUsd.toFixed(6)),
            },
            whatsappBilled: Number((waCounts as Record<string, unknown>)[`m${index}`] ?? 0),
            activePeople: acc.activePeople,
            aiCostPerActiveUsd: acc.activePeople > 0 ? Number((aiTotalUsd / acc.activePeople).toFixed(6)) : null,
            aiCostPerActiveEgp: acc.activePeople > 0 ? Number((aiTotalEgp / acc.activePeople).toFixed(2)) : null,
          };
        }),
      };
    }),
});

/** Names of the people behind a page of rows, in two queries. */
async function namesOf(rows: { userId: number | null; userType: string | null }[]): Promise<Map<string, string>> {
  const ids = (type: string) => [
    ...new Set(rows.filter((row) => row.userType === type && row.userId).map((row) => row.userId as number)),
  ];
  const [google, phone] = await Promise.all([
    ids("oauth").length ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids("oauth"))) : [],
    ids("local").length
      ? db.select({ id: localUsers.id, name: localUsers.name }).from(localUsers).where(inArray(localUsers.id, ids("local")))
      : [],
  ]);
  return new Map([
    ...google.map((row) => [`oauth:${row.id}`, row.name ?? ""] as const),
    ...phone.map((row) => [`local:${row.id}`, row.name ?? ""] as const),
  ]);
}

/**
 * What reading one sentence took, from the trace its log keeps for 30 days: each model call (failovers and failed
 * ones included) with its input, output and cached tokens, priced at the model's current rates, and the speech
 * the voice note cost before it. An older log without a trace gives only its token count.
 */
async function readingUsage(trace: unknown, loggedTokens: number | null) {
  const t = (trace ?? {}) as Record<string, unknown>;
  const route = (t.route ?? {}) as Record<string, unknown>;
  const used = (t.usage ?? {}) as Record<string, unknown>;
  const raw = Array.isArray(route.attempts) ? route.attempts : [];
  const rateCache = new Map<string, Promise<ModelRates | null>>();
  const rate = (slug: string, model: string) => {
    const key = `${slug}:${model}`;
    if (!rateCache.has(key)) rateCache.set(key, ratesFor(slug, model).catch(() => null));
    return rateCache.get(key)!;
  };
  const attempts = await Promise.all(raw.slice(0, 8).map(async (value) => {
    const a = (value ?? {}) as Record<string, unknown>;
    const slug = String(a.slug ?? "");
    const model = String(a.model ?? "");
    const promptTokens = Number(a.promptTokens ?? 0) || 0;
    const completionTokens = Number(a.completionTokens ?? 0) || 0;
    const cachedTokens = Number(a.cachedTokens ?? 0) || 0;
    const rates = promptTokens + completionTokens > 0 ? await rate(slug, model) : null;
    return {
      provider: slug, model, ok: a.ok === true, failure: a.failure ? String(a.failure) : null,
      status: a.status ? Number(a.status) : null, latencyMs: Number(a.latencyMs ?? 0) || 0,
      promptTokens, completionTokens, cachedTokens,
      usd: rates ? costAtRates(rates, { promptTokens, completionTokens, cachedTokens }) : null,
    };
  }));
  const paid = attempts.filter((a) => a.promptTokens + a.completionTokens > 0);
  const readTokens = Number(used.totalTokens ?? 0) || 0;
  return {
    hasTrace: raw.length > 0 || readTokens > 0,
    promptTokens: Number(used.promptTokens ?? 0) || 0,
    completionTokens: Number(used.completionTokens ?? 0) || 0,
    cachedTokens: Number(used.cachedTokens ?? 0) || 0,
    /** Tokens the voice note's transcription took, on top of the reading. */
    speechTokens: Math.max(0, (loggedTokens ?? 0) - readTokens),
    /** USD at today's rates; null when a paid call's model has no price. */
    usd: paid.some((a) => a.usd === null) ? null : Number(paid.reduce((sum, a) => sum + (a.usd ?? 0), 0).toFixed(6)),
    attempts,
    outcome: t.outcome ? String(t.outcome) : null,
    reasons: Array.isArray(t.reasons) ? t.reasons.map(String).slice(0, 8) : [],
    flags: Array.isArray(t.flags) ? t.flags.map(String).slice(0, 8) : [],
    problems: Array.isArray(t.problems) ? t.problems.map(String).slice(0, 5) : [],
    chatRecording: t.chatRecording === true,
  };
}

/** The parts of a stored item the console explains: what it became and why. */
function readItems(value: unknown) {
  const list = Array.isArray(value) ? value : [];
  return list.slice(0, 10).map((raw) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const evidence = (item.evidence ?? {}) as Record<string, unknown>;
    return {
      amount: Number(item.amount ?? 0),
      category: String(item.category ?? ""),
      subCategory: item.subCategory ? String(item.subCategory) : null,
      description: item.description ? String(item.description) : null,
      type: String(item.type ?? ""),
      confidence: Number(item.confidence ?? 0),
      matchKind: evidence.matchKind ? String(evidence.matchKind) : null,
      agreement: Number(evidence.agreement ?? 0),
      disagreement: Number(evidence.disagreement ?? 0),
      categoryIsFallback: evidence.categoryIsFallback === true,
      reviewReasons: Array.isArray(item.reviewReasons) ? item.reviewReasons.map(String).slice(0, 5) : [],
      candidates: Array.isArray(item.candidates) ? item.candidates.map(String).slice(0, 4) : [],
    };
  });
}
