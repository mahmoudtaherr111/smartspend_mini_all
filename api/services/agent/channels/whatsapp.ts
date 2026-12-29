/**
 * The assistant on WhatsApp (decision 0078): the same agent as the app's chat, reached from the business number.
 *
 * A webhook is answered at once: each message a person sends is kept in `whatsapp_inbound` (one row per Meta id, so a
 * webhook sent twice is one message), then this process drains that person's messages after a short pause
 * (`whatsapp_debounce_ms`), so three quick messages get one reply. A message that could not be kept is refused, and
 * Meta delivers it again. One person's messages are handled one batch at a time, in order, on any replica.
 *
 * A batch is handled once. Its rows are tied together before anything runs, so a batch tried again is the same messages
 * under the same keys: what it saved before is found, never saved again. What there is to say is kept on the batch, and
 * from then on only the sending is retried. A failed try is made again after 1, 5 and 30 minutes by a sweep every
 * minute, which also picks up what a restart left; when all fail the person is told their message did not get through.
 *
 * What a batch does, cheapest first: a link code links the WhatsApp to the account that showed it; a button runs what
 * it says (confirm, cancel, undo) with no model, or sends the question it suggests; a voice note becomes words the way
 * the app's do (api/services/recording/speech.ts); a receipt photo goes through the app's receipt reader; words go to
 * the agent on the account's WhatsApp conversation.
 * A recording is acknowledged with ✅ on the person's message and the details in a push notification
 * (`whatsapp_ack_mode`); anything else is one reply, with up to three next questions as buttons. Our own words are in
 * the language of the person's app. Every message we send is recorded with what Meta billed for it.
 */
import { createHash, randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, asc, eq, gte, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { isPlanFeatureEnabled, planNumber } from "../../../../contracts/plan-features";
import { localUsers, users, whatsappContacts, whatsappInbound, whatsappMessages } from "../../../../db/schema";
import { hasAiConsent } from "../../../lib/ai-consent";
import { businessDateKey, businessDayRange } from "../../../lib/app-time";
import { savedAppLanguage } from "../../../lib/app-language-choice";
import { createLogger } from "../../../lib/log";
import { translateText } from "../../../lib/messages/translate";
import { executeSlidingWindowRateLimit, stateClaim, stateDel, stateLease, stateSet, stateTake } from "../../../lib/redis-client";
import { getSystemSettings } from "../../../lib/settings-cache";
import {
  downloadMedia,
  markRead,
  sendButtons,
  sendReaction,
  sendText,
  whatsAppConfig,
  WhatsAppApiError,
  type WhatsAppCloudConfig,
} from "../../../lib/whatsapp/client";
import { issueLinkCode, linkCodeOfStranger, linkRequestIn, takeLinkCode } from "../../../lib/whatsapp/link-code";
import { ownerOfSender } from "../../../lib/whatsapp/outbox";
import { ceilingReached } from "../../../lib/whatsapp/ceiling";
import { consentAsk, plainWords, type WebhookEvent } from "../../../lib/whatsapp/webhook";
import { sendPushToUser } from "../../../notification-engine";
import { db } from "../../../queries/connection";
import { ledgerEntriesByRequestId } from "../../ledger-writer";
import { hearVoiceNote } from "../../recording/speech";
import { unifiedUser } from "../../voice/app-calls";
import { distressIn } from "../../voice/brain/distress";
import { agentCaller } from "../app";
import type { AgentBlock } from "../../../../contracts/agent-blocks";
import type { AppLanguage } from "../../../../contracts/app-language";
import { loadStarterContext } from "../starters/context";
import { pickStarters } from "../starters/pick";
import { questionButtons, suggestedIn, wordsOfButton, type ReplyButton } from "./whatsapp-buttons";
import { actOnDraft, openConversation, runChatTurn, undoReceipt, waitingDraft, type ChatTurnResponse, type ChatUser } from "./chat";

const log = createLogger("agent-whatsapp");

type Row = typeof whatsappInbound.$inferSelect;
type Owner = { userId: number; userType: "oauth" | "local" };

/** A person's lock while their messages are handled: renewed while the work runs, free this long after a stop. */
const DRAIN_LOCK_SECONDS = 30;
const UNLINK_WORDS = new Set(["الغاء الربط", "إلغاء الربط", "فك الربط", "unlink"]);
/** Typed instead of tapping «الغي» while a draft waits. */
const CANCEL_WORDS = new Set(["الغاء", "الغي", "الغيها", "cancel"]);

function senderKey(owner: Owner | null, row: { bsuid: string | null; sender: string | null }): string {
  return owner ? `u:${owner.userType}:${owner.userId}` : `s:${row.bsuid ?? row.sender ?? "unknown"}`;
}

// ─── Accepting messages ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Keeps the messages of one signed webhook and starts handling them; a stop request is the outbox's to answer.
 * Throws when one could not be kept, after keeping the others: the webhook is then refused and Meta sends it again,
 * and the ones already kept are the same rows.
 */
export async function acceptWhatsAppMessages(events: WebhookEvent[]): Promise<void> {
  const settings = await getSystemSettings();
  if (settings.whatsapp_agent_enabled === "false") return;
  const kicks = new Set<string>();
  let lost: unknown = null;
  for (const event of events) {
    if (event.kind !== "inbound") continue;
    if (consentAsk(event)) continue;
    try {
      // Explicit link commands are resolved before any existing account match so a link code never lands in another account.
      const asksToLink = event.messageType === "text" && (await linkRequestIn(event.text)) !== null;
      const owner = asksToLink ? null : ((await ownerOfSender(event)) as Owner | null);
      await db
        .insert(whatsappInbound)
        .values({
          metaMessageId: event.messageId,
          userId: owner?.userId ?? null,
          userType: owner?.userType ?? null,
          bsuid: event.bsuid ?? null,
          sender: event.phone ?? null,
          kind: event.messageType,
          body: event.text ?? null,
          mediaId: event.mediaId ?? null,
          mediaMime: event.mediaMime ?? null,
          contextId: event.contextId ?? null,
          payload: event.payload ?? null,
          receivedAt: event.at,
        })
        // The same message delivered twice by Meta is one row.
        .onDuplicateKeyUpdate({ set: { metaMessageId: event.messageId } });
      kicks.add(senderKey(owner, { bsuid: event.bsuid ?? null, sender: event.phone ?? null }));
    } catch (error) {
      lost = error;
      log.error({ err: error, event: "whatsapp.inbound_keep_failed" }, "A WhatsApp message could not be kept");
    }
  }
  const pause = Math.min(Math.max(Number.parseInt(settings.whatsapp_debounce_ms || "1500", 10) || 1500, 0), 10_000);
  for (const key of kicks) kick(key, pause);
  if (lost) throw new Error("whatsapp_message_not_kept", { cause: lost });
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Handles a person's waiting messages after `delayMs` of quiet; a newer message restarts the wait. */
export function kick(key: string, delayMs: number): void {
  const running = timers.get(key);
  if (running) clearTimeout(running);
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      void drain(key).catch((error: unknown) => log.error({ err: error, event: "whatsapp.drain_failed" }, "Handling WhatsApp messages failed"));
    }, delayMs),
  );
}

