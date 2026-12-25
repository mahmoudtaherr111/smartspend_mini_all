/**
 * Monthly report integration tests against MySQL:
 * - Only confirmed personal spending/income enter totals, snapshots, alerts and category tables.
 * - Running-month comparison uses equal elapsed days; a partial first month is not compared.
 * - Fallback reports (outage, budget exhaustion, kill switch) never consume the cooldown wait.
 * - Cooldown applies only to remaking a running month on the same plan; closed months, language switches, and plan upgrades are free.
 * - Pro report HTML export loads the stored report from the server with `{ month }` only.
 */
import type { MovementKind } from "../contracts/ledger-movement";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Context } from "../api/context";
import { db } from "../api/queries/connection";
import { aiRouter } from "../api/ai-router";
import { setAiConsent } from "../api/lib/ai-consent";
import { exportRouter } from "../api/export-router";
import { REPORT_DEADLINE_MS } from "../api/services/monthly-report";
import { refreshMonthlyInferences } from "../api/profile-router";
import {
  aiSummaries,
  aiTokenLedgers,
  expenses,
  localUsers,
  monthlyBehaviorSnapshots,
  systemSettings,
  userProfiles,
} from "../db/schema";
import { invalidateSettingsCache } from "../api/lib/settings-cache";
import { bumpFinanceCacheGen } from "../api/services/finance-semantic-layer/cache";
import { businessDateKey, shiftMonthKey } from "../api/lib/app-time";
import { estimateTokensFromText } from "../api/lib/ai-usage-policy";

// What the report's model answers, and nothing when a test leaves it empty: no real call is ever made.
type Reply = string | { cut: true } | { json: Record<string, unknown> };
const model = vi.hoisted(() => ({ replies: [] as unknown[], asked: [] as Array<{ systemPrompt: string; userPrompt: string; maxOutputTokens: number; deadlineMs: number }>, takes: 0 }));
vi.mock("../api/lib/ai-gateway", async (original) => {
  const real = await original<typeof import("../api/lib/ai-gateway")>();
  return { ...real, resolveAdminRoutes: (async (...args: Parameters<typeof real.resolveAdminRoutes>) =>
    model.replies.length === 0 ? real.resolveAdminRoutes(...args) : { routes: [{ slug: "test", protocol: "openai", baseUrl: "", apiKey: "", model: "test-model", priority: 1 }] }) as unknown as typeof real.resolveAdminRoutes };
});
vi.mock("../api/lib/llm-router", async (original) => {
  const real = await original<typeof import("../api/lib/llm-router")>();
  return { ...real, executeLlmChain: (async (routes: unknown, request: (typeof model.asked)[number]) => {
    if (model.replies.length === 0) throw new real.LlmChainError("no model in this test", []);
    model.asked.push(request);
    if (model.takes) vi.setSystemTime(Date.now() + model.takes);
    const reply = model.replies.shift() as Reply;
    const spent = { promptTokens: 100, completionTokens: 100, cachedTokens: 0, totalTokens: 200 };
    if (typeof reply === "object" && "cut" in reply) {
      throw new real.LlmChainError("cut", [{ slug: "test", model: "test-model", ok: false, latencyMs: 1, failure: "truncated", ...spent }]);
    }
    return {
      text: JSON.stringify(typeof reply === "string" ? { response_text: reply } : reply.json), ...spent, latencyMs: 1,
      route: { slug: "test", model: "test-model" }, attempts: [], attemptTotals: spent,
    };
  }) as unknown as typeof real.executeLlmChain };
});

const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");

const user = { userId: 88_981, userType: "local" as const };

async function clean() {
  await db.delete(localUsers).where(eq(localUsers.id, user.userId));
  await db.delete(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType)));
  await db.delete(aiSummaries).where(and(eq(aiSummaries.userId, user.userId), eq(aiSummaries.userType, user.userType)));
  await db.delete(monthlyBehaviorSnapshots).where(and(eq(monthlyBehaviorSnapshots.userId, user.userId), eq(monthlyBehaviorSnapshots.userType, user.userType)));
  await db.delete(userProfiles).where(and(eq(userProfiles.userId, user.userId), eq(userProfiles.userType, user.userType)));
  await db.delete(aiTokenLedgers).where(and(eq(aiTokenLedgers.userId, user.userId), eq(aiTokenLedgers.userType, user.userType)));
  await db.delete(systemSettings).where(eq(systemSettings.key, "ai_off_report"));
  await db.delete(systemSettings).where(eq(systemSettings.key, `user_token_limit_${user.userType}_${user.userId}`));
  invalidateSettingsCache();
  await bumpFinanceCacheGen(user.userId, user.userType);
}

