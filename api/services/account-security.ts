/**
 * What protects a phone account from someone else who can receive codes on its number: a number given to a new customer,
 * or a SIM in other hands.
 *
 * A new password by code, while the account is signed in somewhere else or was left for months, is first a request:
 *
 *   none ── a proved number asks ──▶ waiting: the account's phones are told, and `password_reset_wait_hours` starts
 *   waiting ── the hours pass ──▶ the next proved code sets the password
 *   waiting ── «ده أنا» on a signed-in phone ──▶ approved: the password can be set within the hour
 *   waiting ── «مش أنا», or signing the other devices out ──▶ none: asking again starts from the beginning
 *   waiting ── the owner changes the password ──▶ refused: no password by code for a week
 *
 * The request is shared state (`stateSet`); losing it only starts the wait again.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, gt, isNull, ne, or } from "drizzle-orm";
import { inAppNotifications, localUsers, pushSubscriptions, sessions, whatsappContacts } from "../../db/schema";
import { stateDel, stateGet, stateSet } from "../lib/redis-client";
import { getSystemSettings } from "../lib/settings-cache";
import { sendPushToUser } from "../notification-engine";
import { db } from "../queries/connection";
import { closePhoneChallenges } from "./phone-challenge";

const HOUR_MS = 60 * 60 * 1000;
const HOUR_SECONDS = 60 * 60;
const WEEK_SECONDS = 7 * 24 * HOUR_SECONDS;
/** An account nobody used for this long may have lost its number meanwhile. */
const DORMANT_ACCOUNT_MS = 90 * 24 * HOUR_MS;

type Writer = Pick<typeof db, "update">;
type PhoneAccount = { id: number; lastSignInAt?: Date | null; createdAt?: Date | null };
type ResetRequest = { state: "waiting" | "approved" | "refused"; at: number };

/** Tells an account about something done to it: in its notices and on its phones. Never fails the caller. */
export async function tellAccount(
  owner: { userId: number; userType: "oauth" | "local" },
  notice: { title: string; body: string; actionUrl: string },
): Promise<void> {
  await db
    .insert(inAppNotifications)
    .values({ ...owner, ...notice })
    .catch(() => undefined);
  await sendPushToUser(owner.userId, owner.userType, { ...notice, type: "account_security" }).catch(() => undefined);
}

// ─── A number that moves to whoever proved it ──────────────────────────────────────────────────────────────────────

/**
 * Takes a number off an account that never proved it, inside the transaction that gives it to the person who did. The
 * account, its entries and its signed-in phones stay; a WhatsApp identity it had only by the number goes.
 */
export async function releaseUnprovedNumber(tx: Writer, accountId: number): Promise<void> {
  await tx.update(localUsers).set({ phone: `u_${accountId}` }).where(eq(localUsers.id, accountId));
  await tx
    .update(whatsappContacts)
    .set({ bsuid: null, waNumber: null, updatedAt: new Date() })
    .where(
      and(
        eq(whatsappContacts.userId, accountId),
        eq(whatsappContacts.userType, "local"),
        isNull(whatsappContacts.linkedAt),
      ),
    );
}

export async function tellNumberReleased(accountId: number): Promise<void> {
  await tellAccount(
    { userId: accountId, userType: "local" },
    {
      title: "رقم تليفونك اتنقل لحساب تاني",
      body: "صاحب الرقم أكّده بكود واتساب. مصاريفك زي ما هي. ضيف رقمك من «الملف الشخصي» عشان تعرف تدخل حسابك بعدين.",
      actionUrl: "/profile",
    },
  );
}

// ─── A new password by code ────────────────────────────────────────────────────────────────────────────────────────

const requestKey = (userId: number) => `pwd-reset:local:${userId}`;

async function readRequest(userId: number): Promise<ResetRequest | null> {
  const raw = await stateGet(requestKey(userId));
  return raw ? (JSON.parse(raw) as ResetRequest) : null;
}

async function writeRequest(userId: number, state: ResetRequest["state"], keepSeconds: number): Promise<void> {
  await stateSet(requestKey(userId), keepSeconds, JSON.stringify({ state, at: Date.now() } satisfies ResetRequest));
}

