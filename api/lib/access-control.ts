/**
 * Everything that changes what a signed-in user may do, in one place.
 *
 * A resolved principal is cached in Redis for up to fifteen minutes (`api/lib/session-validation.ts`), and
 * every read of that cache compares its `authver` with the counter for the user: bumping the counter kills
 * every cached session of that user at once, in constant time. That design only holds if every writer
 * remembers to bump — and three of them did not. An admin revoked a session and it kept answering for a
 * quarter of an hour; a role was taken away and the old role stayed; an expired subscriber kept a paid plan.
 *
 * So the bump is not something a caller remembers any more. Changing a role, changing a plan and ending a
 * session are the operations in this file, they always invalidate what they must, and
 * `tests/knowledge/architecture.test.ts` refuses a write to `role`, `plan` or `sessions` anywhere else.
 */
import { and, eq, gt, isNull, lt, ne, or } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { localUsers, pushSubscriptions, sessions, userCredentials, users } from "../../db/schema";
import { db } from "../queries/connection";

/** A Drizzle transaction, or the pool itself when the caller has none. */
type Writer = Pick<typeof db, "update">;
import { CacheKeys } from "./cache-keys";
import { cacheDel } from "./redis-client";
import { bumpAuthVersion, hashSessionToken, type SessionUserType } from "./session-validation";
import {
  revokeAllCaptureDevices,
  revokeCaptureDeviceByInstallation,
  revokeOtherCaptureDevices,
} from "./capture/devices";

export type UserRole = "user" | "moderator" | "admin";
export type UserPlan = "free" | "pro" | "ultra";

/**
 * The two identity tables are written by name rather than through a variable.
 *
 * `const table = userType === "oauth" ? users : localUsers` reads better and hides the write from static
 * analysis: the atlas then draws this module as touching no table at all, and the architecture model stops
 * being able to answer "who writes the plan". Naming both tables costs four lines and keeps the map true.
 */

/** The cache key of a stored session row, whichever column the row still carries the token in. */
function sessionCacheKey(row: { tokenHash: string | null; token: string | null }): string | null {
  if (row.tokenHash) return CacheKeys.session(row.tokenHash);
  if (row.token) return CacheKeys.session(hashSessionToken(row.token).hex);
  return null;
}

/**
 * Makes every cached session of a user resolve again from the database.
 *
 * For the writes that cannot go through the helpers below — a row written inside someone else's transaction,
 * a column that changes what a session carries — this is the one line that keeps the cache honest.
 */
export async function invalidatePrincipal(userType: SessionUserType, userId: number): Promise<void> {
  await bumpAuthVersion(userType, userId);
}

/**
 * Ensures at least one administrator account remains across `users` and `local_users` after demoting or deleting
 * `target`. Must run inside a transaction: locks the index-backed `role = 'admin'` rows of `users` then `local_users`
 * in deterministic order so concurrent demotions or deletions serialize and cannot leave zero admins.
 */
export async function assertOtherAdminRemains(
  target: { userType: SessionUserType; userId: number },
  reader: Pick<typeof db, "select"> = db,
): Promise<void> {
  const oauthAdmins = await reader
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, "admin"))
    .for("update");
  const localAdmins = await reader
    .select({ id: localUsers.id })
    .from(localUsers)
    .where(eq(localUsers.role, "admin"))
    .for("update");

  const isTargetAdmin =
    target.userType === "oauth"
      ? oauthAdmins.some((row) => row.id === target.userId)
      : localAdmins.some((row) => row.id === target.userId);
  if (!isTargetAdmin) return;

  const remaining = oauthAdmins.length + localAdmins.length - 1;
  if (remaining < 1) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "ماينفعش تشيل أو تمسح آخر أدمن. لازم يفضل أدمن واحد على الأقل.",
    });
  }
}

/**
 * Stamps or clears `staff_until` on one session (decision 0100) and invalidates its cached principal so the console
 * opens or locks on the very next request.
 */
export async function setSessionStaffUntil(
  tokenHash: string,
  userType: SessionUserType,
  userId: number,
  staffUntil: Date | null,
): Promise<void> {
  await db
    .update(sessions)
    .set({ staffUntil })
    .where(and(eq(sessions.tokenHash, tokenHash), eq(sessions.userId, userId), eq(sessions.userType, userType)));
  await cacheDel(CacheKeys.session(tokenHash));
  await bumpAuthVersion(userType, userId);
}

