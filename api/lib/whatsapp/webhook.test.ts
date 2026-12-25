import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hasValidSignature, consentAsk, parseWebhook, subscriptionChallenge } from "./webhook";

describe("subscribing the webhook", () => {
  it("echoes the challenge only for our verify token", () => {
    const query = { mode: "subscribe", token: "our-token", challenge: "1158201444" };
    expect(subscriptionChallenge(query, "our-token")).toBe("1158201444");
    expect(subscriptionChallenge({ ...query, token: "guess" }, "our-token")).toBeNull();
    expect(subscriptionChallenge({ ...query, mode: "unsubscribe" }, "our-token")).toBeNull();
    expect(subscriptionChallenge(query, undefined)).toBeNull();
  });
});

describe("the signature", () => {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
  const sign = (raw: string, secret: string) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;

  it("must be the app secret's HMAC of the raw body", () => {
    expect(hasValidSignature(body, sign(body, "app-secret"), "app-secret")).toBe(true);
    expect(hasValidSignature(body, sign(body, "other"), "app-secret")).toBe(false);
    expect(hasValidSignature(`${body} `, sign(body, "app-secret"), "app-secret")).toBe(false);
    expect(hasValidSignature(body, undefined, "app-secret")).toBe(false);
    expect(hasValidSignature(body, sign(body, "app-secret").replace("sha256=", "sha1="), "app-secret")).toBe(false);
  });

  it("is never accepted without a secret", () => {
    expect(hasValidSignature(body, sign(body, ""), undefined)).toBe(false);
  });
});

const wrap = (value: Record<string, unknown>) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "999", changes: [{ field: "messages", value: { messaging_product: "whatsapp", ...value } }] }],
});

describe("reading events", () => {
  it("reads statuses with their failure code and pricing category", () => {
    const events = parseWebhook(
      wrap({
        statuses: [
          { id: "wamid.A", status: "delivered", timestamp: "1761730000", pricing: { category: "authentication" } },
          { id: "wamid.B", status: "failed", timestamp: "1761730001", errors: [{ code: 131026, title: "Message undeliverable" }] },
          { id: "wamid.C", status: "deleted", timestamp: "1761730002" },
        ],
      }),
    );
    expect(events).toEqual([
      { kind: "status", messageId: "wamid.A", status: "delivered", at: new Date(1761730000 * 1000), pricingCategory: "authentication" },
      { kind: "status", messageId: "wamid.B", status: "failed", at: new Date(1761730001 * 1000), errorCode: 131026 },
    ]);
  });

  it("reads a message from a visible number", () => {
    const [event] = parseWebhook(
      wrap({
        contacts: [{ wa_id: "201012345678", profile: { name: "Mona" } }],
        messages: [{ id: "wamid.IN", from: "201012345678", timestamp: "1761730100", type: "text", text: { body: "إيقاف" } }],
      }),
    );
    expect(event).toEqual({
      kind: "inbound",
      messageType: "text",
      messageId: "wamid.IN",
      at: new Date(1761730100 * 1000),
      phone: "201012345678",
      text: "إيقاف",
    });
  });

  it("reads a message from someone who hides their number behind a username", () => {
    const [event] = parseWebhook(
      wrap({
        contacts: [{ user_id: "EG.13491208655302741918", profile: { name: "Mona" } }],
        messages: [{ id: "wamid.U", from_user_id: "EG.13491208655302741918", timestamp: "1761730200", type: "text", text: { body: "hi" } }],
      }),
    );
    expect(event).toMatchObject({ kind: "inbound", bsuid: "EG.13491208655302741918", text: "hi" });
    expect(event).not.toHaveProperty("phone");
  });

  it("skips what it does not understand instead of failing", () => {
    expect(parseWebhook(null)).toEqual([]);
    expect(parseWebhook({ entry: [{ changes: [{ field: "account_update", value: {} }] }] })).toEqual([]);
    expect(parseWebhook(wrap({ messages: [{ from: "201012345678" }] }))).toEqual([]);
  });
});

describe("stop words", () => {
  it("stops offers only on a sentence that means nothing else, and asks before stopping everything", () => {
    for (const text of [" STOP ", "Unsubscribe", "إلغاء الاشتراك", "الغاء الاشتراك.", "إيقاف الرسايل", "ايقاف العروض"]) {
      expect(consentAsk({ text }), text).toBe("stop_offers");
    }
    for (const text of ["إيقاف كل الرسايل", "stop all"]) expect(consentAsk({ text }), text).toBe("ask_stop_all");
    // Everyday words are for the assistant.
    for (const text of ["الغاء", "إلغاء", "وقف", "إيقاف", "ايقاف", "وقفت العربية", "stop sending me reports please", ""]) {
      expect(consentAsk({ text }), text).toBeNull();
    }
    expect(consentAsk({ text: "وقّف الكل", payload: "consent:stop_all" })).toBe("stop_all");
    expect(consentAsk({ text: "سيبها", payload: "consent:keep" })).toBe("keep");
    // A template's quick reply carries a payload of its own.
    expect(consentAsk({ text: "إلغاء الاشتراك", payload: "إلغاء الاشتراك" })).toBe("stop_offers");
    expect(consentAsk({ text: "STOP", payload: "promo-7" })).toBe("stop_offers");
    expect(consentAsk({ text: "الغي", payload: "draft:cancel:5:dr_1" })).toBeNull();
  });
});

describe("reading what people send besides text", () => {
  const body = (message: Record<string, unknown>) => ({
    entry: [{ changes: [{ field: "messages", value: { contacts: [{ wa_id: "201012345678" }], messages: [{ id: "wamid.X", timestamp: "1761730100", from: "201012345678", ...message }] } }] }],
  });

  it("reads a voice note and a photo by their media ids", () => {
    const [voice] = parseWebhook(body({ type: "audio", audio: { id: "m1", mime_type: "audio/ogg; codecs=opus" } }));
    expect(voice).toMatchObject({ kind: "inbound", messageType: "audio", mediaId: "m1", mediaMime: "audio/ogg; codecs=opus" });
    const [photo] = parseWebhook(body({ type: "image", image: { id: "m2", mime_type: "image/jpeg", caption: "إيصال كارفور" } }));
    expect(photo).toMatchObject({ messageType: "image", mediaId: "m2", text: "إيصال كارفور" });
  });

  it("reads a reply button's id and the message it answers", () => {
    const [button] = parseWebhook(
      body({ type: "interactive", context: { id: "wamid.OUR" }, interactive: { type: "button_reply", button_reply: { id: "undo:5:77", title: "تراجع" } } }),
    );
    expect(button).toMatchObject({ messageType: "button", payload: "undo:5:77", text: "تراجع", contextId: "wamid.OUR" });
  });

  it("reads a reaction with the message it is on", () => {
    const [reaction] = parseWebhook(body({ type: "reaction", reaction: { message_id: "wamid.OUR", emoji: "👍" } }));
    expect(reaction).toMatchObject({ messageType: "reaction", text: "👍", contextId: "wamid.OUR" });
  });

  it("reads whether Meta charged for a message", () => {
    const [status] = parseWebhook({
      entry: [{ changes: [{ field: "messages", value: { statuses: [{ id: "wamid.S", status: "sent", timestamp: "1761730100", pricing: { billable: false, category: "service" } }] } }] }],
    });
    expect(status).toMatchObject({ kind: "status", pricingCategory: "service", billable: false });
  });
});