function keyScope(key: string) {
  const [kind, a, b] = key.split(":");
  if (kind === "u") return and(eq(whatsappInbound.userType, a), eq(whatsappInbound.userId, Number(b)));
  const id = key.slice(2);
  return and(isNull(whatsappInbound.userId), or(eq(whatsappInbound.bsuid, id), eq(whatsappInbound.sender, id)));
}

/** Something we say for a batch: kept until it is sent, so a failed sending never means handling the batch again. */
type Outgoing =
  | { type: "text"; to: string; text: string; buttons?: Array<{ id: string; title: string }> }
  | { type: "reaction"; to: string; messageId: string; emoji: string }
  | { type: "push"; conversationId: number; body: string };

interface Answer {
  owner: Owner | null;
  sends: Outgoing[];
}

/** What handling a batch came to. `waitMs`: how long the reply is typed before it is sent. */
interface Handled extends Answer {
  outcome: "done" | "ignored";
  waitMs?: number;
}

/** A failed try is made again after these many minutes; after the last one it is given up. */
const RETRY_MINUTES = [1, 5, 30];

const NOT_HANDLED = "معلش، حصلت مشكلة عندنا ومقدرناش نرد على رسالتك اللي بعتها من شوية. ابعتها تاني.";

function retryAt(attempts: number, now: Date): Date | null {
  const minutes = RETRY_MINUTES[attempts - 1];
  return minutes === undefined ? null : new Date(now.getTime() + minutes * 60_000);
}

const dueBy = (now: Date) => or(isNull(whatsappInbound.nextAttemptAt), lte(whatsappInbound.nextAttemptAt, now));

/**
 * The next messages to handle: a batch that was begun before (its server stopped, or its last try failed and is due),
 * exactly as it was, else the person's new messages. Under the person's lock no one else is handling them, so a row
 * still marked `processing` was left by a server that stopped.
 */
async function nextBatch(key: string, now: Date): Promise<Row[]> {
  const waiting = await db
    .select()
    .from(whatsappInbound)
    .where(and(keyScope(key), inArray(whatsappInbound.status, ["pending", "processing"]), dueBy(now)))
    .orderBy(asc(whatsappInbound.receivedAt), asc(whatsappInbound.id))
    .limit(40);
  const first = waiting[0];
  if (!first) return [];
  const rows = first.batchId === null ? waiting.filter((row) => row.batchId === null).slice(0, 20) : waiting.filter((row) => row.batchId === first.batchId);
  const batchId = first.batchId ?? rows[rows.length - 1].id;
  await db
    .update(whatsappInbound)
    .set({ status: "processing", batchId, nextAttemptAt: null, attempts: sql`attempts + 1` })
    .where(inArray(whatsappInbound.id, rows.map((row) => row.id)));
  return rows.map((row) => ({ ...row, batchId, attempts: row.attempts + 1 }));
}

/** Handles one batch, then sends what there is to say. Says whether Meta took any of it. */
async function handle(rows: Row[], now: Date): Promise<boolean> {
  const ids = rows.map((row) => row.id);
  const last = rows[rows.length - 1];
  const attempts = Math.max(...rows.map((row) => row.attempts));
  const next = retryAt(attempts, now);
  let handled: Handled;
  try {
    handled = await handleBatch(rows, next === null);
  } catch (error) {
    log.warn({ err: error, event: "whatsapp.batch_failed", count: rows.length, attempts }, "A WhatsApp batch failed");
    if (next) {
      await db.update(whatsappInbound).set({ status: "pending", nextAttemptAt: next }).where(inArray(whatsappInbound.id, ids));
      return false;
    }
    handled = await givenUp(rows);
  }
  const { owner, sends, outcome } = handled;
  // From here on the batch is finished: its words are cleared, and only its answer is left to send.
  await db.transaction(async (tx) => {
    await tx
      .update(whatsappInbound)
      .set({ status: outcome, body: null, sender: null, payload: null, nextAttemptAt: null, processedAt: new Date() })
      .where(inArray(whatsappInbound.id, ids));
    if (sends.length) {
      await tx
        .update(whatsappInbound)
        .set({ status: "answering", attempts: 0, sender: last.sender, answer: { owner, sends } satisfies Answer })
        .where(eq(whatsappInbound.id, last.id));
    }
  });
  if (!sends.length) return false;
  if (handled.waitMs && handled.waitMs > 0) await new Promise((resolve) => setTimeout(resolve, handled.waitMs));
  return deliver({ id: last.id, attempts: 0, answer: { owner, sends } }, outcome, now);
}

/** Every try failed: the person hears it, instead of believing it was done. */
async function givenUp(rows: Row[]): Promise<Handled> {
  const last = rows[rows.length - 1];
  const owner: Owner | null = last.userId && last.userType ? { userId: last.userId, userType: last.userType as Owner["userType"] } : null;
  const to = last.sender ?? last.bsuid;
  if (!to) return { outcome: "ignored", owner, sends: [] };
  const language = owner ? await savedAppLanguage(owner.userId, owner.userType).catch(() => "ar" as const) : "ar";
  return { outcome: "ignored", owner, sends: [{ type: "text", to, text: translateText(NOT_HANDLED, language) }] };
}

/** Sends one thing; says whether it went through Meta (a push does not). */
async function sendOne(config: WhatsAppCloudConfig, owner: Owner | null, send: Outgoing): Promise<boolean> {
  if (send.type === "text") {
    await reply(config, owner, send.to, send.text, send.buttons);
    return true;
  }
  if (send.type === "reaction") {
    const { messageId } = await sendReaction(config, send.to, send.messageId, send.emoji);
    await recordSent(owner, send.to, "reaction", messageId);
    return true;
  }
  if (owner) await pushReceipt(owner, send.conversationId, send.body);
  return false;
}