/** Whether the account is signed in on, or sends notices to, an installation other than the one asking. */
async function signedInElsewhere(userId: number, installationId: string | undefined): Promise<boolean> {
  const [session] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        eq(sessions.userId, userId),
        eq(sessions.userType, "local"),
        gt(sessions.expiresAt, new Date()),
        installationId ? or(isNull(sessions.installationId), ne(sessions.installationId, installationId)) : undefined,
      ),
    )
    .limit(1);
  if (session) return true;
  const [phone] = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.userId, userId),
        eq(pushSubscriptions.userType, "local"),
        installationId
          ? or(isNull(pushSubscriptions.installationId), ne(pushSubscriptions.installationId, installationId))
          : undefined,
      ),
    )
    .limit(1);
  return Boolean(phone);
}

function isDormant(user: PhoneAccount): boolean {
  const lastActive = user.lastSignInAt ?? user.createdAt;
  return Boolean(lastActive) && Date.now() - new Date(lastActive!).getTime() > DORMANT_ACCOUNT_MS;
}

/** Whether a proved number alone does not open this account: someone else may be using it, or may have had the number. */
export async function codeAloneIsNotEnough(user: PhoneAccount, installationId: string | undefined): Promise<boolean> {
  return (
    isDormant(user) ||
    (await signedInElsewhere(user.id, installationId)) ||
    (await readRequest(user.id))?.state === "refused"
  );
}

/** Lets a proved number set a new password now, or refuses with what the person can do. */
export async function assertPasswordResetAllowed(user: PhoneAccount, installationId: string | undefined): Promise<void> {
  const request = await readRequest(user.id);
  if (request?.state === "approved") return;
  if (request?.state === "refused") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "الباسورد اتغيّر من جهاز داخل على الحساب بعد ما طلبت تغيّره. ادخل بالباسورد، أو جرّب بعد أسبوع.",
    });
  }
  const settings = await getSystemSettings();
  const waitHours = Math.max(0, Number.parseInt(settings.password_reset_wait_hours ?? "24", 10) || 0);
  if (waitHours === 0 || !(await codeAloneIsNotEnough(user, installationId))) return;

  const leftMs = request ? request.at + waitHours * HOUR_MS - Date.now() : waitHours * HOUR_MS;
  if (leftMs <= 0) return;
  if (!request) {
    await writeRequest(user.id, "waiting", waitHours * HOUR_SECONDS + WEEK_SECONDS);
    await tellAccount(
      { userId: user.id, userType: "local" },
      {
        title: "طلب تغيير باسورد حسابك",
        body: "حد طلب باسورد جديد بكود على رقمك. وافق أو ارفض من «الأجهزة اللي داخل منها». ولو الرقم مابقاش معاك، غيّره من «الملف الشخصي».",
        actionUrl: "/sessions",
      },
    );
  }
  const hours = Math.ceil(leftMs / HOUR_MS);
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message:
      hours > 10
        ? `لأمان حسابك، بعتنا تنبيه للجهاز اللي داخل عليه. وافق منه، أو اطلب كود جديد بعد ${hours} ساعة.`
        : "لأمان حسابك، بعتنا تنبيه للجهاز اللي داخل عليه. وافق منه، أو استنى كام ساعة واطلب كود جديد.",
  });
}

/** When a new password was asked for by code and nobody answered yet; null when nothing waits. */
export async function waitingPasswordReset(userId: number): Promise<{ requestedAt: Date } | null> {
  const request = await readRequest(userId);
  return request?.state === "waiting" ? { requestedAt: new Date(request.at) } : null;
}

/** «ده أنا» on a signed-in phone. False when nothing was waiting. */
export async function approvePasswordReset(userId: number): Promise<boolean> {
  if (!(await waitingPasswordReset(userId))) return false;
  await writeRequest(userId, "approved", HOUR_SECONDS);
  return true;
}

/**
 * The owner said no: codes already proved stop working and the request goes. `byPassword`, for someone who also knew the
 * password, keeps new requests out for a week.
 */
export async function stopPasswordReset(userId: number, options: { byPassword?: boolean } = {}): Promise<void> {
  const [account] = await db.select({ phone: localUsers.phone }).from(localUsers).where(eq(localUsers.id, userId)).limit(1);
  if (account) await closePhoneChallenges(account.phone);
  const request = await readRequest(userId);
  if (!request || request.state === "refused") return;
  if (options.byPassword) await writeRequest(userId, "refused", WEEK_SECONDS);
  else await forgetPasswordReset(userId);
}

/** The request is over: the password was set, or the account moved to a number of its own. */
export async function forgetPasswordReset(userId: number): Promise<void> {
  await stateDel(requestKey(userId));
}
