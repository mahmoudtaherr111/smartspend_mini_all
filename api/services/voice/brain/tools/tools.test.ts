import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../finance-semantic-layer/resolvers", () => {
  const period = (label: string, daysElapsed = 10, daysTotal = 30) => ({
    kind: "custom", key: label, label, startDate: new Date("2026-09-01T00:00:00Z"), endDate: new Date("2026-09-30T00:00:00Z"),
    salaryDay: 25, daysElapsed, daysTotal, isSalaryCycle: true,
  });
  const summary = (expense: number, count = 5, income = 0) => ({
    period: period("p"), totalIncome: income, totalExpense: expense, totalTransfers: 0, totalInvestments: 0,
    netFlow: income - expense, transactionCount: count, expenseCount: count, incomeCount: 0, dailyAverageExpense: expense / 10,
  });
  return {
    getFinanceSummary: vi.fn(async (_ctx, input: { period?: string; startDate?: string }) =>
      input.period === "today" ? { ...summary(320, 3), period: period("p", 1, 1) } : input.startDate ? summary(2_200, 12) : summary(2_800, 15, 14_000)),
    getCategoryTotal: vi.fn(async () => ({ period: period("p"), category: "أكل", aliases: [], totalExpense: 1_250, totalIncome: 0, transactionCount: 6, topSubCategories: [] })),
    getFinanceBreakdown: vi.fn(async () => ({
      period: period("p"), granularity: "category", totalExpense: 2_800,
      items: [{ name: "أكل وشرب", amount: 1_250, count: 6, percent: 45 }, { name: "مواصلات", amount: 600, count: 9, percent: 21 }],
    })),
    getFinanceTransactions: vi.fn(async () => ({ period: period("p"), totalMatched: 0, returned: 0, transactions: [] })),
    getGoalProgress: vi.fn(async () => ({ goals: [{ id: 1, title: "عربية", status: "active", targetAmount: 150_000, estimatedMonthlyCapacity: 3_000, estimatedMonthsNeeded: 50 }] })),
    getPersonTotal: vi.fn(async (_ctx, person: string) =>
      person === "أحمد"
        ? { period: period("p"), contactId: 3, name: "أحمد", totalExpense: 400, totalIncome: 2_500, expenseCount: 2, incomeCount: 1, transactionCount: 3 }
        : null),
    listPersonNames: vi.fn(async () => ["أحمد", "خالد"]),
    getTextSpendingTotal: vi.fn(async (_ctx, text: string) => ({
      period: period("p"), text, totalExpense: text === "طلبات" ? 640 : 0, transactionCount: text === "طلبات" ? 3 : 0,
      places: text === "طلبات" ? [{ name: "طلبات", amount: 640, count: 3 }] : [],
    })),
    getTransactionLookup: vi.fn(async (_ctx, query: string) =>
      query === "أوبر" ? { id: 9, type: "expense", amount: 85, category: "مواصلات", subCategory: "تاكسي", description: "أوبر", date: "2026-09-20" } : null),
    getWalletSummary: vi.fn(async () => ({ totalBalance: 9_000, walletCount: 1, wallets: [{ id: 1, name: "الكاش", provider: "cash", balance: 9_000 }] })),
    getClassificationTrace: vi.fn(async () => ({
      transaction: { id: 9, type: "expense", amount: 85, category: "مواصلات", subCategory: "تاكسي", description: "أوبر", date: "2026-09-20" },
      parsedBy: "rule_engine", confidence: 92,
    })),
    getCategoryInclusion: vi.fn(async () => ({
      category: "أكل", merchants: ["طلبات", "كشري التحرير"], ruleExplanation: "",
      sampleTransactions: [{ description: "طلبات", amount: 240, date: "2026-09-18" }], totalMatched: 6,
    })),
    getGoalFeasibility: vi.fn(async () => ({
      monthlyCapacity: 4_000, targetAmount: 15_000, estimatedMonths: 4, feasibilityRating: "moderate",
      topExpenseLevers: [{ category: "أكل وشرب", amount: 1_250, potentialSavings: 300 }],
    })),
  };
});

vi.mock("../../../finance-semantic-layer/money-picture", async () => {
  const actual = await vi.importActual<typeof import("../../../finance-semantic-layer/money-picture")>("../../../finance-semantic-layer/money-picture");
  return {
    ...actual,
    firstRecordedDay: vi.fn(async () => null),
    getMoneyPicture: vi.fn(async () =>
      actual.buildMoneyPicture({
        today: "2026-09-22",
        period: { start: "2026-08-25", end: "2026-09-24", daysElapsed: 29, daysTotal: 31, isSalaryCycle: true, salaryDay: 25 },
        income: { recorded: 14_000, expected: null },
        totalExpense: 2_800,
        categories: [{ name: "فواتير", amount: 900 }, { name: "أكل وشرب", amount: 1_250 }, { name: "مواصلات", amount: 650 }],
        dueTillPayday: [],
        dueNextCycle: 0,
        wallets: [{ name: "qnb", balance: -500, owedCredit: false, observedDay: "2026-09-01" }],
        goals: [],
        repeatedCharges: [],
        previous: { start: "2026-07-25", totalExpense: 2_000 },
        firstRecordedDay: "2026-06-01",
      }),
    ),
  };
});

vi.mock("./reports", () => ({
  readStoredReport: vi.fn(async (_identity, month: string) =>
    month === "2026-08" ? { source: "analysis", writtenOn: "2026-09-01", points: ["صرفك على الأكل برّه زاد لحد 1500 جنيه.", "المواصلات ثابتة."] } : null),
  readPendingQuestions: vi.fn(async () => ({
    count: 2,
    items: [
      { id: 44, question: "الـ 150 يوم الخميس كانت على إيه؟", words: "150 يوم الخميس" },
      { id: 45, question: "مين حسن؟", words: "حسن 300" },
    ],
  })),
  readPendingBankMessages: vi.fn(async () => ({ count: 0, items: [] })),
}));

