import { verify } from "hono/jwt";
import { and, eq, gt } from "drizzle-orm";
import { createHash } from "crypto";
import { sessions } from "../../db/schema";
import { db } from "../queries/connection";
import { env } from "./env";
import { CacheKeys } from "./cache-keys";
import { cacheGet, cacheSet, cacheDel, cacheIncr } from "./redis-client";
import { SESSION_SECONDS } from "../local-auth-utils";
import type { UnifiedUser } from "../context";

/** Renew an active session when less than 60 days remain (at most once every 30 days of use). */
export const SESSION_RENEW_THRESHOLD_MS = 60 * 24 * 60 * 60 * 1000;

/**
 * Slides an active session's expiry forward to a fresh 90-day window when its remaining life drops below
 * `SESSION_RENEW_THRESHOLD_MS`. Never fails the caller on a transient write hiccup.
 */
export async function maybeRenewSession(
  tokenHashHex: string,
  expiresAt: Date,
  now: Date = new Date(),
): Promise<Date> {
  if (expiresAt.getTime() - now.getTime() >= SESSION_RENEW_THRESHOLD_MS) {
    return expiresAt;
  }
  const renewed = new Date(now.getTime() + SESSION_SECONDS * 1000);
  try {
    await db
      .update(sessions)
      .set({ expiresAt: renewed })
      .where(eq(sessions.tokenHash, tokenHashHex));
    return renewed;
  } catch {
    return expiresAt;
  }
}

export type SessionUserType = "oauth" | "local";

export type ActiveSession = {
  userId: number;
  userType: SessionUserType;
  token: string;
  tokenHash: string;
  expiresAt: Date;
  /** Until when it may use the admin console (the second step, decision 0100). */
  staffUntil: Date | null;
  /**
   * The person's auth version read before the row was. What is cached about this session is cached under it, so a
   * session ended or a role changed since then is never remembered as it was.
   */
  authVersion: number;
};

export type CachedSessionPayload = {
  user: UnifiedUser;
  authver: number;
  expiresAtMs: number;
};

function isSessionUserType(value: unknown): value is SessionUserType {
  return value === "oauth" || value === "local";
}

/**
 * SHA-256 session token hashing (Decision 3 / P1).
 * Returns both the 32-byte Buffer and 64-character lowercase hex representation.
 */
export function hashSessionToken(token: string): { binary: Buffer; hex: string } {
  const hash = createHash("sha256").update(token).digest();
  return {
    binary: hash,
    hex: hash.toString("hex"),
  };
}

/**
 * Gets the current auth version for a user.
 * Defaults to 1 if unset.
 */
export async function getAuthVersion(
  userType: string,
  userId: number | string,
): Promise<number> {
  const key = CacheKeys.authVer(userType, userId);
  const raw = await cacheGet(key);
  if (!raw) return 0;
  const num = parseInt(raw, 10);
  return Number.isSafeInteger(num) ? num : 0;
}

/**
 * Atomically bumps the auth version for a user (logout, password change, plan change).
 * Invalidates all existing cached sessions for this user without scanning keys.
 */
export async function bumpAuthVersion(
  userType: string,
  userId: number | string,
): Promise<number> {
  const key = CacheKeys.authVer(userType, userId);
  return cacheIncr(key);
}

/**
 * Reads cached UnifiedUser directly from Redis in O(1).
 * Returns null if missing, expired, or authver is stale.
 */
export async function getCachedResolvedSession(
  tokenHashHex: string,
): Promise<{ user: UnifiedUser; authver: number; expiresAt: Date } | null> {
  const key = CacheKeys.session(tokenHashHex);
  const raw = await cacheGet(key);
  if (!raw) return null;

  try {
    const payload = JSON.parse(raw) as CachedSessionPayload;
    if (!payload || !payload.user) return null;

    // Check lifetime
    if (payload.expiresAtMs <= Date.now()) {
      await cacheDel(key);
      return null;
    }

    // Check auth version (immediate revocation)
    const currentAuthVer = await getAuthVersion(
      payload.user.type,
      payload.user.id,
    );
    if (payload.authver !== currentAuthVer) {
      // Stale authver (user logged out or changed plan/role)
      await cacheDel(key);
      return null;
    }

    return {
      user: payload.user,
      authver: payload.authver,
      expiresAt: new Date(payload.expiresAtMs),
    };
  } catch {
    await cacheDel(key);
    return null;
  }
}

/**
 * Caches the resolved UnifiedUser in Redis.
 * TTL is min(session remaining lifetime, 15 minutes).
 */
export async function cacheResolvedSession(
  tokenHashHex: string,
  user: UnifiedUser,
  expiresAt: Date,
  authver: number,
): Promise<void> {
  const key = CacheKeys.session(tokenHashHex);
  const remainingSecs = Math.floor((expiresAt.getTime() - Date.now()) / 1000);
  if (remainingSecs <= 0) return;

  const ttlSeconds = Math.min(remainingSecs, 15 * 60); // 15-minute sliding principal cache
  const payload: CachedSessionPayload = {
    user,
    authver,
    expiresAtMs: expiresAt.getTime(),
  };

  await cacheSet(key, ttlSeconds, JSON.stringify(payload));
}

/**
 * Invalidates session cache immediately (on logout).
 */
export async function invalidateCachedSession(
  token: string,
  userType?: string,
  userId?: number,
): Promise<void> {
  const { hex } = hashSessionToken(token);
  await cacheDel(CacheKeys.session(hex));
  if (userType && userId) {
    await bumpAuthVersion(userType, userId);
  }
}

/**
 * Verifies the signed JWT and checks database session by token_hash.
 * Null means this token opens no session. A database that cannot answer throws: it says nothing about the session.
 */
export async function validateActiveSessionToken(
  token: string,
  expectedUserType?: SessionUserType,
): Promise<ActiveSession | null> {
  if (!token) return null;

  // Only a bad or expired signature is caught.
  const payload = await verify(token, env.JWT_SECRET, "HS256").catch(() => null);
  const userId = Number(payload?.userId);
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;

  const tokenUserType = payload?.userType;
  if (tokenUserType !== undefined && !isSessionUserType(tokenUserType)) return null;
  if (expectedUserType && tokenUserType && tokenUserType !== expectedUserType) return null;

  const userType = expectedUserType ?? (tokenUserType || "local");
  if (!isSessionUserType(userType)) return null;

  const { hex: tokenHashHex } = hashSessionToken(token);
  const authVersion = await getAuthVersion(userType, userId);

  // Strictly lookup by tokenHash; plaintext fallback eliminated
  const session = await db.query.sessions.findFirst({
    where: and(
      eq(sessions.tokenHash, tokenHashHex),
      eq(sessions.userId, userId),
      eq(sessions.userType, userType),
      gt(sessions.expiresAt, new Date()),
    ),
  });

  if (!session) return null;

  const expiresAt = await maybeRenewSession(
    session.tokenHash || tokenHashHex,
    new Date(session.expiresAt),
  );

  return {
    userId,
    userType,
    token,
    tokenHash: session.tokenHash || tokenHashHex,
    expiresAt,
    staffUntil: session.staffUntil ?? null,
    authVersion,
  };
}
