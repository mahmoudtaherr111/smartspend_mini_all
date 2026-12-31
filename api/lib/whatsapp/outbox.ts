/**
 * Every WhatsApp message we send is a row of `whatsapp_messages` (decision 0038), so nothing is lost on a restart,
 * any replica can send, and the admin sees what happened to each one.
 *
 * A verification code is sent in the request that asks for it and recorded without the code; everything else is
 * queued and sent by the protected job `whatsapp-outbox`, which retries what Meta says may work later. Status
 * webhooks then move a row forward (sent, delivered, read) or end it (failed). Messages people send us open the
 * 24-hour window in which a free reply is allowed, and may withdraw consent; their text is never stored.
 */
import { and, asc, eq, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import type { AppLanguage } from "../../../contracts/app-language";
import { localUsers, whatsappContacts, whatsappMessages } from "../../../db/schema";
import { getDb } from "../../queries/connection";
import { savedAppLanguage } from "../app-language-choice";
import { createLogger, phoneTail } from "../log";
import { translateText } from "../messages/translate";
import { recordSends } from "../send-health";
import { getSystemSettings } from "../settings-cache";
import { ceilingReached } from "./ceiling";
import {
  sendButtons,
  sendTemplate,
  sendText,
  toWhatsAppNumber,
  whatsAppConfig,
  WhatsAppApiError,
  type TemplateMessage,
  type WhatsAppCloudConfig,
} from "./client";
import { linkRequestIn } from "./link-code";
import { consentAsk, KEEP_PAYLOAD, STOP_ALL_PAYLOAD, type ConsentAsk, type DeliveryStatus, type WebhookEvent } from "./webhook";

const log = createLogger("whatsapp");

export type MessagePurpose = "verification" | "report" | "reminder" | "admin_direct" | "broadcast" | "reply";
export interface MessageOwner {
  userId: number;
  userType: "oauth" | "local";
}

/** Waits before the 2nd to 6th try; after the sixth a message has failed. */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 12 * 3_600_000];
export const MAX_OUTBOX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
/** How long a row may stay claimed in `sending` before the reaper recovers it. */
export const SENDING_TIMEOUT_MS = 5 * 60_000;
const REQUEUE_ON_TIMEOUT = new Set(["report", "reminder"]);

/** When to try again after `attempts` tries, or null when there is no try left. */
export function nextAttemptAt(attempts: number, now: Date): Date | null {
  const wait = RETRY_DELAYS_MS[attempts - 1];
  return wait === undefined ? null : new Date(now.getTime() + wait);
}

const ORDER: Record<string, number> = { queued: 0, sending: 1, sent: 2, delivered: 3, read: 4 };

/**
 * Whether a status webhook moves a row: forward only, since Meta may send them late or twice; a failure ends a
 * message that was not delivered yet.
 */
export function movesForward(current: string, incoming: DeliveryStatus): boolean {
  if (!(current in ORDER)) return false; // failed or cancelled: final
  if (incoming === "failed") return ORDER[current] < ORDER.delivered;
  return ORDER[incoming] > ORDER[current];
}

const affected = (result: unknown) => Number((result as { affectedRows?: number } | undefined)?.affectedRows ?? 0);

/** What a row keeps to send its template later: the body and button parameters, never a verification code. */
type StoredParams = Pick<TemplateMessage, "body" | "buttons">;

export interface EnqueueMessageInput {
  owner?: MessageOwner;
  to?: string;
  recipientPhone?: string;
  purpose?: Exclude<MessagePurpose, "verification" | "reply">;
  messageType?: "reports" | "reminders" | "marketing" | "otp";
  message?: TemplateMessage;
  templateName?: string;
  payload?: Record<string, unknown>;
  broadcastId?: number;
  notBefore?: Date;
}

export type EnqueueOutcome =
  | { enqueued: true; id: number; messageId: string }
  | { enqueued: false; error: string; id?: undefined; messageId?: undefined };

/** Why a person's consents refuse a message of this purpose, or null when they allow it. */
function consentRefusal(contact: typeof whatsappContacts.$inferSelect, purpose: string): string | null {
  if (contact.optedOutAt) return "RECIPIENT_OPTED_OUT";
  if (purpose === "report" && !contact.reportsConsent) return "RECIPIENT_DECLINED_REPORTS_CONSENT";
  if (purpose === "broadcast" && !contact.marketingConsent) return "RECIPIENT_DECLINED_MARKETING_CONSENT";
  if (purpose === "reminder" && !contact.remindersConsent) return "RECIPIENT_DECLINED_REMINDERS_CONSENT";
  return null;
}

