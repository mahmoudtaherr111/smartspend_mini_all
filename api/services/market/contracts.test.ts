import { describe, expect, it } from "vitest";
import { foldMarketText, marketBankFor, parseCertificatesTable, parseMarketBounds, parseMarketList, serializeCertificatesTable } from "../../../contracts/market";

describe("contracts/market", () => {
  it("names a bank from how it is said", () => {
    expect(marketBankFor("البنك الأهلي")?.id).toBe("nbe");
    expect(marketBankFor("  CIB ")?.id).toBe("cib");
    expect(marketBankFor("بنك القاهرة")?.id).toBe("bdc");
    expect(marketBankFor("بنك الأحلام")).toBeNull();
    expect(marketBankFor(undefined)).toBeNull();
  });

  it("folds spelling differences", () => {
    expect(foldMarketText("إسكندرية، الاسكندريّة ٣")).toBe("اسكندريه الاسكندريه 3");
  });

  it("reads the certificates table defensively", () => {
    const table = parseCertificatesTable(
      JSON.stringify({
        updatedAt: "2026-12-08",
        rows: [
          { bank: "nbe", product: "ثلاثية", termMonths: 36, ratePct: 21, payout: "monthly", minAmount: 1000, sourceUrl: "https://www.nbe.com.eg/x" },
          { bank: "nbe", product: "غلط", termMonths: 36, ratePct: 2100, payout: "monthly" },
          { bank: "nobody", product: "x", termMonths: 12, ratePct: 10, payout: "annual" },
          { bank: "misr", product: "x", termMonths: 0, ratePct: 10, payout: "annual" },
          { bank: "misr", product: "x", termMonths: 12, ratePct: 10, payout: "sometimes" },
          "junk",
        ],
      }),
    );
    expect(table.updatedAt).toBe("2026-12-08");
    expect(table.rows).toEqual([{ bank: "nbe", product: "ثلاثية", kind: "certificate", termMonths: 36, ratePct: 21, payout: "monthly", minAmount: 1000, sourceUrl: "https://www.nbe.com.eg/x" }]);
    expect(parseCertificatesTable("not json")).toEqual({ updatedAt: "", rows: [] });
    expect(parseCertificatesTable(undefined)).toEqual({ updatedAt: "", rows: [] });
    expect(parseCertificatesTable(serializeCertificatesTable(table))).toEqual(table);
  });

  it("merges the bounds setting over the defaults and ignores a malformed pair", () => {
    const bounds = parseMarketBounds(JSON.stringify({ usd: [30, 90], eur: [5], sar: ["a", "b"], gold_21k: [5, 1] }));
    expect(bounds.usd).toEqual({ min: 30, max: 90 });
    expect(bounds.eur).toEqual({ min: 20, max: 250 });
    expect(bounds.gold_21k).toEqual({ min: 800, max: 35_000 });
    expect(parseMarketBounds("{").usd).toEqual({ min: 20, max: 200 });
  });

  it("reads a list written as lines or commas", () => {
    expect(parseMarketList("a.com\n b.com, a.com ؛ c.com")).toEqual(["a.com", "b.com", "c.com"]);
  });
});
