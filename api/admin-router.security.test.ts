import { beforeEach, describe, expect, it, vi } from "vitest";
import { callTRPCProcedure } from "@trpc/server";
import { adminConsoleRouter } from "./admin-console-router";
import { adminRouter } from "./admin-router";
import { adminWhatsappRouter } from "./admin-whatsapp-router";
import { exportRouter } from "./export-router";
import { sessionRouter } from "./session-router";
import { supportRouter } from "./support-router";
import { router } from "./middleware";
import type { Context, UnifiedUser } from "./context";

// Use the real routers, middleware, Drizzle schema and SQL projection/mapping.
// Only replace the database transport and unrelated external-service adapters.
const { execute } = vi.hoisted(() => ({
  execute:
    vi.fn<
      (
        sql: string,
        params: unknown[],
        method: string,
      ) => Promise<{ rows: unknown[][] }>
    >(),
}));
vi.mock("./queries/connection", async () => {
  const { drizzle } = await import("drizzle-orm/mysql-proxy");
  const schema = await import("../db/schema");
  const db = drizzle(execute, { schema });
  return { db, getDb: () => db };
});
vi.mock("./notification-engine", () => ({
  sendPush: vi.fn(),
}));
vi.mock("./services/pro-report-engine", () => ({
  wrapReportAsPrintableHtml: vi.fn(),
}));

// The console's own procedures, the two a moderator may also call excepted (they are checked below).
const MODERATOR_CONSOLE_PROCEDURES = new Set(["session", "supportTeam"]);
const adminOnlyConsole = Object.fromEntries(
  Object.entries(adminConsoleRouter._def.record).filter(([name]) => !MODERATOR_CONSOLE_PROCEDURES.has(name)),
);

const administrativeRouter = router({
  admin: adminRouter,
  adminConsole: router(adminOnlyConsole),
  adminWhatsapp: adminWhatsappRouter,
  export: router({ allUsers: exportRouter.allUsers }),
  support: router({
    assign: supportRouter.assign,
  }),
});

// The support inbox is the one thing a moderator may open (decision 0041).
const supportStaffRouter = router({
  adminConsole: router({
    session: adminConsoleRouter.session,
    supportTeam: adminConsoleRouter.supportTeam,
  }),
  support: router({
    listAll: supportRouter.listAll,
    respond: supportRouter.respond,
  }),
});

let nextUserId = 1000;
function context(
  role: UnifiedUser["role"] | null,
  type: UnifiedUser["type"] = "local",
  staffOpen = true,
): Context {
  return {
    user: role
      ? {
          id: nextUserId++,
          name: "Synthetic test user",
          type,
          role,
          plan: role === "admin" ? "free" : "ultra",
          ...(role !== "user" && staffOpen ? { staffUntil: Date.now() + 3_600_000 } : {}),
        }
      : null,
    req: new Request("http://localhost/api/trpc"),
    ip: "127.0.0.1",
  };
}

// Synthetic fixtures deliberately contain credentials. SQL must not select them.
const account = {
  id: 42,
  name: "Test account",
  email: "fixture@example.invalid",
  phone: "01000000000",
  avatar: null,
  role: "admin",
  plan: "free",
  ai_tokens_used: 12,
  password: "SYNTHETIC_PASSWORD_HASH_MUST_NOT_LEAVE_DB",
  union_id: "private-oauth-identity",
  future_secret: "not-an-api-field",
  created_at: "2026-09-01 12:00:00",
  last_sign_in_at: null,
};
const session = {
  id: 50,
  user_id: 42,
  user_type: "local",
  token: "SYNTHETIC_SESSION_TOKEN_MUST_NOT_LEAVE_DB",
  ip_address: "192.0.2.1",
  user_agent: "Synthetic test browser",
  created_at: "2026-09-01 12:00:00",
  expires_at: "2026-10-01 12:00:00",
};
const ticket = {
  id: 9,
  user_id: 42,
  user_type: "local",
  subject: "Test ticket",
  message: "Private support message",
  status: "open",
  priority: "medium",
  assigned_to: null,
  response: null,
  responded_at: null,
  created_at: "2026-09-01 12:00:00",
  updated_at: null,
};