/** Whether the person a queued row is for, or the holder of its number, has withdrawn consent since it was queued. */
async function withdrawnSince(row: typeof whatsappMessages.$inferSelect): Promise<boolean> {
  const whose =
    row.userId && row.userType
      ? and(eq(whatsappContacts.userId, row.userId), eq(whatsappContacts.userType, row.userType))
      : row.recipient
        ? eq(whatsappContacts.waNumber, row.recipient)
        : null;
  if (!whose) return false;
  const [contact] = await getDb().select().from(whatsappContacts).where(whose).limit(1);
  return Boolean(contact && consentRefusal(contact, row.purpose));
}

/** How long past its time a broadcast held at the month's ceiling still waits: an offer goes stale. */
const HELD_BROADCAST_MS = 48 * 3_600_000;

/** Queues a template for the job after verifying recipient consent; returns EnqueueOutcome. */
export async function enqueueMessage(input: EnqueueMessageInput): Promise<EnqueueOutcome> {
  let recipient = input.to || input.recipientPhone || "";
  const effectivePurpose: MessagePurpose =
    input.purpose ??
    (input.messageType === "reports"
      ? "report"
      : input.messageType === "reminders"
        ? "reminder"
        : input.messageType === "marketing"
          ? "broadcast"
          : "report");

  const db = getDb();

  // OTP messages bypass marketing/report consent
  if ((effectivePurpose as string) !== "verification" && input.messageType !== "otp") {
    let contact = null;

    if (input.owner) {
      const [found] = await db
        .select()
        .from(whatsappContacts)
        .where(
          and(
            eq(whatsappContacts.userId, input.owner.userId),
            eq(whatsappContacts.userType, input.owner.userType),
          ),
        )
        .limit(1);
      contact = found ?? null;
    }

    if (!contact && recipient) {
      const local = localNumber(recipient);
      const [account] = await db
        .select({ id: localUsers.id })
        .from(localUsers)
        .where(eq(localUsers.phone, local))
        .limit(1);
      if (account) {
        const [found] = await db
          .select()
          .from(whatsappContacts)
          .where(
            and(
              eq(whatsappContacts.userId, account.id),
              eq(whatsappContacts.userType, "local"),
            ),
          )
          .limit(1);
        contact = found ?? null;
      }
    }

    if (!contact) {
      return { enqueued: false, error: "RECIPIENT_CONSENT_REQUIRED_NO_RECORD" };
    }

    const refusal = consentRefusal(contact, effectivePurpose);
    if (refusal) return { enqueued: false, error: refusal };

    // A caller that names only the person: their linked WhatsApp, else their proved phone number.
    recipient ||= contact.waNumber ?? (await provedNumber({ userId: contact.userId, userType: contact.userType as MessageOwner["userType"] }));
  }
  if (!recipient) return { enqueued: false, error: "RECIPIENT_NO_NUMBER" };

  const templateName = input.message?.name ?? input.templateName ?? "";
  const language = input.message?.language ?? "ar";
  const params: StoredParams = input.message
    ? { body: input.message.body, buttons: input.message.buttons }
    : input.payload
      ? { body: Object.values(input.payload).map(String) }
      : {};

  const [result] = await db.insert(whatsappMessages).values({
    userId: input.owner?.userId ?? null,
    userType: input.owner?.userType ?? null,
    recipient,
    purpose: effectivePurpose,
    templateName,
    language,
    params,
    status: "queued",
    broadcastId: input.broadcastId ?? null,
    nextAttemptAt: input.notBefore ?? null,
  });

  const insertedId = Number((result as { insertId?: number }).insertId);
  return { enqueued: true, id: insertedId, messageId: `msg_${insertedId}` };
}

/** A phone account's number, once proved, as the international digits Meta takes; "" when there is none. */
async function provedNumber(owner: MessageOwner): Promise<string> {
  if (owner.userType !== "local") return "";
  const [account] = await getDb()
    .select({ phone: localUsers.phone })
    .from(localUsers)
    .where(and(eq(localUsers.id, owner.userId), isNotNull(localUsers.phoneVerifiedAt)))
    .limit(1);
  return account?.phone ? toWhatsAppNumber(account.phone) : "";
}

