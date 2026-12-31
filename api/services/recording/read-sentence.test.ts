/**
 * The recording service around a fake engine: admission before anything is read, what each
 * outcome answers, the one log row and the one clarification row it writes, and a reading no
 * provider could give.
 */
import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { classificationLogs, pendingClarifications, userAnalytics } from "../../../db/schema";
import type { LlmAttempt } from "../../lib/llm-router";
import { storedShape } from "../../lib/understanding/bridge";
import { UnderstandingUnavailableError, VERSIONS, type Understanding, type UnderstandInput, type UnderstoodEvent } from "../../lib/understanding/engine";
import { assembleContext } from "../../lib/understanding/reading-context";

const h = vi.hoisted(() => {
  const order: string[] = [];
  const inserts: Array<{ table: unknown; values: Record<string, unknown> }> = [];
  let nextId = 500;
  const methods = {
    insert: vi.fn((table: unknown) => ({
      values: vi.fn(async (values: Record<string, unknown>) => {
        inserts.push({ table, values });
        return [{ insertId: nextId++ }];
      }),
    })),
    select: vi.fn(() => {
      const chain: Record<string, unknown> = {};
      for (const name of ["from", "where", "orderBy"]) chain[name] = () => chain;
      chain.limit = async () => [{ id: 9, tokens: 250 }];
      return chain;
    }),
  };
  const db = { ...methods, transaction: async <T>(persist: (tx: typeof methods) => Promise<T>) => persist(methods) };
  return {
    order, inserts, db,
    reset: () => { order.length = 0; inserts.length = 0; nextId = 500; },
    settings: {} as Record<string, string>,
    dailyCount: 0,
    charged: 0,
    budgetError: null as Error | null,
    budget: { limit: 50_000, used: 0, remaining: 50_000, plan: "free" as "free" | "pro", perRequestMax: 384 },
  };
});

vi.mock("../../queries/connection", () => ({ db: h.db, getDb: () => h.db }));
vi.mock("../../lib/settings-cache", () => ({
  getSystemSettings: vi.fn(async () => { h.order.push("settings"); return h.settings; }),
}));
vi.mock("../../lib/ai-usage-policy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/ai-usage-policy")>();
  return {
    ...actual,
    countDailyAiRequests: vi.fn(async () => { h.order.push("daily"); return h.dailyCount; }),
    assertAiBudget: vi.fn(async () => {
      h.order.push("budget");
      if (h.budgetError) throw h.budgetError;
      return h.budget;
    }),
    trackAiTokens: vi.fn(async () => undefined),
  };
});
vi.mock("../../lib/ai-ledger", () => ({ recordAiLedger: vi.fn(async () => undefined), recordModelCalls: vi.fn() }));
vi.mock("../ai-cost-policy", () => ({ recordAICostMetric: vi.fn(async () => undefined) }));
vi.mock("./admission", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./admission")>();
  return {
    ...actual,
    reserveRecording: vi.fn(async (...[user, , settings, planTokens]: Parameters<typeof actual.reserveRecording>) => {
      h.order.push("admission");
      const limits = actual.recordingLimits(settings, user);
      if (h.dailyCount >= limits.daily) throw new TRPCError({ code: "FORBIDDEN", message: `(${limits.daily})` });
      return { lease: { owner: user, attempt: 1, id: 1, charged: h.charged }, plan: planTokens(h.budget.remaining).plan };
    }),
    completeRecording: vi.fn(async (_lease, _tokens, persist: (tx: typeof h.db) => Promise<unknown>) => persist(h.db)),
    settleRecording: vi.fn(async () => undefined),
  };
});

import { recordAiLedger, recordModelCalls } from "../../lib/ai-ledger";
import { assertAiBudget, estimateTokensFromText, getAiBudget, trackAiTokens } from "../../lib/ai-usage-policy";
import { chargeableTokens, readSentence, READING_LOG_VERSION, UNAVAILABLE_MESSAGE, type ReadSentenceDeps } from "./read-sentence";
import { settleRecording } from "./admission";

const user = { id: 31, type: "local" as const, plan: "free" };
const context = assembleContext({
  today: "2026-11-11", weekday: "Wednesday",
  contacts: [{ name: "أحمد" }],
  commitments: [{ cashflowId: 41, title: "مدرسة سلمى", kindLabel: "مدرسة", amount: 6500, dueDay: "2026-11-15", person: null }],
  wallets: [{ id: 7, name: "CIB" }],
});

