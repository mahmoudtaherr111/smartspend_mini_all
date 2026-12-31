/**
 * A reading as the items the apps already read: every field they consume keeps its type, and
 * what the engine read travels beside it in `reading`.
 */
import { describe, expect, it } from "vitest";
import { storedShape } from "../../lib/understanding/bridge";
import type { Understanding, UnderstoodEvent } from "../../lib/understanding/engine";
import { decisionOf, overallConfidenceOf, splitMissingAmounts, toParsedItem, toParsedItems } from "./items";

function event(over: Partial<UnderstoodEvent> = {}): UnderstoodEvent {
  const base = {
    quote: "دفعت 300 نت", amount: 300, kind: "spending", flow: "out", category: "bills", sub: "internet_landline", what: "نت",
    person: "", personRole: "none", personRelation: "", commitment: "", installments: 0, wallet: "", date: "", doubt: "none",
    flags: [], reasons: [], commitmentId: null, commitmentDueDay: null, walletId: null,
    ...over,
  } as Omit<UnderstoodEvent, "stored">;
  return { ...base, stored: over.stored ?? storedShape(base) } as UnderstoodEvent;
}

const ctx = { people: [{ name: "أحمد سامي", relation: "أخ" }] };

describe("toParsedItem", () => {
  it("maps a clean spending event to the item the apps read", () => {
    const item = toParsedItem(event(), ctx);
    expect(item).toMatchObject({
      amount: 300, category: "فواتير", subCategory: "إنترنت", type: "expense", description: "نت", confidence: 100,
      needsReview: false, parsedBy: "ai", currency: "EGP", clause: "دفعت 300 نت",
      reading: { category: "bills", sub: "internet_landline", kind: "spending", flow: "out", commitmentId: null, walletId: null, installments: 0, flags: [] },
    });
    expect(item.direction).toBeUndefined();
    expect(item.date).toBeUndefined();
    expect(item.reviewReasons).toBeUndefined();
    expect(item.person_mentioned).toBeUndefined();
  });

  it("marks a shown event for review with its reasons and confidence 60", () => {
    const item = toParsedItem(event({ flags: ["amount_derived"], reasons: ["amount_derived", "dated"] }), ctx);
    expect(item).toMatchObject({ confidence: 60, needsReview: true, reviewReasons: ["amount_derived", "dated"] });
    expect(item.reading?.flags).toEqual(["amount_derived"]);
  });

  it("sends a named day at noon UTC, and real time when the named day is today", () => {
    const item = toParsedItem(event({ date: "2026-11-09", what: "" }), ctx);
    expect(item.date).toBe("2026-11-09T12:00:00.000Z");
    expect(item.description).toBe("دفعت 300 نت");

    const now = new Date("2026-12-23T07:20:00.000Z");
    const todayItem = toParsedItem(event({ date: "2026-12-23" }), { ...ctx, today: "2026-12-23", now });
    expect(todayItem.date).toBe("2026-12-23T07:20:00.000Z");
  });

  it("carries a transfer's and a refund's direction", () => {
    const loan = toParsedItem(event({ kind: "loan", flow: "out", category: "debts", sub: "people" }), ctx);
    expect(loan).toMatchObject({ type: "transfer", direction: "outgoing", category: "تحويل", subCategory: "دين/سلفة" });
    const refund = toParsedItem(event({ kind: "refund", flow: "in", category: "shopping", sub: "clothes" }), ctx);
    expect(refund).toMatchObject({ type: "expense", direction: "incoming", category: "تسوق" });
  });

  it("names a known contact by their own name and relation, and an unknown one as said", () => {
    const known = toParsedItem(event({ person: "لأحمد", personRelation: "" }), ctx);
    expect(known).toMatchObject({ person_mentioned: "أحمد سامي", person_relationship: "أخ" });
    const stranger = toParsedItem(event({ person: "كريم", personRelation: "صاحبي" }), ctx);
    expect(stranger).toMatchObject({ person_mentioned: "كريم", person_relationship: "صاحبي" });
    // «أحمد صاحبي» is not the أحمد who is a brother.
    const another = toParsedItem(event({ person: "أحمد", personRelation: "صاحب" }), ctx);
    expect(another).toMatchObject({ person_mentioned: "أحمد", person_relationship: "صاحب" });
    const noRelation = toParsedItem(event({ person: "كريم" }), ctx);
    expect(noRelation.person_mentioned).toBe("كريم");
    expect(noRelation.person_relationship).toBeUndefined();
  });

  it("keeps a person within the save procedures' limits", () => {
    const item = toParsedItem(event({ person: "ا".repeat(80), personRelation: "ب".repeat(50) }), { people: [] });
    expect(item.person_mentioned).toHaveLength(60);
    expect(item.person_relationship).toHaveLength(40);
  });

  it("files work under the business, with the business's own category when one was named", () => {
    const item = toParsedItem(event({ category: "work", sub: "goods_materials", businessCategory: "خامات" }), { people: [], businessId: 9 });
    expect(item).toMatchObject({ businessId: 9, category: "عمل", subCategory: "خامات" });
    // Lunch for the staff is the business's too, under its own category.
    const lunch = toParsedItem(event(), { people: [], businessId: 9 });
    expect(lunch).toMatchObject({ businessId: 9, category: toParsedItem(event(), { people: [] }).category });
    // Money lent stays where people's balances are kept.
    const lent = toParsedItem(event({ kind: "loan", flow: "out", category: "none", sub: "none" } as never), { people: [], businessId: 9 });
    expect(lent.type).toBe("transfer");
    expect(lent.businessId).toBeUndefined();
    const noBusiness = toParsedItem(event({ category: "work", sub: "goods_materials", businessCategory: "خامات" }), { people: [] });
    expect(noBusiness.businessId).toBeUndefined();
    expect(noBusiness.subCategory).toBe("عام");
  });

  it("resolves the commitment and wallet into the reading", () => {
    const item = toParsedItem(event({ commitment: "c1", commitmentId: 41, commitmentDueDay: "2026-11-15", installments: 2, wallet: "w1", walletId: 7 }), ctx);
    expect(item.reading).toMatchObject({ commitmentId: 41, commitmentDueDay: "2026-11-15", installments: 2, walletId: 7 });
  });
});

