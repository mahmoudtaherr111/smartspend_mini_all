/**
 * A session ended, or a role taken away, while a request of that same session is being answered: the request may finish
 * with what it read, and the next one is refused. The versions, the row and the cache are the real ones of
 * api/lib/session-validation.ts over a memory cache.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sign } from "hono/jwt";

const state = vi.hoisted(() => ({
  cache: new Map<string, string>(),
  live: true,
  role: "admin",
  userType: "local" as "local" | "oauth",
  /** Runs once, after a row was read and before the request goes on. */
  afterSession: null as null | (() => Promise<void>),
  afterAccount: null as null | (() => Promise<void>),
}));

async function once(name: "afterSession" | "afterAccount") {
  const run = state[name];
  state[name] = null;
  await run?.();
}

vi.mock("./lib/redis-client", () => ({
  cacheGet: vi.fn(async (key: string) => state.cache.get(key) ?? null),
  cacheSet: vi.fn(async (key: string, _ttl: number, value: string) => void state.cache.set(key, value)),
  cacheDel: vi.fn(async (key: string) => (state.cache.delete(key) ? 1 : 0)),
  cacheIncr: vi.fn(async (key: string) => {
    const next = Number(state.cache.get(key) ?? 0) + 1;
    state.cache.set(key, String(next));
    return next;
  }),
}));
vi.mock("./queries/connection", () => {
  const account = async () => {
    const row = { id: 42, name: "Somebody", role: state.role, plan: "free", phone: "01000000000" };
    await once("afterAccount");
    return row;
  };
  const session = async () => {
    const row = state.live
      ? {
          id: 1,
          userId: 42,
          userType: state.userType,
          tokenHash: null,
          installationId: null,
          expiresAt: new Date(Date.now() + 80 * 86_400_000),
        }
      : undefined;
    await once("afterSession");
    return row;
  };
  const del = () => ({
    where: async () => {
      state.live = false;
      return [{ affectedRows: 1 }];
    },
  });
  return {
    db: {
      delete: del,
      query: { sessions: { findFirst: session }, users: { findFirst: account }, localUsers: { findFirst: account } },
    },
  };
});

import { createContext } from "./context";
import { revokeSessionByToken } from "./lib/access-control";
import { env } from "./lib/env";
import { bumpAuthVersion } from "./lib/session-validation";

const kinds = [
  { type: "local", headers: (token: string) => ({ authorization: `Bearer ${token}` }) },
  { type: "oauth", headers: (token: string) => ({ cookie: `google_session=${token}` }) },
] as const;

describe.each(kinds)("a $type session that ends while it is being used", ({ type, headers }) => {
  let token: string;
  let request: () => Promise<Awaited<ReturnType<typeof createContext>>>;

  beforeEach(async () => {
    state.cache.clear();
    Object.assign(state, { live: true, role: "admin", userType: type, afterSession: null, afterAccount: null });
    token = await sign({ userId: 42, userType: type }, env.JWT_SECRET);
    request = () => createContext(new Request("http://localhost/api/trpc", { headers: headers(token) }));
  });

  it("is refused from the next request on", async () => {
    state.afterSession = async () => {
      state.live = false;
      await bumpAuthVersion(type, 42);
    };
    expect((await request()).user?.id).toBe(42);
    expect((await request()).user).toBeNull();
  });

  it("is refused on the next request after revokeSessionByToken runs mid-request without an installationId", async () => {
    state.afterSession = async () => {
      await revokeSessionByToken(token);
    };
    expect((await request()).user?.id).toBe(42);
    expect((await request()).user).toBeNull();
  });

  it("loses a role taken away in the middle of a request", async () => {
    state.afterAccount = async () => {
      state.role = "user";
      await bumpAuthVersion(type, 42);
    };
    await request();
    expect((await request()).user?.role).toBe("user");
  });

  it("is still answered from the cache when nothing changed", async () => {
    await request();
    state.live = false; // the row alone, without the version every ending raises
    expect((await request()).user?.id).toBe(42);
  });
});