/**
 * Sends a template at once and records it. Used for verification codes, whose parameters (the code) are not stored.
 * Throws {@link WhatsAppApiError} when Meta refuses, or when WhatsApp is not configured.
 */
export async function sendMessageNow(
  input: { owner?: MessageOwner; to: string; purpose: "verification"; message: TemplateMessage },
  config: WhatsAppCloudConfig | null = whatsAppConfig(),
  send: typeof sendTemplate = sendTemplate,
): Promise<{ id: number; messageId: string }> {
  if (!config) throw new WhatsAppApiError(0, undefined, false, "WhatsApp is not configured");
  const db = getDb();
  const [inserted] = await db.insert(whatsappMessages).values({
    userId: input.owner?.userId ?? null,
    userType: input.owner?.userType ?? null,
    recipient: input.to,
    purpose: input.purpose,
    templateName: input.message.name,
    language: input.message.language,
    params: null,
    status: "sending",
    attempts: 1,
    nextAttemptAt: new Date(Date.now() + SENDING_TIMEOUT_MS),
  });
  const id = Number((inserted as { insertId?: number }).insertId);
  try {
    const { messageId } = await send(config, input.to, input.message);
    await db
      .update(whatsappMessages)
      .set({ status: "sent", metaMessageId: messageId, sentAt: new Date(), nextAttemptAt: null })
      .where(eq(whatsappMessages.id, id));
    return { id, messageId };
  } catch (error) {
    const code = error instanceof WhatsAppApiError ? (error.code ?? null) : null;
    await db
      .update(whatsappMessages)
      .set({ status: "failed", errorCode: code, failedAt: new Date(), nextAttemptAt: null })
      .where(eq(whatsappMessages.id, id));
    log.warn(
      { event: "whatsapp.send_failed", messageRowId: id, purpose: input.purpose, code, phone: phoneTail(input.to) },
      "A WhatsApp message was refused",
    );
    throw error;
  }
}

/**
 * Recovers rows stranded in `sending` past `SENDING_TIMEOUT_MS` (for example after a process crash mid-request).
 * Reports and reminders with attempts remaining are re-queued; every other message is marked failed.
 */
export async function reapStuckSending(now = new Date()): Promise<{ requeued: number; failed: number }> {
  const db = getDb();
  const staleBefore = new Date(now.getTime() - SENDING_TIMEOUT_MS);
  const stuck = await db
    .select({
      id: whatsappMessages.id,
      purpose: whatsappMessages.purpose,
      attempts: whatsappMessages.attempts,
    })
    .from(whatsappMessages)
    .where(
      and(
        eq(whatsappMessages.status, "sending"),
        or(
          lte(whatsappMessages.nextAttemptAt, now),
          and(isNull(whatsappMessages.nextAttemptAt), lte(whatsappMessages.createdAt, staleBefore)),
        ),
      ),
    )
    .orderBy(asc(whatsappMessages.id))
    .limit(100);
  let requeued = 0;
  let failed = 0;
  for (const row of stuck) {
    const retry = REQUEUE_ON_TIMEOUT.has(row.purpose) && row.attempts < MAX_OUTBOX_ATTEMPTS;
    const [updated] = await db
      .update(whatsappMessages)
      .set(
        retry
          ? { status: "queued", nextAttemptAt: now }
          : { status: "failed", failedAt: now, nextAttemptAt: null },
      )
      .where(and(eq(whatsappMessages.id, row.id), eq(whatsappMessages.status, "sending")));
    if (affected(updated) === 0) continue;
    if (retry) requeued += 1;
    else failed += 1;
    log.warn(
      { event: "whatsapp.outbox.stuck_sending", messageRowId: row.id, purpose: row.purpose, attempts: row.attempts, action: retry ? "requeued" : "failed" },
      "Recovered a WhatsApp message left in sending",
    );
  }
  return { requeued, failed };
}