describe("toParsedItems", () => {
  it("leaves out events without an amount", () => {
    const items = toParsedItems({ outcome: "show", events: [event(), event({ amount: 0, reasons: ["amount_missing"] })], reasons: ["amount_missing"] }, ctx);
    expect(items[0]).toMatchObject({ needsReview: true, reviewReasons: ["amount_missing"] });
    expect(items).toHaveLength(1);
  });
});

describe("the decision", () => {
  it("is auto_save, review or clarify, and never a question in the sandbox", () => {
    expect(decisionOf("save")).toBe("auto_save");
    expect(decisionOf("show")).toBe("review");
    expect(decisionOf("ask")).toBe("clarify");
    expect(decisionOf("ask", true)).toBe("review");
    expect(decisionOf("show", true)).toBe("review");
  });

  it("reports 0 for a question and the weakest item otherwise", () => {
    const clean = toParsedItem(event(), ctx);
    const shown = toParsedItem(event({ reasons: ["dated"] }), ctx);
    expect(overallConfidenceOf("clarify", [clean])).toBe(0);
    expect(overallConfidenceOf("review", [])).toBe(0);
    expect(overallConfidenceOf("review", [clean, shown])).toBe(60);
    expect(overallConfidenceOf("auto_save", [clean])).toBe(100);
  });
});