async function addRow(values: {
  type: string;
  amount: number;
  category: string;
  subCategory?: string;
  date: string;
  businessId?: number | null;
  status?: string;
  movementKind?: MovementKind;
}) {
  await db.insert(expenses).values({
    userId: user.userId,
    userType: user.userType,
    type: values.type,
    amount: values.amount.toFixed(2),
    category: values.category,
    subCategory: values.subCategory ?? "عام",
    description: values.category,
    rawText: values.category,
    source: "manual",
    date: new Date(values.date),
    businessId: values.businessId ?? null,
    status: values.status ?? "confirmed",
    movementKind: values.movementKind ?? null,
    movement: values.type === "income" ? "in" : "out",
  });
}

function makeAiCaller(opts: { plan?: "free" | "pro" | "ultra"; language?: "ar" | "en" } = {}) {
  return aiRouter.createCaller({
    user: {
      id: user.userId,
      type: user.userType,
      plan: opts.plan ?? "free",
      role: "user",
      name: "Test User",
    },
    language: opts.language ?? "ar",
    req: new Request("http://localhost/api/trpc/ai.generateMonthlyInsights"),
    resHeaders: new Headers(),
    ip: "127.0.0.1",
  } as unknown as Context);
}

function makeExportCaller(opts: { plan?: "free" | "pro" | "ultra"; language?: "ar" | "en" } = {}) {
  return exportRouter.createCaller({
    user: {
      id: user.userId,
      type: user.userType,
      plan: opts.plan ?? "pro",
      role: "user",
      name: "Test User",
    },
    language: opts.language ?? "ar",
    req: new Request("http://localhost/api/trpc/export.monthlyReportHtml"),
    resHeaders: new Headers(),
    ip: "127.0.0.1",
  } as unknown as Context);
}

