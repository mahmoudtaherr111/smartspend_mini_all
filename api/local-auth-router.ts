import { randomUUID } from "crypto";
import { z } from "zod";
import {
  router,
  publicProcedure,
  authedProcedure,
  strictPublicProcedure,
  adminProcedure,
} from "./middleware";
import { TRPCError } from "@trpc/server";
import { db } from "./queries/connection";
import {
  localUsers,
  expenses,
  userAnalytics,
  supportTickets,
  userWallets,
  proSubscriptions,
  monthlyReports,
  aiSummaries,
  userProfiles,
  profileLearningEvents,
  monthlyBehaviorSnapshots,
  userDictionaries,
  classificationLogs,
  voiceUsage,
  expenseCategories,
  financialGoals,
  userBudgets,
  userBusinesses,
  userContacts,
  adClicks,
} from "../db/schema";
import { eq, count, sum, sql, like, desc } from "drizzle-orm";
import {
  hashPassword,
  comparePassword,
  needsPasswordRehash,
  generateToken,
  createSession,
  validatePhone,
  generateReferralCode,
  cleanPhoneNumber,
  getSessionMetadata,
  readInstallationId,
  sessionCookie,
  invalidateSession,
} from "./local-auth-utils";
import { getIncomingHeader } from "./lib/get-client-ip";
import {
  confirmPhoneChallenge,
  consumePhoneChallenge,
  readPhoneChallenge,
  sendPhoneVerificationCode,
  startPhoneChallenge,
  type PhoneChallenge,
} from "./services/phone-challenge";
import {
  approvePasswordReset,
  assertPasswordResetAllowed,
  codeAloneIsNotEnough,
  forgetPasswordReset,
  releaseUnprovedNumber,
  stopPasswordReset,
  tellAccount,
  tellNumberReleased,
  waitingPasswordReset,
} from "./services/account-security";
import { countPasswordGuess } from "./lib/password-guesses";
import { currentSessionHash, currentSessionToken } from "./lib/current-session";
import { guardOtpGeneration, verifyTurnstileToken } from "./services/turnstile-service";

import { getSystemSettings } from "./lib/settings-cache";
import { purgeUserData } from "./services/user-purge-service";
import {
  beginLoginAttempt,
  completeSuccessfulLogin,
  loginRateLimitError,
  recordLoginFailure,
  releaseLoginAttempt,
  setLoginRateLimitHeaders,
} from "./lib/login-protection";
import { assertOtherAdminRemains, invalidatePrincipal, setRole, revokeAllSessions, revokeOtherSessions } from "./lib/access-control";

// A fixed scrypt hash keeps nonexistent-account failures on the same off-main-thread
// verification path as incorrect passwords without deriving a hash during each request.
const INVALID_ACCOUNT_PASSWORD_HASH =
  "$scrypt$16384$8$1$00112233445566778899aabbccddeeff$00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const INVALID_LOGIN_MESSAGE = "رقم التليفون أو الباسورد غلط";
const NOT_VERIFIED_MESSAGE = "برجاء توثيق رقم التليفون عبر واتساب أولاً";
/** Sent with PRECONDITION_FAILED, which is how the app knows to ask the person which of the two they mean. */
const NUMBER_HAS_ACCOUNT_MESSAGE =
  "الرقم ده عليه حساب قبل كده. لو ده حسابك، ادخل بالباسورد أو من «نسيت الباسورد؟» وهتلاقي مصاريفك زي ما هي.";

/** Said when a new password also took off the Google account that had been added. */
const GOOGLE_TAKEN_OFF =
  "باسورد حسابك اتغيّر، وخرّجنا كل الأجهزة التانية وفكينا ربط حساب Google. تقدر تربطه تاني من «الملف الشخصي».";

/** The challenge a ticket names, when it is open and the right code was typed for it. */
async function verifiedChallenge(ticket: string | undefined): Promise<PhoneChallenge | null> {
  if (!ticket) return null;
  const challenge = await readPhoneChallenge(ticket);
  return challenge?.verified ? challenge : null;
}

function loginRequestId(req: Parameters<typeof getIncomingHeader>[0]): string {
  const incoming = getIncomingHeader(req, "x-request-id")?.trim();
  return incoming && /^[a-zA-Z0-9._:-]{1,128}$/.test(incoming)
    ? incoming
    : randomUUID();
}

