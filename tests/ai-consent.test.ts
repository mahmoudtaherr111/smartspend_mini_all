/**
 * Nothing a person writes, says, photographs or asks reaches a model before their yes, against a migrated MySQL
 * (npm run test:db). The model itself is never reached here: a request that passes the consent stops at the budget.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

const reads = vi.hoisted(() => ({ count: 0 }));
vi.mock("../api/services/recording/read-sentence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/services/recording/read-sentence")>()),
  readSentence: vi.fn(async () => {
    reads.count += 1;
    throw new Error("reader reached");
  }),
}));

import { readFileSync } from "node:fs";
import { AI_CONSENT_LIMIT_KIND, AI_CONSENT_TEXT_VERSION } from "../contracts/ai-consent";
import { aiConsentText } from "../admin/src/ui/ai-consent-text";
import { aiConsents, aiMemoryItems, aiProviders, localUsers, voiceCalls } from "../db/schema";
import { aiCompanies, hasAiConsent, setAiConsent } from "../api/lib/ai-consent";
import { db } from "../api/queries/connection";
import { appRouter } from "../api/router";
import { purgeUserData } from "../api/services/user-purge-service";
import { streamChatTurn } from "../api/services/agent/channels/chat-stream";
import { backfillMemoryEmbeddings } from "../api/services/ai-memory/embedding-backfill";
import { MemoryEmbeddingClient } from "../api/services/ai-memory/embedding-client";
import { askDigestModel } from "../api/services/ai-memory/digest-model";
import { databaseDeps, summarizeCall } from "../api/services/voice/post-call";
import { Hono } from "hono";

const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");
const user = { id: 1_990_551, type: "local" as const, name: "CONSENT TEST", role: "user" as const, plan: "ultra" as const };
const rows = () => db.select().from(aiConsents).where(and(eq(aiConsents.userId, user.id), eq(aiConsents.userType, "local")));
const caller = () =>
  appRouter.createCaller({ user, ip: "consent-test", req: new Request("http://local.test/trpc"), resHeaders: new Headers() } as never);

async function clean() {
  if (process.env.RUN_DB_INTEGRATION !== "1") return;
  await db.delete(aiConsents).where(eq(aiConsents.userId, user.id));
  await db.delete(aiMemoryItems).where(eq(aiMemoryItems.userId, user.id));
  await db.delete(voiceCalls).where(eq(voiceCalls.userId, user.id));
  await db.delete(aiProviders).where(eq(aiProviders.slug, "consent-test"));
  await db.delete(localUsers).where(eq(localUsers.id, user.id));
}

describe("the version of the text", () => {
  it("is the same in the app that shows it and the server that keeps it", () => {
    const app = readFileSync("mobile/app/lib/src/features/privacy/ai_consent.dart", "utf8");
    expect(app).toContain(`aiConsentTextVersion = '${AI_CONSENT_TEXT_VERSION}'`);
    expect(app).toContain(`aiConsentLimitKind = '${AI_CONSENT_LIMIT_KIND}'`);
  });

  it("is the same words in the console as in the app", () => {
    const app = JSON.parse(readFileSync("mobile/app/lib/src/l10n/app_ar.arb", "utf8")) as Record<string, string>;
    expect(aiConsentText(["س", "ص"])).toEqual(
      ["What", "Who", "Why", "Stop"].map((part) => ({
        title: app[`aiConsent${part}Title`],
        body: app[`aiConsent${part}Body`].replace("{companies}", ["س", "ص"].join(app.aiConsentAnd)),
      })),
    );
  });
});

describe("the yes to AI reading", () => {
  beforeEach(async () => {
    await clean();
    reads.count = 0;
    if (process.env.RUN_DB_INTEGRATION === "1") {
      await db.insert(localUsers).values({ id: user.id, name: user.name, phone: "01055550551", password: "x", plan: "ultra" } as never);
    }
  });
  afterAll(clean);

  itWithDatabase("stops a new account's first sentence, voice, receipt, question and call until it is given", async () => {
    const refused = { code: "FORBIDDEN", cause: { limitKind: "ai_consent" } };
    const sentence = () => caller().ai.parseExpense({ text: "قهوة 40", requestId: "consent-test-0001" } as never);
    await expect(sentence()).rejects.toMatchObject(refused);
    await expect(caller().ai.parseVoiceExpense({ audioBase64: "AAAA" } as never)).rejects.toMatchObject(refused);
    await expect(caller().ai.speechToText({ audioBase64: "AAAA" })).rejects.toMatchObject(refused);
    await expect(caller().image.parseReceipt({ imageBase64: "AAAA" } as never)).rejects.toMatchObject(refused);
    await expect(caller().chat.sendMessage({ message: "صرفت كام؟" } as never)).rejects.toMatchObject(refused);
    await expect(caller().voice.startCall({ client: "android" })).rejects.toMatchObject(refused);
    await expect(caller().goals.analyze({ goalId: 1 })).rejects.toMatchObject(refused);
    expect(reads.count).toBe(0);

    await caller().privacy.setAiConsent({ granted: true, textVersion: AI_CONSENT_TEXT_VERSION, companies: await aiCompanies() });
    await expect(sentence()).rejects.not.toMatchObject({ cause: { limitKind: "ai_consent" } });
    expect(reads.count).toBe(1);
  });

  itWithDatabase("stops the streamed chat with a kind the app knows", async () => {
    const app = new Hono().post("/stream", async (c) => streamChatTurn(c, user, { message: "صرفت كام؟" }, "en"));
    const answer = await app.request("/stream", { method: "POST" });
    expect(answer.status).toBe(403);
    expect(await answer.json()).toMatchObject({ error: { limitKind: "ai_consent", message: expect.stringContaining("agree") } });
  });

  itWithDatabase("keeps each yes with its version and date, once, and a no from the next request on", async () => {
    const yes = { granted: true as const, textVersion: AI_CONSENT_TEXT_VERSION, companies: await aiCompanies() };
    await Promise.all([caller().privacy.setAiConsent(yes), caller().privacy.setAiConsent(yes)]);
    expect(await rows()).toMatchObject([{ textVersion: AI_CONSENT_TEXT_VERSION, companies: [...yes.companies].sort(), revokedAt: null, grantedAt: expect.any(Date) }]);
    expect(await caller().privacy.aiConsent()).toMatchObject({ granted: true, companies: expect.arrayContaining(["Google (Gemini)"]) });

    await caller().privacy.setAiConsent({ granted: false });
    expect(await hasAiConsent(user)).toBe(false);
    expect(await rows()).toMatchObject([{ revokedAt: expect.any(Date) }]);
  });

  itWithDatabase("is not a yes to another text, nor of the other account with the same number", async () => {
    await db.insert(aiConsents).values({ userId: user.id, userType: "local", textVersion: "2020-01-01", companies: await aiCompanies() });
    expect(await hasAiConsent(user)).toBe(false);
    await expect(caller().privacy.setAiConsent({ granted: true, textVersion: "2020-01-01", companies: [] })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await setAiConsent(user, true);
    expect(await hasAiConsent({ id: user.id, type: "oauth" })).toBe(false);
    expect((await rows()).filter((row) => row.revokedAt === null)).toHaveLength(1);
  });

  itWithDatabase("covers the companies it named, and a new one waits for a new yes", async () => {
    const named = await aiCompanies();
    await setAiConsent(user, true, named);
    await db.insert(aiProviders).values({ slug: "consent-test", displayName: "Invented AI", baseUrl: "https://ai.example.test/v1", apiKeyEncrypted: "x", isActive: false });
    expect(await hasAiConsent(user)).toBe(true);

    await db.update(aiProviders).set({ isActive: true }).where(eq(aiProviders.slug, "consent-test"));
    expect(await caller().privacy.aiConsent()).toMatchObject({ granted: false, companies: expect.arrayContaining(["Invented AI"]) });
    // A yes to the list as it was does not reach the company that joined it.
    await caller().privacy.setAiConsent({ granted: true, textVersion: AI_CONSENT_TEXT_VERSION, companies: named });
    expect(await hasAiConsent(user)).toBe(false);
    await caller().privacy.setAiConsent({ granted: true, textVersion: AI_CONSENT_TEXT_VERSION, companies: [...named, "Invented AI"] });
    expect(await hasAiConsent(user)).toBe(true);
    expect((await rows()).filter((row) => row.revokedAt === null)).toHaveLength(1);

    await db.update(aiProviders).set({ isActive: false }).where(eq(aiProviders.slug, "consent-test"));
    expect(await hasAiConsent(user)).toBe(true);
  });

  itWithDatabase("stops the work done later on what they said: vectors, digests and call summaries", async () => {
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: { body?: unknown }) => {
      sent.push(String(init?.body ?? url));
      return new Response("{}", { status: 400 });
    }));
    try {
      await setAiConsent(user, true);
      await db.insert(aiMemoryItems).values({ userId: user.id, userType: "local", memoryType: "fact", content: "INVENTED: owes Samir 500", contentHash: "consent-test", status: "active" } as never);
      const backfill = () => backfillMemoryEmbeddings({ userId: user.id, userType: "local", forceEnabled: true });
      const embed = () => new MemoryEmbeddingClient({ provider: "gemini", model: "gemini-embedding-2", dimensions: 768, enabled: true })
        .embedText({ text: "INVENTED: owes Samir 500", userId: user.id, userType: "local" });
      expect((await backfill()).scanned).toBe(1);
      expect(sent.length).toBeGreaterThan(0);

      await setAiConsent(user, false);
      sent.length = 0;
      expect((await backfill()).scanned).toBe(0);
      expect(await embed()).toMatchObject({ fallback: true, fallbackReason: "no_ai_consent" });
      expect(await askDigestModel({ userId: user.id, userType: "local" }, "2026-11", "INVENTED: plans a trip")).toBeNull();

      const callId = "vc_consent_test";
      await db.insert(voiceCalls).values({ id: callId, userId: user.id, userType: "local", engine: "test", model: "test", project: "test", voice: "test", month: "2026-12", maxSeconds: 60, status: "ended", memoryStatus: "pending", endedAt: new Date() } as never);
      const deleted: string[] = [];
      expect(await summarizeCall(callId, {
        ...databaseDeps,
        readTranscript: async () => [{ role: "user", text: "INVENTED: عايز أوفر ٥٠٠ جنيه كل شهر" }] as never,
        deleteTranscript: async (id) => void deleted.push(id),
      })).toBe("skipped");
      expect(deleted).toEqual([callId]);
      expect(await db.select({ status: voiceCalls.memoryStatus }).from(voiceCalls).where(eq(voiceCalls.id, callId))).toEqual([{ status: "suppressed" }]);
      expect(sent).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  itWithDatabase("goes with the account", async () => {
    await setAiConsent(user, true);
    await db.transaction((tx) => purgeUserData(tx, user.id, "local"));
    expect(await rows()).toHaveLength(0);
  });
});