vi.mock("../../../ai-memory/slot-store", () => ({
  forgetConversationSummaries: vi.fn(async () => undefined),
  putMemory: vi.fn(async () => undefined),
  withMemoryOwnerLock: vi.fn(async (_identity: unknown, write: (tx: unknown) => Promise<unknown>) => write({})),
}));
vi.mock("../../../ai-memory", () => ({ invalidateMemoryUserCache: vi.fn(async () => undefined), retrieveMemoryContext: vi.fn() }));
vi.mock("../../../../lib/ai-gateway", () => ({ executeAiGateway: vi.fn() }));
vi.mock("../../../../lib/settings-cache", () => ({ getSystemSettings: vi.fn(async () => ({ voice_think_model: "" })) }));
vi.mock("../../text-model", () => ({ askTextModel: vi.fn() }));
vi.mock("../../../../lib/ai-ledger", () => ({ recordAiLedger: vi.fn(async () => undefined) }));
vi.mock("../../../../lib/redis-client", () => ({ cacheGet: vi.fn(async () => null), cacheSet: vi.fn(async () => undefined) }));

import { getCategoryTotal, getFinanceSummary, getFinanceTransactions, getWalletSummary } from "../../../finance-semantic-layer/resolvers";
import { readPendingBankMessages } from "./reports";
import { firstRecordedDay } from "../../../finance-semantic-layer/money-picture";
import { putMemory } from "../../../ai-memory/slot-store";
import { DraftBook } from "../drafts";
import { FactLedger } from "../facts";
import { honorificFor } from "../honorific";
import { buildInstruction, openingNote } from "../instructions";
import { appHelpTool } from "./app-help";
import { memoryTool } from "./memory";
import { customPeriodProblem, moneyQueryCoach as moneyQuery, periodFor } from "./money-query";
import type { ToolContext } from "./types";

let ctx: ToolContext;

beforeEach(() => {
  ctx = {
    identity: { callId: "vc_tools000000000", userId: 7, userType: "local", plan: "pro", role: "user" },
    ledger: new FactLedger(),
    drafts: new DraftBook(),
    app: {
      parseExpense: vi.fn(), saveExpenses: vi.fn(), deleteExpenses: vi.fn(), dismissClarification: vi.fn(), waitingEntry: vi.fn(), answerProfileQuestion: vi.fn(),
      listBudgets: vi.fn(async () => [{ id: 12, status: "active" as const, title: "أكل", category: "أكل وشرب", limit: 2_000, spent: 1_250, percent: 63, exceeded: false }]),
    },
    signal: new AbortController().signal,
    now: () => new Date("2026-09-22T10:00:00Z"),
    salaryDay: async () => 25,
    openClarifications: [],
  };
});

describe("memory: getting to know the user", () => {
  it("saves an answer to the call's profile question as the Home card would, and refuses one that does not fit", async () => {
    expect((await memoryTool.run({ op: "answer", key: "salary_day", value: "خمسة وعشرين" }, ctx)).response)
      .toMatchObject({ ok: true, saved: { key: "salary_day", value: 25 } });
    expect(ctx.app.answerProfileQuestion).toHaveBeenCalledWith(ctx.identity, "salary_day", 25, false);
    expect((await memoryTool.run({ op: "answer", key: "salary_day", value: "45" }, ctx)).response).toMatchObject({ ok: false, error: "unclear_answer" });
    expect((await memoryTool.run({ op: "answer", key: "smoking", value: "لأ" }, ctx)).response).toMatchObject({ ok: false, error: "unknown_question" });
    await memoryTool.run({ op: "answer", key: "income_level", skip: true }, ctx);
    expect(ctx.app.answerProfileQuestion).toHaveBeenLastCalledWith(ctx.identity, "income_level", undefined, true);
  });
});

describe("money_query: what was already written, and why", () => {
  it("reads last month's written report with its figures, and lets the call quote it", async () => {
    const result = await moneyQuery.run({ metric: "report" }, ctx);
    expect(result.response).toMatchObject({
      ok: true,
      period: "أغسطس 2026",
      report: ["صرفك على الأكل برّه زاد لحد 1500 جنيه.", "المواصلات ثابتة."],
      from: "تحليل الشهر في التطبيق",
    });
    expect(ctx.ledger.allows(1500, false)).toBe(true);
  });

  it("reads a month still to come as this month so far", async () => {
    expect((await moneyQuery.run({ metric: "report", month: "2027-01" }, ctx)).response).toMatchObject({ period: "سبتمبر 2026" });
  });

  it("says when a month has no written report, with its figures instead", async () => {
    const result = await moneyQuery.run({ metric: "report", month: "2026-07" }, ctx);
    expect(result.response.coverage).toContain("مفيش تقرير مكتوب");
    expect(result.response.facts).toEqual(expect.arrayContaining([expect.objectContaining({ label: "المصروف" })]));
  });

  it("explains how a transaction got its category", async () => {
    const result = await moneyQuery.run({ metric: "why", search: "أوبر" }, ctx);
    // expense_id lets a wrong category be fixed in the call (change_draft recategorize).
    expect(result.response).toMatchObject({ category: "مواصلات / تاكسي", by: "قاعدة ثابتة من كلامك", facts: [{ say: "خمسة وتمانين" }], expense_id: 9 });
    expect(result.card).toMatchObject({ items: [{ value: 85 }] });
    expect((await moneyQuery.run({ metric: "why" }, ctx)).response).toMatchObject({ ok: false, error: "missing_search" });
  });

  it("lists what a category counts, can say whether an amount is affordable, and finds waiting questions", async () => {
    expect((await moneyQuery.run({ metric: "includes", category: "أكل" }, ctx)).response).toMatchObject({ places: ["طلبات", "كشري التحرير"], count: 6 });
    expect((await moneyQuery.run({ metric: "feasibility", amount: 15_000 }, ctx)).response).toMatchObject({ months: 4, rating: "متوسطة", cut_first: ["أكل وشرب"] });
    expect((await moneyQuery.run({ metric: "pending" }, ctx)).response).toMatchObject({ count: 2, waiting: [{ id: 44, words: "150 يوم الخميس" }, { question: "مين حسن؟" }] });
  });

  it("names what changed against the same days before, biggest first", async () => {
    const result = await moneyQuery.run({ metric: "drivers", period: "this_month" }, ctx);
    expect(result.response.ok).toBe(true);
    expect(String(result.response.period)).toContain("نفس الأيام");
  });
});

