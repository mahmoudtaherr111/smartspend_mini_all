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
  hashSessionToken,
  type ActiveSession,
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
  /**
   * Staff only: until when this session may use the admin console, in milliseconds. Set by the second step
   * (api/staff-access-router.ts); a staff account without it is an ordinary account.
   */
  staffUntil?: number;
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
  /** Which session signed the request in: the hash its row is kept under. Missing on calls made inside the server. */
  sessionHash?: string;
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
  let signedIn: SignedIn | null;
  try {
    // Everything a person opens begins with this: it does not wait behind other people's statistics.
    signedIn = await askingFirst(() => signedInUser(req, resHeaders));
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

  return {
    user: signedIn?.user ?? null,
    ...(signedIn ? { sessionHash: signedIn.sessionHash } : {}),
    req,
    ip: getClientIp(req, directIp),
    ...(language ? { language: appLanguageOf(language) } : {}),
    resHeaders,
  };
}

/** The account a session belongs to, as a request knows it; null when the account is gone. */
async function accountOf(session: ActiveSession): Promise<UnifiedUser | null> {
  const row =
    session.userType === "oauth"
      ? await db.query.users.findFirst({ where: eq(users.id, session.userId) })
      : await db.query.localUsers.findFirst({ where: eq(localUsers.id, session.userId) });
  if (!row) return null;
  const role = row.role as UnifiedUser["role"];
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    avatar: row.avatar,
    role,
    plan: row.plan as UnifiedUser["plan"],
    type: session.userType,
    ...("phone" in row ? { phone: row.phone } : {}),
    ...(role !== "user" && session.staffUntil ? { staffUntil: session.staffUntil.getTime() } : {}),
  };
}

type SignedIn = { user: UnifiedUser; sessionHash: string };

/** Who a token signs in: from the cache with no database read, else from its session's row, which is then cached. */
async function signedInBy(token: string, expectedUserType?: "oauth", onRead?: () => void): Promise<SignedIn | null> {
  const { hex: sessionHash } = hashSessionToken(token);
  const cached = await getCachedResolvedSession(sessionHash);
  if (cached) return { user: cached.user, sessionHash };

  const session = await validateActiveSessionToken(token, expectedUserType);
  const user = session && (await accountOf(session));
  if (!user) return null;
  onRead?.();
  await cacheResolvedSession(sessionHash, user, session.expiresAt, session.authVersion);
  return { user, sessionHash };
}

/**
 * Whose request this is by its token or cookie; null when it carries none that opens a session. A cookie whose session
 * was read from the database is set again for another ninety days, so a browser in use never loses it.
 */
async function signedInUser(req: HonoRequest | Request, resHeaders?: Headers): Promise<SignedIn | null> {
  // The Authorization header comes before any cookie, and a request that carries one is never signed in by a cookie.
  const authHeader = getAuthHeader(req)?.trim();
  if (authHeader && /^Bearer(?:\s|$)/i.test(authHeader)) {
    const token = authHeader.replace(/^Bearer\s*/i, "").trim();
    return token ? signedInBy(token) : null;
  }

  const ownToken = (parseCookie(req, "smartspend_token") || parseCookie(req, "local_session"))?.trim();
  const signedIn = ownToken
    ? await signedInBy(ownToken, undefined, () => resHeaders?.append("Set-Cookie", sessionCookie(ownToken, req)))
    : null;
  if (signedIn) return signedIn;

  const googleToken = parseCookie(req, "google_session");
  return googleToken
    ? signedInBy(googleToken, "oauth", () => resHeaders?.append("Set-Cookie", sessionCookie(googleToken, req, "google_session")))
    : null;
}