export const localAuthRouter = router({
  register: strictPublicProcedure
    .input(
      z.object({
        name: z.string().min(2, "الاسم لازم يكون حرفين على الأقل").max(100),
        phone: z.string().min(11, "رقم التليفون لازم يكون 11 رقم").max(11),
        email: z.string().email("الإيميل مش صحيح").optional().or(z.literal("")),
        password: z.string().min(6, "الباسورد لازم يكون 6 أحرف على الأقل"),
        /** From `generateVerificationCode`, once `confirmVerificationCode` accepted the code sent on WhatsApp. */
        verificationTicket: z.string().max(200).optional(),
        /** Human check token when registering without a WhatsApp verification ticket. */
        turnstileToken: z.string().max(2_048).optional(),
        /** The person was told this number has an account, and said it is not theirs. */
        startNew: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const phoneValidation = validatePhone(input.phone);
      if (!phoneValidation.valid) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: phoneValidation.message,
        });
      }

      const cleanPhone = cleanPhoneNumber(input.phone);

      // Check if OTP verification is globally enabled
      const settings = await getSystemSettings();
      const otpEnabled = settings["whatsapp_otp_enabled"];

      // Read a verified challenge whenever a ticket is provided; when verification is on, it is required.
      const proof = await verifiedChallenge(input.verificationTicket);
      if (otpEnabled === "true") {
        if (!proof || proof.phone !== cleanPhone) {
          throw new TRPCError({ code: "UNAUTHORIZED", message: NOT_VERIFIED_MESSAGE });
        }
      } else {
        // Without a verified OTP ticket, require Turnstile so automated scripts cannot mass-create accounts.
        await guardOtpGeneration(input.turnstileToken, ctx.ip);
      }

      // Someone who proved this number may take it from an account that never did (phoneVerifiedAt is null), but only
      // after saying that account is not theirs: most often it is, and its entries are what they came for.
      const existingUser = await db.query.localUsers.findFirst({
        where: eq(localUsers.phone, cleanPhone),
      });
      const canReclaimUnproved = Boolean(
        existingUser && !existingUser.phoneVerifiedAt && proof && proof.phone === cleanPhone,
      );
      if (existingUser && !canReclaimUnproved) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "رقم التليفون مسجل بالفعل",
        });
      }
      if (canReclaimUnproved && !input.startNew) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: NUMBER_HAS_ACCOUNT_MESSAGE });
      }

      const hashedPassword = await hashPassword(input.password);
      const referral = generateReferralCode();
      const verifiedNow = proof && proof.phone === cleanPhone ? new Date() : null;

      // The proof is spent in the transaction that creates the account: two tabs with one ticket get one account,
      // and an insert that fails gives the proof back.
      const newUser = await db.transaction(async (tx) => {
        if (proof && proof.phone === cleanPhone && !(await consumePhoneChallenge(proof, { phone: cleanPhone, tx }))) {
          throw new TRPCError({ code: "UNAUTHORIZED", message: NOT_VERIFIED_MESSAGE });
        }
        if (canReclaimUnproved && existingUser) {
          await releaseUnprovedNumber(tx, existingUser.id);
        }
        const [created] = await tx
          .insert(localUsers)
          .values({
            name: input.name,
            phone: cleanPhone,
            phoneVerifiedAt: verifiedNow,
            email: input.email || null,
            password: hashedPassword,

            // Each account keeps a code of its own for when the stores allow referral offers (decision 0042).
            referralCode: referral,
          })
          .$returningId();
        return created;
      });

      if (canReclaimUnproved && existingUser) {
        await invalidatePrincipal("local", existingUser.id);
        await tellNumberReleased(existingUser.id);
      }

      const token = await generateToken(newUser.id, "local");
      await createSession(
        newUser.id,
        "local",
        token,
        getSessionMetadata(ctx.req, ctx.ip),
      );

      if (ctx.resHeaders) ctx.resHeaders.append("Set-Cookie", sessionCookie(token, ctx.req));

      return {
        success: true,
        token,
        user: {
          id: newUser.id,
          name: input.name,
          phone: cleanPhone,
          role: "user",
          plan: "free",
        },
      };
    }),

  generateVerificationCode: strictPublicProcedure
    .input(
      z.object({
        phone: z.string(),
        turnstileToken: z.string().optional(),
        purpose: z.enum(["register", "reset", "login"]).optional().default("register"),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const settings = await getSystemSettings();
      // Sign-up verification follows `whatsapp_otp_enabled`; password reset and login codes only require WhatsApp to be configured.
      if (input.purpose === "register" && settings["whatsapp_otp_enabled"] !== "true") {
        throw new TRPCError({
          code: "SERVICE_UNAVAILABLE",
          message: "توثيق واتساب متوقف مؤقتاً. استخدم التسجيل العادي حالياً.",
        });
      }

      const phoneValidation = validatePhone(input.phone);
      if (!phoneValidation.valid) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: phoneValidation.message,
        });
      }

      const cleanPhone = cleanPhoneNumber(input.phone);
      const sent = await sendPhoneVerificationCode({
        phone: cleanPhone,
        clientIp: ctx.ip,
        turnstileToken: input.turnstileToken,
        startChallenge: startPhoneChallenge,
      });

      return {
        success: true,
        ...sent,
      };
    }),

  /** The code the person received on WhatsApp, typed back with the ticket of the same screen. */
  confirmVerificationCode: strictPublicProcedure
    .input(
      z.object({
        verificationTicket: z.string().min(1).max(200),
        code: z.string().trim().regex(/^[0-9٠-٩]{6}$/, "الكود 6 أرقام"),
      }),
    )
    .mutation(async ({ input }) => {
      // Arabic-Indic digits are read as the same code.
      const code = input.code.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660));
      const { outcome, attemptsLeft } = await confirmPhoneChallenge(input.verificationTicket, code);
      if (outcome === "verified") return { verified: true };
      if (outcome === "wrong") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: attemptsLeft === 1 ? "الكود غلط. فاضل محاولة واحدة." : `الكود غلط. فاضل ${attemptsLeft} محاولات.`,
        });
      }
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          outcome === "closed"
            ? "جربت كتير بكود غلط. اطلب كود جديد."
            : "الكود انتهى. اطلب كود جديد.",
      });
    }),

  getVerificationSettings: publicProcedure.query(async () => {
    const settings = await getSystemSettings();
    return { enabled: settings["whatsapp_otp_enabled"] === "true" };
  }),

  login: publicProcedure
    .input(
      z.object({
        phone: z.string().min(1).max(64),
        password: z.string().min(1).max(1_024),
        turnstileToken: z.string().max(2_048).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const cleanPhone = cleanPhoneNumber(input.phone);
      const attemptInput = {
        ip: ctx.ip,
        accountIdentifier: cleanPhone,
        requestId: loginRequestId(ctx.req),
        userAgent: getIncomingHeader(ctx.req, "user-agent")?.slice(0, 512),
      };
      let attempt = await beginLoginAttempt(attemptInput);
      setLoginRateLimitHeaders(ctx.resHeaders, attempt);

      if (!attempt.allowed && attempt.challengeRequired) {
        if (!input.turnstileToken) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "لأمان حسابك، أكّد إنك مش روبوت وجرّب تاني.",
            cause: {
              challengeRequired: true,
              retryAfterSeconds: Math.max(1, Math.ceil(attempt.retryAfterMs / 1_000)),
            },
          });
        }
        const check = await verifyTurnstileToken(input.turnstileToken, ctx.ip);
        if (!check.success) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "التحقق إنك مش روبوت ماعدّاش. جرّب تاني.",
          });
        }
        attempt = await beginLoginAttempt({ ...attemptInput, humanCheckPassed: true });
        setLoginRateLimitHeaders(ctx.resHeaders, attempt);
      }

      if (!attempt.allowed) {
        throw loginRateLimitError(attempt.retryAfterMs);
      }

      let protectionFinalized = false;
      try {
        const user = await db.query.localUsers.findFirst({
          where: eq(localUsers.phone, cleanPhone),
        });

        // Always execute one cost-equivalent comparison to prevent timing-based
        // account enumeration. The response code and message are identical too.
        const valid = await comparePassword(
          input.password,
          user?.password || INVALID_ACCOUNT_PASSWORD_HASH,
        );
        if (!user || !valid) {
          const failureState = await recordLoginFailure(attempt);
          protectionFinalized = true;
          setLoginRateLimitHeaders(ctx.resHeaders, failureState);
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: INVALID_LOGIN_MESSAGE,
          });
        }

        await completeSuccessfulLogin(attempt);
        protectionFinalized = true;
        setLoginRateLimitHeaders(ctx.resHeaders, {
          limit: attempt.limit,
          remaining: attempt.limit,
          retryAfterMs: 0,
        });

        // Update last sign in (and upgrade legacy bcrypt hashes to scrypt) only after the credential has been verified.
        const upgradedPassword =
          typeof needsPasswordRehash === "function" && needsPasswordRehash(user.password)
            ? await hashPassword(input.password)
            : undefined;
        await db
          .update(localUsers)
          .set({ lastSignInAt: new Date(), ...(upgradedPassword ? { password: upgradedPassword } : {}) })
          .where(eq(localUsers.id, user.id));

        const token = await generateToken(user.id, "local");
        await createSession(
          user.id,
          "local",
          token,
          getSessionMetadata(ctx.req, ctx.ip),
        );

        if (ctx.resHeaders) ctx.resHeaders.append("Set-Cookie", sessionCookie(token, ctx.req));

        return {
          success: true,
          token,
          user: {
            id: user.id,
            name: user.name,
            phone: user.phone,
            role: user.role,
            plan: user.plan,
          },
        };
      } catch (error) {
        if (!protectionFinalized) await releaseLoginAttempt(attempt);
        throw error;
      }
    }),

  /**
   * Sign-in by WhatsApp: a session for the number whose code was typed back, given to the screen that holds the
   * challenge's ticket, once. When the account already has a signed-in device or has been dormant for months,
   * the password is also required and the signed-in device is notified.
   */
  verifyOtp: strictPublicProcedure
    .input(
      z.object({
        verificationTicket: z.string().min(1).max(200),
        password: z.string().min(1).max(1_024).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const challenge = await verifiedChallenge(input.verificationTicket);
      if (!challenge) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "الرقم لسه ماتوثقش، أو التوثيق انتهى" });
      }

      const user = await db.query.localUsers.findFirst({
        where: eq(localUsers.phone, challenge.phone),
      });

      if (!user) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "الحساب غير موجود",
        });
      }

      if (await codeAloneIsNotEnough(user, readInstallationId(ctx.req))) {
        if (!input.password) {
          await tellAccount(
            { userId: user.id, userType: "local" },
            {
              title: "محاولة دخول بكود واتساب",
              body: "حد بيحاول يدخل حسابك بكود على رقمك. من غير الباسورد مش هيدخل. لو الرقم مابقاش معاك، غيّره من «الملف الشخصي».",
              actionUrl: "/profile",
            },
          );
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "لأمان حسابك، اكتب الباسورد مع الكود عشان تدخل.",
          });
        }
        await countPasswordGuess(`code-login:${user.id}`);
        const valid = await comparePassword(input.password, user.password);
        if (!valid) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: INVALID_LOGIN_MESSAGE,
          });
        }
      }

      if (!(await consumePhoneChallenge(challenge))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "التوثيق ده اتستخدم قبل كده" });
      }

      const now = new Date();
      await db
        .update(localUsers)
        .set({ lastSignInAt: now, ...(user.phoneVerifiedAt ? {} : { phoneVerifiedAt: now }) })
        .where(eq(localUsers.id, user.id));

      const token = await generateToken(user.id, "local");
      await createSession(
        user.id,
        "local",
        token,
        getSessionMetadata(ctx.req, ctx.ip),
      );

      if (ctx.resHeaders) ctx.resHeaders.append("Set-Cookie", sessionCookie(token, ctx.req));

      return {
        success: true,
        token,
        user: {
          id: user.id,
          name: user.name,
          phone: user.phone,
          role: user.role,
          plan: user.plan,
        },
      };
    }),

  /**
   * Sets a new password with a verified phone challenge ticket. When the account is signed in elsewhere or was left for
   * months, its phones are asked first and the reset waits (`api/services/account-security.ts`).
   */
  resetPassword: strictPublicProcedure
    .input(
      z.object({
        verificationTicket: z.string().min(1).max(200),
        newPassword: z.string().min(6, "الباسورد لازم يكون 6 أحرف على الأقل").max(1_024),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const challenge = await verifiedChallenge(input.verificationTicket);
      if (!challenge) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "الرقم لسه ماتوثقش، أو التوثيق انتهى" });
      }

      const user = await db.query.localUsers.findFirst({
        where: eq(localUsers.phone, challenge.phone),
      });

      if (!user) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "الحساب غير موجود",
        });
      }

      await assertPasswordResetAllowed(user, readInstallationId(ctx.req));

      const hashedPassword = await hashPassword(input.newPassword);
      const now = new Date();

      await db.transaction(async (tx) => {
        if (!(await consumePhoneChallenge(challenge, { tx }))) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "التوثيق ده اتستخدم قبل كده" });
        }

        // A new password closes every other way in: an added Google account is taken off with it.
        await tx
          .update(localUsers)
          .set({ password: hashedPassword, googleUnionId: null, ...(user.phoneVerifiedAt ? {} : { phoneVerifiedAt: now }) })
          .where(eq(localUsers.id, user.id));
      });

      await forgetPasswordReset(user.id);

      // Revoke all existing sessions for this user on password reset (GAP-27)
      await revokeAllSessions("local", user.id);

      if (user.googleUnionId) {
        await tellAccount(
          { userId: user.id, userType: "local" },
          { title: "اتغيّر باسورد حسابك", body: GOOGLE_TAKEN_OFF, actionUrl: "/profile" },
        );
      }

      // Issue a fresh new session for this login (GAP-28, GAP-29)
      const token = await generateToken(user.id, "local");
      await createSession(
        user.id,
        "local",
        token,
        getSessionMetadata(ctx.req, ctx.ip),
      );

      if (ctx.resHeaders) ctx.resHeaders.append("Set-Cookie", sessionCookie(token, ctx.req));

      return {
        success: true,
        token,
        user: {
          id: user.id,
          name: user.name,
          phone: user.phone,
          role: user.role,
          plan: user.plan,
        },
      };
    }),

  /** Whether someone asked for a new password by code and waits for this account's answer. */
  waitingPasswordReset: authedProcedure.query(async ({ ctx }) =>
    ctx.user.type === "local" ? await waitingPasswordReset(ctx.user.id) : null,
  ),

  /** The answer of a signed-in phone: `mine` lets the new password be set now; otherwise the request and its codes end. */
  answerPasswordReset: authedProcedure.input(z.object({ mine: z.boolean() })).mutation(async ({ ctx, input }) => {
    if (ctx.user.type !== "local" || !(await waitingPasswordReset(ctx.user.id))) {
      throw new TRPCError({ code: "NOT_FOUND", message: "مفيش طلب لتغيير الباسورد دلوقتي." });
    }
    if (input.mine) await approvePasswordReset(ctx.user.id);
    else await stopPasswordReset(ctx.user.id);
    return { success: true };
  }),

  /**
   * Changes the password of a signed-in phone account after verifying the current one, signs out the other devices and
   * refuses a new password someone was waiting for by code.
   */
  changePassword: authedProcedure
    .input(
      z.object({
        currentPassword: z.string().min(1).max(1_024),
        newPassword: z.string().min(6, "الباسورد لازم يكون 6 أحرف على الأقل").max(1_024),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      if (ctx.user.type !== "local") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "تغيير الباسورد متاح لحسابات رقم التليفون بس.",
        });
      }

      const user = await db.query.localUsers.findFirst({
        where: eq(localUsers.id, ctx.user.id),
      });
      if (!user) {
        throw new TRPCError({ code: "NOT_FOUND", message: "الحساب غير موجود" });
      }

      const sessionHash = currentSessionHash(ctx.req);
      await countPasswordGuess(`session:${sessionHash ?? `local:${ctx.user.id}`}`);
      const valid = await comparePassword(input.currentPassword, user.password);
      if (!valid) {
        // BAD_REQUEST rather than UNAUTHORIZED so the app does not treat a mistyped password as an expired session.
        throw new TRPCError({ code: "BAD_REQUEST", message: "الباسورد مش صح." });
      }

      const hashedPassword = await hashPassword(input.newPassword);
      await db
        .update(localUsers)
        .set({ password: hashedPassword, googleUnionId: null })
        .where(eq(localUsers.id, user.id));

      await stopPasswordReset(user.id, { byPassword: true });
      if (sessionHash) {
        await revokeOtherSessions("local", user.id, sessionHash);
      } else {
        await revokeAllSessions("local", user.id);
      }

      await tellAccount(
        { userId: user.id, userType: "local" },
        {
          title: "اتغيّر باسورد حسابك",
          body: user.googleUnionId ? GOOGLE_TAKEN_OFF : "باسورد حسابك اتغيّر، وخرّجنا كل الأجهزة التانية.",
          actionUrl: user.googleUnionId ? "/profile" : "/sessions",
        },
      );

      return { success: true };
    }),

  me: publicProcedure.query(async ({ ctx }) => {
    if (!ctx.user || ctx.user.type !== "local") return null;

    const user = await db.query.localUsers.findFirst({
      where: eq(localUsers.id, ctx.user.id),
      columns: { password: false },
    });
    if (!user) return user;

    // Whether a Google account was added, never its id.
    const { googleUnionId, ...account } = user;
    return { ...account, googleLinked: googleUnionId !== null };
  }),

  logout: publicProcedure.mutation(async ({ ctx }) => {
    // Clear Google OAuth and smartspend_token cookies on client side
    if (ctx.resHeaders) {
      ctx.resHeaders.append(
        "Set-Cookie",
        "google_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax",
      );
      ctx.resHeaders.append(
        "Set-Cookie",
        "smartspend_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax",
      );
    }

    const token = currentSessionToken(ctx.req);
    if (token) await invalidateSession(token);

    return { success: true };
  }),

  // Admin endpoints
  listUsers: adminProcedure.query(async () => {
    const allUsers = await db.query.localUsers.findMany({
      columns: { password: false },
      orderBy: desc(localUsers.createdAt),
    });

    const stats = await db
      .select({
        userId: expenses.userId,
        expenseCount: sql`count(*)`,
        totalSpent: sql`COALESCE(SUM(${expenses.amount}), 0)`,
      })
      .from(expenses)
      .where(eq(expenses.userType, "local"))
      .groupBy(expenses.userId);

    const statsMap = new Map();
    for (const stat of stats) {
      statsMap.set(stat.userId, {
        expenseCount: Number(stat.expenseCount),
        totalSpent: Number(stat.totalSpent),
      });
    }

    return allUsers.map((user) => {
      const userStats = statsMap.get(user.id) || {
        expenseCount: 0,
        totalSpent: 0,
      };
      return {
        ...user,
        expenseCount: userStats.expenseCount,
        totalSpent: userStats.totalSpent,
      };
    });
  }),

  getStats: adminProcedure.query(async () => {
    const totalUsers = await db.select({ count: count() }).from(localUsers);
    const totalExpenses = await db.select({ count: count() }).from(expenses);
    const totalAmount = await db
      .select({ total: sum(expenses.amount) })
      .from(expenses);
    const todayExpenses = await db
      .select({ total: sum(expenses.amount) })
      .from(expenses)
      .where(sql`DATE(date) = CURDATE()`);
    const adminCount = await db
      .select({ count: count() })
      .from(localUsers)
      .where(eq(localUsers.role, "admin"));

    return {
      totalUsers: totalUsers[0]?.count || 0,
      totalExpenses: totalExpenses[0]?.count || 0,
      totalAmount: Number(totalAmount[0]?.total) || 0,
      todayExpenses: Number(todayExpenses[0]?.total) || 0,
      adminCount: adminCount[0]?.count || 0,
    };
  }),

  deleteUser: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const userId = input.id;
      const userType = "local" as const;
      if (ctx.user.id === userId && ctx.user.type === userType) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "ماينفعش تمسح حسابك بنفسك من هنا." });
      }

      await db.transaction(async (tx) => {
        await assertOtherAdminRemains({ userType, userId }, tx);
        await purgeUserData(tx, userId, userType);
      });
      // Without this a session resolved before the deletion keeps answering for the deleted account.
      await invalidatePrincipal(userType, userId);

      return { success: true };
    }),

  updateRole: adminProcedure
    .input(
      z.object({
        id: z.number(),
        role: z.enum(["user", "moderator", "admin"]),
      }),
    )
    .mutation(async ({ input }) => {
      let afterCommit: (() => Promise<void>) | undefined;
      await db.transaction(async (tx) => {
        if (input.role !== "admin") {
          await assertOtherAdminRemains({ userType: "local", userId: input.id }, tx);
        }
        const invalidate = await setRole("local", input.id, input.role, {
          tx,
          deferInvalidation: true,
        });
        if (invalidate) afterCommit = invalidate;
      });
      await afterCommit?.();
      return { success: true };
    }),
});