/**
 * Sends a batch's answer; what fails is kept and tried again later, what was sent is never sent twice. A try made
 * `early`, before its time, leaves the waiting tries as they are when it fails. Says whether Meta took any of it.
 */
async function deliver(
  row: { id: number; attempts: number; answer: Answer },
  outcome: "done" | "ignored",
  now: Date,
  early = false,
): Promise<boolean> {
  const config = whatsAppConfig();
  const { owner } = row.answer;
  const left: Outgoing[] = [];
  let sent = 0;
  let reached = false;
  for (const [index, send] of row.answer.sends.entries()) {
    try {
      if (!config) throw new Error("whatsapp_not_configured");
      reached = (await sendOne(config, owner, send)) || reached;
      sent += 1;
      const remaining = [...left, ...row.answer.sends.slice(index + 1)];
      if (remaining.length) await db.update(whatsappInbound).set({ answer: { owner, sends: remaining } satisfies Answer }).where(eq(whatsappInbound.id, row.id));
    } catch (error) {
      log.warn({ err: error, event: "whatsapp.answer_send_failed", kind: send.type }, "A WhatsApp answer was not sent");
      // Meta refuses this message for good (the number left, the day's window closed): trying again changes nothing.
      if (error instanceof WhatsAppApiError && !error.retryable) continue;
      left.push(send);
    }
  }
  if (left.length && early) {
    await db.update(whatsappInbound).set({ answer: { owner, sends: left } satisfies Answer }).where(eq(whatsappInbound.id, row.id));
    return reached;
  }
  const attempts = row.attempts + 1;
  const next = left.length ? retryAt(attempts, now) : null;
  await db
    .update(whatsappInbound)
    .set(
      next
        ? { status: "answering", attempts, nextAttemptAt: next, answer: { owner, sends: left } satisfies Answer }
        : { status: sent ? outcome : "failed", attempts, nextAttemptAt: null, answer: null, sender: null },
    )
    .where(eq(whatsappInbound.id, row.id));
  return reached;
}

/** The answers still to be sent to this person: those that are due, or all of them once Meta takes our messages again. */
async function deliverWaiting(key: string, now: Date, all: boolean): Promise<void> {
  const rows = await db
    .select({ id: whatsappInbound.id, attempts: whatsappInbound.attempts, answer: whatsappInbound.answer })
    .from(whatsappInbound)
    .where(and(keyScope(key), eq(whatsappInbound.status, "answering"), all ? undefined : dueBy(now)))
    .orderBy(asc(whatsappInbound.id))
    .limit(20);
  for (const row of rows) await deliver({ id: row.id, attempts: row.attempts, answer: row.answer as Answer }, "done", now, all);
}

/** One person's waiting messages, one batch at a time across replicas. */
export async function drain(key: string, now = new Date()): Promise<void> {
  const lock = await stateLease(`wa:drain:${key}`, DRAIN_LOCK_SECONDS);
  if (!lock) return;
  try {
    await deliverWaiting(key, now, false);
    let reached = false;
    for (let batch = await nextBatch(key, now); batch.length; batch = await nextBatch(key, now)) {
      reached = (await handle(batch, now)) || reached;
    }
    // Meta takes our messages again: an earlier answer does not wait for its next try.
    if (reached) await deliverWaiting(key, now, true);
  } finally {
    await lock.release();
  }
  // Messages that arrived while the last batch ran.
  const [more] = await db
    .select({ id: whatsappInbound.id })
    .from(whatsappInbound)
    .where(and(keyScope(key), eq(whatsappInbound.status, "pending"), dueBy(now)))
    .limit(1);
  if (more) kick(key, 200);
}

/**
 * The minute job: tries that are due, and what a server that stopped left behind (its lock is gone within half a
 * minute, and whoever holds a live one is still at work).
 */
export async function sweepWhatsAppInbound(now = new Date()): Promise<number> {
  const settled = new Date(now.getTime() - 20_000);
  const rows = await db
    .select({ userId: whatsappInbound.userId, userType: whatsappInbound.userType, bsuid: whatsappInbound.bsuid, sender: whatsappInbound.sender })
    .from(whatsappInbound)
    .where(and(inArray(whatsappInbound.status, ["pending", "processing", "answering"]), lt(whatsappInbound.receivedAt, settled), dueBy(now)))
    .limit(200);
  const keys = new Set(
    rows.map((row) =>
      senderKey(row.userId && row.userType ? { userId: row.userId, userType: row.userType as Owner["userType"] } : null, row),
    ),
  );
  for (const key of keys) {
    await drain(key, now).catch((error: unknown) => log.error({ err: error, event: "whatsapp.drain_failed" }, "Handling WhatsApp messages failed"));
  }
  return keys.size;
}

// ─── Sending ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Every message we send is a row with Meta's id, so its status (and what Meta billed) reaches it. */
async function recordSent(owner: Owner | null, recipient: string, purpose: "reply" | "reaction", messageId: string): Promise<void> {
  await db
    .insert(whatsappMessages)
    .values({
      userId: owner?.userId ?? null,
      userType: owner?.userType ?? null,
      recipient: /^\d{8,15}$/.test(recipient) ? recipient : null,
      purpose,
      status: "sent",
      attempts: 1,
      metaMessageId: messageId,
      sentAt: new Date(),
    })
    .catch((error: unknown) => log.warn({ err: error, event: "whatsapp.sent_record_failed" }, "A sent WhatsApp message was not recorded"));
}

async function reply(config: WhatsAppCloudConfig, owner: Owner | null, to: string, text: string, buttons?: Array<{ id: string; title: string }>): Promise<void> {
  const body = text.length > 1_000 ? `${text.slice(0, 990)}…` : text;
  const { messageId } = buttons?.length ? await sendButtons(config, to, body, buttons) : await sendText(config, to, body);
  await recordSent(owner, to, "reply", messageId);
}

/** How long the reply seems to be typed: by its length, between the console's minimum and maximum. */
function typingTime(settings: Record<string, string>, text: string): number {
  const min = Number.parseInt(settings.whatsapp_typing_min_ms || "900", 10) || 0;
  const max = Number.parseInt(settings.whatsapp_typing_max_ms || "3500", 10) || 0;
  const perChar = Number.parseInt(settings.whatsapp_typing_ms_per_char || "12", 10) || 0;
  return Math.min(Math.max(min + text.length * perChar, min), Math.max(min, max));
}

