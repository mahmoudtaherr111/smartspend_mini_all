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
  sessions,
  pushSubscriptions,
  inAppNotifications,
  whatsappContacts,
} from "../db/schema";
import { eq, count, sum, sql, like, desc, and, gt, isNull } from "drizzle-orm";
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
  sessionCookie,
  invalidateSession,
} from "./local-auth-utils";
import { getIncomingHeader } from "./lib/get-client-ip";
import {
  PHONE_CHALLENGE_TTL_MS,
  confirmPhoneChallenge,
  consumePhoneChallenge,
  readPhoneChallenge,
  startPhoneChallenge,
  type PhoneChallenge,
} from "./services/phone-challenge";
import { WhatsAppApiError, whatsAppConfig } from "./lib/whatsapp/client";
import { sendMessageNow } from "./lib/whatsapp/outbox";
import { verificationMessage } from "./lib/whatsapp/templates";
import { guardOtpGeneration } from "./services/turnstile-service";
import { createRateLimiter } from "./lib/rate-limit";

import { getSystemSettings } from "./lib/settings-cache";
import { stateDel, stateGet, stateSet } from "./lib/redis-client";
import { sendPushToUser } from "./notification-engine";
import { purgeUserData } from "./services/user-purge-service";
import {
  beginLoginAttempt,
  completeSuccessfulLogin,
  loginRateLimitError,
  recordLoginFailure,
  releaseLoginAttempt,
  setLoginRateLimitHeaders,
} from "./lib/login-protection";
import { invalidatePrincipal, setRole, revokeAllSessions, revokeOtherSessions } from "./lib/access-control";
import { hashSessionToken } from "./lib/session-validation";

// A fixed scrypt hash keeps nonexistent-account failures on the same off-main-thread
// verification path as incorrect passwords without deriving a hash during each request.
const INVALID_ACCOUNT_PASSWORD_HASH =
  "$scrypt$16384$8$1$00112233445566778899aabbccddeeff$00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const INVALID_LOGIN_MESSAGE = "رقم التليفون أو الباسورد غلط";
const NOT_VERIFIED_MESSAGE = "برجاء توثيق رقم التليفون عبر واتساب أولاً";

// Counted in Redis across replicas, with each process's own count as a floor. They used to live in one
// process's memory, so every replica handed out its own five codes per address.
const codeRequestsPerIp = createRateLimiter(5, 10 * 60 * 1000);
const codeRequestsPerPhone = createRateLimiter(1, 60 * 1000);
const changePasswordChecks = createRateLimiter(5, 15 * 60 * 1000);

/** The challenge a ticket names, when it is open and the right code was typed for it. */
async function verifiedChallenge(ticket: string | undefined): Promise<PhoneChallenge | null> {
  if (!ticket) return null;
  const challenge = await readPhoneChallenge(ticket);
  return challenge?.verified ? challenge : null;
}

/** Seconds a screen waits before it may ask for another code for the same number. */
const RESEND_AFTER_SECONDS = 60;

/** Meta's code for a number that has no WhatsApp account. */
const NOT_ON_WHATSAPP = 131026;

/** Dormant threshold after which a code-only sign-in or reset asks for extra confirmation. */
const DORMANT_ACCOUNT_MS = 90 * 24 * 60 * 60 * 1000;

async function hasSignedInDevice(userId: number, now = new Date()): Promise<boolean> {
  const [activeSession] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), eq(sessions.userType, "local"), gt(sessions.expiresAt, now)))
    .limit(1);
  if (activeSession) return true;
  const [pushDevice] = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.userType, "local")))
    .limit(1);
  return Boolean(pushDevice);
}

function isDormantAccount(
  user: { lastSignInAt?: Date | null; createdAt?: Date | null },
  now = new Date(),
): boolean {
  const lastActive = user.lastSignInAt ?? user.createdAt;
  if (!lastActive) return false;
  return now.getTime() - new Date(lastActive).getTime() > DORMANT_ACCOUNT_MS;
}

