import { describe, expect, it } from "vitest";
import { FactLedger } from "./facts";
import { correctionNote, extractSpokenNumbers, SpokenNumberValidator, teenTensTwins } from "./validator";

function setup(facts: Array<[string, number]>) {
  const ledger = new FactLedger();
  ledger.nextBatch();
  for (const [label, value] of facts) ledger.add({ id: label, label, value, source: "ledger" });
  return { ledger, validator: new SpokenNumberValidator(ledger) };
}

describe("extractSpokenNumbers", () => {
  it("does not treat greetings as a thousand pounds, while retaining real thousands", () => {
    expect(extractSpokenNumbers("ألف مبروك وألف سلامة، الف شكر ليك.")).toEqual([]);
    expect(extractSpokenNumbers("خدت ألف جنيه من المرتجع").map(({ value }) => value)).toEqual([1000]);
    expect(extractSpokenNumbers("ألف مبروك، دفعت ألف وخمسمية جنيه").map(({ value }) => value)).toEqual([1500]);
  });
  it("reads money, counts, days and years apart", () => {
    const numbers = extractSpokenNumbers("صرفت تلتمية وعشرين جنيه في تلات أيام، ويوم 25 سنة 2026 كان فيه 20 عملية وبعدين خمسين");
    expect(numbers.map(({ value, money }) => [value, money])).toEqual([
      [320, true], [3, false], [25, false], [2026, false], [20, false], [50, true],
    ]);
  });

  it("reads a number word with its article, and leaves a thousand written without its hamza whole", () => {
    // The evaluation's "لازم أرجع لخالد التمنمية يوم خمستاشر": 800 was not taken as the user's own amount.
    expect(extractSpokenNumbers("لازم أرجع لخالد التمنمية يوم خمستاشر").map(({ value }) => value)).toEqual([800, 15]);
    expect(extractSpokenNumbers("الخمسين دي").map(({ value }) => value)).toEqual([50]);
    expect(extractSpokenNumbers("الف جنيه").map(({ value }) => value)).toEqual([1000]);
    expect(extractSpokenNumbers("الفلوس خلصت")).toEqual([]);
    // A percentage stays one: round 5 read "في المية" as a hundred pounds after the article was dropped.
    expect(extractSpokenNumbers("تلاتة وأربعين في المية وجبات سريعة").map(({ value, money }) => [value, money])).toEqual([[43, false]]);
  });

  it("marks an approximation", () => {
    expect(extractSpokenNumbers("حوالي تلات آلاف ونص جنيه")[0]).toMatchObject({ value: 3500, approximate: true, money: true });
  });

  it("reads piasters as the fraction of the pounds before them, never as an amount of their own", () => {
    expect(extractSpokenNumbers("تقدر تصرف خمسمية تلاتة وخمسين جنيه وتلاتة وتلاتين قرش في اليوم").map(({ value, money }) => [value, money]))
      .toEqual([[553.33, true]]);
    expect(extractSpokenNumbers("الكيس بخمسين قرش").map(({ value, money }) => [value, money])).toEqual([[0.5, false]]);
  });
});

