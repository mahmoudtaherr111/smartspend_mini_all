import { z } from "zod";
import { router, authedProcedure, adminProcedure } from "./middleware";
import { sessionMetadataFields } from "./lib/admin-safe-fields";
import { db } from "./queries/connection";
import { sessions, userAnalytics } from "../db/schema";
import { eq, desc, and, sql, count, gte } from "drizzle-orm";
import { revokeOtherSessions, revokeSession } from "./lib/access-control";

import { hashSessionToken } from "./lib/session-validation";

function readCurrentTokenHash(req: unknown): string | null {
  try {
    const readHeader = (name: string): string | undefined =>
      req && typeof req === "object" && "header" in req && typeof (req as { header?: unknown }).header === "function"
        ? (req as { header(n: string): string | undefined }).header(name)
        : (req as Request | undefined)?.headers?.get(name) ?? undefined;

    const authHeader = readHeader("authorization");
    let token: string | undefined;
    if (authHeader?.startsWith("Bearer ")) {
      token = authHeader.slice(7).trim();
    }
    if (!token) {
      const cookie = readHeader("cookie") ?? "";
      for (const name of ["smartspend_token", "google_session"]) {
        const match = cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
        if (match?.[1]) {
          token = decodeURIComponent(match[1]);
          break;
        }
      }
    }
    return token ? hashSessionToken(token).hex : null;
  } catch {
    return null;
  }
}

export const sessionRouter = router({
  // ─── My Sessions ───
  listMine: authedProcedure.query(async ({ ctx }) => {
    const currentTokenHash = readCurrentTokenHash(ctx.req);

    const rows = await db
      .select({
        ...sessionMetadataFields,
        tokenHash: sessions.tokenHash,
      })
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, ctx.user.id),
          eq(sessions.userType, ctx.user.type),
          gte(sessions.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(sessions.createdAt));

    return rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      userType: row.userType,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      isCurrent: Boolean(currentTokenHash && row.tokenHash === currentTokenHash),
    }));
  }),

  // ─── Revoke My Session ───
  revokeMine: authedProcedure
    .input(z.object({ sessionId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      // Scoped to the caller inside the helper, so a session id belonging to someone else finds nothing.
      await revokeSession({
        sessionId: input.sessionId,
        owner: { userId: ctx.user.id, userType: ctx.user.type },
      });

      return { success: true };
    }),

  // ─── Revoke All Other Sessions ───
  revokeOthers: authedProcedure.mutation(async ({ ctx }) => {
    const currentTokenHash = readCurrentTokenHash(ctx.req);
    if (!currentTokenHash) return { success: true, revoked: 0 };
    const revoked = await revokeOtherSessions(ctx.user.type, ctx.user.id, currentTokenHash);
    return { success: true, revoked };
  }),

  // ─── Session Stats (Admin only) ───
  stats: adminProcedure.query(async () => {
    const total = await db.select({ count: count() }).from(sessions);
    const active = await db
      .select({ count: count() })
      .from(sessions)
      .where(gte(sessions.expiresAt, new Date()));
    const today = await db
      .select({ count: count() })
      .from(sessions)
      .where(sql`DATE(created_at) = CURDATE()`);
    const byDay = await db
      .select({
        day: sql`DATE(created_at)`,
        count: count(),
      })
      .from(sessions)
      .groupBy(sql`DATE(created_at)`)
      .orderBy(desc(sql`DATE(created_at)`))
      .limit(7);

    return {
      total: total[0]?.count ?? 0,
      active: active[0]?.count ?? 0,
      today: today[0]?.count ?? 0,
      byDay,
    };
  }),

  // ─── All Sessions (Admin only) ───
  listAll: adminProcedure
    .input(
      z
        .object({
          userId: z.number().optional(),
          userType: z.enum(["oauth", "local"]).optional(),
          activeOnly: z.boolean().default(false),
          page: z.number().default(1),
          limit: z.number().default(50),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      const { userId, activeOnly, page = 1, limit = 50 } = input ?? {};
      const offset = (page - 1) * limit;
      const conditions = [];
      if (userId) {
        conditions.push(eq(sessions.userId, userId));
        if (input?.userType) {
          conditions.push(eq(sessions.userType, input.userType));
        }
      }
      if (activeOnly) conditions.push(gte(sessions.expiresAt, new Date()));
      let query = db.select(sessionMetadataFields).from(sessions).$dynamic();
      if (conditions.length > 0) query = query.where(and(...conditions));
      query = query.orderBy(desc(sessions.createdAt));
      const list = await query.limit(limit).offset(offset);
      let totalQuery = db.select({ count: count() }).from(sessions).$dynamic();
      if (conditions.length > 0) totalQuery = totalQuery.where(and(...conditions));
      const total = await totalQuery;
      return { list, total: total[0]?.count ?? 0, page, limit };
    }),

  // ─── Track Event ───
  trackEvent: authedProcedure
    .input(
      z.object({
        event: z.enum([
          "login",
          "logout",
          "page_view",
          "expense_create",
          "expense_update",
          "expense_delete",
          "ai_use",
          "upgrade_to_pro",
          "export_data",
          "voice_record",
          "onboarding_complete",
          "budget_exceeded",
          "chat_message",
        ]),
        metadata: z.record(z.string(), z.any()).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await db.insert(userAnalytics).values({
        userId: ctx.user.id,
        userType: ctx.user.type,
        event: input.event,
        metadata: input.metadata ?? {},
      });
      return { success: true };
    }),
});