/** Sends the queued messages that are due, at most `limit`; the protected job calls it every minute. */
export async function processOutbox(
  options: { limit?: number; now?: Date } = {},
  config: WhatsAppCloudConfig | null = whatsAppConfig(),
  send: typeof sendTemplate = sendTemplate,
): Promise<{ sent: number; retrying: number; failed: number }> {
  const outcome = { sent: 0, retrying: 0, failed: 0 };
  const now = options.now ?? new Date();
  const reaped = await reapStuckSending(now);
  outcome.failed += reaped.failed;
  if (!config) return outcome;
  const db = getDb();
  // Cancel any broadcast sitting queued past HELD_BROADCAST_MS (even if the month rolled over, an offer goes stale).
  await db
    .update(whatsappMessages)
    .set({ status: "cancelled", nextAttemptAt: null })
    .where(
      and(
        eq(whatsappMessages.status, "queued"),
        eq(whatsappMessages.purpose, "broadcast"),
        lte(sql`COALESCE(${whatsappMessages.nextAttemptAt}, ${whatsappMessages.createdAt})`, new Date(now.getTime() - HELD_BROADCAST_MS)),
      ),
    );
  // At the month's ceiling broadcasts wait; what a person asked for still goes.
  const held = await ceilingReached(await getSystemSettings(), now);
  const due = await db
    .select()
    .from(whatsappMessages)
    .where(
      and(
        eq(whatsappMessages.status, "queued"),
        held ? ne(whatsappMessages.purpose, "broadcast") : undefined,
        or(isNull(whatsappMessages.nextAttemptAt), lte(whatsappMessages.nextAttemptAt, now)),
      ),
    )
    .orderBy(sql`CASE WHEN ${whatsappMessages.purpose} = 'broadcast' THEN 1 ELSE 0 END`, asc(whatsappMessages.id))
    .limit(options.limit ?? 50);

  for (const row of due) {
    // Claim it with a lease expiry: only the run that moves it from queued sends it.
    const [claim] = await db
      .update(whatsappMessages)
      .set({ status: "sending", attempts: row.attempts + 1, nextAttemptAt: new Date(now.getTime() + SENDING_TIMEOUT_MS) })
      .where(and(eq(whatsappMessages.id, row.id), eq(whatsappMessages.status, "queued")));
    if (affected(claim) === 0) continue;
    if (!row.recipient || !row.templateName) {
      await db.update(whatsappMessages).set({ status: "failed", failedAt: new Date(), nextAttemptAt: null }).where(eq(whatsappMessages.id, row.id));
      outcome.failed += 1;
      continue;
    }
    // Consent is asked again at the moment of sending: a row can wait in the queue long enough to be withdrawn.
    if (await withdrawnSince(row)) {
      await db.update(whatsappMessages).set({ status: "cancelled", nextAttemptAt: null }).where(eq(whatsappMessages.id, row.id));
      continue;
    }

    const params = (row.params ?? {}) as StoredParams;
    try {
      const { messageId } = await send(config, row.recipient, {
        name: row.templateName,
        language: row.language ?? "ar",
        body: params.body,
        buttons: params.buttons,
      });
      await db
        .update(whatsappMessages)
        .set({ status: "sent", metaMessageId: messageId, sentAt: new Date(), errorCode: null, nextAttemptAt: null })
        .where(eq(whatsappMessages.id, row.id));
      outcome.sent += 1;
    } catch (error) {
      const retryable = error instanceof WhatsAppApiError && error.retryable;
      const code = error instanceof WhatsAppApiError ? (error.code ?? null) : null;
      const retryAt = retryable ? nextAttemptAt(row.attempts + 1, now) : null;
      await db
        .update(whatsappMessages)
        .set(
          retryAt
            ? { status: "queued", nextAttemptAt: retryAt, errorCode: code }
            : { status: "failed", failedAt: new Date(), errorCode: code, nextAttemptAt: null },
        )
        .where(eq(whatsappMessages.id, row.id));
      if (retryAt) outcome.retrying += 1;
      else outcome.failed += 1;
      log.warn(
        { event: "whatsapp.outbox.send_failed", messageRowId: row.id, purpose: row.purpose, code, retrying: Boolean(retryAt) },
        "A queued WhatsApp message was refused",
      );
    }
  }
  return outcome;
}

