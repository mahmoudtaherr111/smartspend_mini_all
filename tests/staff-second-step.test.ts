/**
 * Staff second-step access, network allowlist, last-admin protection, and read auditing against a migrated MySQL
 * (npm run test:db).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "../api/queries/connection";
import { appRouter } from "../api/router";
import { createContext } from "../api/context";
import { createSession, generateToken } from "../api/local-auth-utils";
import { env } from "../api/lib/env";
import { cacheDel } from "../api/lib/redis-client";
import { hashSessionToken } from "../api/lib/session-validation";
import { isIpInAllowlist } from "../api/lib/proxy-list";
import { consumeRecoveryCode, generateRecoveryCodes, totpCodeAt, totpStepAt } from "../api/lib/staff-totp";
import { adminAuditLogs, localUsers, sessions, staffSecondSteps, users } from "../db/schema";

const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const ADMIN_1 = 96_101;
const ADMIN_2 = 96_102;
const TARGET = 96_103;
const ids = [ADMIN_1, ADMIN_2, TARGET];

async function clean() {
  await db.delete(adminAuditLogs).where(inArray(adminAuditLogs.adminId, ids));
  await db.delete(staffSecondSteps).where(inArray(staffSecondSteps.userId, ids));
  await db.delete(sessions).where(inArray(sessions.userId, ids));
  await db.delete(localUsers).where(inArray(localUsers.id, ids));
  await db.delete(users).where(inArray(users.id, ids));
  await Promise.all(ids.flatMap((id) => [cacheDel(`staff:2fa:local:${id}`), cacheDel(`staff:2fa:oauth:${id}`)]));
}

async function callerForToken(token: string, ip = "127.0.0.1") {
  const ctx = await createContext({
    req: new Request("http://localhost/api/trpc", { headers: { authorization: `Bearer ${token}` } }),
    directIp: ip,
  });
  return appRouter.createCaller(ctx);
}

describe("admin network allowlist", () => {
  it("matches exact IPs, CIDR ranges, and IPv4-mapped IPv6 addresses", () => {
    expect(isIpInAllowlist("203.0.113.5", undefined)).toBe(true);
    expect(isIpInAllowlist("100.64.12.8", "100.64.0.0/10,203.0.113.5")).toBe(true);
    expect(isIpInAllowlist("::ffff:203.0.113.5", "100.64.0.0/10,203.0.113.5")).toBe(true);
    expect(isIpInAllowlist("198.51.100.9", "100.64.0.0/10,203.0.113.5")).toBe(false);
  });
});

describe("recovery code HMAC key rotation", () => {
  it("still verifies codes after setting AI_GATEWAY_SECRET or rotating it to AI_GATEWAY_SECRET_PREVIOUS", () => {
    const jwtOnly = { jwtSecret: "jwt-secret-a" };
    const generatedUnderJwt = generateRecoveryCodes(2, jwtOnly);

    // After AI_GATEWAY_SECRET is configured for the first time, old JWT-hashed codes still verify.
    const withGateway = { gatewaySecret: "gw-secret-1", jwtSecret: "jwt-secret-a" };
    const first = consumeRecoveryCode(generatedUnderJwt.plain[0], generatedUnderJwt.hashes, withGateway);
    expect(first.matched).toBe(true);
    expect(first.remaining).toHaveLength(1);
    // Consumed code cannot be reused.
    expect(consumeRecoveryCode(generatedUnderJwt.plain[0], first.remaining, withGateway).matched).toBe(false);

    // Codes generated under gw-secret-1 still verify after rotating gw-secret-1 -> previousGatewaySecret.
    const generatedUnderGw1 = generateRecoveryCodes(2, withGateway);
    const rotated = {
      gatewaySecret: "gw-secret-2",
      previousGatewaySecret: "gw-secret-1",
      jwtSecret: "jwt-secret-a",
    };
    const second = consumeRecoveryCode(generatedUnderGw1.plain[0], generatedUnderGw1.hashes, rotated);
    expect(second.matched).toBe(true);
    expect(second.remaining).toHaveLength(1);
    expect(consumeRecoveryCode("AAAAA-BBBBB", generatedUnderGw1.hashes, rotated).matched).toBe(false);
  });
});

describeWithDatabase("staff second step, last-admin guard, and read audit", () => {
  beforeEach(async () => {
    await clean();
    await db.insert(localUsers).values([
      { id: ADMIN_1, name: "Primary Admin", phone: "01096101001", password: "x", role: "admin", plan: "free" },
      { id: TARGET, name: "Regular User", phone: "01096103003", password: "x", role: "user", plan: "free" },
    ] as never);
  });

  afterAll(clean);

  it("blocks admin procedures until the session completes TOTP enrollment, prevents code replay, and supports one-time recovery codes", async () => {
    const token = await generateToken(ADMIN_1, "local");
    await createSession(ADMIN_1, "local", token, "127.0.0.1", "test-agent");

    // 1. Before second step: staffAccess.status says needs_setup, and admin procedures answer FORBIDDEN.
    const before = await callerForToken(token);
    expect(await before.staffAccess.status()).toMatchObject({ state: "needs_setup", role: "admin" });
    await expect(before.adminConsole.today()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(before.adminConsole.session()).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 2. Enroll TOTP and confirm with the current 6-digit code.
    const { secret, otpauthUri } = await before.staffAccess.beginSetup();
    expect(otpauthUri).toContain(`secret=${secret}`);
    const step = totpStepAt();
    const code = totpCodeAt(secret, step);
    const enrolled = await before.staffAccess.confirmSetup({ code });
    expect(enrolled.ok).toBe(true);
    expect(enrolled.recoveryCodes).toHaveLength(8);
    expect(enrolled.staffUntil).toBeGreaterThan(Date.now());

    // 3. After enrollment, the session opens the console and admin procedures succeed.
    const open = await callerForToken(token);
    expect(await open.staffAccess.status()).toMatchObject({ state: "open" });
    expect(await open.adminConsole.session()).toMatchObject({ id: ADMIN_1, role: "admin" });

    // 4. Locking the session closes the console immediately and reusing the spent TOTP code fails.
    await open.staffAccess.lock();
    const locked = await callerForToken(token);
    expect(await locked.staffAccess.status()).toMatchObject({ state: "needs_code" });
    await expect(locked.adminConsole.today()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(locked.staffAccess.verify({ code })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // 5. A one-time recovery code opens the console once and cannot be reused.
    const [firstRecovery] = enrolled.recoveryCodes;
    const recovered = await locked.staffAccess.verify({ code: firstRecovery });
    expect(recovered).toMatchObject({ ok: true, usedRecoveryCode: true, remainingRecoveryCodes: 7 });

    const reopened = await callerForToken(token);
    await reopened.staffAccess.lock();
    const lockedAgain = await callerForToken(token);
    await expect(lockedAgain.staffAccess.verify({ code: firstRecovery })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("refuses demoting or deleting the last remaining admin, and allows it once another admin exists", async () => {
    const token = await generateToken(ADMIN_1, "local");
    await createSession(ADMIN_1, "local", token, "127.0.0.1", "test-agent");
    const { hex } = hashSessionToken(token);
    await db
      .update(sessions)
      .set({ staffUntil: new Date(Date.now() + 3_600_000) })
      .where(eq(sessions.tokenHash, hex));

    // Only one admin exists in the database? Ensure no leftover admins from other tests interfere by checking count.
    const existingOauthAdmins = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
    const existingLocalAdmins = await db
      .select({ id: localUsers.id })
      .from(localUsers)
      .where(and(eq(localUsers.role, "admin")));
    const onlyUs = existingOauthAdmins.length === 0 && existingLocalAdmins.every((r) => r.id === ADMIN_1);

    const admin = await callerForToken(token);

    // Self-deletion is always refused.
    await expect(admin.admin.deleteUser({ userId: ADMIN_1, userType: "local" })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    await expect(admin.localAuth.deleteUser({ id: ADMIN_1 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });

    if (onlyUs) {
      await expect(
        admin.admin.updateUserRole({ userId: ADMIN_1, userType: "local", role: "user" }),
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      await expect(admin.localAuth.updateRole({ id: ADMIN_1, role: "moderator" })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
    }

    // Add a second admin, then demoting ADMIN_2 succeeds.
    await db.insert(localUsers).values({
      id: ADMIN_2,
      name: "Second Admin",
      phone: "01096102002",
      password: "x",
      role: "admin",
      plan: "free",
    } as never);
    if (onlyUs) {
      // Concurrent demotions of the only two admins must serialize and leave at least one admin.
      const results = await Promise.allSettled([
        admin.admin.updateUserRole({ userId: ADMIN_1, userType: "local", role: "moderator" }),
        admin.admin.updateUserRole({ userId: ADMIN_2, userType: "local", role: "moderator" }),
      ]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      const remainingAdmins = await db
        .select({ id: localUsers.id })
        .from(localUsers)
        .where(and(eq(localUsers.role, "admin"), inArray(localUsers.id, [ADMIN_1, ADMIN_2])));
      expect(remainingAdmins).toHaveLength(1);
    } else {
      await expect(
        admin.admin.updateUserRole({ userId: ADMIN_2, userType: "local", role: "moderator" }),
      ).resolves.toMatchObject({ success: true });
    }
  });

  it("enforces ADMIN_ALLOWED_IPS against the real caller IP", async () => {
    const token = await generateToken(ADMIN_1, "local");
    await createSession(ADMIN_1, "local", token, "100.64.12.8", "test-agent");
    const { hex } = hashSessionToken(token);
    await db
      .update(sessions)
      .set({ staffUntil: new Date(Date.now() + 3_600_000) })
      .where(eq(sessions.tokenHash, hex));

    const previous = env.ADMIN_ALLOWED_IPS;
    (env as { ADMIN_ALLOWED_IPS?: string }).ADMIN_ALLOWED_IPS = "100.64.0.0/10,203.0.113.5";
    try {
      const blocked = await callerForToken(token, "198.51.100.9");
      await expect(blocked.staffAccess.status()).rejects.toMatchObject({
        code: "FORBIDDEN",
        cause: { limitKind: "admin_network" },
      });
      await expect(blocked.adminConsole.session()).rejects.toMatchObject({
        code: "FORBIDDEN",
        cause: { limitKind: "admin_network" },
      });

      const allowed = await callerForToken(token, "100.64.12.8");
      expect(await allowed.adminConsole.session()).toMatchObject({ id: ADMIN_1, role: "admin" });
    } finally {
      (env as { ADMIN_ALLOWED_IPS?: string }).ADMIN_ALLOWED_IPS = previous;
    }
  });

  it("writes audit entries when staff view a person's page, search people, or inspect classifications", async () => {
    const token = await generateToken(ADMIN_1, "local");
    await createSession(ADMIN_1, "local", token, "127.0.0.1", "test-agent");
    const { hex } = hashSessionToken(token);
    await db
      .update(sessions)
      .set({ staffUntil: new Date(Date.now() + 3_600_000) })
      .where(eq(sessions.tokenHash, hex));

    const admin = await callerForToken(token);
    await admin.adminConsole.searchPeople({ query: "01096103003", limit: 10 });
    await admin.adminConsole.person({ type: "local", id: TARGET });
    await admin.adminConsole.classifications({ days: 7, by: "all", page: 1, person: { type: "local", id: TARGET } });

    const logs = await db
      .select()
      .from(adminAuditLogs)
      .where(eq(adminAuditLogs.adminId, ADMIN_1))
      .orderBy(desc(adminAuditLogs.id));
    const actions = logs.map((row) => row.action);
    expect(actions).toContain("SEARCH_PEOPLE");
    expect(actions).toContain("VIEW_PERSON");
    expect(actions).toContain("VIEW_CLASSIFICATIONS");
    // Search query text itself must never be logged.
    const searchRow = logs.find((row) => row.action === "SEARCH_PEOPLE");
    expect(JSON.stringify(searchRow?.details ?? {})).not.toContain("01096103003");
  });
});
