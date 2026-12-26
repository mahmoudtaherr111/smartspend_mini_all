import { z } from "zod";
import { router, authedProcedure } from "./middleware";
import { getDb } from "./queries/connection";
import { userAnalytics } from "../db/schema";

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
});