describe("money_query", () => {
  it("reads a direct total exactly and keeps rounding an explicit choice", async () => {
    const precise = await moneyQuery.run({ metric: "total", category: "أكل" }, ctx);
    expect(precise.response).toMatchObject({ facts: [{ say: "ألف وميتين وخمسين" }] });
    expect((precise.response.facts as Array<Record<string, unknown>>)[0]).not.toHaveProperty("value");
    const textPrecise = await moneyQuery.run({ metric: "total", category: "أكل" }, { ...ctx, channel: "chat" });
    expect(textPrecise.response).toMatchObject({ facts: [{ value: 1250 }] });
    expect((textPrecise.response.facts as Array<Record<string, unknown>>)[0]).not.toHaveProperty("say");
    const approximate = await moneyQuery.run({ metric: "total", category: "أكل", exact: false }, ctx);
    expect(approximate.response).toMatchObject({ facts: [{ say: "حوالي ألف وتلتمية" }] });
  });

  it("honors an exact readout for a breakdown without changing the default summary", async () => {
    const precise = await moneyQuery.run({ metric: "breakdown", exact: true }, ctx);
    expect((precise.response.facts as Array<{ say: string }>)[1].say).toBe("ألف وميتين وخمسين");
    const summary = await moneyQuery.run({ metric: "breakdown" }, ctx);
    expect((summary.response.facts as Array<{ say: string }>)[1].say).toBe("حوالي ألف وتلتمية");
  });
  it("answers a total with the Egyptian way to say it, and lets the call say it", async () => {
    const result = await moneyQuery.run({ metric: "total", period: "today" }, ctx);
    expect(result.response).toMatchObject({ ok: true, period: "النهارده", facts: [{ label: "مصروف النهارده", say: "تلتمية وعشرين" }] });
    expect(result.card).toMatchObject({ kind: "fact", items: [{ value: 320 }] });
    expect(ctx.ledger.allows(320, false)).toBe(true);
  });

  it("compares this cycle with the same number of days of the last one", async () => {
    const result = await moneyQuery.run({ metric: "compare", period: "this_month" }, ctx);
    expect(result.response).toMatchObject({
      facts: [{ say: expect.any(String) }, { say: expect.any(String) }, { label: "الفرق", say: "ستمية" }],
      direction: "more",
    });
    expect(result.card).toMatchObject({ items: [{ value: 2_800 }, { value: 2_200 }, { value: 600 }] });
    expect(String((result.response.facts as Array<{ label: string }>)[1].label)).toContain("نفس الأيام");
  });

  it("says a comparison is not fair when recording began inside the earlier period", async () => {
    // The earlier period is resolved from the real clock: a first record after any of it.
    vi.mocked(firstRecordedDay).mockResolvedValueOnce("2099-01-01");
    const result = await moneyQuery.run({ metric: "compare", period: "this_month" }, ctx);
    expect(String(result.response.coverage)).toContain("المقارنة مش عادلة");
    expect(result.response).not.toHaveProperty("change");
    expect(result.card).toMatchObject({ coverage: expect.stringContaining("التسجيل بدأ") });
  });

  it("shows the month picture as one card: fixed apart from variable, what is left a day, and what deserves a word", async () => {
    const result = await moneyQuery.run({ metric: "picture" }, ctx);
    expect(result.card).toMatchObject({ kind: "fact", title: "وضعك الشهر ده", period: expect.stringContaining("25 أغسطس") });
    const labels = (result.response.facts as Array<{ label: string }>).map((fact) => fact.label);
    expect(labels).toEqual(expect.arrayContaining(["منه ثابت (اشتراكات وفواتير وأقساط)", "تقدر تصرف في اليوم لحد القبض"]));
    expect(String(result.response.coverage)).toContain("رصيد qnb بالسالب");
  });

  it("gives a category's total with its biggest parts in Arabic, never as English keys", async () => {
    vi.mocked(getCategoryTotal).mockResolvedValueOnce({
      category: "أكل", aliases: [], totalExpense: 1_141, totalIncome: 0, transactionCount: 5,
      topSubCategories: [
        { name: "monthly_food_baseline", amount: 470, count: 1 },
        { name: "restaurant", amount: 120, count: 1 },
        { name: "دليفري", amount: 90, count: 1 },
      ],
    } as never);
    const result = await moneyQuery.run({ metric: "total", category: "أكل" }, ctx);
    expect(result.response).toMatchObject({ facts: [{ label: "مصروف أكل" }], count: 5, top: ["مطعم", "دليفري"] });
    expect(result.card).toMatchObject({ items: [{ value: 1_141 }] });
  });

  it("says when a busy period was only partly read", async () => {
    vi.mocked(getCategoryTotal).mockResolvedValueOnce({
      category: "أكل", aliases: [], totalExpense: 90_000, totalIncome: 0, transactionCount: 9_000, topSubCategories: [], partial: true,
    } as never);
    expect(String((await moneyQuery.run({ metric: "total", category: "أكل" }, ctx)).response.coverage)).toContain("أحدث عشر آلاف");
  });

  it("breaks the spending down with each share attached inline (no duplicate shares array) and grounded in FactLedger", async () => {
    const result = await moneyQuery.run({ metric: "breakdown", period: "this_month" }, ctx);
    expect(result.response).toMatchObject({
      facts: [
        { label: "الإجمالي" },
        { label: "أكل وشرب", share: expect.any(String), pct_ref: expect.any(String) },
        { label: "مواصلات", share: expect.any(String), pct_ref: expect.any(String) },
      ],
    });
    expect(result.response).not.toHaveProperty("shares");
    expect(ctx.ledger.allows(1_250, false)).toBe(true);
    expect(ctx.ledger.allows(45, false)).toBe(true);
  });

  it("lists the latest transactions, and finds one by the words the user uses for it", async () => {
    vi.mocked(getFinanceTransactions).mockResolvedValueOnce({
      transactions: [{ id: 3, type: "expense", amount: 40, category: "transport", description: null, date: "2026-09-21" }],
      totalMatched: 1,
    } as never);
    const list = await moneyQuery.run({ metric: "transactions", period: "this_month" }, ctx);
    // A stored English key is said in Arabic, with date & expense_id attached inline.
    expect(list.response).toMatchObject({ facts: [{ label: "مواصلات", date: "2026-09-21", expense_id: 3 }], total_matched: 1 });
    expect(list.response).not.toHaveProperty("dates");
    expect(list.response).not.toHaveProperty("expense_ids");
    const found = await moneyQuery.run({ metric: "transactions", search: "أوبر", latest: true }, ctx);
    expect(found.response).toMatchObject({ facts: [{ label: "أوبر" }], category: "مواصلات / تاكسي" });
    expect(found.card).toMatchObject({ items: [{ value: 85 }] });
  });

  it("gives every listed transaction its filing, so the model never has to guess where it is", async () => {
    // Conversation 164 (2026-12-19): handed «وايرلس تشارجر 200» alone, the chat said it was «أكل وشرب», then offered to
    // "fix" it to تسوق, where it already was.
    vi.mocked(getFinanceTransactions).mockResolvedValueOnce({
      transactions: [{ id: 972, type: "expense", amount: 200, category: "تسوق", subCategory: "أجهزة إلكترونية", description: "وايرلس تشارجر", date: "2026-12-19" }],
      totalMatched: 1,
    } as never);
    const list = await moneyQuery.run({ metric: "transactions", period: "today" }, ctx);
    expect(list.response).toMatchObject({
      facts: [{ label: "وايرلس تشارجر", expense_id: 972, category: expect.stringMatching(/تسوق.*\/ أجهزة إلكترونية$/) }],
    });
  });

  it("keeps a merchant's displayed row apart from the whole-period total, even when the model asks transactions", async () => {
    vi.mocked(getFinanceTransactions).mockResolvedValueOnce({
      transactions: [{ id: 3, type: "expense", amount: 220, category: "أكل وشرب", description: "طلبات", date: "2026-09-21" }],
      totalMatched: 3,
    } as never);
    const result = await moneyQuery.run({ metric: "transactions", search: "طلبات" }, ctx);
    expect(result.response).toMatchObject({ whole_period_spent: 640, total_matched: 3, period: "الدورة دي (من يوم القبض)" });
    expect(result.card).toMatchObject({ items: [{ value: 640 }, { value: 220 }] });
    expect(getFinanceTransactions).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ text: "طلبات", period: "current_month" }));
  });

  it("answers «وامبارح؟ (الأكل)» from the category however the model sends it, on the call's own clock", async () => {
    // A category's own name sent as words to search is the category, never a text search that finds no entry.
    await moneyQuery.run({ metric: "transactions", period: "yesterday", search: "أكل والشرب" }, ctx);
    const searched = vi.mocked(getFinanceTransactions).mock.calls.at(-1)![1];
    expect(searched).toMatchObject({ category: "أكل والشرب", period: "yesterday" });
    expect(searched).not.toHaveProperty("text");
    // «امبارح» is the day before the call's clock, which the finance layer reads too.
    expect(vi.mocked(getFinanceTransactions).mock.calls.at(-1)![0]).toMatchObject({ referenceDate: ctx.now() });
    // A shop that leads to the category stays a search.
    await moneyQuery.run({ metric: "transactions", search: "طلبات" }, ctx);
    expect(getFinanceTransactions).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ text: "طلبات" }));
    // Days sent without period «custom» are those days, never the cycle said under their name.
    vi.mocked(getCategoryTotal).mockClear();
    const day = await moneyQuery.run({ metric: "total", category: "أكل وشرب", from: "2026-09-21", to: "2026-09-21" }, ctx);
    expect(vi.mocked(getCategoryTotal).mock.calls[0][2]).toMatchObject({ period: "custom", startDate: "2026-09-21", endDate: "2026-09-21" });
    expect(day.response).toMatchObject({ period: "يوم 2026-09-21" });
  });

  it("gives each budget's limit and what was spent from it with grounded percentage", async () => {
    const result = await moneyQuery.run({ metric: "budgets" }, ctx);
    expect(result.response).toMatchObject({
      facts: [
        { label: "ميزانية أكل", budget_id: 12, pct_ref: expect.any(String), used_say: expect.any(String) },
        { label: "المصروف من أكل" },
      ],
    });
    expect(result.card).toMatchObject({ items: [{ value: 2_000 }, { value: 1_250 }] });
    expect(ctx.ledger.allows(63, false)).toBe(true);
  });

  it("gives the active goals with inline goal_id and estimated months", async () => {
    const result = await moneyQuery.run({ metric: "goals" }, ctx);
    expect(result.response).toMatchObject({ facts: [{ label: "هدف عربية", goal_id: 1, months: 50 }] });
    expect(result.card).toMatchObject({ items: [{ value: 150_000 }] });
  });

  it("surfaces wallet provider/source/entered inline and keeps coverage honest", async () => {
    const result = await moneyQuery.run({ metric: "balance" }, ctx);
    expect(result.response).toMatchObject({
      facts: [
        { label: "إجمالي الأرصدة المسجلة", say: "تسع آلاف" },
        { label: "الكاش", wallet_id: 1, provider: "cash", entered: "مش معروف امتى" },
      ],
      coverage: expect.stringContaining("مش كشف حساب بنكي"),
    });
    expect(result.response).not.toHaveProperty("entered");
    expect(String(result.response.coverage)).toContain("متحرك باللي اتسجل على المحفظة");
    const cardCoverage = String((result.card as { coverage?: string } | undefined)?.coverage ?? "");
    expect(cardCoverage).not.toContain("source=bank_message");
    expect(cardCoverage).not.toContain("(old)");
    expect(cardCoverage).not.toContain("وضّح ده واسأل");
  });

  it("compares a named category with itself, not the whole ledger", async () => {
    vi.mocked(getCategoryTotal).mockClear();
    vi.mocked(getFinanceSummary).mockClear();
    const result = await moneyQuery.run({ metric: "compare", category: "أكل" }, ctx);
    expect(getCategoryTotal).toHaveBeenCalledTimes(2);
    expect(vi.mocked(getCategoryTotal).mock.calls.map((call) => call[1])).toEqual(["أكل", "أكل"]);
    expect(getFinanceSummary).not.toHaveBeenCalled();
    expect(result.response).toMatchObject({ ok: true });
    expect(result.card).toMatchObject({ items: [{ value: 1_250 }, { value: 1_250 }, { value: 0 }] });
  });

  it("answers a person whole: what came from them, what went to them, and the loan standing apart", async () => {
    ctx.app.debts = vi.fn(async () => ({
      people: [{ name: "أحمد", balance: -800, lent: 0, received: 800, count: 1, lastDate: "2026-09-21" }],
      owedToYou: 0, youOwe: 800, gam3eya: { paid: 0, received: 0, held: 0, installments: 0 },
    }));
    // Asked as "transactions of type income" (how the model asked "خالد اداني كام؟"), it still reads the person.
    for (const args of [{ metric: "total", person: "أحمد", type: "income" }, { metric: "transactions", person: "أحمد", type: "income" }]) {
      const result = await moneyQuery.run(args, ctx);
      expect(result.response.facts).toEqual([
        expect.objectContaining({ label: "اللي جالك من أحمد كدخل" }),
        expect.objectContaining({ label: "اللي اتدفع لـأحمد" }),
        expect.objectContaining({ label: "إنت عليك لـأحمد (سلف)" }),
      ]);
      expect(result.card).toMatchObject({ items: [{ value: 2_500 }, { value: 400 }, { value: 800 }] });
      expect(String(result.response.coverage)).toContain("السلفة مش دخل");
    }
    expect(vi.mocked(getFinanceTransactions)).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ transactionTypes: ["income"] }));
  });

  it("never tells one person's loan as another's whose name it is part of, and says whose names are recorded", async () => {
    const debt = (name: string, contactId: number, balance: number) => ({ name, contactId, balance, lent: balance, received: 0, count: 1, lastDate: "2026-09-21" });
    const labels = async (people: ReturnType<typeof debt>[], person: string) => {
      ctx.app.debts = vi.fn(async () => ({ people, owedToYou: 0, youOwe: 0, gam3eya: { paid: 0, received: 0, held: 0, installments: 0 } }));
      const { response } = await moneyQuery.run({ metric: "total", person }, ctx);
      return { labels: (response.facts as Array<{ label: string }>).map((fact) => fact.label), coverage: String(response.coverage) };
    };
    for (const [recorded, asked] of [["علياء", "علي"], ["أم علي", "علي"], ["علي", "أم علي"], ["علي", "علياء"]]) {
      const answer = await labels([debt(recorded, 9, 500)], asked);
      expect(answer.labels, `${asked} beside ${recorded}`).toEqual([]);
      expect(answer.coverage).toContain(`مفيش حد متسجل باسم «${asked}»`);
      expect(answer.coverage).toContain(recorded);
    }
    // Typed another way, or by the first name of the only one who has it, it is that person's loan.
    expect((await labels([debt("مؤمن", 9, 500)], "مومن")).labels).toEqual(["مؤمن عليه ليك (سلف)"]);
    expect((await labels([debt("كريم حسن", 9, 500)], "كريم")).labels).toEqual(["كريم حسن عليه ليك (سلف)"]);
    // The loan beside a total is the same contact's, not another أحمد's.
    expect((await labels([debt("أحمد سمير", 8, 900), debt("أحمد", 3, 500)], "أحمد")).labels).toContain("أحمد عليه ليك (سلف)");
    expect((await labels([debt("أحمد سمير", 8, 900)], "أحمد")).labels.join()).not.toContain("سلف");
  });

  it("answers a recorded person's name sent as words to search as a question about that person", async () => {
    ctx.app.debts = vi.fn(async () => ({
      people: [{ name: "أحمد", balance: -800, lent: 0, received: 800, count: 1, lastDate: "2026-09-21" }],
      owedToYou: 0, youOwe: 800, gam3eya: { paid: 0, received: 0, held: 0, installments: 0 },
    }));
    const result = await moneyQuery.run({ metric: "transactions", type: "income", search: "أحمد" }, ctx);
    expect(result.response.facts).toEqual(expect.arrayContaining([expect.objectContaining({ label: "إنت عليك لـأحمد (سلف)" })]));
    expect(result.card).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ value: 800 })]) });
  });

  it("gives back the recorded names when the one asked for matches nobody (a transliterated «Khaled»)", async () => {
    ctx.app.debts = vi.fn(async () => ({ people: [], owedToYou: 0, youOwe: 0, gam3eya: { paid: 0, received: 0, held: 0, installments: 0 } }));
    for (const metric of ["transactions", "average"]) {
      const result = await moneyQuery.run({ metric, person: "Khaled", type: "income" }, ctx);
      expect(String(result.response.coverage)).toContain("الأسماء المتسجلة: خالد، أحمد");
    }
  });

  it("finds a transaction by its amount over the whole period, not among the latest few", async () => {
    vi.mocked(getFinanceTransactions).mockClear();
    await moneyQuery.run({ metric: "transactions", amount: 40, search: "أوبر" }, ctx);
    // The amount and the words are filters the finance layer applies before it cuts the list.
    expect(vi.mocked(getFinanceTransactions).mock.calls[0][1]).toMatchObject({ amount: 40, text: "أوبر", limit: 1 });
  });

  it("answers a shop the model sent as a category with the shop, not the whole category under its name", async () => {
    // The evaluation: "صرفت كام على طلبات الدورة دي؟" came as category "طلبات" and was answered with all food.
    const shop = await moneyQuery.run({ metric: "total", category: "طلبات" }, ctx);
    expect(shop.response).toMatchObject({ facts: [{ label: "المصروف على طلبات" }] });
    expect(shop.card).toMatchObject({ items: [{ value: 640 }] });
    const food = await moneyQuery.run({ metric: "total", category: "أكل" }, ctx);
    expect((food.response.facts as Array<{ label: string }>)[0].label).toBe("مصروف أكل");
  });

  it("totals spending at a shop over every row of the period", async () => {
    const found = await moneyQuery.run({ metric: "total", search: "طلبات" }, ctx);
    expect(found.response).toMatchObject({ facts: [{ label: "المصروف على طلبات" }], count: 3 });
    expect(found.card).toMatchObject({ items: [{ value: 640 }] });
    const missing = await moneyQuery.run({ metric: "total", search: "كارفور" }, ctx);
    expect(missing.response).toMatchObject({ facts: [], coverage: "مالقيتش صرف باسم «كارفور» في الدورة دي (من يوم القبض)." });
  });

  it("says a month that spends more than it earns has a shortfall, never a surplus of zero", async () => {
    const { getGoalFeasibility } = await import("../../../finance-semantic-layer/resolvers");
    vi.mocked(getGoalFeasibility).mockResolvedValueOnce({
      monthlyCapacity: -1_500, targetAmount: 15_000, estimatedMonths: null, feasibilityRating: "challenging", topExpenseLevers: [],
    } as never);
    const result = await moneyQuery.run({ metric: "feasibility", amount: 15_000 }, ctx);
    expect((result.response.facts as unknown[])[1]).toMatchObject({ label: "العجز في الشهر (المصروف أكتر من الدخل المسجل)" });
    expect(result.card?.items[1]).toMatchObject({ value: 1_500 });
  });

  it("breaks a named category down by its subcategories, not into itself", async () => {
    const { getFinanceBreakdown } = await import("../../../finance-semantic-layer/resolvers");
    vi.mocked(getFinanceBreakdown).mockClear();
    await moneyQuery.run({ metric: "breakdown", category: "أكل" }, ctx);
    expect(vi.mocked(getFinanceBreakdown).mock.calls[0][1]).toMatchObject({ category: "أكل", granularity: "sub_category" });
    await moneyQuery.run({ metric: "breakdown" }, ctx);
    expect(vi.mocked(getFinanceBreakdown).mock.calls[1][1]).toMatchObject({ granularity: "category" });
  });

  it("names this month as the salary cycle when there is a payday, and as the month when there is none", async () => {
    expect((await moneyQuery.run({ metric: "total" }, ctx)).response).toMatchObject({ period: "الدورة دي (من يوم القبض)" });
    expect((await moneyQuery.run({ metric: "total" }, { ...ctx, salaryDay: async () => undefined })).response).toMatchObject({ period: "الشهر ده" });
  });

  it("maps the model's periods to Cairo calendar ranges", () => {
    const now = new Date("2026-09-22T10:00:00Z");
    expect(periodFor("last_year", {}, now).input).toEqual({ period: "custom", startDate: "2025-01-01", endDate: "2025-12-31" });
    expect(periodFor("last_90_days", {}, now).input).toEqual({ period: "custom", startDate: "2026-06-25", endDate: "2026-09-22" });
    expect(periodFor("custom", { from: "2026-03-01", to: "2026-03-30" }, now).input).toMatchObject({ startDate: "2026-03-01", endDate: "2026-03-30" });
  });

  it("refuses a custom period it cannot read instead of answering with today's figure", async () => {
    expect(customPeriodProblem({ from: "2026-03-01", to: "2026-03-30" })).toBeNull();
    expect(customPeriodProblem({ from: "2026-03-01" })).toBeNull();
    expect(customPeriodProblem({})).toBe("from");
    expect(customPeriodProblem({ from: "1 March" })).toBe("from");
    expect(customPeriodProblem({ from: "2026-02-30" })).toBe("from");
    expect(customPeriodProblem({ from: "2026-03-01", to: "March 30" })).toBe("to");
    expect(customPeriodProblem({ from: "2026-03-30", to: "2026-03-01" })).toBe("order");
    vi.mocked(getFinanceSummary).mockClear();
    const result = await moneyQuery.run({ metric: "total", period: "custom", from: "امبارح" }, ctx);
    expect(result.response).toMatchObject({ ok: false, error: "invalid_period", field: "from" });
    expect(getFinanceSummary).not.toHaveBeenCalled();
  });
});

