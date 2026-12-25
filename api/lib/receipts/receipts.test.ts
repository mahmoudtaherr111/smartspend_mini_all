import { describe, expect, it, vi } from "vitest";
import type { LlmRoute } from "../llm-router";
import { LlmChainError } from "../llm-router";
import { parseReceiptReply, normalizeCurrencyCode } from "./contract";
import { readReceipt, ReceiptUnavailableError } from "./engine";
import { buildReceiptSystemPrompt } from "./prompt";
import { allocateAmounts, reconcileReceiptMath, verifyReceiptReply, writtenWordsDisagree } from "./verifier";

describe("receipts/contract", () => {
  it("parses compact JSON replies, Arabic-Indic numbers, and strips fences/thoughts", () => {
    const raw = `<think>checking totals</think>
\`\`\`json
{
  "st": "ok",
  "dt": "restaurant",
  "m": "ريق الشام",
  "d": "2026-09-07",
  "cur": "UNKNOWN",
  "cur_s": "none",
  "k": "spending",
  "tot": "2,396.80",
  "sub": "1,877.18",
  "srv": 225.26,
  "tax": 294.36,
  "c": "dining",
  "s": "restaurant",
  "desc": "غدا في ريق الشام",
  "it": [
    {"n": "شاورما فراخ", "q": 1, "t": 184.21, "c": "dining", "s": "restaurant"},
    {"n": "مياه معدنية", "q": 3, "t": "٦٥٫٧٩", "c": "dining", "s": "restaurant"}
  ],
  "db": "none"
}
\`\`\``;
    const parsed = parseReceiptReply(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.total).toBe(2396.8);
    expect(parsed!.subtotal).toBe(1877.18);
    expect(parsed!.currency).toBe("UNKNOWN");
    expect(parsed!.items).toHaveLength(2);
    expect(parsed!.items[0].quantity).toBeUndefined();
    expect(parsed!.items[1].quantity).toBe(3);
    expect(parsed!.items[1].lineTotal).toBe(65.79);
  });

  it("normalizes Arabic and Latin currency aliases", () => {
    expect(normalizeCurrencyCode("جنيه")).toBe("EGP");
    expect(normalizeCurrencyCode("ج.م")).toBe("EGP");
    expect(normalizeCurrencyCode("L.E.")).toBe("EGP");
    expect(normalizeCurrencyCode("ريال")).toBe("SAR");
    expect(normalizeCurrencyCode("درهم")).toBe("AED");
    expect(normalizeCurrencyCode("$")).toBe("USD");
    expect(normalizeCurrencyCode("ليرة سورية")).toBe("SYP");
    expect(normalizeCurrencyCode("")).toBe("UNKNOWN");
  });
});

