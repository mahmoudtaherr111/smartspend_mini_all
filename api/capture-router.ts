/**
 * Capture for the signed-in app (decision 0028). `sources` is what a phone needs from the capture catalog before it
 * reads a notification (api/lib/capture/catalog.ts): the active banks, wallets and apps with their Android packages and
 * confirmed SMS sender ids, and a `version` so a phone keeps its copy until the catalog changes.
 *
 * The rest sets capture up and answers it: `registerDevice` gives the installation the device token its native code
 * sends signals with (`/api/capture/v1`, api/capture-v1-routes.ts), `setConsent` records what the user agreed to,
 * `pending` lists the transactions waiting for the user, and `answer` records or dismisses one through the ledger
 * writer. `ignored`, `ignore` and `unignore` keep the cards, senders and phrases the user asked capture to ignore
 * (decisions 0033 and 0084); `ignoreTarget` says what «مش بتاعي» would ignore and what was recorded from it, and
 * `ignoreAccount` ignores it and, when asked, removes that past. `walletOffers` suggests a wallet for a card seen in
 * messages, and `deleteMyData` forgets what capture keeps (0034).
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, authedProcedure } from "./middleware";
import { CAPTURE_ACTIONS, CAPTURE_CONSENT_SCOPES } from "../contracts/capture-intake";
import { CAPTURE_WALLET_KINDS } from "../contracts/capture";
import { getCaptureCatalog, sourcesForPhones } from "./lib/capture/catalog";
import { CAPTURE_CONSENT_TEXT_VERSION, captureConsentsOf, setCaptureConsent } from "./lib/capture/consent";
import { listCaptureDevices, registerCaptureDevice, revokeCaptureDevice } from "./lib/capture/devices";
import { answerEvent, captureLimitOf, captureUsageOf, pendingEvents, releaseHeldEvents } from "./lib/capture/intake";
import { autoOffers, setPairAuto } from "./lib/capture/memory";
import { aiCompanies } from "./lib/ai-consent";
import { captureOpenFor } from "./lib/capture/access";
import { acceptWalletOffer, declineWalletOffer, deleteMyCaptureData, walletOffers } from "./lib/capture/care";
import { CAPTURE_IGNORE_KINDS, addCaptureMarker, listCaptureMarkers, removeCaptureMarker, walletBalanceKind, setWalletBalanceKind } from "./lib/capture/markers";
import { ignoreAccount, ignorePreview } from "./lib/capture/account-removal";
import { planNumber } from "../contracts/plan-features";
import { createRateLimiter } from "./lib/rate-limit";
import { getSystemSettings } from "./lib/settings-cache";
import { captureActivity } from "./lib/capture/activity";
import { nudgeCaptureJobs, resumeAfterConsent } from "./lib/capture/ai-queue";
import { iosShortcutsFor } from "./lib/capture/ios-shortcuts";
import { answerOwnPair } from "./lib/capture/own-pairs";
import { answerAtmCash } from "./lib/capture/atm-cash";
import { atmCashSetting } from "./lib/capture/wallet-links";
import { answerSamePayment, samePaymentsOf } from "./lib/capture/same-payment";
import { answerPurposeQuestion, nextPurposeQuestion } from "./lib/capture/questions";
import { MOVEMENT_KINDS } from "../contracts/ledger-movement";

/** Where «مش بتاعي» starts: one of the person's accounts, a transaction from a bank message, or digits with their bank. */
const ignoreTargetInput = z.union([
  z.object({ walletId: z.number().int().positive() }),
  z.object({ expenseId: z.number().int().positive() }),
  z.object({ digits: z.string().trim().min(1).max(12), sourceSlug: z.string().trim().min(1).max(64).nullish() }),
]);

// A stolen session should not mint device tokens in bulk.
const deviceRegistrations = createRateLimiter(10, 3_600_000);

