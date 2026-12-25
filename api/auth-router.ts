import { z } from "zod";
import {
  router,
  publicProcedure,
  strictPublicProcedure,
  authedProcedure,
} from "./middleware";
import { TRPCError } from "@trpc/server";
import { db } from "./queries/connection";
import { localUsers, users } from "../db/schema";
import { eq } from "drizzle-orm";
import { env } from "./lib/env";
import {
  comparePassword,
  generateToken,
  createSession,
  getSessionMetadata,
  invalidateSession,
} from "./local-auth-utils";
import { randomBytes, timingSafeEqual } from "crypto";
import { createLogger } from "./lib/log";
import {
  GoogleIdTokenRejected,
  GoogleKeysUnavailable,
  googleClientIdsFromEnv,
  googleNonceHash,
  nativeGoogleSignInConfigured,
  verifyGoogleIdToken,
} from "./lib/google-id-token";
import { stateClaim } from "./lib/redis-client";
import { countPasswordGuess } from "./lib/password-guesses";
import { currentSessionHash } from "./lib/current-session";
import { tellAccount } from "./services/account-security";
import type { Context } from "./context";

const log = createLogger("auth");

/** Google ID tokens expire an hour after they are issued; a minute more covers the clock tolerance of the check. */
const GOOGLE_NONCE_TTL_SECONDS = 3_660;

export function buildGoogleAuthorizationUrl(
  state: string,
  redirectUri?: string,
): string | null {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return null;
  }
  const effectiveRedirectUri = redirectUri || env.GOOGLE_REDIRECT_URI;
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: effectiveRedirectUri,
    response_type: "code",
    scope: "openid email profile",
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export function createOAuthState(): string {
  return randomBytes(32).toString("base64url");
}

export function readCookie(
  cookieHeader: string | undefined,
  name: string,
): string | undefined {
  if (!cookieHeader) return undefined;
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : undefined;
}

export function stateMatches(
  expected: string | undefined,
  received: string | undefined,
): boolean {
  if (!expected || !received) return false;
  const expectedBuffer = Buffer.from(expected);
  const receivedBuffer = Buffer.from(received);
  return (
    expectedBuffer.length === receivedBuffer.length &&
    timingSafeEqual(expectedBuffer, receivedBuffer)
  );
}

// Google OAuth helpers
async function getGoogleTokens(code: string, redirectUri?: string) {
  try {
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri || env.GOOGLE_REDIRECT_URI,
        grant_type: "authorization_code",
      }),
    });
    if (!response.ok) throw new Error("Google token response not ok");
    return await response.json();
  } catch (error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Network error during Google OAuth token exchange",
    });
  }
}

async function getGoogleUserInfo(accessToken: string) {
  try {
    const response = await fetch(
      "https://www.googleapis.com/oauth2/v2/userinfo",
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    if (!response.ok) throw new Error("Google userinfo response not ok");
    return await response.json();
  } catch (error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Network error during Google OAuth user info retrieval",
    });
  }
}

type GoogleProfile = {
  /** Google's account id: `sub` of an ID token, `id` of the userinfo answer. */
  sub: string;
  email: string;
  name?: string;
  picture?: string;
};

type GoogleUser = NonNullable<Awaited<ReturnType<typeof db.query.users.findFirst>>>;

type GoogleAccount =
  | { type: "oauth"; user: GoogleUser }
  | { type: "local"; user: NonNullable<Awaited<ReturnType<typeof db.query.localUsers.findFirst>>> };

/** The account a Google id opens: the phone account it was added to, or its own `users` row; null when it has neither. */
async function findGoogleAccount(sub: string): Promise<GoogleAccount | null> {
  const linked = await db.query.localUsers.findFirst({ where: eq(localUsers.googleUnionId, sub) });
  if (linked) {
    await db.update(localUsers).set({ lastSignInAt: new Date() }).where(eq(localUsers.id, linked.id));
    return { type: "local", user: linked };
  }
  const own = await db.query.users.findFirst({ where: eq(users.unionId, sub) });
  if (!own) return null;
  await db.update(users).set({ lastSignInAt: new Date() }).where(eq(users.id, own.id));
  return { type: "oauth", user: own };
}

/** A `users` row for a Google account that opens nothing yet, with a referral code of its own. */
async function createGoogleUser(profile: GoogleProfile): Promise<GoogleUser> {
  // Create new user with cryptographically secure referral code
  const referral = "SS" + randomBytes(4).toString("hex").toUpperCase();
  const [newUser] = await db
    .insert(users)
    .values({
      unionId: profile.sub,
      email: profile.email,
      name: profile.name || profile.email.split("@")[0],
      avatar: profile.picture,
      referralCode: referral,
    })
    .$returningId();

  const user = await db.query.users.findFirst({
    where: eq(users.id, newUser.id),
  });
  if (!user) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "حصل خطأ في إنشاء الحساب",
    });
  }
  return user;
}

