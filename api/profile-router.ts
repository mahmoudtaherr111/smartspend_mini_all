import { createHash } from "node:crypto";
import { translateNotice } from "./lib/messages/translate";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, authedProcedure } from "./middleware";
import { db } from "./queries/connection";
import { lockLedgerOwner, moveContactEntriesInTx } from "./services/ledger-writer";
import { LOAN_CATEGORY, LOAN_SUBCATEGORY } from "./services/debt-ledger";
import { economicKindSql } from "./services/ledger-semantics";
import { mergeIdentityContact, removeIdentityContact } from "./lib/capture/identity-links";
import { getSystemSettings } from "./lib/settings-cache";
import {
  expenses,
  monthlyBehaviorSnapshots,
  onboardingQuestions,
  users,
  localUsers,
  userProfiles,
  inAppNotifications,
  pushSubscriptions,
  userContacts,
  scheduledCashflows,
  whatsappContacts,
} from "../db/schema";
import { eq, and, gte, lt, desc, sql, isNotNull, isNull, ne, or, inArray } from "drizzle-orm";
import { ADMIN_ALERT_URL } from "./services/admin-alerts";
import { readClient } from "./lib/client-platform";
import { getIncomingHeader } from "./lib/get-client-ip";
import { businessDateKey, shiftMonthKey } from "./lib/app-time";
import { financialMonthKeyForDay, reportPeriod } from "./services/financial-month";
import { firstRecordedDay } from "./services/finance-semantic-layer/money-picture";

import {
  getSmartProfile,
  recordProfileLearningEvent,
  saveSmartProfile,
  updateSmartProfile,
  getUserContacts,
  addDynamicContact,
  contactNamed,
} from "./services/user-profile-service";
import {
  ADAPTIVE_ONBOARDING_QUESTIONS,
  applyOnboardingAnswer,
  namedPeopleOfAnswer,
  getNextOnboardingQuestion,
  readOnboardingAnswer,
} from "./services/adaptive-question-engine";
import { profileField } from "../contracts/profile-fields";
import { buildBehaviorSnapshot } from "./services/lifestyle-inference-engine";
import { bumpFinanceCacheGen } from "./services/finance-semantic-layer";
import { cleanPhoneNumber, comparePassword, readInstallationId, validatePhone } from "./local-auth-utils";
import { executeSlidingWindowRateLimit } from "./lib/redis-client";
import { purgeUserData } from "./services/user-purge-service";
import { isAccountDeletionConfirmed } from "../contracts/account-deletion";
import {
  confirmPhoneChallenge,
  consumePhoneChallenge,
  readPhoneChallenge,
  sendPhoneVerificationCode,
  startPhoneChallenge,
} from "./services/phone-challenge";
import { forgetPasswordReset, releaseUnprovedNumber, tellNumberReleased } from "./services/account-security";
import { invalidatePrincipal } from "./lib/access-control";
import { validateBusinessOwnership } from "./lib/ownership-guard";
import { assertSafePublicHttpsUrl, isBrowserPushHost } from "./lib/ssrf-guard";


const UNFIT_ANSWER = {
  egp: "اكتب المبلغ بالأرقام بس، زي 15000.",
  day: "اكتب يوم من 1 لـ 31، أو اختار «مافيش يوم ثابت».",
  text: "اكتب شغلك في كلمة أو اتنين.",
} as const;
const ONLY_PHONE_ACCOUNTS = "تغيير الرقم متاح لحسابات رقم التليفون بس.";
const NUMBER_TAKEN = "الرقم ده مسجّل لحساب تاني.";
/** Sent with PRECONDITION_FAILED, which is how the app knows to ask before moving the number. */
const NUMBER_ON_ANOTHER_ACCOUNT =
  "الرقم ده على حساب تاني. لو الحساب التاني بتاعك، ادخل بيه وهتلاقي مصاريفه زي ما هي.";

// ─── Strict Profile Validation Schemas (Eliminating z.any() wildcards) ───

export const safePrimitiveSchema = z.union([
  z.string().max(500),
  z.number().finite(),
  z.boolean(),
]);

export const safeArraySchema = z.array(z.string().max(200)).max(50);

// null clears a field: the smart profile settings screen sends null for every value left empty.
export const safeProfileValueSchema = z.union([
  safePrimitiveSchema,
  safeArraySchema,
  z.null(),
]);

export const safeProfileSectionSchema = z
  .record(
    z.string().min(1).max(80).regex(/^[a-zA-Z0-9_-]+$/, "مفتاح غير صالح"),
    safeProfileValueSchema,
  )
  .refine((obj) => Object.keys(obj).length <= 100, "تجاوز الحد الأقصى لعدد العناصر");

export const onboardingAnswerSchema = z.object({
  value: safeProfileValueSchema.optional(),
  skipped: z.boolean().optional(),
  answeredAt: z.string().max(50).optional(),
  updatedAt: z.string().max(50).optional(),
});

export const StrictBasicInfoSchema = z
  .object({
    ageRange: z.enum(["18-24", "25-34", "35-44", "45-54", "55+"]).optional(),
    occupation: z.string().max(100).optional(),
    city: z.string().max(50).optional(),
    maritalStatus: z.enum(["single", "married", "prefer_not_to_say"]).optional(),
    dependentsCount: z.number().int().min(0).max(20).optional(),
  })
  .strict();

export const StrictFinancialInfoSchema = z
  .object({
    primaryIncomeSource: z.enum(["salary", "freelance", "business", "investments", "other"]).optional(),
    incomeBracket: z.string().max(50).optional(),
    primaryGoal: z.enum([
      "save_money",
      "reduce_spending",
      "pay_debt",
      "organize_expenses",
      "track_income",
      "manage_business",
    ]).optional(),
    hasEmergencyFund: z.boolean().optional(),
    budgetingExperience: z.enum(["beginner", "intermediate", "advanced"]).optional(),
  })
  .strict();