async function notifyAccountSecurityAlert(userId: number, title: string, body: string): Promise<void> {
  await db
    .insert(inAppNotifications)
    .values({
      userId,
      userType: "local",
      title,
      body,
      actionUrl: "/settings",
    })
    .catch(() => undefined);
  await sendPushToUser(userId, "local", {
    title,
    body,
    actionUrl: "/settings",
    type: "general",
  }).catch(() => undefined);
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
      }

      // Check if phone already exists in local users. Someone who proved this number via WhatsApp may reclaim it
      // from an unproved account (phoneVerifiedAt is null); a proved account is never taken over.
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
          // Release the unproved number without deleting the row's data, and clear any number-matched WhatsApp identity.
          await tx
            .update(localUsers)
            .set({ phone: `u_${existingUser.id}` })
            .where(eq(localUsers.id, existingUser.id));
          await tx
            .update(whatsappContacts)
            .set({ bsuid: null, waNumber: null, updatedAt: new Date() })
            .where(
              and(
                eq(whatsappContacts.userId, existingUser.id),
                eq(whatsappContacts.userType, "local"),
                isNull(whatsappContacts.linkedAt),
              ),
            );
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
      const clientIp = ctx.ip;
      await guardOtpGeneration(input.turnstileToken, clientIp);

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

      // Fail closed: with WhatsApp not set up, no code can reach anyone.
      const whatsapp = whatsAppConfig();
      if (!whatsapp) {
        throw new TRPCError({
          code: "SERVICE_UNAVAILABLE",
          message: "مش قادرين نبعت كود على واتساب دلوقتي. جرّب تاني بعد شوية.",
        });
      }

      await codeRequestsPerIp.hit(`otp-code-ip:${clientIp}`, "طلبت أكواد كتير من الجهاز ده. جرّب تاني بعد شوية.");
      await codeRequestsPerPhone.hit(`otp-code-phone:${cleanPhone}`, "استنى دقيقة قبل ما تطلب كود جديد لنفس الرقم.");

      // The code goes to the number's WhatsApp and nowhere else; the ticket stays with this screen and is what turns
      // the verified challenge into an account or a session.
      const challenge = await startPhoneChallenge(cleanPhone);
      try {
        await sendMessageNow(
          { to: cleanPhone, purpose: "verification", message: verificationMessage(challenge.code) },
          whatsapp,
        );
      } catch (error) {
        if (error instanceof WhatsAppApiError && error.code === NOT_ON_WHATSAPP) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "الرقم ده مش عليه واتساب. اتأكد من الرقم وجرّب تاني." });
        }
        throw new TRPCError({
          code: "SERVICE_UNAVAILABLE",
          message: "مش قادرين نبعت كود على واتساب دلوقتي. جرّب تاني بعد شوية.",
        });
      }

      // On password reset, alert any signed-in device immediately so the notice clock starts while the user reads the code.
      if (input.purpose === "reset") {
        const existing = await db.query.localUsers.findFirst({
          where: eq(localUsers.phone, cleanPhone),
        });
        if (existing && ((await hasSignedInDevice(existing.id)) || isDormantAccount(existing))) {
          const noticeKey = `pwd-reset-notice:local:${existing.id}`;
          if (!(await stateGet(noticeKey))) {
            await stateSet(noticeKey, 3600, String(Date.now()));
            await notifyAccountSecurityAlert(
              existing.id,
              "طلب تغيير باسورد الحساب",
              "في طلب لتغيير باسورد حسابك بكود واتساب. لو مش إنت، غيّر الباسورد وراجع أجهزتك دلوقتي.",
            );
          }
        }
      }

      return {
        success: true,
        ticket: challenge.ticket,
        expiresInSeconds: Math.round(PHONE_CHALLENGE_TTL_MS / 1000),
        resendInSeconds: RESEND_AFTER_SECONDS,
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
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const cleanPhone = cleanPhoneNumber(input.phone);
      const attempt = await beginLoginAttempt({
        ip: ctx.ip,
        accountIdentifier: cleanPhone,
        requestId: loginRequestId(ctx.req),
        userAgent: getIncomingHeader(ctx.req, "user-agent")?.slice(0, 512),
      });
      setLoginRateLimitHeaders(ctx.resHeaders, attempt);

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

      const needsSecondFactor = (await hasSignedInDevice(user.id)) || isDormantAccount(user);
      if (needsSecondFactor) {
        if (!input.password) {
          await notifyAccountSecurityAlert(
            user.id,
            "محاولة دخول بكود واتساب",
            "في محاولة لتسجيل الدخول لحسابك بكود واتساب. لو مش إنت، غيّر الباسورد من الإعدادات.",
          );
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "لأمان حسابك، اكتب الباسورد مع الكود عشان تدخل.",
          });
        }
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
   * Reset forgotten password with a verified phone challenge ticket (AUTH-04, GAP-22, GAP-23, GAP-27, GAP-29).
   * When a signed-in device exists or the account has been dormant for months, notifies the device first and enforces
   * a short wait window before completing the reset.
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

      const settings = await getSystemSettings();
      const waitSeconds = Math.max(0, Number.parseInt(settings["password_reset_notify_wait_seconds"] ?? "60", 10) || 0);
      const noticeKey = `pwd-reset-notice:local:${user.id}`;
      const needsNotice = (await hasSignedInDevice(user.id)) || isDormantAccount(user);
      if (needsNotice && waitSeconds > 0) {
        const noticedAtRaw = await stateGet(noticeKey);
        const noticedAt = noticedAtRaw ? Number.parseInt(noticedAtRaw, 10) : 0;
        const nowMs = Date.now();
        if (!noticedAt) {
          await stateSet(noticeKey, 3600, String(nowMs));
          await notifyAccountSecurityAlert(
            user.id,
            "طلب تغيير باسورد الحساب",
            "في طلب لتغيير باسورد حسابك بكود واتساب. لو مش إنت، غيّر الباسورد وراجع أجهزتك دلوقتي.",
          );
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "بعتنا تنبيه للتليفون المسجل عليه الحساب. استنى لحظة وجرّب تاني.",
          });
        }
        if (nowMs - noticedAt < waitSeconds * 1000) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "بعتنا تنبيه للتليفون المسجل عليه الحساب. استنى لحظة وجرّب تاني.",
          });
        }
      }

      const hashedPassword = await hashPassword(input.newPassword);
      const now = new Date();

      await db.transaction(async (tx) => {
        if (!(await consumePhoneChallenge(challenge, { tx }))) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "التوثيق ده اتستخدم قبل كده" });
        }

        await tx
          .update(localUsers)
          .set({ password: hashedPassword, ...(user.phoneVerifiedAt ? {} : { phoneVerifiedAt: now }) })
          .where(eq(localUsers.id, user.id));
      });

      await stateDel(noticeKey);

      // Revoke all existing sessions for this user on password reset (GAP-27)
      await revokeAllSessions("local", user.id);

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

  /** Changes the password of a signed-in phone account after verifying the current password, and signs out other devices. */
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

      const valid = await comparePassword(input.currentPassword, user.password);
      if (!valid) {
        await changePasswordChecks.hit(
          `change-pwd:local:${ctx.user.id}`,
          "جربت كتير. استنى ربع ساعة وجرّب تاني.",
        );
        // BAD_REQUEST rather than UNAUTHORIZED so the app does not treat a mistyped password as an expired session.
        throw new TRPCError({ code: "BAD_REQUEST", message: "الباسورد مش صح." });
      }

      const hashedPassword = await hashPassword(input.newPassword);
      await db
        .update(localUsers)
        .set({ password: hashedPassword })
        .where(eq(localUsers.id, user.id));

      let currentToken: string | undefined;
      const authHeader = getIncomingHeader(ctx.req, "Authorization");
      if (authHeader?.startsWith("Bearer ")) {
        currentToken = authHeader.slice(7).trim();
      } else {
        const cookieHeader = getIncomingHeader(ctx.req, "cookie");
        const match = cookieHeader?.match(/(?:^|;\s*)smartspend_token=([^;]*)/);
        if (match) {
          const raw = match[1].trim();
          currentToken = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
        }
      }

      if (currentToken) {
        await revokeOtherSessions("local", user.id, hashSessionToken(currentToken).hex);
      } else {
        await revokeAllSessions("local", user.id);
      }

      await notifyAccountSecurityAlert(
        user.id,
        "اتغيّر باسورد حسابك",
        "تم تغيير باسورد حسابك بنجاح. لو مش إنت، غيّره تاني من صفحة الدخول.",
      );

      return { success: true };
    }),

  me: publicProcedure.query(async ({ ctx }) => {
    if (!ctx.user || ctx.user.type !== "local") return null;

    const user = await db.query.localUsers.findFirst({
      where: eq(localUsers.id, ctx.user.id),
      columns: { password: false },
    });

    return user;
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

    let token: string | undefined;
    const authHeader = getIncomingHeader(ctx.req, "Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      token = authHeader.slice(7).trim();
    } else {
      const cookieHeader = getIncomingHeader(ctx.req, "cookie");
      const match = cookieHeader?.match(/(?:^|;\s*)smartspend_token=([^;]*)/);
      if (match) {
        const raw = match[1].trim();
        token = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
      }
    }

    if (token) {
      await invalidateSession(token);
    }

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
    .mutation(async ({ input }) => {
      const userId = input.id;
      const userType = "local" as const;

      await db.transaction(async (tx) => {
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
      await setRole("local", input.id, input.role);
      return { success: true };
    }),
});
