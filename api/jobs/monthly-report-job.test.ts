const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  resolveAdminRoutes: vi.fn(),
  executeLlmChain: vi.fn(),
  recordModelCalls: vi.fn(),
  assertAiBudget: vi.fn(),
  trackAiTokens: vi.fn(),
  settings: {} as Record<string, string>,
  getSmartProfile: vi.fn(),
  buildMonthlyReportFactsPack: vi.fn(),
}));

vi.mock("../queries/connection", () => ({
  getDb: mocks.getDb,
}));

vi.mock("../lib/whatsapp/outbox", () => ({
  enqueueMessage: vi.fn(),
}));

vi.mock("../services/user-profile-service", () => ({
  getSmartProfile: mocks.getSmartProfile,
}));

vi.mock("../services/finance-semantic-layer", () => ({
  buildMonthlyReportFactsPack: mocks.buildMonthlyReportFactsPack,
}));

vi.mock("../services/ai-cost-policy", () => ({
  recordAICostMetric: vi.fn(),
  resolveAICostPolicy: vi.fn(() => ({
    maxOutputTokens: 900,
    maxToolRounds: 1,
  })),
}));

vi.mock("../lib/settings-cache", () => ({ getSystemSettings: async () => mocks.settings }));
vi.mock("../lib/ai-gateway", () => ({ resolveAdminRoutes: mocks.resolveAdminRoutes }));
vi.mock("../lib/ai-ledger", () => ({ recordModelCalls: mocks.recordModelCalls }));
vi.mock("../lib/ai-usage-policy", () => ({
  assertAiBudget: mocks.assertAiBudget,
  trackAiTokens: mocks.trackAiTokens,
  estimateTokensFromText: (text: string) => Math.ceil(text.length / 4),
}));
vi.mock("../lib/llm-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/llm-router")>()),
  executeLlmChain: mocks.executeLlmChain,
}));

import { LlmChainError } from "../lib/llm-router";
import {
  isMonthlyReportCacheValid,
  monthlyReportRoutes,
  runMonthlyReportJob,
  wantsWhatsappReport,
  MONTHLY_REPORT_CACHE_VERSION,
} from "./monthly-report-job";

const FIREWORKS_URL = "https://api.fireworks.ai/inference/v1";

beforeEach(() => {
  for (const mock of [mocks.getDb, mocks.resolveAdminRoutes, mocks.executeLlmChain, mocks.recordModelCalls, mocks.assertAiBudget, mocks.trackAiTokens, mocks.getSmartProfile, mocks.buildMonthlyReportFactsPack]) {
    mock.mockReset();
  }
  mocks.settings = {};
  mocks.resolveAdminRoutes.mockResolvedValue({ preferred: null, routes: [] });
});

describe("monthly report cache", () => {
  it("accepts only cached reports with the current cache version", () => {
    expect(
      isMonthlyReportCacheValid({
        id: 1,
        aiReport: "cached report",
        insights: JSON.stringify({ cacheVersion: MONTHLY_REPORT_CACHE_VERSION }),
      }),
    ).toBe(true);

    expect(
      isMonthlyReportCacheValid({
        id: 1,
        aiReport: "cached report",
        insights: JSON.stringify({ cacheVersion: "old_version" }),
      }),
    ).toBe(false);

    expect(
      isMonthlyReportCacheValid({
        id: 1,
        aiReport: "",
        insights: JSON.stringify({ cacheVersion: MONTHLY_REPORT_CACHE_VERSION }),
      }),
    ).toBe(false);
  });
});

describe("who gets the report on WhatsApp", () => {
  it("leaves out whoever turned the switch off in Settings, and nobody else", () => {
    expect(wantsWhatsappReport({ whatsappReportsEnabled: false })).toBe(false);
    expect(wantsWhatsappReport({ whatsappReportsEnabled: true })).toBe(true);
    expect(wantsWhatsappReport({})).toBe(true);
    expect(wantsWhatsappReport(undefined)).toBe(true);
  });
});

describe("which models write the report", () => {
  it("asks the admin's report models for the plan, in the console's order, and nothing else", async () => {
    mocks.resolveAdminRoutes.mockResolvedValue({
      preferred: null,
      routes: [
        { slug: "anthropic", protocol: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "a-key", model: "claude-haiku-5-5", priority: 4, providerId: 3, suppressReasoning: false },
        { slug: "openrouter", protocol: "openai", baseUrl: "https://openrouter.ai/api/v1", apiKey: "or-key", model: "qwen/qwen3-32b", priority: 9, providerId: 2, suppressReasoning: true },
      ],
    });
    const routes = await monthlyReportRoutes("ultra", { fireworks_api_key: "fw-key" });
    expect(mocks.resolveAdminRoutes).toHaveBeenCalledWith("report", "ultra");
    expect(routes.map((route) => [route.slug, route.protocol, route.baseUrl, route.apiKey, route.priority])).toEqual([
      ["anthropic", "anthropic", "https://api.anthropic.com", "a-key", 0],
      ["openrouter", "openai", "https://openrouter.ai/api/v1", "or-key", 1],
    ]);
  });

  it("falls back to the chat's Fireworks key and model on Fireworks' own URL", async () => {
    const routes = await monthlyReportRoutes("pro", { chatbot_api_key: "chat-key", chatbot_model: "accounts/fireworks/models/qwen3-30b" });
    expect(routes).toEqual([expect.objectContaining({ slug: "fireworks", baseUrl: FIREWORKS_URL, apiKey: "chat-key", model: "accounts/fireworks/models/qwen3-30b" })]);
  });

  it("never posts a chat key saved for another host to Fireworks", async () => {
    const elsewhere = { chatbot_api_key: "or-key", chatbot_base_url: "https://openrouter.ai/api/v1", chatbot_model: "deepseek/deepseek-v4-flash" };
    expect(await monthlyReportRoutes("pro", elsewhere)).toEqual([]);
    // With Fireworks' own key, Fireworks answers with its default model, not the other host's model name.
    expect(await monthlyReportRoutes("pro", { ...elsewhere, fireworks_api_key: "fw-key" })).toEqual([
      expect.objectContaining({ slug: "fireworks", baseUrl: FIREWORKS_URL, apiKey: "fw-key", model: "accounts/fireworks/models/deepseek-v4-flash" }),
    ]);
  });
});

