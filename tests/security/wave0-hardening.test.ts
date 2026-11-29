import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { hasExactPlanAmount } from "../../contracts/plans";
import { httpsRedirect } from "../../api/lib/security-headers";
import { generateToken } from "../../api/local-auth-utils";
import {
  assertEntityOwnership,
  validateWalletOwnership,
} from "../../api/lib/ownership-guard";

describe("Wave 0 security hardening regressions", () => {
  it("generateToken mints unique jti values for concurrent logins in the same second", async () => {
    const [t1, t2] = await Promise.all([
      generateToken(42, "local"),
      generateToken(42, "local"),
    ]);
    expect(t1).not.toBe(t2);
    const payload1 = JSON.parse(Buffer.from(t1.split(".")[1], "base64url").toString("utf8"));
    const payload2 = JSON.parse(Buffer.from(t2.split(".")[1], "base64url").toString("utf8"));
    expect(typeof payload1.jti).toBe("string");
    expect(payload1.jti).not.toBe(payload2.jti);
  });

  it("hasExactPlanAmount rejects non-numeric string/array/null coercions", () => {
    expect(hasExactPlanAmount("pro_monthly", 9900)).toBe(true);
    expect(hasExactPlanAmount("pro_monthly", "9900")).toBe(false);
    expect(hasExactPlanAmount("pro_monthly", [9900])).toBe(false);
    expect(hasExactPlanAmount("pro_monthly", null)).toBe(false);
    expect(hasExactPlanAmount("pro_monthly", 9900.5)).toBe(false);
  });

  it("httpsRedirect rejects malformed Host headers and enforces allowedHosts", async () => {
    const app = new Hono();
    app.use("*", httpsRedirect(true, new Set(["smartspend.ai", "api.smartspend.ai"])));
    app.get("/test", (c) => c.text("ok"));

    const allowed = await app.request("http://smartspend.ai/test?a=1", {
      headers: { "x-forwarded-proto": "http", host: "smartspend.ai" },
    });
    expect(allowed.status).toBe(301);
    expect(allowed.headers.get("location")).toBe("https://smartspend.ai/test?a=1");

    const evilHost = await app.request("http://smartspend.ai/test", {
      headers: { "x-forwarded-proto": "http", host: "evil.example" },
    });
    expect(evilHost.status).toBe(400);

    const injectedHost = await app.request("http://smartspend.ai/test", {
      headers: { "x-forwarded-proto": "http", host: "smartspend.ai@evil.example" },
    });
    expect(injectedHost.status).toBe(400);
  });

  it("ownership-guard fails closed if userType is omitted or invalid at runtime", async () => {
    expect(
      await validateWalletOwnership(1, 10, undefined as unknown as "local"),
    ).toBe(false);
    await expect(
      assertEntityOwnership({
        userId: 1,
        userType: "" as unknown as "local",
        walletId: 10,
      }),
    ).rejects.toThrow(/Unauthorized entity access/);
  });

  it("createContext does not fall back to google_session cookie when an invalid Bearer token is sent", async () => {
    vi.resetModules();
    const validateActiveSessionToken = vi.fn(async (token: string) =>
      token === "valid-google-cookie"
        ? { userId: 7, userType: "oauth" as const, expiresAt: new Date(Date.now() + 60_000) }
        : null,
    );
    vi.doMock("../../api/lib/session-validation", () => ({
      validateActiveSessionToken,
      getCachedResolvedSession: vi.fn(async () => null),
      cacheResolvedSession: vi.fn(async () => {}),
      getAuthVersion: vi.fn(async () => 1),
      hashSessionToken: vi.fn((t: string) => ({ hex: `h_${t}` })),
    }));
    vi.doMock("../../api/queries/connection", () => ({
      db: {
        query: {
          users: {
            findFirst: vi.fn(async () => ({
              id: 7,
              name: "Cookie User",
              email: "cookie@example.com",
              avatar: null,
              role: "user",
              plan: "free",
            })),
          },
          localUsers: { findFirst: vi.fn(async () => null) },
        },
      },
    }));

    const { createContext } = await import("../../api/context");

    // 1. Explicit invalid Bearer + valid google_session cookie => MUST stay null
    const reqWithInvalidBearer = new Request("https://api.smartspend.ai/api/trpc/auth.me", {
      headers: {
        Authorization: "Bearer expired-or-invalid-token",
        Cookie: "google_session=valid-google-cookie",
      },
    });
    const ctxBearer = await createContext(reqWithInvalidBearer);
    expect(ctxBearer.user).toBeNull();

    // 2. No Bearer header + valid google_session cookie => authenticates via cookie
    const reqCookieOnly = new Request("https://api.smartspend.ai/api/trpc/auth.me", {
      headers: {
        Cookie: "google_session=valid-google-cookie",
      },
    });
    const ctxCookie = await createContext(reqCookieOnly);
    expect(ctxCookie.user?.id).toBe(7);

    vi.doUnmock("../../api/lib/session-validation");
    vi.doUnmock("../../api/queries/connection");
    vi.resetModules();
  });
});
