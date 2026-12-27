/**
 * End-to-end database tests for admin observability, monthly economics, clarification paging/retention,
 * capture source pausing, and bulk undo safety (against migrated MySQL + Redis).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  adminAuditLogs,
  aiCostMonthly,
  aiModels,
  aiProviders,
  aiTokenLedgers,
  captureDevices,
  captureEvents,
  captureSignals,
  captureSources,
  expenseDailyRollups,
  expenses,
  inAppNotifications,
  localUsers,
  pendingClarifications,
  storePurchases,
  systemSettings,
  userProfiles,
  whatsappMessages,
} from "../db/schema";
import { db } from "../api/queries/connection";
import { invalidateSettingsCache } from "../api/lib/settings-cache";
import { recordAiLedger, recordModelCalls } from "../api/lib/ai-ledger";
import { getCaptureCatalog, sourceForSender, syncCaptureSeed } from "../api/lib/capture/catalog";
import { autoPolicyOf, mayRecordAlone, newSignalReading } from "../api/lib/capture/intake";
import { BULK_UNDO_MAX, runCaptureBreaker } from "../api/lib/capture/operations";
import { insertLedgerEntriesInTx, updateLedgerEntry } from "../api/services/ledger-writer";
import { watchOperations } from "../api/services/admin-alerts";
import { runDataRetentionJob } from "../api/jobs/data-retention-job";
import { appRouter } from "../api/router";
import { businessDateKey } from "../api/lib/app-time";

const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const ADMIN = 88_700;
const USER_A = 88_701;
const USER_B = 88_702;
const USER_C = 88_703;
const USER_D = 88_704;
const USER_E = 88_705;
const USER_F = 88_706;
const ALL_IDS = [ADMIN, USER_A, USER_B, USER_C, USER_D, USER_E, USER_F];

const admin = () =>
  appRouter.createCaller({
    user: { id: ADMIN, name: "Ops Admin", type: "local", role: "admin", plan: "ultra" },
    req: new Request("http://localhost/api/trpc"),
    ip: "127.0.0.1",
  } as never);

const SETTINGS_KEYS = ["capture_paused_sources", "capture_breaker_since", "capture_financial_version"];

async function clean() {
  for (const table of [
    aiTokenLedgers,
    aiCostMonthly,
    pendingClarifications,
    captureEvents,
    captureSignals,
    captureDevices,
    expenses,
    expenseDailyRollups,
    inAppNotifications,
    storePurchases,
    userProfiles,
    whatsappMessages,
  ]) {
    await db.delete(table).where(inArray(table.userId as never, ALL_IDS));
  }
  await db.update(captureSources).set({ status: "active" }).where(eq(captureSources.slug, "cib"));
  await db.delete(aiModels).where(eq(aiModels.modelId, "test-unpriced-model-88700"));
  await db.delete(aiProviders).where(eq(aiProviders.slug, "test-provider-88700"));
  await db.delete(adminAuditLogs).where(eq(adminAuditLogs.adminId, ADMIN));
  await db.delete(systemSettings).where(inArray(systemSettings.key, SETTINGS_KEYS));
  await db.delete(localUsers).where(inArray(localUsers.id, ALL_IDS));
  invalidateSettingsCache();
}

describeWithDatabase("admin console observability, economics, clarifications, and bulk undo", () => {
  beforeAll(async () => {
    await clean();
    await syncCaptureSeed();
    await db.insert(systemSettings).values({ key: "capture_financial_version", value: "cashflow-v1" }).onDuplicateKeyUpdate({ set: { value: "cashflow-v1" } });
    invalidateSettingsCache();
    await db.insert(localUsers).values(
      ALL_IDS.map((id, idx) => ({
        id,
        name: `Test User ${id}`,
        phone: `010000${String(id)}`,
        password: "x",
        role: idx === 0 ? "admin" : "user",
        plan: "pro",
      })) as never,
    );
  });

  afterAll(clean);

  it("counts zero-token refused calls and status-0 timeouts as failures, lists them, and alerts admins", async () => {
    const before = await admin().adminConsole.today();
    const user = { id: USER_A, type: "local" };
    const base = { slug: "gemini", model: "gemini-3.5-flash-lite", ok: false as const, promptTokens: 0, completionTokens: 0 };
    const outage = [
      { ...base, failure: "rate_limited" as const, status: 429, latencyMs: 200 },
      { ...base, failure: "server" as const, status: 503, latencyMs: 300 },
      { ...base, failure: "auth" as const, status: 401, latencyMs: 150 },
      { ...base, failure: "timeout" as const, latencyMs: 8000 },
    ];
    for (let i = 0; i < 5; i++) recordModelCalls(user, "business", outage, { model: null, tokens: 0 });
    for (let i = 0; i < 10; i++) {
      await recordAiLedger({
        userId: USER_A,
        userType: "local",
        channel: "parse",
        providerSlug: "gemini",
        modelId: "gemini-3.5-flash-lite",
        promptTokens: 900,
        completionTokens: 0,
        latencyMs: 8000,
        httpStatus: 0,
        finishReason: "timeout",
      });
    }
    for (let i = 0; i < 5; i++) {
      await recordAiLedger({
        userId: USER_A,
        userType: "local",
        channel: "chat",
        providerSlug: "gemini",
        modelId: "gemini-3.5-flash-lite",
        promptTokens: 200,
        completionTokens: 100,
        latencyMs: 400,
      });
    }
    // Let the fire-and-forget inserts from recordModelCalls settle.
    await vi.waitFor(async () => {
      const [{ n }] = await db
        .select({ n: sql<number>`COUNT(*)` })
        .from(aiTokenLedgers)
        .where(and(eq(aiTokenLedgers.userId, USER_A), eq(aiTokenLedgers.userType, "local")));
      expect(Number(n)).toBe(35);
    });

    const after = await admin().adminConsole.today();
    expect((after.callsHour ?? 0) - (before.callsHour ?? 0)).toBe(35);
    expect((after.failedCallsHour ?? 0) - (before.failedCallsHour ?? 0)).toBe(30);

    const failedList = await admin().adminConsole.aiCalls({
      days: 1,
      failedOnly: true,
      person: { type: "local", id: USER_A },
      page: 1,
    });
    expect(failedList.rows).toHaveLength(30);
    expect(failedList.rows.every((r) => r.outcome !== "ok")).toBe(true);
    expect(failedList.byModel[0]?.failed).toBe(30);

    const notified: Array<{ title: string; key?: string }> = [];
    const watched = await watchOperations(new Date(), async (title, _body, key) => {
      notified.push({ title, key });
      return 1;
    });
    expect(watched.sent).toContain("ai-failures");
    expect(notified.some((n) => n.key === "ai-failures")).toBe(true);
  });

  it("refuses activating an unpriced model and surfaces unpriced calls on the home page", async () => {
    const [prov] = await db.insert(aiProviders).values({
      slug: "test-provider-88700",
      displayName: "Test Provider",
      protocol: "openai",
      baseUrl: "https://example.invalid/v1",
      apiKeyEncrypted: "plain-test-key",
      priority: 99,
      isActive: true,
    });
    const providerId = Number((prov as { insertId: number }).insertId);

    await expect(
      admin().aiSetup.saveModel({
        providerId,
        modelId: "test-unpriced-model-88700",
        displayName: "Unpriced Active",
        purposes: ["chat"],
        allowedTiers: ["free"],
        inputPricePer1M: 0,
        outputPricePer1M: 0,
        cachedPricePer1M: 0,
        supportsReasoning: false,
        isActive: true,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // Inactive model with 0/0 is allowed as a draft.
    const saved = await admin().aiSetup.saveModel({
      providerId,
      modelId: "test-unpriced-model-88700",
      displayName: "Unpriced Draft",
      purposes: [],
      allowedTiers: ["free"],
      inputPricePer1M: 0,
      outputPricePer1M: 0,
      cachedPricePer1M: 0,
      supportsReasoning: false,
      isActive: false,
    });
    expect(saved.id).toBeGreaterThan(0);

    const before = await admin().adminConsole.today();
    await recordAiLedger({
      userId: USER_B,
      userType: "local",
      channel: "chat",
      providerSlug: "fireworks",
      modelId: "accounts/fireworks/models/no-price-88700",
      promptTokens: 400,
      completionTokens: 150,
    });
    const after = await admin().adminConsole.today();
    expect((after.unpricedCallsDay ?? 0) - (before.unpricedCallsDay ?? 0)).toBe(1);

    const calls = await admin().adminConsole.aiCalls({ days: 1, person: { type: "local", id: USER_B }, page: 1 });
    expect(calls.rows[0]?.priced).toBe(false);
  });

  it("reports monthly economics from ai_cost_monthly plus unrolled ledger rows without double-counting", async () => {
    const pastPeriod = "2025-11";
    const pastDate = new Date("2025-11-15T12:00:00Z");

    await db.insert(aiCostMonthly).values([
      {
        userId: USER_A,
        userType: "local",
        billingPeriod: pastPeriod,
        channel: "parse",
        providerSlug: "gemini",
        modelId: "gemini-3.5-flash-lite",
        totalTokens: 1000,
        promptTokens: 700,
        completionTokens: 300,
        costUsd: "1.25000000",
        costEgp: "62.500000",
        callCount: 10,
      },
      {
        userId: USER_A,
        userType: "local",
        billingPeriod: pastPeriod,
        channel: "capture",
        providerSlug: "gemini",
        modelId: "gemini-3.5-flash-lite",
        totalTokens: 500,
        promptTokens: 400,
        completionTokens: 100,
        costUsd: "0.75000000",
        costEgp: "37.500000",
        callCount: 5,
      },
    ]);

    // Already rolled up (must NOT be double-counted) + not yet rolled up (must be added).
    await db.insert(aiTokenLedgers).values([
      {
        traceId: `rolled-88700-${Date.now()}-1`,
        userId: USER_A,
        userType: "local",
        billingPeriod: pastPeriod,
        channel: "parse",
        providerSlug: "gemini",
        modelId: "gemini-3.5-flash-lite",
        promptTokens: 700,
        completionTokens: 300,
        totalTokens: 1000,
        costUsd: "1.25000000",
        costEgp: "62.500000",
        metadata: { rolled_up: "true", priced: true },
        createdAt: pastDate,
      },
      {
        traceId: `live-88700-${Date.now()}-2`,
        userId: USER_A,
        userType: "local",
        billingPeriod: pastPeriod,
        channel: "voice_call",
        providerSlug: "gemini",
        modelId: "gemini-3.8-live",
        promptTokens: 100,
        completionTokens: 50,
        totalTokens: 150,
        costUsd: "0.50000000",
        costEgp: "25.000000",
        metadata: { priced: true },
        createdAt: pastDate,
      },
    ]);

    await db.insert(expenseDailyRollups).values({
      userId: USER_A,
      userType: "local",
      businessId: 0,
      day: "2025-11-15",
      expense: "100.00",
      txnCount: 2,
    });
    await db.insert(whatsappMessages).values([
      { userId: USER_A, userType: "local", purpose: "report", status: "delivered", billable: true, sentAt: pastDate, createdAt: pastDate },
      { userId: USER_A, userType: "local", purpose: "reminder", status: "delivered", billable: true, sentAt: pastDate, createdAt: pastDate },
    ]);
    await db.insert(storePurchases).values({
      userId: USER_A,
      userType: "local",
      store: "google_play",
      storeProductId: "pro_monthly",
      originalTransactionId: `econ-${USER_A}`,
      purchaseToken: "tok",
      status: "expired",
      createdAt: new Date("2025-11-01T10:00:00Z"),
      expiresAt: new Date("2025-12-01T10:00:00Z"),
    });

    const beforeRetention = await admin().adminConsole.monthlyEconomics({ limit: 24 });
    const row = beforeRetention.months.find((m) => m.period === pastPeriod)!;
    expect(row).toBeDefined();
    expect(row.aiTotalUsd).toBeCloseTo(2.5, 5);
    expect(row.aiByKind).toEqual({ recordingUsd: 1.25, captureUsd: 0.75, voiceUsd: 0.5, otherUsd: 0 });
    expect(row.whatsappBilled).toBeGreaterThanOrEqual(2);
    expect(row.activePeople).toBeGreaterThanOrEqual(1);
    expect(row.revenueEgp).toBeGreaterThan(0);
    expect(row.aiCostPerActiveUsd).toBeGreaterThan(0);

    // Retention rolls up the unrolled 2025-11 voice_call row with its channel and deletes the raw rows; sum stays 2.50.
    await runDataRetentionJob({ dryRun: false });
    const afterRetention = await admin().adminConsole.monthlyEconomics({ limit: 24 });
    const afterRow = afterRetention.months.find((m) => m.period === pastPeriod)!;
    expect(afterRow.aiTotalUsd).toBeCloseTo(2.5, 5);
    expect(afterRow.aiByKind).toEqual({ recordingUsd: 1.25, captureUsd: 0.75, voiceUsd: 0.5, otherUsd: 0 });
  });

  it("pages pending clarifications newest-first with SQL counts and expires old pending ones", async () => {
    const oldDate = new Date(Date.now() - 45 * 24 * 3600_000);
    const recentDate = new Date();
    const bigContext = { payload: "x".repeat(4000) };
    await db.insert(pendingClarifications).values([
      ...Array.from({ length: 60 }, (_, i) => ({
        userId: USER_B,
        userType: "local",
        question: `سؤال جديد ${i + 1}`,
        originalText: `جملة ${i + 1}`,
        status: "pending",
        contextData: bigContext,
        createdAt: recentDate,
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        userId: USER_B,
        userType: "local",
        question: `سؤال قديم ${i + 1}`,
        originalText: `قديم ${i + 1}`,
        status: "pending",
        contextData: bigContext,
        createdAt: oldDate,
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        userId: USER_B,
        userType: "local",
        question: `سؤال محلول ${i + 1}`,
        originalText: `محلول ${i + 1}`,
        status: "resolved",
        contextData: bigContext,
        createdAt: recentDate,
      })),
    ]);

    const page1 = await admin().admin.getPendingClarifications({ status: "pending", limit: 30 });
    expect(page1.items).toHaveLength(30);
    expect(page1.nextCursor).not.toBeNull();
    expect(page1.counts.pending).toBeGreaterThanOrEqual(65);
    expect(page1.counts.total).toBeGreaterThanOrEqual(75);
    expect(Buffer.byteLength(JSON.stringify(page1), "utf8")).toBeLessThan(100_000);
    expect("contextData" in page1.items[0]).toBe(false);
    expect(page1.items[0].id).toBeGreaterThan(page1.items[1].id);

    const page2 = await admin().admin.getPendingClarifications({ status: "pending", limit: 30, cursor: page1.nextCursor });
    expect(page2.items.every((item) => item.id < page1.nextCursor!)).toBe(true);

    await runDataRetentionJob({ dryRun: false });
    const oldLeft = await db
      .select({ id: pendingClarifications.id })
      .from(pendingClarifications)
      .where(and(eq(pendingClarifications.userId, USER_B), eq(pendingClarifications.question, "سؤال قديم 1")));
    expect(oldLeft).toHaveLength(0);
    const freshLeft = await db
      .select({ id: pendingClarifications.id })
      .from(pendingClarifications)
      .where(and(eq(pendingClarifications.userId, USER_B), eq(pendingClarifications.status, "pending")));
    expect(freshLeft).toHaveLength(60);
  });

  it("validates and normalizes capture_paused_sources and supports per-bank pause toggling", async () => {
    await admin().admin.updateSettings({ capture_paused_sources: "CIB، nbe" });
    const afterUpdate = await admin().captureAdmin.catalog();
    expect(afterUpdate.paused.sort()).toEqual(["cib", "nbe"]);

    await expect(admin().admin.updateSettings({ capture_paused_sources: "no_such_bank_xyz" })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    await admin().captureAdmin.setSourcePaused({ sourceSlug: "cib", paused: false });
    expect((await admin().captureAdmin.catalog()).paused).toEqual(["nbe"]);
    await admin().captureAdmin.setSourcePaused({ sourceSlug: "cib", paused: true });
    expect((await admin().captureAdmin.catalog()).paused.sort()).toEqual(["cib", "nbe"]);

    // Turning a bank off keeps it attributed and prevents auto-recording whether paused or not.
    const cibRow = (await admin().captureAdmin.catalog()).sources.find((s) => s.slug === "cib")!;
    await admin().captureAdmin.setSourceStatus({ id: cibRow.id, status: "disabled" });
    try {
      const live = await getCaptureCatalog();
      const matched = sourceForSender(live, "CIB");
      expect(matched).toMatchObject({ slug: "cib", status: "disabled" });
      const readyReading = {
        ...newSignalReading(matched, new Date(), "CIB"),
        modelRead: {
          envelope: "test",
          posting: { status: "ready" as const, principalEgp: "100.00", direction: "out" as const, kind: "card_purchase" as const },
        },
      };
      expect(mayRecordAlone({ policy: autoPolicyOf({ capture_paused_sources: "cib" }), reading: readyReading, possibleDuplicate: false, catalog: live })).toBe(false);
      expect(mayRecordAlone({ policy: autoPolicyOf({}), reading: readyReading, possibleDuplicate: false, catalog: live })).toBe(false);
    } finally {
      await admin().captureAdmin.setSourceStatus({ id: cibRow.id, status: "active" });
      await admin().admin.updateSettings({ capture_paused_sources: "" });
    }
  });

  it("leaves hand-corrected entries out of bulk undo, notifies affected users, counts them in breaker/funnel, and drains >500 in batches", async () => {
    const now = new Date();
    const [devA] = await db.insert(captureDevices).values({
      userId: USER_A,
      userType: "local",
      platform: "android",
      installationId: `inst-a-${Date.now()}`,
      tokenHash: `tok-a-${Date.now()}`,
      appVersion: "1.4.0",
    });
    const deviceA = Number((devA as { insertId: number }).insertId);
    const [devB] = await db.insert(captureDevices).values({
      userId: USER_B,
      userType: "local",
      platform: "android",
      installationId: `inst-b-${Date.now()}`,
      tokenHash: `tok-b-${Date.now()}`,
      appVersion: "1.4.0",
    });
    const deviceB = Number((devB as { insertId: number }).insertId);

    const makeCapturedExpense = async (owner: { userId: number; userType: "local" }, deviceId: number, amount: number, sourceSlug: string, tag: string) => {
      const [sig] = await db.insert(captureSignals).values({
        userId: owner.userId,
        userType: owner.userType,
        deviceId,
        clientSignalId: `sig-${tag}-${Date.now()}-${Math.random()}`,
        channel: "sms",
        sourceSlug,
        textHmac: `hmac-${tag}`,
        reading: {},
        receivedAt: now,
      });
      const signalId = Number((sig as { insertId: number }).insertId);
      const [ev] = await db.insert(captureEvents).values({
        userId: owner.userId,
        userType: owner.userType,
        status: "recorded",
        kind: "card_purchase",
        direction: "out",
        amount: amount.toFixed(2),
        currency: "EGP",
        amountEgp: amount.toFixed(2),
        occurredAt: now,
        firstReceivedAt: now,
        autoRecorded: true,
        sourceSlug,
        readerVersion: "model:sms-v6",
        channels: [`${deviceId}:sms:${sourceSlug}`],
        primarySignalId: signalId,
        deviceId,
        createdAt: now,
      });
      const eventId = Number((ev as { insertId: number }).insertId);
      const [expenseId] = await db.transaction((tx) =>
        insertLedgerEntriesInTx(tx, owner, [{
          type: "expense",
          amount,
          category: "الأكل والشرب",
          subCategory: "مطاعم",
          description: `شراء · ${sourceSlug}`,
          source: "sms",
          date: now,
          parsedMetadata: { capture: { eventId, source: sourceSlug, auto: true, details: { categoryPending: false } } },
        }]),
      );
      await db.update(captureEvents).set({ expenseId }).where(eq(captureEvents.id, eventId));
      return { eventId, expenseId };
    };

    await db.insert(userProfiles).values({ userId: USER_B, userType: "local", preferences: { language: "en" } });

    const a1 = await makeCapturedExpense({ userId: USER_A, userType: "local" }, deviceA, 4500, "cib", "a1");
    const a2 = await makeCapturedExpense({ userId: USER_A, userType: "local" }, deviceA, 120, "cib", "a2");
    const b1 = await makeCapturedExpense({ userId: USER_B, userType: "local" }, deviceB, 300, "cib", "b1");

    // User A corrects their misread 4500 to 450 by hand.
    await updateLedgerEntry({ userId: USER_A, userType: "local" }, a1.expenseId, { amount: 450 });

    const [evA1] = await db.select().from(captureEvents).where(eq(captureEvents.id, a1.eventId));
    expect(evA1.correctedAt).not.toBeNull();

    const funnel = await admin().captureAdmin.funnel({ days: 1 });
    const cibRow = funnel.rows.find((r) => r.sourceSlug === "cib" && r.kind === "card_purchase");
    expect(cibRow?.autoCorrected).toBeGreaterThanOrEqual(1);
    expect(cibRow?.autoUndone).toBeGreaterThanOrEqual(1);

    const range = {
      sourceSlug: "cib",
      from: new Date(now.getTime() - 3600_000).toISOString(),
      to: new Date(now.getTime() + 60_000).toISOString(),
      onlyAuto: true,
    };
    const preview = await admin().captureAdmin.bulkUndo({ ...range, apply: false });
    expect(preview).toMatchObject({ rows: 2, users: 2, corrected: 1, remaining: 2, max: BULK_UNDO_MAX });

    const applied = await admin().captureAdmin.bulkUndo({ ...range, apply: true });
    expect(applied).toMatchObject({ removed: 2, remaining: 0, corrected: 1 });

    // Corrected 450 stays intact; the two uncorrected rows are gone.
    const remainingExpenses = await db.select().from(expenses).where(inArray(expenses.id, [a1.expenseId, a2.expenseId, b1.expenseId]));
    expect(remainingExpenses.map((e) => ({ id: e.id, amount: Number(e.amount) }))).toEqual([{ id: a1.expenseId, amount: 450 }]);

    // Both affected users got one in-app bell notification in their app language with the date.
    const todayKey = businessDateKey(now);
    const notices = await db
      .select()
      .from(inAppNotifications)
      .where(inArray(inAppNotifications.userId, [USER_A, USER_B]));
    expect(notices).toHaveLength(2);
    const noticeA = notices.find((n) => n.userId === USER_A)!;
    const noticeB = notices.find((n) => n.userId === USER_B)!;
    expect(noticeA.title).toBe("اتلغت عمليات متسجلة غلط");
    expect(noticeA.body).toContain(todayKey);
    expect(noticeB.title).toBe("Misread bank entries removed");
    expect(noticeB.body).toContain(todayKey);

    // Breaker trips when >= 3 people correct >5% of >= 20 auto-recorded entries (each person weighs at most 5).
    const breakerUsers = [USER_A, USER_D, USER_E, USER_F];
    const [devD] = await db.insert(captureDevices).values({
      userId: USER_D,
      userType: "local",
      platform: "android",
      installationId: `inst-d-${Date.now()}`,
      tokenHash: `tok-d-${Date.now()}`,
      appVersion: "1.4.0",
    });
    const deviceD = Number((devD as { insertId: number }).insertId);
    const breakerAt = new Date(Date.now() + 2_000);
    const breakerEvents = [];
    for (let u = 0; u < breakerUsers.length; u++) {
      for (let k = 0; k < 5; k++) {
        breakerEvents.push({
          userId: breakerUsers[u],
          userType: "local",
          status: "recorded",
          kind: "card_purchase",
          direction: "out",
          amount: "100.00",
          currency: "EGP",
          amountEgp: "100.00",
          occurredAt: breakerAt,
          firstReceivedAt: breakerAt,
          autoRecorded: true,
          sourceSlug: "nbe",
          readerVersion: "model:sms-v6",
          channels: [`${deviceD}:sms:nbe`],
          primarySignalId: 1,
          deviceId: deviceD,
          correctedAt: k === 0 ? breakerAt : null,
          createdAt: breakerAt,
        });
      }
    }
    await db.insert(captureEvents).values(breakerEvents);
    const tripped = await runCaptureBreaker(new Date(breakerAt.getTime() + 1000));
    expect(tripped).toContain("nbe");

    // Multi-batch bulk undo (> BULK_UNDO_MAX = 500): preview 505 -> batch 1 removes 500 (remaining 5) -> batch 2 removes 5 (remaining 0).
    const [devC] = await db.insert(captureDevices).values({
      userId: USER_C,
      userType: "local",
      platform: "android",
      installationId: `inst-c-${Date.now()}`,
      tokenHash: `tok-c-${Date.now()}`,
      appVersion: "1.4.0",
    });
    const deviceC = Number((devC as { insertId: number }).insertId);
    const totalBatch = BULK_UNDO_MAX + 5;
    await db.insert(expenses).values(
      Array.from({ length: totalBatch }, (_, i) => ({
        userId: USER_C,
        userType: "local",
        type: "expense",
        amount: "10.00",
        category: "الأكل والشرب",
        subCategory: "مطاعم",
        description: `batch-${i}`,
        source: "sms",
        date: now,
      })),
    );
    const batchExpenses = await db
      .select({ id: expenses.id })
      .from(expenses)
      .where(and(eq(expenses.userId, USER_C), eq(expenses.userType, "local")))
      .orderBy(desc(expenses.id));
    expect(batchExpenses).toHaveLength(totalBatch);
    await db.insert(captureEvents).values(
      batchExpenses.map((e) => ({
        userId: USER_C,
        userType: "local",
        status: "recorded",
        kind: "card_purchase",
        direction: "out",
        amount: "10.00",
        currency: "EGP",
        amountEgp: "10.00",
        occurredAt: now,
        firstReceivedAt: now,
        autoRecorded: true,
        sourceSlug: "qnb",
        readerVersion: "model:sms-v6",
        channels: [`${deviceC}:sms:qnb`],
        primarySignalId: 1,
        deviceId: deviceC,
        expenseId: e.id,
        createdAt: now,
      })),
    );

    const batchRange = {
      sourceSlug: "qnb",
      from: new Date(now.getTime() - 3600_000).toISOString(),
      to: new Date(now.getTime() + 60_000).toISOString(),
      onlyAuto: true,
    };
    const batchPreview = await admin().captureAdmin.bulkUndo({ ...batchRange, apply: false });
    expect(batchPreview).toMatchObject({ rows: totalBatch, remaining: totalBatch, max: BULK_UNDO_MAX });
    const run1 = await admin().captureAdmin.bulkUndo({ ...batchRange, apply: true });
    expect(run1).toMatchObject({ removed: BULK_UNDO_MAX, remaining: 5 });
    const run2 = await admin().captureAdmin.bulkUndo({ ...batchRange, apply: true });
    expect(run2).toMatchObject({ removed: 5, remaining: 0 });
  }, 60_000);
});
