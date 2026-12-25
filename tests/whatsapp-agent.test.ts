/**
 * The assistant on WhatsApp against a migrated MySQL (npm run test:db): messages are kept once, linked by a code from
 * the app, answered once per batch, a recording acknowledged with ✅ and a push, a stranger pointed to the app once,
 * and the buttons run with no model. Meta's API, the agent's turn and the push are fakes.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, like } from "drizzle-orm";

const sent: Array<{ kind: string; to: string; text?: string; buttons?: unknown; emoji?: string; messageId?: string }> = [];
let counter = 0;
/** While true Meta takes none of our messages and serves no media, as in an outage. */
const meta = vi.hoisted(() => ({ down: false }));

vi.mock("../api/lib/whatsapp/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/lib/whatsapp/client")>();
  const up = () => {
    if (meta.down) throw new actual.WhatsAppApiError(500, 131000, true, "down");
  };
  const next = () => ({ messageId: `wamid.OUT.${++counter}` });
  return {
    ...actual,
    whatsAppConfig: () => ({ accessToken: "t", phoneNumberId: "p", apiVersion: "v23.0", wabaId: "w", appSecret: "s", verifyToken: "v" }),
    sendText: vi.fn(async (_c: unknown, to: string, text: string) => (up(), sent.push({ kind: "text", to, text }), next())),
    sendButtons: vi.fn(async (_c: unknown, to: string, text: string, buttons: unknown) => (up(), sent.push({ kind: "buttons", to, text, buttons }), next())),
    sendReaction: vi.fn(async (_c: unknown, to: string, messageId: string, emoji: string) => (up(), sent.push({ kind: "reaction", to, messageId, emoji }), next())),
    markRead: vi.fn(async () => undefined),
    downloadMedia: vi.fn(async () => (up(), { mimeType: "image/png", bytes: new Uint8Array(200) })),
  };
});

const turns: Array<{ message: string; channel: string }> = [];
const overrides = vi.hoisted(() => ({ settings: {} as Record<string, string> }));
const turnKeys: string[] = [];
let nextTurn: (message: string) => Record<string, unknown> = (message) => ({ response: `رد على ${message}`, toolsUsed: [], blocks: [] });

vi.mock("../api/services/agent/channels/chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/services/agent/channels/chat")>();
  return {
    ...actual,
    runChatTurn: vi.fn(async (request: { message: string; channel: string; conversationId: number; clientTurnId: string }) => {
      const turn = nextTurn(request.message);
      turns.push({ message: request.message, channel: request.channel });
      turnKeys.push(request.clientTurnId);
      return {
        conversationId: request.conversationId,
        messageId: 1,
        response: turn.response,
        payload: { version: 1, blocks: turn.blocks ?? [] },
        tokensUsed: 0,
        model: "fake",
        toolsUsed: turn.toolsUsed ?? [],
        recordedExpenseIds: [],
        ledgerChanged: false,
      };
    }),
    undoReceipt: vi.fn(async (_user: unknown, input: { deleted: boolean }) =>
      input.deleted ? { ok: true, deleted: 0, message: "العملية رجعت." } : { ok: true, deleted: 1, message: "اتلغى التسجيل." },
    ),
  };
});

const pushes: Array<{ userId: number; title: string; body: string }> = [];
vi.mock("../api/notification-engine", () => ({
  sendPushToUser: vi.fn(async (userId: number, _type: string, item: { title: string; body: string }) => pushes.push({ userId, ...item })),
}));

vi.mock("../api/lib/settings-cache", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/lib/settings-cache")>();
  return {
    ...actual,
    getSystemSettings: vi.fn(async () => ({ ...(await actual.getSystemSettings()), whatsapp_debounce_ms: "0", whatsapp_typing_min_ms: "0", whatsapp_typing_max_ms: "0", whatsapp_ack_mode: "reaction", ...overrides.settings })),
  };
});

import { setAiConsent } from "../api/lib/ai-consent";
import { businessDateKey } from "../api/lib/app-time";
import { db } from "../api/queries/connection";
import { stateDel, stateLease } from "../api/lib/redis-client";
import { registerAgentApp } from "../api/services/agent/app";
import { createLedgerEntry } from "../api/services/ledger-writer";
import { aiConsents, chatConversations, chatMessages, expenseDailyRollups, expenses, localUsers, pushSubscriptions, whatsappContacts, whatsappInbound, whatsappMessages } from "../db/schema";
import { acceptWhatsAppMessages, createLinkCode, drain, sweepWhatsAppInbound } from "../api/services/agent/channels/whatsapp";
import type { WebhookEvent } from "../api/lib/whatsapp/webhook";

