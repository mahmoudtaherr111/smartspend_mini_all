import { z } from "zod";
import {
  router,
  publicProcedure,
  authedProcedure,
  adminProcedure,
} from "./middleware";
import { db } from "./queries/connection";
import { ads, adClicks, adImpressions } from "../db/schema";
import { eq, and, or, isNull, lte, gte, sql, count, desc, type SQL } from "drizzle-orm";
import { startOfBusinessDay } from "./lib/app-time";
import { logAdminAction } from "./lib/admin-audit";
import { getSystemSettings } from "./lib/settings-cache";
import { asPlanId, planFeatureKey } from "../contracts/plan-features";

const safeUrlSchema = z.string().url().optional().or(z.literal(""));

/** A campaign that is switched on and inside its dates. */
const isRunning = (now: Date) =>
  and(
    eq(ads.isActive, true),
    or(isNull(ads.startDate), lte(ads.startDate, now)),
    or(isNull(ads.endDate), gte(ads.endDate, now)),
  );

async function runningAd(id: number, now = new Date()): Promise<{ id: number; placement: string } | null> {
  const [ad] = await db.select({ id: ads.id, placement: ads.placement }).from(ads).where(and(eq(ads.id, id), isRunning(now))).limit(1);
  return ad ?? null;
}

/** What the card in the app shows. The campaign's numbers, dates and maker stay in the console. */
const cardFields = { id: ads.id, title: ads.title, content: ads.content, imageUrl: ads.imageUrl, linkUrl: ads.linkUrl };

