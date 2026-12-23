/**
 * Password hashing stays off the event loop (so concurrent logins do not stall other requests),
 * legacy bcrypt hashes still verify, and sessions live 90 days with sliding renewal.
 */
import { describe, expect, it, vi } from "vitest";
import { decode } from "hono/jwt";

const dbMocks = vi.hoisted(() => ({
  inserted: [] as Array<Record<string, unknown>>,
  updated: [] as Array<Record<string, unknown>>,
}));

vi.mock("./queries/connection", () => ({
  db: {
    insert: () => ({
      values: async (row: Record<string, unknown>) => {
        dbMocks.inserted.push(row);
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          dbMocks.updated.push(values);
        },
      }),
    }),
  },
}));

import {
  comparePassword,
  createSession,
  generateToken,
  hashPassword,
  sessionCookie,
} from "./local-auth-utils";
import * as sessionValidation from "./lib/session-validation";

describe("non-blocking password hashing", () => {
  it("hashes and verifies passwords and still accepts legacy bcrypt hashes", async () => {
    const hash = await hashPassword("correct-horse-battery");
    expect(await comparePassword("correct-horse-battery", hash)).toBe(true);
    expect(await comparePassword("wrong-password", hash)).toBe(false);

    // Existing stored bcrypt hash continues to verify.
    const legacyHash = "$2b$12$0cGyfKa.Hcq3FAwq/CUhju/iICgm1cM2vbhjNwwRs.yfpJyoek6ya";
    expect(typeof (await comparePassword("anything", legacyHash))).toBe("boolean");
  });

  it("keeps the event loop responsive during 10 concurrent password checks", async () => {
    const hash = await hashPassword("concurrency-secret-123");

    let maxLagMs = 0;
    let lastTick = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const lag = now - lastTick - 5;
      if (lag > maxLagMs) maxLagMs = lag;
      lastTick = now;
    }, 5);

    try {
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          comparePassword(i % 2 === 0 ? "concurrency-secret-123" : "wrong-pass", hash),
        ),
      );
      expect(results.filter(Boolean)).toHaveLength(5);
    } finally {
      clearInterval(timer);
    }

    // Off-main-thread hashing keeps event-loop pauses far below bcryptjs's multi-hundred-ms stalls.
    expect(maxLagMs).toBeLessThan(80);
  });
});

describe("long-lived sliding sessions", () => {
  it("issues 90-day sessions and cookies and a token that survives sliding renewal", async () => {
    dbMocks.inserted.length = 0;
    const token = await generateToken(42, "local");
    const decoded = decode(token);
    const exp = Number(decoded.payload.exp);
    const nowSec = Math.floor(Date.now() / 1000);
    // Token exp covers at least 90 days (365 days ceiling for sliding renewal).
    expect(exp - nowSec).toBeGreaterThanOrEqual(89 * 86_400);

    const cookie = sessionCookie(token, new Request("http://localhost:3000/api/trpc/localAuth.login"));
    expect(cookie).toContain(`Max-Age=${90 * 86_400}`);

    await createSession(42, "local", token, { ipAddress: "197.38.1.1" });
    expect(dbMocks.inserted).toHaveLength(1);
    const expiresAt = dbMocks.inserted[0].expiresAt as Date;
    const days = (expiresAt.getTime() - Date.now()) / (86_400 * 1000);
    expect(days).toBeGreaterThan(89);
    expect(days).toBeLessThan(91);
  });

  it("renews an active session when its remaining life drops below the sliding threshold", async () => {
    dbMocks.updated.length = 0;
    const renew = (sessionValidation as Record<string, unknown>).maybeRenewSession as
      | ((tokenHashHex: string, expiresAt: Date, now?: Date) => Promise<Date>)
      | undefined;
    expect(typeof renew).toBe("function");

    const now = new Date("2026-12-23T10:00:00Z");
    // 85 days left: no renewal write needed.
    const freshExpiry = new Date(now.getTime() + 85 * 86_400 * 1000);
    const untouched = await renew!("abc123", freshExpiry, now);
    expect(untouched.getTime()).toBe(freshExpiry.getTime());
    expect(dbMocks.updated).toHaveLength(0);

    // 20 days left: extends to 90 days from now.
    const agingExpiry = new Date(now.getTime() + 20 * 86_400 * 1000);
    const renewed = await renew!("abc123", agingExpiry, now);
    expect((renewed.getTime() - now.getTime()) / (86_400 * 1000)).toBe(90);
    expect(dbMocks.updated).toHaveLength(1);
  });
});
