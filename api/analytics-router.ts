import { ledgerBucketSql } from "./services/ledger-semantics";
import { z } from "zod";
import { router, authedProcedure, adminProcedure } from "./middleware";
import { getDb } from "./queries/connection";
import { userAnalytics, expenses, expenseDailyRollups, localUsers, users } from "../db/schema";
import { eq, and, sql, desc, or, inArray } from "drizzle-orm";
import { businessDateKey } from "./lib/app-time";

/** Usage events the web app may record about its own user. */
const CLIENT_ANALYTICS_EVENTS = ["session_duration"] as const;

export const analyticsRouter = router({
  // Only what the app sends (src/hooks/useSessionTracker.ts): any name and any metadata used to be stored as given.
  trackEvent: authedProcedure
    .input(
      z.object({
        event: z.enum(CLIENT_ANALYTICS_EVENTS),
        metadata: z
          .record(
            z.string().max(40),
            z.union([z.string().max(200), z.number().finite(), z.boolean()]),
          )
          .refine((value) => Object.keys(value).length <= 10)
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = getDb();
      await db.insert(userAnalytics).values({
        userId: ctx.user!.id,
        userType: ctx.user!.type,
        event: input.event,
        metadata: input.metadata ?? {},
      });
      return { success: true };
    }),

  getMyAnalytics: authedProcedure.query(async ({ ctx }) => {
    const db = getDb();
    const result = await db
      .select()
      .from(userAnalytics)
      .where(
        and(
          eq(userAnalytics.userId, ctx.user!.id),
          eq(userAnalytics.userType, ctx.user!.type),
        ),
      )
      .orderBy(desc(userAnalytics.createdAt))
      .limit(50);
    return result;
  }),

  getAllUserStats: adminProcedure
    .input(
      z.object({
        limit: z.number().default(50),
        offset: z.number().default(0),
      }).optional()
    )
    .query(async ({ input }) => {
    const db = getDb();
    const limit = input?.limit ?? 50;
    const offset = input?.offset ?? 0;

    const [localCountResult] = await db.select({ count: sql`count(*)` }).from(localUsers);
    const [oauthCountResult] = await db.select({ count: sql`count(*)` }).from(users);
    const totalUsers = Number(localCountResult.count) + Number(oauthCountResult.count);

    const localCount = Number(localCountResult?.count || 0);
    let local: any[] = [];
    let oauth: any[] = [];

    if (offset < localCount) {
      local = await db
        .select({
          id: localUsers.id,
          name: localUsers.name,
          email: localUsers.email,
          role: localUsers.role,
          plan: localUsers.plan,
          createdAt: localUsers.createdAt,
          lastSignInAt: localUsers.lastSignInAt,
        })
        .from(localUsers)
        .limit(limit)
        .offset(offset);

      const remainingLimit = limit - local.length;
      if (remainingLimit > 0) {
        oauth = await db
          .select({
            id: users.id,
            name: users.name,
            email: users.email,
            role: users.role,
            plan: users.plan,
            createdAt: users.createdAt,
            lastSignInAt: users.lastSignInAt,
          })
          .from(users)
          .limit(remainingLimit)
          .offset(0);
      }
    } else {
      const oauthOffset = offset - localCount;
      oauth = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          role: users.role,
          plan: users.plan,
          createdAt: users.createdAt,
          lastSignInAt: users.lastSignInAt,
        })
        .from(users)
        .limit(limit)
        .offset(oauthOffset);
    }

    const allUsers = [
      ...local.map((u) => ({ ...u, userType: "local" as const })),
      ...oauth.map((u) => ({ ...u, userType: "oauth" as const })),
    ];

    const stats = allUsers.length > 0 
      ? await db.select({
          userId: expenses.userId,
          userType: expenses.userType,
          expenseCount: sql`count(*)`,
          totalSpent: sql`COALESCE(SUM(CASE WHEN ${ledgerBucketSql} = 'expense' THEN ${expenses.amount} ELSE 0 END), 0)`,
          totalIncome: sql`COALESCE(SUM(CASE WHEN ${ledgerBucketSql} = 'income' THEN ${expenses.amount} ELSE 0 END), 0)`,
        }).from(expenses)
        .where(
          or(
            ...allUsers.map(u => and(eq(expenses.userId, u.id), eq(expenses.userType, u.userType)))
          )
        )
        .groupBy(expenses.userId, expenses.userType)
      : [];

    const statsMap = new Map();
    for (const stat of stats) {
      statsMap.set(`${stat.userType}-${stat.userId}`, {
        expenseCount: Number(stat.expenseCount),
        totalSpent: Number(stat.totalSpent),
        totalIncome: Number(stat.totalIncome),
      });
    }

    return {
      total: totalUsers,
      users: allUsers.map((user) => {
        const userStats = statsMap.get(`${user.userType}-${user.id}`) || {
          expenseCount: 0,
          totalSpent: 0,
          totalIncome: 0,
        };

        return {
          ...user,
          expenseCount: userStats.expenseCount,
          totalSpent: userStats.totalSpent,
          totalIncome: userStats.totalIncome,
        };
      })
    };
  }),

  getDashboardStats: adminProcedure.query(async () => {
    const db = getDb();

    const todayDay = businessDateKey();

    const [
      totalLocalUsers,
      totalOAuthUsers,
      rollupTotals,
      todayRollup,
      adminCount,
      moderatorCount,
      proCount,
      oauthAdminCount,
      oauthModeratorCount,
      oauthProCount,
    ] = await Promise.all([
      db.select({ count: sql`count(*)` }).from(localUsers),
      db.select({ count: sql`count(*)` }).from(users),
      db
        .select({
          totalExpenses: sql`COALESCE(SUM(${expenseDailyRollups.txnCount}), 0)`,
          totalAmount: sql`COALESCE(SUM(${expenseDailyRollups.expense}), 0)`,
          totalIncome: sql`COALESCE(SUM(${expenseDailyRollups.income}), 0)`,
        })
        .from(expenseDailyRollups),
      db
        .select({ count: sql`COALESCE(SUM(${expenseDailyRollups.txnCount}), 0)` })
        .from(expenseDailyRollups)
        .where(eq(expenseDailyRollups.day, todayDay)),
      db.select({ count: sql`count(*)` }).from(localUsers).where(eq(localUsers.role, "admin")),
      db.select({ count: sql`count(*)` }).from(localUsers).where(eq(localUsers.role, "moderator")),
      db.select({ count: sql`count(*)` }).from(localUsers).where(inArray(localUsers.plan, ["pro", "ultra"])),
      db.select({ count: sql`count(*)` }).from(users).where(eq(users.role, "admin")),
      db.select({ count: sql`count(*)` }).from(users).where(eq(users.role, "moderator")),
      db.select({ count: sql`count(*)` }).from(users).where(inArray(users.plan, ["pro", "ultra"])),
    ]);

    return {
      totalUsers:
        Number(totalLocalUsers[0]?.count || 0) +
        Number(totalOAuthUsers[0]?.count || 0),
      totalLocalUsers: Number(totalLocalUsers[0]?.count || 0),
      totalOAuthUsers: Number(totalOAuthUsers[0]?.count || 0),
      totalExpenses: Number(rollupTotals[0]?.totalExpenses || 0),
      totalAmount: Number(rollupTotals[0]?.totalAmount || 0),
      totalIncome: Number(rollupTotals[0]?.totalIncome || 0),
      // Confirmed transactions dated today from `expense_daily_rollups`, matching `totalExpenses`.
      todayExpenses: Number(todayRollup[0]?.count || 0),
      adminCount: Number(adminCount[0]?.count || 0) + Number(oauthAdminCount[0]?.count || 0),
      moderatorCount: Number(moderatorCount[0]?.count || 0) + Number(oauthModeratorCount[0]?.count || 0),
      proCount: Number(proCount[0]?.count || 0) + Number(oauthProCount[0]?.count || 0),
    };
  }),
});