/** Clears `staff_until` on every session of a staff member and invalidates their cached principals. */
export async function clearStaffSessions(userType: SessionUserType, userId: number): Promise<void> {
  await db
    .update(sessions)
    .set({ staffUntil: null })
    .where(and(eq(sessions.userId, userId), eq(sessions.userType, userType)));
  await bumpAuthVersion(userType, userId);
}

/**
 * Gives a user a role, and makes every session of theirs see it now.
 *
 * Role decides who reaches the admin console, so the fifteen minutes a cached principal would otherwise live
 * are fifteen minutes of access after it was taken away.
 */
export async function setRole(
  userType: SessionUserType,
  userId: number,
  role: UserRole,
  options: { tx?: Writer; deferInvalidation?: boolean } = {},
): Promise<(() => Promise<void>) | void> {
  const writer = options.tx ?? db;
  if (userType === "oauth") {
    await writer.update(users).set({ role }).where(eq(users.id, userId));
  } else {
    await writer.update(localUsers).set({ role }).where(eq(localUsers.id, userId));
  }
  const invalidate = async (): Promise<void> => {
    await bumpAuthVersion(userType, userId);
  };
  if (options.deferInvalidation) {
    return invalidate;
  }
  await invalidate();
}

/**
 * Gives a user a plan — an upgrade, a downgrade or an expiry — and makes every session of theirs see it now.
 *
 * `tx` is for the caller who must write the plan atomically with something else, as granting a subscription
 * does: the row is written through the transaction, and the cache is invalidated the same way regardless. A
 * transaction that later rolls back costs the user's devices one extra database read and nothing else.
 */
export async function setPlan(
  userType: SessionUserType,
  userId: number,
  plan: UserPlan,
  options: { tx?: Writer; deferInvalidation?: boolean } = {},
): Promise<(() => Promise<void>) | void> {
  const writer = options.tx ?? db;
  if (userType === "oauth") {
    await writer.update(users).set({ plan }).where(eq(users.id, userId));
  } else {
    await writer.update(localUsers).set({ plan }).where(eq(localUsers.id, userId));
  }
  const invalidate = async (): Promise<void> => {
    await bumpAuthVersion(userType, userId);
  };
  if (options.deferInvalidation) {
    return invalidate;
  }
  await invalidate();
}

/**
 * Stops the pushes and the bank-message token of the installation an ended session belonged to, unless another live
 * session of the same person runs on that installation: then it is the phone in their hand, and it keeps working.
 */
async function stopInstallationOf(ended: {
  id: number;
  userId: number;
  userType: string;
  installationId: string | null;
}): Promise<void> {
  if (!ended.installationId) return;
  const userType = ended.userType as SessionUserType;
  const stillUsed = await db.query.sessions.findFirst({
    where: and(
      eq(sessions.userId, ended.userId),
      eq(sessions.userType, userType),
      eq(sessions.installationId, ended.installationId),
      ne(sessions.id, ended.id),
      gt(sessions.expiresAt, new Date()),
    ),
  });
  if (stillUsed) return;
  await revokeCaptureDeviceByInstallation({ userId: ended.userId, userType }, ended.installationId);
  await db
    .delete(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.userId, ended.userId),
        eq(pushSubscriptions.userType, userType),
        eq(pushSubscriptions.installationId, ended.installationId),
      ),
    );
}

/**
 * A new sign-in on an installation replaces that person's earlier sessions on it (a reinstall, or a sign-out the
 * server never heard), so the devices list shows a phone once. Its pushes and bank messages go on.
 */
export async function replaceSessionsOfInstallation(
  userType: SessionUserType,
  userId: number,
  installationId: string,
  keepTokenHash: string,
): Promise<void> {
  const earlier = and(
    eq(sessions.userId, userId),
    eq(sessions.userType, userType),
    eq(sessions.installationId, installationId),
    ne(sessions.tokenHash, keepTokenHash),
  );
  const rows = await db.query.sessions.findMany({ where: earlier });
  if (rows.length === 0) return;
  await db.delete(sessions).where(earlier);
  for (const row of rows) {
    const key = sessionCacheKey(row);
    if (key) await cacheDel(key);
  }
}

/**
 * Ends one session: the row, its cached principal, and the cached principals of that user's other devices.
 *
 * The exact cache key is deleted so the revoked token dies with the call. The bump is what makes it certain:
 * without it a replica that cached this principal under a key this process cannot name would keep answering.
 * The cost is one database read on the user's other devices, the next time each of them asks.
 *
 * `owner` scopes the lookup, so a caller acting for a user cannot reach someone else's session by id.
 */