describe("SpokenNumberValidator", () => {
  it("keeps the financial subject separate from a salary-day period", () => {
    const { validator } = setup([["مصروف الأكل", 1640], ["المرتب", 14000]]);
    expect(validator.addAssistantWords("مصروف الأكل من يوم المرتب وصل لحوالي ألف وستمية جنيه.")).toBeNull();
    expect(validator.endTurn()).toBeNull();
  });
  it("binds a financial noun immediately after an amount before considering an earlier noun", () => {
    const { validator } = setup([
      ["دخل", 7000],
      ["مصروف", 4000],
    ]);
    expect(
      validator.addAssistantWords("سبعة آلاف دخل وأربع آلاف مصروف."),
    ).toBeNull();
    expect(validator.endTurn()).toBeNull();
  });
  it("lets a fact whose label names no metric back a spending claim, but never a fact of another metric", () => {
    // The evaluation's food total: money_query labels it by category, with no word for spending in it.
    const { validator } = setup([["أكل وشرب", 1640]]);
    expect(validator.addAssistantWords("صرفتي حوالي ألف وستمية على الأكل، غالباً بقالة ووجبات سريعة.")).toBeNull();
    expect(validator.endTurn()).toBeNull();
    const salary = setup([["المرتب", 7000]]);
    expect(salary.validator.addAssistantWords("صرفت سبعة آلاف جنيه الشهر ده كله.")).toMatchObject({ spoken: 7000, intended: null });
  });

  it("never corrects the number the user asked for toward the old figure of the same subject", () => {
    // The evaluation: the food budget was 2,000 and the user asked for 1,500.
    const { validator } = setup([["ميزانية الأكل", 2000]]);
    validator.noteUserWords("عايزة أقلل ميزانية الأكل لألف وخمسمية");
    expect(validator.addAssistantWords("هعدل ميزانية الأكل لتكون ألف وخمسمية بدل ألفين، أأكد؟ ")).toBeNull();
    expect(validator.endTurn()).toBeNull();
  });

  it("never treats a hypothetical user amount as a recorded total", () => {
    const { validator } = setup([["مصروف المواصلات", 450]]);
    validator.noteUserWords("لو خليت ميزانية المواصلات خمسمية جنيه تكفيني؟");
    expect(validator.addAssistantWords("المسجل من مصاريف المواصلات خمسمية جنيه في الشهر ده كله.")).toMatchObject({
      spoken: 500, intended: { value: 450 },
    });
  });

  it("allows quoting user words and proposing an edit without calling them recorded", () => {
    const { validator } = setup([["ميزانية الأكل", 2000], ["مصروف المواصلات", 450]]);
    validator.noteUserWords("دفعت خمسمية مواصلات وعايزة أقلل ميزانية الأكل لألف وخمسمية");
    expect(validator.addAssistantWords("إنت قلتي دفعت خمسمية جنيه مواصلات ولسه هنسجلها.")).toBeNull();
    expect(validator.endTurn()).toBeNull();
    expect(validator.addAssistantWords("هعدل الميزانية المسجلة لألف وخمسمية جنيه، أأكد؟")).toBeNull();
    expect(validator.endTurn()).toBeNull();
  });

  it("checks a record claim across transcript chunks and after resumption", () => {
    const original = setup([["مصروف المواصلات", 450]]);
    original.validator.noteUserWords("لو كانت خمسمية جنيه");
    const ledger = new FactLedger();
    ledger.restore(original.ledger.snapshot());
    const validator = new SpokenNumberValidator(ledger);
    expect(validator.addAssistantWords("المسجّل من مصاريف المواصلات ")).toBeNull();
    expect(validator.addAssistantWords("خمسمية جنيه في الشهر ده.")).toMatchObject({ spoken: 500, intended: { value: 450 } });
  });

  it("does not back a recorded amount with a stale fact, draft, or a percentage", () => {
    const ledger = new FactLedger();
    ledger.add({ id: "old", label: "مصروف", value: 500, source: "ledger", stale: true });
    ledger.add({ id: "draft", label: "مصروف", value: 500, source: "draft" });
    ledger.add({ id: "share", label: "مصروف", value: 500, source: "computed", unit: "percent" });
    ledger.add({ id: "whatif", label: "مصروف", value: 500, source: "computed" });
    ledger.noteUserValue(500);
    const validator = new SpokenNumberValidator(ledger);
    expect(validator.addAssistantWords("المسجل من مصاريفك خمسمية جنيه في السجل.")).toMatchObject({ spoken: 500, intended: null });
  });

  it("accepts the fresh recorded amount even when the user suggested a different amount", () => {
    const { validator } = setup([["مصروف المواصلات", 450]]);
    validator.noteUserWords("لو كانت خمسمية جنيه");
    expect(validator.addAssistantWords("المسجل من مصاريف المواصلات ربعمية وخمسين جنيه في الشهر ده.")).toBeNull();
    expect(validator.endTurn()).toBeNull();
  });

  it("accepts a fact said exactly, rounded or approximately", () => {
    const { validator } = setup([["مصروف النهارده", 320], ["مصروف الدورة", 3456]]);
    expect(validator.addAssistantWords("لحد دلوقتي المسجّل تلتمية وعشرين جنيه، والدورة كلها ")).toBeNull();
    expect(validator.addAssistantWords("حوالي تلات آلاف ونص جنيه لحد النهارده.")).toBeNull();
    expect(validator.endTurn()).toBeNull();
    expect(validator.addAssistantWords("يعني حوالي تلات آلاف جنيه بس.")).toBeNull();
    expect(validator.endTurn()).toBeNull();
  });

  it("accepts an exact per-day figure said in pounds and piasters", () => {
    const { validator } = setup([["تصرف في اليوم", 553.33]]);
    expect(validator.addAssistantWords("يعني تقدر تصرف خمسمية تلاتة وخمسين جنيه وتلاتة وتلاتين قرش في اليوم.")).toBeNull();
    expect(validator.endTurn()).toBeNull();
  });

  it("catches a wrong number and names the fact it was meant to be", () => {
    const { validator } = setup([["مصروف النهارده", 320]]);
    const mismatch = validator.addAssistantWords("صرفت النهارده خمسمية وعشرين جنيه، أغلبهم أكل.");
    expect(mismatch).toMatchObject({ spoken: 520, intended: { label: "مصروف النهارده", value: 320 } });
    expect(validator.shouldCorrect(mismatch!)).toBe(true);
    expect(correctionNote(mismatch!)).toContain("تلتمية وعشرين");
  });

  it("waits until a number is complete before judging it", () => {
    const { validator } = setup([["مصروف النهارده", 320]]);
    expect(validator.addAssistantWords("المسجّل تلتمية")).toBeNull();
    expect(validator.addAssistantWords(" وعشرين جنيه النهارده")).toBeNull();
  });

  it("records a number with no plausible source without correcting it", () => {
    const { validator } = setup([["مصروف النهارده", 320]]);
    const mismatch = validator.addAssistantWords("وعلى السنة ده حوالي عشرين ألف جنيه تقريبا.");
    expect(mismatch).toMatchObject({ spoken: 20_000, intended: null });
    expect(validator.shouldCorrect(mismatch!)).toBe(false);
  });

  it("does not correct toward a fact that is far from what was said", () => {
    const { validator } = setup([["التقدم في الهدف", 1815]]);
    const mismatch = validator.addAssistantWords("بتحوش خمس آلاف جنيه كل شهر للعربية.");
    expect(mismatch).toMatchObject({ spoken: 5000, intended: null });
    expect(validator.shouldCorrect(mismatch!)).toBe(false);
  });

  it("knows a heard teen from a ten", () => {
    expect(teenTensTwins(15, 50)).toBe(true);
    expect(teenTensTwins(1500, 5000)).toBe(true);
    expect(teenTensTwins(170, 7000)).toBe(false);
    const { validator } = setup([["مصروف المواصلات", 50]]);
    expect(validator.addAssistantWords("صرفت خمستاشر جنيه مواصلات بس.")).toMatchObject({ spoken: 15, intended: { value: 50 } });
  });

  it("lets the assistant repeat what the user said", () => {
    const { validator } = setup([]);
    validator.noteUserWords("دفعت خمسين مواصلات وسبعين فطار");
    expect(validator.addAssistantWords("خمسين مواصلات وسبعين فطار، يعني مية وعشرين. أسجلهم؟")).toMatchObject({ spoken: 120 });
  });

  it("records a stale metric figure as stale instead of a wrong number when all facts went stale", () => {
    const ledger = new FactLedger();
    ledger.nextBatch();
    ledger.add({ id: "snapshot_cycle", label: "مصروف الدورة", value: 8700, source: "snapshot" });
    ledger.add({ id: "snapshot_cycle_income", label: "دخل الدورة", value: 12000, source: "snapshot" });
    ledger.markRecordsChanged();
    const validator = new SpokenNumberValidator(ledger);
    expect(validator.addAssistantWords("مصروفك في الدورة تمن آلاف وسبعمية جنيه ودخلك اتناشر ألف.")).toMatchObject({
      spoken: 8700,
      intended: null,
      stale: true,
    });
  });

  it("never suggests a single drafted item as the correction for a spending total", () => {
    const ledger = new FactLedger();
    ledger.nextBatch();
    ledger.add({ id: "dr_1_0", label: "سناكس", value: 100, source: "draft", exact: true });
    const validator = new SpokenNumberValidator(ledger);
    const mismatch = validator.addAssistantWords("مصروف النهارده وصل مية وتمانين جنيه لحد دلوقتي.");
    expect(mismatch).toMatchObject({ spoken: 180, intended: null });
    expect(validator.shouldCorrect(mismatch!)).toBe(false);
  });

  it("accepts either whole pound around a piaster amount while keeping whole-pound totals strict", () => {
    const { validator } = setup([["مصروف الدورة", 10224.5], ["مصروف الفراخ", 400]]);
    expect(validator.addAssistantWords("مصروف الدورة عشر آلاف وميتين وأربعة وعشرين جنيه دلوقتي.")).toBeNull();
    validator.endTurn();
    expect(validator.addAssistantWords("مصروف الدورة عشر آلاف وميتين وخمسة وعشرين جنيه دلوقتي.")).toBeNull();
    validator.endTurn();
    expect(validator.addAssistantWords("مصروف الدورة عشر آلاف وميتين وتلاتة وعشرين جنيه دلوقتي.")).toMatchObject({
      spoken: 10223,
      intended: { value: 10224.5 },
    });
    validator.endTurn();
    expect(validator.addAssistantWords("مصروف الفراخ تلتمية وتسعة وتسعين جنيه النهارده.")).toMatchObject({
      spoken: 399,
      intended: { value: 400 },
    });
  });

  it("corrects at most once a turn and three times a call", () => {
    const { validator } = setup([["مصروف النهارده", 320]]);
    const first = validator.addAssistantWords("خمسمية وعشرين جنيه النهارده ثم ")!;
    expect(validator.shouldCorrect(first)).toBe(true);
    const second = validator.addAssistantWords("ستمية وعشرين جنيه كمان مرة")!;
    expect(validator.shouldCorrect(second)).toBe(false);
    validator.endTurn();
    for (let i = 0; i < 2; i++) {
      const next = validator.addAssistantWords("خمسمية وعشرين جنيه تاني هنا")!;
      expect(validator.shouldCorrect(next)).toBe(true);
      validator.endTurn();
    }
    const fourth = validator.addAssistantWords("خمسمية وعشرين جنيه تاني هنا")!;
    expect(validator.shouldCorrect(fourth)).toBe(false);
  });
});

describe("quantities that are not money", () => {
  it("reads a karat, grams and shares as quantities, and the price beside them as money", () => {
    const gold = extractSpokenNumbers("سعر جرام الدهب عيار واحد وعشرين دلوقتي حوالي خمس آلاف وستمية جنيه");
    expect(gold.map((n) => [n.value, n.money])).toEqual([[21, false], [5600, true]]);
    const grams = extractSpokenNumbers("تشتري خمسة وعشرين جرام بمية وأربعين ألف");
    expect(grams.map((n) => [n.value, n.money])).toEqual([[25, false], [140000, true]]);
    expect(extractSpokenNumbers("لو اشتريت خمسين سهم")[0].money).toBe(false);
  });
});