describe("the scheduled run", () => {
  const user = { id: 41, phone: "01000000000", plan: "pro", name: "منى" };
  let inserted: Array<Record<string, unknown>>;

  beforeEach(() => {
    inserted = [];
    const select = () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) });
    mocks.getDb.mockReturnValue({
      query: { users: { findMany: async () => [] }, localUsers: { findMany: async () => [user] } },
      select,
      insert: () => ({ values: async (row: Record<string, unknown>) => { inserted.push(row); } }),
      update: () => ({ set: () => ({ where: async () => {} }) }),
    });
    mocks.getSmartProfile.mockResolvedValue({ basicInfo: { phone: user.phone, name: user.name }, preferences: {} });
    mocks.buildMonthlyReportFactsPack.mockResolvedValue({
      facts: [{ label: "total_expense", value: 1200 }, { label: "top_categories", value: "أكل: 500" }],
      factsBlock: "total_expense: 1200",
      source: "live",
      cacheKey: "facts-key",
    });
    mocks.assertAiBudget.mockResolvedValue(undefined);
    mocks.trackAiTokens.mockResolvedValue(undefined);
  });

  it("writes the report with the admin's model and records it under the provider that answered", async () => {
    const adminRoute = { slug: "openrouter", protocol: "openai", baseUrl: "https://openrouter.ai/api/v1", apiKey: "or-key", model: "qwen/qwen3-32b", priority: 0, providerId: 2, suppressReasoning: false };
    mocks.resolveAdminRoutes.mockResolvedValue({ preferred: adminRoute, routes: [adminRoute] });
    mocks.settings = { fireworks_api_key: "fw-key" };
    const attempts = [
      { slug: "openrouter", model: "qwen/qwen3-32b", ok: true, latencyMs: 30, promptTokens: 300, completionTokens: 80, totalTokens: 380 },
    ];
    mocks.executeLlmChain.mockResolvedValue({
      text: '{"response_text":"شهرك كان كويس"}',
      promptTokens: 300, completionTokens: 80, cachedTokens: 0, totalTokens: 380,
      route: { ...adminRoute, protocol: "openai" }, latencyMs: 30, attempts,
      attemptTotals: { promptTokens: 300, completionTokens: 80, cachedTokens: 0, totalTokens: 380 },
      degradedSchema: false,
    });
    const fetchMock = vi.spyOn(globalThis, "fetch");

    await runMonthlyReportJob({ month: "2026-10", sendWhatsApp: false });

    expect(mocks.resolveAdminRoutes).toHaveBeenCalledWith("report", "pro");
    const [routes, request] = mocks.executeLlmChain.mock.calls[0];
    expect(routes).toEqual([expect.objectContaining({ slug: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "or-key" })]);
    expect(request).toMatchObject({ maxOutputTokens: 900 });
    expect(mocks.assertAiBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 41, type: "local" }), "report", expect.any(Number), mocks.settings);
    expect(mocks.recordModelCalls).toHaveBeenCalledWith({ id: 41, type: "local" }, "report", attempts, { model: "qwen/qwen3-32b", tokens: 380, providerSlug: "openrouter" });
    expect(mocks.trackAiTokens).toHaveBeenCalledWith({ id: 41, type: "local" }, 380, "report", "qwen/qwen3-32b");
    expect(inserted[0]).toMatchObject({ userId: 41, userType: "local", month: "2026-10", aiReport: "شهرك كان كويس" });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRestore();
  });

  it("writes the fixed report without calling any model when the budget refuses", async () => {
    mocks.settings = { fireworks_api_key: "fw-key" };
    mocks.assertAiBudget.mockRejectedValue(new Error("budget"));

    await runMonthlyReportJob({ month: "2026-10", sendWhatsApp: false });

    expect(mocks.executeLlmChain).not.toHaveBeenCalled();
    expect(mocks.recordModelCalls).not.toHaveBeenCalled();
    expect(String(inserted[0]?.aiReport)).toContain("total_expense: 1200");
  });

  it("records what the failed attempts cost when no model answers", async () => {
    mocks.settings = { fireworks_api_key: "fw-key" };
    const attempts = [{ slug: "fireworks", model: "accounts/fireworks/models/deepseek-v4-flash", ok: false, latencyMs: 9, failure: "truncated" as const, promptTokens: 300, completionTokens: 900 }];
    mocks.executeLlmChain.mockRejectedValue(new LlmChainError("All 1 attempt(s) failed", attempts));

    await runMonthlyReportJob({ month: "2026-10", sendWhatsApp: false });

    expect(mocks.executeLlmChain.mock.calls[0][0]).toEqual([expect.objectContaining({ slug: "fireworks", baseUrl: FIREWORKS_URL, apiKey: "fw-key" })]);
    expect(mocks.recordModelCalls).toHaveBeenCalledWith({ id: 41, type: "local" }, "report", attempts, { tokens: 0 });
    // As before, a failed build stores nothing and the user is told to open the app.
    expect(inserted).toEqual([]);
  });
});