// ─── Linking ───────────────────────────────────────────────────────────────────────────────────────────────────────

async function messagesTodayGlobal(): Promise<number> {
  const today = businessDayRange();
  const [row] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(whatsappMessages)
    .where(and(eq(whatsappMessages.purpose, "reply"), gte(whatsappMessages.sentAt, today.start), lt(whatsappMessages.sentAt, today.endExclusive)));
  return Number(row?.count ?? 0);
}

const LINK_ATTEMPT_LIMIT = 5;
const LINK_ATTEMPT_WINDOW_MS = 15 * 60_000;
const LINK_MOVE_TTL_SECONDS = 600;
const LINK_NOT_ME = "link:notme";
const LINK_MOVE_CONFIRM = "link:move:confirm:";
const LINK_MOVE_CANCEL = "link:move:cancel:";

interface PendingLinkMove {
  targetOwner: Owner;
  bsuid: string | null;
  sender: string | null;
}

/** A code the app shows and the person sends from WhatsApp: whoever sends it links that WhatsApp to the account. */
export async function createLinkCode(owner: Owner): Promise<{ code: string; expiresInSeconds: number }> {
  return issueLinkCode(owner);
}

function maskEmail(email: string): string {
  const [local, domain] = email.trim().split("@");
  if (!local || !domain) return "";
  return `${local[0]}•••@${domain}`;
}

/** A privacy-safe label for the account being linked: name plus masked phone tail or email. */
async function accountLabel(owner: Owner): Promise<string> {
  if (owner.userType === "oauth") {
    const [row] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, owner.userId)).limit(1);
    const name = row?.name?.trim() || "";
    const contact = row?.email ? maskEmail(row.email) : "";
    if (name && contact) return `${name} (${contact})`;
    return name || contact || "SmartSpend";
  }
  const [row] = await db
    .select({ name: localUsers.name, phone: localUsers.phone, email: localUsers.email })
    .from(localUsers)
    .where(eq(localUsers.id, owner.userId))
    .limit(1);
  const name = row?.name?.trim() || "";
  const phoneTail = row?.phone && row.phone.length >= 4 ? `•••• ${row.phone.slice(-4)}` : "";
  const contact = phoneTail || (row?.email ? maskEmail(row.email) : "");
  if (name && contact) return `${name} (${contact})`;
  return name || contact || "SmartSpend";
}

async function applyLink(owner: Owner, row: Row): Promise<void> {
  const now = new Date();
  // A WhatsApp belongs to one account: linking it here unlinks it from any other.
  if (row.bsuid) await db.update(whatsappContacts).set({ bsuid: null }).where(eq(whatsappContacts.bsuid, row.bsuid));
  if (row.sender) await db.update(whatsappContacts).set({ waNumber: null }).where(eq(whatsappContacts.waNumber, row.sender));
  await db
    .insert(whatsappContacts)
    .values({ userId: owner.userId, userType: owner.userType, bsuid: row.bsuid, waNumber: row.sender, linkedAt: now, lastInboundAt: row.receivedAt })
    .onDuplicateKeyUpdate({ set: { bsuid: row.bsuid, waNumber: row.sender, linkedAt: now, lastInboundAt: row.receivedAt, updatedAt: now } });
  await db.update(whatsappInbound).set({ userId: owner.userId, userType: owner.userType }).where(eq(whatsappInbound.id, row.id));
}

async function linkWelcome(owner: Owner): Promise<{ text: string; buttons: ReplyButton[] }> {
  const [language, label, opening] = await Promise.all([
    savedAppLanguage(owner.userId, owner.userType),
    accountLabel(owner),
    loadStarterContext(owner),
  ]);
  const questions = pickStarters(opening, language, { usedToday: [] }).map((starter) => starter.prompt);
  const text =
    language === "en"
      ? `Done — this WhatsApp is now linked to "${label}" on SmartSpend ✅\n` +
        `Send what you spent ("coffee 50, Uber 120") or a voice note and I'll record it. You'll see ✅ on your message, ` +
        `and the details with an undo button will arrive in the app. You can ask about your money any time. If this isn't your account, tap "Not me".`
      : `تمام، الواتساب ده اتربط بحساب «${label}» في SmartSpend ✅\n` +
        `ابعتلي اللي صرفته زي ما بتقوله («قهوة 50 وأوبر 120») أو فويس نوت، وأنا أسجله. لما يتسجل هحط ✅ على رسالتك، ` +
        `والتفاصيل وزرار التراجع هيوصلوك إشعار من التطبيق. وتقدر تسألني عن فلوسك في أي وقت. لو ده مش حسابك دوس «مش أنا».`;
  const buttons: ReplyButton[] = [
    { id: LINK_NOT_ME, title: translateText("مش أنا", language) },
    ...questionButtons(questions, opening, language).slice(0, 2),
  ];
  return { text, buttons };
}

function sameSender(pending: PendingLinkMove, row: Row): boolean {
  if (pending.bsuid && row.bsuid && pending.bsuid === row.bsuid) return true;
  if (pending.sender && row.sender && pending.sender === row.sender) return true;
  return false;
}

/** Unlinks the account's WhatsApp (from the app or by «إلغاء الربط»); the conversation stays in the app. */
export async function unlinkWhatsApp(owner: Owner): Promise<void> {
  await db
    .update(whatsappContacts)
    .set({ bsuid: null, waNumber: null, linkedAt: null, updatedAt: new Date() })
    .where(and(eq(whatsappContacts.userId, owner.userId), eq(whatsappContacts.userType, owner.userType)));
}

export const WELCOME =
  "تمام، الواتساب ده اتربط بحسابك في SmartSpend ✅\n" +
  "ابعتلي اللي صرفته زي ما بتقوله («قهوة 50 وأوبر 120») أو فويس نوت، وأنا أسجله. لما يتسجل هحط ✅ على رسالتك، " +
  "والتفاصيل وزرار التراجع هيوصلوك إشعار من التطبيق. وتقدر تسألني عن فلوسك في أي وقت.";

// ─── A batch ───────────────────────────────────────────────────────────────────────────────────────────────────────

async function contactOf(owner: Owner) {
  const [contact] = await db
    .select()
    .from(whatsappContacts)
    .where(and(eq(whatsappContacts.userId, owner.userId), eq(whatsappContacts.userType, owner.userType)))
    .limit(1);
  return contact ?? null;
}