const ownerOf = (ctx: { user: { id: number; type: string } | null }) => ({ userId: ctx.user!.id, userType: ctx.user!.type });

export const captureRouter = router({
  nextQuestion: authedProcedure.mutation(({ ctx }) => nextPurposeQuestion(ownerOf(ctx))),
  answerQuestion: authedProcedure.input(z.object({ questionId: z.number().int().positive(), action: z.enum(["set", "keep", "skip"]),
    selectedPurpose: z.object({ category: z.string().min(1).max(64), sub: z.string().min(1).max(64) }).optional(),
    categoryId: z.string().max(60).optional(), subCategoryId: z.string().max(60).optional(), purpose: z.string().trim().min(1).max(200).optional(), movementKind: z.enum(MOVEMENT_KINDS).optional(), contactId: z.number().int().positive().nullable().optional(),
  }).refine((input) => input.action !== "set" || !!input.selectedPurpose || !!input.categoryId || !!input.purpose || !!input.movementKind, "اختار فئة أو اكتب الغرض من العملية.")).mutation(({ ctx, input }) => answerPurposeQuestion({ ...ownerOf(ctx), plan: ctx.user.plan }, input.questionId, input)),
  // The person is looking at their messages: what waits for the server is tried now (`nudgeCaptureJobs`).
  activity: authedProcedure.input(z.object({ limit: z.number().int().min(1).max(50).default(30) }).optional()).query(async ({ ctx, input }) => {
    await nudgeCaptureJobs(ownerOf(ctx));
    return captureActivity(ownerOf(ctx), input?.limit);
  }),
  // «ده تحويل بين حساباتك؟»: the person's answer for two legs of one move (decision 0063).
  answerOwnPair: authedProcedure.input(z.object({ expenseId: z.number().int().positive(), own: z.boolean() }))
    .mutation(({ ctx, input }) => answerOwnPair(ownerOf(ctx), input.expenseId, input.own)),
  /** Whether a withdrawal from a machine raises the person's cash (decision 0069): null until they answer once. */
  atmCash: authedProcedure.query(async ({ ctx }) => ({ on: await atmCashSetting(ownerOf(ctx)) })),
  answerAtmCash: authedProcedure.input(z.object({ on: z.boolean() }))
    .mutation(({ ctx, input }) => answerAtmCash(ownerOf(ctx), input.on)),
  // «دي نفس العملية؟»: one payment the person typed and the bank's message recorded, in either order (decision 0064).
  answerSamePayment: authedProcedure.input(z.object({ expenseId: z.number().int().positive(), same: z.boolean() }))
    .mutation(({ ctx, input }) => answerSamePayment(ownerOf(ctx), input.expenseId, input.same)),
  /** Of rows just saved, those the bank's message had recorded first: the saving screen asks about them. */
  samePayments: authedProcedure.input(z.object({ ids: z.array(z.number().int().positive()).min(1).max(100) }))
    .query(({ ctx, input }) => samePaymentsOf(ownerOf(ctx), input.ids)),
  // The ready-made iPhone shortcuts, the ones this person's banks need first (decision 0061).
  iosShortcuts: authedProcedure.query(({ ctx }) => iosShortcutsFor(ownerOf(ctx))),
  walletKind: authedProcedure.input(z.object({ walletId: z.number().int().positive() })).query(({ ctx, input }) => walletBalanceKind(ownerOf(ctx), input.walletId)),
  setWalletKind: authedProcedure.input(z.object({ walletId: z.number().int().positive(), kind: z.enum(CAPTURE_WALLET_KINDS) })).mutation(async ({ ctx, input }) => {
    await setWalletBalanceKind(ownerOf(ctx), input.walletId, input.kind);
    return { success: true };
  }),
  sources: authedProcedure.query(async () => {
    const catalog = await getCaptureCatalog();
    return { version: catalog.version, sources: sourcesForPhones(catalog) };
  }),

  /** Whether capture is open, what the user agreed to, and the consent text version the app must show. */
  status: authedProcedure
    .input(z.object({ platform: z.enum(["android", "ios"]).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const [companies, settings, usage] = await Promise.all([
        aiCompanies(),
        getSystemSettings(),
        captureUsageOf(ownerOf(ctx), ctx.user!.plan),
      ]);
      const consentTextVersion = CAPTURE_CONSENT_TEXT_VERSION;
      const consent = await captureConsentsOf(ownerOf(ctx), undefined, consentTextVersion);
      return { enabled: captureOpenFor(settings, ownerOf(ctx), input?.platform), mode: "automatic" as const,
        // The admin allows questions after saving; each user turns them on for themselves (`purpose_questions`).
        questionsEnabled: settings.capture_questions_enabled !== "false",
        walletTypesEnabled: settings.capture_financial_version === "cashflow-v1",
        // The samples consent is offered only while the admin keeps samples (v7 §8).
        samplesOffered: settings.capture_samples_enabled === "true",
        consent, consentTextVersion, companies, usage };
    }),

  /** The device token for this installation, shown once; registering the same installation again replaces it. */
  registerDevice: authedProcedure
    .input(
      z.object({
        platform: z.enum(["android", "ios"]),
        installationId: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/),
        label: z.string().max(80).optional(),
        appVersion: z.string().max(32).optional(),
        osVersion: z.string().max(32).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const owner = ownerOf(ctx);
      const settings = await getSystemSettings();
      if (!captureOpenFor(settings, owner, input.platform)) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "تسجيل رسايل البنك مش متاح دلوقتي" });
      }
      await deviceRegistrations.hit(`capture:register:${owner.userType}:${owner.userId}`);
      return registerCaptureDevice(owner, input, planNumber(settings, ctx.user!.plan, "capture_devices"));
    }),

  devices: authedProcedure.query(async ({ ctx }) => listCaptureDevices(ownerOf(ctx))),

  /** Cards and accounts seen in the user's messages with no wallet yet. */
  walletOffers: authedProcedure.query(async ({ ctx }) => walletOffers(ownerOf(ctx))),

  /** Adds the suggested wallet, or stops suggesting it. */
  answerWalletOffer: authedProcedure
    // An empty suffix: a wallet whose messages carry no digits (Vodafone Cash, InstaPay), offered by its source.
    .input(z.object({ sourceSlug: z.string().min(1).max(64), suffix: z.string().regex(/^(\d{3})?$/), accept: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      if (!input.accept) {
        await declineWalletOffer(ownerOf(ctx), input.sourceSlug, input.suffix);
        return { walletId: null };
      }
      const added = await acceptWalletOffer(ownerOf(ctx), input.sourceSlug, input.suffix);
      if (!added) throw new TRPCError({ code: "NOT_FOUND", message: "الاقتراح ده مش موجود" });
      return added;
    }),

  /** Forgets what capture keeps about the user and stops it on every phone; the ledger stays. */
  deleteMyData: authedProcedure.mutation(async ({ ctx }) => deleteMyCaptureData(ownerOf(ctx))),

  /** The cards and phrases the user asked capture to ignore. */
  ignored: authedProcedure.query(async ({ ctx }) => listCaptureMarkers(ownerOf(ctx))),

  /**
   * Ignores a card or account by its last digits, or a phrase, from one bank (`sourceSlug`) or any: matching messages
   * are dropped from now on. Digits with their past go through `ignoreTarget` and `ignoreAccount`.
   */
  ignore: authedProcedure
    .input(z.object({ kind: z.enum(CAPTURE_IGNORE_KINDS), value: z.string().trim().min(1).max(120), sourceSlug: z.string().trim().min(1).max(64).nullish() }))
    .mutation(async ({ ctx, input }) => {
      if (input.sourceSlug && !(await getCaptureCatalog()).sources.some((source) => source.slug === input.sourceSlug)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "اختار البنك من القايمة." });
      }
      return addCaptureMarker(ownerOf(ctx), input.kind, input.value, input.sourceSlug ?? null);
    }),

  /** What «مش بتاعي» would ignore (an account, a transaction's card, or digits with their bank) and what was recorded from it. */
  ignoreTarget: authedProcedure.input(ignoreTargetInput).query(async ({ ctx, input }) => ignorePreview(ownerOf(ctx), input)),

  /** Ignores that card from now on; with `removePast`, its recorded rows and its account go too (decision 0084). */
  ignoreAccount: authedProcedure
    .input(z.intersection(ignoreTargetInput, z.object({ removePast: z.boolean() })))
    .mutation(async ({ ctx, input }) => {
      const { removePast, ...target } = input;
      return ignoreAccount(ownerOf(ctx), target, removePast);
    }),

  unignore: authedProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await removeCaptureMarker(ownerOf(ctx), input.id);
    return { success: true };
  }),

  revokeDevice: authedProcedure.input(z.object({ deviceId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    if (!(await revokeCaptureDevice(ownerOf(ctx), input.deviceId))) {
      throw new TRPCError({ code: "NOT_FOUND", message: "الجهاز ده مش موجود" });
    }
    return { success: true };
  }),

  setConsent: authedProcedure
    .input(z.object({ scope: z.enum(CAPTURE_CONSENT_SCOPES), granted: z.boolean(), textVersion: z.string().min(1).max(20) }))
    .mutation(async ({ ctx, input }) => {
      if (input.granted && input.textVersion !== CAPTURE_CONSENT_TEXT_VERSION) {
        throw new TRPCError({ code: "CONFLICT", message: "نص الموافقة اتغير، حدّث التطبيق" });
      }
      await setCaptureConsent(ownerOf(ctx), input.scope, input.granted, input.textVersion);
      if (input.granted) await resumeAfterConsent(ownerOf(ctx));
      return captureConsentsOf(ownerOf(ctx));
    }),

  /** The captured transactions waiting for the user, newest first, with where each would be filed. */
  pending: authedProcedure.query(async ({ ctx }) => {
    // After an upgrade, what was held comes back here first.
    if ((await captureLimitOf(ctx.user!.plan)) === 0) await releaseHeldEvents(ownerOf(ctx));
    return pendingEvents(ownerOf(ctx));
  }),

  /**
   * The banks and kinds of message the user recorded as read three times in a row and was not asked about yet: the
   * app offers to record them on their own (decision 0030).
   */
  autoOffers: authedProcedure.query(async ({ ctx }) => {
    const catalog = await getCaptureCatalog();
    const offers = await autoOffers(ownerOf(ctx));
    return offers.map((offer) => {
      const source = catalog.sources.find((item) => item.slug === offer.sourceSlug);
      return { ...offer, sourceName: source ? { ar: source.nameAr, en: source.nameEn } : null };
    });
  }),

  /** The user's answer to an offer: record this bank and kind on their own from now on, or keep asking. */
  setAuto: authedProcedure
    .input(z.object({ sourceSlug: z.string().min(1).max(64), kind: z.string().min(1).max(32), enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      if (!(await setPairAuto(ownerOf(ctx), input.sourceSlug, input.kind, input.enabled))) {
        throw new TRPCError({ code: "NOT_FOUND", message: "مفيش عرض بالشكل ده" });
      }
      return { success: true };
    }),

  answer: authedProcedure
    .input(
      z.object({
        eventId: z.number().int().positive(),
        action: z.enum(CAPTURE_ACTIONS),
        categoryId: z.string().max(60).optional(),
        subCategoryId: z.string().max(60).optional(),
        amountEgp: z.number().positive().max(100_000_000).optional(),
        // Which way the money went, when the message did not say.
        direction: z.enum(["in", "out"]).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { eventId, ...answer } = input;
      return answerEvent(ownerOf(ctx), eventId, answer);
    }),
});
