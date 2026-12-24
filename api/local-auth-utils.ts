import { sign } from "hono/jwt";
import { db } from "./queries/connection";
import { sessions } from "../db/schema";
import { env } from "./lib/env";
import { getClientIp, getIncomingHeader } from "./lib/get-client-ip";
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "crypto";
import type { HonoRequest } from "hono";

type SessionRequest = HonoRequest | Request;

export type SessionMetadata = {
  ipAddress?: string;
  userAgent?: string;
  installationId?: string;
};

const INSTALLATION_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** Reads the app's stable installation id header, when present and well-formed. */
export function readInstallationId(req: SessionRequest | undefined): string | undefined {
  if (!req) return undefined;
  const raw = getIncomingHeader(req, "x-installation-id")?.trim();
  return raw && INSTALLATION_ID_PATTERN.test(raw) ? raw : undefined;
}

export function getSessionMetadata(
  req: SessionRequest,
  resolvedIp?: string,
): SessionMetadata {
  return {
    ipAddress: resolvedIp || getClientIp(req),
    userAgent: getIncomingHeader(req, "user-agent")?.slice(0, 2_000),
    installationId: readInstallationId(req),
  };
}

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

function scryptAsync(
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem?: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

/**
 * Hashes a password with Node's native libuv-backed scrypt (off the main event loop).
 * Format: `$scrypt$<N>$<r>$<p>$<saltHex>$<derivedHex>`.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024,
  });
  return `$scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

/** Whether a stored password hash uses an older format that should be re-hashed on next sign-in. */
export function needsPasswordRehash(hash: string): boolean {
  return !hash.startsWith("$scrypt$");
}

/**
 * Verifies a password against a stored `$scrypt$` hash off the main thread, or falls back to
 * bcryptjs for legacy `$2a$`/`$2b$`/`$2y$` hashes so existing accounts keep signing in.
 */
export async function comparePassword(
  password: string,
  hash: string,
): Promise<boolean> {
  if (hash.startsWith("$scrypt$")) {
    const parts = hash.split("$");
    // ["", "scrypt", N, r, p, saltHex, keyHex]
    if (parts.length !== 7) return false;
    const N = Number(parts[2]);
    const r = Number(parts[3]);
    const p = Number(parts[4]);
    const salt = Buffer.from(parts[5], "hex");
    const expected = Buffer.from(parts[6], "hex");
    if (!Number.isSafeInteger(N) || N < 1024 || !Number.isSafeInteger(r) || r < 1 || !Number.isSafeInteger(p) || p < 1) {
      return false;
    }
    if (salt.length < 8 || expected.length < 16) return false;
    const derived = await scryptAsync(password, salt, expected.length, {
      N,
      r,
      p,
      maxmem: 128 * 1024 * 1024,
    });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  }
  if (hash.startsWith("$2a$") || hash.startsWith("$2b$") || hash.startsWith("$2y$")) {
    const bcrypt = await import("bcryptjs");
    return bcrypt.compare(password, hash);
  }
  return false;
}

/** How long an idle session lives (90 days), extended automatically while the person keeps using the app. */
export const SESSION_SECONDS = 60 * 60 * 24 * 90;

/**
 * A signed name for a session. It carries no end date: the session's row decides how long it lives, slides forward while
 * the app is used (`maybeRenewSession`) and is what a sign-out deletes, and no token opens anything without its row.
 */
export async function generateToken(
  userId: number,
  userType: "oauth" | "local",
): Promise<string> {
  return sign(
    {
      userId,
      userType,
      jti: randomUUID(),
    },
    env.JWT_SECRET,
  );
}

/** Whether the request reached us over https, directly or through a proxy that says so. */
function arrivedOverHttps(req: SessionRequest): boolean {
  if (getIncomingHeader(req, "x-forwarded-proto")?.split(",")[0]?.trim() === "https") return true;
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * The website's session: an HttpOnly cookie, so no script on the page can read the token (the website never stores
 * it). `SameSite=Lax` and the origin check in `api/lib/http-origin-security.ts` keep other sites from using it;
 * `Secure` in production and whenever the request came over https. The mobile app keeps the token from the answer in
 * the Keychain or Keystore and sends it as a Bearer header instead.
 */
export function sessionCookie(
  token: string,
  req: SessionRequest,
  name: "smartspend_token" | "google_session" = "smartspend_token",
): string {
  const secure = env.NODE_ENV === "production" || arrivedOverHttps(req) ? "; Secure" : "";
  return `${name}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_SECONDS}${secure}`;
}

export async function createSession(
  userId: number,
  userType: "oauth" | "local",
  token: string,
  metadata: SessionMetadata = {},
) {
  const expiresAt = new Date(Date.now() + SESSION_SECONDS * 1000);

  const tokenHash = createHash("sha256").update(token).digest("hex");

  await db.insert(sessions).values({
    userId,
    userType,
    token: null,
    tokenHash,
    installationId: metadata.installationId || null,
    expiresAt,
    ipAddress: metadata.ipAddress || null,
    userAgent: metadata.userAgent || null,
  });

  if (metadata.installationId) {
    const { replaceSessionsOfInstallation } = await import("./lib/access-control");
    await replaceSessionsOfInstallation(userType, userId, metadata.installationId, tokenHash);
  }
}

export async function invalidateSession(token: string) {
  // Signing out of one device: the token leaves the table and the cache, and the user's other devices are
  // left alone (api/lib/access-control.ts).
  const { revokeSessionByToken } = await import("./lib/access-control");
  await revokeSessionByToken(token);
}

// Smart phone validation for Egyptian numbers
export function cleanPhoneNumber(phone: string): string {
  // Convert Arabic numerals to English numerals
  const englishPhone = phone.replace(/[٠١٢٣٤٥٦٧٨٩]/g, function (d) {
    return (d.charCodeAt(0) - 1632).toString();
  });

  return englishPhone.replace(/\s/g, "").replace(/^\+?2/, "");
}

export function validatePhone(phone: string): {
  valid: boolean;
  message?: string;
} {
  const clean = cleanPhoneNumber(phone);

  if (!/^01[0-9]{9}$/.test(clean)) {
    return {
      valid: false,
      message: "رقم التليفون لازم يكون 11 رقم ويبدأ بـ 01",
    };
  }

  const prefix = clean.substring(0, 3);
  const validPrefixes = ["010", "011", "012", "015"];
  if (!validPrefixes.includes(prefix)) {
    return {
      valid: false,
      message: "أول 3 أرقام مش صحيحين. لازم يكونوا 010 أو 011 أو 012 أو 015",
    };
  }

  return { valid: true };
}

export function generateReferralCode(): string {
  return "SS" + randomBytes(4).toString("hex").toUpperCase().slice(0, 6);
}
