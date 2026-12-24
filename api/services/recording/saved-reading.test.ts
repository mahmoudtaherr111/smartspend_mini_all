/**
 * What a save takes from its reading: the log item it came from, whether it was saved as read,
 * and the metadata it is written with. A client's own `reading` never survives.
 */
import { describe, expect, it } from "vitest";
import { movementKindFor, purposeColumnsFor, readingItemFor, readingOf, savedAsRead, savedPurposeLabels, selectPurpose, supersedeReading, withoutRepeatedReading, withReadingMetadata } from "./saved-reading";
import { TAXONOMY_VERSION } from "../../../contracts/taxonomy";

const reading = (over: Record<string, unknown> = {}) => ({
  category: "housing", sub: "rent", kind: "spending", flow: "out", commitmentId: 12, commitmentDueDay: "2026-11-01",
  installments: 0, walletId: 3, flags: [], ...over,
});
const item = (amount: number, over: Record<string, unknown> = {}) => ({
  amount, category: "سكن", subCategory: "إيجار", type: "expense", reading: reading(), ...over,
});

describe("readingItemFor", () => {
  it("uses a saved purpose only while its version and ledger filing still agree", () => {
    const current = { v: TAXONOMY_VERSION, category: "groceries", sub: "packaged_snacks", kind: "spending", flow: "out" };
    const filing = { type: "expense", category: "أكل وشرب", subCategory: "بقالة" };
    expect(savedPurposeLabels({ ...filing, parsedMetadata: { reading: current } })?.subAr).toBe("سناكس ومشروبات");
    for (const changed of [{ v: "2.0" }, { v: "unknown" }]) {
      expect(savedPurposeLabels({ ...filing, parsedMetadata: { reading: { ...current, ...changed } } })).toBeUndefined();
    }
    expect(savedPurposeLabels({ ...filing, subCategory: "دليفري", parsedMetadata: { reading: current } })).toBeUndefined();
  });
  it("keeps one mark for a reading the purpose columns repeat, and reads the purpose back from them until it is refiled", () => {
    const current = { v: TAXONOMY_VERSION, category: "groceries", sub: "packaged_snacks", kind: "spending", flow: "out" };
    const columns = { purposeVersion: TAXONOMY_VERSION, purposeCategoryId: "groceries", purposeSubId: "packaged_snacks" };
    expect(withoutRepeatedReading({ reading: current, note: 1 }, columns)).toEqual({ asRead: true, note: 1 });
    expect(withoutRepeatedReading({ reading: current }, { ...columns, purposeSubId: null })).toEqual({ reading: current });
    expect(withoutRepeatedReading({}, columns)).toBeNull();
    const row = { type: "expense", category: "أكل وشرب", subCategory: "بقالة", movementKind: "spending", movement: "out", ...columns };
    expect(purposeColumnsFor({ ...row, parsedMetadata: { asRead: true } })).toEqual(columns);
    expect(purposeColumnsFor({ ...row, parsedMetadata: supersedeReading({ asRead: true }) }).purposeSubId).toBeNull();
    expect(supersedeReading({ reading: current, asRead: true, note: 1 })).toEqual({ note: 1 });
  });
  it("takes the only item, whatever its amount", () => {
    expect(readingItemFor([item(4000)], { amount: 3900 })?.reading.commitmentId).toBe(12);
  });

  it("takes the one item with the saved amount, and none when two share it", () => {
    const log = [item(4000), item(50, { reading: reading({ commitmentId: null, category: "dining" }) })];
    expect(readingItemFor(log, { amount: 50 })?.reading.category).toBe("dining");
    expect(readingItemFor([item(50), item(50)], { amount: 50 })).toBeNull();
    expect(readingItemFor(log, { amount: 77 })).toBeNull();
  });

  it("ignores a log without readings, from the rules engine", () => {
    expect(readingItemFor([{ amount: 50, category: "أكل وشرب", type: "expense" }], { amount: 50 })).toBeNull();
    expect(readingItemFor(null, { amount: 50 })).toBeNull();
    expect(readingItemFor([], { amount: 50 })).toBeNull();
  });
});

describe("readingOf", () => {
  it("refuses a malformed reading and cleans ids", () => {
    expect(readingOf({ ...reading(), kind: "gift" })).toBeNull();
    expect(readingOf({ ...reading(), flow: "sideways" })).toBeNull();
    expect(readingOf("x")).toBeNull();
    expect(readingOf(reading({ walletId: -4, commitmentId: "12" }))).toMatchObject({ walletId: null, commitmentId: null });
  });
});

describe("savedAsRead", () => {
  it("holds only when category, subcategory and type are unchanged", () => {
    const found = readingItemFor([item(4000)], { amount: 4000 })!;
    expect(savedAsRead(found, { category: "سكن", subCategory: "إيجار", type: "expense" })).toBe(true);
    expect(savedAsRead(found, { category: "سكن", subCategory: "صيانة", type: "expense" })).toBe(false);
    expect(savedAsRead(found, { category: "فواتير", subCategory: "إيجار", type: "expense" })).toBe(false);
    expect(savedAsRead(found, { category: "سكن", subCategory: "إيجار", type: "income" })).toBe(false);
    const general = readingItemFor([item(10, { subCategory: "" })], { amount: 10 })!;
    expect(savedAsRead(general, { category: "سكن", type: "expense" })).toBe(true);
  });
});

describe("movementKindFor", () => {
  it("is the reading's kind, except an unnamed refund stored as income", () => {
    expect(movementKindFor({ kind: "loan" }, "transfer")).toBe("loan");
    expect(movementKindFor({ kind: "refund" }, "expense")).toBe("refund");
    expect(movementKindFor({ kind: "refund" }, "income")).toBe("income");
  });
});

describe("withReadingMetadata", () => {
  const read = readingOf(reading())!;

  it("adds the reading and the item's id beside what the client sent", () => {
    expect(withReadingMetadata(undefined, read, "item-1")).toEqual({
      readingItemId: "item-1", reading: { v: "2.0", category: "housing", sub: "rent", kind: "spending", flow: "out" },
    });
    expect(withReadingMetadata({ source: "x" }, read)).toMatchObject({ source: "x", reading: { category: "housing" } });
  });

  it("drops a reading the client sent, with or without one of its own", () => {
    const forged = { reading: { category: "salary" }, asRead: true, readingItemId: "x", note: 1 };
    expect(withReadingMetadata(forged, null)).toEqual({ note: 1 });
    expect(withReadingMetadata(forged, read)?.reading).toMatchObject({ category: "housing" });
  });
});

describe("selectPurpose", () => {
  it("defaults an investment without a direction to outgoing before checking its purpose", () => {
    const selected = selectPurpose(
      { category: "investment", sub: "gold" },
      { type: "investment", category: "استثمار", subCategory: "دهب" },
    );
    expect(selected).toMatchObject({
      purposeCategoryId: "investment",
      purposeSubId: "gold",
    });
  });

  it("accepts an incoming investment purpose (selling an asset)", () => {
    const selected = selectPurpose(
      { category: "investment", sub: "gold" },
      { type: "investment", category: "استثمار", subCategory: "دهب", direction: "incoming" },
    );
    expect(selected).toMatchObject({
      purposeCategoryId: "investment",
      purposeSubId: "gold",
    });
  });
});
