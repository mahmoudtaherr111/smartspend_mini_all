/**
 * Device and credential revocation:
 * - Ending all sessions deletes passkeys, push registrations and capture devices along with sessions.
 * - Ending other sessions deletes passkeys, revokes other installations' capture devices and removes
 *   other installations' push registrations (or all of them when the surviving session has no installation id).
 * - Ending one session with an installation id stops that installation's capture device and push row too.
 * - Passkey registration/sign-in stays switched off while the website is parked, and requires the password
 *   for phone accounts when enabled.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  sessions: [] as Array<{
    id: number;
    userId: number;
    userType: "local" | "oauth";
    token: string | null;
    tokenHash: string;
    installationId?: string | null;
    expiresAt?: Date;
  }>,
  pushes: [] as Array<{
    id: number;
    userId: number;
    userType: "local" | "oauth";
    installationId?: string | null;
  }>,
  credentials: [] as Array<{
    id: string;
    userId: number;
    userType: "local" | "oauth";
  }>,
  captureCalls: [] as Array<{ fn: string; args: unknown[] }>,
  cacheDelCalls: [] as string[],
  authVerBumps: [] as Array<[string, number]>,
  deletedTables: [] as string[],
  localUser: { id: 7, phone: "01012345678", password: "hashed-password" } as Record<string, unknown> | undefined,
}));

vi.mock("../queries/connection", () => {
  function tableName(table: unknown): string {
    const sym = Object.getOwnPropertySymbols(table as object).find((s) => s.toString().includes("Name"));
    return sym ? String((table as Record<symbol, unknown>)[sym]) : "";
  }

  function collectText(expr: unknown): string {
    if (!expr || typeof expr !== "object") return "";
    const chunks = (expr as { queryChunks?: unknown[] }).queryChunks;
    if (!Array.isArray(chunks)) {
      if ("value" in expr && Array.isArray((expr as { value: unknown }).value)) {
        return ((expr as { value: string[] }).value).join("");
      }
      return "";
    }
    return chunks.map(collectText).join(" ");
  }

  function collectParams(expr: unknown): Array<{ col?: string; op: string; val?: unknown }> {
    const out: Array<{ col?: string; op: string; val?: unknown }> = [];
    function walk(node: unknown) {
      if (!node || typeof node !== "object") return;
      const chunks = (node as { queryChunks?: unknown[] }).queryChunks;
      if (!Array.isArray(chunks)) return;
      const subs = chunks.filter((c) => c && typeof c === "object" && "queryChunks" in c);
      if (subs.length > 0) {
        for (const s of subs) walk(s);
        return;
      }
      const txt = collectText(node).toLowerCase();
      const col = chunks.find((c) => c && typeof c === "object" && "name" in c) as { name: string } | undefined;
      const param = chunks.find(
        (c) => c && typeof c === "object" && "value" in c && !Array.isArray((c as { value: unknown }).value),
      ) as { value: unknown } | undefined;
      if (col) {
        const camel = col.name.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
        if (txt.includes("is null")) out.push({ col: camel, op: "isNull" });
        else if (txt.includes("<>") || txt.includes("!=")) out.push({ col: camel, op: "ne", val: param?.value });
        else if (txt.includes(">")) out.push({ col: camel, op: "gt", val: param?.value });
        else if (param) out.push({ col: camel, op: "eq", val: param.value });
      }
    }
    walk(expr);
    return out;
  }

  function matches(expr: unknown, row: Record<string, unknown>): boolean {
    if (!expr) return true;
    const txt = collectText(expr).toLowerCase();
    // Handle `or(isNull(installationId), ne(installationId, keep))` combined with userId/userType
    const conds = collectParams(expr);
    if (txt.includes(" or ")) {
      const base = conds.filter((c) => c.col !== "installationId");
      const inst = conds.filter((c) => c.col === "installationId");
      const baseOk = base.every((c) => (c.op === "eq" ? row[c.col!] === c.val : row[c.col!] !== c.val));
      const instOk = inst.some((c) =>
        c.op === "isNull" ? row.installationId == null : c.op === "ne" ? row.installationId !== c.val : row.installationId === c.val,
      );
      return baseOk && instOk;
    }
    return conds.every((c) => {
      if (c.op === "isNull") return row[c.col!] == null;
      if (c.op === "ne") return row[c.col!] !== c.val;
      if (c.op === "gt") return Number(row[c.col!]) > Number(c.val);
      return row[c.col!] === c.val;
    });
  }

  const fakeDb = {
    query: {
      sessions: {
        findFirst: async ({ where }: { where?: unknown } = {}) =>
          state.sessions.find((s) => matches(where, s as unknown as Record<string, unknown>)),
        findMany: async ({ where }: { where?: unknown } = {}) =>
          state.sessions.filter((s) => matches(where, s as unknown as Record<string, unknown>)),
      },
      localUsers: {
        findFirst: async () => state.localUser,
      },
      userCredentials: {
        findMany: async () => [],
      },
    },
    delete: (table: unknown) => {
      const name = tableName(table);
      return {
        where: async (where: unknown) => {
          state.deletedTables.push(name);
          if (name === "sessions") {
            state.sessions = state.sessions.filter((r) => !matches(where, r as unknown as Record<string, unknown>));
          } else if (name === "push_subscriptions") {
            state.pushes = state.pushes.filter((r) => !matches(where, r as unknown as Record<string, unknown>));
          } else if (name === "user_credentials") {
            state.credentials = state.credentials.filter((r) => !matches(where, r as unknown as Record<string, unknown>));
          }
        },
      };
    },
  };

  return { db: fakeDb, getDb: () => fakeDb };
});

vi.mock("./redis-client", () => ({
  cacheDel: vi.fn(async (key: string) => {
    state.cacheDelCalls.push(key);
  }),
  executeSlidingWindowRateLimit: vi.fn(async () => ({ allowed: true })),
  releaseSlidingWindowHit: vi.fn(async () => undefined),
  stateGet: vi.fn(async () => null),
  stateSet: vi.fn(async () => undefined),
  stateDel: vi.fn(async () => undefined),
  stateClaim: vi.fn(async () => true),
}));

vi.mock("./session-validation", () => ({
  bumpAuthVersion: vi.fn(async (type: string, id: number) => {
    state.authVerBumps.push([type, id]);
    return state.authVerBumps.length;
  }),
  hashSessionToken: (token: string) => ({ hex: `hash:${token}`, binary: Buffer.from(token) }),
}));

vi.mock("./capture/devices", () => ({
  revokeAllCaptureDevices: vi.fn(async (...args: unknown[]) => {
    state.captureCalls.push({ fn: "revokeAllCaptureDevices", args });
  }),
  revokeOtherCaptureDevices: vi.fn(async (...args: unknown[]) => {
    state.captureCalls.push({ fn: "revokeOtherCaptureDevices", args });
  }),
  revokeCaptureDeviceByInstallation: vi.fn(async (...args: unknown[]) => {
    state.captureCalls.push({ fn: "revokeCaptureDeviceByInstallation", args });
  }),
}));

import { replaceSessionsOfInstallation, revokeAllSessions, revokeOtherSessions, revokeSession } from "./access-control";
import { webauthnRouter } from "../webauthn-router";
import { env } from "./env";

const soon = new Date(Date.now() + 86_400_000);

beforeEach(() => {
  state.sessions = [];
  state.pushes = [];
  state.credentials = [];
  state.captureCalls = [];
  state.cacheDelCalls = [];
  state.authVerBumps = [];
  state.deletedTables = [];
  env.SERVE_WEB_APP = "false";
});

describe("ending sessions also ends passkeys, pushes and capture devices", () => {
  it("revokeAllSessions removes passkeys, push rows, capture devices and sessions", async () => {
    state.sessions.push({ id: 1, userId: 7, userType: "local", token: null, tokenHash: "h1", installationId: "inst-1" });
    state.pushes.push({ id: 10, userId: 7, userType: "local", installationId: "inst-1" });
    state.credentials.push({ id: "cred-1", userId: 7, userType: "local" });

    await revokeAllSessions("local", 7);

    expect(state.sessions).toHaveLength(0);
    expect(state.pushes).toHaveLength(0);
    expect(state.credentials).toHaveLength(0);
    expect(state.captureCalls).toContainEqual({ fn: "revokeAllCaptureDevices", args: [{ userId: 7, userType: "local" }] });
    expect(state.authVerBumps).toContainEqual(["local", 7]);
  });

  it("revokeOtherSessions stops the other phone's capture device, pushes and passkeys while keeping the current installation", async () => {
    state.sessions.push(
      { id: 1, userId: 7, userType: "local", token: null, tokenHash: "h-keep", installationId: "inst-keep" },
      { id: 2, userId: 7, userType: "local", token: null, tokenHash: "h-lost", installationId: "inst-lost" },
    );
    state.pushes.push(
      { id: 10, userId: 7, userType: "local", installationId: "inst-keep" },
      { id: 11, userId: 7, userType: "local", installationId: "inst-lost" },
      { id: 12, userId: 7, userType: "local", installationId: null },
    );
    state.credentials.push({ id: "cred-lost", userId: 7, userType: "local" });

    await revokeOtherSessions("local", 7, "h-keep");

    expect(state.sessions.map((s) => s.id)).toEqual([1]);
    expect(state.pushes.map((p) => p.id)).toEqual([10]);
    expect(state.credentials).toHaveLength(0);
    expect(state.captureCalls).toContainEqual({
      fn: "revokeOtherCaptureDevices",
      args: [{ userId: 7, userType: "local" }, "inst-keep"],
    });
    expect(state.authVerBumps).toContainEqual(["local", 7]);
  });

  it("revokeSession stops the revoked installation's push row and capture device", async () => {
    state.sessions.push(
      { id: 1, userId: 7, userType: "local", token: null, tokenHash: "h-keep", installationId: "inst-keep" },
      { id: 2, userId: 7, userType: "local", token: null, tokenHash: "h-lost", installationId: "inst-lost" },
    );
    state.pushes.push(
      { id: 10, userId: 7, userType: "local", installationId: "inst-keep" },
      { id: 11, userId: 7, userType: "local", installationId: "inst-lost" },
    );

    const revoked = await revokeSession({ sessionId: 2, owner: { userId: 7, userType: "local" } });

    expect(revoked).toBe(true);
    expect(state.sessions.map((s) => s.id)).toEqual([1]);
    expect(state.pushes.map((p) => p.id)).toEqual([10]);
    expect(state.captureCalls).toContainEqual({
      fn: "revokeCaptureDeviceByInstallation",
      args: [{ userId: 7, userType: "local" }, "inst-lost"],
    });
  });
});

describe("a phone that signed in again without its earlier session ending", () => {
  const twice = () => {
    state.sessions.push(
      { id: 1, userId: 7, userType: "local", token: null, tokenHash: "h-old", installationId: "inst-1", expiresAt: soon },
      { id: 2, userId: 7, userType: "local", token: null, tokenHash: "h-now", installationId: "inst-1", expiresAt: soon },
    );
    state.pushes.push({ id: 10, userId: 7, userType: "local", installationId: "inst-1" });
  };

  it("keeps its pushes and bank messages when the earlier entry is ended, and loses them with the last one", async () => {
    twice();
    await revokeSession({ sessionId: 1, owner: { userId: 7, userType: "local" } });
    expect(state.sessions.map((s) => s.id)).toEqual([2]);
    expect(state.pushes).toHaveLength(1);
    expect(state.captureCalls).toEqual([]);

    await revokeSession({ sessionId: 2, owner: { userId: 7, userType: "local" } });
    expect(state.pushes).toHaveLength(0);
    expect(state.captureCalls.map((call) => call.fn)).toEqual(["revokeCaptureDeviceByInstallation"]);
  });

  it("is one entry after signing in: the new session replaces that person's earlier ones on the phone", async () => {
    twice();
    state.sessions.push({ id: 3, userId: 8, userType: "local", token: null, tokenHash: "h-other", installationId: "inst-1", expiresAt: soon });
    await replaceSessionsOfInstallation("local", 7, "inst-1", "h-now");
    expect(state.sessions.map((s) => s.id)).toEqual([2, 3]);
    expect(state.pushes).toHaveLength(1);
    expect(state.captureCalls).toEqual([]);
  });
});

describe("passkey router guard", () => {
  it("refuses passkey registration and sign-in while the web app is parked", async () => {
    const caller = webauthnRouter.createCaller({
      user: { id: 7, type: "local", name: "Mona", role: "user", plan: "free" },
      req: new Request("http://localhost:3000/api/trpc/webauthn.generateRegistrationOptions", { method: "POST" }),
      ip: "127.0.0.1",
    } as never);

    await expect(caller.generateRegistrationOptions({} as never)).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    await expect(caller.generateAuthenticationOptions({})).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
  });

  it("requires the account password before registering a passkey even when enabled", async () => {
    env.SERVE_WEB_APP = "true";
    const caller = webauthnRouter.createCaller({
      user: { id: 7, type: "local", name: "Mona", role: "user", plan: "free" },
      req: new Request("http://localhost:3000/api/trpc/webauthn.generateRegistrationOptions", { method: "POST" }),
      ip: "127.0.0.1",
    } as never);

    await expect(caller.generateRegistrationOptions({} as never)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});