describe("monthly report accuracy, comparisons, cooldown, and export", () => {
  beforeEach(async () => {
    model.replies = [];
    await clean();
    await db.insert(localUsers).values({ id: user.userId, phone: "01088981000", password: "hash", name: "Report Tester" });
    await setAiConsent({ id: user.userId, type: user.userType }, true);
  });
  afterAll(clean);

  itWithDatabase("excludes transfers, investments, card payments, business, and pending rows from report and snapshot", async () => {
    await db
      .insert(systemSettings)
      .values({ key: "ai_off_report", value: "true" })
      .onDuplicateKeyUpdate({ set: { value: "true" } });
    invalidateSettingsCache();

    // Seed an earlier month so recording did not start inside November
    await addRow({ type: "expense", amount: 3000, category: "أكل وشرب", date: "2026-09-01T10:00:00Z" });
    await addRow({ type: "expense", amount: 3000, category: "أكل وشرب", date: "2026-10-01T10:00:00Z" });

    // November: 15,000 income, 3,000 real spending, plus excluded/business/pending rows
    await addRow({ type: "income", amount: 15000, category: "مرتب", date: "2026-11-01T10:00:00Z" });
    await addRow({ type: "expense", amount: 3000, category: "أكل وشرب", date: "2026-11-05T10:00:00Z" });
    await addRow({
      type: "expense",
      amount: 11000,
      category: "تحويل",
      date: "2026-11-06T10:00:00Z",
      movementKind: "own_transfer",
    });
    await addRow({
      type: "expense",
      amount: 2000,
      category: "تحويل",
      date: "2026-11-07T10:00:00Z",
      movementKind: "cash_transfer",
    });
    await addRow({
      type: "expense",
      amount: 10000,
      category: "استثمار",
      date: "2026-11-08T10:00:00Z",
      movementKind: "investment",
    });
    await addRow({
      type: "expense",
      amount: 4000,
      category: "تسوق",
      date: "2026-11-09T10:00:00Z",
      businessId: 77,
    });
    await addRow({
      type: "expense",
      amount: 500,
      category: "ترفيه",
      date: "2026-11-10T10:00:00Z",
      status: "pending",
    });

    await bumpFinanceCacheGen(user.userId, user.userType);
    const result = await makeAiCaller().generateMonthlyInsights({ month: "2026-11" });
    const parsed = JSON.parse(result.insights);

    expect(parsed.alerts.join(" ")).not.toContain("200%");
    expect(parsed.alerts.join(" ")).not.toContain("900%");
    expect(parsed.data_table.map((r: { category: string }) => r.category)).toEqual(["أكل وشرب"]);
    expect(parsed.data_table[0].amount).toBe(3000);

    const [snapshot] = await db
      .select()
      .from(monthlyBehaviorSnapshots)
      .where(and(eq(monthlyBehaviorSnapshots.userId, user.userId), eq(monthlyBehaviorSnapshots.month, "2026-11")));
    expect(Number(snapshot?.totalExpense)).toBe(3000);
    expect(Number(snapshot?.totalIncome)).toBe(15000);

    const refreshed = await refreshMonthlyInferences(user.userId, user.userType, "2026-11");
    expect(refreshed.snapshot.totalExpense).toBe(3000);
    expect(refreshed.snapshot.totalIncome).toBe(15000);
  });

  itWithDatabase("compares a running month over equal elapsed days and skips comparison against a partial first month", async () => {
    await db
      .insert(systemSettings)
      .values({ key: "ai_off_report", value: "true" })
      .onDuplicateKeyUpdate({ set: { value: "true" } });
    invalidateSettingsCache();

    // Case 1: equal daily spend during the running Cairo month vs whole previous month
    const todayDay = businessDateKey(new Date());
    const currentMonth = todayDay.slice(0, 7);
    const prevMonth = shiftMonthKey(currentMonth, -1);
    const earlierMonth = shiftMonthKey(currentMonth, -2);
    const todayNum = Number(todayDay.slice(8, 10));

    // Earlier month so prevMonth is a complete month
    await addRow({ type: "expense", amount: 100, category: "أكل وشرب", date: `${earlierMonth}-01T10:00:00Z` });
    // Previous month: 100 on day 1..28 (every day)
    for (let d = 1; d <= 28; d++) {
      const dd = String(d).padStart(2, "0");
      await addRow({ type: "expense", amount: 100, category: "أكل وشرب", date: `${prevMonth}-${dd}T10:00:00Z` });
    }
    // Current running month: 100 on day 1..todayNum
    const cappedToday = Math.min(todayNum, 28);
    for (let d = 1; d <= cappedToday; d++) {
      const dd = String(d).padStart(2, "0");
      await addRow({ type: "expense", amount: 100, category: "أكل وشرب", date: `${currentMonth}-${dd}T10:00:00Z` });
    }

    await bumpFinanceCacheGen(user.userId, user.userType);
    const runningReport = await makeAiCaller().generateMonthlyInsights({ month: currentMonth });
    const parsedRunning = JSON.parse(runningReport.insights);
    expect(parsedRunning.response_text).not.toContain("وفرت");
    expect(parsedRunning.alerts.join(" ")).not.toContain("قلت");

    // Case 2: newcomer's second month — recording started on the 25th of October
    await clean();
    await db
      .insert(systemSettings)
      .values({ key: "ai_off_report", value: "true" })
      .onDuplicateKeyUpdate({ set: { value: "true" } });
    invalidateSettingsCache();

    for (let d = 25; d <= 30; d++) {
      await addRow({ type: "expense", amount: 100, category: "أكل وشرب", date: `2026-10-${String(d).padStart(2, "0")}T10:00:00Z` });
    }
    for (let d = 1; d <= 25; d++) {
      await addRow({ type: "expense", amount: 100, category: "أكل وشرب", date: `2026-11-${String(d).padStart(2, "0")}T10:00:00Z` });
    }

    await bumpFinanceCacheGen(user.userId, user.userType);
    const secondMonth = await makeAiCaller().generateMonthlyInsights({ month: "2026-11" });
    const parsedSecond = JSON.parse(secondMonth.insights);
    expect(parsedSecond.response_text).not.toContain("زادت");
    expect(parsedSecond.alerts.join(" ")).not.toContain("زادت");

    const refreshed = await refreshMonthlyInferences(user.userId, user.userType, "2026-11");
    expect(refreshed.snapshot.inferredAttributes.monthOverMonthChange).toBeNull();
  });

  itWithDatabase("does not save fallback reports or consume the wait, and reports exhausted AI allowance honestly", async () => {
    await addRow({ type: "expense", amount: 500, category: "أكل وشرب", date: "2026-11-05T10:00:00Z" });
    await db
      .insert(systemSettings)
      .values({ key: `user_token_limit_${user.userType}_${user.userId}`, value: "100" })
      .onDuplicateKeyUpdate({ set: { value: "100" } });
    const billingPeriod = businessDateKey(new Date()).slice(0, 7);
    await db.insert(aiTokenLedgers).values({
      traceId: "test-trace-report-budget",
      userId: user.userId,
      userType: user.userType,
      channel: "report",
      providerSlug: "gemini",
      modelId: "gemini-2.5-flash",
      promptTokens: 80,
      completionTokens: 40,
      cachedTokens: 0,
      totalTokens: 120,
      billingPeriod,
    });
    invalidateSettingsCache();

    const first = await makeAiCaller({ plan: "pro" }).generateMonthlyInsights({ month: "2026-11" });
    expect(first.model).toBe("backend");
    expect(first.persisted).toBe(false);
    const parsed = JSON.parse(first.insights);
    expect(parsed.response_text).toContain("رصيد الذكاء الاصطناعي");

    // Fallback must NOT be stored in ai_summaries
    const rows = await db
      .select()
      .from(aiSummaries)
      .where(and(eq(aiSummaries.userId, user.userId), eq(aiSummaries.userType, user.userType)));
    expect(rows).toHaveLength(0);

    // Legacy model="backend" rows already in ai_summaries must be ignored by getCachedMonthlyInsights and export
    await db.insert(aiSummaries).values({
      userId: user.userId,
      userType: user.userType,
      period: "monthly",
      periodValue: "2026-11",
      model: "backend",
      content: JSON.stringify({ response_text: "تقرير قديم من السيرفر" }),
      createdAt: new Date("2026-12-05T10:00:00Z"),
    });
    const cachedLegacy = await makeAiCaller({ plan: "pro" }).getCachedMonthlyInsights({ month: "2026-11" });
    expect(cachedLegacy.exists).toBe(false);
    expect(cachedLegacy.insights).toBeNull();
    await expect(makeExportCaller({ plan: "pro" }).monthlyReportHtml({ month: "2026-11" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await db.delete(aiSummaries).where(and(eq(aiSummaries.userId, user.userId), eq(aiSummaries.userType, user.userType)));

    // Restoring allowance lets the person retry immediately without a cooldown refusal
    await db.delete(systemSettings).where(eq(systemSettings.key, `user_token_limit_${user.userType}_${user.userId}`));
    await db
      .insert(systemSettings)
      .values({ key: "ai_off_report", value: "true" })
      .onDuplicateKeyUpdate({ set: { value: "true" } });
    invalidateSettingsCache();

    const retry = await makeAiCaller({ plan: "pro" }).generateMonthlyInsights({
      month: "2026-11",
      forceRefresh: true,
    });
    expect(retry.insights).toBeTruthy();
  });

  itWithDatabase("allows closed-month reports, language switches, and plan upgrades without wait, while waiting on running-month retries", async () => {
    await db
      .insert(systemSettings)
      .values({ key: "ai_off_report", value: "true" })
      .onDuplicateKeyUpdate({ set: { value: "true" } });
    invalidateSettingsCache();

    const todayDay = businessDateKey(new Date());
    const currentMonth = todayDay.slice(0, 7);
    const closedMonth = shiftMonthKey(currentMonth, -1);

    await addRow({ type: "expense", amount: 500, category: "أكل وشرب", date: `${currentMonth}-01T10:00:00Z` });
    await addRow({ type: "expense", amount: 500, category: "أكل وشرب", date: `${closedMonth}-05T10:00:00Z` });

    // Simulate a paid report generated for the running month on Free just now
    await db.insert(aiSummaries).values({
      userId: user.userId,
      userType: user.userType,
      period: "monthly",
      periodValue: currentMonth,
      model: "gemini-2.5-flash",
      content: JSON.stringify({ response_text: "تقرير قديم", ai_trace: { plan: "free" } }),
      createdAt: new Date(),
    });

    // 1. Remaking the same running month on Free is refused with TOO_MANY_REQUESTS
    await expect(
      makeAiCaller({ plan: "free" }).generateMonthlyInsights({ month: currentMonth, forceRefresh: true }),
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });

    // 2. Closed month succeeds free of wait
    const closedRes = await makeAiCaller({ plan: "free" }).generateMonthlyInsights({ month: closedMonth });
    expect(closedRes.insights).toBeTruthy();

    // 3. Switching to English for the same running month succeeds free of wait
    const enRes = await makeAiCaller({ plan: "free", language: "en" }).generateMonthlyInsights({ month: currentMonth });
    expect(enRes.insights).toBeTruthy();

    // 4. Upgrading from Free to Pro lets them remake the running month right away
    const proUpgradeRes = await makeAiCaller({ plan: "pro" }).generateMonthlyInsights({
      month: currentMonth,
      forceRefresh: true,
    });
    expect(proUpgradeRes.insights).toBeTruthy();

    // 5. A mid-month report generated before the closed month ended is flagged as pre-close and does not block the final closed-month report
    await db.insert(aiSummaries).values({
      userId: user.userId,
      userType: user.userType,
      period: "monthly",
      periodValue: closedMonth,
      model: "gemini-2.5-flash",
      content: JSON.stringify({ response_text: "تقرير نص الشهر", ai_trace: { plan: "free" } }),
      createdAt: new Date(`${closedMonth}-15T10:00:00Z`),
    });
    const cachedDraft = await makeAiCaller({ plan: "free" }).getCachedMonthlyInsights({ month: closedMonth });
    expect(cachedDraft.exists).toBe(true);
    expect(cachedDraft.isPreCloseDraft).toBe(true);
    const finalClosed = await makeAiCaller({ plan: "free" }).generateMonthlyInsights({
      month: closedMonth,
      forceRefresh: true,
    });
    expect(finalClosed.insights).toBeTruthy();
  });

  itWithDatabase("never keeps a report of bare headings, and says when sentences were left out", async () => {
    await addRow({ type: "expense", amount: 3_000, category: "أكل وشرب", date: "2026-11-05T10:00:00Z" });
    const stored = () => db.select().from(aiSummaries).where(and(eq(aiSummaries.userId, user.userId), eq(aiSummaries.userType, user.userType)));
    const make = async (reply: string) => {
      model.replies = [reply];
      const made = await makeAiCaller({ plan: "pro" }).generateMonthlyInsights({ month: "2026-11", forceRefresh: true });
      return { ...made, text: JSON.parse(made.insights).response_text as string };
    };
    const headings = await make("تقرير نوفمبر المالي\n\nالقسم 1 - نظرة عامة\nبتصرف 750 جنيه كل أسبوع.\n\nالقسم 2 - التوصيات\nوفّر 450 جنيه في الشهر.");
    expect(headings.persisted).toBe(false);
    expect(headings.text).toContain("3000");
    expect(headings.text).not.toContain("القسم 1");
    expect(await stored()).toHaveLength(0);

    const partly = await make("القسم 1 - نظرة عامة\nصرفت 3000 جنيه الشهر ده، وده إجمالي كل اللي سجلته.\n\nالقسم 2 - التوصيات\nوفّر 450 جنيه في الشهر.");
    expect(partly.persisted).toBe(true);
    expect(partly.text).not.toContain("450");
    expect(partly.text).not.toContain("القسم 2");
    expect(partly.text).toContain("شلنا من التقرير جُمل");
    expect(await stored()).toHaveLength(1);
  });

  const report = async (replies: Reply[], opts: Parameters<typeof makeAiCaller>[0] = {}, month = "2026-11") => {
    model.replies = [...replies];
    model.asked = [];
    const made = await makeAiCaller(opts).generateMonthlyInsights({ month, forceRefresh: true });
    model.replies = [];
    return { ...made, content: JSON.parse(made.insights) };
  };

  itWithDatabase("tells the model what changed since the month before, within the room of a Free reply", async () => {
    await addRow({ type: "expense", amount: 1_000, category: "أكل وشرب", date: "2026-09-01T10:00:00Z" });
    await addRow({ type: "expense", amount: 3_000, category: "صحة", date: "2026-10-05T10:00:00Z" });
    await addRow({ type: "expense", amount: 500, category: "أكل وشرب", date: "2026-11-05T10:00:00Z" });
    await bumpFinanceCacheGen(user.userId, user.userType);
    for (const language of ["ar", "en"] as const) {
      const made = await report(["صرفت 500 جنيه، أقل بـ 2500 جنيه من الشهر اللي قبله."], { language });
      expect(made.model).toBe("test-model");
      expect(made.content.response_text).toContain("2500");
      const [asked] = model.asked;
      expect(asked.userPrompt).toContain("الشهر اللي قبله كان 3000 جنيه، يعني المصروف قل 2500 جنيه (83%)");
      expect(asked.userPrompt).toContain("صحة كان 3000 جنيه وبقى 0 جنيه");
      expect(asked.maxOutputTokens).toBe(1_800);
      const words = Number(/بحد أقصى (\d+) كلمة/.exec(asked.systemPrompt)?.[1]);
      // Four tokens to an Arabic word: under half the room is the text's, the rest is there for a model that thinks.
      expect(words * 4).toBeLessThanOrEqual(asked.maxOutputTokens / 2);
      expect(estimateTokensFromText(asked.systemPrompt + asked.userPrompt)).toBeLessThan(1_800);
    }
  });

  itWithDatabase("asks once more for a shorter text when the reply is cut, and keeps nothing when that is cut too", async () => {
    await addRow({ type: "expense", amount: 500, category: "أكل وشرب", date: "2026-11-05T10:00:00Z" });
    await bumpFinanceCacheGen(user.userId, user.userType);
    const stored = () => db.select().from(aiSummaries).where(and(eq(aiSummaries.userId, user.userId), eq(aiSummaries.userType, user.userType)));
    const both = await report([{ cut: true }, { cut: true }]);
    expect(both.persisted).toBe(false);
    expect(both.content.response_text).toContain("جرّب تاني");
    expect(await stored()).toHaveLength(0);

    const second = await report([{ cut: true }, "صرفت 500 جنيه في الشهر، كلها على الأكل."]);
    expect(second.persisted).toBe(true);
    const limits = model.asked.map((asked) => Number(/بحد أقصى (\d+) كلمة/.exec(asked.systemPrompt)?.[1]));
    expect(limits[1]).toBeLessThan(limits[0]);
    expect(await stored()).toHaveLength(1);
  });

  itWithDatabase("gives both requests one deadline, and asks no second time when too little of it is left", async () => {
    await addRow({ type: "expense", amount: 500, category: "أكل وشرب", date: "2026-11-05T10:00:00Z" });
    await bumpFinanceCacheGen(user.userId, user.userType);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      model.takes = 45_000;
      const late = await report([{ cut: true }, "صرفت 500 جنيه في الشهر، كلها على الأكل."]);
      expect(model.asked).toHaveLength(1);
      expect(late.persisted).toBe(false);

      model.takes = 20_000;
      const second = await report([{ cut: true }, "صرفت 500 جنيه في الشهر، كلها على الأكل."]);
      expect(second.persisted).toBe(true);
      expect(model.asked[0].deadlineMs).toBeLessThanOrEqual(REPORT_DEADLINE_MS);
      expect(model.asked[1].deadlineMs).toBeLessThanOrEqual(REPORT_DEADLINE_MS - 20_000);
    } finally {
      model.takes = 0;
      vi.useRealTimers();
    }
  });

  itWithDatabase("says the records changed when an entry only moved to another category", async () => {
    await addRow({ type: "expense", amount: 4_000, category: "أكل وشرب", date: "2026-11-05T10:00:00Z" });
    await addRow({ type: "expense", amount: 1_000, category: "مواصلات", date: "2026-11-06T10:00:00Z" });
    await bumpFinanceCacheGen(user.userId, user.userType);
    await report(["أكتر بند عندك الأكل بـ 4000 جنيه من 5000."], { plan: "pro" });
    const opened = async () => JSON.parse((await makeAiCaller({ plan: "pro" }).getCachedMonthlyInsights({ month: "2026-11" })).insights!).written.changed;
    expect(await opened()).toBe(false);
    await db.update(expenses).set({ category: "تسوق" }).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType), eq(expenses.category, "أكل وشرب")));
    await bumpFinanceCacheGen(user.userId, user.userType);
    expect(await opened()).toBe(true);
  });

  itWithDatabase("names in the basic report only what was bought", async () => {
    await addRow({ type: "expense", amount: 4_000, category: "أكل وشرب", date: "2026-11-05T10:00:00Z" });
    await bumpFinanceCacheGen(user.userId, user.userType);
    const text = (await report([])).content.response_text as string;
    expect(text).toContain('نسبة كبيرة من صرفك على "أكل وشرب"');
    expect(text).not.toMatch(/ترفيه|تسوق/);
    expect((await report([], { language: "en" })).content.response_text).not.toMatch(/[\u0600-\u06FF]/);
  });

  itWithDatabase("never shows an alert or a table row the model wrote", async () => {
    await addRow({ type: "expense", amount: 3_000, category: "أكل وشرب", date: "2026-11-05T10:00:00Z" });
    await bumpFinanceCacheGen(user.userId, user.userType);
    const made = await report([{ json: { response_text: "صرفت 3000 جنيه في الشهر، كلها على الأكل.", alerts: ["صرفت 9,999 ج.م على المطاعم"], data_table: [{ category: "تسوق", amount: 7_777, percent: 90 }] } }]);
    expect(made.persisted).toBe(true);
    expect(made.insights).not.toMatch(/9,999|7777/);
    expect(made.content.data_table).toEqual([{ category: "أكل وشرب", amount: 3_000, percent: 100, change: "-" }]);
    expect((await makeAiCaller().getCachedMonthlyInsights({ month: "2026-11" })).insights).not.toMatch(/9,999|7777/);
  });

  itWithDatabase("shows the ledger's figures of today beside a text written earlier, on the screen and in the export", async () => {
    await addRow({ type: "expense", amount: 2_200, category: "أكل وشرب", date: "2026-11-05T10:00:00Z" });
    await bumpFinanceCacheGen(user.userId, user.userType);
    const made = await report(["صرفت 2200 جنيه في الشهر، كلها على الأكل."], { plan: "pro" });
    expect(made.content).toMatchObject({ figures: { totalExpense: 2_200 }, written: { changed: false } });

    await addRow({ type: "expense", amount: 4_000, category: "مواصلات", date: "2026-11-20T10:00:00Z" });
    await bumpFinanceCacheGen(user.userId, user.userType);
    const opened = JSON.parse((await makeAiCaller({ plan: "pro" }).getCachedMonthlyInsights({ month: "2026-11" })).insights!);
    const again = JSON.parse((await makeAiCaller({ plan: "pro" }).generateMonthlyInsights({ month: "2026-11" })).insights);
    for (const shown of [opened, again]) {
      expect(shown).toMatchObject({ figures: { totalExpense: 6_200, netFlow: -6_200, transactionCount: 2 }, written: { day: businessDateKey(new Date()), changed: true } });
      expect(shown.response_text).toContain("2200");
      expect(shown.data_table[0]).toMatchObject({ category: "مواصلات", amount: 4_000, percent: 65 });
    }
    const page = (await makeExportCaller({ plan: "pro" }).monthlyReportHtml({ month: "2026-11" })).data;
    expect(page).toContain("6,200 ج.م");
    expect(page).toContain("وسجلاتك اتغيرت بعده");
    const english = (await makeExportCaller({ plan: "pro", language: "en" }).monthlyReportHtml({ month: "2026-11" })).data;
    expect(english).toContain("EGP 6,200");
    expect(english).toContain('dir="ltr"');
  });

  itWithDatabase("does not raise an alarm over a small gift recorded before the salary", async () => {
    await addRow({ type: "income", amount: 200, category: "هدية", date: "2026-11-02T10:00:00Z" });
    for (const category of ["أكل وشرب", "مواصلات"]) await addRow({ type: "expense", amount: 2_000, category, date: "2026-11-05T10:00:00Z" });
    await bumpFinanceCacheGen(user.userId, user.userType);
    const made = await report([]);
    expect(made.content.alerts).toEqual([]);
    const [profile] = await db.select().from(userProfiles).where(and(eq(userProfiles.userId, user.userId), eq(userProfiles.userType, user.userType)));
    expect((profile.aiInferredAttributes as { financialStability?: string }).financialStability).toBe("unknown");
  });

  itWithDatabase("exports the stored monthly report as HTML using only the month key", async () => {
    await db.insert(aiSummaries).values({
      userId: user.userId,
      userType: user.userType,
      period: "monthly",
      periodValue: "2026-11",
      model: "gemini-2.5-flash",
      content: JSON.stringify({
        response_text: "إجمالي مصاريفك 3,000 ج.م هذا الشهر.",
        alerts: [],
      }),
    });

    const exported = await makeExportCaller({ plan: "pro" }).monthlyReportHtml({ month: "2026-11" });
    expect(exported.format).toBe("html");
    expect(exported.filename).toBe("smartspend-report-2026-11.html");
    expect(exported.data).toContain("3,000");
    expect(exported.data).toContain("<html");
  });
});
