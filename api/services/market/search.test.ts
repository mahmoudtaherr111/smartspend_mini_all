import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/redis-client", async () => (await import("./test-kit")).redisMock());
vi.mock("../../lib/settings-cache", async () => (await import("./test-kit")).settingsMock());
vi.mock("../../lib/ai-ledger", () => ({ recordAiLedger: vi.fn(async () => undefined) }));
vi.mock("../../lib/feature-switches", () => ({ assertDailyAiCost: vi.fn(async () => undefined) }));
vi.mock("../../lib/ai-pricing", async () => (await import("./test-kit")).pricingMock(() => import("../../../contracts/ai-models")));

import { recordAiLedger } from "../../lib/ai-ledger";
import { extractJsonObject, evidenceHas, toNumber } from "./grounded-lookup";
import { searchFinance, looksLikeAdvice } from "./search";
import { foldMarketText } from "../../../contracts/market";
import { gemini, groundedReply, installFetch, resetRedis, settingsState } from "./test-kit";
import type { MarketCallContext } from "./types";

const NOW = new Date("2026-12-10T10:00:00Z");
const ctx = (extra: Partial<MarketCallContext> = {}): MarketCallContext => ({ identity: { userId: 7, userType: "local" }, now: NOW, ...extra });
const answer = { answer: "البنك المركزي أبقى على سعر الفايدة ثابت في آخر اجتماع للجنة السياسة النقدية.", figures: [{ label: "سعر الإقراض", value: 27.25, unit: "%" }], page_time: "2026-12-04" };
const allowed: Array<[string, string]> = [["cbe.org.eg", "https://vertexaisearch.example/redirect/9"]];

beforeEach(() => {
  resetRedis();
  settingsState.values = {};
  installFetch();
  vi.mocked(recordAiLedger).mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe("searchFinance", () => {
  it("answers an in-domain question from an allowlisted page, with the source and time", async () => {
    gemini.queue.push(groundedReply(answer, allowed));
    const result = await searchFinance("هل البنك المركزي غيّر سعر الفايدة؟", ctx());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.answer).toContain("سعر الفايدة");
    expect(result.sources).toEqual([{ name: "cbe.org.eg", url: "https://vertexaisearch.example/redirect/9" }]);
    expect(result.facts[0]).toMatchObject({ value: 27.25, unit: "%", source: { name: "cbe.org.eg" }, basis: "grounded" });
    expect(result.asOf).toBe(NOW.toISOString());
    expect(result.asOfDisplay).toMatch(/^2026-12-10 /);
    expect(result.costUsd).toBeGreaterThan(0);
    expect(vi.mocked(recordAiLedger).mock.calls[0][0]).toMatchObject({ channel: "voice_market_search" });
    expect(JSON.stringify(gemini.calls[0].body)).toContain("cbe.org.eg");
  });

  it("serves the same question asked another way from the cache, for any user", async () => {
    gemini.queue.push(groundedReply(answer, allowed));
    await searchFinance("هل البنك المركزي غيّر سعر الفايدة؟", ctx());
    const again = await searchFinance("يا سمارت هل البنك المركزي غير سعر الفايدة", ctx({ identity: { userId: 70, userType: "oauth" } }));
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true, fromCache: true, costUsd: 0 });
    expect(gemini.calls).toHaveLength(1);
  });

  it("refuses an out-of-domain question before spending anything", async () => {
    expect(await searchFinance("مين كسب الماتش امبارح", ctx())).toMatchObject({ ok: false, reason: "out_of_domain", costUsd: 0 });
    expect(gemini.calls).toHaveLength(0);
  });

  it("refuses a request for advice or a forecast, in the question and in what the pages say", async () => {
    for (const question of ["أشتري دهب ولا أستنى", "ايه أحسن سهم في البورصة", "الدولار هيرتفع الأسبوع الجاي؟", "should I buy gold"]) {
      expect(await searchFinance(question, ctx())).toMatchObject({ ok: false, reason: "advice_refused", costUsd: 0 });
    }
    gemini.queue.push(groundedReply({ answer: "الشهادات فايدتها عالية وننصحك بشراء شهادة بنك مصر الآن.", figures: [] }, allowed));
    expect(await searchFinance("ايه فايدة شهادات بنك مصر", ctx())).toMatchObject({ ok: false, reason: "no_confirmed_value" });
    expect(gemini.calls).toHaveLength(1);
  });

  it("accepts only a source from the allowlist", async () => {
    gemini.queue.push(groundedReply(answer, [["random-blog.example", "https://vertexaisearch.example/redirect/5"]]));
    expect(await searchFinance("سعر الفايدة عند البنك المركزي", ctx())).toMatchObject({ ok: false, reason: "no_confirmed_value" });
  });

  it("keeps only the allowlisted sources when a page of another site was read too", async () => {
    gemini.queue.push(groundedReply(answer, [["random-blog.example", "https://v.example/1"], ["www.fra.gov.eg", "https://v.example/2"]]));
    const result = await searchFinance("قرارات الرقابة المالية عن الصناديق", ctx());
    expect(result.ok && result.sources).toEqual([{ name: "fra.gov.eg", url: "https://v.example/2" }]);
  });

  it("takes the allowlist and the topics from the admin's settings", async () => {
    settingsState.values = { market_search_domains: "example.org\nsarf.example", market_search_topics: "تأمين" };
    gemini.queue.push(groundedReply(answer, [["cbe.org.eg", "https://v.example/1"]]));
    expect(await searchFinance("سعر الفايدة", ctx())).toMatchObject({ ok: false, reason: "out_of_domain" });
    expect(await searchFinance("وثيقة تأمين الحياة", ctx())).toMatchObject({ ok: false, reason: "no_confirmed_value" });
  });

  it("stops a user at the search quota and a call at its own, but not a cache hit", async () => {
    settingsState.values = { market_search_user_daily: "1" };
    gemini.queue.push(groundedReply(answer, allowed));
    await searchFinance("سعر الفايدة عند البنك المركزي", ctx());
    expect(await searchFinance("ايه هي الشهادات الجديدة", ctx())).toMatchObject({ ok: false, reason: "quota" });
    expect(await searchFinance("سعر الفايدة عند البنك المركزي", ctx())).toMatchObject({ ok: true, fromCache: true });

    resetRedis();
    settingsState.values = { market_search_call: "1" };
    gemini.queue.push(groundedReply(answer, allowed));
    await searchFinance("سعر الفايدة عند البنك المركزي", ctx({ callId: "c1" }));
    expect(await searchFinance("ايه هي الشهادات الجديدة", ctx({ callId: "c1" }))).toMatchObject({ ok: false, reason: "quota" });
  });

  it("returns search_unavailable when Google Search is refused, and never a guess", async () => {
    gemini.queue.push({ status: 429 }, { status: 429 }, { status: 429 });
    expect(await searchFinance("سعر الفايدة عند البنك المركزي", ctx())).toMatchObject({ ok: false, reason: "search_unavailable" });
  });

  it("can be switched off", async () => {
    settingsState.values = { market_enabled_search: "false" };
    expect(await searchFinance("سعر الفايدة", ctx())).toMatchObject({ ok: false, reason: "disabled" });
  });
});

