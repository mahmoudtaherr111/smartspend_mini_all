/**
 * WhatsApp linking safety against a migrated MySQL (npm run test:db):
 * 1. Linking welcomes with the linked account's name and a "Not me" ("مش أنا") button that unlinks at once.
 * 2. Sending another account's link code from an already-linked WhatsApp asks before moving it, and only moves on confirm.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, like } from "drizzle-orm";

const sent: Array<{ kind: string; to: string; text?: string; buttons?: Array<{ id: string; title: string }> }> = [];
let counter = 0;

vi.mock("../api/lib/whatsapp/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/lib/whatsapp/client")>();
  const next = () => ({ messageId: `wamid.LINK.${++counter}` });
  return {
    ...actual,
    whatsAppConfig: () => ({ accessToken: "t", phoneNumberId: "p", apiVersion: "v23.0", wabaId: "w", appSecret: "s", verifyToken: "v" }),
    sendText: vi.fn(async (_c: unknown, to: string, text: string) => (sent.push({ kind: "text", to, text }), next())),
    sendButtons: vi.fn(async (_c: unknown, to: string, text: string, buttons: Array<{ id: string; title: string }>) => (sent.push({ kind: "buttons", to, text, buttons }), next())),
    sendReaction: vi.fn(async () => next()),
    markRead: vi.fn(async () => undefined),
  };
});

vi.mock("../api/lib/settings-cache", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/lib/settings-cache")>();
  return {
    ...actual,
    getSystemSettings: vi.fn(async () => ({ ...(await actual.getSystemSettings()), whatsapp_debounce_ms: "0", whatsapp_typing_min_ms: "0", whatsapp_typing_max_ms: "0" })),
  };
});

import { db } from "../api/queries/connection";
import { stateDel } from "../api/lib/redis-client";
import { localUsers, whatsappContacts, whatsappInbound, whatsappMessages } from "../db/schema";
import { acceptWhatsAppMessages, createLinkCode, drain } from "../api/services/agent/channels/whatsapp";
import type { WebhookEvent } from "../api/lib/whatsapp/webhook";

const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const ALICE = { userId: 88_981, userType: "local" as const };
const STRANGER = { userId: 88_982, userType: "local" as const };
const PHONE = "201077778888";

function inbound(
  id: string,
  text: string,
  extra: Partial<Extract<WebhookEvent, { kind: "inbound" }>> = {},
): WebhookEvent {
  return { kind: "inbound", messageType: "text", messageId: id, at: new Date(), phone: PHONE, text, ...extra };
}

async function settle(key: string) {
  await new Promise((resolve) => setTimeout(resolve, 30));
  await drain(key);
}

async function clean() {
  const ids = [ALICE.userId, STRANGER.userId];
  await db.delete(whatsappContacts).where(inArray(whatsappContacts.userId, ids));
  await db.delete(whatsappInbound).where(eq(whatsappInbound.sender, PHONE));
  await db.delete(whatsappInbound).where(inArray(whatsappInbound.userId, ids));
  await db.delete(whatsappInbound).where(like(whatsappInbound.metaMessageId, "wamid.LINKSAFE.%"));
  await db.delete(whatsappMessages).where(inArray(whatsappMessages.userId, ids));
  await db.delete(localUsers).where(inArray(localUsers.id, ids));
  await stateDel(`wa:link-try:${PHONE}`);
  await stateDel(`wa:link-lock-msg:${PHONE}`);
}

describeWithDatabase("WhatsApp linking safety", () => {
  beforeEach(async () => {
    sent.length = 0;
    await clean();
    await db.insert(localUsers).values([
      { id: ALICE.userId, name: "أمل علي", phone: "01055551111", password: "x", plan: "pro", role: "user" },
      { id: STRANGER.userId, name: "حساب غريب", phone: "01055552222", password: "x", plan: "pro", role: "user" },
    ] as never);
  });

  afterAll(clean);

  it("names the linked account in the welcome and unlinks immediately when 'مش أنا' is pressed", async () => {
    const { code } = await createLinkCode(STRANGER);
    await acceptWhatsAppMessages([inbound("wamid.LINKSAFE.1", `اربط حسابي: ${code}`)]);
    await settle(`s:${PHONE}`);

    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("حساب غريب");
    expect(sent[0].text).toContain("2222");
    const notMe = sent[0].buttons?.find((b) => b.id === "link:notme");
    expect(notMe).toMatchObject({ id: "link:notme", title: "مش أنا" });

    sent.length = 0;
    await acceptWhatsAppMessages([inbound("wamid.LINKSAFE.2", "مش أنا", { messageType: "button", payload: "link:notme" })]);
    await settle(`u:local:${STRANGER.userId}`);

    const [contact] = await db
      .select()
      .from(whatsappContacts)
      .where(and(eq(whatsappContacts.userId, STRANGER.userId), eq(whatsappContacts.userType, "local")));
    expect(contact?.waNumber).toBeNull();
    expect(contact?.linkedAt).toBeNull();
    expect(sent[0]?.text).toContain("فكّينا");
  });

  it("asks before moving an already-linked WhatsApp to another account, keeps it on cancel, and moves on confirm", async () => {
    await db.insert(whatsappContacts).values({
      userId: ALICE.userId,
      userType: "local",
      waNumber: PHONE,
      linkedAt: new Date(),
    });

    const first = await createLinkCode(STRANGER);
    await acceptWhatsAppMessages([inbound("wamid.LINKSAFE.3", `اربط حسابي: ${first.code}`)]);
    await settle(`s:${PHONE}`);

    // Still linked to Alice until confirmed.
    const [aliceBefore] = await db.select().from(whatsappContacts).where(eq(whatsappContacts.userId, ALICE.userId));
    expect(aliceBefore?.waNumber).toBe(PHONE);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("حساب غريب");
    const cancelBtn = sent[0].buttons?.find((b) => b.id.startsWith("link:move:cancel:"));
    expect(cancelBtn).toBeDefined();

    // Cancel keeps Alice linked.
    sent.length = 0;
    await acceptWhatsAppMessages([inbound("wamid.LINKSAFE.4", cancelBtn!.title, { messageType: "button", payload: cancelBtn!.id })]);
    await settle(`u:local:${ALICE.userId}`);
    const [aliceAfterCancel] = await db.select().from(whatsappContacts).where(eq(whatsappContacts.userId, ALICE.userId));
    expect(aliceAfterCancel?.waNumber).toBe(PHONE);

    // A second code + confirm moves the number to the new account.
    sent.length = 0;
    const second = await createLinkCode(STRANGER);
    await acceptWhatsAppMessages([inbound("wamid.LINKSAFE.5", `اربط حسابي: ${second.code}`)]);
    await settle(`s:${PHONE}`);
    const confirmBtn = sent[0].buttons?.find((b) => b.id.startsWith("link:move:confirm:"));
    expect(confirmBtn).toBeDefined();

    sent.length = 0;
    await acceptWhatsAppMessages([inbound("wamid.LINKSAFE.6", confirmBtn!.title, { messageType: "button", payload: confirmBtn!.id })]);
    await settle(`u:local:${ALICE.userId}`);
    const [aliceAfterMove] = await db.select().from(whatsappContacts).where(eq(whatsappContacts.userId, ALICE.userId));
    const [strangerAfterMove] = await db.select().from(whatsappContacts).where(eq(whatsappContacts.userId, STRANGER.userId));
    expect(aliceAfterMove?.waNumber).toBeNull();
    expect(strangerAfterMove?.waNumber).toBe(PHONE);
    expect(sent[0]?.text).toContain("حساب غريب");
  });
});
