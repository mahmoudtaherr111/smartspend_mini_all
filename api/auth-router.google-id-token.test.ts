/**
 * Google sign-in from the mobile app (`auth.signInWithGoogle`, decision 0022). Once the token passes its check
 * (`api/lib/google-id-token.test.ts`), the procedure spends the sign-in's nonce once, finds or creates the account
 * the redirect flow would and returns a session token, under the strict sign-in limit, logging an event and ids only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "./context";
import { GoogleIdTokenRejected, GoogleKeysUnavailable } from "./lib/google-id-token";

const ANDROID = "android-client.apps.googleusercontent.com";
const NONCE = "q5Jr0dTzYxW1n8Kc3vB6mP2sA9eH4uLg7fZoXi_Rk-M";

const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  findUser: vi.fn(),
  findLinked: vi.fn(),
  password: vi.fn(),
  inserted: [] as Record<string, unknown>[],
  updated: [] as Record<string, unknown>[],
  createSession: vi.fn(),
  claimed: new Set<string>(),
  logged: [] as unknown[][],
  clients: {
    web: "web-client.apps.googleusercontent.com",
    android: ["android-client.apps.googleusercontent.com"],
    ios: [] as string[],
  },
}));

vi.mock("./queries/connection", () => ({
  db: {
    query: { users: { findFirst: mocks.findUser }, localUsers: { findFirst: mocks.findLinked } },
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        $returningId: async () => {
          mocks.inserted.push(values);
          return [{ id: 77 }];
        },
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          mocks.updated.push(values);
        },
      }),
    }),
  },
}));

vi.mock("./services/account-security", () => ({ tellAccount: vi.fn() }));

vi.mock("./lib/password-guesses", () => ({ countPasswordGuess: vi.fn() }));
vi.mock("./lib/current-session", () => ({ currentSessionHash: () => "session" }));

vi.mock("./local-auth-utils", () => ({
  comparePassword: mocks.password,
  generateToken: vi.fn(async (userId: number, type: string) => `session-for-${type}-${userId}`),
  createSession: mocks.createSession,
  getSessionMetadata: vi.fn((_req: unknown, ip: string) => ({ ipAddress: ip })),
  invalidateSession: vi.fn(),
}));

vi.mock("./lib/google-id-token", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/google-id-token")>();
  return { ...actual, verifyGoogleIdToken: mocks.verify, googleClientIdsFromEnv: () => mocks.clients };
});

vi.mock("./lib/log", () => {
  const record =
    (level: string) =>
    (...args: unknown[]) =>
      mocks.logged.push([level, ...args]);
  return {
    createLogger: () => ({ info: record("info"), warn: record("warn"), error: record("error"), debug: record("debug") }),
  };
});

vi.mock("./lib/redis-client", () => ({
  executeSlidingWindowRateLimit: vi.fn(async () => ({ allowed: true })),
  stateClaim: vi.fn(async (key: string) => {
    if (mocks.claimed.has(key)) return false;
    mocks.claimed.add(key);
    return true;
  }),
}));

import { authRouter } from "./auth-router";

let ipCounter = 0;
function caller(ip = `197.38.2.${++ipCounter}`) {
  return authRouter.createCaller({
    user: null,
    req: new Request("http://localhost/api/trpc/auth.signInWithGoogle", { method: "POST" }),
    resHeaders: new Headers(),
    ip,
  } as unknown as Context);
}

const identity = {
  sub: "109876543210",
  email: "mona@example.com",
  name: "Mona",
  picture: "https://lh3.googleusercontent.com/a/photo",
};

const storedUser = (overrides: Record<string, unknown> = {}) => ({
  id: 77,
  unionId: identity.sub,
  name: "Mona",
  email: identity.email,
  avatar: identity.picture,
  role: "user",
  plan: "free",
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.inserted.length = 0;
  mocks.updated.length = 0;
  mocks.logged.length = 0;
  mocks.claimed.clear();
  mocks.clients.android = [ANDROID];
  mocks.clients.ios = [];
  mocks.verify.mockResolvedValue(identity);
  mocks.findUser.mockReset();
  mocks.findLinked.mockReset();
});

describe("auth.signInWithGoogle", () => {
  it("creates the account the redirect flow would, and returns a session token", async () => {
    mocks.findUser.mockResolvedValueOnce(undefined).mockResolvedValueOnce(storedUser());

    const answer = await caller().signInWithGoogle({ idToken: "header.payload.signature", nonce: NONCE, createNew: true });

    expect(mocks.verify).toHaveBeenCalledWith("header.payload.signature", mocks.clients, { nonce: NONCE });
    expect(mocks.inserted).toEqual([
      expect.objectContaining({
        unionId: identity.sub,
        email: identity.email,
        name: "Mona",
        avatar: identity.picture,
        referralCode: expect.stringMatching(/^SS[0-9A-F]{8}$/),
      }),
    ]);
    expect(mocks.createSession).toHaveBeenCalledWith(77, "oauth", "session-for-oauth-77", expect.any(Object));
    expect(answer).toEqual({
      success: true,
      token: "session-for-oauth-77",
      accountType: "oauth",
      user: {
        id: 77,
        name: "Mona",
        email: identity.email,
        avatar: identity.picture,
        role: "user",
        plan: "free",
      },
    });
  });

  it("opens nothing for a new Google account until the person asks for a new one", async () => {
    const answer = await caller().signInWithGoogle({ idToken: "header.payload.signature", nonce: NONCE });

    expect(answer).toEqual({ success: false, newAccount: true });
    expect(mocks.inserted).toHaveLength(0);
    expect(mocks.createSession).not.toHaveBeenCalled();
    // The same token is still good for the answer that follows.
    expect(mocks.claimed.size).toBe(0);
  });

  it("opens the phone account a Google account was added to", async () => {
    mocks.findLinked.mockResolvedValue({ id: 5, name: "Mona", phone: "01000000000", role: "user", plan: "free" });

    const answer = await caller().signInWithGoogle({ idToken: "header.payload.signature", nonce: NONCE });

    expect(answer).toMatchObject({ accountType: "local", token: "session-for-local-5", user: { id: 5 } });
    expect(mocks.inserted).toHaveLength(0);
  });

  it("signs an existing account in by its Google id and records the sign-in", async () => {
    mocks.findUser.mockResolvedValueOnce(storedUser({ plan: "pro" }));

    const answer = await caller().signInWithGoogle({ idToken: "header.payload.signature", nonce: NONCE });

    expect(mocks.inserted).toHaveLength(0);
    expect(mocks.updated).toEqual([{ lastSignInAt: expect.any(Date) }]);
    expect(answer).toMatchObject({ user: { plan: "pro" } });
  });

  it("names a new account after its email when Google gives no name", async () => {
    mocks.verify.mockResolvedValue({ sub: "1", email: "sara.ali@example.com" });
    mocks.findUser.mockResolvedValueOnce(undefined).mockResolvedValueOnce(storedUser({ id: 78 }));

    await caller().signInWithGoogle({ idToken: "header.payload.signature", nonce: NONCE, createNew: true });

    expect(mocks.inserted[0]).toMatchObject({ name: "sara.ali" });
  });

  it("refuses a token that fails the check, writes nothing and logs only why", async () => {
    mocks.verify.mockRejectedValue(new GoogleIdTokenRejected("audience"));

    await expect(caller().signInWithGoogle({ idToken: "header.payload.signature", nonce: NONCE })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      message: "ماقدرناش نتأكد من حساب Google. جرّب تاني.",
    });
    expect(mocks.findUser).not.toHaveBeenCalled();
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(mocks.logged).toEqual([
      ["warn", { event: "auth.google_id_token.rejected", reason: "audience" }, expect.any(String)],
    ]);
  });

  it("says Google is unreachable when its keys cannot be fetched", async () => {
    mocks.verify.mockRejectedValue(new GoogleKeysUnavailable(new TypeError("fetch failed")));

    await expect(caller().signInWithGoogle({ idToken: "header.payload.signature", nonce: NONCE })).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("is off until a mobile client id is configured", async () => {
    mocks.clients.android = [];

    await expect(caller().signInWithGoogle({ idToken: "header.payload.signature", nonce: NONCE })).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("never logs the token, the email or the name", async () => {
    mocks.findUser.mockResolvedValueOnce(undefined).mockResolvedValueOnce(storedUser());

    await caller().signInWithGoogle({ idToken: "header.payload.signature", nonce: NONCE, createNew: true });

    expect(mocks.logged).toEqual([
      ["info", { event: "auth.google_id_token.signed_in", userId: 77, userType: "oauth", created: true }, expect.any(String)],
    ]);
    const written = JSON.stringify(mocks.logged);
    for (const secret of ["header.payload.signature", "session-for-oauth-77", identity.email, "Mona"]) {
      expect(written).not.toContain(secret);
    }
  });

  it("validates its input", async () => {
    await expect(caller().signInWithGoogle({ idToken: "", nonce: NONCE })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller().signInWithGoogle({ idToken: "x".repeat(8_193), nonce: NONCE })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("asks for the sign-in's nonce, of a length no guess reaches", async () => {
    const input = { idToken: "header.payload.signature" } as { idToken: string; nonce: string };
    await expect(caller().signInWithGoogle(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller().signInWithGoogle({ ...input, nonce: "short" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("signs in once per nonce: the same token and value sent again are refused", async () => {
    mocks.findUser.mockResolvedValue(storedUser());
    await caller().signInWithGoogle({ idToken: "header.payload.signature", nonce: NONCE });
    mocks.createSession.mockClear();

    await expect(
      caller().signInWithGoogle({ idToken: "header.payload.signature", nonce: NONCE }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", message: "ماقدرناش نتأكد من حساب Google. جرّب تاني." });
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(mocks.logged).toContainEqual([
      "warn",
      { event: "auth.google_id_token.rejected", reason: "replayed" },
      expect.any(String),
    ]);
    expect(JSON.stringify(mocks.logged)).not.toContain(NONCE);
  });

  it("spends no nonce on a token that fails its check", async () => {
    mocks.verify.mockRejectedValueOnce(new GoogleIdTokenRejected("signature"));
    await expect(caller().signInWithGoogle({ idToken: "a.b.c", nonce: NONCE })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(mocks.claimed.size).toBe(0);
  });

  it("shares the strict sign-in limit: 300 attempts per address in 15 minutes", async () => {
    mocks.verify.mockRejectedValue(new GoogleIdTokenRejected("signature"));
    const ip = "197.38.9.9";
    for (let attempt = 0; attempt < 300; attempt++) {
      await expect(caller(ip).signInWithGoogle({ idToken: "a.b.c", nonce: NONCE })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
    await expect(caller(ip).signInWithGoogle({ idToken: "a.b.c", nonce: NONCE })).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
  });
});

describe("auth.linkGoogle", () => {
  const phoneCaller = () =>
    authRouter.createCaller({
      user: { id: 5, type: "local", name: "Mona", role: "user", plan: "free" },
      req: new Request("http://localhost/api/trpc/auth.linkGoogle", { method: "POST" }),
      resHeaders: new Headers(),
      ip: "197.38.3.1",
    } as unknown as Context);
  const input = { idToken: "header.payload.signature", nonce: NONCE, password: "secret123" };

  beforeEach(() => {
    mocks.findLinked.mockResolvedValueOnce({ id: 5, password: "hash" }).mockResolvedValue(undefined);
    mocks.password.mockResolvedValue(true);
  });

  it("adds the Google account to the signed-in phone account", async () => {
    await expect(phoneCaller().linkGoogle(input)).resolves.toEqual({ success: true });
    expect(mocks.updated).toEqual([{ googleUnionId: identity.sub }]);
  });

  it("changes nothing on a wrong password", async () => {
    mocks.password.mockResolvedValue(false);
    await expect(phoneCaller().linkGoogle(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.updated).toEqual([]);
  });

  it("refuses a Google account that already opens another account", async () => {
    mocks.findUser.mockResolvedValue({ id: 9 });
    await expect(phoneCaller().linkGoogle(input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.updated).toEqual([]);
  });
});
