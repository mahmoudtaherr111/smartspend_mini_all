import { describe, expect, it } from "vitest";
import { FactLedger } from "../voice/brain/facts";
import { formatAmount, NumberGuard, noteUserNumbers, writtenNumbers } from "./guard";

function guarded(ledger: FactLedger, chunks: string[]) {
  const out: string[] = [];
  const guard = new NumberGuard(ledger, (text) => out.push(text));
  for (const chunk of chunks) guard.push(chunk);
  guard.flush();
  return { text: out.join(""), out, stats: guard.stats };
}

function ledgerWith(...values: number[]): FactLedger {
  const ledger = new FactLedger();
  ledger.nextBatch();
  values.forEach((value, index) => ledger.add({ id: `t_${index}`, label: "مصروف الشهر", value, source: "ledger" }));
  return ledger;
}

describe("NumberGuard", () => {
  it("fills a fact reference with the figure and its unit", () => {
    const ledger = ledgerWith(2450);
    const ref = ledger.all()[0].ref;
    expect(guarded(ledger, [`صرفت على الأكل {{${ref}}} الشهر ده.`]).text).toBe("صرفت على الأكل 2,450 جنيه الشهر ده.");
  });

  it("holds a sentence until it ends, so a figure is never half shown", () => {
    const ledger = ledgerWith(2450);
    const out: string[] = [];
    const guard = new NumberGuard(ledger, (text) => out.push(text));
    guard.push("صرفت 2,4");
    expect(out).toEqual([]);
    guard.push("50 جنيه. وده كويس");
    expect(out).toEqual(["صرفت 2,450 جنيه."]);
    guard.flush();
    expect(out.join("")).toBe("صرفت 2,450 جنيه. وده كويس");
  });

  it("drops a sentence whose figure the facts do not back, and counts it", () => {
    const result = guarded(ledgerWith(2450), ["صرفت 3,900 جنيه على الأكل. ", "حاول تقلل الطلبات."]);
    expect(result.text).toBe(" حاول تقلل الطلبات.");
    expect(result.stats.blockedSentences).toBe(1);
  });

  it("drops a sentence that names a fact the turn does not hold", () => {
    const result = guarded(ledgerWith(10), ["الرصيد {{f99}}."]);
    expect(result.text).toBe("");
    expect(result.stats.unknownRefs).toBe(1);
  });

  it("lets the user's own numbers, dates, years and small counts through", () => {
    const ledger = new FactLedger();
    noteUserNumbers(ledger, "دفعت 120 مواصلات");
    expect(guarded(ledger, ["سجلت 120 مواصلات يوم 15/12/2026، و3 حاجات تانية في سنة 2026."]).stats.blockedSentences).toBe(0);
  });

  it("accepts an honest approximation only when the sentence says it is one", () => {
    expect(guarded(ledgerWith(3456), ["صرفت حوالي 3,500 جنيه."]).stats.blockedSentences).toBe(0);
    expect(guarded(ledgerWith(3456), ["صرفت 3,900 جنيه."]).stats.blockedSentences).toBe(1);
  });

  it("does not take a decimal point for a sentence end", () => {
    const result = guarded(ledgerWith(12.5), ["النسبة 12", ".5 من دخلك."]);
    expect(result.text).toBe("النسبة 12.5 من دخلك.");
  });

  it("reads Arabic-Indic digits", () => {
    expect(writtenNumbers("صرفت ٢٬٤٥٠ جنيه").map((number) => number.value)).toEqual([2450]);
    expect(formatAmount(1234.5)).toBe("1,234.5");
  });

  it("notes Egyptian Arabic word and multiplier amounts so the guard allows them back", () => {
    const ledger = new FactLedger();
    noteUserNumbers(ledger, "عليا قسط 33 ألف وصرفت خمسمية و33ألف كمان");
    expect(ledger.heardFromUser(33_000)).toBe(true);
    expect(ledger.heardFromUser(500)).toBe(true);
    const result = guarded(ledger, ["قسطك 33,000 جنيه والمصروف 500 جنيه."]);
    expect(result.stats.blockedSentences).toBe(0);
    expect(result.text).toBe("قسطك 33,000 جنيه والمصروف 500 جنيه.");
  });

  it("renders and allows grounded percent facts from FactLedger", () => {
    const ledger = new FactLedger();
    ledger.nextBatch();
    const pct = ledger.add({ id: "pct_0", label: "نسبة الأكل", value: 45, unit: "percent", source: "ledger" });
    const byRef = guarded(ledger, [`الأكل واخد {{${pct.ref}}} من الصرف.`]);
    expect(byRef.text).toBe("الأكل واخد 45% من الصرف.");
    expect(byRef.stats.blockedSentences).toBe(0);
    const literal = guarded(ledger, ["الأكل واخد 45% من الصرف."]);
    expect(literal.stats.blockedSentences).toBe(0);
  });
});
