/**
 * Who a phone number opens an account for, against a migrated MySQL (npm run test:db): signing up again on one's own
 * number, a new password by code while the account is signed in elsewhere, wrong passwords from a signed-in phone, a
 * phone that signed in twice, and sessions that go on while they are used. The code is typed through the challenge's own
 * functions; WhatsApp and the pushes are fakes.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, like, or } from "drizzle-orm";

const pushes = vi.hoisted(() => [] as Array<{ userId: number; title: string; body: string; actionUrl: string }>);
vi.mock("../api/notification-engine", () => ({
  sendPushToUser: vi.fn(async (userId: number, _type: string, item: { title: string; body: string; actionUrl: string }) =>
    pushes.push({ userId, ...item }),
  ),
}));

import { createContext } from "../api/context";
import { translateNotice } from "../api/lib/messages/translate";
import { appRouter } from "../api/router";
import { db, mysqlPool } from "../api/queries/connection";
import { invalidateSettingsCache } from "../api/lib/settings-cache";
import { registerCaptureDevice, resolveCaptureDevice } from "../api/lib/capture/devices";
import { hashSessionToken } from "../api/lib/session-validation";
import { stateDel } from "../api/lib/redis-client";
import { confirmPhoneChallenge, startPhoneChallenge } from "../api/services/phone-challenge";
import {
  captureDevices,
  inAppNotifications,
  localUsers,
  pushSubscriptions,
  sessions,
  systemSettings,
  whatsappOtpCodes,
} from "../db/schema";

const PHONES = ["01077700001", "01077700002"];
const [phone, otherPhone] = PHONES;
const HOUR = 60 * 60 * 1000;
const ARABIC = /[\u0600-\u06FF]/;
let address = 0;

/** A caller as the app reaches the server: signed in by its token, on the installation it names. */
async function app(options: { token?: string; installation?: string } = {}) {
  const headers = new Headers();
  if (options.token) headers.set("authorization", `Bearer ${options.token}`);
  if (options.installation) headers.set("x-installation-id", options.installation);
  const req = new Request("http://localhost/api/trpc/x", { method: "POST", headers });
  // Its own address each time: the limits per address are not what these tests are about.
  return appRouter.createCaller(await createContext({ req, resHeaders: new Headers(), directIp: `198.51.100.${++address % 250}` }));
}

/** A code sent to the number and typed back. */
async function proved(number: string): Promise<string> {
  const { ticket, code } = await startPhoneChallenge(number);
  expect((await confirmPhoneChallenge(ticket, code)).outcome).toBe("verified");
  return ticket;
}

const register = async (number: string, password = "first-password", extra: Record<string, unknown> = {}) =>
  (await app()).localAuth.register({ name: "Mona", phone: number, password, ...extra });

const signIn = async (number: string, password: string, installation?: string) =>
  (await app({ installation })).localAuth.login({ phone: number, password });

const account = async (id: number) => (await db.select().from(localUsers).where(eq(localUsers.id, id)))[0];

async function clean() {
  const rows = await db
    .select({ id: localUsers.id })
    .from(localUsers)
    .where(or(inArray(localUsers.phone, PHONES), and(like(localUsers.phone, "u\\_%"), eq(localUsers.name, "Mona"))));
  const ids = rows.map((row) => row.id);
  if (ids.length) {
    await db.delete(sessions).where(inArray(sessions.userId, ids));
    await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.userId, ids));
    await db.delete(captureDevices).where(inArray(captureDevices.userId, ids));
    await db.delete(inAppNotifications).where(inArray(inAppNotifications.userId, ids));
    await db.delete(localUsers).where(inArray(localUsers.id, ids));
    for (const id of ids) await stateDel(`pwd-reset:local:${id}`);
  }
  await db.delete(whatsappOtpCodes).where(inArray(whatsappOtpCodes.phone, PHONES));
  await db.delete(systemSettings).where(inArray(systemSettings.key, ["whatsapp_otp_enabled", "password_reset_wait_hours"]));
  await invalidateSettingsCache();
  pushes.length = 0;
}

async function setting(key: string, value: string) {
  await db.insert(systemSettings).values({ key, value }).onDuplicateKeyUpdate({ set: { value } });
  await invalidateSettingsCache();
}