describe("receipts/verifier", () => {
  it("allocates totals proportionally with zero piastre drift (Largest Remainder)", () => {
    const thirds = allocateAmounts([10, 10, 10], 100);
    expect(thirds.reduce((s, v) => s + Math.round(v * 100), 0)).toBe(10000);
    expect(thirds).toEqual([33.34, 33.33, 33.33]);

    // Restaurant subtotal 1877.18 + 12% service + 14% VAT = 2396.80
    const rawItems = [184.21, 254.39, 258.77, 210.53, 118.42, 245.61, 254.39, 83.33, 61.4, 61.4, 78.94, 65.79];
    const allocated = allocateAmounts(rawItems, 2396.8);
    expect(allocated.reduce((s, v) => s + Math.round(v * 100), 0)).toBe(239680);
  });

  it("detects tax-exclusive, tax-inclusive, and mismatched receipts", () => {
    expect(
      reconcileReceiptMath([{ lineTotal: 100 }, { lineTotal: 100 }], {
        total: 252,
        tax: 28,
        serviceCharge: 24,
        deliveryFee: 0,
        discount: 0,
      }).mathStatus,
    ).toBe("verified");

    expect(
      reconcileReceiptMath([{ lineTotal: 120 }, { lineTotal: 80 }], {
        total: 200,
        tax: 9.52,
        serviceCharge: 0,
        deliveryFee: 0,
        discount: 0,
      }).mathStatus,
    ).toBe("verified_tax_inclusive");

    expect(
      reconcileReceiptMath([{ lineTotal: 100 }], {
        total: 250,
        tax: 0,
        serviceCharge: 0,
        deliveryFee: 0,
        discount: 0,
      }).mathStatus,
    ).toBe("mismatch");
  });

  it("cross-checks Arabic written-out totals (تفقيط)", () => {
    expect(writtenWordsDisagree("أربعمائة واثنان وستون جنيها فقط لا غير", 462)).toBe(false);
    expect(writtenWordsDisagree("أربعمائة واثنان وستون جنيها فقط لا غير", 642)).toBe(true);
  });

  it("keeps utility bills as a single transaction even with an old date or stray fee items", () => {
    const reply = parseReceiptReply({
      st: "ok",
      dt: "utility_bill",
      m: "شركة مياه الشرب بالغربية",
      d: "2024-03-09",
      cur: "EGP",
      cur_s: "explicit",
      k: "spending",
      tot: 248,
      tot_w: "مئتان وثمانية وأربعون جنيها",
      c: "bills",
      s: "water",
      desc: "فاتورة مياه",
      it: [{ n: "قيمة المياه", t: 66.25, c: "bills", s: "water" }],
      db: "none",
    })!;

    const verified = verifyReceiptReply(reply, { today: "2026-12-17", receiptGroupId: "grp-1" });
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.amount).toBe(248);
    expect(verified.category).toBe("فواتير");
    expect(verified.subCategory).toBe("مياه");
    expect(verified.receiptV2.items).toEqual([]);
    expect(verified.receiptV2.recommendedMode).toBe("single");
    expect(verified.receiptV2.availableModes).toEqual(["single"]);
    expect(verified.receiptV2.dateOld).toBe(true);
    expect(verified.receiptV2.dateSuggested).toBeNull();
    expect(verified.receiptV2.receiptDate).toBe("2024-03-09");
    expect(verified.receiptV2.warnings).toContain("old_date");
  });

  it("accepts Egyptian receipts with no currency symbol as assumed_egp and defaults single-category restaurants to single with itemized toggle", () => {
    const reply = parseReceiptReply({
      st: "ok",
      dt: "restaurant",
      m: "ريق الشام",
      d: "2026-12-10",
      cur: "UNKNOWN",
      cur_s: "none",
      k: "spending",
      tot: 252,
      sub: 200,
      srv: 24,
      tax: 28,
      c: "dining",
      s: "restaurant",
      desc: "غدا ريق الشام",
      it: [
        { n: "شاورما", t: 120, c: "dining", s: "restaurant" },
        { n: "عصير", t: 80, c: "dining", s: "restaurant" },
      ],
      db: "none",
    })!;

    const verified = verifyReceiptReply(reply, { today: "2026-12-17" });
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.receiptV2.currencyConfidence).toBe("assumed_egp");
    expect(verified.receiptV2.recommendedMode).toBe("single");
    expect(verified.receiptV2.availableModes).toEqual(["single", "itemized"]);
    expect(verified.receiptV2.dateSuggested).toBe("2026-12-10");
    expect(verified.receiptV2.mathStatus).toBe("verified");
    const sumAlloc = verified.receiptV2.items.reduce((s, i) => s + Math.round(i.allocatedAmount * 100), 0);
    expect(sumAlloc).toBe(25200);
  });

  it("defaults multi-category supermarket receipts to by_category with all three modes available", () => {
    const reply = parseReceiptReply({
      st: "ok",
      dt: "retail",
      m: "كارفور",
      d: "2026-12-16",
      cur: "EGP",
      cur_s: "explicit",
      k: "spending",
      tot: 550,
      sub: 500,
      tax: 50,
      c: "groceries",
      s: "supermarket",
      desc: "مشتريات كارفور",
      it: [
        { n: "طماطم", t: 100, c: "groceries", s: "vegetables_fruits" },
        { n: "لبن", t: 100, c: "groceries", s: "dairy_eggs" },
        { n: "مسحوق غسيل", t: 150, c: "housing", s: "supplies" },
        { n: "بامبرز", t: 150, c: "kids", s: "baby_supplies" },
      ],
      db: "none",
    })!;

    const verified = verifyReceiptReply(reply, { today: "2026-12-17" });
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.receiptV2.recommendedMode).toBe("by_category");
    expect(verified.receiptV2.availableModes).toEqual(["by_category", "single", "itemized"]);
    expect(verified.receiptV2.categoryGroups).toHaveLength(3);
    const groupSum = verified.receiptV2.categoryGroups.reduce((s, g) => s + Math.round(g.allocatedAmount * 100), 0);
    expect(groupSum).toBe(55000);
    expect(verified.requiresReview).toBe(true);
  });

  it("keeps printed prices and one line for the rest when lines are missing", () => {
    const lines = [
      { n: "لبن", t: 40, c: "groceries", s: "dairy_eggs" },
      { n: "شامبو", t: 60, c: "personal_care", s: "cosmetics" },
    ];
    const read = (total: number, tax = 0) => {
      const verified = verifyReceiptReply(parseReceiptReply({
        st: "ok", dt: "retail", m: "كارفور", cur: "EGP", cur_s: "explicit", k: "spending", tot: total, tax,
        c: "groceries", s: "supermarket", desc: "مشتريات", it: lines, more: true, db: "none",
      })!, { today: "2026-12-22" });
      if (!verified.ok) throw new Error(verified.code);
      return verified;
    };
    const { receiptV2, requiresReview } = read(1240);
    expect(receiptV2).toMatchObject({ mathStatus: "mismatch", recommendedMode: "single", availableModes: ["single", "by_category", "itemized"] });
    expect(receiptV2.items.map((item) => [item.id, item.allocatedAmount])).toEqual([["i1", 40], ["i2", 60], ["rest", 1140]]);
    expect(receiptV2.categoryGroups.map((group) => group.allocatedAmount)).toEqual([40, 60, 1140]);
    expect(receiptV2.totals.adjustment).toBe(0);
    expect(requiresReview).toBe(true);

    // Lines above the total were misread: no split can be right.
    expect(read(70).receiptV2).toMatchObject({ recommendedMode: "single", availableModes: ["single"] });
    // Tax explains the difference: it is spread, and nothing is left over.
    expect(read(114, 14).receiptV2.items.map((item) => item.allocatedAmount)).toEqual([45.6, 68.4]);
  });

  it("rejects foreign-currency receipts with a clear Arabic message naming the currency", () => {
    const reply = parseReceiptReply({
      st: "ok",
      dt: "restaurant",
      m: "Nusret",
      d: "2022-11-17",
      cur: "AED",
      cur_s: "explicit",
      k: "spending",
      tot: 615065,
      c: "dining",
      s: "restaurant",
      desc: "عشا في نصرت",
      db: "none",
    })!;

    const verified = verifyReceiptReply(reply, { today: "2026-12-17" });
    expect(verified.ok).toBe(false);
    if (verified.ok) return;
    expect(verified.code).toBe("FOREIGN_CURRENCY");
    expect(verified.message).toContain("درهم إماراتي");
  });

  it("rejects non-receipt and unreadable images with specific messages", () => {
    const notReceipt = parseReceiptReply({
      st: "not_receipt", dt: "other", m: "", d: "", cur: "UNKNOWN", cur_s: "none",
      k: "spending", tot: 0, c: "misc", s: "other", desc: "", db: "none",
    })!;
    expect(verifyReceiptReply(notReceipt, { today: "2026-12-17" })).toMatchObject({ ok: false, code: "NOT_A_RECEIPT" });

    const unreadable = parseReceiptReply({
      st: "unreadable", dt: "other", m: "", d: "", cur: "UNKNOWN", cur_s: "none",
      k: "spending", tot: 0, c: "misc", s: "other", desc: "", db: "blurry",
    })!;
    expect(verifyReceiptReply(unreadable, { today: "2026-12-17" })).toMatchObject({ ok: false, code: "UNREADABLE" });
  });
});