/** The name and the avatar. A phone number changes only through `requestPhoneChange` and `confirmPhoneChange`. */
export const StrictProfileUpdateSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    avatar: z.string().max(200).optional(),
  })
  .strict();

export const smartProfilePatchSchema = z.object({
  basicInfo: z.union([StrictBasicInfoSchema, safeProfileSectionSchema]).optional(),
  financialInfo: z.union([StrictFinancialInfoSchema, safeProfileSectionSchema]).optional(),
  lifestyleInfo: safeProfileSectionSchema.optional(),
  onboardingAnswers: z.record(z.string().max(80), onboardingAnswerSchema).optional(),
  aiInferredAttributes: safeProfileSectionSchema.optional(),
  preferences: safeProfileSectionSchema.optional(),
  avatarId: z.string().max(100).nullable().optional(),
  profileCompleted: z.boolean().optional(),
});


/** Reads one of the person's months, payday to payday when they have one; without `requested`, the last one that closed. */
export async function refreshMonthlyInferences(
  userId: number,
  userType: string,
  requested?: string,
) {
  const profile = await getSmartProfile(userId, userType);
  const salaryDay = Number((profile.financialInfo as { salaryDay?: unknown }).salaryDay) || 0;
  const today = businessDateKey(new Date());
  const month = requested ?? shiftMonthKey(financialMonthKeyForDay(today, salaryDay), -1);
  const { current, previous } = reportPeriod(month, salaryDay);

  const [items, previousItems, firstDay] = await Promise.all([
    db
      .select()
      .from(expenses)
      .where(
        and(
          eq(expenses.userId, userId),
          eq(expenses.userType, userType),
          or(isNull(expenses.businessId), eq(expenses.businessId, 0)),
          eq(expenses.status, "confirmed"),
          gte(expenses.date, current.startUtc),
          lt(expenses.date, current.endUtc),
        ),
      ),
    db
      .select()
      .from(expenses)
      .where(
        and(
          eq(expenses.userId, userId),
          eq(expenses.userType, userType),
          or(isNull(expenses.businessId), eq(expenses.businessId, 0)),
          eq(expenses.status, "confirmed"),
          gte(expenses.date, previous.startUtc),
          lt(expenses.date, previous.endUtc),
        ),
      ),
    firstRecordedDay({ userId, userType }),
  ]);

  const comparePrevious = Boolean(firstDay && firstDay <= previous.startDay);
  const snapshot = buildBehaviorSnapshot(items, previousItems, profile, { comparePrevious, finished: today > current.endDay });
  const previousAttributes = profile.aiInferredAttributes;
  const nextProfile = {
    ...profile,
    aiInferredAttributes: {
      ...profile.aiInferredAttributes,
      ...snapshot.inferredAttributes,
    },
    lastAiRefreshAt: new Date(),
  };

  await saveSmartProfile(userId, userType, nextProfile);
  await db
    .insert(monthlyBehaviorSnapshots)
    .values({
      userId,
      userType,
      month,
      totalIncome: snapshot.totalIncome.toString(),
      totalExpense: snapshot.totalExpense.toString(),
      netFlow: snapshot.netFlow.toString(),
      topCategories: snapshot.topCategories.slice(0, 10),
      topSubCategories: snapshot.topSubCategories.slice(0, 10),
      spendingByDay: snapshot.spendingByDay,
      spendingByWeekday: snapshot.spendingByWeekday,
      behaviorFlags: snapshot.behaviorFlags,
      inferredAttributes: snapshot.inferredAttributes,
    })
    .onDuplicateKeyUpdate({
      set: {
        totalIncome: snapshot.totalIncome.toString(),
        totalExpense: snapshot.totalExpense.toString(),
        netFlow: snapshot.netFlow.toString(),
        topCategories: snapshot.topCategories.slice(0, 10),
        topSubCategories: snapshot.topSubCategories.slice(0, 10),
        spendingByDay: snapshot.spendingByDay,
        spendingByWeekday: snapshot.spendingByWeekday,
        behaviorFlags: snapshot.behaviorFlags,
        inferredAttributes: snapshot.inferredAttributes,
      },
    })
    .catch((err) => {
      console.warn("[refreshMonthlyInferences] Failed to save behavior snapshot:", err);
    });

  await recordProfileLearningEvent({
    userId,
    userType,
    eventType: "manual_refresh",
    previousAttributes,
    newAttributes: snapshot.inferredAttributes,
    metadata: { month, transactionCount: items.length },
  });

  return { profile: nextProfile, snapshot };
}

