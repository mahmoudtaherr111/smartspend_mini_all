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

    const multiProto = await app.request("http://smartspend.ai/test?k=1", {
      headers: { "x-forwarded-proto": "HTTP, https", host: "smartspend.ai" },
    });
    expect(multiProto.status).toBe(301);
    expect(multiProto.headers.get("location")).toBe("https://smartspend.ai/test?k=1");

    const multiProtoEvil = await app.request("http://smartspend.ai/test", {
      headers: { "x-forwarded-proto": "http, https", host: "evil.example" },
    });
    expect(multiProtoEvil.status).toBe(400);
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

    // 1. Explicit invalid Bearer (any case or empty) + valid google_session cookie => MUST stay null
    for (const authHeader of [
      "Bearer expired-or-invalid-token",
      "bearer expired-or-invalid-token",
      "Bearer",
    ]) {
      const reqWithInvalidBearer = new Request("https://api.smartspend.ai/api/trpc/auth.me", {
        headers: {
          Authorization: authHeader,
          Cookie: "google_session=valid-google-cookie",
        },
      });
      const ctxBearer = await createContext(reqWithInvalidBearer);
      expect(ctxBearer.user, `expected null user for Authorization: ${authHeader}`).toBeNull();
    }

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

  it("savePushSubscription blocks SSRF endpoints and cross-user endpoint hijacks (even with an extra fcmToken)", async () => {
    vi.resetModules();

    const victimRow = {
      id: 99,
      userId: 10,
      userType: "local",
      endpoint: "https://fcm.googleapis.com/fcm/send/victim-sub",
      p256dh: "victim-p256dh-key",
      auth: "victim-auth-secret",
      fcmToken: null as string | null,
      deviceType: "web",
    };

    const insertValues = vi.fn(async () => [{ insertId: 100 }]);
    const updateWhere = vi.fn(async () => [{ affectedRows: 1 }]);
    let selectCall = 0;

    const selectMock = vi.fn(() => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            selectCall += 1;
            // First select in each call is by endpoint when endpoint is provided
            return selectCall % 2 === 1 ? [victimRow] : [];
          },
        }),
      }),
    }));

    vi.doMock("../../api/lib/ssrf-guard", async () => {
      const actual = await vi.importActual<typeof import("../../api/lib/ssrf-guard")>(
        "../../api/lib/ssrf-guard",
      );
      return {
        ...actual,
        assertSafePublicHttpsUrl: vi.fn(async (url: string) =>
          actual.assertSafePublicHttpsUrl(url, async () => [{ address: "142.250.185.10", family: 4 }]),
        ),
      };
    });

    vi.doMock("../../api/queries/connection", () => ({
      db: {
        select: selectMock,
        insert: vi.fn(() => ({ values: insertValues })),
        update: vi.fn(() => ({ set: () => ({ where: updateWhere }) })),
      },
    }));

    const { profileRouter } = await import("../../api/profile-router");
    const attackerCaller = profileRouter.createCaller({
      user: {
        id: 20,
        type: "local",
        name: "Attacker",
        email: null,
        avatar: null,
        role: "user",
        plan: "free",
        phone: "01000000000",
      },
      req: new Request("https://api.smartspend.ai/api/trpc"),
      ip: "203.0.113.1",
    });

    // 1. SSRF endpoint rejected
    await expect(
      attackerCaller.savePushSubscription({
        endpoint: "http://169.254.169.254/latest/meta-data/",
        p256dh: "k",
        auth: "a",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // 2. Cross-user endpoint hijack with wrong keys AND extra dummy fcmToken MUST fail FORBIDDEN
    selectCall = 0;
    await expect(
      attackerCaller.savePushSubscription({
        fcmToken: "attacker-fresh-fcm-token",
        endpoint: victimRow.endpoint,
        p256dh: "attacker-key",
        auth: "attacker-auth",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(insertValues).not.toHaveBeenCalled();
    expect(updateWhere).not.toHaveBeenCalled();

    // 3. Same browser (matching p256dh & auth) succeeds and reassigns row
    selectCall = 0;
    const ok = await attackerCaller.savePushSubscription({
      endpoint: victimRow.endpoint,
      p256dh: victimRow.p256dh,
      auth: victimRow.auth,
    });
    expect(ok).toEqual({ success: true });
    expect(updateWhere).toHaveBeenCalledTimes(1);

    vi.doUnmock("../../api/lib/ssrf-guard");
    vi.doUnmock("../../api/queries/connection");
    vi.resetModules();
  });

  it("admin addAiProvider and updateAiProvider reject private/non-HTTPS SSRF baseUrls", async () => {
    vi.resetModules();
    const { adminRouter } = await import("../../api/admin-router");
    const adminCaller = adminRouter.createCaller({
      user: {
        id: 1,
        type: "local",
        name: "Admin",
        email: null,
        avatar: null,
        role: "admin",
        plan: "ultra",
        phone: "01000000001",
      },
      req: new Request("https://api.smartspend.ai/api/trpc"),
      ip: "203.0.113.2",
    });

    await expect(
      adminCaller.addAiProvider({
        slug: "evil-meta",
        displayName: "Evil Metadata",
        protocol: "openai",
        baseUrl: "http://169.254.169.254/latest/meta-data/",
        apiKey: "test-key",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    await expect(
      adminCaller.updateAiProvider({
        id: 1,
        baseUrl: "https://127.0.0.1:8080/v1",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    vi.resetModules();
  });
});