/** Applies the status webhooks to the rows they name; rows we do not know are ignored. */
export async function applyStatus(event: Extract<WebhookEvent, { kind: "status" }>): Promise<boolean> {
  const db = getDb();
  const [row] = await db
    .select({ id: whatsappMessages.id, status: whatsappMessages.status })
    .from(whatsappMessages)
    .where(eq(whatsappMessages.metaMessageId, event.messageId))
    .limit(1);
  if (!row) return false;
  const pricing = {
    ...(event.pricingCategory ? { pricingCategory: event.pricingCategory } : {}),
    ...(event.billable !== undefined ? { billable: event.billable } : {}),
  };
  if (!movesForward(row.status, event.status)) {
    // A status that comes late or twice moves nothing, but it may be the one that says what Meta charged.
    if (Object.keys(pricing).length) await db.update(whatsappMessages).set(pricing).where(eq(whatsappMessages.id, row.id));
    return false;
  }
  // A refusal that comes after Meta took the message, a payment problem among them.
  if (event.status === "failed") await recordSends("whatsapp", 0, { [String(event.errorCode ?? "unknown")]: 1 });
  const at = event.at;
  await db
    .update(whatsappMessages)
    .set({
      status: event.status,
      ...(event.status === "sent" ? { sentAt: at } : {}),
      ...(event.status === "delivered" ? { deliveredAt: at } : {}),
      ...(event.status === "read" ? { readAt: at } : {}),
      ...(event.status === "failed" ? { failedAt: at, errorCode: event.errorCode ?? null } : {}),
      ...pricing,
    })
    .where(eq(whatsappMessages.id, row.id));
  return true;
}

/** "2010…" → "010…", the way phone accounts store their numbers. */
function localNumber(international: string): string {
  return international.startsWith("20") && international.length === 12 ? `0${international.slice(2)}` : international;
}

/**
 * The account a person who wrote to us belongs to: by Meta's user id first, then a linked WhatsApp number, then a
 * phone account whose number was proved. If the matched account already holds a different Meta identity (`bsuid`),
 * returns null so the sender must link explicitly from the app and cannot take over the account on a recycled SIM.
 */
export async function ownerOfSender(event: Pick<Extract<WebhookEvent, { kind: "inbound" }>, "bsuid" | "phone">): Promise<MessageOwner | null> {
  const db = getDb();
  if (event.bsuid) {
    const [known] = await db
      .select({ userId: whatsappContacts.userId, userType: whatsappContacts.userType })
      .from(whatsappContacts)
      .where(eq(whatsappContacts.bsuid, event.bsuid))
      .limit(1);
    if (known) return { userId: known.userId, userType: known.userType as MessageOwner["userType"] };
  }
  if (event.phone) {
    // A number linked from the app (decision 0078) wins over a phone account that happens to have it.
    const [linked] = await db
      .select({ userId: whatsappContacts.userId, userType: whatsappContacts.userType, bsuid: whatsappContacts.bsuid })
      .from(whatsappContacts)
      .where(eq(whatsappContacts.waNumber, event.phone))
      .limit(1);
    if (linked) {
      if (event.bsuid && linked.bsuid && linked.bsuid !== event.bsuid) return null;
      return { userId: linked.userId, userType: linked.userType as MessageOwner["userType"] };
    }
    const [account] = await db
      .select({ id: localUsers.id })
      .from(localUsers)
      .where(and(eq(localUsers.phone, localNumber(event.phone)), isNotNull(localUsers.phoneVerifiedAt)))
      .limit(1);
    if (account) {
      const [contact] = await db
        .select({ bsuid: whatsappContacts.bsuid, waNumber: whatsappContacts.waNumber, linkedAt: whatsappContacts.linkedAt })
        .from(whatsappContacts)
        .where(and(eq(whatsappContacts.userId, account.id), eq(whatsappContacts.userType, "local")))
        .limit(1);
      if (event.bsuid && contact?.bsuid && contact.bsuid !== event.bsuid) return null;
      if (contact?.linkedAt && contact.waNumber && contact.waNumber !== event.phone) return null;
      return { userId: account.id, userType: "local" };
    }
  }
  return null;
}

export const OPT_OUT_REPLY =
  "تمام، مش هتوصلك رسايل عروض تاني على واتساب. التقارير والتذكيرات اللي إنت مفعّلها شغالة زي ما هي. عشان توقف كل رسايلنا ابعت «إيقاف كل الرسايل».";
export const STOP_ALL_QUESTION = "توقف كل رسايلنا على واتساب: العروض والتقارير والتذكيرات؟";
export const STOPPED_ALL_REPLY =
  "تمام، وقفنا العروض والتقارير والتذكيرات على واتساب. تقدر ترجّعها من التطبيق في أي وقت.";
export const KEPT_REPLY = "تمام، مفيش حاجة اتغيرت.";

/** What a stop request changes on the person's consents. */
function withdrawal(ask: ConsentAsk | null, now: Date) {
  if (ask === "stop_offers") return { marketingConsent: false, marketingConsentSource: "reply" };
  if (ask !== "stop_all") return {};
  return { reportsConsent: false, remindersConsent: false, marketingConsent: false, optedOutAt: now, marketingConsentSource: "reply" };
}