/** A session row and its token for a Google sign-in, so the token can be revoked like a phone login's. */
async function startGoogleSession({ type, user }: GoogleAccount, ctx: Context) {
  const token = await generateToken(user.id, type);
  await createSession(
    user.id,
    type,
    token,
    getSessionMetadata(ctx.req, ctx.ip),
  );
  return {
    success: true as const,
    token,
    /** Which table the account lives in: a Google account added to a phone account opens the phone account. */
    accountType: type,
    user: {
      id: user.id,
      name: user.name,
      ...(type === "local" ? { phone: user.phone } : {}),
      email: user.email,
      avatar: user.avatar,
      role: user.role,
      plan: user.plan,
    },
  };
}

/** The Google identity an ID token proves for this sign-in, or the reason it cannot be used. */
async function verifiedGoogleIdentity(idToken: string, nonce: string) {
  const clients = googleClientIdsFromEnv();
  if (!nativeGoogleSignInConfigured(clients)) {
    log.warn({ event: "auth.google_id_token.unconfigured" }, "No mobile Google client id is configured");
    throw new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: "الدخول بحساب Google من التطبيق مش متاح دلوقتي. ادخل برقم التليفون.",
    });
  }

  let identity;
  try {
    identity = await verifyGoogleIdToken(idToken, clients, { nonce });
  } catch (error) {
    if (error instanceof GoogleIdTokenRejected) {
      log.warn({ event: "auth.google_id_token.rejected", reason: error.reason }, "Google ID token refused");
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "ماقدرناش نتأكد من حساب Google. جرّب تاني.",
      });
    }
    if (error instanceof GoogleKeysUnavailable) {
      log.error({ event: "auth.google_id_token.keys_unavailable" }, "Google signing keys could not be fetched");
      throw new TRPCError({
        code: "SERVICE_UNAVAILABLE",
        message: "مش قادرين نوصل لـ Google دلوقتي. جرّب تاني بعد شوية.",
      });
    }
    throw error;
  }
  return identity;
}

/** Each value signs in once. A token lives an hour, so the mark outlives every token that can carry it. */
async function claimGoogleNonce(nonce: string): Promise<void> {
  if (await stateClaim(`google-nonce:${googleNonceHash(nonce)}`, GOOGLE_NONCE_TTL_SECONDS)) return;
  log.warn({ event: "auth.google_id_token.rejected", reason: "replayed" }, "Google ID token refused");
  throw new TRPCError({ code: "UNAUTHORIZED", message: "ماقدرناش نتأكد من حساب Google. جرّب تاني." });
}

/** The signed-in phone account, after its password: who may open it is not changed by an open phone alone. */
async function ownPhoneAccount(ctx: Context & { user: NonNullable<Context["user"]> }, password: string) {
  if (ctx.user.type !== "local") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "ربط Google متاح لحسابات رقم التليفون بس." });
  }
  const account = await db.query.localUsers.findFirst({ where: eq(localUsers.id, ctx.user.id) });
  if (!account) throw new TRPCError({ code: "NOT_FOUND", message: "الحساب غير موجود" });
  await countPasswordGuess(`session:${currentSessionHash(ctx.req) ?? `local:${ctx.user.id}`}`);
  if (!(await comparePassword(password, account.password))) {
    // BAD_REQUEST rather than UNAUTHORIZED so the app does not treat a mistyped password as an expired session.
    throw new TRPCError({ code: "BAD_REQUEST", message: "الباسورد مش صح." });
  }
  return account;
}

