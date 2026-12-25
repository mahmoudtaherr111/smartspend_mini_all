import { HonoRequest } from "hono";
import { TRPCError } from "@trpc/server";
import { db } from "./queries/connection";
import { askingFirst } from "./queries/limits";
import { localUsers, users } from "../db/schema";
import { eq } from "drizzle-orm";
import { APP_LANGUAGE_HEADER, appLanguageOf, type AppLanguage } from "../contracts/app-language";
import { getClientIp, getIncomingHeader } from "./lib/get-client-ip";
import {
  validateActiveSessionToken,
  getCachedResolvedSession,
  cacheResolvedSession,
  getAuthVersion,
  hashSessionToken,
} from "./lib/session-validation";
import { sessionCookie } from "./local-auth-utils";
import { createLogger } from "./lib/log";
import { translateText } from "./lib/messages/translate";

export type UnifiedUser = {
  id: number;
  name: string;
  email?: string | null;
  avatar?: string | null;
  role: "user" | "moderator" | "admin";
  plan: "free" | "pro" | "ultra";
  type: "oauth" | "local";
  phone?: string | null;
};

export type Context = {
  user: UnifiedUser | null;
  /** May be Hono's request or a Fetch `Request` from @hono/trpc-server */
  req: HonoRequest | Request;
  /** Client IP (from proxy headers when present) — used for public endpoint rate limits */
  ip: string;
  /**
   * The app's language (decision 0088), when the request named one. Missing on older builds, the console and calls made
   * inside the server, which read Arabic.
   */
  language?: AppLanguage;
  resHeaders?: Headers;
  /**
   * Set on a staff mutation (api/middleware.ts): `logAdminAction` marks it written, and the middleware records the
   * mutation itself only when nothing richer was.
   */
  audit?: { written: boolean };
};

// Parse cookies from request header manually (works with both HonoRequest and raw Request)
function parseCookie(
  req: HonoRequest | Request,
  name: string,
): string | undefined {
  let cookieHeader: string | null | undefined;
  if ("header" in req && typeof req.header === "function") {
    cookieHeader = (req as HonoRequest).header("cookie");
  } else {
    cookieHeader = (req as Request).headers.get("cookie");
  }
  if (!cookieHeader) return undefined;
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  if (!match) return undefined;
  const raw = match[1].trim();
  const unquoted =
    raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
  try {
    return decodeURIComponent(unquoted);
  } catch {
    return unquoted;
  }
}

// Get authorization header from either request type
function getAuthHeader(req: HonoRequest | Request): string | undefined {
  if ("header" in req && typeof req.header === "function") {
    return (req as HonoRequest).header("Authorization");
  }
  return (req as Request).headers.get("Authorization") ?? undefined;
}

export async function createContext(
  reqOrOpts:
    | HonoRequest
    | Request
    | {
        req: Request | HonoRequest;
        resHeaders?: Headers;
        directIp?: string;
        [key: string]: unknown;
      },
  resHeadersParam?: Headers,
): Promise<Context> {
  let req: HonoRequest | Request;
  let resHeaders: Headers | undefined = resHeadersParam;
  let directIp: string | undefined;

  if (
    reqOrOpts &&
    typeof reqOrOpts === "object" &&
    "req" in reqOrOpts &&
    reqOrOpts.req
  ) {
    req = reqOrOpts.req as HonoRequest | Request;
    directIp =
      "directIp" in reqOrOpts && typeof reqOrOpts.directIp === "string"
        ? reqOrOpts.directIp
        : undefined;
    if (
      !resHeaders &&
      "resHeaders" in reqOrOpts &&
      reqOrOpts.resHeaders instanceof Headers
    ) {
      resHeaders = reqOrOpts.resHeaders;
    }
  } else {
    req = reqOrOpts as HonoRequest | Request;
  }

  const language = getIncomingHeader(req, APP_LANGUAGE_HEADER);
  let user: UnifiedUser | null;
  try {
    // Everything a person opens begins with this: it does not wait behind other people's statistics.
    user = await askingFirst(() => signedInUser(req, resHeaders));
  } catch (error) {
    // Who is asking could not be looked up. That is "try again", never "signed out": on the second the app forgets the
    // session and asks for the password.
    createLogger("auth").error({ err: error, event: "auth.session_lookup_failed" }, "A session could not be looked up");
    throw new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: translateText("السيرفر مش قادر يكمّل الطلب دلوقتي. جرّب تاني بعد شوية.", language ? appLanguageOf(language) : "ar"),
      cause: error,
    });
  }

  return { user, req, ip: getClientIp(req, directIp), ...(language ? { language: appLanguageOf(language) } : {}), resHeaders };
}

