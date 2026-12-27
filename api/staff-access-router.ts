/**
 * Staff second-step access to the admin console (decision 0100): enrolling an authenticator app (TOTP), confirming
 * with the first code, receiving one-time recovery codes, verifying a session for a bounded number of hours
 * (`STAFF_SESSION_HOURS`), locking the console on the current session, and letting another admin reset a locked-out
 * staff member.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, lt } from "drizzle-orm";
import { z } from "zod";
import { staffSecondSteps } from "../db/schema";
import { clearStaffSessions, setSessionStaffUntil } from "./lib/access-control";
import { logAdminAction } from "./lib/admin-audit";
import { env } from "./lib/env";
import { openProviderKey, sealProviderKey } from "./lib/provider-key-crypto";
import { executeSlidingWindowRateLimit } from "./lib/redis-client";
import {
  consumeRecoveryCode,
  generateRecoveryCodes,
  generateTotpSecret,
  totpOtpAuthUri,
  verifyTotpCode,
} from "./lib/staff-totp";
import { adminProcedure, hasOpenStaffSession, router, staffDoorProcedure } from "./middleware";
import { db } from "./queries/connection";

const VERIFY_ATTEMPTS = 5;
const VERIFY_WINDOW_MS = 15 * 60_000;

function nextStaffUntil(now = Date.now()): Date {
  return new Date(now + env.STAFF_SESSION_HOURS * 3_600_000);
}

function requireSessionHash(sessionHash: string | undefined): string {
  if (!sessionHash) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "لازم تكون داخل بجلسة فعلية عشان تأكد الخطوة التانية." });
  }
  return sessionHash;
}

async function hitVerifyLimit(user: { type: string; id: number }): Promise<void> {
  const res = await executeSlidingWindowRateLimit(`staff:2fa:${user.type}:${user.id}`, VERIFY_ATTEMPTS, VERIFY_WINDOW_MS);
  if (!res.allowed) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "محاولات كتير غلط للخطوة التانية. استنى ربع ساعة وحاول تاني.",
    });
  }
}

export const staffAccessRouter = router({
  /** Whether the signed-in staff member needs to set up an authenticator app, enter a code, or already has the console open. */
  status: staffDoorProcedure.query(async ({ ctx }) => {
    const [row] = await db
      .select({ confirmedAt: staffSecondSteps.confirmedAt })
      .from(staffSecondSteps)
      .where(and(eq(staffSecondSteps.userId, ctx.user.id), eq(staffSecondSteps.userType, ctx.user.type)))
      .limit(1);

    const enrolled = Boolean(row?.confirmedAt);
    const open = enrolled && hasOpenStaffSession(ctx.user);
    return {
      id: ctx.user.id,
      type: ctx.user.type,
      name: ctx.user.name ?? "",
      role: ctx.user.role,
      state: !enrolled ? ("needs_setup" as const) : open ? ("open" as const) : ("needs_code" as const),
      staffUntil: open && ctx.user.staffUntil ? ctx.user.staffUntil : null,
    };
  }),

  /** Starts authenticator enrollment by sealing a new pending secret; refused once already enrolled. */
  beginSetup: staffDoorProcedure.mutation(async ({ ctx }) => {
    const [existing] = await db
      .select({ confirmedAt: staffSecondSteps.confirmedAt })
      .from(staffSecondSteps)
      .where(and(eq(staffSecondSteps.userId, ctx.user.id), eq(staffSecondSteps.userType, ctx.user.type)))
      .limit(1);
    if (existing?.confirmedAt) {
      throw new TRPCError({ code: "CONFLICT", message: "الخطوة التانية متفعّلة بالفعل على الحساب ده." });
    }

    const secret = generateTotpSecret();
    const sealed = sealProviderKey(secret);
    await db
      .insert(staffSecondSteps)
      .values({
        userId: ctx.user.id,
        userType: ctx.user.type,
        pendingSecret: sealed,
      })
      .onDuplicateKeyUpdate({ set: { pendingSecret: sealed } });

    const account = ctx.user.email || ctx.user.phone || `${ctx.user.type}:${ctx.user.id}`;
    return {
      secret,
      otpauthUri: totpOtpAuthUri({ secret, account }),
    };
  }),

  /** Confirms authenticator enrollment with the first 6-digit code, returns one-time recovery codes, and opens the console. */
  confirmSetup: staffDoorProcedure
    .input(z.object({ code: z.string().trim().min(6).max(20) }))
    .mutation(async ({ ctx, input }) => {
      const sessionHash = requireSessionHash(ctx.sessionHash);
      await hitVerifyLimit(ctx.user);

      const [row] = await db
        .select()
        .from(staffSecondSteps)
        .where(and(eq(staffSecondSteps.userId, ctx.user.id), eq(staffSecondSteps.userType, ctx.user.type)))
        .limit(1);
      if (row?.confirmedAt) {
        throw new TRPCError({ code: "CONFLICT", message: "الخطوة التانية متفعّلة بالفعل على الحساب ده." });
      }
      if (!row?.pendingSecret) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "ابدأ إعداد تطبيق المصادقة الأول." });
      }

      const secret = openProviderKey(row.pendingSecret).key;
      if (!secret) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "ماقدرناش نقرا مفتاح الإعداد. ابدأ من جديد." });
      }
      const checked = verifyTotpCode(secret, input.code, 0);
      if (!checked.ok) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "الكود ده غلط. اتأكد من الساعة على موبايلك وجرّب الكود الحالي." });
      }

      const recovery = generateRecoveryCodes(8);
      const now = new Date();
      await db
        .update(staffSecondSteps)
        .set({
          secret: row.pendingSecret,
          pendingSecret: null,
          lastStep: checked.step,
          recoveryCodes: recovery.hashes,
          confirmedAt: now,
        })
        .where(eq(staffSecondSteps.id, row.id));

      const until = nextStaffUntil(now.getTime());
      await setSessionStaffUntil(sessionHash, ctx.user.type, ctx.user.id, until);
      await logAdminAction(ctx, {
        action: "STAFF_SECOND_STEP_ENROLLED",
        targetType: "staff_second_step",
        targetId: `${ctx.user.type}:${ctx.user.id}`,
      });

      return { ok: true, staffUntil: until.getTime(), recoveryCodes: recovery.plain };
    }),

  /** Verifies a 6-digit TOTP code or a one-time recovery code to open the console for `STAFF_SESSION_HOURS`. */
  verify: staffDoorProcedure
    .input(z.object({ code: z.string().trim().min(6).max(32) }))
    .mutation(async ({ ctx, input }) => {
      const sessionHash = requireSessionHash(ctx.sessionHash);
      await hitVerifyLimit(ctx.user);

      const [row] = await db
        .select()
        .from(staffSecondSteps)
        .where(and(eq(staffSecondSteps.userId, ctx.user.id), eq(staffSecondSteps.userType, ctx.user.type)))
        .limit(1);
      if (!row?.confirmedAt || !row.secret) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "فعّل تطبيق المصادقة الأول." });
      }

      const secret = openProviderKey(row.secret).key;
      if (!secret) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "مفتاح المصادقة مش مقروء. اطلب من أدمن تاني يعيد ضبطه." });
      }

      const totp = verifyTotpCode(secret, input.code, row.lastStep);
      let usedRecoveryCode = false;
      let remainingRecoveryCodes = Array.isArray(row.recoveryCodes) ? row.recoveryCodes.length : 0;

      if (totp.ok) {
        // Atomic anti-replay: only one request can claim `totp.step`.
        const [updated] = await db
          .update(staffSecondSteps)
          .set({ lastStep: totp.step })
          .where(and(eq(staffSecondSteps.id, row.id), lt(staffSecondSteps.lastStep, totp.step)));
        if (updated.affectedRows === 0) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "الكود ده اتستخدم قبل كده. استنى الكود الجديد في التطبيق." });
        }
      } else {
        const stored = Array.isArray(row.recoveryCodes) ? row.recoveryCodes : [];
        const matched = await db.transaction(async (tx) => {
          const [locked] = await tx
            .select({ id: staffSecondSteps.id, recoveryCodes: staffSecondSteps.recoveryCodes })
            .from(staffSecondSteps)
            .where(eq(staffSecondSteps.id, row.id))
            .for("update");
          const currentHashes = Array.isArray(locked?.recoveryCodes) ? locked.recoveryCodes : stored;
          const consumed = consumeRecoveryCode(input.code, currentHashes);
          if (!consumed.matched) return null;
          await tx
            .update(staffSecondSteps)
            .set({ recoveryCodes: consumed.remaining })
            .where(eq(staffSecondSteps.id, row.id));
          return consumed.remaining.length;
        });
        if (matched === null) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "الكود ده غلط أو اتستخدم قبل كده." });
        }
        usedRecoveryCode = true;
        remainingRecoveryCodes = matched;
      }

      const until = nextStaffUntil();
      await setSessionStaffUntil(sessionHash, ctx.user.type, ctx.user.id, until);
      await logAdminAction(ctx, {
        action: usedRecoveryCode ? "STAFF_SECOND_STEP_RECOVERY_USED" : "STAFF_SECOND_STEP_VERIFIED",
        targetType: "staff_second_step",
        targetId: `${ctx.user.type}:${ctx.user.id}`,
        details: usedRecoveryCode ? { remainingRecoveryCodes } : null,
      });

      return { ok: true, staffUntil: until.getTime(), usedRecoveryCode, remainingRecoveryCodes };
    }),

  /** Locks the console on the current session without signing the user out of the app. */
  lock: staffDoorProcedure.mutation(async ({ ctx }) => {
    const sessionHash = requireSessionHash(ctx.sessionHash);
    await setSessionStaffUntil(sessionHash, ctx.user.type, ctx.user.id, null);
    return { ok: true };
  }),

  /** Lets a verified admin reset another staff member's authenticator when they lose their device. */
  resetForStaff: adminProcedure
    .input(z.object({ userId: z.number().int().positive(), userType: z.enum(["oauth", "local"]) }))
    .mutation(async ({ ctx, input }) => {
      await db
        .delete(staffSecondSteps)
        .where(and(eq(staffSecondSteps.userId, input.userId), eq(staffSecondSteps.userType, input.userType)));
      await clearStaffSessions(input.userType, input.userId);
      await logAdminAction(ctx, {
        action: "STAFF_SECOND_STEP_RESET",
        targetType: "staff_second_step",
        targetId: `${input.userType}:${input.userId}`,
      });
      return { ok: true };
    }),
});