async function conversationFor(user: ChatUser, contact: Awaited<ReturnType<typeof contactOf>>): Promise<number> {
  if (contact?.conversationId) return contact.conversationId;
  const conversation = await openConversation(user, "واتساب", "whatsapp");
  await db
    .insert(whatsappContacts)
    .values({ userId: user.id, userType: user.type, conversationId: conversation.id })
    .onDuplicateKeyUpdate({ set: { conversationId: conversation.id, updatedAt: new Date() } });
  return conversation.id;
}

async function messagesToday(owner: Owner): Promise<number> {
  const today = businessDayRange();
  const [row] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(whatsappInbound)
    .where(
      and(
        eq(whatsappInbound.userId, owner.userId),
        eq(whatsappInbound.userType, owner.userType),
        // A tapped question is a message too: its row became one when it was read.
        inArray(whatsappInbound.kind, ["text", "audio", "image"]),
        gte(whatsappInbound.receivedAt, today.start),
        lt(whatsappInbound.receivedAt, today.endExclusive),
      ),
    );
  return Number(row?.count ?? 0);
}

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

function base64Data(mimeType: string, bytes: Uint8Array): string {
  return `data:${mimeType.split(";")[0]};base64,${toBase64(bytes)}`;
}

/** The key a photo's entry is kept under: Meta's id of the message, so a photo handled again is the same entry. */
function photoKey(row: Row): string {
  return `wa:${createHash("sha256").update(row.metaMessageId).digest("base64url").slice(0, 40)}`;
}

/**
 * What the person is told when a voice note or a photo could not be read, or a throw that has the batch tried again
 * later: Meta or our own database did not answer. `lastTry` never throws, so the rest of the batch is still answered.
 */
function mediaRefusal(error: unknown, lastTry: boolean, fallback: string): string {
  const refused = error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR";
  if (refused && error.message.length < 160) return error.message;
  const forGood = refused || (error instanceof WhatsAppApiError && !error.retryable);
  if (!forGood && !lastTry) throw error;
  return fallback;
}

/**
 * The words of the batch, from texts, voice notes and receipt photos, in the order they came. A photo the reader
 * saved on its own comes back as a receipt instead of words.
 */
async function wordsOf(
  rows: Row[],
  lastTry: boolean,
  owner: Owner,
  plan: string,
  settings: Record<string, string>,
  config: WhatsAppCloudConfig,
): Promise<{ words: string[]; receipts: AgentBlock[]; refusals: string[]; spoken: boolean }> {
  const identity = { callId: `whatsapp:${owner.userType}:${owner.userId}`, userId: owner.userId, userType: owner.userType, plan, role: "user" };
  const words: string[] = [];
  const receipts: AgentBlock[] = [];
  const refusals: string[] = [];
  let spoken = false;
  for (const row of rows) {
    if (row.kind === "text" && row.body) words.push(row.body);
    else if (row.kind === "audio" && row.mediaId) {
      if (!isPlanFeatureEnabled(settings, plan, "whatsapp_voice_notes")) {
        refusals.push("الفويس نوت مش متاحة في باقتك. اكتبلي اللي صرفته.");
        continue;
      }
      try {
        const media = await downloadMedia(config, row.mediaId);
        const heard = await hearVoiceNote({ id: owner.userId, type: owner.userType, plan }, media);
        if (heard) {
          words.push(heard);
          spoken = true;
        }
        else refusals.push("مسمعتش كلام واضح في الفويس. ابعته تاني أو اكتبه.");
      } catch (error) {
        refusals.push(mediaRefusal(error, lastTry, "مقدرتش أسمع الفويس دلوقتي. اكتبه ولا ابعته تاني."));
      }
    } else if (row.kind === "image" && row.mediaId) {
      if (!isPlanFeatureEnabled(settings, plan, "receipts")) {
        refusals.push("قراءة صور الإيصالات مش في باقتك. اكتبلي المبلغ وكان في إيه.");
        continue;
      }
      try {
        const clientRequestId = photoKey(row);
        const [saved] = await ledgerEntriesByRequestId(owner, [clientRequestId]);
        if (saved) {
          // Read and saved by an earlier try of this batch.
          const merchant = (saved.parsedMetadata as { merchant?: string } | null)?.merchant;
          receipts.push(photoReceipt(saved.id, merchant || saved.description || saved.category, Math.abs(Number(saved.amount)), saved.category));
          continue;
        }
        const media = await downloadMedia(config, row.mediaId);
        const caller = await agentCaller(identity);
        const read = await caller.image.parseReceipt({
          imageBase64: base64Data(media.mimeType, media.bytes),
          mimeType: media.mimeType.split(";")[0],
          saveExpense: true,
          clientRequestId,
        });
        if (read.saved && read.expenseId) {
          receipts.push(photoReceipt(read.expenseId, read.merchant || read.description || read.category, read.amount, read.category));
        } else {
          // Mixed or flagged receipts go to the assistant as a structured summary so it drafts and asks.
          const v2 = read.receiptV2;
          // Only a split the receipt supports: lines that miss the total leave the total alone, and the person hears why.
          const groupSummary =
            v2?.recommendedMode === "by_category"
              ? ` (مقسمة: ${v2.categoryGroups.map((g) => `${g.purposeLabels.categoryAr} ${g.allocatedAmount}`).join(" + ")})`
              : v2?.mathStatus === "mismatch"
                ? " (البنود اللي اتقرت مش مطابقة للإجمالي، فالمبلغ ده هو إجمالي الفاتورة كلها)"
                : "";
          words.push(
            `صورة إيصال: ${read.merchant ? `${read.merchant}، ` : ""}${read.description ?? ""} بـ ${read.amount} جنيه${groupSummary}${row.body ? ` (${row.body})` : ""}`,
          );
        }
      } catch (error) {
        refusals.push(mediaRefusal(error, lastTry, "مقدرتش أقرا الصورة دي. جرّب صورة أوضح أو اكتب المبلغ."));
      }
    }
  }
  return { words, receipts, refusals, spoken };
}

function photoReceipt(expenseId: number, label: string, amount: number, category: string): AgentBlock {
  return { kind: "receipt", title: "اتسجل من الإيصال", items: [{ label, amount, category }], expenseIds: [expenseId] };
}

/** What a receipt's push says: «185 جنيه كشري التحرير». */
function receiptLine(blocks: AgentBlock[]): string {
  const items = blocks.flatMap((block) => (block.kind === "receipt" ? block.items : []));
  return items.map((item) => `${item.amount.toLocaleString("en-US")} جنيه ${item.label}`).join("، ");
}