describe.runIf(process.env.RUN_DB_INTEGRATION === "1")("who a phone number opens an account for", () => {
  beforeEach(async () => {
    vi.useRealTimers();
    await clean();
  });
  afterAll(async () => {
    vi.useRealTimers();
    await clean();
    await mysqlPool.end();
  });

  it("keeps the account of someone who signs up again on their own number, until they say it is not theirs", async () => {
    const first = await register(phone);
    await setting("whatsapp_otp_enabled", "true");
    const verificationTicket = await proved(phone);

    await expect(register(phone, "new-password", { verificationTicket })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await account(first.user.id)).toMatchObject({ phone });
    await expect(signIn(phone, "first-password")).resolves.toMatchObject({ user: { id: first.user.id } });

    // The same proof, once they said the account is someone else's: a new account, and the old one is told.
    const second = await register(phone, "new-password", { verificationTicket, startNew: true });
    expect(second.user.id).not.toBe(first.user.id);
    expect(await account(first.user.id)).toMatchObject({ phone: `u_${first.user.id}` });
    expect((await (await app({ token: first.token })).localAuth.me())?.id).toBe(first.user.id);
    expect(pushes).toEqual([expect.objectContaining({ userId: first.user.id, actionUrl: "/profile" })]);
  });

  it("asks before a phone change takes a number from another account", async () => {
    const other = await register(otherPhone);
    const mine = await register(phone);
    const { ticket, code } = await startPhoneChallenge(otherPhone);
    const caller = await app({ token: mine.token });

    await expect(caller.profile.confirmPhoneChange({ verificationTicket: ticket, code })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await account(other.user.id)).toMatchObject({ phone: otherPhone });

    await expect(caller.profile.confirmPhoneChange({ verificationTicket: ticket, code, takeNumber: true })).resolves.toMatchObject({ phone: otherPhone });
    expect(await account(mine.user.id)).toMatchObject({ phone: otherPhone, phoneVerifiedAt: expect.any(Date) });
    expect(await account(other.user.id)).toMatchObject({ phone: `u_${other.user.id}` });
  });

  it("lets more than twenty people behind one address sign up", async () => {
    const same = { req: new Request("http://localhost/api/trpc/x", { method: "POST" }), directIp: "203.0.113.9" };
    const caller = appRouter.createCaller(await createContext(same));
    for (let attempt = 0; attempt < 25; attempt++) {
      // A typed number that is not one: the attempt must be answered for what it is, never for the network's count.
      await expect(caller.localAuth.register({ name: "Mona", phone: "01377700001", password: "first-password" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  });

  describe("a new password by code while the account is signed in elsewhere", () => {
    const reset = async (ticket: string, newPassword = "taken-password") =>
      (await app({ installation: "stranger-phone" })).localAuth.resetPassword({ verificationTicket: ticket, newPassword });
    const later = (hours: number) => vi.useFakeTimers({ now: Date.now() + hours * HOUR, toFake: ["Date"] });

    it("waits a day after telling the owner, then goes through", async () => {
      const owner = await register(phone);
      await expect(reset(await proved(phone))).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(pushes).toEqual([expect.objectContaining({ userId: owner.user.id, actionUrl: "/sessions" })]);

      later(23);
      await expect(reset(await proved(phone))).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(pushes).toHaveLength(1);
      later(2);
      await expect(reset(await proved(phone))).resolves.toMatchObject({ user: { id: owner.user.id } });
      expect(await (await app({ token: owner.token })).localAuth.me()).toBeNull();
    });

    it("is over once the owner changes the password, whatever was proved before", async () => {
      const owner = await register(phone);
      const ticket = await proved(phone);
      await expect(reset(ticket)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      await (await app({ token: owner.token })).localAuth.changePassword({ currentPassword: "first-password", newPassword: "owner-password" });

      later(48);
      await expect(reset(ticket)).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(reset(await proved(phone))).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(signIn(phone, "owner-password")).resolves.toMatchObject({ user: { id: owner.user.id } });
    });

    it.each(["answerPasswordReset", "revokeOthers"])("starts again from the beginning after %s", async (how) => {
      const owner = await register(phone);
      const ticket = await proved(phone);
      await expect(reset(ticket)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      const caller = await app({ token: owner.token });
      expect(await caller.localAuth.waitingPasswordReset()).toMatchObject({ requestedAt: expect.any(Date) });
      if (how === "revokeOthers") await caller.session.revokeOthers();
      else await caller.localAuth.answerPasswordReset({ mine: false });
      expect(await caller.localAuth.waitingPasswordReset()).toBeNull();
      await expect(reset(ticket)).rejects.toMatchObject({ code: "BAD_REQUEST" });

      later(25);
      await expect(reset(await proved(phone))).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(pushes).toHaveLength(2);
    });

    it("goes through at once when the owner's phone says it is them", async () => {
      const owner = await register(phone);
      const ticket = await proved(phone);
      await expect(reset(ticket)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      await (await app({ token: owner.token })).localAuth.answerPasswordReset({ mine: true });
      await expect(reset(ticket)).resolves.toMatchObject({ user: { id: owner.user.id } });
    });

    it("does not wait when only this same phone was signed in", async () => {
      await register(phone);
      await db.delete(sessions).where(eq(sessions.userType, "local"));
      await signIn(phone, "first-password", "stranger-phone");
      await expect(reset(await proved(phone), "remembered-one")).resolves.toMatchObject({ success: true });
    });
  });

  it.each(["changed", "reset by code"])("takes off an added Google account when the password is %s", async (way) => {
        const owner = await register(phone);
    const id = owner.user.id;
    await db.update(localUsers).set({ googleUnionId: `takeover-google-${id}` }).where(eq(localUsers.id, id));

    if (way === "changed") {
      await (await app({ token: owner.token })).localAuth.changePassword({ currentPassword: "first-password", newPassword: "owner-password" });
    } else {
      // Signed out first, so that no signed-in phone has to be asked.
      await (await app({ token: owner.token })).localAuth.logout();
      await (await app()).localAuth.resetPassword({ verificationTicket: await proved(phone), newPassword: "owner-password" });
    }

    expect((await account(id)).googleUnionId).toBeNull();
    const notices = await db.select().from(inAppNotifications).where(eq(inAppNotifications.userId, id));
    expect(notices.map((notice) => translateNotice(notice, "en").body)).toContainEqual(expect.stringContaining("removed the linked Google account"));
  });

  it("refuses the right password too after five tries from one session, and leaves the owner's own phone alone", async () => {
    const owner = await register(phone);
    const stolen = await signIn(phone, "first-password");
    const thief = await app({ token: stolen.token });
    for (let guess = 0; guess < 5; guess++) {
      await expect(thief.localAuth.changePassword({ currentPassword: `guess-${guess}`, newPassword: "thief-password" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await expect(thief.localAuth.changePassword({ currentPassword: "first-password", newPassword: "thief-password" })).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    await expect(
      (await app({ token: owner.token })).localAuth.changePassword({ currentPassword: "first-password", newPassword: "owner-password" }),
    ).resolves.toEqual({ success: true });
    expect(await (await app({ token: stolen.token })).localAuth.me()).toBeNull();
  });

  it("shows a phone that signed in again once, and its bank messages go on", async () => {
    const owner = await register(phone);
    const old = await signIn(phone, "first-password", "same-phone-1");
    const device = await registerCaptureDevice({ userId: owner.user.id, userType: "local" }, { platform: "ios", installationId: "same-phone-1" });
    const now = await signIn(phone, "first-password", "same-phone-1");

    expect(await (await app({ token: old.token })).localAuth.me()).toBeNull();
    const caller = await app({ token: now.token, installation: "same-phone-1" });
    expect(await caller.session.listMine()).toHaveLength(2);
    expect(await resolveCaptureDevice(device.token)).toMatchObject({ userId: owner.user.id });
  });

  it("goes on for as long as it is used: a session opens the account years after signing in", async () => {
    const owner = await register(phone);
    const hash = hashSessionToken(owner.token).hex;
    vi.useFakeTimers({ now: Date.now() + 3 * 365 * 24 * HOUR, toFake: ["Date"] });
    // As the row stands after being used all along, with ten days left of its ninety.
    await db.update(sessions).set({ expiresAt: new Date(Date.now() + 10 * 24 * HOUR) }).where(eq(sessions.tokenHash, hash));

    const resHeaders = new Headers();
    const req = new Request("http://localhost/api/trpc/x", { headers: { cookie: `smartspend_token=${owner.token}` } });
    expect((await createContext({ req, resHeaders })).user?.id).toBe(owner.user.id);
    expect(resHeaders.get("set-cookie")).toContain(`smartspend_token=${owner.token}; HttpOnly`);
    const [row] = await db.select().from(sessions).where(eq(sessions.tokenHash, hash));
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(89 * 24 * HOUR);
  });

  it("writes every notice about the account whole in English for an app in English", async () => {
    const owner = await register(phone);
    await expect((await app()).localAuth.resetPassword({ verificationTicket: await proved(phone), newPassword: "x".repeat(8) })).rejects.toThrow();
    await expect((await app()).localAuth.verifyOtp({ verificationTicket: await proved(phone) })).rejects.toThrow();
    await (await app({ token: owner.token })).localAuth.changePassword({ currentPassword: "first-password", newPassword: "owner-password" });
    expect(pushes).toHaveLength(3);
    for (const notice of pushes) {
      const english = translateNotice(notice, "en");
      expect(`${english.title} ${english.body}`).not.toMatch(ARABIC);
    }
  });
});