beforeEach(() => {
  execute.mockReset();
  execute.mockImplementation(async (sql) => {
    if (/^select count\(/.test(sql)) return { rows: [[1]] };
    if (!sql.startsWith("select ")) return { rows: [] };
    const table = sql.match(/ from `([^`]+)`/)?.[1];
    const row: Record<string, unknown> | undefined =
      table === "users" || table === "local_users"
        ? account
        : table === "sessions"
          ? session
          : table === "support_tickets"
            ? ticket
            : undefined;
    if (!row) return { rows: [] };
    const fields = sql
      .slice(7, sql.indexOf(" from "))
      .split(", ")
      .map((field) => {
        const name = [...field.matchAll(/`([^`]+)`/g)].at(-1)?.[1];
        return name ? (row[name] ?? null) : null;
      });
    return { rows: [fields] };
  });
});

describe("all actual administrative procedures deny non-admin callers and unverified staff sessions", () => {
  const entries = Object.entries(administrativeRouter._def.procedures);
  it("mounts only live procedures (none undefined)", () => {
    expect(entries.length).toBeGreaterThan(0);
    for (const [path, procedure] of entries) {
      expect(procedure, `${path} must be a mounted procedure`).toBeDefined();
    }
  });

  for (const [path, procedure] of entries) {
    it(path, async () => {
      for (const type of ["oauth", "local"] as const) {
        for (const role of [null, "user", "moderator"] as const) {
          await expect(
            callTRPCProcedure({
              router: administrativeRouter,
              path,
              type: procedure._def.type,
              ctx: context(role, type),
              getRawInput: async () => ({}),
              signal: undefined,
              batchIndex: 0,
            }),
          ).rejects.toMatchObject({
            code: role ? "FORBIDDEN" : "UNAUTHORIZED",
          });
        }
        // An admin session that has not verified its second step is refused every admin procedure.
        await expect(
          callTRPCProcedure({
            router: administrativeRouter,
            path,
            type: procedure._def.type,
            ctx: context("admin", type, false),
            getRawInput: async () => ({}),
            signal: undefined,
            batchIndex: 0,
          }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      expect(execute).not.toHaveBeenCalled();
    });
  }
});

describe("administrator response data minimization", () => {
  for (const type of ["oauth", "local"] as const) {
    it(`lets a ${type} admin find people without password hashes or identities`, async () => {
      const result = await adminConsoleRouter
        .createCaller(context("admin", type))
        .searchPeople({ query: "Test", limit: 20 });
      expect(result.people).toHaveLength(2);
      expect(result.people.map((person) => person.type).sort()).toEqual(["local", "oauth"]);
      for (const person of result.people) {
        expect(person).toMatchObject({ id: 42, name: account.name, role: "admin" });
        expect(person).not.toHaveProperty("password");
        expect(person).not.toHaveProperty("unionId");
        expect(person).not.toHaveProperty("futureSecret");
      }
      expect(JSON.stringify(result)).not.toContain("SYNTHETIC_PASSWORD");
      expect(execute.mock.calls.map(([sql]) => sql).join("\n")).not.toMatch(
        /`password`|`union_id`|select \*/,
      );
    });

    it(`shows a ${type} admin a person's devices without login tokens, scoped to both identity fields`, async () => {
      const result = await adminConsoleRouter
        .createCaller(context("admin", type))
        .person({ type, id: 42 });
      expect(JSON.stringify(result)).not.toContain("SYNTHETIC_SESSION");
      const sessionQueries = execute.mock.calls.filter(([sql]) => / from `sessions`/.test(sql));
      expect(sessionQueries.length).toBeGreaterThan(0);
      for (const [sql, params] of sessionQueries) {
        expect(sql).not.toContain("`token`");
        expect(sql).toContain("`sessions`.`user_id` = ?");
        expect(sql).toContain("`sessions`.`user_type` = ?");
        expect(params.slice(0, 2)).toEqual([42, type]);
      }
    });
  }

  it.each([{ limit: 0 }, { limit: 101 }, { query: "x".repeat(81) }])(
    "bounds the people search: %j",
    async (input) => {
      await expect(
        adminConsoleRouter.createCaller(context("admin")).searchPeople(input),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it("keeps personal session access available and scoped to both identity fields", async () => {
    const ctx = context("user", "oauth");
    const result = await sessionRouter.createCaller(ctx).listMine();
    expect(result[0]).not.toHaveProperty("token");
    expect(execute.mock.calls[0][1].slice(0, 2)).toEqual([ctx.user!.id, "oauth"]);
    expect(execute.mock.calls[0][1]).toHaveLength(3);
  });
});

describe("the support inbox is open to moderators and admins only", () => {
  for (const [path, procedure] of Object.entries(supportStaffRouter._def.procedures)) {
    it(`${path} refuses everyone else`, async () => {
      for (const type of ["oauth", "local"] as const) {
        for (const role of [null, "user"] as const) {
          await expect(
            callTRPCProcedure({
              router: supportStaffRouter,
              path,
              type: procedure._def.type,
              ctx: context(role, type),
              getRawInput: async () => ({}),
              signal: undefined,
              batchIndex: 0,
            }),
          ).rejects.toMatchObject({ code: role ? "FORBIDDEN" : "UNAUTHORIZED" });
        }
      }
      expect(execute).not.toHaveBeenCalled();
    });
  }
  it("a moderator can list the tickets", async () => {
    await expect(supportRouter.createCaller(context("moderator")).listAll()).resolves.toHaveProperty("list");
  });
});

describe("support ticket ownership", () => {
  for (const role of ["user", "moderator"] as const) {
    it(`${role} cannot close someone else's ticket, even with a colliding OAuth id`, async () => {
      const ctx = context(role, "oauth");
      ctx.user!.id = 42;
      const caller = supportRouter.createCaller(ctx);
      await expect(caller.close({ id: 9 })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(
        execute.mock.calls.every(([sql]) => sql.startsWith("select ")),
      ).toBe(true);
    });
  }
});

describe("updateUserPlanV2 lock ordering", () => {
  it("locks the owner row before updating pro_subscriptions", async () => {
    const { db } = await import("./queries/connection");
    const origTransaction = db.transaction;
    execute.mockImplementation(async (sql) => {
      if (!sql.startsWith("select ")) return { rows: [{ insertId: 1, affectedRows: 1 }] as unknown as unknown[][] };
      if (sql.toLowerCase().includes("from `store_purchases`")) return { rows: [] };
      return { rows: [[42]] };
    });
    (db as unknown as { transaction: (fn: (tx: typeof db) => Promise<unknown>) => Promise<unknown> }).transaction =
      async (fn) => fn(db);
    try {
      const caller = adminRouter.createCaller(context("admin", "local"));
      await caller.updateUserPlanV2({ userId: 42, userType: "local", plan: "free" });
      const queries = execute.mock.calls.map(([sql]) => sql.toLowerCase());
      const lockIdx = queries.findIndex((q) => q.includes("from `local_users`") && q.includes("for update"));
      const subIdx = queries.findIndex((q) => q.startsWith("update `pro_subscriptions`"));
      expect(lockIdx).toBeGreaterThanOrEqual(0);
      expect(subIdx).toBeGreaterThan(lockIdx);
    } finally {
      db.transaction = origTransaction;
    }
  });
});

describe("updateSettings mobile store URL guard", () => {
  it("refuses enabling mobile_min_version without a valid https store URL", async () => {
    const { invalidateSettingsCache } = await import("./lib/settings-cache");
    const clientPlatform = await import("./lib/client-platform");
    const spy = vi.spyOn(clientPlatform, "minVersionImpact").mockResolvedValue({ platform: "android", newest: null, total: 0, stopped: 0 });
    invalidateSettingsCache();
    execute.mockImplementation(async () => ({ rows: [] }));
    const caller = adminRouter.createCaller(context("admin", "local"));
    try {
      await expect(
        caller.updateSettings({ mobile_min_version_android: "1.2.0" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        caller.updateSettings({ mobile_store_url_ios: "http://apps.apple.com/app/id1" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        caller.updateSettings({ mobile_min_version_android: "1.2.0", mobile_store_url_android: "not-a-url" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    } finally {
      spy.mockRestore();
    }
  });
});