export async function revokeSession(input: {
  sessionId: number;
  owner?: { userId: number; userType: SessionUserType };
}): Promise<boolean> {
  const row = await db.query.sessions.findFirst({
    where: input.owner
      ? and(
          eq(sessions.id, input.sessionId),
          eq(sessions.userId, input.owner.userId),
          eq(sessions.userType, input.owner.userType),
        )
      : eq(sessions.id, input.sessionId),
  });
  if (!row) return false;

  await stopInstallationOf(row);
  await db.delete(sessions).where(eq(sessions.id, row.id));
  const key = sessionCacheKey(row);
  if (key) await cacheDel(key);
  await bumpAuthVersion(row.userType, row.userId);
  return true;
}

/** Ends every session, push registration, passkey and capture device of one user: account deletion, password reset, sign-out everywhere. */
export async function revokeAllSessions(userType: SessionUserType, userId: number): Promise<number> {
  // The phones that send captured notifications, push registrations and passkeys stop too; the auth version bumped
  // below makes every cached token be read again (api/lib/capture/devices.ts).
  await revokeAllCaptureDevices({ userId, userType });
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.userType, userType)));
  await db
    .delete(userCredentials)
    .where(and(eq(userCredentials.userId, userId), eq(userCredentials.userType, userType)));
  const rows = await db.query.sessions.findMany({
    where: and(eq(sessions.userId, userId), eq(sessions.userType, userType)),
  });
  if (rows.length === 0) {
    // Still bump: a principal or capture token may be cached from a row that has already gone.
    await bumpAuthVersion(userType, userId);
    return 0;
  }

  await db.delete(sessions).where(and(eq(sessions.userId, userId), eq(sessions.userType, userType)));
  for (const row of rows) {
    const key = sessionCacheKey(row);
    if (key) await cacheDel(key);
  }
  await bumpAuthVersion(userType, userId);
  return rows.length;
}

/** Ends every session, push registration, capture device and passkey of one user except the caller's current device. */
export async function revokeOtherSessions(
  userType: SessionUserType,
  userId: number,
  keepTokenHash: string,
): Promise<number> {
  const current = await db.query.sessions.findFirst({
    where: and(
      eq(sessions.userId, userId),
      eq(sessions.userType, userType),
      eq(sessions.tokenHash, keepTokenHash),
    ),
  });
  const keepInstallationId = current?.installationId ?? null;

  await revokeOtherCaptureDevices({ userId, userType }, keepInstallationId);
  await db
    .delete(pushSubscriptions)
    .where(
      keepInstallationId
        ? and(
            eq(pushSubscriptions.userId, userId),
            eq(pushSubscriptions.userType, userType),
            or(isNull(pushSubscriptions.installationId), ne(pushSubscriptions.installationId, keepInstallationId)),
          )
        : and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.userType, userType)),
    );
  await db
    .delete(userCredentials)
    .where(and(eq(userCredentials.userId, userId), eq(userCredentials.userType, userType)));

  const rows = await db.query.sessions.findMany({
    where: and(
      eq(sessions.userId, userId),
      eq(sessions.userType, userType),
      ne(sessions.tokenHash, keepTokenHash),
    ),
  });

  if (rows.length > 0) {
    await db
      .delete(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          eq(sessions.userType, userType),
          ne(sessions.tokenHash, keepTokenHash),
        ),
      );
    for (const row of rows) {
      const key = sessionCacheKey(row);
      if (key) await cacheDel(key);
    }
  }
  await bumpAuthVersion(userType, userId);
  return rows.length;
}

/**
 * Signs one device out, and leaves the user's other devices alone.
 *
 * Also stops the pushes and bank messages of the session's installation (`stopInstallationOf`).
 */
export async function revokeSessionByToken(token: string): Promise<void> {
  const { hex } = hashSessionToken(token);
  const row = await db.query.sessions.findFirst({
    where: eq(sessions.tokenHash, hex),
  });
  if (row?.installationId) {
    await stopInstallationOf(row);
  }
  await db.delete(sessions).where(eq(sessions.tokenHash, hex));
  await cacheDel(CacheKeys.session(hex));
  if (row) {
    await bumpAuthVersion(row.userType, row.userId);
  }
}

/**
 * Removes sessions that have already expired.
 *
 * No cache work: a cached principal carries its own expiry and is refused once it passes, so these rows are
 * housekeeping rather than access control.
 */
export async function purgeExpiredSessions(now: Date = new Date()): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
}