describe("the policy's helpers", () => {
  it("tells a request for advice from a request for a fact", () => {
    const advice = ["اشتري دهب", "هشتري سهم ايه", "انصحني بشهادة", "الدولار هينزل", "توقعات الدهب", "ايه أفضل شهادة", "will gold go up"];
    const facts = ["سعر بيع الدولار النهاردة", "سعر الشراء في بنك مصر", "اشتراك في الشهادة الثلاثية", "ايه هي شروط الشهادة البلاتينية", "الحد الأدنى لفتح وديعة"];
    expect(advice.map((text) => looksLikeAdvice(foldMarketText(text)))).toEqual(advice.map(() => true));
    expect(facts.map((text) => looksLikeAdvice(foldMarketText(text)))).toEqual(facts.map(() => false));
  });

  it("reads the model's JSON out of a fence, with braces inside strings", () => {
    expect(extractJsonObject('```json\n{"a": "x}y", "b": {"c": 1}}\n```')).toEqual({ a: "x}y", b: { c: 1 } });
    expect(extractJsonObject("no json here")).toBeNull();
    expect(extractJsonObject('{"a": ')).toBeNull();
  });

  it("reads numbers as pages write them and finds them in the quoted line", () => {
    expect(toNumber("٦٬١٢٥٫٥")).toBe(6125.5);
    expect(toNumber("6,125")).toBe(6125);
    expect(toNumber("abc")).toBeNull();
    expect(toNumber(null)).toBeNull();
    expect(evidenceHas("عيار 21: 6,125 جنيه", 6125)).toBe(true);
    expect(evidenceHas("49.30 / 49.40", 49.4)).toBe(true);
    expect(evidenceHas("السعر اليوم", 6125)).toBe(false);
    expect(evidenceHas("", 1)).toBe(false);
  });
});
