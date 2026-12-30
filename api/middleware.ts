import { initTRPC, TRPCError } from "@trpc/server";
import { Context, type UnifiedUser } from "./context";
import { logAdminAction } from "./lib/admin-audit";
import { assertAiConsent } from "./lib/ai-consent";
import { noteAppLanguage } from "./lib/app-language-choice";
import { noteAppSeen } from "./lib/client-platform";
import { env } from "./lib/env";
import { createLogger } from "./lib/log";
import { getIncomingHeader } from "./lib/get-client-ip";
import { translateMessage, translateText } from "./lib/messages/translate";
import { isIpInAllowlist } from "./lib/proxy-list";
import { createRateLimiter } from "./lib/rate-limit";
import { getSystemSettings } from "./lib/settings-cache";
import { askingFor, isDatabaseBusy } from "./queries/limits";
import { isPlanFeatureEnabled, type PlanFeature } from "../contracts/plan-features";

const t = initTRPC.context<Context>().create({
  errorFormatter({ shape, error, ctx }) {
    const isProduction = process.env.NODE_ENV === "production";
    const cause =
      error.cause && typeof error.cause === "object"
        ? (error.cause as { retryAfterSeconds?: unknown; challengeRequired?: unknown; limitKind?: unknown })
        : undefined;
    const retryAfterSeconds =
      typeof cause?.retryAfterSeconds === "number" ? cause.retryAfterSeconds : undefined;
    const challengeRequired = cause?.challengeRequired === true ? true : undefined;
    const limitKind =
      typeof cause?.limitKind === "string" ? cause.limitKind : undefined;

    return {
      ...shape,
      data: {
        ...shape.data,
        retryAfterSeconds,
        challengeRequired,
        limitKind,
        stack: isProduction ? undefined : shape.data.stack,
      },
      // Written in Arabic where it happens, read in the app's language (decision 0088).
      message: translateText(
        isProduction && shape.data.code === "INTERNAL_SERVER_ERROR"
          ? "حصلت مشكلة عندنا. جرّب تاني."
          : shape.message,
        ctx?.language ?? "ar",
      ),
    };
  },
});

export const router = t.router;

/** Every procedure's base: an answer's own `message` reaches the app in its language, like an error's (decision 0088). */
const procedure = t.procedure.use(async ({ ctx, next, path, type }) => {
  // Whose statements these are, for a fair wait when the database is busy (queries/limits.ts). Somebody not signed in is
  // nobody's: a mobile operator puts many customers behind one address, so the address says nothing about who asks.
  const result = await (ctx.user ? askingFor(ctx.user, next) : next());
  // A database that did not answer in time is said as that, and as 503: the app keeps what was typed and sends it again.
  if (!result.ok && isDatabaseBusy(result.error)) {
    createLogger("database").error({ err: result.error.cause, event: "database.busy", path }, "The database did not answer in time");
    throw new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      // Giving up on a write does not cancel it, so a change is never reported as not made.
      message:
        type === "mutation"
          ? "السيرفر اتأخر في الرد. بص الأول لو التغيير اتحفظ قبل ما تعيده."
          : "السيرفر مش قادر يكمّل الطلب دلوقتي. جرّب تاني بعد شوية.",
      // Kept for a caller inside the server (the assistant's and the call's writes) to tell this from a refusal.
      cause: result.error.cause,
    });
  }
  return result.ok && ctx.language === "en" ? { ...result, data: translateMessage(result.data, ctx.language) } : result;
});

/** All anonymous tRPC traffic — generous per-IP cap (SEO, ads list, etc.). */
// Mobile carriers put many customers behind one address, so a per-IP cap only stops a flood; accounts have their own
// limits (login-protection.ts).
const publicIpLimiter = createRateLimiter(3000, 60_000);
/** Sensitive auth endpoints — stricter per-IP cap; also guards `GET /api/auth/google/callback` in `api/boot.ts`. */
export const strictPublicIpLimiter = createRateLimiter(300, 15 * 60_000);
export const STRICT_PUBLIC_LIMIT_MESSAGE =
  "محاولات كتيرة لتسجيل الدخول أو التسجيل من نفس الشبكة. استنى شوية وحاول تاني.";
/** Authed general user traffic; also guards `POST /api/admin/export/users` (`api/export-router.ts`). */
export const userRateLimiter = createRateLimiter(300, 60_000);
/** AI Rate Limiter (expensive operations) */
/** AI requests per user per minute; also guards the chat's streamed route (api/services/agent/channels/chat-stream.ts). */
export const aiRateLimiter = createRateLimiter(100, 60_000);