describe("app_help", () => {
  it("returns the guide's steps and a screen to open", async () => {
    const result = await appHelpTool.run({ question: "إزاي أربط رسايل البنك SMS" }, ctx);
    expect(result.response).toMatchObject({ ok: true, found: true });
    // The phone app's own path: the bank-messages card lives on «المزيد».
    expect(result.card).toMatchObject({ kind: "guide", route: "/more" });
  });

  it("opens each topic's screen in the phone app, never the subscription screen for a coach plan", async () => {
    const wallet = await appHelpTool.run({ question: "ازاي أضيف محفظة فودافون كاش" }, ctx);
    expect(wallet.card).toMatchObject({ kind: "guide", route: "/more/wallets" });
    const goal = await appHelpTool.run({ question: "ازاي أعمل هدف ادخار لعربية" }, ctx);
    expect(goal.card).toMatchObject({ kind: "guide", route: "/more/goals" });
  });

  it("says what the call can do by its profile: only the coach keeps reminders, and none leave the app", async () => {
    const standard = await appHelpTool.run({ question: "ازاي أعمل صاروخ؟" }, ctx);
    expect(standard.response.cannot).toContain("تذكير أو منبّه في ميعاد");
    const coach = await appHelpTool.run({ question: "ازاي أعمل صاروخ؟" }, { ...ctx, coach: true });
    expect(coach.response.can).toContain("يظبط تذكير جوه التطبيق بموافقتك");
    expect(coach.response.cannot).toContain("رسايل أو تذكير برّه التطبيق (واتساب أو SMS)");
  });

  it("says when the guide has nothing, instead of inventing steps", async () => {
    const result = await appHelpTool.run({ question: "zzqx ممكن تعملي بيتزا" }, ctx);
    expect(result.response).toMatchObject({ ok: true, found: false });
    expect(result.card).toBeUndefined();
  });
});

