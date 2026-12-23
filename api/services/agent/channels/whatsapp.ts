/**
 * The assistant on WhatsApp (decision 0078): the same agent as the app's chat, reached from the business number.
 *
 * A webhook is answered at once: each message a person sends is kept in `whatsapp_inbound` (one row per Meta id, so a
 * webhook sent twice is one message), then this process drains that person's messages after a short pause
 * (`whatsapp_debounce_ms`), so three quick messages get one reply. A sweep every minute drains what a restart left.
 * One person's messages are handled one batch at a time, in order, on any replica.
 *
 * What a batch does, cheapest first: a link code links the WhatsApp to the account that showed it; a button runs what
 * it says (confirm, cancel, undo) with no model, or sends the question it suggests; a voice note becomes words through
 * the app's speech procedure; a
 * receipt photo goes through the app's receipt reader; words go to the agent on the account's WhatsApp conversation.
 * A recording is acknowledged with ✅ on the person's message and the details in a push notification
 * (`whatsapp_ack_mode`); anything else is one reply, with up to three next questions as buttons. Our own words are in
 * the language of the person's app. Every message we send is recorded with what Meta billed for it.
 */
import { TRPCError } from "@trpc/server";
import { and, asc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { isPlanFeatureEnabled, planNumber } from "../../../../contracts/plan-features";
import { whatsappContacts, whatsappInbound, whatsappMessages } from "../../../../db/schema";
import { businessDateKey, businessDayRange } from "../../../lib/app-time";
import { savedAppLanguage } from "../../../lib/app-language-choice";
import { createLogger } from "../../../lib/log";
import { translateText } from "../../../lib/messages/translate";
import { executeSlidingWindowRateLimit, stateClaim, stateDel, stateSet, stateTake } from "../../../lib/redis-client";
import { getSystemSettings } from "../../../lib/settings-cache";
import {
  downloadMedia,
  markRead,
  sendButtons,
  sendReaction,
  sendText,
  whatsAppConfig,
  type WhatsAppCloudConfig,
} from "../../../lib/whatsapp/client";
import { ownerOfSender } from "../../../lib/whatsapp/outbox";
import { isOptOut, type WebhookEvent } from "../../../lib/whatsapp/webhook";
import { sendPushToUser } from "../../../notification-engine";
import { db } from "../../../queries/connection";
import { unifiedUser } from "../../voice/app-calls";
import { agentCaller } from "../app";
import type { AgentBlock } from "../../../../contracts/agent-blocks";
import type { AppLanguage } from "../../../../contracts/app-language";
import { loadStarterContext } from "../starters/context";
import { pickStarters } from "../starters/pick";
import { questionButtons, suggestedIn, wordsOfButton, type ReplyButton } from "./whatsapp-buttons";
import { actOnDraft, openConversation, runChatTurn, undoReceipt, type ChatTurnResponse, type ChatUser } from "./chat";

const log = createLogger("agent-whatsapp");

type Row = typeof whatsappInbound.$inferSelect;
type Owner = { userId: number; userType: "oauth" | "local" };

const LINK_CODE = /(?:^|\s|:)([A-HJ-NP-Z2-9]{6})(?:\s|$)/;
const LINK_TTL_SECONDS = 600;
const UNLINK_WORDS = new Set(["الغاء الربط", "إلغاء الربط", "فك الربط", "unlink"]);

function senderKey(owner: Owner | null, row: { bsuid: string | null; sender: string | null }): string {
  return owner ? `u:${owner.userType}:${owner.userId}` : `s:${row.bsuid ?? row.sender ?? "unknown"}`;
}

// ─── Accepting messages ────────────────────────────────────────────────────────────────────────────────────────────

/** Keeps the messages of one signed webhook and starts handling them; a stop word alone is the outbox's to answer. */
export async function acceptWhatsAppMessages(events: WebhookEvent[]): Promise<void> {
  const settings = await getSystemSettings();
  if (settings.whatsapp_agent_enabled === "false") return;
  const kicks = new Set<string>();
  for (const event of events) {
    if (event.kind !== "inbound") continue;
    if (event.messageType === "text" && isOptOut(event.text)) continue;
    try {
      const owner = (await ownerOfSender(event)) as Owner | null;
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
      log.error({ err: error, event: "whatsapp.inbound_keep_failed" }, "A WhatsApp message could not be kept");
    }
  }
  const pause = Math.min(Math.max(Number.parseInt(settings.whatsapp_debounce_ms || "1500", 10) || 1500, 0), 10_000);
  for (const key of kicks) kick(key, pause);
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

/** One person's waiting messages, one batch at a time across replicas. */
export async function drain(key: string): Promise<void> {
  const lock = `wa:drain:${key}`;
  if (!(await stateClaim(lock, 180))) return;
  try {
    const rows = await db
      .select()
      .from(whatsappInbound)
      .where(and(keyScope(key), eq(whatsappInbound.status, "pending")))
      .orderBy(asc(whatsappInbound.receivedAt), asc(whatsappInbound.id))
      .limit(20);
    if (!rows.length) return;
    const ids = rows.map((row) => row.id);
    await db
      .update(whatsappInbound)
      .set({ status: "processing", attempts: sql`attempts + 1` })
      .where(inArray(whatsappInbound.id, ids));
    try {
      const outcome = await handleBatch(rows);
      await db
        .update(whatsappInbound)
        .set({ status: outcome, body: null, sender: null, payload: null, processedAt: new Date() })
        .where(inArray(whatsappInbound.id, ids));
    } catch (error) {
      log.warn({ err: error, event: "whatsapp.batch_failed", count: rows.length }, "A WhatsApp batch failed");
      // Tried three times: given up, its words cleared; before that, it waits for the sweep.
      await db
        .update(whatsappInbound)
        .set({ status: sql`IF(attempts >= 3, 'failed', 'pending')`, body: sql`IF(attempts >= 3, NULL, body)`, payload: sql`IF(attempts >= 3, NULL, payload)` })
        .where(inArray(whatsappInbound.id, ids));
    }
  } finally {
    await stateDel(lock);
  }
  // Messages that arrived while this batch ran.
  const [more] = await db
    .select({ id: whatsappInbound.id })
    .from(whatsappInbound)
    .where(and(keyScope(key), eq(whatsappInbound.status, "pending")))
    .limit(1);
  if (more) kick(key, 200);
}

/** The minute job: what a restart left waiting, and batches stuck in processing for five minutes. */
export async function sweepWhatsAppInbound(now = new Date()): Promise<number> {
  await db
    .update(whatsappInbound)
    .set({ status: "pending" })
    .where(and(eq(whatsappInbound.status, "processing"), lt(whatsappInbound.receivedAt, new Date(now.getTime() - 5 * 60_000))));
  const rows = await db
    .select({ userId: whatsappInbound.userId, userType: whatsappInbound.userType, bsuid: whatsappInbound.bsuid, sender: whatsappInbound.sender })
    .from(whatsappInbound)
    .where(and(eq(whatsappInbound.status, "pending"), lt(whatsappInbound.receivedAt, new Date(now.getTime() - 20_000))))
    .limit(200);
  const keys = new Set(
    rows.map((row) =>
      senderKey(row.userId && row.userType ? { userId: row.userId, userType: row.userType as Owner["userType"] } : null, row),
    ),
  );
  for (const key of keys) await drain(key);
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

/** A code the app shows and the person sends from WhatsApp: whoever sends it links that WhatsApp to the account. */
export async function createLinkCode(owner: Owner): Promise<{ code: string; expiresInSeconds: number }> {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  const code = [...bytes].map((byte) => alphabet[byte % alphabet.length]).join("");
  await stateSet(`wa:link:${code}`, LINK_TTL_SECONDS, JSON.stringify(owner));
  return { code, expiresInSeconds: LINK_TTL_SECONDS };
}

async function linkWith(code: string, row: Row): Promise<Owner | null> {
  const stored = await stateTake(`wa:link:${code}`);
  if (!stored) return null;
  const owner = JSON.parse(stored) as Owner;
  const now = new Date();
  // A WhatsApp belongs to one account: linking it here unlinks it from any other.
  if (row.bsuid) await db.update(whatsappContacts).set({ bsuid: null }).where(eq(whatsappContacts.bsuid, row.bsuid));
  if (row.sender) await db.update(whatsappContacts).set({ waNumber: null }).where(eq(whatsappContacts.waNumber, row.sender));
  await db
    .insert(whatsappContacts)
    .values({ userId: owner.userId, userType: owner.userType, bsuid: row.bsuid, waNumber: row.sender, linkedAt: now, lastInboundAt: row.receivedAt })
    .onDuplicateKeyUpdate({ set: { bsuid: row.bsuid, waNumber: row.sender, linkedAt: now, lastInboundAt: row.receivedAt, updatedAt: now } });
  await db.update(whatsappInbound).set({ userId: owner.userId, userType: owner.userType }).where(eq(whatsappInbound.id, row.id));
  return owner;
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

/** The bytes of an OGG voice note give its length: the last page's granule position over Opus's 48 kHz. */
export function oggDurationSeconds(bytes: Uint8Array): number {
  for (let i = bytes.length - 27; i >= 0; i -= 1) {
    if (bytes[i] === 0x4f && bytes[i + 1] === 0x67 && bytes[i + 2] === 0x67 && bytes[i + 3] === 0x53) {
      let granule = 0;
      for (let b = 7; b >= 0; b -= 1) granule = granule * 256 + bytes[i + 6 + b];
      return granule > 0 ? Math.ceil(granule / 48_000) : 0;
    }
  }
  return 0;
}

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

function base64Data(mimeType: string, bytes: Uint8Array): string {
  return `data:${mimeType.split(";")[0]};base64,${toBase64(bytes)}`;
}

/**
 * The words of the batch, from texts, voice notes and receipt photos, in the order they came. A photo the reader
 * saved on its own comes back as a receipt instead of words.
 */
async function wordsOf(
  rows: Row[],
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
        const caller = await agentCaller(identity);
        const heard = (await caller.ai.speechToText({
          audioBase64: base64Data(media.mimeType, media.bytes),
          mimeType: media.mimeType,
          durationSeconds: Math.max(1, oggDurationSeconds(media.bytes)),
        })) as { text?: string };
        if (heard.text?.trim()) {
          words.push(heard.text.trim());
          spoken = true;
        }
        else refusals.push("مسمعتش كلام واضح في الفويس. ابعته تاني أو اكتبه.");
      } catch (error) {
        refusals.push(error instanceof Error && /رصيد|limit|حد/.test(error.message) ? error.message : "مقدرتش أسمع الفويس دلوقتي. اكتبه ولا ابعته تاني.");
      }
    } else if (row.kind === "image" && row.mediaId) {
      if (!isPlanFeatureEnabled(settings, plan, "receipts")) {
        refusals.push("قراءة صور الإيصالات مش في باقتك. اكتبلي المبلغ وكان في إيه.");
        continue;
      }
      try {
        const media = await downloadMedia(config, row.mediaId);
        const caller = await agentCaller(identity);
        const read = await caller.image.parseReceipt({ imageBase64: base64Data(media.mimeType, media.bytes), mimeType: media.mimeType.split(";")[0], saveExpense: true });
        if (read.saved && read.expenseId) {
          receipts.push({
            kind: "receipt",
            title: "اتسجل من الإيصال",
            items: [{ label: read.merchant || read.description || read.category, amount: read.amount, category: read.category }],
            expenseIds: [read.expenseId],
          });
        } else {
          // Mixed or flagged receipts go to the assistant as a structured summary so it drafts and asks.
          const v2 = read.receiptV2;
          const groupSummary =
            v2 && v2.categoryGroups.length >= 2
              ? ` (مقسمة: ${v2.categoryGroups.map((g) => `${g.purposeLabels.categoryAr} ${g.allocatedAmount}`).join(" + ")})`
              : "";
          words.push(
            `صورة إيصال: ${read.merchant ? `${read.merchant}، ` : ""}${read.description ?? ""} بـ ${read.amount} جنيه${groupSummary}${row.body ? ` (${row.body})` : ""}`,
          );
        }
      } catch (error) {
        refusals.push(error instanceof Error && error.message.length < 160 ? error.message : "مقدرتش أقرا الصورة دي. جرّب صورة أوضح أو اكتب المبلغ.");
      }
    }
  }
  return { words, receipts, refusals, spoken };
}

async function pushReceipt(owner: Owner, conversationId: number, blocks: AgentBlock[]): Promise<void> {
  const items = blocks.flatMap((block) => (block.kind === "receipt" ? block.items : []));
  if (!items.length) return;
  const body = items.map((item) => `${item.amount.toLocaleString("en-US")} جنيه ${item.label}`).join("، ");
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

/** One person's batch of messages. Returns what the rows become: done, or ignored when nothing could be done. */
async function handleBatch(rows: Row[]): Promise<"done" | "ignored"> {
  const config = whatsAppConfig();
  if (!config) return "ignored";
  const settings = await getSystemSettings();
  const last = rows[rows.length - 1];
  const first = rows[0];
  let owner: Owner | null = first.userId && first.userType ? { userId: first.userId, userType: first.userType as Owner["userType"] } : null;

  // A link code, sent from WhatsApp, links it to the account that showed it.
  if (!owner) {
    const senderId = last.bsuid ?? last.sender ?? "unknown";
    let triedCode = false;
    for (const row of rows) {
      const code = row.kind === "text" ? row.body?.toUpperCase().match(LINK_CODE)?.[1] : undefined;
      if (!code) continue;
      triedCode = true;
      const attempt = await executeSlidingWindowRateLimit(`wa:link-try:${senderId}`, LINK_ATTEMPT_LIMIT, LINK_ATTEMPT_WINDOW_MS);
      if (!attempt.allowed) {
        if (await stateClaim(`wa:link-lock-msg:${senderId}`, 900)) {
          await reply(config, null, row.sender ?? row.bsuid ?? "", "حاولت بكود ربط كتير. استنى ربع ساعة وجرّب بكود جديد من التطبيق.");
        }
        return "ignored";
      }
      owner = await linkWith(code, row);
      if (owner) {
        const language = await savedAppLanguage(owner.userId, owner.userType);
        const opening = await loadStarterContext(owner);
        const questions = pickStarters(opening, language, { usedToday: [] }).map((starter) => starter.prompt);
        await reply(config, owner, row.sender ?? row.bsuid ?? "", translateText(WELCOME, language), questionButtons(questions, opening, language));
        return "done";
      }
    }
    const to = last.sender ?? last.bsuid;
    if (triedCode && to) {
      await reply(config, null, to, "الكود ده غلط أو خلصت صلاحيته. افتح «المزيد» ← «المساعد على واتساب» في التطبيق واطلع كود جديد.");
      return "ignored";
    }
    // Someone with no account here: one pointer to the app now and then, nothing else.
    const days = Math.max(1, Number.parseInt(settings.whatsapp_unlinked_reply_days || "7", 10) || 7);
    if (to && (await stateClaim(`wa:unlinked:${to}`, days * 86_400))) {
      await reply(
        config,
        null,
        to,
        "أهلاً بيك! ده رقم SmartSpend. عشان نقدر نساعدك هنا، نزّل تطبيق SmartSpend واعمل حسابك، وبعدين من «المزيد» اربط الواتساب.",
      );
    }
    return "ignored";
  }

  const contact = await contactOf(owner);
  const to = contact?.waNumber ?? last.sender ?? contact?.bsuid ?? last.bsuid;
  if (!to) return "ignored";
  const account = await unifiedUser({ callId: "whatsapp", userId: owner.userId, userType: owner.userType, plan: "free", role: "user" }).catch(() => null);
  if (!account) return "ignored";
  const user: ChatUser = { id: owner.userId, type: owner.userType, plan: account.plan || "free", role: account.role || "user" };
  // WhatsApp names no language, so what we write ourselves follows the person's app (decision 0088).
  const language = await savedAppLanguage(owner.userId, owner.userType);
  const say = (text: string) => translateText(text, language);

  if (!isPlanFeatureEnabled(settings, user.plan, "whatsapp_chat")) {
    if (await stateClaim(`wa:noplan:${owner.userType}:${owner.userId}`, 7 * 86_400)) {
      await reply(config, owner, to, say("المساعد على الواتساب مش في باقتك الحالية. تقدر تكلمني من «مركز AI» في التطبيق."));
    }
    return "ignored";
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
      await handleButton(config, owner, user, to, conversationId, row.payload, say);
      continue;
    }
    if (row.kind === "text" && row.body && UNLINK_WORDS.has(row.body.trim())) {
      await unlinkWhatsApp(owner);
      await reply(config, null, to, say("تمام، الواتساب ده اتفك من حسابك. تقدر تربطه تاني من التطبيق في أي وقت."));
      return "done";
    }
    content.push(row);
  }
  if (!content.length) return "done";

  const todayKey = businessDateKey(new Date());
  const globalCap = Math.max(0, Number.parseInt(settings.whatsapp_global_daily_cap || "0", 10) || 0);
  if (globalCap > 0 && (await messagesTodayGlobal()) >= globalCap) {
    log.warn({ event: "whatsapp.global_cap_reached", globalCap }, "WhatsApp global daily reply cap reached");
    return "done";
  }

  const daily = planNumber(settings, user.plan, "whatsapp_daily_messages");
  if (daily > 0 && (await messagesToday(owner)) > daily) {
    if (await stateClaim(`wa:daily:${owner.userType}:${owner.userId}:${todayKey}`, 86_400)) {
      await reply(config, owner, to, say(`وصلت حد رسايل الواتساب النهارده (${daily}). نكمل بكره، أو كلمني من «مركز AI» في التطبيق.`));
    }
    return "done";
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
    const { words, receipts, refusals, spoken } = await wordsOf(content, owner, user.plan, settings, config);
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
    // Only a refusal the server worded: a database or provider error carries a `code` and an English message.
    notes.push(error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR" ? error.message : "حصلت مشكلة وأنا بجهز الرد. ابعتلي تاني كمان شوية.");
  } finally {
    if (typing) clearInterval(typing);
  }

  const blocks: AgentBlock[] = [...photoReceipts, ...(turn?.payload.blocks ?? [])];
  const receiptBlocks = blocks.filter((block) => block.kind === "receipt");
  const pending = blocks.filter((block): block is Extract<AgentBlock, { kind: "draft" }> => block.kind === "draft" && block.status === "pending").pop();
  const onlyRecorded = receiptBlocks.length > 0 && !pending && !notes.length && (!turn || turn.toolsUsed.every((tool) => tool === "record_draft"));
  const mode = settings.whatsapp_ack_mode || "reaction";
  const pushes = onlyRecorded ? await hasPush(owner) : false;

  if (onlyRecorded && mode !== "text" && pushes) {
    // Recorded: ✅ on the person's message, the details and the undo in a push.
    const { messageId } = await sendReaction(config, to, lastContent.metaMessageId, "✅");
    await recordSent(owner, to, "reaction", messageId);
    await pushReceipt(owner, conversationId, receiptBlocks);
    if (mode === "both" && turn) await reply(config, owner, to, turn.response);
    return "done";
  }

  const text = [turn?.response, ...notes.map(say)].filter(Boolean).join("\n");
  const answer = text || say(receiptBlocks.length ? "اتسجل ✅" : "مفهمتش الرسالة دي. اكتبلي اللي صرفته أو سؤالك.");
  // The reply appears after the time it takes to type it (zero artificial wait for pure recordings).
  const wait = onlyRecorded ? 0 : typingTime(settings, answer) - (Date.now() - started);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  const undoIds = receiptBlocks.flatMap((block) => (block.kind === "receipt" ? block.expenseIds : [])).slice(0, 20);
  const buttons = pending
    ? [
        { id: `draft:confirm:${conversationId}:${pending.draftId}`, title: say("أكّد") },
        { id: `draft:cancel:${conversationId}:${pending.draftId}`, title: say("الغي") },
      ]
    : undoIds.length && turn
      ? [{ id: `undo:${conversationId}:${undoIds.join(",")}`, title: say("تراجع") }]
      : await nextButtons(owner, suggestedIn(blocks), language);
  await reply(config, owner, to, answer, buttons);
  return "done";
}

async function nextButtons(owner: Owner, questions: string[], language: AppLanguage): Promise<ReplyButton[]> {
  return questions.length ? questionButtons(questions, await loadStarterContext(owner), language) : [];
}

/** A reply button: confirm or cancel a draft, or undo a receipt, with no model. */
async function handleButton(
  config: WhatsAppCloudConfig,
  owner: Owner,
  user: ChatUser,
  to: string,
  conversationId: number,
  payload: string,
  say: (text: string) => string,
): Promise<void> {
  const parts = payload.split(":");
  try {
    if (parts[0] === "draft" && (parts[1] === "confirm" || parts[1] === "cancel") && Number(parts[2]) === conversationId) {
      const result = await actOnDraft(user, { conversationId, draftId: parts[3], action: parts[1], channel: "whatsapp" });
      await reply(config, owner, to, say(result.ok ? (parts[1] === "confirm" ? "تمام، اتعملت ✅" : "اتلغت.") : result.message));
      return;
    }
    if (parts[0] === "undo" && Number(parts[1]) === conversationId) {
      const ids = parts[2].split(",").map(Number).filter((id) => Number.isInteger(id) && id > 0);
      const result = await undoReceipt(user, { conversationId, expenseIds: ids });
      await reply(config, owner, to, say(result.message));
      return;
    }
  } catch (error) {
    await reply(config, owner, to, say(error instanceof Error && error.message.length < 200 ? error.message : "الزرار ده مابقاش شغال."));
    return;
  }
  await reply(config, owner, to, say("الزرار ده مابقاش شغال."));
}