async function pushReceipt(owner: Owner, conversationId: number, body: string): Promise<void> {
  await sendPushToUser(owner.userId, owner.userType, {
    title: "اتسجل من الواتساب ✅",
    body: `${body}. دوس تشوف أو تتراجع.`,
    actionUrl: `/ai?conversation=${conversationId}`,
    type: "expense_receipt",
  }).catch((error: unknown) => log.warn({ err: error, event: "whatsapp.push_failed" }, "A WhatsApp receipt push failed"));
}

async function hasPush(owner: Owner): Promise<boolean> {
  const { pushSubscriptions } = await import("../../../../db/schema");
  const [row] = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, owner.userId), eq(pushSubscriptions.userType, owner.userType)))
    .limit(1);
  return Boolean(row);
}

/**
 * One person's batch of messages: what the rows become (done, or ignored when nothing could be done) and what there is
 * to say. Nothing is sent from here. It may run again for the same rows after a stop or a failure, and then finds what
 * it did the first time. On the `lastTry` whatever still cannot be read is told instead of thrown.
 */
async function handleBatch(rows: Row[], lastTry: boolean): Promise<Handled> {
  const config = whatsAppConfig();
  const sends: Outgoing[] = [];
  const tell = (to: string, text: string, buttons?: Array<{ id: string; title: string }>) =>
    void sends.push({ type: "text", to, text, ...(buttons?.length ? { buttons } : {}) });
  if (!config) return { outcome: "ignored", owner: null, sends };
  const settings = await getSystemSettings();
  const last = rows[rows.length - 1];
  const first = rows[0];
  const owner: Owner | null = first.userId && first.userType ? { userId: first.userId, userType: first.userType as Owner["userType"] } : null;

  // Link safety buttons run before plan/chat gates so anyone can always unlink ("مش أنا") or confirm/cancel a link move.
  for (const row of rows) {
    if (row.kind !== "button" || !row.payload) continue;
    const to = row.sender ?? row.bsuid ?? "";
    if (row.payload === LINK_NOT_ME) {
      const currentOwner = owner ?? ((await ownerOfSender({ bsuid: row.bsuid ?? undefined, phone: row.sender ?? undefined })) as Owner | null);
      if (currentOwner) {
        const language = await savedAppLanguage(currentOwner.userId, currentOwner.userType);
        await unlinkWhatsApp(currentOwner);
        if (to) tell(to, translateText("تمام، فكّينا ربط الواتساب ده من الحساب فورًا ومفيش حاجة هتتبعتله.", language));
      } else if (to) {
        tell(to, "الواتساب ده مش مربوط بأي حساب دلوقتي.");
      }
      return { outcome: "done", owner: null, sends };
    }
    if (row.payload.startsWith(LINK_MOVE_CANCEL)) {
      const token = row.payload.slice(LINK_MOVE_CANCEL.length);
      if (token) await stateDel(`wa:link-move:${token}`);
      const language = owner ? await savedAppLanguage(owner.userId, owner.userType) : "ar";
      if (to) tell(to, translateText("تمام، الواتساب فضل مربوط بحسابك زي ما هو.", language));
      return { outcome: "done", owner, sends };
    }
    if (row.payload.startsWith(LINK_MOVE_CONFIRM)) {
      const token = row.payload.slice(LINK_MOVE_CONFIRM.length);
      const raw = token ? await stateTake(`wa:link-move:${token}`) : null;
      const pending = raw ? (JSON.parse(raw) as PendingLinkMove) : null;
      if (!pending || !sameSender(pending, row)) {
        const language = owner ? await savedAppLanguage(owner.userId, owner.userType) : "ar";
        if (to) tell(to, translateText("الطلب ده خلص وقته. لو لسه عايز تنقل الربط، ابعت كود جديد من التطبيق.", language));
        return { outcome: "done", owner, sends };
      }
      await applyLink(pending.targetOwner, row);
      const welcome = await linkWelcome(pending.targetOwner);
      if (to) tell(to, welcome.text, welcome.buttons);
      return { outcome: "done", owner: pending.targetOwner, sends };
    }
  }

  // Read link codes before acting as any existing owner so linking to a new account always takes precedence.
  {
    const senderId = last.bsuid ?? last.sender ?? "unknown";
    let triedCode = false;
    for (const row of rows) {
      const code = row.kind === "text" ? await (owner ? linkRequestIn(row.body) : linkCodeOfStranger(row.body)) : null;
      if (!code) continue;
      triedCode = true;
      const attempt = await executeSlidingWindowRateLimit(`wa:link-try:${senderId}`, LINK_ATTEMPT_LIMIT, LINK_ATTEMPT_WINDOW_MS);
      if (!attempt.allowed) {
        if (await stateClaim(`wa:link-lock-msg:${senderId}`, 900)) {
          tell(row.sender ?? row.bsuid ?? "", "حاولت بكود ربط كتير. استنى ربع ساعة وجرّب بكود جديد من التطبيق.");
        }
        return { outcome: "ignored", owner: null, sends };
      }
      const targetOwner = await takeLinkCode(code);
      if (targetOwner) {
        const currentOwner =
          owner ?? ((await ownerOfSender({ bsuid: row.bsuid ?? undefined, phone: row.sender ?? undefined })) as Owner | null);
        const to = row.sender ?? row.bsuid ?? "";
        if (currentOwner && (currentOwner.userId !== targetOwner.userId || currentOwner.userType !== targetOwner.userType)) {
          const token = randomBytes(9).toString("base64url");
          await stateSet(
            `wa:link-move:${token}`,
            LINK_MOVE_TTL_SECONDS,
            JSON.stringify({ targetOwner, bsuid: row.bsuid, sender: row.sender } satisfies PendingLinkMove),
          );
          const [currentLanguage, targetLabel] = await Promise.all([
            savedAppLanguage(currentOwner.userId, currentOwner.userType),
            accountLabel(targetOwner),
          ]);
          const prompt =
            currentLanguage === "en"
              ? `This WhatsApp is currently linked to another account. Do you want to switch it to "${targetLabel}"?`
              : `الواتساب ده مربوط بحساب تاني دلوقتي. عايز تنقله لحساب «${targetLabel}»؟`;
          tell(to, prompt, [
            { id: `${LINK_MOVE_CONFIRM}${token}`, title: translateText("أيوه، انقله", currentLanguage) },
            { id: `${LINK_MOVE_CANCEL}${token}`, title: translateText("لأ، خليه زي ما هو", currentLanguage) },
          ]);
          return { outcome: "done", owner: currentOwner, sends };
        }
        await applyLink(targetOwner, row);
        const welcome = await linkWelcome(targetOwner);
        tell(to, welcome.text, welcome.buttons);
        return { outcome: "done", owner: targetOwner, sends };
      }
    }
    if (triedCode) {
      const to = last.sender ?? last.bsuid;
      if (to) {
        tell(to, "الكود ده غلط أو خلصت صلاحيته. افتح «المزيد» ← «المساعد على واتساب» في التطبيق واطلع كود جديد.");
      }
      return { outcome: "ignored", owner: null, sends };
    }
  }

  if (!owner) {
    const to = last.sender ?? last.bsuid;
    // Someone with no account here: one pointer to the app now and then, nothing else.
    const days = Math.max(1, Number.parseInt(settings.whatsapp_unlinked_reply_days || "7", 10) || 7);
    const unlinkedKey = last.bsuid ?? to;
    if (to && unlinkedKey && (await stateClaim(`wa:unlinked:${unlinkedKey}`, days * 86_400))) {
      tell(
        to,
        "أهلاً بيك! ده رقم SmartSpend. عشان نقدر نساعدك هنا، نزّل تطبيق SmartSpend واعمل حسابك، وبعدين من «المزيد» اربط الواتساب.",
      );
    }
    return { outcome: "ignored", owner: null, sends };
  }

  const contact = await contactOf(owner);
  const to = contact?.waNumber ?? last.sender ?? contact?.bsuid ?? last.bsuid;
  if (!to) return { outcome: "ignored", owner, sends };
  const account = await unifiedUser({ callId: "whatsapp", userId: owner.userId, userType: owner.userType, plan: "free", role: "user" }).catch((error: unknown) => {
    if (error instanceof Error && error.message === "voice_user_missing") return null;
    throw error;
  });
  if (!account) return { outcome: "ignored", owner, sends };
  const user: ChatUser = { id: owner.userId, type: owner.userType, plan: account.plan || "free", role: account.role || "user" };
  // WhatsApp names no language, so what we write ourselves follows the person's app (decision 0088).
  const language = await savedAppLanguage(owner.userId, owner.userType);
  const worded = (text: string) => translateText(text, language);

  if (!isPlanFeatureEnabled(settings, user.plan, "whatsapp_chat")) {
    if (await stateClaim(`wa:noplan:${owner.userType}:${owner.userId}`, 7 * 86_400)) {
      tell(to, worded("المساعد على الواتساب مش في باقتك الحالية. تقدر تكلمني من «مركز AI» في التطبيق."));
    }
    return { outcome: "ignored", owner, sends };
  }

  const conversationId = await conversationFor(user, contact);

  // Buttons and reactions first, each on its own and with no model; a tapped question goes on as the person's words.
  const content: Row[] = [];
  for (const row of rows) {
    if (row.kind === "reaction" || row.kind === "other") continue;
    const question = row.kind === "button" ? wordsOfButton(row.payload) : null;
    if (question) {
      await db.update(whatsappInbound).set({ kind: "text" }).where(eq(whatsappInbound.id, row.id));
      content.push({ ...row, kind: "text", body: question });
      continue;
    }
    if (row.kind === "button" && row.payload) {
      tell(to, await pressButton(user, conversationId, row.payload, worded, lastTry));
      continue;
    }
    if (row.kind === "text" && row.body && UNLINK_WORDS.has(row.body.trim())) {
      await unlinkWhatsApp(owner);
      tell(to, worded("تمام، الواتساب ده اتفك من حسابك. تقدر تربطه تاني من التطبيق في أي وقت."));
      return { outcome: "done", owner: null, sends };
    }
    if (row.kind === "text" && row.body && CANCEL_WORDS.has(plainWords(row.body))) {
      const draftId = await waitingDraft(user, conversationId);
      if (draftId) {
        tell(to, await pressButton(user, conversationId, `draft:cancel:${conversationId}:${draftId}`, worded, lastTry));
        continue;
      }
    }
    content.push(row);
  }
  if (!content.length) return { outcome: "done", owner, sends };

  // Someone in danger is answered over any cap: the reply is fixed words, not a model's.
  const urgent = content.some((row) => row.kind === "text" && row.body !== null && distressIn(row.body) !== null);
  // Nothing is read, transcribed or answered by a model before the person's yes, which only the app takes. Said
  // again to whoever goes on writing, so nobody takes silence for "recorded".
  if (!urgent && !(await hasAiConsent(user))) {
    if (await stateClaim(`wa:noconsent:${owner.userType}:${owner.userId}`, 600)) {
      tell(to, worded("الرسالة دي ماتسجلتش. عشان أقدر أقرا رسايلك، افتح التطبيق ووافق من «الإعدادات» ثم «البيانات والخصوصية». بعدها ابعتلي تاني كل اللي بعته هنا قبل الموافقة."));
    }
    return { outcome: "ignored", owner, sends };
  }

  const todayKey = businessDateKey(new Date());
  // The platform's ceilings stop the assistant for everyone, for hours or weeks: each person who writes is told their
  // message was not recorded, once a day, so the messages billed past a ceiling stay at one a person a day.
  const stopped = async (): Promise<Handled> => {
    if (await stateClaim(`wa:stopped:${owner.userType}:${owner.userId}:${todayKey}`, 86_400)) {
      tell(to, worded("رسالتك دي ماتسجلتش. المساعد على الواتساب واقف مؤقتًا، فسجّل مصاريفك من تطبيق SmartSpend لحد ما يرجع."));
    }
    return { outcome: "ignored", owner, sends };
  };
  const globalCap = urgent ? 0 : Math.max(0, Number.parseInt(settings.whatsapp_global_daily_cap || "0", 10) || 0);
  if (globalCap > 0 && (await messagesTodayGlobal()) >= globalCap) {
    log.warn({ event: "whatsapp.global_cap_reached", globalCap }, "WhatsApp global daily reply cap reached");
    return stopped();
  }
  if (!urgent && (await ceilingReached(settings))) {
    log.warn({ event: "whatsapp.month_ceiling_reached" }, "WhatsApp's monthly ceiling of billed messages is reached");
    return stopped();
  }

  const daily = planNumber(settings, user.plan, "whatsapp_daily_messages");
  if (!urgent && daily > 0 && (await messagesToday(owner)) > daily) {
    if (await stateClaim(`wa:daily:${owner.userType}:${owner.userId}:${todayKey}`, 86_400)) {
      tell(to, worded(`وصلت حد رسايل الواتساب النهارده (${daily}). نكمل بكره، أو كلمني من «مركز AI» في التطبيق.`));
    }
    return { outcome: "done", owner, sends };
  }

  const lastContent = content[content.length - 1];
  const started = Date.now();
  // Pure receipt photo batches acknowledge with ✅ (never show typing before ✅); text/voice questions show typing.
  const imageOnly = content.every((row) => row.kind === "image");
  await markRead(config, lastContent.metaMessageId, !imageOnly).catch(() => undefined);
  const typing = imageOnly
    ? null
    : setInterval(() => void markRead(config, lastContent.metaMessageId, true).catch(() => undefined), 20_000);
  let turn: ChatTurnResponse | null = null;
  let notes: string[] = [];
  let photoReceipts: AgentBlock[] = [];
  try {
    const { words, receipts, refusals, spoken } = await wordsOf(content, lastTry, owner, user.plan, settings, config);
    photoReceipts = receipts;
    notes = refusals;
    if (words.length) {
      turn = await runChatTurn({
        user,
        channel: "whatsapp",
        message: words.join("\n"),
        language,
        ...(spoken ? { spoken: true } : {}),
        conversationId,
        clientTurnId: `wa_${lastContent.metaMessageId.replace(/[^A-Za-z0-9_-]/g, "").slice(-60)}`,
        signal: AbortSignal.timeout(100_000),
        sink: () => undefined,
      });
    }
  } catch (error) {
    // «لسه بجاوب» is no answer: the turn before it, or this same one, is still running or stopped a moment ago. That,
    // and any failure of our own (or a busy database), has the batch tried again; a plan's limit is the answer.
    const refused = error instanceof TRPCError && !["CONFLICT", "INTERNAL_SERVER_ERROR", "SERVICE_UNAVAILABLE"].includes(error.code);
    if (!refused && !lastTry) throw error;
    notes.push(refused ? error.message : NOT_HANDLED);
  } finally {
    if (typing) clearInterval(typing);
  }

  const blocks: AgentBlock[] = [...photoReceipts, ...(turn?.payload.blocks ?? [])];
  const receiptBlocks = blocks.filter((block) => block.kind === "receipt");
  const savedBlocks = receiptBlocks.filter((block) => block.kind === "receipt" && !block.deleted);
  const pending = blocks.filter((block): block is Extract<AgentBlock, { kind: "draft" }> => block.kind === "draft" && block.status === "pending").pop();
  const onlyRecorded = savedBlocks.length > 0 && !pending && !notes.length && (!turn || (!turn.interrupted && turn.toolsUsed.every((tool) => tool === "record_draft")));
  const mode = settings.whatsapp_ack_mode || "reaction";
  const pushes = onlyRecorded ? await hasPush(owner) : false;

  if (onlyRecorded && mode !== "text" && pushes) {
    // Recorded: ✅ on the person's message, the details and the undo in a push.
    sends.push({ type: "reaction", to, messageId: lastContent.metaMessageId, emoji: "✅" }, { type: "push", conversationId, body: receiptLine(savedBlocks) });
    if (mode === "both" && turn) tell(to, turn.response);
    return { outcome: "done", owner, sends };
  }

  const text = [turn?.response, ...notes.map(worded)].filter(Boolean).join("\n");
  const answer = text || worded(savedBlocks.length ? "اتسجل ✅" : "مفهمتش الرسالة دي. اكتبلي اللي صرفته أو سؤالك.");
  // The reply appears after the time it takes to type it (zero artificial wait for pure recordings).
  const waitMs = onlyRecorded ? 0 : typingTime(settings, answer) - (Date.now() - started);
  const entriesOf = (deleted: boolean) =>
    receiptBlocks.flatMap((block) => (block.kind === "receipt" && Boolean(block.deleted) === deleted ? block.expenseIds : [])).slice(0, 20).join(",");
  const recorded = entriesOf(false);
  const deleted = entriesOf(true);
  const buttons = pending
    ? [
        { id: `draft:confirm:${conversationId}:${pending.draftId}`, title: worded("أكّد") },
        { id: `draft:cancel:${conversationId}:${pending.draftId}`, title: worded("الغي") },
      ]
    : (recorded || deleted) && turn
      ? [
          ...(recorded ? [{ id: `undo:${conversationId}:${recorded}`, title: worded("تراجع") }] : []),
          ...(deleted ? [{ id: `restore:${conversationId}:${deleted}`, title: worded("رجّع اللي اتمسح") }] : []),
        ]
      : await nextButtons(owner, suggestedIn(blocks), language);
  tell(to, answer, buttons);
  return { outcome: "done", owner, sends, waitMs };
}