describe("memory", () => {
  it("never keeps age or gender", async () => {
    expect((await memoryTool.run({ op: "remember", fact: "أنا عندي 45 سنة" }, ctx)).response).toMatchObject({ ok: false, error: "not_kept" });
    expect((await memoryTool.run({ op: "remember", fact: "انا ست بيت" }, ctx)).response).toMatchObject({ ok: false, error: "not_kept" });
  });

  it("keeps money owed on a date as a note it never calls recorded, and points the coach to a commitment", async () => {
    const fact = "لازم يرجع لخالد التمنمية جنيه يوم 15";
    const plain = (await memoryTool.run({ op: "remember", fact }, ctx)).response as { kept_as?: string; say: string };
    expect(plain.kept_as).toBe("note");
    expect(plain.say).toContain("متقولش إنها اتسجلت");
    const coach = (await memoryTool.run({ op: "remember", fact }, { ...ctx, coach: true })).response as { say: string };
    expect(coach.say).toContain("commitment_add");
    // A preference with no amount is remembered as before.
    expect((await memoryTool.run({ op: "remember", fact: "بيحب يتكلم باختصار" }, ctx)).response).toEqual({ ok: true, say: "قول إنك هتفتكر ده في جملة قصيرة." });
  });

  it("says a payday or income it was told went to the profile, never that it counts nowhere", async () => {
    // putMemory writes a routed slot to the profile (decision 0071) and says so with true.
    vi.mocked(putMemory).mockResolvedValueOnce(true);
    const income = (await memoryTool.run({ op: "remember", fact: "مرتبي 15000 في الشهر", slot: "income.monthly" }, ctx)).response as { kept_as?: string; say: string; value?: number };
    expect(income).toMatchObject({ ok: true, kept_as: "profile", field: "income_level", value: 15_000 });
    expect(income.say).toContain("الدخل الشهري اتحدّث في ملفه");
    expect(income.say).not.toContain("مش داخلة في أي حساب");
    vi.mocked(putMemory).mockResolvedValueOnce(false);
    const payday = (await memoryTool.run({ op: "remember", fact: "بقبض يوم 25", slot: "income.payday" }, ctx)).response;
    expect(payday).toMatchObject({ ok: true, kept_as: "profile", field: "salary_day", value: 25 });
  });
});

