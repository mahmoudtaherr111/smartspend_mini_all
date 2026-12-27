/**
 * The admin's control of the capture catalog (api/lib/capture/catalog.ts): every bank, wallet, payment network,
 * fintech, telecom and messaging app whose notifications are read, and the subscriptions recognised in card charges.
 * A change reaches every server process within ten seconds and phones at their next check, without a deploy. Editing
 * a seeded row marks it, so the shipped seed never overwrites the admin's version; `restoreSeed` gives it back.
 * Also the numbers of what capture did per bank and kind, and the bulk undo of one bank's recordings (decision 0032).
 */
import { TRPCError } from "@trpc/server";
import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { CATALOG_STATUSES } from "../contracts/capture";
import { captureSignals, captureSources, subscriptionCatalog } from "../db/schema";
import { adminProcedure, router } from "./middleware";
import { logAdminAction } from "./lib/admin-audit";
import {
  captureSourceInput,
  getCaptureCatalog,
  invalidateCaptureCatalog,
  normalizeSourceInput,
  normalizeSubscriptionInput,
  packagesTakenElsewhere,
  seedSourceBySlug,
  seedSubscriptionBySlug,
  sourceFromRow,
  subscriptionFromRow,
  subscriptionInput,
  syncCaptureSeed,
} from "./lib/capture/catalog";
import { BULK_UNDO_MAX, applyBulkUndo, captureFunnel, captureTimeline, pauseSource, previewBulkUndo, resumeSource } from "./lib/capture/operations";
import { autoPolicyOf } from "./lib/capture/intake";
import { getSystemSettings } from "./lib/settings-cache";
import { READ_AGAIN_MAX, readGivenUpAgain } from "./lib/capture/ai-queue";
import { db } from "./queries/connection";
import { simulateCaptureMessage } from "./lib/capture/simulator";

const idInput = z.object({ id: z.number().int().positive() });

async function sourceById(id: number) {
  const [row] = await db.select().from(captureSources).where(eq(captureSources.id, id)).limit(1);
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "المصدر ده مش موجود." });
  return row;
}

async function subscriptionById(id: number) {
  const [row] = await db.select().from(subscriptionCatalog).where(eq(subscriptionCatalog.id, id)).limit(1);
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "الاشتراك ده مش موجود." });
  return row;
}

/** One app belongs to one source: a notification with two owners would be read twice. */
async function assertPackagesFree(slug: string, packages: string[]) {
  const rows = await db.select().from(captureSources);
  const taken = packagesTakenElsewhere(rows.map(sourceFromRow), slug, packages);
  if (taken.length) {
    throw new TRPCError({ code: "CONFLICT", message: `التطبيق ده متسجل لمصدر تاني: ${taken.join("، ")}` });
  }
}

async function assertSlugFree(table: typeof captureSources | typeof subscriptionCatalog, slug: string, exceptId?: number) {
  const [row] = await db.select({ id: table.id }).from(table).where(eq(table.slug, slug)).limit(1);
  if (row && row.id !== exceptId) throw new TRPCError({ code: "CONFLICT", message: "الاسم المختصر ده مستخدم قبل كده." });
}