const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");
const user = { userId: 88_977, userType: "local" as const };
const number = "201099887766";
const stranger = "201011112222";

function inbound(id: string, text: string, from = number, extra: Partial<Extract<WebhookEvent, { kind: "inbound" }>> = {}): WebhookEvent {
  return { kind: "inbound", messageType: "text", messageId: id, at: new Date(), phone: from, text, ...extra };
}

async function settle(key: string) {
  await new Promise((resolve) => setTimeout(resolve, 30));
  await drain(key);
}

/** The state of one of the person's messages, and what is in their ledger. */
async function inboundRow(id: string) {
  const [row] = await db.select().from(whatsappInbound).where(eq(whatsappInbound.metaMessageId, id));
  return row;
}
async function ledger(): Promise<number[]> {
  const rows = await db.select({ amount: expenses.amount }).from(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType)));
  return rows.map((row) => Number(row.amount));
}
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000);

async function clean() {
  meta.down = false;
  await db.delete(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType)));
  await db.delete(expenseDailyRollups).where(and(eq(expenseDailyRollups.userId, user.userId), eq(expenseDailyRollups.userType, user.userType)));
  const conversations = await db
    .select({ id: chatConversations.id })
    .from(chatConversations)
    .where(and(eq(chatConversations.userId, user.userId), eq(chatConversations.userType, user.userType)));
  if (conversations.length) await db.delete(chatMessages).where(inArray(chatMessages.conversationId, conversations.map((row) => row.id)));
  await db.delete(chatConversations).where(and(eq(chatConversations.userId, user.userId), eq(chatConversations.userType, user.userType)));
  await db.delete(whatsappContacts).where(and(eq(whatsappContacts.userId, user.userId), eq(whatsappContacts.userType, user.userType)));
  await db.delete(whatsappInbound).where(inArray(whatsappInbound.sender, [number, stranger]));
  await db.delete(whatsappInbound).where(like(whatsappInbound.metaMessageId, "wamid.%"));
  await db.delete(whatsappInbound).where(and(eq(whatsappInbound.userId, user.userId), eq(whatsappInbound.userType, user.userType)));
  await db.delete(whatsappMessages).where(and(eq(whatsappMessages.userId, user.userId), eq(whatsappMessages.userType, user.userType)));
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, user.userId), eq(pushSubscriptions.userType, user.userType)));
  await db.delete(aiConsents).where(eq(aiConsents.userId, user.userId));
  await db.delete(localUsers).where(eq(localUsers.id, user.userId));
  await stateDel(`wa:noconsent:local:${user.userId}`);
  await stateDel(`wa:unlinked:${stranger}`);
  await stateDel(`wa:link-try:${stranger}`);
  await stateDel(`wa:link-lock-msg:${stranger}`);
}