describe("instructions", () => {
  it("stay short: they are billed again on every turn", () => {
    const instruction = buildInstruction({ snapshot: { firstName: null, title: null, text: "" }, persona: "loji", noteTag: "#abc123" });
    // v4 (decision 0076): about 7,400 characters, down from 10,400, with every rule that protects money kept. The
    // context is re-read on every model response, so it must not grow without a measured reason.
    expect(instruction.length).toBeLessThan(8_000);
    expect(instruction).toContain("EGYPTIAN ARABIC");
    expect(instruction).toContain("أنا فاهمة");
    // The voice is written in Egyptian, with the words it never uses.
    expect(instruction).toContain("كلي آذان صاغية");
    expect(instruction).toContain("Never announce what you are about to do");
    expect(instruction).toContain("من ذاكرة كلام سابق");
  });

  it("use the profile's title, never an invented one", () => {
    expect(buildInstruction({ snapshot: { firstName: "منى", title: "دكتورة", text: "" }, persona: "hazem", noteTag: "#abc123" })).toContain("يا دكتورة");
    expect(buildInstruction({ snapshot: { firstName: null, title: null, text: "" }, persona: "hazem", noteTag: "#abc123" })).toContain("Do not invent a title");
  });

  it("open a new call without numbers, and continue a dropped one without greeting again", () => {
    expect(openingNote(false, [])).toContain("من غير أرقام");
    expect(openingNote(true, [{ role: "user", text: "صرفت كام" }])).toContain("من غير تحية جديدة");
  });
});