const attempt: LlmAttempt = { slug: "alpha", model: "alpha-1", ok: true, latencyMs: 40, promptTokens: 900, completionTokens: 120, cachedTokens: 600, totalTokens: 1020 };

function ev(over: Partial<UnderstoodEvent> = {}): UnderstoodEvent {
  const base = {
    quote: "دفعت مصاريف المدرسة 6500", amount: 6500, kind: "spending", flow: "out", category: "education", sub: "school_fees",
    what: "مصاريف المدرسة", person: "", personRole: "none", personRelation: "", commitment: "c1", installments: 0, wallet: "w1",
    date: "", doubt: "none", flags: [], reasons: [], commitmentId: 41, commitmentDueDay: "2026-11-15", walletId: 7, ...over,
  } as Omit<UnderstoodEvent, "stored">;
  return { ...base, stored: storedShape(base) } as UnderstoodEvent;
}

function understanding(over: Partial<Understanding> = {}): Understanding {
  return {
    outcome: "save", events: [ev()], ignored: [], numbers: [], reasons: [], source: "model",
    usage: { attempts: [attempt], servedBy: "alpha", model: "alpha-1", degradedSchema: false, promptTokens: 900, completionTokens: 120, cachedTokens: 600, totalTokens: 1020, latencyMs: 40 },
    versions: { ...VERSIONS }, problems: [], ...over,
  };
}

function deps(result: Understanding | (() => never)): ReadSentenceDeps & { seen: UnderstandInput[] } {
  const seen: UnderstandInput[] = [];
  return {
    seen,
    understand: vi.fn(async (input: UnderstandInput) => {
      h.order.push("understand");
      seen.push(input);
      return typeof result === "function" ? result() : result;
    }),
    loadContext: vi.fn(async () => context),
    resolveRoutes: vi.fn(async () => [{ slug: "alpha", protocol: "openai" as const, baseUrl: "", apiKey: "k", model: "alpha-1", priority: 0 }]),
  };
}

const logRow = () => h.inserts.find((entry) => entry.table === classificationLogs)?.values;
const clarificationRow = () => h.inserts.find((entry) => entry.table === pendingClarifications)?.values;

beforeEach(() => {
  h.reset();
  h.settings = {};
  h.dailyCount = 0;
  h.charged = 0;
  h.budgetError = null;
  h.budget = { limit: 50_000, used: 0, remaining: 50_000, plan: "free", perRequestMax: 384 };
  vi.mocked(assertAiBudget).mockClear();
  vi.mocked(recordModelCalls).mockClear();
  vi.mocked(recordAiLedger).mockClear();
  vi.mocked(settleRecording).mockClear();
  vi.mocked(trackAiTokens).mockClear();
});

describe("what a reading takes from the monthly recording tokens", () => {
  it("counts input served from the provider's cache at a tenth, or at the admin's weight", () => {
    // 9,000 input tokens of which 6,000 came from the cache, and 100 out.
    expect(chargeableTokens(9_100, 6_000, {})).toBe(3_700);
    expect(chargeableTokens(9_100, 6_000, { recording_cached_token_weight: "1" })).toBe(9_100);
    expect(chargeableTokens(9_100, 6_000, { recording_cached_token_weight: "0" })).toBe(3_100);
    expect(chargeableTokens(9_100, 6_000, { recording_cached_token_weight: "abc" })).toBe(3_700);
    expect(chargeableTokens(9_100, 6_000, { recording_cached_token_weight: "7" })).toBe(9_100);
    expect(chargeableTokens(100, 500, {})).toBe(10);
  });
});