export const profileRouter = router({
  // The owner deletes the account and everything it holds, from the app: the app stores require it, and the
  // profile used to send people to Support for it. A phone account also gives its password, so a session left open
  // on someone else's phone cannot delete it.
  deleteMyAccount: authedProcedure
    .input(
      z.object({
        confirmation: z.string().max(60),
        password: z.string().max(200).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.user.id;
      const userType = ctx.user.type === "local" ? "local" : "oauth";
      if (!isAccountDeletionConfirmed(input.confirmation)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "اكتب «احذف حسابي» عشان نتأكد إنك عايز تحذفه." });
      }
      if (ctx.user.role === "admin") {
        // The console's last admin must not lock everyone out by accident.
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "حساب الإدارة مينفعش يتحذف من هنا. اطلب من مدير تاني يحذفه من لوحة الإدارة.",
        });
      }
      if (userType === "local") {
        const attempts = await executeSlidingWindowRateLimit(`account-delete:${userId}`, 5, 15 * 60_000);
        if (!attempts.allowed) {
          throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "جربت كتير. استنى ربع ساعة وجرّب تاني." });
        }
        const [row] = await db
          .select({ password: localUsers.password })
          .from(localUsers)
          .where(eq(localUsers.id, userId))
          .limit(1);
        if (!row || !input.password || !(await comparePassword(input.password, row.password))) {
          // Not UNAUTHORIZED: the app reads that as a session that ended and signs the person out.
          throw new TRPCError({ code: "BAD_REQUEST", message: "الباسورد مش صح." });
        }
      }

      await db.transaction(async (tx) => {
        await purgeUserData(tx, userId, userType);
      });
      // As for an admin deletion: a principal resolved a minute ago would keep answering for the deleted account.
      await invalidatePrincipal(userType, userId);
      if (ctx.resHeaders) {
        ctx.resHeaders.append("Set-Cookie", "google_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax");
        ctx.resHeaders.append("Set-Cookie", "smartspend_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax");
      }
      return { success: true };
    }),

  getMyProfile: authedProcedure.query(async ({ ctx }) => {
    const profile = await db
      .select()
      .from(userProfiles)
      .where(
        and(
          eq(userProfiles.userId, ctx.user.id),
          eq(userProfiles.userType, ctx.user.type),
        ),
      )
      .limit(1);
    return profile[0] || { profileCompleted: false };
  }),

  getSmartProfile: authedProcedure.query(async ({ ctx }) => {
    return await getSmartProfile(ctx.user.id, ctx.user.type);
  }),

  updateProfile: authedProcedure
    .input(
      z.object({
        monthlyIncome: z.number().optional(),
        financialGoal: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Keep the structured smart profile and legacy columns in sync so AI reports
      // and older mobile builds never disagree on monthly income or goal.
      const financialPatch: Record<string, unknown> = {};
      if (input.monthlyIncome !== undefined) {
        financialPatch.averageMonthlyIncome = input.monthlyIncome;
      }
      if (input.financialGoal !== undefined) {
        financialPatch.primaryGoal = input.financialGoal;
      }
      await updateSmartProfile(ctx.user.id, ctx.user.type, {
        ...(Object.keys(financialPatch).length > 0 ? { financialInfo: financialPatch } : {}),
        profileCompleted: true,
      });
      await db
        .update(userProfiles)
        .set({ lastAskedAt: new Date() })
        .where(
          and(
            eq(userProfiles.userId, ctx.user.id),
            eq(userProfiles.userType, ctx.user.type),
          ),
        );
      await bumpFinanceCacheGen(ctx.user.id, ctx.user.type).catch(() => {});
      return { success: true };
    }),

  getQuestions: authedProcedure.query(async () => {
    const dbQuestions = await db
      .select()
      .from(onboardingQuestions)
      .where(eq(onboardingQuestions.isActive, true))
      .orderBy(onboardingQuestions.sortOrder);
    return dbQuestions.length > 0 ? dbQuestions : ADAPTIVE_ONBOARDING_QUESTIONS;
  }),

  updateSmartProfile: authedProcedure
    .input(smartProfilePatchSchema)
    .mutation(async ({ ctx, input }) => {
      const profile = await updateSmartProfile(
        ctx.user.id,
        ctx.user.type,
        input,
      );
      if (input.financialInfo || input.preferences) {
        await bumpFinanceCacheGen(ctx.user.id, ctx.user.type).catch(() => {});
      }
      return { success: true, profile };
    }),

  getNextOnboardingQuestion: authedProcedure.query(async ({ ctx }) => {
    const profile = await getSmartProfile(ctx.user.id, ctx.user.type);
    const nextQ = getNextOnboardingQuestion(profile.onboardingAnswers);

    console.log(
      `[getNextOnboardingQuestion] user=${ctx.user.id}, answered=${Object.keys(profile.onboardingAnswers).length}, profileCompleted=${profile.profileCompleted}, nextQ=${nextQ?.key || "DONE"}`,
    );

    // Get lastAskedAt from DB for cooldown check on frontend
    let lastAskedAt: string | null = null;
    try {
      const rows = await db
        .select({ lastAskedAt: userProfiles.lastAskedAt })
        .from(userProfiles)
        .where(
          and(
            eq(userProfiles.userId, ctx.user.id),
            eq(userProfiles.userType, ctx.user.type),
          ),
        )
        .limit(1);
      lastAskedAt = rows[0]?.lastAskedAt?.toISOString() || null;
    } catch {
      // Ignore lastAskedAt fetch errors
    }

    // The question as the interface language words it, with what the app needs to draw its answers.
    const field = nextQ ? profileField(nextQ.key) : undefined;
    const lang = ctx.language ?? "ar";
    return {
      question: nextQ && field
        ? {
            ...nextQ,
            text: field.question[lang],
            subtitle: field.why[lang],
            unit: field.unit,
            choices: [...field.quickChoices, ...(field.noneChoice ? [field.noneChoice] : [])].map((choice) => ({
              value: choice.value,
              label: choice.label[lang],
            })),
          }
        : nextQ,
      profileCompleted: profile.profileCompleted && !nextQ,
      lastAskedAt,
    };
  }),

  // Dismiss onboarding card — updates lastAskedAt for 24h cooldown
  dismissOnboarding: authedProcedure.mutation(async ({ ctx }) => {
    const now = new Date();
    await db
      .insert(userProfiles)
      .values({
        userId: ctx.user.id,
        userType: ctx.user.type,
        lastAskedAt: now,
      })
      .onDuplicateKeyUpdate({
        set: { lastAskedAt: now },
      });
    return { success: true };
  }),

  submitOnboardingAnswer: authedProcedure
    .input(
      z.object({
        key: z.string().min(1).max(80).regex(/^[a-zA-Z0-9_-]+$/),
        value: safeProfileValueSchema.optional(),
        skipped: z.boolean().default(false),
        // Frontend sends ALL accumulated answers so far — this is the resilience layer.
        // Even if the DB failed to persist previous answers, these are the source of truth.
        accumulatedAnswers: z.record(z.string().max(80), onboardingAnswerSchema).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const profile = await getSmartProfile(ctx.user.id, ctx.user.type);

      // CRITICAL FIX: Merge frontend-accumulated answers into the profile BEFORE applying the new one.
      // This ensures that even if previous DB saves lost the onboardingAnswers,
      // we reconstruct the full state from the frontend's local copy.
      if (
        input.accumulatedAnswers &&
        Object.keys(input.accumulatedAnswers).length > 0
      ) {
        for (const [aKey, aVal] of Object.entries(input.accumulatedAnswers)) {
          if (aKey !== input.key && aVal && !profile.onboardingAnswers[aKey]) {
            profile.onboardingAnswers[aKey] = aVal as any;
          }
        }
      }

      const field = profileField(input.key);
      if (field && !input.skipped && readOnboardingAnswer(input.key, input.value) === null) {
        throw new TRPCError({ code: "BAD_REQUEST", message: UNFIT_ANSWER[field.unit] });
      }

      const nextProfile = applyOnboardingAnswer(
        profile,
        input.key,
        input.value,
        input.skipped,
      );

      console.log(
        `[submitOnboardingAnswer] key=${input.key}, total answers=${Object.keys(nextProfile.onboardingAnswers).length}, keys=[${Object.keys(nextProfile.onboardingAnswers).join(",")}]`,
      );

      await saveSmartProfile(ctx.user.id, ctx.user.type, nextProfile);
      // Names given here are people the classifier should already know.
      if (!input.skipped) {
        for (const person of namedPeopleOfAnswer(input.key, input.value)) {
          await addDynamicContact(ctx.user.id, ctx.user.type, person.name, person.relationship).catch(() => null);
        }
      }
      return {
        success: true,
        profile: nextProfile,
        nextQuestion: getNextOnboardingQuestion(nextProfile.onboardingAnswers),
        // Send back all answers so frontend can accumulate them
        allAnswers: nextProfile.onboardingAnswers,
      };
    }),

  refreshInferences: authedProcedure
    .input(
      z
        .object({
          month: z
            .string()
            .regex(/^\d{4}-\d{2}$/)
            .optional(),
        })
        .optional(),
    )
    .mutation(async ({ ctx, input }) => {
      const result = await refreshMonthlyInferences(ctx.user.id, ctx.user.type, input?.month);
      return { success: true, ...result };
    }),

  /**
   * Starts moving a phone account to a new number: a code goes to the new number's WhatsApp, as for a sign-up
   * (decision 0038). The proof is required whatever the sign-up verification switch says.
   */
  requestPhoneChange: authedProcedure
    .input(
      z.object({
        newPhone: z.string().regex(/^01[0125]\d{8}$/, "رقم هاتف مصري غير صحيح"),
        turnstileToken: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.user.type !== "local") throw new TRPCError({ code: "BAD_REQUEST", message: ONLY_PHONE_ACCOUNTS });

      const clean = cleanPhoneNumber(input.newPhone);
      const validation = validatePhone(clean);
      if (!validation.valid) throw new TRPCError({ code: "BAD_REQUEST", message: validation.message });

      const existing = await db.query.localUsers.findFirst({ where: eq(localUsers.phone, clean) });
      if (existing && existing.id !== ctx.user.id && existing.phoneVerifiedAt !== null) {
        throw new TRPCError({ code: "CONFLICT", message: NUMBER_TAKEN });
      }

      return sendPhoneVerificationCode({
        phone: clean,
        clientIp: ctx.ip,
        owner: { userId: ctx.user.id, userType: "local" },
        turnstileToken: input.turnstileToken,
        startChallenge: startPhoneChallenge,
      });
    }),

  /** The code from the new number's WhatsApp, typed back: the account moves to that number, once. */
  confirmPhoneChange: authedProcedure
    .input(
      z.object({
        verificationTicket: z.string().min(1).max(200),
        code: z.string().trim().regex(/^[0-9٠-٩]{6}$/, "الكود 6 أرقام"),
        /** The person was told the number is on another account, and said to move it here. */
        takeNumber: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.user.type !== "local") throw new TRPCError({ code: "BAD_REQUEST", message: ONLY_PHONE_ACCOUNTS });

      const code = input.code.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660));
      const { outcome, attemptsLeft } = await confirmPhoneChallenge(input.verificationTicket, code);
      if (outcome === "wrong") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: attemptsLeft === 1 ? "الكود غلط. فاضل محاولة واحدة." : `الكود غلط. فاضل ${attemptsLeft} محاولات.`,
        });
      }
      if (outcome !== "verified") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: outcome === "closed" ? "جربت كتير بكود غلط. اطلب كود جديد." : "الكود انتهى. اطلب كود جديد.",
        });
      }
      const challenge = await readPhoneChallenge(input.verificationTicket);
      if (!challenge) throw new TRPCError({ code: "BAD_REQUEST", message: "الكود انتهى. اطلب كود جديد." });

      // The proof is spent in the transaction that moves the number; a proved number taken meanwhile gives it back.
      let reclaimedUserId: number | null = null;
      await db.transaction(async (tx) => {
        const current = await tx.query.localUsers.findFirst({ where: eq(localUsers.id, ctx.user.id) });
        const taken = await tx.query.localUsers.findFirst({ where: eq(localUsers.phone, challenge.phone) });
        if (taken && taken.id !== ctx.user.id) {
          if (taken.phoneVerifiedAt !== null) throw new TRPCError({ code: "CONFLICT", message: NUMBER_TAKEN });
          if (!input.takeNumber) throw new TRPCError({ code: "PRECONDITION_FAILED", message: NUMBER_ON_ANOTHER_ACCOUNT });
          reclaimedUserId = taken.id;
        }
        if (!(await consumePhoneChallenge(challenge, { tx }))) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "الكود ده اتستخدم قبل كده. اطلب كود جديد." });
        }
        if (reclaimedUserId !== null) {
          await releaseUnprovedNumber(tx, reclaimedUserId);
        }
        await tx
          .update(localUsers)
          .set({ phone: challenge.phone, phoneVerifiedAt: new Date() })
          .where(eq(localUsers.id, ctx.user.id));
        // Clear any unlinked WhatsApp identity (or one bound to the old number) so the old number's owner is not kept on this account.
        const oldIntl = current?.phone?.startsWith("0") ? `2${current.phone}` : current?.phone ?? null;
        await tx
          .update(whatsappContacts)
          .set({ bsuid: null, waNumber: null, linkedAt: null, updatedAt: new Date() })
          .where(
            and(
              eq(whatsappContacts.userId, ctx.user.id),
              eq(whatsappContacts.userType, "local"),
              oldIntl ? or(isNull(whatsappContacts.linkedAt), eq(whatsappContacts.waNumber, oldIntl)) : isNull(whatsappContacts.linkedAt),
            ),
          );
      });

      // The phone is part of the cached principal, so the cache has to resolve again.
      await invalidatePrincipal("local", ctx.user.id);
      await forgetPasswordReset(ctx.user.id);
      if (reclaimedUserId !== null) {
        await invalidatePrincipal("local", reclaimedUserId);
        await tellNumberReleased(reclaimedUserId);
      }
      return { success: true, phone: challenge.phone };
    }),

  updateUserInfo: authedProcedure
    .input(StrictProfileUpdateSchema)
    .mutation(async ({ ctx, input }) => {
      if (ctx.user.type === "oauth") {
        const updates: any = {};
        if (input.name) updates.name = input.name;
        if (input.avatar !== undefined) updates.avatar = input.avatar;
        if (Object.keys(updates).length > 0) {
          await db.update(users).set(updates).where(eq(users.id, ctx.user.id));
        }
      } else {
        const updates: any = {};
        if (input.name) updates.name = input.name;
        if (input.avatar !== undefined) updates.avatar = input.avatar;
        if (Object.keys(updates).length > 0) {
          await db
            .update(localUsers)
            .set(updates)
            .where(eq(localUsers.id, ctx.user.id));
        }
      }
      return { success: true };
    }),

  // ─── Save Push Subscription ───
  savePushSubscription: authedProcedure
    .input(
      z.object({
        endpoint: z.string().max(2048).optional(),
        p256dh: z.string().max(512).optional(),
        auth: z.string().max(512).optional(),
        fcmToken: z.string().max(512).optional(),
        deviceType: z.string().max(32).optional().default("web"),
        installationId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const fcmToken = input.fcmToken?.trim() || undefined;
      const endpoint = input.endpoint?.trim() || undefined;
      const p256dh = input.p256dh?.trim() || undefined;
      const auth = input.auth?.trim() || undefined;
      const installationId = input.installationId ?? readInstallationId(ctx.req) ?? null;
      if (!fcmToken && !endpoint) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Missing push subscription endpoint or device token",
        });
      }
      if (endpoint) {
        if (!p256dh || !auth) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Web push subscriptions require p256dh and auth keys",
          });
        }
        try {
          const url = await assertSafePublicHttpsUrl(endpoint);
          // Browsers only hand out endpoints of their own push services; anything else is not a subscription,
          // and a host checked once by DNS could point inside our network by the time a notification is sent.
          if (!isBrowserPushHost(url.hostname)) throw new Error("not a browser push service");
        } catch {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Invalid push subscription endpoint",
          });
        }
      }

      // One row per device, found by the hash of its token (or endpoint) through a unique index. An endpoint sent
      // beside a token is looked up too, so it cannot be used to take over someone else's browser.
      const hashOf = (value: string) => createHash("sha256").update(value).digest("hex");
      const tokenHash = hashOf((fcmToken ?? endpoint)!);
      const hashes = fcmToken && endpoint ? [tokenHash, hashOf(endpoint)] : [tokenHash];
      // The app's version, from the user agent every build of the app sends; the web has none.
      const appVersion = ctx.req ? readClient(getIncomingHeader(ctx.req, "user-agent")).version?.slice(0, 32) ?? undefined : undefined;
      const now = new Date();
      const existing = await db
        .select()
        .from(pushSubscriptions)
        .where(inArray(pushSubscriptions.tokenHash, hashes))
        .limit(hashes.length);

      const assertCanClaimRow = (row: typeof pushSubscriptions.$inferSelect) => {
        const isSameOwner =
          row.userId === ctx.user.id && row.userType === ctx.user.type;
        if (isSameOwner) return;
        // For web push endpoints, require matching client-held encryption keys to prove
        // browser possession before reassigning ownership (prevents cross-user hijack).
        if (
          row.endpoint &&
          (!p256dh || !auth || row.p256dh !== p256dh || row.auth !== auth)
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Push subscription endpoint belongs to another session",
          });
        }
      };

      for (const row of existing) assertCanClaimRow(row);
      const target = existing.find((row) => row.tokenHash === tokenHash);

      if (!target) {
        await db
          .insert(pushSubscriptions)
          .values({
            userId: ctx.user.id as number,
            userType: ctx.user.type,
            endpoint: endpoint || null,
            p256dh: p256dh || null,
            auth: auth || null,
            fcmToken: fcmToken || null,
            deviceType: input.deviceType || "web",
            tokenHash,
            installationId,
            appVersion: appVersion ?? null,
            lastSeenAt: now,
          })
          // Two registrations of one device racing: the second only says the device is still there.
          .onDuplicateKeyUpdate({ set: { lastSeenAt: now, ...(installationId ? { installationId } : {}) } });
      } else {
        // Every registration says the device is alive (Firebase's staleness signal); it also moves a phone's token
        // to whoever signed in on it now.
        await db
          .update(pushSubscriptions)
          .set({
            userId: ctx.user.id as number,
            userType: ctx.user.type,
            p256dh: p256dh ?? target.p256dh,
            auth: auth ?? target.auth,
            deviceType: input.deviceType || target.deviceType,
            installationId: installationId ?? target.installationId,
            appVersion: appVersion ?? target.appVersion,
            lastSeenAt: now,
          })
          .where(eq(pushSubscriptions.id, target.id));
      }
      return { success: true };
    }),

  // ─── Get In-App Notifications (The Bell) ───
  getInAppNotifications: authedProcedure.query(async ({ ctx }) => {
    // Stored in the words they were written in; the app reads them in its own language (decision 0088).
    const inLanguage = <T extends { title: string; body: string }>(rows: T[]) =>
      rows.map((row) => translateNotice(row, ctx.language ?? "ar"));
    const ownerScope = and(
      eq(inAppNotifications.userId, ctx.user.id as number),
      eq(inAppNotifications.userType, ctx.user.type),
    );
    const nonAdminFilter = or(
      isNull(inAppNotifications.actionUrl),
      ne(inAppNotifications.actionUrl, ADMIN_ALERT_URL),
    );

    if (ctx.user.role !== "admin") {
      return inLanguage(await db
        .select()
        .from(inAppNotifications)
        .where(and(ownerScope, nonAdminFilter))
        .orderBy(desc(inAppNotifications.createdAt))
        .limit(50));
    }

    // Admins see both their own user notifications and admin alerts, without a burst of
    // operational alerts evicting personal finance notifications from the 50-row cap.
    const [personal, adminAlerts] = await Promise.all([
      db
        .select()
        .from(inAppNotifications)
        .where(and(ownerScope, nonAdminFilter))
        .orderBy(desc(inAppNotifications.createdAt))
        .limit(50),
      db
        .select()
        .from(inAppNotifications)
        .where(and(ownerScope, eq(inAppNotifications.actionUrl, ADMIN_ALERT_URL)))
        .orderBy(desc(inAppNotifications.createdAt))
        .limit(30),
    ]);

    return [...inLanguage(personal), ...adminAlerts].sort((a, b) => {
      const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return timeB - timeA;
    });
  }),

  markInAppNotificationRead: authedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await db.update(inAppNotifications)
        .set({ isRead: true })
        .where(and(
          eq(inAppNotifications.id, input.id),
          eq(inAppNotifications.userId, ctx.user.id as number),
          eq(inAppNotifications.userType, ctx.user.type)
        ));
      return { success: true };
    }),

  markAllInAppNotificationsRead: authedProcedure.mutation(async ({ ctx }) => {
    await db.update(inAppNotifications)
      .set({ isRead: true })
      .where(and(
        eq(inAppNotifications.userId, ctx.user.id as number),
        eq(inAppNotifications.userType, ctx.user.type),
        eq(inAppNotifications.isRead, false),
      ));
    return { success: true };
  }),

  // ─── People Management (People Hub) ───

  listContacts: authedProcedure
    .input(z.object({
      filter: z.enum(["all", "personal", "business", "silenced"]).default("all"),
      search: z.string().optional(),
    }).optional())
    .query(async ({ ctx, input }) => {
      const filter = input?.filter || "all";
      const search = input?.search;

      let query = db
        .select({
          id: userContacts.id,
          name: userContacts.name,
          relation: userContacts.relation,
          contactType: userContacts.contactType,
          businessId: userContacts.businessId,
          isSilenced: userContacts.isSilenced,
          transactionCount: userContacts.transactionCount,
          createdAt: userContacts.createdAt,
        })
        .from(userContacts)
        .where(and(
          eq(userContacts.userId, ctx.user.id as number),
          eq(userContacts.userType, ctx.user.type),
          isNull(userContacts.archivedAt),
        ));

      const rows = await query;
      // `transactionCount` is a cache for sorting and offline display, never
      // the source of truth. Calculate it from the canonical expense relation
      // so old stale counters cannot mislead the user.
      const counts = await db
        .select({
          contactId: expenses.contactId,
          total: sql<number>`COUNT(*)`,
        })
        .from(expenses)
        .where(and(
          eq(expenses.userId, ctx.user.id as number),
          eq(expenses.userType, ctx.user.type),
          isNotNull(expenses.contactId),
        ))
        .groupBy(expenses.contactId);
      const countByContactId = new Map(
        counts.map((row) => [row.contactId, Number(row.total || 0)]),
      );
      const rowsWithCounts = rows.map((row) => ({
        ...row,
        transactionCount: countByContactId.get(row.id) || 0,
      }));

      let filtered = rowsWithCounts;
      if (filter === "personal") {
        filtered = rowsWithCounts.filter(r => r.contactType === "personal" && !r.isSilenced);
      } else if (filter === "business") {
        filtered = rowsWithCounts.filter(r => r.contactType !== "personal");
      } else if (filter === "silenced") {
        filtered = rowsWithCounts.filter(r => r.isSilenced);
      }

      if (search && search.trim().length > 0) {
        const q = search.trim().toLowerCase();
        filtered = filtered.filter(r =>
          r.name.toLowerCase().includes(q) ||
          (r.relation || "").toLowerCase().includes(q)
        );
      }

      return { contacts: filtered };
    }),

  addContact: authedProcedure
    .input(z.object({
      name: z.string().min(1).max(255),
      relation: z.string().max(100).optional(),
      contactType: z.enum(["personal", "business_supplier", "business_customer", "business_employee"]).default("personal"),
      businessId: z.number().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      // One person however the name is spelled: «احمد» is the أحمد already there, or the one deleted with loans open.
      const existing = await contactNamed(ctx.user.id as number, ctx.user.type, input.name);
      if (existing && !existing.archivedAt) {
        throw new TRPCError({ code: "CONFLICT", message: "شخص بنفس الاسم موجود بالفعل" });
      }

      if (input.businessId) {
        const isOwner = await validateBusinessOwnership(
          ctx.user.id as number,
          input.businessId,
          ctx.user.type,
        );
        if (!isOwner) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "المشروع المحدد غير موجود أو لا تملك صلاحية الوصول إليه",
          });
        }
      }

      // Someone deleted while they had loans comes back as themselves, with what was between you.
      if (existing) {
        await db.update(userContacts).set({
          name: input.name, relation: input.relation || null, contactType: input.contactType, businessId: input.businessId || null, isSilenced: false, archivedAt: null,
        }).where(and(eq(userContacts.id, existing.id), eq(userContacts.userId, ctx.user.id as number), eq(userContacts.userType, ctx.user.type)));
        await bumpFinanceCacheGen(ctx.user.id as number, ctx.user.type as "oauth" | "local");
        return { id: existing.id, success: true };
      }

      const [result] = await db.insert(userContacts).values({
        userId: ctx.user.id as number,
        userType: ctx.user.type,
        name: input.name,
        relation: input.relation || null,
        contactType: input.contactType,
        businessId: input.businessId || null,
        isSilenced: false,
      });
      await bumpFinanceCacheGen(ctx.user.id as number, ctx.user.type as "oauth" | "local");

      return { id: result.insertId, success: true };
    }),

  updateContact: authedProcedure
    .input(z.object({
      id: z.number(),
      name: z.string().min(1).max(255).optional(),
      relation: z.string().max(100).optional(),
      contactType: z.enum(["personal", "business_supplier", "business_customer", "business_employee"]).optional(),
      businessId: z.number().nullable().optional(),
      isSilenced: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      if (input.businessId) {
        const isOwner = await validateBusinessOwnership(
          ctx.user.id as number,
          input.businessId,
          ctx.user.type,
        );
        if (!isOwner) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "المشروع المحدد غير موجود أو لا تملك صلاحية الوصول إليه",
          });
        }
      }

      const [existing] = await db
        .select({ id: userContacts.id })
        .from(userContacts)
        .where(and(
          eq(userContacts.id, input.id),
          eq(userContacts.userId, ctx.user.id as number),
          eq(userContacts.userType, ctx.user.type),
        ))
        .limit(1);

      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "جهة الاتصال غير موجودة",
        });
      }

      const { id, ...updates } = input;
      const cleanUpdates = Object.fromEntries(
        Object.entries(updates).filter(([, v]) => v !== undefined),
      );

      if (Object.keys(cleanUpdates).length > 0) {
        await db
          .update(userContacts)
          .set(cleanUpdates)
          .where(and(
            eq(userContacts.id, id),
            eq(userContacts.userId, ctx.user.id as number),
            eq(userContacts.userType, ctx.user.type),
          ));
        await bumpFinanceCacheGen(ctx.user.id as number, ctx.user.type as "oauth" | "local");
      }

      return { success: true };
    }),

  deleteContact: authedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const [contactToDelete] = await db
        .select()
        .from(userContacts)
        .where(and(
          eq(userContacts.id, input.id),
          eq(userContacts.userId, ctx.user.id as number),
          eq(userContacts.userType, ctx.user.type),
        ));

      if (!contactToDelete) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "جهة الاتصال غير موجودة",
        });
      }

      if (contactToDelete?.name) {
        try {
          const [userProfile] = await db
            .select()
            .from(userProfiles)
            .where(and(
              eq(userProfiles.userId, ctx.user.id as number),
              eq(userProfiles.userType, ctx.user.type),
            ));
          if (userProfile && userProfile.lifestyleInfo) {
            const lifestyle = userProfile.lifestyleInfo as Record<string, any>;
            const target = contactToDelete.name.trim();
            let changed = false;
            const scrubArray = (arr: any) => {
              if (!Array.isArray(arr)) return arr;
              const filtered = arr.filter(item => {
                if (typeof item === "string") return item.trim() !== target;
                if (item && typeof item === "object" && item.name) return item.name.trim() !== target;
                return true;
              });
              if (filtered.length !== arr.length) changed = true;
              return filtered;
            };
            lifestyle.dynamicContacts = scrubArray(lifestyle.dynamicContacts);
            lifestyle.regularContacts = scrubArray(lifestyle.regularContacts);
            lifestyle.childrenNames = scrubArray(lifestyle.childrenNames);
            lifestyle.siblingsNames = scrubArray(lifestyle.siblingsNames);
            lifestyle.parentsNames = scrubArray(lifestyle.parentsNames);
            lifestyle.petNames = scrubArray(lifestyle.petNames);
            if (lifestyle.partnerName && typeof lifestyle.partnerName === "string" && lifestyle.partnerName.trim() === target) {
              lifestyle.partnerName = undefined;
              changed = true;
            }
            if (changed) {
              await db
                .update(userProfiles)
                .set({ lifestyleInfo: lifestyle as any })
                .where(eq(userProfiles.id, userProfile.id));
            }
          }
        } catch (err) {
          console.error("[deleteContact] Profile scrub error:", err);
        }
      }

      await db.transaction(async (tx) => {
        const owner = { userId: ctx.user.id as number, userType: ctx.user.type };
        await lockLedgerOwner(tx, owner, "NOT_FOUND");
        if ((await getSystemSettings(tx, { keys: ["capture_financial_version"] })).capture_financial_version === "cashflow-v1") await removeIdentityContact(tx, owner, input.id);
        const loan = economicKindSql("loan", LOAN_CATEGORY, LOAN_SUBCATEGORY);
        const theirs = and(eq(expenses.contactId, input.id), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
        const schedules = and(eq(scheduledCashflows.userId, owner.userId), eq(scheduledCashflows.userType, owner.userType));
        const [lent] = await tx.select({ id: expenses.id }).from(expenses).where(and(theirs, loan)).limit(1);
        const [debt] = await tx.select({ id: scheduledCashflows.id }).from(scheduledCashflows)
          .where(and(schedules, eq(scheduledCashflows.contactId, input.id), eq(scheduledCashflows.kind, "debt"))).limit(1);
        await moveContactEntriesInTx(tx, owner, input.id, null, loan);
        await tx.update(scheduledCashflows).set({ contactId: null }).where(and(schedules, eq(scheduledCashflows.contactId, input.id), ne(scheduledCashflows.kind, "debt")));
        await tx.update(scheduledCashflows).set({ beneficiaryContactId: null }).where(and(schedules, eq(scheduledCashflows.beneficiaryContactId, input.id)));

        // With loans or debts between you, the person leaves every list and the row stays: what was lent and what was
        // repaid only meet under one person (`api/services/debt-ledger.ts`).
        const person = and(eq(userContacts.id, input.id), eq(userContacts.userId, owner.userId), eq(userContacts.userType, owner.userType));
        if (lent || debt) await tx.update(userContacts).set({ archivedAt: new Date() }).where(person);
        else await tx.delete(userContacts).where(person);
      });

      // The person's rows changed hands: the loan balances and the AI Center's per-person
      // answers are cached, and read them.
      await bumpFinanceCacheGen(ctx.user.id as number, ctx.user.type as "oauth" | "local");
      return { success: true };
    }),

  mergeContacts: authedProcedure
    .input(z.object({
      primaryId: z.number(),
      secondaryId: z.number(),
    }))
    .mutation(async ({ ctx, input }) => {
      if (input.primaryId === input.secondaryId) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "لا يمكن دمج الشخص بنفسه" });
      }

      const contacts = await db
        .select()
        .from(userContacts)
        .where(and(
          eq(userContacts.userId, ctx.user.id as number),
          eq(userContacts.userType, ctx.user.type),
        ));

      const primary = contacts.find(c => c.id === input.primaryId);
      const secondary = contacts.find(c => c.id === input.secondaryId);

      if (!primary || !secondary) {
        throw new TRPCError({ code: "NOT_FOUND", message: "جهة الاتصال غير موجودة" });
      }

      if (secondary.name) {
        try {
          const [userProfile] = await db
            .select()
            .from(userProfiles)
            .where(and(
              eq(userProfiles.userId, ctx.user.id as number),
              eq(userProfiles.userType, ctx.user.type),
            ));
          if (userProfile && userProfile.lifestyleInfo) {
            const lifestyle = userProfile.lifestyleInfo as Record<string, any>;
            const target = secondary.name.trim();
            let changed = false;
            const scrubArray = (arr: any) => {
              if (!Array.isArray(arr)) return arr;
              const filtered = arr.filter(item => {
                if (typeof item === "string") return item.trim() !== target;
                if (item && typeof item === "object" && item.name) return item.name.trim() !== target;
                return true;
              });
              if (filtered.length !== arr.length) changed = true;
              return filtered;
            };
            lifestyle.dynamicContacts = scrubArray(lifestyle.dynamicContacts);
            lifestyle.regularContacts = scrubArray(lifestyle.regularContacts);
            lifestyle.childrenNames = scrubArray(lifestyle.childrenNames);
            lifestyle.siblingsNames = scrubArray(lifestyle.siblingsNames);
            lifestyle.parentsNames = scrubArray(lifestyle.parentsNames);
            lifestyle.petNames = scrubArray(lifestyle.petNames);
            if (lifestyle.partnerName && typeof lifestyle.partnerName === "string" && lifestyle.partnerName.trim() === target) {
              lifestyle.partnerName = undefined;
              changed = true;
            }
            if (changed) {
              await db
                .update(userProfiles)
                .set({ lifestyleInfo: lifestyle as any })
                .where(eq(userProfiles.id, userProfile.id));
            }
          }
        } catch (err) {
          console.error("[mergeContacts] Profile scrub error:", err);
        }
      }

      const mergedRelation = primary.relation || secondary.relation;
      const mergedIsSilenced = primary.isSilenced || secondary.isSilenced;
      const mergedContactType = primary.contactType !== "personal" ? primary.contactType : secondary.contactType;
      const mergedBusinessId = primary.businessId || secondary.businessId;

      await db.transaction(async (tx) => {
        const owner = { userId: ctx.user.id as number, userType: ctx.user.type };
        await lockLedgerOwner(tx, owner, "NOT_FOUND");
        const current = await tx.select({ id: userContacts.id }).from(userContacts).where(and(eq(userContacts.userId, owner.userId), eq(userContacts.userType, owner.userType), sql`${userContacts.id} IN (${primary.id}, ${secondary.id})`)).for("update");
        if (current.length !== 2) throw new TRPCError({ code: "NOT_FOUND", message: "الشخص مش موجود في حسابك." });
        if ((await getSystemSettings(tx, { keys: ["capture_financial_version"] })).capture_financial_version === "cashflow-v1") await mergeIdentityContact(tx, owner, secondary.id, primary.id);
        await moveContactEntriesInTx(tx, owner, secondary.id, primary.id);

        await tx.update(scheduledCashflows).set({ contactId: primary.id }).where(and(
          eq(scheduledCashflows.contactId, secondary.id), eq(scheduledCashflows.userId, ctx.user.id as number), eq(scheduledCashflows.userType, ctx.user.type),
        ));

        await tx.update(scheduledCashflows).set({ beneficiaryContactId: primary.id }).where(and(
          eq(scheduledCashflows.beneficiaryContactId, secondary.id), eq(scheduledCashflows.userId, ctx.user.id as number), eq(scheduledCashflows.userType, ctx.user.type),
        ));

        const [canonicalCount] = await tx
          .select({ total: sql<number>`COUNT(*)` })
          .from(expenses)
          .where(and(
            eq(expenses.contactId, primary.id),
            eq(expenses.userId, ctx.user.id as number),
            eq(expenses.userType, ctx.user.type),
          ));

        await tx
          .update(userContacts)
          .set({
            relation: mergedRelation,
            transactionCount: Number(canonicalCount?.total || 0),
            isSilenced: mergedIsSilenced,
            contactType: mergedContactType,
            businessId: mergedBusinessId,
          })
          .where(and(
            eq(userContacts.id, primary.id),
            eq(userContacts.userId, ctx.user.id as number),
            eq(userContacts.userType, ctx.user.type),
          ));

        await tx
          .delete(userContacts)
          .where(and(
            eq(userContacts.id, secondary.id),
            eq(userContacts.userId, ctx.user.id as number),
            eq(userContacts.userType, ctx.user.type),
          ));
      });

      await bumpFinanceCacheGen(ctx.user.id as number, ctx.user.type as "oauth" | "local");
      return { success: true, mergedInto: primary.name };
    }),
});