/**
 * Whose request this is by its token or cookie; null when it carries none that opens a session. A cookie whose session
 * was read from the database is set again for another ninety days, so a browser in use never loses it.
 */
async function signedInUser(req: HonoRequest | Request, resHeaders?: Headers): Promise<UnifiedUser | null> {
  let user: UnifiedUser | null = null;

  // 1. Try Local/WebAuthn/Bearer Auth FIRST (Authorization header takes precedence over cookie)
  const authHeader = getAuthHeader(req)?.trim();
  const hasBearerHeader = Boolean(authHeader && /^Bearer(?:\s|$)/i.test(authHeader));
  let token: string | undefined;
  if (hasBearerHeader) {
    token = authHeader!.replace(/^Bearer\s*/i, "").trim();
  } else {
    // If Authorization header is missing, check smartspend_token cookie (R8 Secure Cookie Migration)
    const localCookieToken =
      parseCookie(req, "smartspend_token") ||
      parseCookie(req, "local_session");
    if (localCookieToken) {
      token = localCookieToken.trim();
    }
  }

  if (token) {
    const { hex: tokenHashHex } = hashSessionToken(token);

    // Fast Path (P1): 0 MySQL queries when principal is warm in Redis
    const cached = await getCachedResolvedSession(tokenHashHex);
    if (cached) {
      user = cached.user;
    } else {
      // Fallback: Verify active database session
      const activeSession = await validateActiveSessionToken(token);
      if (activeSession) {
        if (activeSession.userType === "oauth") {
          const dbUser = await db.query.users.findFirst({
            where: eq(users.id, activeSession.userId),
          });
          if (dbUser) {
            user = {
              id: dbUser.id,
              name: dbUser.name,
              email: dbUser.email,
              avatar: dbUser.avatar,
              role: dbUser.role as "user" | "moderator" | "admin",
              plan: dbUser.plan as "free" | "pro" | "ultra",
              type: "oauth",
            };
          }
        } else {
          const dbUser = await db.query.localUsers.findFirst({
            where: eq(localUsers.id, activeSession.userId),
          });
          if (dbUser) {
            user = {
              id: dbUser.id,
              name: dbUser.name,
              email: dbUser.email,
              avatar: dbUser.avatar,
              role: dbUser.role as "user" | "moderator" | "admin",
              plan: dbUser.plan as "free" | "pro" | "ultra",
              type: "local",
              phone: dbUser.phone,
            };
          }
        }

        if (user) {
          if (!hasBearerHeader) resHeaders?.append("Set-Cookie", sessionCookie(token, req));
          const authver = await getAuthVersion(user.type, user.id);
          await cacheResolvedSession(
            tokenHashHex,
            user,
            activeSession.expiresAt,
            authver,
          );
        }
      }
    }
  }

  // 2. Try Google OAuth (cookie) as secondary fallback ONLY when no explicit Bearer header was supplied
  if (!user && !hasBearerHeader) {
    const googleToken = parseCookie(req, "google_session");
    if (googleToken) {
      const { hex: tokenHashHex } = hashSessionToken(googleToken);

      // Fast Path (P1): 0 MySQL queries when principal is warm in Redis
      const cached = await getCachedResolvedSession(tokenHashHex);
      if (cached) {
        user = cached.user;
      } else {
        const activeSession = await validateActiveSessionToken(
          googleToken,
          "oauth",
        );
        if (activeSession) {
          const dbUser = await db.query.users.findFirst({
            where: eq(users.id, activeSession.userId),
          });
          if (dbUser) {
            user = {
              id: dbUser.id,
              name: dbUser.name,
              email: dbUser.email,
              avatar: dbUser.avatar,
              role: dbUser.role as "user" | "moderator" | "admin",
              plan: dbUser.plan as "free" | "pro" | "ultra",
              type: "oauth",
            };

            resHeaders?.append("Set-Cookie", sessionCookie(googleToken, req, "google_session"));
            const authver = await getAuthVersion("oauth", user.id);
            await cacheResolvedSession(
              tokenHashHex,
              user,
              activeSession.expiresAt,
              authver,
            );
          }
        }
      }
    }
  }

  return user;
}
