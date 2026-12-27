import { z } from "zod";
import { router, authedProcedure } from "./middleware";
import { sessionMetadataFields } from "./lib/admin-safe-fields";
import { db } from "./queries/connection";
import { sessions } from "../db/schema";
import { eq, desc, and, gte } from "drizzle-orm";
import { revokeOtherSessions, revokeSession } from "./lib/access-control";

import { currentSessionHash } from "./lib/current-session";
import { stopPasswordReset } from "./services/account-security";

export const sessionRouter = router({
  // ─── My Sessions ───
  listMine: authedProcedure.query(async ({ ctx }) => {
    const currentTokenHash = currentSessionHash(ctx.req);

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
    const currentTokenHash = currentSessionHash(ctx.req);
    if (!currentTokenHash) return { success: true, revoked: 0 };
    const revoked = await revokeOtherSessions(ctx.user.type, ctx.user.id, currentTokenHash);
    if (ctx.user.type === "local") await stopPasswordReset(ctx.user.id);
    return { success: true, revoked };
  }),
});