describe("splitMissingAmounts", () => {
  const ready = event();
  const missing = event({
    quote: "اشتريت دوا", what: "دوا", amount: 0, category: "health", sub: "pharmacy", doubt: "amount",
    flags: ["amount_missing", "model_doubt:amount"], reasons: ["amount_missing", "model_doubt:amount"],
  });
  const missingBill = event({
    quote: "سددت فاتورة الميه", what: "المية", amount: 0, category: "bills", sub: "water",
    flags: ["amount_missing"], reasons: ["amount_missing"],
  });
  const sentence = "دفعت تلتمية نت واشتريت دوا";
  const context = { ...ctx, sentence };

  function reading(over: Partial<Understanding> = {}): Understanding {
    return {
      outcome: "show", events: [ready, missing], ignored: [], numbers: [], reasons: ["amount_missing"], source: "model",
      usage: {
        attempts: [], servedBy: null, model: null, degradedSchema: false, promptTokens: 0,
        completionTokens: 0, cachedTokens: 0, totalTokens: 0, latencyMs: 0,
      },
      versions: { contract: "test", prompt: "test", taxonomy: "test" },
      problems: [],
      ...over,
    };
  }

  it("keeps a grounded, separately priced item clean and asks only about the remaining clauses", () => {
    expect(splitMissingAmounts(reading({ events: [ready, missing, missingBill] }), {
      ...ctx, sentence: `${sentence}، وسددت فاتورة الميه`,
    })).toMatchObject({
      ready: [{ amount: 300, needsReview: false, confidence: 100 }],
      missing: [missing.quote, missingBill.quote],
    });
  });

  it.each(["context_incomplete", "foreign_currency", "auto_save_off", "model_asked", "number_unaccounted", "many_events"] as const)(
    "keeps the whole reading together when policy also reported %s", (reason) => {
      expect(splitMissingAmounts(reading({ reasons: ["amount_missing", reason] }), context)).toBeNull();
    },
  );

  it("allows the independently witnessed split when the model asks for just the missing amount", () => {
    const result = splitMissingAmounts(reading({
      askAbout: "amount", question: "الدوا كان بكام؟", reasons: ["amount_missing", "model_asked"],
    }), context);
    expect(result?.ready.map(item => item.amount)).toEqual([ready.amount]);
    expect(result?.missing).toEqual([missing.quote]);
  });

  it("never exposes an unsuccessful reading's proposed amounts as ledger items", () => {
    expect(toParsedItems({ outcome: "ask", events: [ready], reasons: ["financial_evidence_required"] }, ctx)).toEqual([]);
  });

  it("keeps the whole reading together when a ready or missing event needs a second decision", () => {
    const doubtfulReady = { ...ready, doubt: "category", flags: ["model_doubt:category"], reasons: ["model_doubt:category"] } satisfies UnderstoodEvent;
    expect(splitMissingAmounts(reading({ events: [doubtfulReady, missing] }), context)).toBeNull();
    expect(splitMissingAmounts(reading({ events: [ready, { ...missing, reasons: ["amount_missing", "person_needed"] }] }), context)).toBeNull();
    expect(splitMissingAmounts(reading({ askAbout: "purpose" }), context)).toBeNull();
  });

  it("withholds repeated, overlapping or ungrounded quotes and unresolved numeric clues", () => {
    expect(splitMissingAmounts(reading(), { ...ctx, sentence: `${sentence} واشتريت دوا` })).toBeNull();
    expect(splitMissingAmounts(reading({ events: [{ ...ready, quote: sentence }, missing] }), context)).toBeNull();
    expect(splitMissingAmounts(reading({ ignored: [{ quote: sentence, why: "planned" }] }), context)).toBeNull();
    expect(splitMissingAmounts(reading(), { ...ctx, sentence: "دفعت 300 نت وجبت دوا" })).toBeNull();
    expect(splitMissingAmounts(reading({ events: [ready, { ...missing, quote: "اشتريت دوا 50" }] }), {
      ...ctx, sentence: `${sentence} 50`,
    })).toBeNull();
  });

  it("attaches the matched wallet name when walletNames contains the event walletId", () => {
    const withWallet: UnderstoodEvent = { ...ready, walletId: 7 };
    const item = toParsedItem(withWallet, {
      ...ctx,
      walletNames: new Map([[7, "فودافون كاش"]]),
    });
    expect(item.walletName).toBe("فودافون كاش");
  });

  it("requires a reliable result and at least one event on each side", () => {
    expect(splitMissingAmounts(reading({ events: [missing] }), context)).toBeNull();
    expect(splitMissingAmounts(reading({ events: [ready] }), context)).toBeNull();
    const complete = reading();
    expect(splitMissingAmounts({ ...complete, usage: { ...complete.usage, degradedSchema: true } }, context)).toBeNull();
    expect(splitMissingAmounts(reading({ problems: ["reply repaired"] }), context)).toBeNull();
  });
});