export const adsRouter = router({
  // ─── Get Active Ads (ADS-01) ───
  list: publicProcedure
    .input(
      z
        .object({
          placement: z.string().optional(),
          platform: z.enum(["android", "ios", "web", "all"]).default("web"),
          userPlan: z.enum(["free", "pro", "all"]).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      if (ctx.user?.role === "admin") return [];
      const callerPlan = asPlanId(ctx.user?.plan);
      const settings = await getSystemSettings().catch(() => ({} as Record<string, string>));
      if (settings[planFeatureKey("ads", callerPlan)] === "false") {
        return [];
      }

      const now = new Date();
      const plan = ctx.user && ctx.user.plan !== "free" ? "pro" : "free";

      const conditions: (SQL | undefined)[] = [
        isRunning(now),
        plan === "pro"
          ? or(eq(ads.targetPlan, "all"), eq(ads.targetPlan, "pro"))
          : or(
              eq(ads.targetPlan, "all"),
              eq(ads.targetPlan, "free"),
              eq(ads.targetPlan, "free_only"),
            ),
      ];

      if (input?.placement) {
        conditions.push(eq(ads.placement, input.placement));
      }

      if (input?.platform && input.platform !== "all") {
        conditions.push(
          or(
            eq(ads.platformTarget, "all"),
            eq(ads.platformTarget, input.platform),
          ),
        );
      }

      const activeAds = await db
        .select({ ...cardFields, dailyCap: ads.frequencyCapPerDay })
        .from(ads)
        .where(and(...conditions))
        .limit(20);
      const cards = (rows: typeof activeAds) =>
        rows.map(({ id, title, content, imageUrl, linkUrl }) => ({ id, title, content, imageUrl, linkUrl }));

      // Frequency capping check
      const hasCappedAds = activeAds.some((ad) => ad.dailyCap > 0);
      if (ctx.user && hasCappedAds) {
        const todayStart = startOfBusinessDay();
        const userImpressionsToday = await db
          .select({ adId: adImpressions.adId, count: count() })
          .from(adImpressions)
          .where(
            and(
              eq(adImpressions.userId, ctx.user.id),
              eq(adImpressions.userType, ctx.user.type),
              gte(adImpressions.createdAt, todayStart),
            ),
          )
          .groupBy(adImpressions.adId);

        const impressionCountMap = new Map<number, number>();
        for (const imp of userImpressionsToday) {
          impressionCountMap.set(imp.adId, imp.count);
        }

        return cards(activeAds.filter((ad) => ad.dailyCap === 0 || (impressionCountMap.get(ad.id) ?? 0) < ad.dailyCap));
      }

      return cards(activeAds);
    }),

  /**
   * The card was seen. One view a person, a campaign and a clock hour, however often the app asks: the key is made here,
   * and the row's unique key turns the second one away.
   */
  recordImpression: authedProcedure
    .input(z.object({ adId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const now = new Date();
      const ad = await runningAd(input.adId, now);
      if (!ad) return { recorded: false };
      const hour = Math.floor(now.getTime() / 3_600_000);
      const recorded = await db.transaction(async (tx) => {
        const [added] = await tx.insert(adImpressions).ignore().values({
          adId: ad.id,
          userId: ctx.user.id,
          userType: ctx.user.type,
          placement: ad.placement,
          impressionToken: `${ctx.user.type}:${ctx.user.id}:${ad.id}:${hour}`,
          ipAddress: ctx.ip || null,
        });
        if (added.affectedRows === 0) return false;
        await tx.update(ads).set({ impressions: sql`${ads.impressions} + 1` }).where(eq(ads.id, ad.id));
        return true;
      });
      return { recorded };
    }),

  /** The card was pressed. */
  click: authedProcedure
    .input(z.object({ adId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const ad = await runningAd(input.adId);
      if (!ad) return { recorded: false };
      await db.update(ads).set({ clicks: sql`${ads.clicks} + 1` }).where(eq(ads.id, ad.id));
      await db.insert(adClicks).values({ adId: ad.id, userId: ctx.user.id, userType: ctx.user.type });
      return { recorded: true };
    }),

  // ─── Admin: Create Ad ───
  create: adminProcedure
    .input(
      z.object({
        title: z.string().min(1),
        content: z.string().min(1),
        imageUrl: safeUrlSchema,
        linkUrl: safeUrlSchema,
        placement: z.string().default("sidebar"),
        targetPlan: z.enum(["free", "all"]).default("free"),
        platformTarget: z
          .enum(["all", "android", "ios", "web"])
          .default("all"),
        frequencyCapPerDay: z.number().min(0).default(0),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const result = await db.insert(ads).values({
        ...input,
        createdBy: ctx.user.id,
        startDate: input.startDate ? new Date(input.startDate) : null,
        endDate: input.endDate ? new Date(input.endDate) : null,
      });
      const adId = Number(result[0].insertId);
      await logAdminAction(ctx, {
        action: "CREATE_AD",
        targetType: "ad",
        targetId: adId,
        details: { title: input.title, placement: input.placement },
      });
      return { success: true, adId };
    }),

  // ─── Admin: Update Ad ───
  update: adminProcedure
    .input(
      z.object({
        id: z.number(),
        title: z.string().optional(),
        content: z.string().optional(),
        imageUrl: safeUrlSchema,
        linkUrl: safeUrlSchema,
        placement: z.string().optional(),
        targetPlan: z.enum(["free", "all"]).optional(),
        platformTarget: z.enum(["all", "android", "ios", "web"]).optional(),
        frequencyCapPerDay: z.number().min(0).optional(),
        startDate: z.string().nullable().optional(),
        endDate: z.string().nullable().optional(),
        isActive: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, startDate, endDate, ...rest } = input;
      const data = {
        ...rest,
        ...(startDate !== undefined ? { startDate: startDate ? new Date(startDate) : null } : {}),
        ...(endDate !== undefined ? { endDate: endDate ? new Date(endDate) : null } : {}),
      };
      await db.update(ads).set(data).where(eq(ads.id, id));
      await logAdminAction(ctx, {
        action: "UPDATE_AD",
        targetType: "ad",
        targetId: id,
        details: { id, ...data },
      });
      return { success: true };
    }),

  // ─── Admin: Delete Ad ───
  delete: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await db.transaction(async (tx) => {
        await tx.delete(adImpressions).where(eq(adImpressions.adId, input.id));
        await tx.delete(adClicks).where(eq(adClicks.adId, input.id));
        await tx.delete(ads).where(eq(ads.id, input.id));
      });
      await logAdminAction(ctx, {
        action: "DELETE_AD",
        targetType: "ad",
        targetId: input.id,
        details: { id: input.id },
      });
      return { success: true };
    }),

  // ─── Admin: Ad Stats ───
  stats: adminProcedure.query(async () => {
    const allAds = await db.select().from(ads).orderBy(desc(ads.createdAt));
    const totalClicks = await db.select({ sum: sql`SUM(clicks)` }).from(ads);
    const totalImpressions = await db
      .select({ sum: sql`SUM(impressions)` })
      .from(ads);
    return {
      ads: allAds,
      totalClicks: totalClicks[0]?.sum ?? 0,
      totalImpressions: totalImpressions[0]?.sum ?? 0,
    };
  }),
});