describe("admission", () => {
  it("checks the plan switch, the daily limit and the budget, in that order, before the engine reads", async () => {
    const d = deps(understanding());
    await readSentence({ user, text: "دفعت مصاريف المدرسة 6500", channel: "text" }, d);
    expect(h.order).toEqual(["settings", "budget", "admission", "understand"]);
    expect(d.seen[0]).toMatchObject({ text: "دفعت مصاريف المدرسة 6500", settings: h.settings, maxOutputTokens: 384 });
    expect(d.seen[0].context).toBe(context);
  });

  it("refuses a plan whose parse switch is off before counting anything", async () => {
    h.settings = { free_ai_parse: "false" };
    const d = deps(understanding());
    await expect(readSentence({ user, text: "x 5", channel: "text" }, d)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.order).toEqual(["settings"]);
    expect(h.inserts).toEqual([
      {
        table: userAnalytics,
        values: {
          userId: user.id,
          userType: user.type,
          event: "recording_refused",
          metadata: { reason: "feature_parse" },
        },
      },
    ]);
  });

  it("refuses at the daily limit with the plan's own limit, before reading", async () => {
    h.settings = { free_daily_limit: "3" };
    h.dailyCount = 3;
    const d = deps(understanding());
    await expect(readSentence({ user, text: "x 5", channel: "voice" }, d)).rejects.toThrow("(3)");
    expect(h.order).toEqual(["settings", "budget", "admission"]);
  });

  it("stops at the budget, and skips the gate a recording already passed", async () => {
    h.budgetError = new TRPCError({ code: "FORBIDDEN", message: "budget" });
    const d = deps(understanding());
    await expect(readSentence({ user, text: "x 5", channel: "voice", gateChecked: true }, d)).rejects.toThrow("budget");
    expect(h.order).toEqual(["settings", "budget"]);
    expect(d.understand).not.toHaveBeenCalled();
  });

  it.each(["free", "pro"] as const)("requires %s monthly headroom for the actual prompt before calling a provider", async (plan) => {
    const planUser = { ...user, plan };
    const text = "دفعت 65 قهوة";
    const d = deps(understanding());
    h.budget = { ...h.budget, plan, remaining: 5_000, perRequestMax: plan === "free" ? 384 : 1_024 };
    await expect(readSentence({ user: planUser, text, channel: "voice", gateChecked: true }, d)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(assertAiBudget).toHaveBeenCalledTimes(1);
    expect(assertAiBudget).toHaveBeenCalledWith(planUser, "parse", estimateTokensFromText(text), h.settings, {
      recordingQuality: true, recordingBudget: { limit: plan === "free" ? 50_000 : 500_000, used: 0 },
    });
    expect(d.understand).not.toHaveBeenCalled();
    expect(h.inserts).toEqual([]);

    h.budget.remaining = 20_000;
    await readSentence({ user: planUser, text, channel: "text" }, d);
    expect(d.seen[0].maxOutputTokens).toBe(h.budget.perRequestMax);
  });

  it("budgets the selected prompt detail and only sends fallback routes that fit", async () => {
    h.budget.remaining = 10_500;
    const text = "دفعت 65 قهوة";
    const d = deps(understanding());
    const first = (await d.resolveRoutes!("free", {}))[0];
    const second = { ...first, slug: "beta", priority: 1 };
    vi.mocked(d.resolveRoutes!).mockResolvedValue([second, first]);

    await expect(readSentence({ user, text, channel: "text" }, d)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(d.seen).toEqual([]);

    h.settings.understanding_prompt_detail = "compact";
    await readSentence({ user, text, channel: "text" }, d);
    expect(d.seen[0].routes).toEqual([first]);
    h.budget.remaining = 20_000;
    await readSentence({ user, text, channel: "text" }, d);
    expect(d.seen[1].routes).toEqual([first, second]);
  });
});

describe("recording quality budget", () => {
  const shared = { recordingQuality: true };
  const pro = { ...user, plan: "pro" };

  it("shares the higher parse request cap while preserving each account's balance", async () => {
    const settings = { free_token_limit: "30000", pro_token_limit: "300000", free_max_per_request: "1150", pro_max_per_request: "1000" };
    await expect(getAiBudget(user, "parse", settings, shared)).resolves.toMatchObject({
      limit: 30_000, remaining: 29_750, plan: "free", perRequestMax: 1_150,
    });
    await expect(getAiBudget(pro, "parse", settings, shared)).resolves.toMatchObject({
      limit: 300_000, remaining: 299_750, plan: "pro", perRequestMax: 1_150,
    });
    await expect(getAiBudget(pro, "parse", settings)).resolves.toMatchObject({ perRequestMax: 1_000 });
    await expect(getAiBudget(user, "speech", settings, shared)).resolves.toMatchObject({ perRequestMax: 1_150 });
  });

  it("shares the default cap while respecting a disabled plan or Ultra's separate cap", async () => {
    await expect(getAiBudget(user, "parse", {}, shared)).resolves.toMatchObject({ perRequestMax: 1_024 });
    await expect(getAiBudget(user, "parse", { free_max_per_request: "0" }, shared)).resolves.toMatchObject({ perRequestMax: 0 });
    await expect(getAiBudget({ ...user, plan: "ultra" }, "parse", {}, shared)).resolves.toMatchObject({ perRequestMax: 1_536 });
  });
});

describe("each outcome", () => {
  it("withholds the proposed ledger entries when their server reading cannot be stored", async () => {
    h.db.insert.mockImplementationOnce(() => { throw new Error("storage unavailable"); });
    await expect(readSentence({ user, text: "نت 300", channel: "text" }, deps(understanding()))).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    expect(trackAiTokens).toHaveBeenCalledTimes(1);
  });
  it("saves a clean reading: auto_save, its items, one slim log row, no question", async () => {
    const result = await readSentence({ user, text: "دفعت مصاريف المدرسة 6500", channel: "text" }, deps(understanding()));
    expect(result).toMatchObject({
      text: "دفعت مصاريف المدرسة 6500", decision: "auto_save", overallConfidence: 100, parsedBy: "ai", model: "alpha-1",
      classificationLogId: 500,
      items: [{ amount: 6500, category: "تعليم", subCategory: "مدرسة", type: "expense", reading: { commitmentId: 41, walletId: 7, kind: "spending" } }],
    });
    expect(result.clarificationQuestion).toBeUndefined();
    expect(result.clarificationId).toBeUndefined();
    expect(result.trace).toMatchObject({ engine: "understanding_engine.v1", route: "expense_parse", decision: "auto_save", itemCount: 1 });
    expect(clarificationRow()).toBeUndefined();

    const row = logRow()!;
    expect(row).toMatchObject({
      userId: 31, userType: "local", originalText: "دفعت مصاريف المدرسة 6500", parsedBy: "ai", decision: "auto_save", confidence: 100,
      classificationVersion: READING_LOG_VERSION, inputChannel: "text", needsFollowup: false, modelUsed: "alpha-1", tokensUsed: 1020,
    });
    expect(READING_LOG_VERSION).toMatch(/^u\d+-p\d+-t[\d.]+-r\d+$/);
    expect(READING_LOG_VERSION.length).toBeLessThanOrEqual(20);
    expect(row.finalResult).toEqual(result.items);
    const trace = row.reasoningTraceLight as Record<string, unknown>;
    expect(Object.keys(trace).sort()).toEqual(["flags", "outcome", "reasons", "recordingRequestId", "route", "usage", "versions"]);
    expect(trace.recordingRequestId).toBe(1);
    expect(JSON.stringify(trace)).not.toContain("دفعت");
  });

  it("shows a flagged reading: review, confidence 60, reasons on the item", async () => {
    const result = await readSentence({ user, text: "t", channel: "text" }, deps(understanding({
      outcome: "show", reasons: ["number_unaccounted"], events: [ev({ flags: ["model_doubt:category"], reasons: ["model_doubt:category"] })],
    })));
    expect(result).toMatchObject({ decision: "review", overallConfidence: 60, items: [{ needsReview: true, reviewReasons: ["number_unaccounted", "model_doubt:category"] }] });
    expect(logRow()).toMatchObject({ decision: "review", needsFollowup: true, ambiguityFlags: ["model_doubt:category"] });
  });

  it("asks: clarify with the question and one clarification row made from the INSERT's own id", async () => {
    const result = await readSentence({ user, text: "دفعت القسط", channel: "voice", stt: { model: "stt-1", tokensUsed: 30, seconds: 4 } }, deps(understanding({
      outcome: "ask", question: "«القسط» كان بكام؟", askAbout: "amount", events: [ev({ amount: 0, reasons: ["amount_missing"] })], reasons: ["amount_missing"],
    })));
    expect(result).toMatchObject({ decision: "clarify", overallConfidence: 0, clarificationQuestion: "«القسط» كان بكام؟", clarificationId: 501, classificationLogId: 500, items: [] });
    expect(result.trace).toMatchObject({ route: "voice_expense_parse", stt: { model: "stt-1", tokensUsed: 30, durationSeconds: 4 } });
    expect(logRow()).toMatchObject({ inputChannel: "voice", modelUsed: "STT: stt-1 | Parse: alpha-1", tokensUsed: 1050, decision: "clarify" });
    expect(clarificationRow()).toMatchObject({
      userId: 31, userType: "local", question: "«القسط» كان بكام؟", originalText: "دفعت القسط", status: "pending",
      contextData: { items: [], classificationLogId: 500, source: "voice", followUps: 0 },
    });
  });

  it("never asks in the sandbox, and opens no row when the caller keeps its own question", async () => {
    const ask = understanding({ outcome: "ask", question: "؟", events: [] });
    const sandbox = await readSentence({ user, text: "t", channel: "text", skipClarification: true }, deps(ask));
    expect(sandbox).toMatchObject({ decision: "review", items: [] });
    expect(sandbox.clarificationQuestion).toBeUndefined();
    expect(logRow()).toMatchObject({ reasoningTraceLight: { clarificationSuppressed: true } });
    h.reset();
    const followUp = await readSentence({ user, text: "t", channel: "text", openClarification: false }, deps(ask));
    expect(followUp).toMatchObject({ decision: "clarify", clarificationQuestion: "؟" });
    expect(followUp.clarificationId).toBeUndefined();
    expect(clarificationRow()).toBeUndefined();
  });

  it("keeps blocked amounts out of draft and save responses on text and voice", async () => {
    for (const channel of ["text", "voice"] as const) {
      const text = "لو دفعت 300 نت";
      const result = await readSentence({ user, text, channel }, deps(understanding({
        outcome: "ask", question: "اكتب العملية كاملة", restateSentence: true, events: [
          ev({ quote: text, amount: 300, flags: ["non_transaction_evidence"] }),
        ],
        reasons: ["financial_evidence_required", "non_transaction_evidence"],
      })));
      expect(result).toMatchObject({ decision: "clarify", restateSentence: true, items: [] });
      const question = h.inserts.findLast(row => row.table === pendingClarifications)?.values;
      expect(question).toMatchObject({ originalText: text, contextData: { restateSentence: true, items: [] } });
      const log = h.inserts.findLast(row => row.table === classificationLogs)?.values;
      expect(log?.finalResult).toEqual([]);
    }
  });

  it("returns an explanation without creating a pending question when nothing happened", async () => {
    const result = await readSentence({ user, text: "لسه هدفع 500", channel: "text" }, deps(understanding({
      outcome: "ask", question: "دي حاجة لسه هتحصل", restateSentence: true, events: [],
      reasons: ["nothing:planned"],
    })));
    expect(result).toMatchObject({ decision: "clarify", noticeOnly: true, items: [] });
    expect(result.clarificationId).toBeUndefined();
    expect(clarificationRow()).toBeUndefined();
  });

  it("skips opening a pending clarification on restatement when the client opts in, while keeping real questions persistent", async () => {
    const restate = await readSentence(
      { user, text: "قهوة خمسين او خمسمية", channel: "voice", skipRestatementClarification: true },
      deps(understanding({
        outcome: "ask", question: "مبلغ العملية مش واضح. اكتب العملية كاملة بالمبلغ اللي اتدفع فعلاً.", askAbout: "amount",
        restateSentence: true, events: [ev({ amount: 50, flags: ["amount_not_in_text"] })],
        reasons: ["financial_evidence_required", "amount_not_in_text"],
      })),
    );
    expect(restate).toMatchObject({
      decision: "clarify", restateSentence: true, askAbout: "amount", items: [],
    });
    expect(restate.clarificationId).toBeUndefined();
    expect(clarificationRow()).toBeUndefined();

    h.reset();
    const realQuestion = await readSentence(
      { user, text: "دفعت الكهربا", channel: "voice", skipRestatementClarification: true },
      deps(understanding({
        outcome: "ask", question: "«الكهربا» كان بكام؟", askAbout: "amount",
        events: [ev({ amount: 0, reasons: ["amount_missing"] })],
        reasons: ["amount_missing"],
      })),
    );
    expect(realQuestion).toMatchObject({
      decision: "clarify", askAbout: "amount", clarificationId: 501, items: [],
    });
    expect(realQuestion.restateSentence).toBeUndefined();
    expect(clarificationRow()).toMatchObject({
      question: "«الكهربا» كان بكام؟", originalText: "دفعت الكهربا", status: "pending",
    });
  });

  it("files business-mode work under the active business", async () => {
    const d = deps(understanding({ events: [ev({ category: "work", sub: "goods_materials", commitment: "", commitmentId: null, businessCategory: "خامات" })] }));
    const result = await readSentence({ user, text: "t", channel: "text", businessMode: true }, d);
    expect(d.loadContext).toHaveBeenCalledWith({ id: 31, type: "local" }, { businessMode: true });
    expect(result.items[0]).toMatchObject({ businessId: 9, category: "عمل", subCategory: "خامات" });
  });

  it("records what the reading cost", async () => {
    await readSentence({ user, text: "t", channel: "text" }, deps(understanding()));
    expect(trackAiTokens).toHaveBeenCalledWith(user, 1020, "parse", "alpha-1");
    expect(recordModelCalls).toHaveBeenCalledWith(user, "parse", [attempt], expect.objectContaining({ model: "alpha-1", tokens: 1020 }));
  });
});

describe("no provider could read", () => {
  it("answers SERVICE_UNAVAILABLE in Egyptian Arabic, records the failed tries and writes no log row", async () => {
    const failed: LlmAttempt[] = [{ slug: "alpha", model: "alpha-1", ok: false, latencyMs: 9, failure: "timeout", promptTokens: 50, completionTokens: 0, totalTokens: 50 }];
    const d = deps(() => { throw new UnderstandingUnavailableError("no", failed, { promptTokens: 50, completionTokens: 0, cachedTokens: 0, totalTokens: 50 }); });
    const error = await readSentence({ user, text: "t", channel: "text" }, d).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(TRPCError);
    expect(error).toMatchObject({ code: "SERVICE_UNAVAILABLE", message: UNAVAILABLE_MESSAGE });
    expect(recordModelCalls).toHaveBeenCalledWith(user, "parse", failed, expect.objectContaining({ tokens: 50 }));
    expect(trackAiTokens).toHaveBeenCalledWith(user, 50, "parse", "alpha-1");
    expect(h.inserts).toEqual([]);
  });

  it("settles an actual provider timeout with its estimate and skips routes the deadline never started", async () => {
    const attempts: LlmAttempt[] = [
      { slug: "alpha", model: "alpha-1", ok: false, latencyMs: 9, failure: "timeout" },
      { slug: "beta", model: "beta-1", ok: false, latencyMs: 0, failure: "timeout" },
    ];
    const d = deps(() => { throw new UnderstandingUnavailableError("no", attempts); });
    await expect(readSentence({ user, text: "دفعت 20 قهوة", channel: "text" }, d)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(recordAiLedger).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      providerSlug: "alpha", modelId: "alpha-1", finishReason: "timeout", metadata: { estimated: true },
    }));
    const tokens = vi.mocked(recordAiLedger).mock.calls[0][0].promptTokens;
    expect(tokens).toBeGreaterThan(0);
    expect(settleRecording).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 1 }), tokens);
  });

  it("uses recordedAt as 'now' when loading reading context within the sane range", async () => {
    const d = deps(understanding());
    const writtenAt = new Date("2026-11-30T21:50:00.000Z"); // 23:50 Cairo on the 30th
    const flushedAt = new Date("2026-12-01T07:00:00.000Z"); // 09:00 Cairo on the 1st
    await readSentence({
      user,
      text: "تاكسي 60",
      channel: "text",
      startedAt: flushedAt.getTime(),
      recordedAt: writtenAt.toISOString(),
    }, d);
    expect(d.loadContext).toHaveBeenCalledWith(
      { id: user.id, type: user.type },
      expect.objectContaining({ now: writtenAt }),
    );
  });

  it("keeps when an offline entry was written with its reading and its question", async () => {
    const writtenAt = "2026-11-30T21:50:00.000Z";
    await readSentence({
      user, text: "دفعت الكهربا", channel: "text", startedAt: Date.parse("2026-12-01T07:00:00.000Z"), recordedAt: writtenAt,
    }, deps(understanding({ outcome: "ask", question: "بكام؟", events: [ev({ amount: 0 })] } as Partial<Understanding>)));
    expect(logRow()?.reasoningTraceLight).toMatchObject({ recordedAt: writtenAt });
    expect(clarificationRow()?.contextData).toMatchObject({ recordedAt: writtenAt });
  });

  it("takes an unanswered reading from the person's tokens once, however often the phone sends it again", async () => {
    const d = deps(() => {
      throw new UnderstandingUnavailableError("no", [{ slug: "alpha", model: "alpha-1", ok: false, latencyMs: 9, failure: "timeout" }]);
    });
    h.charged = 700;
    await expect(readSentence({ user, text: "دفعت 20 قهوة", channel: "text" }, d)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(recordAiLedger).toHaveBeenCalledOnce();
    expect(settleRecording).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 1 }), 0);
  });
});
