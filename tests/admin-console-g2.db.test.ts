/**
 * DB integration tests for admin console cost scopes, settings validation,
 * deterministic reports when AI analysis is off, key error deduplication,
 * duplicate connector slug numbering, and query index usage.
 * Uses dedicated account IDs 88_4xx.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import {
  adminAuditLogs,
  aiConsents,
  aiProviders,
  aiTokenLedgers,
  apiKeyErrors,
  captureAiDays,
  expenses,
  localUsers,
  recordingActivityDaily,
  recordingSourceDaily,
  systemSettings,
  userProfiles,
} from "../db/schema";
import { db } from "../api/queries/connection";
import { setAiConsent } from "../api/lib/ai-consent";
import { cacheDel } from "../api/lib/redis-client";
import { invalidateSettingsCache } from "../api/lib/settings-cache";
import { businessDateKey, startOfBusinessDay } from "../api/lib/app-time";
import { logApiKeyError, resolveApiKeyError } from "../api/lib/error-logger";
import { installProviderHealthReporter, resetProviderHealthThrottle } from "../api/lib/provider-health";
import { setKeyErrorReporter } from "../api/lib/llm-router";
import { adminGrowthSourcesQuery, computeCairoCohorts } from "../api/admin-console-router";
import { insertLedgerEntriesInTx } from "../api/services/ledger-writer";
import { purgeUserData } from "../api/services/user-purge-service";
import { appRouter } from "../api/router";

const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const ADMIN = 88_401;
const USER_FREE = 88_402;
const USER_REC_TODAY = 88_403;
const USER_REC_OLD = 88_404;
const ALL_IDS = [ADMIN, USER_FREE];
const ACTIVITY_IDS = [USER_REC_TODAY, USER_REC_OLD];
const SETTINGS_TOUCHED = [
  "ai_daily_cost_cap_usd",
  "capture_ai_daily_cost_cap_usd",
  "voice_daily_global_cost_cap_usd",
  "free_daily_limit",
  "usd_to_egp_rate",
  "free_ai_analysis",
];

const callerAs = (user: { id: number; role: "admin" | "user"; plan: "free" | "pro" | "ultra" }) =>
  appRouter.createCaller({
    user: {
      id: user.id,
      name: `G2 ${user.id}`,
      type: "local",
      role: user.role,
      plan: user.plan,
      ...(user.role === "admin" ? { staffUntil: Date.now() + 3_600_000 } : {}),
    },
    req: new Request("http://localhost/api/trpc"),
    ip: "127.0.0.1",
  } as never);

const admin = () => callerAs({ id: ADMIN, role: "admin", plan: "ultra" });
const freeUser = () => callerAs({ id: USER_FREE, role: "user", plan: "free" });

async function clean() {
  await db.delete(aiTokenLedgers).where(inArray(aiTokenLedgers.userId, ALL_IDS));
  await db.delete(aiConsents).where(inArray(aiConsents.userId, ALL_IDS));
  await db.delete(apiKeyErrors).where(eq(apiKeyErrors.provider, "g2-test-prov"));
  await db.delete(aiProviders).where(like(aiProviders.slug, "g2-dup%"));
  await db.delete(captureAiDays).where(eq(captureAiDays.day, businessDateKey(new Date())));
  await db.delete(userProfiles).where(inArray(userProfiles.userId, ALL_IDS));
  await db.delete(adminAuditLogs).where(eq(adminAuditLogs.adminId, ADMIN));
  await db.delete(systemSettings).where(inArray(systemSettings.key, SETTINGS_TOUCHED));
  await db.delete(localUsers).where(inArray(localUsers.id, ALL_IDS));
  invalidateSettingsCache();
  await cacheDel("admin:today");
}

describeWithDatabase("admin console g2 fixes", () => {
  beforeAll(async () => {
    await clean();
    await db.insert(localUsers).values([
      { id: ADMIN, name: "G2 Admin", phone: "01000088401", password: "x", role: "admin", plan: "ultra" },
      { id: USER_FREE, name: "G2 Free", phone: "01000088402", password: "x", role: "user", plan: "free" },
    ] as never);
    await setAiConsent({ id: USER_FREE, type: "local" }, true);
  });
  afterAll(clean);

  it("separates general, bank-message, and voice AI costs against their own caps on today", async () => {
    const todayDay = businessDateKey(new Date());
    const now = new Date();
    await db.insert(systemSettings).values([
      { key: "ai_daily_cost_cap_usd", value: "50" },
      { key: "capture_ai_daily_cost_cap_usd", value: "60" },
      { key: "voice_daily_global_cost_cap_usd", value: "25" },
    ]).onDuplicateKeyUpdate({ set: { value: "50" } });
    await db.update(systemSettings).set({ value: "60" }).where(eq(systemSettings.key, "capture_ai_daily_cost_cap_usd"));
    await db.update(systemSettings).set({ value: "25" }).where(eq(systemSettings.key, "voice_daily_global_cost_cap_usd"));
    invalidateSettingsCache();
    await cacheDel("admin:today");
    const before = await admin().adminConsole.today();

    await db.insert(captureAiDays).values({ day: todayDay, costUsd: "45.00000000", freeCostUsd: "0.00000000" });
    await db.insert(aiTokenLedgers).values([
      {
        traceId: `g2-chat-${Date.now()}`,
        userId: USER_FREE,
        userType: "local",
        billingPeriod: todayDay.slice(0, 7),
        channel: "chat",
        providerSlug: "gemini",
        modelId: "gemini-3.5-flash-lite",
        costUsd: "1.00000000",
        costEgp: "48.500000",
        createdAt: now,
      },
      {
        traceId: `g2-capture-${Date.now()}`,
        userId: USER_FREE,
        userType: "local",
        billingPeriod: todayDay.slice(0, 7),
        channel: "capture",
        providerSlug: "gemini",
        modelId: "gemini-3.5-flash-lite",
        costUsd: "45.00000000",
        costEgp: "2182.500000",
        createdAt: now,
      },
      {
        traceId: `g2-voice-${Date.now()}`,
        userId: USER_FREE,
        userType: "local",
        billingPeriod: todayDay.slice(0, 7),
        channel: "voice_call",
        providerSlug: "gemini",
        modelId: "gemini-4-live",
        costUsd: "3.00000000",
        costEgp: "145.500000",
        createdAt: now,
      },
    ]);

    await cacheDel("admin:today");
    const t = await admin().adminConsole.today();
    expect((t.aiCostToday ?? 0) - (before.aiCostToday ?? 0)).toBeCloseTo(1, 4);
    expect(t.aiDailyCapUsd).toBe(50);
    expect((t.captureCostToday ?? 0) - (before.captureCostToday ?? 0)).toBeCloseTo(45, 4);
    expect(t.captureDailyCapUsd).toBe(60);
    expect((t.voiceCostToday ?? 0) - (before.voiceCostToday ?? 0)).toBeCloseTo(3, 4);
    expect(t.voiceDailyCapUsd).toBe(25);
  });

  it("refuses malformed setting values atomically and normalizes Arabic-Indic digits", async () => {
    await expect(admin().admin.updateSettings({ ai_daily_cost_cap_usd: "$50" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(admin().admin.updateSettings({ free_daily_limit: "abc", usd_to_egp_rate: "49" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(admin().admin.updateSettings({ usd_to_egp_rate: "xx" })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // Arabic digits are normalized and stored as standard Western digits.
    await admin().admin.updateSettings({ ai_daily_cost_cap_usd: "٥٠", free_daily_limit: "١٥" });
    const [cap] = await db.select().from(systemSettings).where(eq(systemSettings.key, "ai_daily_cost_cap_usd"));
    const [lim] = await db.select().from(systemSettings).where(eq(systemSettings.key, "free_daily_limit"));
    expect(cap.value).toBe("50");
    expect(lim.value).toBe("15");
  });

  it("keeps deterministic comparison and yearly summary working when free_ai_analysis is false", async () => {
    await admin().admin.updateSettings({ free_ai_analysis: "false" });
    const cmp = await freeUser().ai.compareMonths({ month1: "2026-10", month2: "2026-11" });
    expect(cmp.model).toBe("semantic-deterministic");
    const yearly = await freeUser().ai.generateYearlyInsights({ year: "2026" });
    expect(yearly.model).toBe("semantic-deterministic");
    await expect(freeUser().ai.generateMonthlyInsights({ month: "2026-11" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await admin().admin.updateSettings({ free_ai_analysis: "true" });
  });

  it("deduplicates api_key_errors to one row per provider key per hour and surfaces it on today", async () => {
    const before = (await admin().adminConsole.today()).unresolvedKeyErrors ?? 0;
    const err = Object.assign(new Error("invalid api key"), { status: 401 });
    await logApiKeyError("g2-test-prov", "g2-test-prov:m1", err);
    await logApiKeyError("g2-test-prov", "g2-test-prov:m1", err);

    const rows = await db
      .select()
      .from(apiKeyErrors)
      .where(and(eq(apiKeyErrors.provider, "g2-test-prov"), eq(apiKeyErrors.keyLabel, "g2-test-prov:m1")));
    expect(rows).toHaveLength(1);
    expect(rows[0].errorType).toBe("invalid_key");
    const after = (await admin().adminConsole.today()).unresolvedKeyErrors ?? 0;
    expect(after - before).toBe(1);
  });

  it("numbers duplicate connector slugs so a second key of the same service succeeds", async () => {
    const first = await admin().admin.addAiProvider({
      slug: "g2-dup",
      displayName: "G2 Gemini",
      protocol: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: "test-key-1",
      priority: 10,
    });
    const second = await admin().admin.addAiProvider({
      slug: "g2-dup",
      displayName: "G2 Gemini",
      protocol: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: "test-key-2",
      priority: 10,
    });
    expect(first.slug).toBe("g2-dup");
    expect(second.slug).toBe("g2-dup-2");
    const [secondRow] = await db.select().from(aiProviders).where(eq(aiProviders.id, second.id));
    expect(secondRow.displayName).toBe("G2 Gemini (2)");
  });

  it("returns planCounts across local accounts", async () => {
    const counts = await admin().adminConsole.planCounts();
    expect(counts.free).toBeGreaterThanOrEqual(1);
    expect(counts.ultra).toBeGreaterThanOrEqual(1);
  });

  it("reports captureDailyCapUsd as null when the setting is corrupted instead of zero", async () => {
    await db
      .insert(systemSettings)
      .values({ key: "capture_ai_daily_cost_cap_usd", value: "corrupted" })
      .onDuplicateKeyUpdate({ set: { value: "corrupted" } });
    invalidateSettingsCache();
    const t = await admin().adminConsole.today();
    expect(t.captureDailyCapUsd).toBeNull();
    await db.update(systemSettings).set({ value: "50" }).where(eq(systemSettings.key, "capture_ai_daily_cost_cap_usd"));
    invalidateSettingsCache();
  });

  it("logs a new error immediately after an earlier one in the same hour is resolved", async () => {
    const err = Object.assign(new Error("invalid api key"), { status: 401 });
    await db.delete(apiKeyErrors).where(eq(apiKeyErrors.provider, "g2-test-prov"));
    await logApiKeyError("g2-test-prov", "g2-test-prov", err);
    const first = await db.select().from(apiKeyErrors).where(eq(apiKeyErrors.provider, "g2-test-prov"));
    expect(first).toHaveLength(1);
    await resolveApiKeyError(first[0].id);
    await logApiKeyError("g2-test-prov", "g2-test-prov", err);
    const second = await db.select().from(apiKeyErrors).where(eq(apiKeyErrors.provider, "g2-test-prov"));
    expect(second).toHaveLength(2);
    expect(second.filter((r) => !r.resolved)).toHaveLength(1);
  });

  it("handles 50-char duplicate connector slugs across 3+ additions", async () => {
    const longSlug = `g2-dup-${"x".repeat(43)}`; // 50 chars
    expect(longSlug.length).toBe(50);
    const a = await admin().admin.addAiProvider({
      slug: longSlug,
      displayName: "G2 Long",
      protocol: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: "k1",
      priority: 10,
    });
    const b = await admin().admin.addAiProvider({
      slug: longSlug,
      displayName: "G2 Long",
      protocol: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: "k2",
      priority: 10,
    });
    const c = await admin().admin.addAiProvider({
      slug: longSlug,
      displayName: "G2 Long",
      protocol: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: "k3",
      priority: 10,
    });
    expect(new Set([a.slug, b.slug, c.slug]).size).toBe(3);
    expect(a.slug.length).toBeLessThanOrEqual(50);
    expect(b.slug.length).toBeLessThanOrEqual(50);
    expect(c.slug.length).toBeLessThanOrEqual(50);
  });

  it("dedupes provider-health key errors per connector slug rather than per model", async () => {
    await db.delete(apiKeyErrors).where(eq(apiKeyErrors.provider, "g2-test-prov"));
    resetProviderHealthThrottle();
    installProviderHealthReporter();
    try {
      const { executeLlmChain, resetCircuitBreakers } = await import("../api/lib/llm-router");
      const ssrf = await import("../api/lib/ssrf-guard");
      const ssrfSpy = vi.spyOn(ssrf, "assertSafePublicHttpsUrl").mockResolvedValue(undefined);
      resetCircuitBreakers();
      const origFetch = globalThis.fetch;
      try {
        globalThis.fetch = async () => new Response("invalid api key", { status: 401 });
        await executeLlmChain(
          [{ slug: "g2-test-prov", protocol: "openai", baseUrl: "https://api.example.invalid/v1", apiKey: "bad", model: "model-a", priority: 1 }],
          { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 16 },
        ).catch(() => {});
        await executeLlmChain(
          [{ slug: "g2-test-prov", protocol: "openai", baseUrl: "https://api.example.invalid/v1", apiKey: "bad", model: "model-b", priority: 1 }],
          { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 16 },
        ).catch(() => {});
        // Give fire-and-forget DB inserts a moment to land.
        await new Promise((r) => setTimeout(r, 150));
        const rows = await db.select().from(apiKeyErrors).where(eq(apiKeyErrors.provider, "g2-test-prov"));
        expect(rows).toHaveLength(1);
        expect(rows[0].keyLabel).toBe("g2-test-prov");
      } finally {
        ssrfSpy.mockRestore();
        globalThis.fetch = origFetch;
        resetCircuitBreakers();
      }
    } finally {
      setKeyErrorReporter(() => {});
      resetProviderHealthThrottle();
    }
  });

  it("uses api_key_errors_resolved_idx for unresolved counts and executes the balanced growth sources query", async () => {
    const explainRaw = await db.execute(
      sql`EXPLAIN SELECT COUNT(*) FROM api_key_errors WHERE resolved = false`,
    );
    const explainRows = (Array.isArray(explainRaw) ? explainRaw[0] : explainRaw) as Array<Record<string, unknown>>;
    expect(explainRows[0]?.key).toBe("api_key_errors_resolved_idx");
    expect(String(explainRows[0]?.Extra ?? "")).toContain("Using index");

    const fromDay = businessDateKey(new Date(Date.now() - 30 * 86_400_000));
    const res = await db.execute(adminGrowthSourcesQuery(fromDay));
    expect(Array.isArray(res)).toBe(true);
  });

  it("counts today, yesterday, growth sources, and activation by Cairo recording day rather than entry date, and purges activity rows", async () => {
    const now = new Date();
    const todayStart = startOfBusinessDay(now);
    const noonMs = todayStart.getTime() + 12 * 3_600_000;
    const todayDay = businessDateKey(new Date(noonMs));
    const yesterday = new Date(noonMs - 86_400_000);
    const thirtyDaysAgoDay = businessDateKey(new Date(noonMs - 30 * 86_400_000));
    const twentyDaysLater = new Date(noonMs + 20 * 86_400_000);
    const uniqueSource = "g2_rec_src";

    const cleanActivity = async () => {
      await db.delete(expenses).where(inArray(expenses.userId, ACTIVITY_IDS));
      await db.delete(recordingActivityDaily).where(inArray(recordingActivityDaily.userId, ACTIVITY_IDS));
      await db.delete(recordingSourceDaily).where(eq(recordingSourceDaily.source, uniqueSource));
      await db.delete(localUsers).where(inArray(localUsers.id, ACTIVITY_IDS));
      await cacheDel("admin:today");
      await cacheDel(`admin:growth:${todayDay}:7`);
    };

    await cleanActivity();
    try {
      await db.insert(localUsers).values([
        { id: USER_REC_TODAY, name: "Rec Today", phone: "01000088403", password: "x", role: "user", plan: "free", createdAt: now },
        { id: USER_REC_OLD, name: "Rec Old", phone: "01000088404", password: "x", role: "user", plan: "free", createdAt: new Date(noonMs - 30 * 86_400_000) },
      ] as never);

      // Baseline before adding our two synthetic accounts.
      await cacheDel("admin:today");
      const baseline = await admin().adminConsole.today();

      // Person 1 records TODAY with a transaction date set to YESTERDAY.
      await db.transaction((tx) =>
        insertLedgerEntriesInTx(tx, { userId: USER_REC_TODAY, userType: "local" }, [
          {
            type: "expense",
            amount: 120,
            category: "طعام ومطاعم",
            subCategory: "عام",
            description: "عشاء أمس",
            source: uniqueSource,
            date: yesterday,
            direction: "outgoing",
            parsedMetadata: {},
          },
        ]),
      );

      // Person 2 has an entry dated 20 days in the FUTURE, recorded 30 days AGO.
      await db.insert(expenses).values({
        userId: USER_REC_OLD,
        userType: "local",
        type: "expense",
        amount: "90.00",
        category: "طعام ومطاعم",
        subCategory: "عام",
        description: "عملية مستقبلية",
        source: uniqueSource,
        date: twentyDaysLater,
        createdAt: new Date(noonMs - 30 * 86_400_000),
      } as never);
      await db.insert(recordingActivityDaily).values({
        day: thirtyDaysAgoDay,
        userType: "local",
        userId: USER_REC_OLD,
      });

      await cacheDel("admin:today");
      const after = await admin().adminConsole.today();
      expect(after.recordedToday).toBe((baseline.recordedToday ?? 0) + 1);
      expect(after.recordedYesterday).toBe(baseline.recordedYesterday ?? 0);

      await cacheDel(`admin:growth:${todayDay}:7`);
      const growth = await admin().adminConsole.growth({ days: 7 });
      const src = growth.sources.find((s) => s.source === uniqueSource);
      expect(src?.count).toBe(1);
      const todayRow = growth.daily[growth.daily.length - 1];
      expect(todayRow.activated).toBeGreaterThanOrEqual(1);

      // Account purge removes recording_activity_daily rows for the deleted account.
      await db.transaction((tx) => purgeUserData(tx as never, USER_REC_TODAY, "local"));
      const leftover = await db
        .select()
        .from(recordingActivityDaily)
        .where(and(eq(recordingActivityDaily.userId, USER_REC_TODAY), eq(recordingActivityDaily.userType, "local")));
      expect(leftover).toHaveLength(0);
    } finally {
      await cleanActivity();
    }
  });

  it("buckets Cairo-midnight rollovers (22:30Z) into the Cairo cohort day with age 0", () => {
    // 2026-01-11 is Cairo Sunday; 2026-01-10T22:30:00Z is 2026-01-11 00:30 Cairo (next calendar day).
    const cohortStart = startOfBusinessDay(new Date("2026-01-04T12:00:00Z"));
    const signupUtc = new Date("2026-01-10T22:30:00Z"); // 2026-01-11 00:30 Cairo -> cohort week 1
    const cohorts = computeCairoCohorts(
      [{ id: 1, userType: "local", createdAt: signupUtc }],
      new Map([["local:1", ["2026-01-11"]]]),
      cohortStart,
      "2026-01-25",
    );
    expect(cohorts).toHaveLength(1);
    expect(cohorts[0].size).toBe(1);
    expect(cohorts[0].weekStart).toBe(startOfBusinessDay(new Date("2026-01-11T12:00:00Z")).toISOString());
    expect(cohorts[0].weeks[0]).toBe(100);
    expect(cohorts[0].weeks[1]).toBe(0);
  });
});