async function nextButtons(owner: Owner, questions: string[], language: AppLanguage): Promise<ReplyButton[]> {
  return questions.length ? questionButtons(questions, await loadStarterContext(owner), language) : [];
}

/** A reply button: confirm or cancel a draft, undo a recording or bring back what was deleted, with no model. Pressed again, it answers the same. */
async function pressButton(user: ChatUser, conversationId: number, payload: string, worded: (text: string) => string, lastTry: boolean): Promise<string> {
  const parts = payload.split(":");
  try {
    if (parts[0] === "draft" && (parts[1] === "confirm" || parts[1] === "cancel") && Number(parts[2]) === conversationId) {
      const result = await actOnDraft(user, { conversationId, draftId: parts[3], action: parts[1], channel: "whatsapp" });
      return worded(result.ok ? (parts[1] === "confirm" ? "تمام، اتعملت ✅" : "اتلغت.") : result.message);
    }
    if ((parts[0] === "undo" || parts[0] === "restore") && Number(parts[1]) === conversationId) {
      const ids = parts[2].split(",").map(Number).filter((id) => Number.isInteger(id) && id > 0);
      const result = await undoReceipt(user, { conversationId, expenseIds: ids, deleted: parts[0] === "restore" });
      return worded(result.message);
    }
  } catch (error) {
    const refused = error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR";
    if (!refused && !lastTry) throw error;
    return worded(refused && error.message.length < 200 ? error.message : NOT_HANDLED);
  }
  return worded("الزرار ده مابقاش شغال.");
}