describe("honorificFor", () => {
  it("takes the title, and its gender, from the profession as written", () => {
    expect(honorificFor("دكتورة أسنان")).toBe("دكتورة");
    expect(honorificFor("طبيب")).toBe("دكتور");
    expect(honorificFor("مهندس برمجيات")).toBe("باشمهندس");
    expect(honorificFor("محامية")).toBe("أستاذة");
    expect(honorificFor("سواق")).toBeNull();
    expect(honorificFor(null)).toBeNull();
  });
});

describe("money_query: a business's own ledger", () => {
  it("reads the user's business apart from their own money, and says whose figures they are", async () => {
    ctx.app.business = vi.fn(async () => ({ id: 31, name: "ورشة النجارة" }));
    const result = await moneyQuery.run({ metric: "total", scope: "business" }, ctx);
    expect(vi.mocked(getFinanceSummary).mock.calls.at(-1)?.[0]).toMatchObject({ userId: 7, userType: "local", businessId: 31 });
    expect(String(result.response.period)).toContain("مشروع ورشة النجارة");
    // The personal question that follows reads the personal ledger.
    await moneyQuery.run({ metric: "total" }, ctx);
    expect(vi.mocked(getFinanceSummary).mock.calls.at(-1)?.[0]).not.toHaveProperty("businessId");
  });

  it("says plainly when there is no business, when the plan has none, and what only the person's ledger answers", async () => {
    ctx.app.business = vi.fn(async () => "none" as const);
    expect((await moneyQuery.run({ metric: "total", scope: "business" }, ctx)).response).toMatchObject({ ok: false, error: "no_business" });
    ctx.app.business = vi.fn(async () => "not_in_plan" as const);
    expect((await moneyQuery.run({ metric: "breakdown", scope: "business" }, ctx)).response).toMatchObject({ ok: false, error: "not_in_plan" });
    expect((await moneyQuery.run({ metric: "balance", scope: "business" }, ctx)).response).toMatchObject({ ok: false, error: "personal_only" });
  });
});