export const publicProcedure = procedure.use(async ({ ctx, next }) => {
  await publicIpLimiter.hit(`pub:${ctx.ip}`, "طلبات كتير جداً من نفس الشبكة. جرب بعد دقيقة.");
  return next();
});

/** Use for register / login / OAuth token exchange — anti brute-force per IP. */
export const strictPublicProcedure = procedure.use(async ({ ctx, next }) => {
  await strictPublicIpLimiter.hit(
    `strict:${ctx.ip}`,
    STRICT_PUBLIC_LIMIT_MESSAGE,
  );
  return next();
});

// Authed: any logged in user
export const authedProcedure = procedure.use(async ({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "يجب تسجيل الدخول أولاً" });
  }

  await userRateLimiter.hit(
    `usr:${ctx.user.type}:${ctx.user.id}`,
    "طلبات كتير جداً! اهدى شوية واستنى شوية.",
  );
  const result = await next({ ctx: { ...ctx, user: ctx.user } });
  // Only a request that was allowed and answered counts as using the app.
  // Calls made inside the server (voice tools, jobs) have no request.
  if (result.ok && ctx.req) noteAppSeen(ctx.user, getIncomingHeader(ctx.req, "user-agent"));
  if (result.ok && ctx.language) noteAppLanguage(ctx.user, ctx.language);
  return result;
});

/** The AI rate limit without a model: a tap on what an answer already offered (confirm, cancel, undo). */
export const aiFollowUpProcedure = authedProcedure.use(async ({ ctx, next }) => {
  await aiRateLimiter.hit(
    `ai:${ctx.user.type}:${ctx.user.id}`,
    "طلبات الذكاء الاصطناعي كتير جداً! استنى شوية وحاول تاني.",
  );

  return next({ ctx: { ...ctx, user: ctx.user } });
});

/** Sends the person's words to a model: only after they agreed to it (lib/ai-consent.ts). */
export const aiProcedure = aiFollowUpProcedure.use(async ({ ctx, next }) => {
  await assertAiConsent(ctx.user);
  return next({ ctx: { ...ctx, user: ctx.user } });
});

/**
 * Every change made with staff rights reaches the audit log. A procedure that writes its own, richer entry
 * (`logAdminAction`) marks the request and this adds nothing; any other mutation is recorded by its path and whether it
 * succeeded, never by its input, which can hold keys and personal data. A refused or failed change is recorded too.
 */
const auditStaffMutations = t.middleware(async ({ ctx, next, type, path }) => {
  if (type !== "mutation") return next();
  const audit = { written: false };
  const result = await next({ ctx: { ...ctx, audit } });
  if (!audit.written) {
    await logAdminAction(ctx, {
      action: path,
      targetType: "procedure",
      targetId: path,
      details: result.ok ? null : { failed: true, code: result.error.code },
    });
  }
  return result;
});

/** Whether this staff session passed its second step and is still inside its console window (decision 0100). */
export function hasOpenStaffSession(user: Pick<UnifiedUser, "role" | "staffUntil">, nowMs = Date.now()): boolean {
  return (user.role === "admin" || user.role === "moderator") && typeof user.staffUntil === "number" && user.staffUntil > nowMs;
}

function assertAdminNetwork(ip: string): void {
  if (!isIpInAllowlist(ip, env.ADMIN_ALLOWED_IPS)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "مش مسموح تفتح لوحة الإدارة من الشبكة دي.",
      cause: { limitKind: "admin_network" },
    });
  }
}

/**
 * The console's door for staff before their second step is verified (`api/staff-access-router.ts`): requires a staff
 * role and an allowed admin network address, without yet requiring `staffUntil`.
 */
export const staffDoorProcedure = authedProcedure.use(async ({ ctx, next }) => {
  if (ctx.user.role !== "admin" && ctx.user.role !== "moderator") {
    throw new TRPCError({ code: "FORBIDDEN", message: "مش مسموحلك تدخل هنا" });
  }
  assertAdminNetwork(ctx.ip);
  return next({ ctx: { ...ctx, user: ctx.user } });
});

// Moderator: can view everything except delete users/remove admin
export const moderatorProcedure = authedProcedure
  .use(async ({ ctx, next }) => {
    if (ctx.user.role !== "admin" && ctx.user.role !== "moderator") {
      throw new TRPCError({ code: "FORBIDDEN", message: "مش مسموحلك تدخل هنا" });
    }
    assertAdminNetwork(ctx.ip);
    if (!hasOpenStaffSession(ctx.user)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "لازم تأكد دخولك بالخطوة التانية عشان تفتح لوحة الإدارة.",
        cause: { limitKind: "staff_second_step" },
      });
    }
    return next({ ctx: { ...ctx, user: ctx.user } });
  })
  .use(auditStaffMutations);

