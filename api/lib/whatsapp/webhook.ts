/**
 * What Meta sends to `/api/webhooks/whatsapp` (decision 0038). A GET subscribes the URL once, with our verify token;
 * every POST is signed with the app secret (`X-Hub-Signature-256`, HMAC-SHA256 of the raw body) and carries status
 * changes of messages we sent and messages people send us.
 *
 * People can hide their number behind a WhatsApp username (2026): an incoming message then names a business-scoped
 * user id and may have no phone number, so nothing here assumes one.
 */
import { foldArabic } from "../../../contracts/arabic-text";
import { createHmac, timingSafeEqual } from "node:crypto";

/** The `hub.challenge` to echo when Meta subscribes with our token, or null to refuse. */
export function subscriptionChallenge(
  query: { mode?: string; token?: string; challenge?: string },
  verifyToken: string | undefined,
): string | null {
  if (!verifyToken || query.mode !== "subscribe" || !query.challenge || !query.token) return null;
  return sameText(query.token, verifyToken) ? query.challenge : null;
}

/** Whether the body was signed with our app secret. Without a secret nothing is believed. */
export function hasValidSignature(rawBody: string, header: string | undefined, appSecret: string | undefined): boolean {
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  const expected = `sha256=${createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex")}`;
  return sameText(header, expected);
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export type DeliveryStatus = "sent" | "delivered" | "read" | "failed";

export type WebhookEvent =
  | {
      kind: "status";
      messageId: string;
      status: DeliveryStatus;
      at: Date;
      errorCode?: number;
      pricingCategory?: string;
      /** Whether Meta charged for the message (`pricing.billable`); absent when the webhook does not say. */
      billable?: boolean;
    }
  | {
      kind: "inbound";
      messageId: string;
      at: Date;
      /** International digits, when the person's number is visible to us. */
      phone?: string;
      /** Meta's business-scoped user id, when present. */
      bsuid?: string;
      /** Text of a text message or a button reply. Never logged; kept only until the assistant handled it. */
      text?: string;
      /** text, audio (a voice note), image, button (a reply button or list), reaction, other. */
      messageType: "text" | "audio" | "image" | "button" | "reaction" | "other";
      /** A voice note's or a photo's media id, to download it from Meta. */
      mediaId?: string;
      mediaMime?: string;
      /** Our message a reply button, a quoted reply or a reaction refers to. */
      contextId?: string;
      /** A reply button's own id (what it does). */
      payload?: string;
    };

const STATUSES = new Set<DeliveryStatus>(["sent", "delivered", "read", "failed"]);

function instant(seconds: unknown): Date {
  const value = Number(seconds);
  return Number.isFinite(value) && value > 0 ? new Date(value * 1000) : new Date();
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The events of one webhook body, in order. Unknown shapes are skipped, never thrown on. */
export function parseWebhook(body: unknown): WebhookEvent[] {
  const events: WebhookEvent[] = [];
  const entries = (body as { entry?: unknown[] })?.entry;
  if (!Array.isArray(entries)) return events;
  for (const entry of entries) {
    const changes = (entry as { changes?: unknown[] })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const value = (change as { field?: string; value?: Record<string, unknown> })?.value;
      if ((change as { field?: string })?.field !== "messages" || !value) continue;

      for (const raw of Array.isArray(value.statuses) ? value.statuses : []) {
        const status = raw as Record<string, unknown>;
        const messageId = str(status.id);
        const kind = str(status.status) as DeliveryStatus | undefined;
        if (!messageId || !kind || !STATUSES.has(kind)) continue;
        const errors = Array.isArray(status.errors) ? (status.errors as { code?: unknown }[]) : [];
        const errorCode = typeof errors[0]?.code === "number" ? errors[0].code : undefined;
        const pricing = status.pricing as { category?: unknown; billable?: unknown } | undefined;
        events.push({
          kind: "status",
          messageId,
          status: kind,
          at: instant(status.timestamp),
          ...(errorCode === undefined ? {} : { errorCode }),
          ...(str(pricing?.category) ? { pricingCategory: str(pricing?.category) } : {}),
          ...(typeof pricing?.billable === "boolean" ? { billable: pricing.billable } : {}),
        });
      }

      const contacts = Array.isArray(value.contacts) ? (value.contacts as Record<string, unknown>[]) : [];
      for (const raw of Array.isArray(value.messages) ? value.messages : []) {
        const message = raw as Record<string, unknown>;
        const messageId = str(message.id);
        if (!messageId) continue;
        const from = str(message.from);
        const bsuid = str(message.from_user_id) ?? str(message.user_id) ?? str(contacts[0]?.user_id);
        // `from` is the number unless the person hides it, in which case it may be absent or the user id itself.
        const phone = from && /^\d{8,15}$/.test(from) ? from : str(contacts[0]?.wa_id);
        const type = str(message.type);
        const interactive = message.interactive as
          | { button_reply?: { id?: unknown; title?: unknown }; list_reply?: { id?: unknown; title?: unknown } }
          | undefined;
        const reply = interactive?.button_reply ?? interactive?.list_reply;
        const media = (type === "audio" ? message.audio : type === "image" ? message.image : undefined) as
          | { id?: unknown; mime_type?: unknown; caption?: unknown }
          | undefined;
        const reaction = message.reaction as { message_id?: unknown; emoji?: unknown } | undefined;
        const text =
          str((message.text as { body?: unknown })?.body) ??
          str((message.button as { text?: unknown })?.text) ??
          str(reply?.title) ??
          str(media?.caption) ??
          (type === "reaction" ? str(reaction?.emoji) : undefined);
        const kind =
          type === "text"
            ? "text"
            : type === "audio"
              ? "audio"
              : type === "image"
                ? "image"
                : type === "interactive" || type === "button"
                  ? "button"
                  : type === "reaction"
                    ? "reaction"
                    : // Older webhooks without a type carried text only.
                      !type && text
                      ? "text"
                      : "other";
        const contextId = str((message.context as { id?: unknown } | undefined)?.id) ?? str(reaction?.message_id);
        const payload = str(reply?.id) ?? str((message.button as { payload?: unknown })?.payload);
        events.push({
          kind: "inbound",
          messageId,
          at: instant(message.timestamp),
          ...(phone ? { phone } : {}),
          ...(bsuid ? { bsuid } : {}),
          ...(text ? { text } : {}),
          messageType: kind as Extract<WebhookEvent, { kind: "inbound" }>["messageType"],
          ...(str(media?.id) ? { mediaId: str(media?.id), mediaMime: str(media?.mime_type) } : {}),
          ...(contextId ? { contextId } : {}),
          ...(payload ? { payload } : {}),
        });
      }
    }
  }
  return events;
}

/** What a message asks of the messages we send. */
export type ConsentAsk = "stop_offers" | "ask_stop_all" | "stop_all" | "keep";

/** The buttons under «stop everything?». */
export const STOP_ALL_PAYLOAD = "consent:stop_all";
export const KEEP_PAYLOAD = "consent:keep";

/** Hamza, ة and ى typed or not, spaces and a closing full stop make no difference. */
export function plainWords(text: string): string {
  return foldArabic(text).trim().replace(/[.!]+$/, "").replace(/\s+/g, " ").trim();
}

/**
 * Sentences that mean only «stop these messages», sent alone. A word of everyday speech («الغاء», «وقف») is not one of
 * them: it is for the assistant.
 */
const STOP_OFFERS = new Set([
  "stop", "unsubscribe", "الغاء الاشتراك", "ايقاف الرسايل", "ايقاف الرسائل", "وقف الرسايل", "وقف الرسائل",
  "ايقاف العروض", "وقف العروض",
].map(plainWords));
const STOP_ALL = new Set(["stop all", "ايقاف كل الرسايل", "ايقاف كل الرسائل", "وقف كل الرسايل", "وقف كل الرسائل"].map(plainWords));

export function consentAsk(event: { text?: string; payload?: string }): ConsentAsk | null {
  if (event.payload === STOP_ALL_PAYLOAD) return "stop_all";
  if (event.payload === KEEP_PAYLOAD) return "keep";
  // A button's words count like typed ones: a template's «STOP» button arrives with its words as the payload.
  if (!event.text) return null;
  const words = plainWords(event.text);
  if (STOP_OFFERS.has(words)) return "stop_offers";
  return STOP_ALL.has(words) ? "ask_stop_all" : null;
}