describe("money_query & app_help: transfers, investments, bank wallets, bank messages, and negative help", () => {
  it("reads transfer and investment totals and transaction lists", async () => {
    vi.mocked(getFinanceSummary).mockResolvedValueOnce({
      period: { kind: "custom", key: "p", label: "p", startDate: new Date("2026-09-01T00:00:00Z"), endDate: new Date("2026-09-30T00:00:00Z"), salaryDay: 25, daysElapsed: 10, daysTotal: 30, isSalaryCycle: true },
      totalIncome: 14_000, totalExpense: 2_800, totalTransfers: 4_500, totalInvestments: 7_200,
      netFlow: 11_200, transactionCount: 15, expenseCount: 10, incomeCount: 1, dailyAverageExpense: 280,
    } as never);
    const tr = await moneyQuery.run({ metric: "total", type: "transfer" }, { ...ctx, channel: "chat" });
    expect(tr.response).toMatchObject({ ok: true, facts: [{ label: expect.stringContaining("تحويلات"), value: 4_500 }] });

    vi.mocked(getFinanceSummary).mockResolvedValueOnce({
      period: { kind: "custom", key: "p", label: "p", startDate: new Date("2026-09-01T00:00:00Z"), endDate: new Date("2026-09-30T00:00:00Z"), salaryDay: 25, daysElapsed: 10, daysTotal: 30, isSalaryCycle: true },
      totalIncome: 14_000, totalExpense: 2_800, totalTransfers: 4_500, totalInvestments: 7_200,
      netFlow: 11_200, transactionCount: 15, expenseCount: 10, incomeCount: 1, dailyAverageExpense: 280,
    } as never);
    const inv = await moneyQuery.run({ metric: "total", type: "investment" }, { ...ctx, channel: "chat" });
    expect(inv.response).toMatchObject({ ok: true, facts: [{ label: expect.stringContaining("استثمارات"), value: 7_200 }] });

    vi.mocked(getFinanceTransactions).mockResolvedValueOnce({
      transactions: [{ id: 88, type: "investment", amount: 5_000, category: "ذهب", description: "سبيكة ذهب", date: "2026-09-19" }],
      totalMatched: 1,
    } as never);
    const invTx = await moneyQuery.run({ metric: "transactions", type: "investment" }, { ...ctx, channel: "chat" });
    expect(getFinanceTransactions).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ transactionTypes: ["investment"] }));
    expect(invTx.response).toMatchObject({ facts: [{ label: "سبيكة ذهب", value: 5_000, expense_id: 88, date: "2026-09-19" }] });
  });

  it("surfaces wallet provider, last_four, bank_message source, and credit owed inline without duplicate entered[]", async () => {
    vi.mocked(getWalletSummary).mockResolvedValueOnce({
      totalBalance: 15_000,
      walletCount: 2,
      wallets: [
        { id: 1, name: "فيزا CIB", provider: "cib", lastFourDigits: "4321", source: "bank_message", creditMeaning: "owed", balance: -3_500, observedDay: "2026-09-21" },
        { id: 2, name: "فودافون كاش", provider: "vodafone_cash", source: "manual", balance: 18_500, observedDay: "2026-09-20" },
      ],
    } as never);
    const res = await moneyQuery.run({ metric: "balance" }, { ...ctx, channel: "chat" });
    expect(res.response).not.toHaveProperty("entered");
    expect(res.response).toMatchObject({
      facts: expect.arrayContaining([
        expect.objectContaining({ label: "فيزا CIB (عليه)", value: 3_500, provider: "cib", last_four: "4321", source: "bank_message", credit: "owed" }),
        expect.objectContaining({ label: "فودافون كاش", value: 18_500, provider: "vodafone_cash", source: "manual" }),
      ]),
    });
    expect(String(res.response.coverage)).toContain("رسالة بنك");
  });

  it("includes pending bank capture messages alongside clarification questions", async () => {
    vi.mocked(readPendingBankMessages).mockResolvedValueOnce({
      count: 1,
      items: [{ id: 901, amount: 420, currency: "EGP", merchant: "كارفور", source: "CIB", card_last_four: "4321", day: "2026-09-21", kind: "expense" }],
    });
    const res = await moneyQuery.run({ metric: "pending" }, { ...ctx, channel: "chat" });
    expect(res.response).toMatchObject({
      ok: true,
      count: 2,
      bank_messages_count: 1,
      bank_messages: [{ id: 901, amount: 420, merchant: "كارفور", source: "CIB", card_last_four: "4321" }],
    });
  });

  it("omits cannot when app_help finds a matching feature and returns found: false on unsupported queries", async () => {
    const found = await appHelpTool.run({ question: "إزاي أربط رسائل البنك؟" }, ctx);
    expect(found.response).toMatchObject({ ok: true, found: true });
    expect(found.response).not.toHaveProperty("cannot");

    const missing = await appHelpTool.run({ question: "إزاي أشتري بيتكوين أو أسهم من التطبيق؟" }, ctx);
    expect(missing.response).toMatchObject({ ok: true, found: false, can: expect.any(Array), cannot: expect.any(Array) });
  });
});
