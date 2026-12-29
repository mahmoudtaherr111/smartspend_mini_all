/**
 * RFC 6238 TOTP and one-time recovery codes for staff accounts (decision 0100).
 *
 * Uses Node's built-in `node:crypto` only: SHA-1, 6 digits, 30-second steps, Base32 secrets, and HMAC-SHA256 hashes
 * for recovery codes. Arabic-Indic digits are accepted when a person types a code on an Arabic keyboard.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "./env";
import { arabicToEnglishNumbers } from "./text-normalizer";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const STEP_MS = 30_000;
const DIGITS = 6;
const WINDOW_STEPS = 1;

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(encoded: string): Buffer {
  const clean = encoded.toUpperCase().replace(/[\s=-]+/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error("Invalid Base32 character");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** 160-bit random secret encoded in RFC 4648 Base32 (32 characters, no padding). */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpStepAt(nowMs = Date.now()): number {
  return Math.floor(nowMs / STEP_MS);
}

/** Six-digit RFC 6238 TOTP code for `step`. */
export function totpCodeAt(secret: string, step: number): string {
  const key = base32Decode(secret);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 10 ** DIGITS).padStart(DIGITS, "0");
}

function equalDigits(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Verifies a 6-digit authenticator code within +/- 1 thirty-second step. Any step at or before `lastStep` is refused
 * so a code already spent cannot open a second session.
 */
export function verifyTotpCode(
  secret: string,
  rawCode: string,
  lastStep = 0,
  nowMs = Date.now(),
): { ok: true; step: number } | { ok: false } {
  const code = arabicToEnglishNumbers(rawCode).replace(/[\s-]+/g, "");
  if (!/^\d{6}$/.test(code)) return { ok: false };
  const current = totpStepAt(nowMs);
  for (let delta = -WINDOW_STEPS; delta <= WINDOW_STEPS; delta++) {
    const step = current + delta;
    if (step <= lastStep || step < 0) continue;
    if (equalDigits(totpCodeAt(secret, step), code)) {
      return { ok: true, step };
    }
  }
  return { ok: false };
}

/** Standard `otpauth://totp/...` URI for authenticator apps. */
export function totpOtpAuthUri(input: { secret: string; account: string; issuer?: string }): string {
  const issuer = input.issuer ?? "SmartSpend Admin";
  const label = encodeURIComponent(`${issuer}:${input.account}`);
  const params = new URLSearchParams({
    secret: input.secret,
    issuer,
    algorithm: "SHA1",
    digits: String(DIGITS),
    period: String(STEP_MS / 1000),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export interface RecoveryKeySecrets {
  gatewaySecret?: string;
  previousGatewaySecret?: string;
  jwtSecret: string;
}

/** Ordered HMAC secrets for recovery codes: current gateway secret, previous gateway secret, and JWT fallback. */
function recoverySecrets(secrets?: RecoveryKeySecrets): string[] {
  const src = secrets ?? {
    gatewaySecret: env.AI_GATEWAY_SECRET,
    previousGatewaySecret: env.AI_GATEWAY_SECRET_PREVIOUS,
    jwtSecret: env.JWT_SECRET,
  };
  const keys: string[] = [];
  for (const value of [src.gatewaySecret, src.previousGatewaySecret, src.jwtSecret]) {
    if (typeof value === "string" && value.length > 0 && !keys.includes(value)) {
      keys.push(value);
    }
  }
  return keys;
}

function normalizeRecovery(raw: string): string {
  return arabicToEnglishNumbers(raw).toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function hashRecoveryCode(raw: string, secret?: string): string {
  const key = secret ?? recoverySecrets()[0];
  return createHmac("sha256", key)
    .update(`staff-recovery:${normalizeRecovery(raw)}`)
    .digest("hex");
}

/** Generates `count` one-time recovery codes (`XXXXX-XXXXX`) and their stored hashes. */
export function generateRecoveryCodes(
  count = 8,
  secrets?: RecoveryKeySecrets,
): { plain: string[]; hashes: string[] } {
  const activeSecret = recoverySecrets(secrets)[0];
  const plain: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = randomBytes(10);
    let raw = "";
    for (const byte of bytes) raw += RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length];
    const formatted = `${raw.slice(0, 5)}-${raw.slice(5)}`;
    plain.push(formatted);
    hashes.push(hashRecoveryCode(formatted, activeSecret));
  }
  return { plain, hashes };
}

/** Checks a recovery code against stored hashes using all active/previous ring secrets; removes the matched hash when found. */
export function consumeRecoveryCode(
  rawCode: string,
  storedHashes: string[],
  secrets?: RecoveryKeySecrets,
): { matched: boolean; remaining: string[] } {
  const normalized = normalizeRecovery(rawCode);
  if (normalized.length < 8 || storedHashes.length === 0) {
    return { matched: false, remaining: storedHashes };
  }
  const candidates = recoverySecrets(secrets).map((secret) =>
    Buffer.from(hashRecoveryCode(normalized, secret), "hex"),
  );
  let matchedIndex = -1;
  for (let i = 0; i < storedHashes.length; i++) {
    const stored = Buffer.from(storedHashes[i], "hex");
    for (const candidate of candidates) {
      if (stored.length === candidate.length && timingSafeEqual(stored, candidate)) {
        matchedIndex = i;
      }
    }
  }
  if (matchedIndex === -1) return { matched: false, remaining: storedHashes };
  return {
    matched: true,
    remaining: storedHashes.filter((_, index) => index !== matchedIndex),
  };
}