describe("the assistant on WhatsApp", () => {
  beforeEach(async () => {
    sent.length = 0;
    turns.length = 0;
    turnKeys.length = 0;
    pushes.length = 0;
    nextTurn = (message) => ({ response: `رد على ${message}`, toolsUsed: [], blocks: [] });
    await clean();
    await db.insert(localUsers).values({ id: user.userId, name: "WA TEST", phone: "01055554444", password: "x", plan: "pro", role: "user" } as never);
    await setAiConsent({ id: user.userId, type: "local" }, true);
  });
  afterAll(clean);

  itWithDatabase("links by a code from the app, welcomes once, and answers the next message on the account", async () => {
    const { code } = await createLinkCode(user);
    await acceptWhatsAppMessages([inbound("wamid.L1", `اربط حسابي: ${code}`)]);
    await settle(`s:${number}`);
    // The welcome shows how to record and gives questions to tap.
    expect(sent).toMatchObject([{ kind: "buttons", to: number }]);
    expect(sent[0].text).toContain("اتربط");
    expect(sent[0].buttons).toHaveLength(3);
    const [contact] = await db.select().from(whatsappContacts).where(and(eq(whatsappContacts.userId, user.userId), eq(whatsappContacts.userType, "local")));
    expect(contact).toMatchObject({ waNumber: number });

    sent.length = 0;
    await acceptWhatsAppMessages([inbound("wamid.Q1", "صرفت كام النهارده؟")]);
    await settle(`u:local:${user.userId}`);
    expect(turns).toEqual([{ message: "صرفت كام النهارده؟", channel: "whatsapp" }]);
    expect(sent).toMatchObject([{ kind: "text", to: number, text: "رد على صرفت كام النهارده؟" }]);
  });

  itWithDatabase("keeps a message Meta delivers twice once, and answers quick messages with one reply", async () => {
    await db.insert(whatsappContacts).values({ userId: user.userId, userType: "local", waNumber: number, linkedAt: new Date() });
    await acceptWhatsAppMessages([inbound("wamid.D1", "قهوة 50"), inbound("wamid.D1", "قهوة 50"), inbound("wamid.D2", "وأوبر 120")]);
    await settle(`u:local:${user.userId}`);
    expect(turns).toEqual([{ message: "قهوة 50\nوأوبر 120", channel: "whatsapp" }]);
    expect(sent).toHaveLength(1);
    const rows = await db.select().from(whatsappInbound).where(inArray(whatsappInbound.metaMessageId, ["wamid.D1", "wamid.D2"]));
    expect(rows).toHaveLength(2);
    // Handled: its words and the number are gone.
    expect(rows.every((row) => row.status === "done" && row.body === null && row.sender === null)).toBe(true);
  });

  itWithDatabase("acknowledges a recording with ✅ and a push, and sends no text", async () => {
    await db.insert(whatsappContacts).values({ userId: user.userId, userType: "local", waNumber: number, linkedAt: new Date() });
    await db.insert(pushSubscriptions).values({ userId: user.userId, userType: "local", fcmToken: "token-wa-test", endpoint: "fcm" } as never);
    nextTurn = () => ({
      response: "اتسجل: 120 جنيه مواصلات.",
      toolsUsed: ["record_draft"],
      blocks: [{ kind: "receipt", title: "اتسجل", items: [{ label: "مواصلات", amount: 120 }], expenseIds: [501] }],
    });
    await acceptWhatsAppMessages([inbound("wamid.R1", "دفعت 120 مواصلات")]);
    await settle(`u:local:${user.userId}`);
    expect(sent).toEqual([expect.objectContaining({ kind: "reaction", messageId: "wamid.R1", emoji: "✅" })]);
    expect(pushes).toEqual([expect.objectContaining({ userId: user.userId, title: "اتسجل من الواتساب ✅" })]);
    const recorded = await db.select().from(whatsappMessages).where(and(eq(whatsappMessages.userId, user.userId), eq(whatsappMessages.purpose, "reaction")));
    expect(recorded).toHaveLength(1);
  });

  itWithDatabase("writes the receipt with an undo button when the person gets no push", async () => {
    await db.insert(whatsappContacts).values({ userId: user.userId, userType: "local", waNumber: number, linkedAt: new Date() });
    nextTurn = () => ({
      response: "اتسجل: 120 جنيه مواصلات.",
      toolsUsed: ["record_draft"],
      blocks: [{ kind: "receipt", title: "اتسجل", items: [{ label: "مواصلات", amount: 120 }], expenseIds: [502] }],
    });
    await acceptWhatsAppMessages([inbound("wamid.R2", "دفعت 120 مواصلات")]);
    await settle(`u:local:${user.userId}`);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "buttons", text: "اتسجل: 120 جنيه مواصلات." });
    expect(JSON.stringify(sent[0].buttons)).toContain("undo:");
  });

  itWithDatabase("points someone with no account to the app once, and does nothing else", async () => {
    await acceptWhatsAppMessages([inbound("wamid.S1", "مرحبا", stranger)]);
    await settle(`s:${stranger}`);
    await acceptWhatsAppMessages([inbound("wamid.S2", "انت مين؟", stranger)]);
    await settle(`s:${stranger}`);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("نزّل تطبيق SmartSpend");
    expect(turns).toEqual([]);
  });

  itWithDatabase("runs an undo button with no model", async () => {
    await db.insert(whatsappContacts).values({ userId: user.userId, userType: "local", waNumber: number, linkedAt: new Date() });
    await acceptWhatsAppMessages([inbound("wamid.W1", "أهلا")]);
    await settle(`u:local:${user.userId}`);
    const [contact] = await db.select().from(whatsappContacts).where(and(eq(whatsappContacts.userId, user.userId), eq(whatsappContacts.userType, "local")));
    sent.length = 0;
    turns.length = 0;
    await acceptWhatsAppMessages([inbound("wamid.B1", "تراجع", number, { messageType: "button", payload: `undo:${contact.conversationId}:502` })]);
    await settle(`u:local:${user.userId}`);
    expect(turns).toEqual([]);
    expect(sent).toMatchObject([{ kind: "text", text: "اتلغى التسجيل." }]);
  });

  itWithDatabase("offers to bring back what was deleted with a button of its own", async () => {
    await db.insert(whatsappContacts).values({ userId: user.userId, userType: "local", waNumber: number, linkedAt: new Date() });
    nextTurn = () => ({
      response: "اتمسح الغدا واتسجل العشا.",
      toolsUsed: ["amend_receipt", "record_draft"],
      blocks: [
        { kind: "receipt", title: "اتمسح", deleted: true, items: [{ label: "غدا", amount: 80 }], expenseIds: [503] },
        { kind: "receipt", title: "اتسجل", items: [{ label: "عشا", amount: 90 }], expenseIds: [504] },
      ],
    });
    await acceptWhatsAppMessages([inbound("wamid.V1", "امسح الغدا وسجل عشا 90")]);
    await settle(`u:local:${user.userId}`);
    const buttons = sent[0].buttons as Array<{ id: string; title: string }>;
    expect(buttons.map((button) => button.id.replace(/:\d+:/, ":"))).toEqual(["undo:504", "restore:503"]);
    expect(buttons.every((button) => button.title.length <= 20)).toBe(true);
    sent.length = 0;
    await acceptWhatsAppMessages([inbound("wamid.V2", buttons[1].title, number, { messageType: "button", payload: buttons[1].id })]);
    await settle(`u:local:${user.userId}`);
    expect(sent).toMatchObject([{ text: "العملية رجعت." }]);
  });

  itWithDatabase("suggests the next questions as buttons, and a tapped one is asked as the person's words", async () => {
    await db.insert(whatsappContacts).values({ userId: user.userId, userType: "local", waNumber: number, linkedAt: new Date() });
    nextTurn = () => ({
      response: "أيوه، وهيفضل معاك حوالي 900 جنيه.",
      toolsUsed: [],
      blocks: [{ kind: "quick_replies", replies: ["تقدر تساعدني في إيه؟", "آه، يلا"] }],
    });
    await acceptWhatsAppMessages([inbound("wamid.N1", "هكمّل لحد القبض؟")]);
    await settle(`u:local:${user.userId}`);
    expect(sent).toMatchObject([{ kind: "buttons", buttons: [{ id: "say:تقدر تساعدني في إيه؟", title: "بتعمل إيه؟" }, { id: "say:آه، يلا", title: "آه، يلا" }] }]);

    turns.length = 0;
    await acceptWhatsAppMessages([inbound("wamid.N2", "بتعمل إيه؟", number, { messageType: "button", payload: "say:تقدر تساعدني في إيه؟" })]);
    await settle(`u:local:${user.userId}`);
    expect(turns).toEqual([{ message: "تقدر تساعدني في إيه؟", channel: "whatsapp" }]);
    const [row] = await db.select().from(whatsappInbound).where(eq(whatsappInbound.metaMessageId, "wamid.N2"));
    expect(row).toMatchObject({ status: "done", payload: null, body: null });
  });

  itWithDatabase("rejects an invalid link code and rate-limits repeated brute-force guesses", async () => {
    for (let i = 1; i <= 6; i += 1) {
      await acceptWhatsAppMessages([inbound(`wamid.BF${i}`, `اربط حسابي: ABCDE${i + 1}`, stranger)]);
      await settle(`s:${stranger}`);
    }
    // First 5 get invalid/expired code reply; 6th triggers the 15-minute throttle notice.
    expect(sent.slice(0, 5).every((m) => m.text?.includes("غلط أو خلصت صلاحيته"))).toBe(true);
    expect(sent[5]?.text).toContain("حاولت بكود ربط كتير");
  });

  itWithDatabase("answers a linked person's six-letter word, and links by a code sent alone", async () => {
    await db.insert(whatsappContacts).values({ userId: user.userId, userType: "local", waNumber: number, linkedAt: new Date() });
    await acceptWhatsAppMessages([inbound("wamid.WD1", "thanks")]);
    await settle(`u:local:${user.userId}`);
    expect(turns).toEqual([{ message: "thanks", channel: "whatsapp" }]);
    expect(sent).toMatchObject([{ kind: "text", text: "رد على thanks" }]);

    sent.length = 0;
    const { code } = await createLinkCode(user);
    await acceptWhatsAppMessages([inbound("wamid.WD2", code, stranger)]);
    await settle(`s:${stranger}`);
    expect(sent[0].text).toContain("اتربط");
  });

  itWithDatabase("ignores an unproved phone account, reads a link code before any owner, and refuses a changed Meta identity", async () => {
    // Unproved account (phoneVerifiedAt is null) holds 01055554444.
    const unprovedIntl = "201055554444";
    await stateDel(`wa:unlinked:EG.owner1`);
    await stateDel(`wa:unlinked:EG.recycled`);
    await acceptWhatsAppMessages([inbound("wamid.UP1", "قهوة 50", unprovedIntl, { bsuid: "EG.owner1" })]);
    await settle(`s:EG.owner1`);
    expect(turns).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("نزّل تطبيق SmartSpend");

    // Link code links the account explicitly even when a number is present.
    sent.length = 0;
    const { code } = await createLinkCode(user);
    await acceptWhatsAppMessages([inbound("wamid.UP2", `اربط حسابي: ${code}`, unprovedIntl, { bsuid: "EG.owner1" })]);
    await settle(`s:EG.owner1`);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("اتربط");

    // A different Meta identity writing from the same number is asked to link and never overwrites the saved identity.
    sent.length = 0;
    turns.length = 0;
    await acceptWhatsAppMessages([inbound("wamid.UP3", "صرفت كام الشهر ده؟", unprovedIntl, { bsuid: "EG.recycled" })]);
    await settle(`s:EG.recycled`);
    expect(turns).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("نزّل تطبيق SmartSpend");
    const [contact] = await db
      .select()
      .from(whatsappContacts)
      .where(and(eq(whatsappContacts.userId, user.userId), eq(whatsappContacts.userType, "local")));
    expect(contact?.bsuid).toBe("EG.owner1");
    await stateDel(`wa:unlinked:EG.owner1`);
    await stateDel(`wa:unlinked:EG.recycled`);
  });

  itWithDatabase("cancels the waiting draft when «إلغاء» is typed, with no model, and otherwise gives the word to the assistant", async () => {
    registerAgentApp({} as never);
    const metadata = {
      channel: "whatsapp",
      agentState: {
        drafts: { drafts: [{ id: "dr_waiting", kind: "expenses", title: "أسجل؟", lines: [], payload: {}, createdAt: Date.now(), expiresAt: Date.now() + 600_000, status: "pending" }], userWords: [] },
      },
    };
    const [{ id }] = await db.insert(chatConversations).values({ userId: user.userId, userType: user.userType, title: "واتساب", metadata } as never).$returningId();
    await db.insert(whatsappContacts).values({ userId: user.userId, userType: "local", waNumber: number, linkedAt: new Date(), conversationId: id });

    await acceptWhatsAppMessages([inbound("wamid.C1", "إلغاء")]);
    await settle(`u:local:${user.userId}`);
    await vi.waitFor(() => expect(sent).toMatchObject([{ kind: "text", to: number, text: "اتلغت." }]), 5_000);
    expect(turns).toEqual([]);
    expect((await db.select().from(whatsappContacts).where(eq(whatsappContacts.userId, user.userId)))[0].optedOutAt).toBeNull();

    await acceptWhatsAppMessages([inbound("wamid.C2", "الغاء")]);
    await settle(`u:local:${user.userId}`);
    await vi.waitFor(() => expect(turns).toEqual([{ message: "الغاء", channel: "whatsapp" }]), 5_000);
  });

  itWithDatabase("at a platform ceiling says the message was not recorded, once a day, and reads nothing", async () => {
    await db.insert(whatsappContacts).values({ userId: user.userId, userType: "local", waNumber: number, linkedAt: new Date() });
    await db.insert(whatsappMessages).values({ userId: user.userId, userType: "local", purpose: "reply", status: "sent", sentAt: new Date(), billable: true });
    const day = businessDateKey(new Date());
    for (const settings of [{ whatsapp_monthly_billed_ceiling: "1" }, { whatsapp_global_daily_cap: "1" }] as Array<Record<string, string>>) {
      await stateDel(`wa:stopped:local:${user.userId}:${day}`);
      sent.length = 0;
      overrides.settings = settings;
      try {
        for (const id of ["wamid.CAP1", "wamid.CAP2"]) {
          await db.delete(whatsappInbound).where(eq(whatsappInbound.metaMessageId, id));
          await acceptWhatsAppMessages([inbound(id, "كشري 85")]);
          await settle(`u:local:${user.userId}`);
        }
      } finally {
        overrides.settings = {};
      }
      expect(sent).toEqual([expect.objectContaining({ kind: "text", to: number, text: expect.stringContaining("ماتسجلتش") })]);
    }
    expect(turns).toEqual([]);
    expect(await inboundRow("wamid.CAP2")).toMatchObject({ status: "ignored" });
  });

  itWithDatabase("answers someone in danger over every platform ceiling", async () => {
    await db.insert(whatsappContacts).values({ userId: user.userId, userType: "local", waNumber: number, linkedAt: new Date() });
    await db.insert(whatsappMessages).values({ userId: user.userId, userType: "local", purpose: "reply", status: "sent", sentAt: new Date(), billable: true });
    for (const settings of [{ whatsapp_monthly_billed_ceiling: "1" }, { whatsapp_global_daily_cap: "1" }] as Array<Record<string, string>>) {
      overrides.settings = settings;
      turns.length = 0;
      try {
        await db.delete(whatsappInbound).where(eq(whatsappInbound.metaMessageId, "wamid.HELP1"));
        await acceptWhatsAppMessages([inbound("wamid.HELP1", "عايز أموت")]);
        await settle(`u:local:${user.userId}`);
        await vi.waitFor(() => expect(turns).toEqual([{ message: "عايز أموت", channel: "whatsapp" }]), 5_000);
      } finally {
        overrides.settings = {};
      }
    }
  });

  describe("when something fails on the way", () => {
    const key = `u:local:${user.userId}`;
    beforeEach(async () => {
      await db.insert(whatsappContacts).values({ userId: user.userId, userType: "local", waNumber: number, linkedAt: new Date() });
    });

    itWithDatabase("keeps the answer while Meta is down and sends it once Meta is back, without a second turn", async () => {
      meta.down = true;
      await acceptWhatsAppMessages([inbound("wamid.M1", "دفعت 50 قهوة")]);
      await settle(key);
      expect(turns).toHaveLength(1);
      expect(sent).toEqual([]);
      // Handled: the words are gone; the answer waits a minute, then five.
      expect(await inboundRow("wamid.M1")).toMatchObject({ status: "answering", body: null, attempts: 1 });
      await sweepWhatsAppInbound(new Date(Date.now() + 25_000));
      expect(await inboundRow("wamid.M1")).toMatchObject({ attempts: 1 });
      await sweepWhatsAppInbound(inMinutes(2));
      expect(await inboundRow("wamid.M1")).toMatchObject({ status: "answering", attempts: 2 });

      meta.down = false;
      await sweepWhatsAppInbound(inMinutes(10));
      expect(turns).toHaveLength(1);
      expect(sent).toMatchObject([{ kind: "text", text: "رد على دفعت 50 قهوة" }]);
      expect(await inboundRow("wamid.M1")).toMatchObject({ status: "done", answer: null, sender: null });
    });

    itWithDatabase("never reads a handled message again with the next one", async () => {
      meta.down = true;
      await acceptWhatsAppMessages([inbound("wamid.T1", "دفعت 50 قهوة")]);
      await settle(key);
      meta.down = false;
      await acceptWhatsAppMessages([inbound("wamid.T2", "دفعت 30 شاي")]);
      await settle(key);
      expect(turns.map((turn) => turn.message)).toEqual(["دفعت 50 قهوة", "دفعت 30 شاي"]);
      // Meta answers again, so the first message's answer does not wait for its next try.
      expect(sent.map((message) => message.text)).toEqual(["رد على دفعت 30 شاي", "رد على دفعت 50 قهوة"]);
    });

    itWithDatabase("keeps an answer's tries for their times however many expenses are recorded while Meta is down", async () => {
      await db.insert(pushSubscriptions).values({ userId: user.userId, userType: "local", fcmToken: "token-wa-test", endpoint: "fcm" } as never);
      meta.down = true;
      await acceptWhatsAppMessages([inbound("wamid.U0", "صرفت كام؟")]);
      await settle(key);
      nextTurn = () => ({
        response: "اتسجل.",
        toolsUsed: ["record_draft"],
        blocks: [{ kind: "receipt", title: "اتسجل", items: [{ label: "مواصلات", amount: 20 }], expenseIds: [505] }],
      });
      for (const id of ["wamid.U1", "wamid.U2", "wamid.U3"]) {
        await acceptWhatsAppMessages([inbound(id, "دفعت 20 مواصلات")]);
        await settle(key);
      }
      // The pushes went out, and say nothing about Meta.
      expect(pushes).toHaveLength(3);
      for (const id of ["wamid.U0", "wamid.U1", "wamid.U2", "wamid.U3"]) expect(await inboundRow(id)).toMatchObject({ status: "answering", attempts: 1 });

      meta.down = false;
      await sweepWhatsAppInbound(inMinutes(2));
      expect(sent.map((message) => message.text ?? message.messageId)).toEqual(["رد على صرفت كام؟", "wamid.U1", "wamid.U2", "wamid.U3"]);
      expect(pushes).toHaveLength(3);
    });

    itWithDatabase("does not spend a waiting answer's try on an early one that fails", async () => {
      const client = await import("../api/lib/whatsapp/client");
      meta.down = true;
      await acceptWhatsAppMessages([inbound("wamid.E1", "صرفت كام؟")]);
      await settle(key);
      const waiting = await inboundRow("wamid.E1");
      meta.down = false;
      // Meta takes the newer answer and drops again before the older one.
      const real = vi.mocked(client.sendText).getMockImplementation()!;
      vi.mocked(client.sendText).mockImplementationOnce(async (...args) => {
        const taken = await real(...args);
        meta.down = true;
        return taken;
      });
      await acceptWhatsAppMessages([inbound("wamid.E2", "وامبارح؟")]);
      await settle(key);
      expect(sent.map((message) => message.text)).toEqual(["رد على وامبارح؟"]);
      expect(await inboundRow("wamid.E1")).toMatchObject({ status: "answering", attempts: 1, nextAttemptAt: waiting.nextAttemptAt });
    });

    itWithDatabase("records a receipt photo once, however often its acknowledgement fails", async () => {
      let reads = 0;
      registerAgentApp({} as never, async () => ({
        image: {
          parseReceipt: async (input: { clientRequestId?: string }) => {
            reads += 1;
            const { id } = await createLedgerEntry(user, {
              type: "expense", amount: 185, category: "أكل وشرب", subCategory: "مطاعم", description: "غدا", source: "image", date: new Date(),
              parsedMetadata: { merchant: "كشري التحرير" }, clientRequestId: input.clientRequestId,
            });
            // The server stops between the save and the acknowledgement on the first try.
            if (reads === 1) throw new Error("read ECONNRESET");
            return { saved: true, expenseId: id, merchant: "كشري التحرير", amount: 185, category: "أكل وشرب" };
          },
        },
      }) as never);
      const photo = (id: string) => inbound(id, "", number, { messageType: "image", text: undefined, mediaId: "m1", mediaMime: "image/png" });
      await acceptWhatsAppMessages([photo("wamid.P1")]);
      await settle(key);
      expect(await inboundRow("wamid.P1")).toMatchObject({ status: "pending", attempts: 1 });
      meta.down = true;
      await sweepWhatsAppInbound(inMinutes(2));
      expect(await ledger()).toEqual([185]);
      await sweepWhatsAppInbound(inMinutes(4));
      meta.down = false;
      await sweepWhatsAppInbound(inMinutes(12));
      expect(await ledger()).toEqual([185]);
      expect(reads).toBe(1);
      expect(sent).toMatchObject([{ kind: "text", text: "اتسجل ✅" }]);
      // Another photo of the same bill is another message, and is recorded.
      await acceptWhatsAppMessages([photo("wamid.P2")]);
      await settle(key);
      expect(await ledger()).toEqual([185, 185]);
    });

    itWithDatabase("hands the assistant a split only when the receipt's lines make up its total", async () => {
      const groups = [["بقالة وتموين", 40], ["عناية شخصية", 60]].map(([categoryAr, allocatedAmount]) => ({ purposeLabels: { categoryAr }, allocatedAmount }));
      let receiptV2: Record<string, unknown> = {};
      let amount = 100;
      registerAgentApp({} as never, async () => ({
        image: { parseReceipt: async () => ({ saved: false, merchant: "كارفور", description: "مشتريات", amount, category: "أكل وشرب", receiptV2 }) },
      }) as never);
      const photo = async (id: string) => {
        await acceptWhatsAppMessages([inbound(id, "", number, { messageType: "image", text: undefined, mediaId: "m1", mediaMime: "image/png" })]);
        await settle(key);
      };
      receiptV2 = { mathStatus: "verified", recommendedMode: "by_category", categoryGroups: groups };
      await photo("wamid.S1");
      amount = 70;
      receiptV2 = { mathStatus: "mismatch", recommendedMode: "single", categoryGroups: groups };
      await photo("wamid.S2");
      expect(turns.map((turn) => turn.message)).toEqual([
        "صورة إيصال: كارفور، مشتريات بـ 100 جنيه (مقسمة: بقالة وتموين 40 + عناية شخصية 60)",
        "صورة إيصال: كارفور، مشتريات بـ 70 جنيه (البنود اللي اتقرت مش مطابقة للإجمالي، فالمبلغ ده هو إجمالي الفاتورة كلها)",
      ]);
    });

    itWithDatabase("reads nothing before the person's yes, and says once where to give it", async () => {
      await setAiConsent({ id: user.userId, type: "local" }, false);
      await acceptWhatsAppMessages([inbound("wamid.Y1", "دفعت 65 غدا")]);
      await settle(key);
      await acceptWhatsAppMessages([inbound("wamid.Y2", "صرفت كام؟")]);
      await settle(key);
      expect(turns).toEqual([]);
      expect(sent.map((message) => message.text)).toEqual([expect.stringMatching(/ماتسجلتش.*البيانات والخصوصية.*ابعتلي تاني/)]);
    });

    itWithDatabase("puts a message back when its turn is still running, and handles the same batch again", async () => {
      const { TRPCError } = await import("@trpc/server");
      nextTurn = () => {
        throw new TRPCError({ code: "CONFLICT", message: "لسه بجاوب على الرسالة دي. ثواني." });
      };
      await acceptWhatsAppMessages([inbound("wamid.C1", "دفعت 65 غدا")]);
      await settle(key);
      expect(sent).toEqual([]);
      expect(await inboundRow("wamid.C1")).toMatchObject({ status: "pending", body: "دفعت 65 غدا" });

      // A newer message is answered meanwhile, on its own.
      nextTurn = (message) => ({ response: `رد على ${message}` });
      await acceptWhatsAppMessages([inbound("wamid.C2", "صرفت كام؟")]);
      await settle(key);
      expect(turns.map((turn) => turn.message)).toEqual(["صرفت كام؟"]);
      await sweepWhatsAppInbound(inMinutes(2));
      expect(turns.map((turn) => turn.message)).toEqual(["صرفت كام؟", "دفعت 65 غدا"]);
      expect(turnKeys[1]).toBe("wa_wamidC1");
    });

    itWithDatabase("picks up a batch a stopped server left, exactly as it was, before anything newer", async () => {
      const at = new Date(Date.now() - 60_000);
      await db.insert(whatsappInbound).values([
        { metaMessageId: "wamid.K1", ...user, sender: number, kind: "text", body: "دفعت 65 غدا", status: "processing", attempts: 1, receivedAt: at },
        { metaMessageId: "wamid.K2", ...user, sender: number, kind: "text", body: "و20 مواصلات", status: "processing", attempts: 1, receivedAt: at },
      ]);
      const rows = await db.select({ id: whatsappInbound.id }).from(whatsappInbound).where(inArray(whatsappInbound.metaMessageId, ["wamid.K1", "wamid.K2"]));
      const batchId = Math.max(...rows.map((row) => row.id));
      await db.update(whatsappInbound).set({ batchId }).where(inArray(whatsappInbound.id, rows.map((row) => row.id)));
      // The stopped server's lock is still there for a moment: nobody touches its work.
      const held = await stateLease(`wa:drain:${key}`, 30);
      await acceptWhatsAppMessages([inbound("wamid.K3", "صرفت كام؟")]);
      await settle(key);
      expect(turns).toEqual([]);
      await held!.release();
      await drain(key);
      expect(turns.map((turn) => turn.message)).toEqual(["دفعت 65 غدا\nو20 مواصلات", "صرفت كام؟"]);
    });

    itWithDatabase("tells the person when every try failed", async () => {
      nextTurn = () => {
        throw new Error("read ECONNRESET");
      };
      await acceptWhatsAppMessages([inbound("wamid.G1", "صرفت كام؟")]);
      await settle(key);
      for (const minutes of [2, 8, 40]) await sweepWhatsAppInbound(inMinutes(minutes));
      expect(sent).toHaveLength(1);
      expect(sent[0].text).toContain("ابعتها تاني");
      expect(await inboundRow("wamid.G1")).toMatchObject({ body: null, sender: null });
    });

    itWithDatabase("refuses the webhook when a message could not be kept, and keeps it once when it comes again", async () => {
      const insert = vi.spyOn(db, "insert").mockImplementationOnce(() => {
        throw new Error("connect ECONNREFUSED");
      });
      const event = inbound("wamid.F1", "دفعت 40 عيش");
      await expect(acceptWhatsAppMessages([event])).rejects.toThrow("whatsapp_message_not_kept");
      insert.mockRestore();
      await acceptWhatsAppMessages([event]);
      await acceptWhatsAppMessages([event]);
      await settle(key);
      expect(turns.map((turn) => turn.message)).toEqual(["دفعت 40 عيش"]);
    });
  });
});
