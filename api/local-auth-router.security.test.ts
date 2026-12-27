import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import type { Context } from "./context";

const mocks = vi.hoisted(() => ({
  findLocalUser: vi.fn(),
  comparePassword: vi.fn(),
  createSession: vi.fn(),
  beginLoginAttempt: vi.fn(),
  recordLoginFailure: vi.fn(),
  completeSuccessfulLogin: vi.fn(),
  releaseLoginAttempt: vi.fn(),
  setLoginRateLimitHeaders: vi.fn(),
  executeSlidingWindowRateLimit: vi.fn(),
  updateWhere: vi.fn(),
}));

vi.mock("./queries/connection", () => ({
  db: {
    query: {
      localUsers: { findFirst: mocks.findLocalUser },
    },
    update: vi.fn(() => ({
      set: vi.fn(() => ({ where: mocks.updateWhere })),
    })),
  },
}));

vi.mock("./local-auth-utils", () => ({
  hashPassword: vi.fn(),
  comparePassword: mocks.comparePassword,
  needsPasswordRehash: vi.fn(() => false),
  generateToken: vi.fn(async () => "signed-test-token"),
  createSession: mocks.createSession,
  validatePhone: vi.fn(() => ({ valid: true })),
  generateReferralCode: vi.fn(() => "SSTEST"),
  cleanPhoneNumber: vi.fn((phone: string) => phone.replace(/\D/g, "")),
  getSessionMetadata: vi.fn((_req, ip: string) => ({ ipAddress: ip })),
  sessionCookie: vi.fn((token: string) => `smartspend_token=${token}; HttpOnly; SameSite=Lax; Path=/`),
}));

vi.mock("./lib/login-protection", () => ({
  beginLoginAttempt: mocks.beginLoginAttempt,
  recordLoginFailure: mocks.recordLoginFailure,
  completeSuccessfulLogin: mocks.completeSuccessfulLogin,
  releaseLoginAttempt: mocks.releaseLoginAttempt,
  setLoginRateLimitHeaders: mocks.setLoginRateLimitHeaders,
  loginRateLimitError: (retryAfterMs: number) =>
    new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "مش قادرين نسجّل دخولك دلوقتي. استنى شوية وجرّب تاني.",
      cause: Object.assign(new Error("limited"), {
        retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
      }),
    }),
}));

vi.mock("./lib/redis-client", () => ({
  executeSlidingWindowRateLimit: mocks.executeSlidingWindowRateLimit,
  releaseSlidingWindowHit: vi.fn(async () => undefined),
  stateGet: vi.fn(async () => null),
  stateSet: vi.fn(async () => undefined),
  stateDel: vi.fn(async () => undefined),
  stateClaim: vi.fn(async () => true),
}));

vi.mock("./lib/settings-cache", () => ({
  getSystemSettings: vi.fn(async () => ({})),
}));

vi.mock("./lib/whatsapp/outbox", () => ({ enqueueMessage: vi.fn(), sendMessageNow: vi.fn() }));

vi.mock("./services/user-purge-service", () => ({
  purgeUserData: vi.fn(),
}));

import { localAuthRouter } from "./local-auth-router";

const allowedAttempt = {
  allowed: true,
  backend: "memory" as const,
  limit: 5,
  remaining: 5,
  retryAfterMs: 0,
  attemptId: "attempt-id",
  keys: {},
  security: {},
};

