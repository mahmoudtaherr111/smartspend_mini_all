/**
 * Admin console person controls, recording resets, separate removable token limits,
 * active store-subscription protection, refusal visibility, WhatsApp open conversations,
 * and unmounted legacy staff procedures.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  adminAuditLogs,
  aiConsents,
  captureDevices,
  localUsers,
  proSubscriptions,
  recordingRequests,
  recordingUsageMonthly,
  storePurchases,
  systemSettings,
  userAnalytics,
  users,
  whatsappContacts,
  whatsappMessages,
} from "../db/schema";
import { db } from "../api/queries/connection";
import { businessDateKey } from "../api/lib/app-time";
import { setAiConsent } from "../api/lib/ai-consent";
import { getSystemSettings, invalidateSettingsCache } from "../api/lib/settings-cache";
import { env } from "../api/lib/env";
import {
  assertAiBudgetRemaining,
  generalUsageResetKey,
  recordingUsageResetKey,
  userLimitKey,
  userRecordingLimitKey,
} from "../api/lib/ai-usage-policy";
import { cacheDel } from "../api/lib/redis-client";
import { advanceRecording, reserveRecording } from "../api/services/recording/admission";
import { readSentence } from "../api/services/recording/read-sentence";
import { appRouter } from "../api/router";

const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const ADMIN = 93_601;
const BLOCKED_USER = 93_602;
const STORE_USER = 93_603;
const GOOGLE_WA_USER = 93_604;
const OLD_WA_USER = 93_605;
const REFUSAL_USER = 93_606;
const LOCAL_IDS = [ADMIN, BLOCKED_USER, STORE_USER, REFUSAL_USER];
const OAUTH_IDS = [GOOGLE_WA_USER, OLD_WA_USER];
const ALL_IDS = [...LOCAL_IDS, ...OAUTH_IDS];

const admin = () =>
  appRouter.createCaller({
    user: {
      id: ADMIN,
      name: "G4 admin",
      type: "local",
      role: "admin",
      plan: "free",
      staffUntil: Date.now() + 3_600_000,
    },
    req: new Request("http://localhost/api/trpc"),
    ip: "127.0.0.1",
  } as never);

const SETTING_KEYS = [
  userLimitKey({ id: BLOCKED_USER, type: "local" }),
  userRecordingLimitKey({ id: BLOCKED_USER, type: "local" }),
  recordingUsageResetKey({ id: BLOCKED_USER, type: "local" }),
  generalUsageResetKey({ id: BLOCKED_USER, type: "local" }),
  userLimitKey({ id: STORE_USER, type: "local" }),
  userRecordingLimitKey({ id: STORE_USER, type: "local" }),
  userLimitKey({ id: REFUSAL_USER, type: "local" }),
  userRecordingLimitKey({ id: REFUSAL_USER, type: "local" }),
  recordingUsageResetKey({ id: REFUSAL_USER, type: "local" }),
  generalUsageResetKey({ id: REFUSAL_USER, type: "local" }),
  "ai_off_parse",
];

async function clean() {
  await db.delete(whatsappMessages).where(inArray(whatsappMessages.userId, ALL_IDS));
  await db.delete(whatsappContacts).where(inArray(whatsappContacts.userId, ALL_IDS));
  await db.delete(captureDevices).where(inArray(captureDevices.userId, ALL_IDS));
  await db.delete(aiConsents).where(inArray(aiConsents.userId, ALL_IDS));
  await db.delete(recordingRequests).where(inArray(recordingRequests.userId, ALL_IDS));
  await db.delete(recordingUsageMonthly).where(inArray(recordingUsageMonthly.userId, ALL_IDS));
  await db.delete(storePurchases).where(inArray(storePurchases.userId, ALL_IDS));
  await db.delete(proSubscriptions).where(inArray(proSubscriptions.userId, ALL_IDS));
  await db.delete(userAnalytics).where(inArray(userAnalytics.userId, ALL_IDS));
  await db.delete(adminAuditLogs).where(eq(adminAuditLogs.adminId, ADMIN));
  await db.delete(systemSettings).where(inArray(systemSettings.key, SETTING_KEYS));
  await db.delete(localUsers).where(inArray(localUsers.id, LOCAL_IDS));
  await db.delete(users).where(inArray(users.id, OAUTH_IDS));
  invalidateSettingsCache();
  await cacheDel("admin:today").catch(() => {});
}

describe("console safeguards and procedure hygiene", () => {
  it("does not expose removed legacy staff procedures on appRouter", () => {
    const procedures = Object.keys(appRouter._def.procedures);
    for (const removed of [
      "analytics.getAllUserStats",
      "analytics.getDashboardStats",
      "localAuth.listUsers",
      "localAuth.deleteUser",
      "localAuth.updateRole",
      "session.listAll",
      "adminWhatsapp.getUsers",
      "pro.listSubscriptions",
    ]) {
      expect(procedures).not.toContain(removed);
    }
    expect(procedures).toContain("captureAdmin.timeline");
    expect(procedures).toContain("adminWhatsapp.getOpenConversations");
  });

  it("wires confirmations, separate limits, store protection, capture timeline, and open conversations in the UI", () => {
    const waPage = readFileSync(resolve("admin/src/pages/comms/WhatsApp.tsx"), "utf8");
    expect(waPage).toContain("confirmOtpOff");
    expect(waPage).toContain("getOpenConversations");
    expect(waPage).toContain("userId: selected.userId, userType: selected.userType");
    expect(waPage).toContain("admin_direct");

    const personPage = readFileSync(resolve("admin/src/pages/Person.tsx"), "utf8");
    expect(personPage).toContain("captureAdmin.timeline");
    expect(personPage).toContain("activeStoreSubscription");
    expect(personPage).toContain("clearTokenOverrides");
    expect(personPage).toContain('scope: "recording"');
    expect(personPage).toContain('scope: "general"');
    expect(personPage).toContain("رجّع لحد الباقة");
    expect(personPage).toContain("westernDigits");

    const todayPage = readFileSync(resolve("admin/src/pages/Today.tsx"), "utf8");
    expect(todayPage).toContain("اترفض النهارده");
  });
});

describeWithDatabase("admin console person controls, refusals, and WhatsApp replies", () => {
  beforeAll(async () => {
    await clean();
    await db.insert(localUsers).values([
      { id: ADMIN, name: "G4 admin", phone: "01000093601", password: "x", role: "admin", plan: "free" },
      { id: BLOCKED_USER, name: "Blocked person", phone: "01000093602", password: "x", role: "user", plan: "free", aiTokensUsed: 1500 },
      { id: STORE_USER, name: "Store subscriber", phone: "01000093603", password: "x", role: "user", plan: "ultra" },
      { id: REFUSAL_USER, name: "Refusal person", phone: "01000093606", password: "x", role: "user", plan: "free" },
    ] as never);
    await db.insert(users).values([
      { id: GOOGLE_WA_USER, unionId: `g4-${GOOGLE_WA_USER}`, name: "Google WA user", email: "g4_wa@example.invalid", plan: "free" },
      { id: OLD_WA_USER, unionId: `g4-${OLD_WA_USER}`, name: "Expired WA user", email: "g4_old@example.invalid", plan: "free" },
    ] as never);
  });

  afterAll(clean);

  it("resets smart recording usage along with general AI tokens and records refusals for person and home pages", async () => {
    const now = new Date();
    const day = businessDateKey(now);
    const month = day.slice(0, 7);
    await db.insert(recordingUsageMonthly).values({
      userId: BLOCKED_USER,
      userType: "local",
      month,
      requests: 350,
      chargedTokens: 500_000,
      reservedTokens: 0,
      currentDay: day,
      dailyRequests: 100,
    });
    await db.insert(captureDevices).values({
      userId: BLOCKED_USER,
      userType: "local",
      platform: "android",
      installationId: `g4-inst-${BLOCKED_USER}`,
      tokenHash: `g4-token-hash-${BLOCKED_USER}`.padEnd(64, "0"),
      appVersion: "1.4.0",
      health: { access: false, notifications: true, waiting: 0 },
      lastSeenAt: now,
    });

    await cacheDel("admin:today").catch(() => {});
    const owner = { id: BLOCKED_USER, type: "local" as const, plan: "free" };
    await expect(
      reserveRecording(owner, `g4-blocked-${Date.now()}`, {}, () => ({ reservedTokens: 100, plan: null }), now),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const beforeReset = await admin().adminConsole.person({ type: "local", id: BLOCKED_USER });
    expect(beforeReset).not.toBeNull();
    expect(beforeReset!.blockedReasons.map((r) => r.kind)).toEqual(
      expect.arrayContaining(["daily_recordings", "monthly_recordings", "recording_tokens", "capture_device_silent"]),
    );
    expect(beforeReset!.recordingRefusals.total).toBeGreaterThanOrEqual(1);

    await cacheDel("admin:today").catch(() => {});
    const today = await admin().adminConsole.today();
    expect(today.recordingRefusalsDay?.total ?? 0).toBeGreaterThanOrEqual(1);

    const timeline = await admin().captureAdmin.timeline({ userId: BLOCKED_USER, userType: "local" });
    expect(timeline.devices).toHaveLength(1);
    expect(timeline.devices[0].health).toMatchObject({ access: false });

    await admin().admin.resetUserTokens({ userId: BLOCKED_USER, userType: "local" });

    const afterReset = await admin().adminConsole.person({ type: "local", id: BLOCKED_USER });
    expect(afterReset!.recordingThisMonth.requests).toBe(0);
    expect(afterReset!.recordingThisMonth.daily).toBe(0);
    expect(afterReset!.recordingThisMonth.chargedTokens).toBe(0);
    expect(afterReset!.blockedReasons.map((r) => r.kind)).not.toContain("daily_recordings");
    expect(afterReset!.blockedReasons.map((r) => r.kind)).not.toContain("monthly_recordings");
    expect(afterReset!.blockedReasons.map((r) => r.kind)).not.toContain("recording_tokens");

    const freshSettings = await getSystemSettings();
    const reservation = await reserveRecording(
      owner,
      `g4-allowed-${Date.now()}`,
      freshSettings,
      () => ({ reservedTokens: 100, plan: "ok" }),
      now,
    );
    expect("lease" in reservation && reservation.lease).toBeTruthy();
  });

  it("keeps general and recording personal token limits separate, supports removal, and can clear on plan change", async () => {
    await admin().admin.setUserTokenLimit({
      userId: BLOCKED_USER,
      userType: "local",
      scope: "general",
      monthlyTokenLimit: 60_000,
    });
    const afterGeneralOnly = await admin().adminConsole.person({ type: "local", id: BLOCKED_USER });
    expect(afterGeneralOnly!.aiQuota.hasCustomLimit).toBe(true);
    expect(afterGeneralOnly!.aiQuota.customLimit).toBe(60_000);
    expect(afterGeneralOnly!.recordingThisMonth.hasCustomLimit).toBe(false);

    await admin().admin.setUserTokenLimit({
      userId: BLOCKED_USER,
      userType: "local",
      scope: "recording",
      monthlyTokenLimit: 75_000,
    });
    const withBoth = await admin().adminConsole.person({ type: "local", id: BLOCKED_USER });
    expect(withBoth!.recordingThisMonth.hasCustomLimit).toBe(true);
    expect(withBoth!.recordingThisMonth.customLimit).toBe(75_000);
    expect(withBoth!.recordingThisMonth.limits.tokens).toBe(75_000);
    expect(withBoth!.aiQuota.customLimit).toBe(60_000);

    await admin().admin.setUserTokenLimit({
      userId: BLOCKED_USER,
      userType: "local",
      scope: "recording",
      monthlyTokenLimit: null,
    });
    const afterRemove = await admin().adminConsole.person({ type: "local", id: BLOCKED_USER });
    expect(afterRemove!.recordingThisMonth.hasCustomLimit).toBe(false);
    expect(afterRemove!.aiQuota.hasCustomLimit).toBe(true);

    await admin().admin.setUserTokenLimit({
      userId: BLOCKED_USER,
      userType: "local",
      scope: "recording",
      monthlyTokenLimit: 80_000,
    });
    await admin().admin.updateUserPlanV2({
      userId: BLOCKED_USER,
      userType: "local",
      plan: "pro",
      durationDays: 30,
      clearTokenOverrides: true,
    });
    const upgraded = await admin().adminConsole.person({ type: "local", id: BLOCKED_USER });
    expect(upgraded!.plan).toBe("pro");
    expect(upgraded!.aiQuota.hasCustomLimit).toBe(false);
    expect(upgraded!.recordingThisMonth.hasCustomLimit).toBe(false);
    expect(upgraded!.recordingThisMonth.limits.tokens).toBeGreaterThanOrEqual(500_000);
  });

  it("refuses downgrading a person with an active store subscription and surfaces it on their page", async () => {
    const expiresAt = new Date(Date.now() + 30 * 86_400_000);
    await db.insert(storePurchases).values({
      userId: STORE_USER,
      userType: "local",
      store: "google_play",
      storeProductId: "ultra_monthly",
      originalTransactionId: `g4-sub-${STORE_USER}`,
      purchaseToken: "test-token",
      status: "active",
      isTest: false,
      expiresAt,
    });

    const person = await admin().adminConsole.person({ type: "local", id: STORE_USER });
    expect(person!.activeStoreSubscription).toMatchObject({
      store: "google_play",
      product: "ultra_monthly",
      plan: "ultra",
      status: "active",
    });

    await expect(
      admin().admin.updateUserPlanV2({ userId: STORE_USER, userType: "local", plan: "free" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      admin().admin.updateUserPlanV2({ userId: STORE_USER, userType: "local", plan: "pro" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("records recording_tokens refusals when planTokens throws ai_tokens, and surfaces ai_consent and ai_off_parse blockers", async () => {
    const now = new Date();
    const day = businessDateKey(now);
    const month = day.slice(0, 7);
    const owner = { id: REFUSAL_USER, type: "local" as const, plan: "free" };

    // 1. Positive remainder below one call's budget (49,500 / 50,000) -> planTokens throws ai_tokens.
    await db.insert(recordingUsageMonthly).values({
      userId: REFUSAL_USER,
      userType: "local",
      month,
      requests: 1,
      chargedTokens: 49_500,
      reservedTokens: 0,
      currentDay: day,
      dailyRequests: 1,
    });

    await expect(
      reserveRecording(
        owner,
        `g4-plan-tokens-${Date.now()}`,
        {},
        (remaining) => {
          assertAiBudgetRemaining({ limit: 50_000, used: 49_500, remaining, plan: "free", perRequestMax: 1_024 }, 2_000);
          return { reservedTokens: 2_000, plan: null };
        },
        now,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN", cause: { limitKind: "ai_tokens" } });

    const reserveRefusals = await db
      .select()
      .from(userAnalytics)
      .where(and(eq(userAnalytics.userId, REFUSAL_USER), eq(userAnalytics.event, "recording_refused")));
    expect(reserveRefusals).toHaveLength(1);
    expect(reserveRefusals[0].metadata).toMatchObject({ reason: "recording_tokens" });

    // 2. advanceRecording also records recording_tokens refusal when planTokens throws ai_tokens.
    const admitted = await reserveRecording(
      owner,
      `g4-advance-tokens-${Date.now()}`,
      {},
      () => ({ reservedTokens: 200, plan: null }),
      now,
    );
    expect("lease" in admitted && admitted.lease).toBeTruthy();
    if ("lease" in admitted && admitted.lease) {
      await expect(
        advanceRecording(admitted.lease, {}, 100, (remaining) => {
          assertAiBudgetRemaining({ limit: 50_000, used: 49_600, remaining, plan: "free", perRequestMax: 1_024 }, 2_000);
          return { reservedTokens: 2_000, plan: null };
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN", cause: { limitKind: "ai_tokens" } });
    }
    const afterAdvanceRefusals = await db
      .select()
      .from(userAnalytics)
      .where(and(eq(userAnalytics.userId, REFUSAL_USER), eq(userAnalytics.event, "recording_refused")));
    expect(afterAdvanceRefusals).toHaveLength(2);
    expect(afterAdvanceRefusals.every((r) => (r.metadata as { reason?: string })?.reason === "recording_tokens")).toBe(true);

    // 3. readSentence records feature_parse when limits.tokens === 0 (assertAiBudget throws feature_disabled).
    await db
      .insert(systemSettings)
      .values({ key: userRecordingLimitKey(owner), value: "0" })
      .onDuplicateKeyUpdate({ set: { value: "0" } });
    invalidateSettingsCache();
    await expect(
      readSentence(
        { user: owner, text: "دفعت 50 جنيه أكل", channel: "text" },
        { loadContext: async () => ({ today: day, weekday: "", wallets: [], people: [], businesses: [], rules: [], categories: [], goals: [], commitments: [], recent: [] } as never) },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN", cause: { limitKind: "feature_disabled" } });
    const afterZeroTokens = await db
      .select()
      .from(userAnalytics)
      .where(and(eq(userAnalytics.userId, REFUSAL_USER), eq(userAnalytics.event, "recording_refused")));
    expect(afterZeroTokens.some((r) => (r.metadata as { reason?: string })?.reason === "feature_parse")).toBe(true);
    await db.delete(systemSettings).where(eq(systemSettings.key, userRecordingLimitKey(owner)));
    invalidateSettingsCache();

    // 4. adminConsole.person surfaces ai_consent (off -> on) and global ai_off_parse === "true".
    const withoutConsent = await admin().adminConsole.person({ type: "local", id: REFUSAL_USER });
    expect(withoutConsent!.blockedReasons.map((r) => r.kind)).toContain("ai_consent");

    await setAiConsent(owner, true);
    const withConsent = await admin().adminConsole.person({ type: "local", id: REFUSAL_USER });
    expect(withConsent!.blockedReasons.map((r) => r.kind)).not.toContain("ai_consent");
    expect(withConsent!.blockedReasons.map((r) => r.kind)).not.toContain("feature_parse");

    await db
      .insert(systemSettings)
      .values({ key: "ai_off_parse", value: "true" })
      .onDuplicateKeyUpdate({ set: { value: "true" } });
    invalidateSettingsCache();
    try {
      const globalOff = await admin().adminConsole.person({ type: "local", id: REFUSAL_USER });
      expect(globalOff!.blockedReasons.map((r) => r.kind)).toContain("feature_parse");
    } finally {
      await db.delete(systemSettings).where(eq(systemSettings.key, "ai_off_parse"));
      invalidateSettingsCache();
    }
  });

  it("lists open 24-hour WhatsApp conversations and replies to linked Google accounts", async () => {
    const now = Date.now();
    await db.insert(whatsappContacts).values([
      // Insert the stale row first with the same waNumber to verify deterministic ordering picks the active row.
      {
        userId: OLD_WA_USER,
        userType: "oauth",
        waNumber: "201000093699",
        lastInboundAt: new Date(now - 48 * 60 * 60 * 1000),
      },
      {
        userId: GOOGLE_WA_USER,
        userType: "oauth",
        waNumber: "201000093699",
        lastInboundAt: new Date(now - 60 * 60 * 1000),
      },
    ]);

    const open = await admin().adminWhatsapp.getOpenConversations();
    expect(open.some((row) => row.userType === "oauth" && row.userId === GOOGLE_WA_USER && row.maskedPhone === "***3699" && row.canSend)).toBe(true);
    expect(open.some((row) => row.userId === OLD_WA_USER)).toBe(false);

    const prevToken = env.WHATSAPP_CLOUD_ACCESS_TOKEN;
    const prevPhoneId = env.WHATSAPP_CLOUD_PHONE_NUMBER_ID;
    let waSeq = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ messages: [{ id: `wamid.g4.test.${++waSeq}` }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    (env as Record<string, string | undefined>).WHATSAPP_CLOUD_ACCESS_TOKEN = "test-wa-token";
    (env as Record<string, string | undefined>).WHATSAPP_CLOUD_PHONE_NUMBER_ID = "123456789";

    try {
      const byAccount = await admin().adminWhatsapp.sendDirectMessage({
        userId: GOOGLE_WA_USER,
        userType: "oauth",
        text: "أهلاً بيك",
      });
      expect(byAccount.success).toBe(true);

      const byPhone = await admin().adminWhatsapp.sendDirectMessage({
        phone: "01000093699",
        text: "رد بالرقم",
      });
      expect(byPhone.success).toBe(true);

      await expect(
        admin().adminWhatsapp.sendDirectMessage({
          userId: OLD_WA_USER,
          userType: "oauth",
          text: "متأخر",
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });

      const saved = await db
        .select()
        .from(whatsappMessages)
        .where(and(eq(whatsappMessages.userId, GOOGLE_WA_USER), eq(whatsappMessages.userType, "oauth")));
      expect(saved).toHaveLength(2);
    } finally {
      fetchSpy.mockRestore();
      (env as Record<string, string | undefined>).WHATSAPP_CLOUD_ACCESS_TOKEN = prevToken;
      (env as Record<string, string | undefined>).WHATSAPP_CLOUD_PHONE_NUMBER_ID = prevPhoneId;
    }
  });
});
