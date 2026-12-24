import { beforeEach, describe, expect, it, vi } from "vitest";

const { executeLlmChain, trackAiTokens, recordModelCalls, createLedgerEntry } = vi.hoisted(() => ({
  executeLlmChain: vi.fn(),
  trackAiTokens: vi.fn(),
  recordModelCalls: vi.fn(),
  createLedgerEntry: vi.fn(),
}));

vi.mock("./llm-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./llm-router")>()),
  executeLlmChain,
}));
vi.mock("./ai-usage-policy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ai-usage-policy")>()),
  loadSystemConfig: vi.fn(async () => ({})),
  assertAiBudget: vi.fn(async () => ({ used: 0, limit: 50_000, remaining: 50_000, plan: "pro", perRequestMax: 2_500 })),
  trackAiTokens,
}));
// Agreeing to AI reading is tested in tests/ai-consent.test.ts.
vi.mock("./ai-consent", () => ({ assertAiConsent: vi.fn(async () => undefined) }));
vi.mock("./ai-ledger", () => ({ recordModelCalls }));
vi.mock("../services/ledger-writer", () => ({ createLedgerEntry }));
vi.mock("./receipts/routes", () => ({
  DEFAULT_RECEIPT_MODELS: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash"],
  DEFAULT_RECEIPT_PRIMARY_MODEL: "gemini-3.5-flash-lite",
  resolveReceiptRoutes: async () => [visionRoute],
}));

import { MAX_IMAGE_BASE64_CHARS, guardImagePayloadSize } from "./receipt-image-parser";
import { imageRouter } from "../image-router";
import { assertAiBudget } from "./ai-usage-policy";
import { LlmChainError } from "./llm-router";

const visionRoute = {
  slug: "gemini",
  protocol: "gemini" as const,
  baseUrl: "",
  apiKey: "key",
  model: "gemini-3.5-flash-lite",
  priority: 0,
};
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(100)]).toString("base64");
const user = { id: 1, type: "local", plan: "pro", role: "admin" } as const;

function llmReply(body: Record<string, unknown>, totalTokens = 2_100) {
  const tokens = { promptTokens: totalTokens - 300, completionTokens: 300, cachedTokens: 0, totalTokens };
  return {
    ...tokens,
    text: JSON.stringify(body),
    route: visionRoute,
    latencyMs: 120,
    degradedSchema: false,
    attemptTotals: tokens,
    attempts: [{ slug: visionRoute.slug, model: visionRoute.model, ok: true, latencyMs: 120, ...tokens }],
  };
}

beforeEach(() => vi.clearAllMocks());