/** Answers a consent request inside the window the person's message opened, and records what was sent. */
async function answerConsent(
  ask: ConsentAsk,
  owner: MessageOwner | null,
  phone: string,
  config: WhatsAppCloudConfig,
  reply: typeof sendText,
  buttons: typeof sendButtons,
): Promise<void> {
  const language: AppLanguage = owner ? await savedAppLanguage(owner.userId, owner.userType).catch(() => "ar" as const) : "ar";
  const { messageId } =
    ask === "ask_stop_all"
      ? await buttons(config, phone, translateText(STOP_ALL_QUESTION, language), [
          { id: STOP_ALL_PAYLOAD, title: translateText("وقّف الكل", language) },
          { id: KEEP_PAYLOAD, title: translateText("سيبها", language) },
        ])
      : await reply(
          config,
          phone,
          ask === "stop_offers"
            ? translateText(OPT_OUT_REPLY, language)
            : ask === "stop_all"
              ? translateText(STOPPED_ALL_REPLY, language)
              : translateText(KEPT_REPLY, language),
        );
  await getDb().insert(whatsappMessages).values({
    userId: owner?.userId ?? null,
    userType: owner?.userType ?? null,
    recipient: phone,
    purpose: "reply",
    status: "sent",
    attempts: 1,
    metaMessageId: messageId,
    sentAt: new Date(),
  });
}

/**
 * A message someone sent us: opens the 24-hour window for their account and, when it asks to stop messages, withdraws
 * what it asks for and says what stopped. A stop sentence stops offers only; stopping everything is asked about first,
 * with buttons. Returns what was done, for the log.
 */
export async function recordInbound(
  event: Extract<WebhookEvent, { kind: "inbound" }>,
  config: WhatsAppCloudConfig | null = whatsAppConfig(),
  reply: typeof sendText = sendText,
  buttons: typeof sendButtons = sendButtons,
): Promise<{ known: boolean; optedOut: boolean }> {
  const ask = consentAsk(event);
  const optedOut = ask === "stop_offers" || ask === "stop_all";
  // Explicit link commands are handled by the link flow before any account match so they never bind bsuid to an old owner.
  if (!ask && (await linkRequestIn(event.text))) {
    return { known: false, optedOut: false };
  }
  const owner = await ownerOfSender(event);
  if (owner) {
    const db = getDb();
    const now = new Date();
    const changes = withdrawal(ask, now);
    await db
      .insert(whatsappContacts)
      .values({
        userId: owner.userId,
        userType: owner.userType,
        bsuid: event.bsuid ?? null,
        lastInboundAt: event.at,
        ...changes,
      })
      .onDuplicateKeyUpdate({
        set: {
          lastInboundAt: event.at,
          updatedAt: now,
          // Never overwrite an already recorded Meta identity from a number-based match.
          ...(event.bsuid ? { bsuid: sql`COALESCE(${whatsappContacts.bsuid}, ${event.bsuid})` } : {}),
          ...changes,
        },
      });
  }
  if (ask && config && event.phone) {
    try {
      await answerConsent(ask, owner, event.phone, config, reply, buttons);
    } catch (error) {
      log.warn(
        { err: error, event: "whatsapp.opt_out_reply_failed", phone: phoneTail(event.phone) },
        "Could not answer a stop request",
      );
    }
  }
  return { known: Boolean(owner), optedOut };
}

/**
 * Handles one signed webhook body's events in order; one bad event never stops the others. `missed` counts the messages
 * people sent (a stop word among them) that could not be recorded, so the webhook asks Meta for them again; a delivery
 * status that was lost is not worth a second delivery of everything.
 */
export async function handleWebhookEvents(events: WebhookEvent[]): Promise<{ missed: number }> {
  let missed = 0;
  for (const event of events) {
    try {
      if (event.kind === "status") await applyStatus(event);
      else {
        const { known, optedOut } = await recordInbound(event);
        log.info({ event: "whatsapp.inbound", known, optedOut }, "A message reached the business number");
      }
    } catch (error) {
      if (event.kind === "inbound") missed += 1;
      log.error({ err: error, event: "whatsapp.webhook_event_failed", kind: event.kind }, "A WhatsApp webhook event failed");
    }
  }
  return { missed };
}