// Admin: full access
export const adminProcedure = authedProcedure
  .use(async ({ ctx, next }) => {
    if (ctx.user.role !== "admin") {
      throw new TRPCError({ code: "FORBIDDEN", message: "الصفحة دي للأدمن بس" });
    }
    assertAdminNetwork(ctx.ip);
    if (!hasOpenStaffSession(ctx.user)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "لازم تأكد دخولك بالخطوة التانية عشان تفتح لوحة الإدارة.",
        cause: { limitKind: "staff_second_step" },
      });
    }
    return next({ ctx: { ...ctx, user: ctx.user } });
  })
  .use(auditStaffMutations);

// Pro subscription required (pro, ultra, or admin bypass)
export const proProcedure = authedProcedure.use(async ({ ctx, next }) => {
  const isPrivileged =
    ctx.user.plan === "pro" ||
    ctx.user.plan === "ultra" ||
    ctx.user.role === "admin";

  if (!isPrivileged) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "هذه الميزة متاحة فقط لمشتركي باقة برو أو ألترا",
      cause: { limitKind: "plan_pro" },
    });
  }

  return next({ ctx: { ...ctx, user: ctx.user } });
});

// Pro AI Procedure: requires Pro subscription + AI rate limit
export const proAiProcedure = proProcedure.use(async ({ ctx, next }) => {
  await assertAiConsent(ctx.user);
  await aiRateLimiter.hit(
    `ai:${ctx.user.type}:${ctx.user.id}`,
    "طلبات الذكاء الاصطناعي كتير جداً! استنى شوية وحاول تاني.",
  );

  return next({ ctx: { ...ctx, user: ctx.user } });
});

// Ultra subscription required (ultra, or admin bypass)
export const ultraProcedure = authedProcedure.use(async ({ ctx, next }) => {
  const isPrivileged = ctx.user.plan === "ultra" || ctx.user.role === "admin";

  if (!isPrivileged) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "هذه الميزة متاحة فقط لمشتركي باقة ألترا",
      cause: { limitKind: "plan_ultra" },
    });
  }

  return next({ ctx: { ...ctx, user: ctx.user } });
});

/**
 * A feature the admin switches on or off per plan (`feature_<feature>_<plan>` in the
 * settings, defaults in `contracts/plan-features.ts`). Admins always pass.
 */
function planFeatureProcedure(feature: PlanFeature) {
  return authedProcedure.use(async ({ ctx, next }) => {
    if (ctx.user.role !== "admin") {
      // Unreadable settings fall back to the defaults, never to "everything allowed".
      const settings = await getSystemSettings().catch(() => ({} as Record<string, string>));
      if (!isPlanFeatureEnabled(settings, ctx.user.plan, feature)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "الميزة دي مش متاحة في باقتك الحالية. تقدر تشوف الباقات من صفحة الاشتراك.",
          cause: { limitKind: `feature_${feature}` },
        });
      }
    }
    return next({ ctx: { ...ctx, user: ctx.user } });
  });
}

/** A plan feature that calls a model: the feature gate plus the AI rate limit. */
function planFeatureAiProcedure(feature: PlanFeature) {
  return planFeatureProcedure(feature).use(async ({ ctx, next }) => {
    await assertAiConsent(ctx.user);
    await aiRateLimiter.hit(
      `ai:${ctx.user.type}:${ctx.user.id}`,
      "طلبات الذكاء الاصطناعي كتير جداً! استنى شوية وحاول تاني.",
    );
    return next({ ctx: { ...ctx, user: ctx.user } });
  });
}

// One builder per plan feature, so every procedure names what gates it.
export const businessProcedure = planFeatureProcedure("business");
export const businessAiProcedure = planFeatureAiProcedure("business");
export const receiptsProcedure = planFeatureProcedure("receipts").use(async ({ ctx, next }) => {
  await assertAiConsent(ctx.user);
  return next({ ctx: { ...ctx, user: ctx.user } });
});
export const proReportProcedure = planFeatureProcedure("pro_report");
export const goalAnalysisProcedure = planFeatureProcedure("goal_analysis").use(async ({ ctx, next }) => {
  await assertAiConsent(ctx.user);
  return next({ ctx: { ...ctx, user: ctx.user } });
});
/** The commitments ecosystem (docs/decisions/0051-commitments-ecosystem.md), on for every plan unless the admin says. */
export const commitmentsProcedure = planFeatureProcedure("commitments");