export const authRouter = router({
  // State is created by the dedicated Hono start route, which can set its
  // HttpOnly correlation cookie before redirecting to Google.
  googleUrl: publicProcedure.query(() =>
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REDIRECT_URI
      ? "/api/auth/google/start"
      : null,
  ),

  googleCallback: strictPublicProcedure
    .input(
      z.object({
        code: z.string(),
        redirectUri: z.string().optional(),
        state: z.string().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      // CSRF protection: Validate OAuth state parameter against the oauth_state cookie
      const cookieHeader = ctx.req
        ? typeof (ctx.req as any).header === "function"
          ? (ctx.req as any).header("cookie")
          : (ctx.req as Request).headers?.get?.("cookie")
        : undefined;

      const expectedState = readCookie(
        cookieHeader ?? undefined,
        "oauth_state",
      );

      if (
        !expectedState ||
        !input.state ||
        !stateMatches(expectedState, input.state)
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "فشل التحقق من حالة المصادقة (CSRF state validation failed)",
        });
      }

      const tokens = await getGoogleTokens(input.code, input.redirectUri);
      if (!tokens.access_token) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "فشل في المصادقة مع Google",
        });
      }

      const googleUser = await getGoogleUserInfo(tokens.access_token);
      if (!googleUser.id) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "مش قادر أجيب بيانات Google",
        });
      }

      const account: GoogleAccount = (await findGoogleAccount(googleUser.id)) ?? {
        type: "oauth",
        user: await createGoogleUser({
          sub: googleUser.id,
          email: googleUser.email,
          name: googleUser.name,
          picture: googleUser.picture,
        }),
      };
      return startGoogleSession(account, ctx);
    }),

  /**
   * Sign-in for the mobile app: the ID token the phone's Google SDK returned, checked against Google's keys and
   * the app's client ids (`api/lib/google-id-token.ts`), then the same account and session as the redirect flow.
   * The token comes back in the answer, as `localAuth.login` does; no cookie is set.
   */
  signInWithGoogle: strictPublicProcedure
    .input(
      z.object({
        idToken: z.string().min(1).max(8_192),
        // The value the app made for this sign-in; Google holds only its hash, in the token (google-id-token.ts).
        nonce: z.string().min(32).max(128),
        /** The person was told this Google account opens nothing here, and asked for a new account. */
        createNew: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const identity = await verifiedGoogleIdentity(input.idToken, input.nonce);

      const existing = await findGoogleAccount(identity.sub);
      // Nothing is opened under a new Google account until the person says it is meant: most often their entries are
      // in a phone account, and an empty second ledger would read as lost records.
      if (!existing && !input.createNew) {
        return { success: false as const, newAccount: true as const };
      }

      await claimGoogleNonce(input.nonce);
      const account: GoogleAccount = existing ?? { type: "oauth", user: await createGoogleUser(identity) };
      log.info(
        { event: "auth.google_id_token.signed_in", userId: account.user.id, userType: account.type, created: !existing },
        "Signed in with a Google ID token",
      );
      return startGoogleSession(account, ctx);
    }),

  /** Adds a Google account as a second way into the signed-in phone account: the same account, the same entries. */
  linkGoogle: authedProcedure
    .input(
      z.object({
        idToken: z.string().min(1).max(8_192),
        nonce: z.string().min(32).max(128),
        password: z.string().min(1).max(1_024),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const account = await ownPhoneAccount(ctx, input.password);
      const identity = await verifiedGoogleIdentity(input.idToken, input.nonce);
      const taken = new TRPCError({
        code: "CONFLICT",
        message: "حساب Google ده بيفتح حساب تاني عندنا. امسح الحساب التاني الأول، أو اختار حساب Google غيره.",
      });
      const own = await db.query.users.findFirst({ where: eq(users.unionId, identity.sub), columns: { id: true } });
      const holder = await db.query.localUsers.findFirst({
        where: eq(localUsers.googleUnionId, identity.sub),
        columns: { id: true },
      });
      if (own || (holder && holder.id !== account.id)) throw taken;

      await claimGoogleNonce(input.nonce);
      try {
        await db.update(localUsers).set({ googleUnionId: identity.sub }).where(eq(localUsers.id, account.id));
      } catch {
        // The unique index: another phone account took it between the check and here.
        throw taken;
      }
      await tellAccount(
        { userId: account.id, userType: "local" },
        {
          title: "اتربط حساب Google بحسابك",
          body: "دلوقتي تقدر تدخل بـ Google على نفس الحساب. لو مش انت، فك الربط من «الملف الشخصي» وغيّر الباسورد.",
          actionUrl: "/profile",
        },
      );
      return { success: true };
    }),

  unlinkGoogle: authedProcedure
    .input(z.object({ password: z.string().min(1).max(1_024) }))
    .mutation(async ({ input, ctx }) => {
      const account = await ownPhoneAccount(ctx, input.password);
      await db.update(localUsers).set({ googleUnionId: null }).where(eq(localUsers.id, account.id));
      return { success: true };
    }),

  me: publicProcedure.query(async ({ ctx }) => {
    if (!ctx.user || ctx.user.type !== "oauth") return null;

    const user = await db.query.users.findFirst({
      where: eq(users.id, ctx.user.id),
      columns: {
        id: true,
        name: true,
        email: true,
        avatar: true,
        role: true,
        plan: true,
        createdAt: true,
        unionId: true,
      },
    });

    return user;
  }),

  logout: authedProcedure.mutation(async ({ ctx }) => {
    // Clear Google OAuth cookie on server side
    if (ctx.resHeaders) {
      ctx.resHeaders.append(
        "Set-Cookie",
        "google_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax",
      );
    }

    // Extract the raw token from the request to invalidate the DB session
    const req = ctx.req;
    let rawToken: string | undefined;

    // Check cookie first (Google OAuth flow)
    let cookieHeader: string | null | undefined;
    if ("header" in req && typeof req.header === "function") {
      cookieHeader = (req as any).header("cookie");
    } else {
      cookieHeader = (req as Request).headers.get("cookie");
    }
    if (cookieHeader) {
      const match = cookieHeader.match(/(?:^|;\s*)google_session=([^;]*)/);
      if (match) rawToken = match[1];
    }

    // Check Bearer token (local auth flow)
    if (!rawToken) {
      let authHeader: string | undefined;
      if ("header" in req && typeof req.header === "function") {
        authHeader = (req as any).header("Authorization");
      } else {
        authHeader = (req as Request).headers.get("Authorization") ?? undefined;
      }
      if (authHeader?.startsWith("Bearer ")) {
        rawToken = authHeader.slice(7);
      }
    }

    // Invalidate the session in DB
    if (rawToken) {
      await invalidateSession(rawToken);
    }

    return { success: true };
  }),
});