describe("receipt-image-parser & image.parseReceipt (v2)", () => {
  it("refuses an image over the cap instead of cutting it short", () => {
    expect(guardImagePayloadSize("data:image/jpeg;base64,AAAA")).toBe("AAAA");
    expect(() => guardImagePayloadSize("A".repeat(MAX_IMAGE_BASE64_CHARS + 1))).toThrow(RangeError);
  });

  it("reads a mixed receipt in ONE multimodal call, returns receiptV2 category groups, and holds it for review", async () => {
    executeLlmChain.mockResolvedValueOnce(
      llmReply({
        st: "ok",
        dt: "retail",
        m: "كارفور",
        d: "2026-12-16",
        cur: "EGP",
        cur_s: "explicit",
        k: "spending",
        tot: 200,
        c: "groceries",
        s: "supermarket",
        desc: "مشتريات كارفور",
        it: [
          { n: "دواء", t: 120, c: "health", s: "pharmacy" },
          { n: "قهوة", t: 80, c: "dining", s: "cafe" },
        ],
        db: "none",
      }),
    );

    const receipt = await imageRouter.createCaller({ user }).parseReceipt({
      imageBase64: jpeg,
      ocrTextHint: "دفعت 999 جنيه من الحساب",
      saveExpense: true,
    });

    expect(executeLlmChain).toHaveBeenCalledOnce();
    expect(executeLlmChain.mock.calls[0]?.[1].images).toHaveLength(1);
    expect(receipt).toMatchObject({
      amount: 200,
      parsedBy: "receipt:v2",
      tokensUsed: 2_100,
      saved: false,
      expenseId: null,
    });
    expect(receipt.receiptV2.recommendedMode).toBe("by_category");
    expect(receipt.receiptV2.categoryGroups).toHaveLength(2);
    expect(createLedgerEntry).not.toHaveBeenCalled();
    expect(trackAiTokens).toHaveBeenCalledWith(user, 2_100, "image", "gemini-3.5-flash-lite");
    expect(recordModelCalls).toHaveBeenCalledOnce();
  });

  it("auto-saves a clean single-category Egyptian receipt with structured receipt metadata when saveExpense is true", async () => {
    executeLlmChain.mockResolvedValueOnce(
      llmReply({
        st: "ok",
        dt: "utility_bill",
        m: "شركة الكهرباء",
        d: "2026-12-15",
        cur: "EGP",
        cur_s: "explicit",
        k: "spending",
        tot: 462,
        c: "bills",
        s: "electricity",
        desc: "فاتورة كهرباء",
        db: "none",
      }),
    );
    createLedgerEntry.mockResolvedValueOnce({ id: 7 });

    const receipt = await imageRouter.createCaller({ user }).parseReceipt({
      imageBase64: jpeg,
      saveExpense: true,
    });

    expect(receipt).toMatchObject({
      amount: 462,
      category: "فواتير",
      subCategory: "كهرباء",
      saved: true,
      expenseId: 7,
    });
    expect(createLedgerEntry).toHaveBeenCalledWith(
      { userId: 1, userType: "local" },
      expect.objectContaining({
        amount: 462,
        category: "فواتير",
        source: "image",
        parsedMetadata: expect.objectContaining({
          parsedBy: "receipt:v2",
          receipt: expect.objectContaining({
            docType: "utility_bill",
            receiptTotal: 462,
          }),
        }),
      }),
    );
  });

  it("rejects foreign-currency receipts cleanly and still tracks the call's tokens", async () => {
    executeLlmChain.mockResolvedValueOnce(
      llmReply(
        {
          st: "ok",
          dt: "restaurant",
          m: "Steak House",
          d: "2026-12-10",
          cur: "SAR",
          cur_s: "explicit",
          k: "spending",
          tot: 499,
          c: "dining",
          s: "restaurant",
          desc: "غدا ستيك هاوس",
          db: "none",
        },
        1_900,
      ),
    );

    await expect(imageRouter.createCaller({ user }).parseReceipt({ imageBase64: jpeg })).rejects.toMatchObject({
      code: "UNPROCESSABLE_CONTENT",
      message: expect.stringContaining("ريال سعودي"),
    });
    expect(trackAiTokens).toHaveBeenCalledWith(user, 1_900, "image", "gemini-3.5-flash-lite");
    expect(createLedgerEntry).not.toHaveBeenCalled();
  });

  it("refuses before calling the model when the remaining budget cannot cover one receipt call", async () => {
    vi.mocked(assertAiBudget).mockResolvedValueOnce({
      used: 49_000,
      limit: 50_000,
      remaining: 1_000,
      plan: "pro",
      perRequestMax: 2_500,
    });

    await expect(imageRouter.createCaller({ user }).parseReceipt({ imageBase64: jpeg })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(executeLlmChain).not.toHaveBeenCalled();
    expect(trackAiTokens).not.toHaveBeenCalled();
  });

  it("charges failed provider attempts to image usage and returns SERVICE_UNAVAILABLE", async () => {
    executeLlmChain.mockRejectedValueOnce(
      new LlmChainError("unavailable", [
        { slug: visionRoute.slug, model: visionRoute.model, ok: false, latencyMs: 12, promptTokens: 420, totalTokens: 420 },
      ]),
    );

    await expect(imageRouter.createCaller({ user }).parseReceipt({ imageBase64: jpeg })).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    expect(trackAiTokens).toHaveBeenCalledWith(user, 420, "image", "gemini-3.5-flash-lite");
    expect(recordModelCalls).toHaveBeenCalledOnce();
  });
});