export const captureAdminRouter = router({
  /** Everything in both tables, disabled rows included, with the version phones currently see and paused sources. */
  catalog: adminProcedure.query(async () => {
    const [sourceRows, subscriptionRows, live, settings] = await Promise.all([
      db.select().from(captureSources),
      db.select().from(subscriptionCatalog),
      getCaptureCatalog(),
      getSystemSettings(),
    ]);
    return {
      version: live.version,
      paused: [...autoPolicyOf(settings).paused],
      sources: sourceRows.map(sourceFromRow).sort((a, b) => a.priority - b.priority || a.slug.localeCompare(b.slug)),
      subscriptions: subscriptionRows
        .map((row) => ({ ...subscriptionFromRow(row), fetchedLogoUrl: row.fetchedLogoUrl ?? null, logoFetchedAt: row.logoFetchedAt ?? null }))
        .sort((a, b) => a.slug.localeCompare(b.slug)),
    };
  }),

  saveSource: adminProcedure
    .input(z.object({ id: z.number().int().positive().optional(), item: captureSourceInput }))
    .mutation(async ({ input, ctx }) => {
      const { id } = input;
      const values = normalizeSourceInput(input.item);
      await assertSlugFree(captureSources, values.slug, id);
      await assertPackagesFree(values.slug, values.androidPackages);
      if (id) {
        await sourceById(id);
        await db.update(captureSources).set({ ...values, adminEditedAt: new Date() }).where(eq(captureSources.id, id));
      } else {
        await db.insert(captureSources).values({ ...values, origin: "admin" });
      }
      await invalidateCaptureCatalog();
      await logAdminAction(ctx, {
        action: id ? "UPDATE_CAPTURE_SOURCE" : "CREATE_CAPTURE_SOURCE",
        targetType: "capture_source",
        targetId: id ?? values.slug,
        details: { slug: values.slug, nameAr: values.nameAr, nameEn: values.nameEn },
      });
      return { success: true };
    }),

  setSourceStatus: adminProcedure
    .input(idInput.extend({ status: z.enum(CATALOG_STATUSES) }))
    .mutation(async ({ input, ctx }) => {
      await sourceById(input.id);
      await db.update(captureSources).set({ status: input.status, adminEditedAt: new Date() }).where(eq(captureSources.id, input.id));
      await invalidateCaptureCatalog();
      await logAdminAction(ctx, {
        action: "SET_CAPTURE_SOURCE_STATUS",
        targetType: "capture_source",
        targetId: input.id,
        details: { status: input.status },
      });
      return { success: true };
    }),

  saveSubscription: adminProcedure
    .input(z.object({ id: z.number().int().positive().optional(), item: subscriptionInput }))
    .mutation(async ({ input, ctx }) => {
      const values = normalizeSubscriptionInput(input.item);
      await assertSlugFree(subscriptionCatalog, values.slug, input.id);
      if (input.id) {
        await subscriptionById(input.id);
        await db.update(subscriptionCatalog).set({ ...values, adminEditedAt: new Date() }).where(eq(subscriptionCatalog.id, input.id));
      } else {
        await db.insert(subscriptionCatalog).values({ ...values, origin: "admin" });
      }
      await invalidateCaptureCatalog();
      await logAdminAction(ctx, {
        action: input.id ? "UPDATE_CAPTURE_SUBSCRIPTION" : "CREATE_CAPTURE_SUBSCRIPTION",
        targetType: "capture_subscription",
        targetId: input.id ?? values.slug,
        details: { slug: values.slug, name: values.name, nameAr: values.nameAr },
      });
      return { success: true };
    }),

  /** Fetches one service's real logo from its own store listing or site now (decision 0051). */
  refreshSubscriptionLogo: adminProcedure
    .input(idInput)
    .mutation(async ({ input, ctx }) => {
      const row = await subscriptionById(input.id);
      const { refreshBrandLogo } = await import("./lib/capture/brand-logos");
      const found = await refreshBrandLogo(input.id);
      await logAdminAction(ctx, { action: "REFRESH_SUBSCRIPTION_LOGO", targetType: "capture_subscription", targetId: input.id, details: { slug: row.slug, found } });
      return { found };
    }),

  /** Fetches every logo still missing, as the daily job does. */
  refreshMissingSubscriptionLogos: adminProcedure.mutation(async ({ ctx }) => {
    const { refreshMissingBrandLogos } = await import("./lib/capture/brand-logos");
    const result = await refreshMissingBrandLogos(80);
    await logAdminAction(ctx, { action: "REFRESH_SUBSCRIPTION_LOGOS", targetType: "capture_subscription", targetId: "all", details: result });
    return result;
  }),

  setSubscriptionStatus: adminProcedure
    .input(idInput.extend({ status: z.enum(CATALOG_STATUSES) }))
    .mutation(async ({ input, ctx }) => {
      await subscriptionById(input.id);
      await db
        .update(subscriptionCatalog)
        .set({ status: input.status, adminEditedAt: new Date() })
        .where(eq(subscriptionCatalog.id, input.id));
      await invalidateCaptureCatalog();
      await logAdminAction(ctx, {
        action: "SET_CAPTURE_SUBSCRIPTION_STATUS",
        targetType: "capture_subscription",
        targetId: input.id,
        details: { status: input.status },
      });
      return { success: true };
    }),

  /**
   * Writes the shipped seed now, as boot does on the servers that run background jobs: missing banks and
   * subscriptions are added and untouched seeded rows updated; an admin's rows are left alone.
   */
  syncSeed: adminProcedure.mutation(async ({ ctx }) => {
    const res = await syncCaptureSeed();
    await logAdminAction(ctx, {
      action: "SYNC_CAPTURE_SEED",
      targetType: "capture_seed",
      targetId: "all",
    });
    return res;
  }),

  /** A seeded row back exactly as shipped, and followed by the seed again from now on. */
  restoreSeed: adminProcedure
    .input(idInput.extend({ table: z.enum(["source", "subscription"]) }))
    .mutation(async ({ input, ctx }) => {
      if (input.table === "source") {
        const row = await sourceById(input.id);
        const seed = seedSourceBySlug(row.slug);
        if (!seed) throw new TRPCError({ code: "BAD_REQUEST", message: "المصدر ده اتضاف من الأدمن، مالوش نسخة أصلية." });
        await assertPackagesFree(seed.slug, seed.androidPackages);
        await db.update(captureSources).set({ ...seed, adminEditedAt: null }).where(eq(captureSources.id, input.id));
      } else {
        const row = await subscriptionById(input.id);
        const seed = seedSubscriptionBySlug(row.slug);
        if (!seed) throw new TRPCError({ code: "BAD_REQUEST", message: "الاشتراك ده اتضاف من الأدمن، مالوش نسخة أصلية." });
        await db.update(subscriptionCatalog).set({ ...seed, adminEditedAt: null }).where(eq(subscriptionCatalog.id, input.id));
      }
      await invalidateCaptureCatalog();
      await logAdminAction(ctx, {
        action: "RESTORE_CAPTURE_SEED",
        targetType: input.table === "source" ? "capture_source" : "capture_subscription",
        targetId: input.id,
      });
      return { success: true };
    }),

  /** One user's capture for support: phones and their health, consents, use, latest payments and model jobs. */
  timeline: adminProcedure
    .input(z.object({ userType: z.enum(["local", "oauth"]), userId: z.number().int().positive() }))
    .query(async ({ input }) => captureTimeline(input)),

  /**
   * Senders the catalog does not know yet (decision 0069), from the messages of the last 30 days: the sender id as the
   * phones gave it, how many messages and people, and when last. Accounts are made under these names until the
   * admin adds the sender to a bank or wallet in the catalog. Sender ids only, never a message's text, and only those
   * at least two people got: one person's sender could be a contact's name.
   */
  unknownSenders: adminProcedure.query(async () => {
    const sender = sql<string>`JSON_UNQUOTE(JSON_EXTRACT(${captureSignals.reading}, '$.sender'))`;
    const rows = await db
      .select({
        sender,
        messages: sql<number>`COUNT(*)`,
        people: sql<number>`COUNT(DISTINCT CONCAT(${captureSignals.userType}, ':', ${captureSignals.userId}))`,
        lastSeen: sql<string>`MAX(${captureSignals.receivedAt})`,
      })
      .from(captureSignals)
      .where(and(isNull(captureSignals.sourceSlug), gte(captureSignals.receivedAt, new Date(Date.now() - 30 * 24 * 3600_000)), sql`${sender} IS NOT NULL`, sql`${sender} <> 'null'`))
      .groupBy(sender)
      .having(sql`COUNT(DISTINCT CONCAT(${captureSignals.userType}, ':', ${captureSignals.userId})) >= 2`)
      .orderBy(sql`COUNT(*) DESC`)
      .limit(100);
    return rows.map((row) => ({ sender: row.sender, messages: Number(row.messages), people: Number(row.people), lastSeen: row.lastSeen }));
  }),

  /** What became of the payments captured in the last days, per bank and kind, and the model's queue. */
  funnel: adminProcedure
    .input(z.object({ days: z.number().int().min(1).max(30).default(7) }))
    .query(async ({ input }) => captureFunnel(input.days)),

  /** Pauses or resumes one known bank from recording on its own without a question. */
  setSourcePaused: adminProcedure
    .input(z.object({ sourceSlug: z.string().trim().min(1).max(64), paused: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const slug = input.sourceSlug.toLowerCase();
      const [known] = await db.select({ slug: captureSources.slug }).from(captureSources).where(eq(captureSources.slug, slug)).limit(1);
      if (!known) throw new TRPCError({ code: "BAD_REQUEST", message: "البنك ده مش موجود في القايمة." });
      const changed = input.paused ? await pauseSource(slug) : await resumeSource(slug);
      if (changed) {
        await logAdminAction(ctx, {
          action: input.paused ? "PAUSE_CAPTURE_SOURCE" : "RESUME_CAPTURE_SOURCE",
          targetType: "capture_source",
          targetId: slug,
        });
      }
      return { changed, paused: input.paused };
    }),

  /** Lets a bank the breaker or an admin stopped record on its own again. */
  resumeSource: adminProcedure
    .input(z.object({ sourceSlug: z.string().trim().min(1).max(64) }))
    .mutation(async ({ input, ctx }) => {
      const resumed = await resumeSource(input.sourceSlug);
      if (resumed) await logAdminAction(ctx, { action: "RESUME_CAPTURE_SOURCE", targetType: "capture_source", targetId: input.sourceSlug });
      return { resumed };
    }),

  /** Reads again the messages that were given up, once the model answers. */
  readAgain: adminProcedure.mutation(async ({ ctx }) => {
    const queued = await readGivenUpAgain();
    await logAdminAction(ctx, { action: "READ_CAPTURE_AGAIN", targetType: "capture_ai_jobs", targetId: "given_up", details: { queued } });
    return { queued, more: queued >= READ_AGAIN_MAX };
  }),

  /**
   * Takes back the ledger rows one bank's messages recorded in a period (a reader version that read them wrong):
   * without `apply` it only counts them.
   */
  bulkUndo: adminProcedure
    .input(
      z.object({
        sourceSlug: z.string().trim().min(1).max(64),
        readerVersion: z.string().trim().min(1).max(32).optional(),
        from: z.string().datetime(),
        to: z.string().datetime(),
        onlyAuto: z.boolean().default(true),
        apply: z.boolean().default(false),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const range = { ...input, from: new Date(input.from), to: new Date(input.to) };
      if (range.from > range.to) throw new TRPCError({ code: "BAD_REQUEST", message: "بداية الفترة بعد نهايتها." });
      const preview = await previewBulkUndo(range);
      if (!input.apply) return { ...preview, removed: 0, remaining: preview.rows, max: BULK_UNDO_MAX };
      const removed = await applyBulkUndo(range);
      const after = await previewBulkUndo(range);
      await logAdminAction(ctx, {
        action: "BULK_UNDO_CAPTURE",
        targetType: "capture_bulk_undo",
        targetId: input.sourceSlug,
        details: {
          sourceSlug: input.sourceSlug,
          readerVersion: input.readerVersion,
          from: input.from,
          to: input.to,
          onlyAuto: input.onlyAuto,
          removed,
          remaining: after.rows,
          correctedSkipped: preview.corrected,
        },
      });
      return { ...preview, removed, remaining: after.rows, max: BULK_UNDO_MAX };
    }),

  /**
   * Sends one message through capture as a phone would, into the signed-in admin's own ledger, and returns each step
   * (decision 0049). For testing without a phone; nothing is written for anyone else.
   */
  simulate: adminProcedure
    .input(z.object({
      text: z.string().trim().min(3).max(2000),
      sender: z.string().trim().max(64).nullish(),
      channel: z.enum(["sms", "notification"]).default("sms"),
      app: z.string().trim().max(128).nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      const owner = { userId: ctx.user!.id, userType: ctx.user!.type };
      await logAdminAction(ctx, { action: "capture.simulate", targetType: "user", targetId: `${owner.userType}:${owner.userId}` });
      return simulateCaptureMessage(owner, input);
    }),
});