function context(): Context {
  return {
    user: null,
    req: new Request("http://localhost/api/trpc/localAuth.login", {
      method: "POST",
      headers: { "user-agent": "security-test" },
    }),
    ip: "203.0.113.44",
    resHeaders: new Headers(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.executeSlidingWindowRateLimit.mockResolvedValue({
    allowed: true,
    remaining: 399,
    resetMs: 0,
  });
  mocks.beginLoginAttempt.mockResolvedValue({ ...allowedAttempt });
  mocks.recordLoginFailure.mockResolvedValue({
    limit: 5,
    remaining: 4,
    retryAfterMs: 0,
  });
  mocks.comparePassword.mockResolvedValue(false);
  mocks.createSession.mockResolvedValue(undefined);
  mocks.completeSuccessfulLogin.mockResolvedValue(undefined);
  mocks.releaseLoginAttempt.mockResolvedValue(undefined);
  mocks.updateWhere.mockResolvedValue(undefined);
});

describe("local password login security boundary", () => {
  it("rejects a limited request before database or bcrypt work", async () => {
    mocks.beginLoginAttempt.mockResolvedValue({
      ...allowedAttempt,
      allowed: false,
      remaining: 0,
      retryAfterMs: 30_000,
      reason: "account_backoff",
    });

    await expect(
      localAuthRouter.createCaller(context()).login({
        phone: "01012345678",
        password: "wrong-password",
      }),
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });

    expect(mocks.findLocalUser).not.toHaveBeenCalled();
    expect(mocks.comparePassword).not.toHaveBeenCalled();
    expect(mocks.recordLoginFailure).not.toHaveBeenCalled();
  });

  it("makes nonexistent-account and wrong-password failures indistinguishable", async () => {
    mocks.findLocalUser.mockResolvedValueOnce(undefined);
    let missingError: unknown;
    try {
      await localAuthRouter.createCaller(context()).login({
        phone: "01011111111",
        password: "wrong-password",
      });
    } catch (error) {
      missingError = error;
    }

    expect(mocks.comparePassword).toHaveBeenLastCalledWith(
      "wrong-password",
      expect.stringMatching(/^\$scrypt\$16384\$8\$1\$/),
    );
    expect(mocks.recordLoginFailure).toHaveBeenCalledTimes(1);

    mocks.findLocalUser.mockResolvedValueOnce({
      id: 10,
      phone: "01011111111",
      password: "$2b$12$real-user-hash",
      name: "Test user",
      role: "user",
      plan: "free",
    });
    let passwordError: unknown;
    try {
      await localAuthRouter.createCaller(context()).login({
        phone: "01011111111",
        password: "wrong-password",
      });
    } catch (error) {
      passwordError = error;
    }

    expect(missingError).toMatchObject({
      code: "UNAUTHORIZED",
      message: "رقم التليفون أو الباسورد غلط",
    });
    expect(passwordError).toMatchObject({
      code: "UNAUTHORIZED",
      message: "رقم التليفون أو الباسورد غلط",
    });
    expect(mocks.recordLoginFailure).toHaveBeenCalledTimes(2);
  });

  it("clears account protection only after a valid password", async () => {
    mocks.findLocalUser.mockResolvedValue({
      id: 10,
      phone: "01011111111",
      password: "$2b$12$real-user-hash",
      name: "Test user",
      role: "admin",
      plan: "ultra",
    });
    mocks.comparePassword.mockResolvedValue(true);

    await expect(
      localAuthRouter.createCaller(context()).login({
        phone: "01011111111",
        password: "correct-password",
      }),
    ).resolves.toMatchObject({
      success: true,
      token: "signed-test-token",
      user: { id: 10, role: "admin", plan: "ultra" },
    });

    expect(mocks.completeSuccessfulLogin).toHaveBeenCalledTimes(1);
    expect(mocks.recordLoginFailure).not.toHaveBeenCalled();
    expect(mocks.createSession).toHaveBeenCalledTimes(1);
  });

  it("asks for a Turnstile check on a shared-IP burst and lets a valid password pass once verified", async () => {
    mocks.beginLoginAttempt.mockResolvedValueOnce({
      ...allowedAttempt,
      allowed: false,
      challengeRequired: true,
      remaining: 0,
      retryAfterMs: 60_000,
      reason: "ip_burst_limit",
    });

    await expect(
      localAuthRouter.createCaller(context()).login({
        phone: "01022223333",
        password: "correct-password",
      }),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });

    // With a Turnstile token, login re-checks with humanCheckPassed: true and lets the valid password in.
    mocks.beginLoginAttempt
      .mockResolvedValueOnce({
        ...allowedAttempt,
        allowed: false,
        challengeRequired: true,
        remaining: 0,
        retryAfterMs: 60_000,
        reason: "ip_burst_limit",
      })
      .mockResolvedValueOnce({ ...allowedAttempt });
    mocks.findLocalUser.mockResolvedValue({
      id: 22,
      phone: "01022223333",
      password: "$scrypt$16384$8$1$00112233445566778899aabbccddeeff$00",
      name: "Shared IP user",
      role: "user",
      plan: "free",
    });
    mocks.comparePassword.mockResolvedValue(true);

    await expect(
      localAuthRouter.createCaller(context()).login({
        phone: "01022223333",
        password: "correct-password",
        turnstileToken: "1x0000000000000000000000000000000AA",
      } as never),
    ).resolves.toMatchObject({ success: true, user: { id: 22 } });
  });
});