describe("receipts/engine & prompt", () => {
  const routes: LlmRoute[] = [
    { slug: "gemini", protocol: "gemini", baseUrl: "", apiKey: "k1", model: "gemini-3.5-flash-lite", priority: 0 },
    { slug: "gemini-2", protocol: "gemini", baseUrl: "", apiKey: "k2", model: "gemini-3.1-flash-lite", priority: 1 },
  ];

  it("builds a compact static system prompt containing Taxonomy v2 categories", () => {
    const prompt = buildReceiptSystemPrompt();
    expect(prompt).toContain("groceries");
    expect(prompt).toContain("bills");
    expect(prompt).toContain("utility_bill");
    expect(prompt.length).toBeLessThan(6500);
  });

  it("retries the next route when the first returns unusable text and aggregates usage", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({
        text: "not json",
        promptTokens: 1500,
        completionTokens: 40,
        cachedTokens: 0,
        totalTokens: 1540,
        route: routes[0],
        latencyMs: 100,
        degradedSchema: false,
        attempts: [{ slug: "gemini", model: "gemini-3.5-flash-lite", ok: true, latencyMs: 100, promptTokens: 1500, completionTokens: 40, totalTokens: 1540 }],
        attemptTotals: { promptTokens: 1500, completionTokens: 40, cachedTokens: 0, totalTokens: 1540 },
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({
          st: "ok", dt: "utility_bill", m: "شركة الكهرباء", d: "2026-12-15",
          cur: "EGP", cur_s: "explicit", k: "spending", tot: 462, c: "bills", s: "electricity",
          desc: "فاتورة كهرباء", db: "none",
        }),
        promptTokens: 1500,
        completionTokens: 120,
        cachedTokens: 1000,
        totalTokens: 1620,
        route: routes[1],
        latencyMs: 90,
        degradedSchema: false,
        attempts: [{ slug: "gemini-2", model: "gemini-3.1-flash-lite", ok: true, latencyMs: 90, promptTokens: 1500, completionTokens: 120, cachedTokens: 1000, totalTokens: 1620 }],
        attemptTotals: { promptTokens: 1500, completionTokens: 120, cachedTokens: 1000, totalTokens: 1620 },
      });

    const out = await readReceipt({ imageBase64: "AAAA", mimeType: "image/jpeg", routes, today: "2026-12-17" }, { execute });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(out.result.ok).toBe(true);
    expect(out.usage.totalTokens).toBe(3160);
    expect(out.usage.servedBy).toBe("gemini-2");
  });

  it("throws ReceiptUnavailableError carrying spent tokens when every route fails", async () => {
    const execute = vi.fn().mockRejectedValueOnce(
      new LlmChainError("all failed", [
        { slug: "gemini", model: "gemini-3.5-flash-lite", ok: false, latencyMs: 20, failure: "rate_limited", promptTokens: 200, totalTokens: 200 },
      ]),
    );
    await expect(readReceipt({ imageBase64: "AAAA", mimeType: "image/jpeg", routes }, { execute })).rejects.toBeInstanceOf(
      ReceiptUnavailableError,
    );
  });
});
