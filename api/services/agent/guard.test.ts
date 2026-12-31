import { describe, expect, it } from "vitest";
import { FactLedger } from "../voice/brain/facts";
import { formatAmount, formatFact, monthsText, NumberGuard, noteUserNumbers, writtenNumbers } from "./guard";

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

  it.each([
    "صرفت 9 آلاف على الأكل.",
    "عليك 2 مليون جنيه.",
    "صرفت 7.5 ألف الشهر ده.",
    "صرفت خمسة آلاف على الأكل.",
    "عليك خمستاشر ألف وخمسمية.",
    "صرفت ألفين جنيه.",
    "فاضلك تلتمية جنيه.",
    "دفعت التمنمية دول.",
    "صرفت ٩ آلاف.",
    "معاك ربع مليون.",
    "صرفت 2 باكو.",
    "You spent 8k on food.",
    "You owe 2 million.",
    "You spent nine thousand on food.",
    "You spent a hundred and fifty pounds.",
    "You spent two and a half thousand.",
  ])("holds a figure nothing backs, however it is written: «%s»", (sentence) => {
    expect(guarded(ledgerWith(1_111), [sentence])).toMatchObject({ text: "", stats: { blockedSentences: 1 } });
  });

  it.each([
    "صرفت 9 آلاف على الأكل.",
    "صرفت تسعة آلاف على الأكل.",
    "You spent 9k on food.",
    "You spent nine thousand on food.",
  ])("lets the same figure through when the records hold it: «%s»", (sentence) => {
    expect(guarded(ledgerWith(9_000), [sentence]).text).toBe(sentence);
  });

  it.each([
    "ألف مبروك على الشغل الجديد!",
    "تمام مية في المية.",
    "سجلت تلات حاجات في يومين، وفاضل خمس أيام.",
    "راجعها يوم خمستاشر.",
    "كله على ست البيت.",
    "ناس كتير بتصرف آلاف على القهوة.",
    "اشتريت باكو بسكوت.",
    "جرام الدهب عيار 21 أغلى.",
    "اتصل بالإسعاف 123 أو بالخط الساخن 16328.",
    "Two things matter here: rent and food.",
    "A million thanks!",
    "One of them is due in ten days.",
    "حوّل نص الباقي على جنب.",
    "ادفع المية والكهربا أول الشهر.",
    "فاتورة الكهربا والمية عليك.",
    "ادفع نور ومية أول الشهر.",
    "راجعها كل عشر دقايق.",
    "ماشي مية مية.",
    "جرب تسجل كل يوم، عشر مرات.",
    "عندي ليك عشر نصايح.",
    "بنتكلم عن سنة ألفين وستة وعشرين.",
    "قاعدة خمسين تلاتين عشرين بتقسم المرتب.",
    "One in ten people does this.",
    "It takes ten minutes.",
  ])("leaves words that state no figure alone: «%s»", (sentence) => {
    expect(guarded(new FactLedger(), [sentence]).text).toBe(sentence);
  });

  it("reads «المية» as the water beside the bill's own figure, and as a hundred when an amount goes on after it", () => {
    const ledger = ledgerWith(180);
    const ref = ledger.all()[0].ref;
    expect(guarded(ledger, [`آه، دفعت المية {{${ref}}} الشهر ده.`]).text).toBe("آه، دفعت المية 180 جنيه الشهر ده.");
    for (const sentence of ["دفعت المية وخمسين دول.", "دفعت المية جنيه.", "دفعت مية وخمسين.", "دفعت مية جنيه مية.", "صرفت على الأكل عشر مرات.", "عندك إحداشر عملية."])
      expect(guarded(ledgerWith(180), [sentence]), sentence).toMatchObject({ text: "", stats: { blockedSentences: 1 } });
    expect(guarded(ledgerWith(20), ["الأكل 20 في المية من مصروفك."]).text).toBe("الأكل 20 في المية من مصروفك.");
  });

  it("still holds an amount that only looks like a number to call", () => {
    expect(guarded(new FactLedger(), ["صرفت 123 جنيه."]).stats.blockedSentences).toBe(1);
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

  it("reads a ref however the model spelled it, and writes its unit once", () => {
    const ledger = ledgerWith(3810);
    const ref = ledger.all()[0].ref;
    expect(guarded(ledger, [`الاشتراكات [${ref}] والفواتير.`]).text).toBe("الاشتراكات 3,810 جنيه والفواتير.");
    expect(guarded(ledger, [`الاشتراكات {${ref}} بس.`]).text).toBe("الاشتراكات 3,810 جنيه بس.");
    expect(guarded(ledger, [`الفرق {{${ref}}} جنيه بالظبط.`]).text).toBe("الفرق 3,810 جنيه بالظبط.");
  });

  it("shows a figure put in braces without them, checked as typed", () => {
    const ledger = ledgerWith(500);
    expect(guarded(ledger, ["المجموع فعلاً {{500}} جنيه."]).text).toBe("المجموع فعلاً 500 جنيه.");
    expect(guarded(ledger, ["المجموع {{777}} جنيه."]).stats.blockedSentences).toBe(1);
    expect(guarded(ledger, ["المجموع {{total}}."]).stats.unknownRefs).toBe(1);
  });

  it("says a ratio the model calls months as years and months, and a rate in whole pounds", () => {
    const ledger = new FactLedger();
    ledger.nextBatch();
    const months = ledger.add({ id: "c_0", label: "شهور هدف العربية", value: 200.89, unit: "ratio", source: "computed" });
    const rate = ledger.add({ id: "c_1", label: "المتاح في اليوم", value: 455.24, unit: "EGP", source: "computed" });
    const daily = ledger.add({ id: "c_2", label: "متوسط اليوم", value: 1151.29, unit: "EGP/day", source: "computed" });
    expect(guarded(ledger, [`هتحتاج {{${months.ref}}} شهر.`]).text).toBe("هتحتاج حوالي 16 سنة و9 شهور.");
    expect(guarded(ledger, [`تقدر تصرف {{${rate.ref}}} جنيه في اليوم.`]).text).toBe("تقدر تصرف 455 جنيه في اليوم.");
    expect(guarded(ledger, [`متوسطك {{${daily.ref}}} جنيه في اليوم.`]).text).toBe("متوسطك 1,151 جنيه في اليوم.");
    expect(monthsText(4)).toBe("4 شهور");
    expect(monthsText(2)).toBe("شهرين");
    expect(monthsText(24)).toBe("سنتين");
    expect(formatFact(32.4, "percent")).toBe("32%");
    // A recorded amount keeps its piasters; a worked-out one above a hundred does not.
    expect(formatFact(12350.5, "EGP", "snapshot")).toBe("12,350.5 جنيه");
    expect(formatFact(4583.33, "EGP", "computed")).toBe("4,583 جنيه");
  });

  it("holds a failing sentence and the rest of its step for one repair, then drops later ones", () => {
    const ledger = ledgerWith(2450);
    const ref = ledger.all()[0].ref;
    const out: string[] = [];
    const guard = new NumberGuard(ledger, (text) => out.push(text));
    guard.allowRepair(true);
    guard.push(`الأكل {{${ref}}}. وده معناه إنك صرفت 9,999 الشهر ده. تحب نعمل ميزانية؟`);
    guard.flush();
    expect(out.join("")).toBe("الأكل 2,450 جنيه.");
    const held = guard.takeHeld();
    expect(held).toMatchObject({ numbers: [9999], unknownRefs: [] });
    expect(held?.text).toContain("تحب نعمل ميزانية؟");
    expect(guard.takeHeld()).toBeNull();
    guard.allowRepair(false);
    guard.push("صرفت 8,888. تمام.");
    guard.flush();
    expect(out.join("")).toBe("الأكل 2,450 جنيه. تمام.");
    expect(guard.takeHeld()).toBeNull();
  });

  it("leaves out the unfinished sentence of a reply cut at its limit", () => {
    const out: string[] = [];
    const guard = new NumberGuard(new FactLedger(), (text) => out.push(text));
    guard.push("أقدر أتابع معاك مصاريفك. وأحلل وضعك عشان تعرف");
    guard.dropPartial();
    expect(out.join("")).toBe("أقدر أتابع معاك مصاريفك.");
    expect(guard.stats.truncatedSentences).toBe(1);
  });

  it("takes a stretch of time for a count, and never shows an amount twice", () => {
    const ledger = ledgerWith(3500, 900, 1900);
    expect(guarded(ledger, ["لو عايز تخلص في 10 شهور هتوفر 3,500 جنيه."]).stats.blockedSentences).toBe(0);
    expect(guarded(ledger, ["قدامك 19 يوم على المرتب."]).stats.blockedSentences).toBe(0);
    const ref = ledger.all()[1].ref;
    expect(guarded(ledger, [`صرفت {{${ref}}} 900 جنيه على اللحوم.`]).text).toBe("صرفت 900 جنيه على اللحوم.");
    expect(guarded(ledger, ["صرفت 1,900 جنيه و900 جنيه."]).text).toBe("صرفت 1,900 جنيه و900 جنيه.");
  });

  it("writes a typed figure with its separators, keeps a year, and says a rate's «في اليوم» once", () => {
    const ledger = new FactLedger();
    ledger.nextBatch();
    ledger.add({ id: "t_0", label: "قسط", value: 33000, source: "ledger" });
    ledger.add({ id: "t_1", label: "الرصيد", value: 8649.5, source: "ledger" });
    expect(guarded(ledger, ["القسط 33000 جنيه ومعاك 8649.5 جنيه في 2026."]).text).toBe("القسط 33,000 جنيه ومعاك 8,649.5 جنيه في 2026.");
    const rate = new FactLedger();
    rate.nextBatch();
    const fact = rate.add({ id: "r", label: "المتاح في اليوم", value: 455.24, unit: "EGP/day", source: "computed" });
    expect(guarded(rate, [`بمعدل {{${fact.ref}}} في اليوم.`]).text).toBe("بمعدل 455 جنيه في اليوم.");
  });

  it("keeps a list number with its item, so a held item never leaves «1.» behind", () => {
    const ledger = ledgerWith(700);
    const out: string[] = [];
    const guard = new NumberGuard(ledger, (text) => out.push(text));
    guard.push("محتاجين نشوف:\n1. القسط 9,999 جنيه.\n2. الاشتراك 700 جنيه.");
    guard.flush();
    expect(out.join("")).toBe("محتاجين نشوف:\n\n2. الاشتراك 700 جنيه.");
  });

  it("says a figure once when the model typed it next to its ref", () => {
    const ledger = new FactLedger();
    ledger.nextBatch();
    const left = ledger.add({ id: "l", label: "المتوقع يفضل", value: 377.48, source: "computed", recordBacked: true });
    const cut = ledger.add({ id: "c", label: "تقليل في اليوم", value: 10, unit: "EGP/day", source: "computed" });
    expect(guarded(ledger, [`بيفضّل حوالي 377.48 جنيه {{${left.ref}}} في الآخر.`]).text).toBe("بيفضّل حوالي 377 جنيه في الآخر.");
    expect(guarded(ledger, [`قلل {{${cut.ref}}} بس في اليوم.`]).text).toBe("قلل 10 جنيه في اليوم بس.");
  });

  it("never shows an amount twice across a bracket", () => {
    const ledger = ledgerWith(377);
    const ref = ledger.all()[0].ref;
    expect(guarded(ledger, [`اللي بيفضل (حوالي 377 جنيه) {{${ref}}} بس.`]).text).toBe("اللي بيفضل (حوالي 377 جنيه) بس.");
  });

  it("drops a typed rate the model wrote before its ref", () => {
    const ledger = new FactLedger();
    ledger.nextBatch();
    const rate = ledger.add({ id: "r", label: "معدل الأكل", value: 303.6, unit: "EGP/day", source: "computed" });
    expect(guarded(ledger, [`معدلك (اللي هو 303.6 جنيه في اليوم {{${rate.ref}}}).`]).text).toBe("معدلك (اللي هو 304 جنيه في اليوم).");
  });

  it("shows a figure in single braces without them, once, and says a shortfall without a second minus", () => {
    const ledger = new FactLedger();
    ledger.nextBatch();
    const gap = ledger.add({ id: "g", label: "المتوقع يفضل", value: -5837.64, source: "computed", recordBacked: true });
    const day = ledger.add({ id: "d", label: "المتاح في اليوم", value: 207.84, unit: "EGP/day", source: "computed", recordBacked: true });
    expect(guarded(ledger, [`الشهر هيقفل بـ {-5,837.64} جنيه {{${gap.ref}}}.`]).text).toBe("الشهر هيقفل بـ -5,838 جنيه.");
    expect(guarded(ledger, [`ما تعدّيش {207.84} جنيه {{${day.ref}}} في اليوم.`]).text).toBe("ما تعدّيش 208 جنيه في اليوم.");
    expect(guarded(ledger, [`هتقفل الشهر بسالب حوالي {{${gap.ref}}}.`]).text).toBe("هتقفل الشهر بسالب حوالي 5,838 جنيه.");
  });

  it("leaves out a second figure that no words introduce, when the answer already said it", () => {
    const ledger = new FactLedger();
    ledger.nextBatch();
    const target = ledger.add({ id: "g", label: "هدف عربية", value: 2_000_000, source: "snapshot" });
    const months = ledger.add({ id: "m", label: "شهور الهدف", value: 40, unit: "months", source: "computed", recordBacked: true });
    const said = guarded(ledger, [`هدفك {{${target.ref}}}، ومحتاج {{${months.ref}}} {{${target.ref}}}.`]).text;
    expect(said).toBe("هدفك 2,000,000 جنيه، ومحتاج 3 سنين و4 شهور.");
  });

  it("writes a line break the model escaped twice as a line break", () => {
    expect(guarded(ledgerWith(10), ["أول سطر.\\nتاني سطر."]).text).toBe("أول سطر.\nتاني سطر.");
  });
});

describe("NumberGuard in English", () => {
  const english = (ledger: FactLedger, text: string) => {
    const out: string[] = [];
    const guard = new NumberGuard(ledger, (piece) => out.push(piece), undefined, "en");
    guard.push(text);
    guard.flush();
    return { text: out.join(""), blocked: guard.stats.blockedSentences };
  };
  const fact = (value: number, unit: "EGP" | "EGP/day" | "EGP/month" | "days" | "months" | "percent") => {
    const ledger = new FactLedger();
    ledger.nextBatch();
    const added = ledger.add({ id: "t", label: "x", value, unit, source: "ledger" } as Parameters<FactLedger["add"]>[0]);
    return { ledger, ref: `{{${added.ref}}}` };
  };

  it("writes each figure with its English unit, once", () => {
    const pounds = fact(2450, "EGP");
    expect(english(pounds.ledger, `You spent ${pounds.ref} on food.`).text).toBe("You spent EGP 2,450 on food.");
    expect(english(pounds.ledger, `You spent EGP ${pounds.ref} on food.`).text).toBe("You spent EGP 2,450 on food.");
    expect(english(pounds.ledger, `You spent ${pounds.ref} pounds on food.`).text).toBe("You spent EGP 2,450 on food.");
    const daily = fact(400, "EGP/day");
    expect(english(daily.ledger, `That is ${daily.ref} a day.`).text).toBe("That is EGP 400 a day.");
    expect(english(daily.ledger, `That is ${daily.ref}.`).text).toBe("That is EGP 400 a day.");
    const days = fact(12, "days");
    expect(english(days.ledger, `It lasts ${days.ref} days.`).text).toBe("It lasts 12 days.");
    expect(english(days.ledger, `It lasts ${days.ref}.`).text).toBe("It lasts 12 days.");
    const share = fact(35, "percent");
    expect(english(share.ledger, `Food is ${share.ref}% of it.`).text).toBe("Food is 35% of it.");
  });

  it("says long spans the way people do", () => {
    expect(monthsText(201, "en")).toBe("16 years and 9 months");
    expect(monthsText(1, "en")).toBe("1 month");
    expect(monthsText(0.2, "en")).toBe("less than a month");
  });

  it("still drops a figure nothing backs, and lets dates and honest approximations through", () => {
    expect(english(ledgerWith(2450), "You spent EGP 3,900 on food.").text).toBe("");
    expect(english(new FactLedger(), "Your salary comes on the 25th, on December 25.").blocked).toBe(0);
    expect(english(ledgerWith(3456), "You spent about EGP 3,500.").blocked).toBe(0);
  });

  it("knows the amounts a person types in English", () => {
    const ledger = new FactLedger();
    noteUserNumbers(ledger, "I want to save 20k by June");
    expect(english(ledger, "Saving EGP 20,000 by June is a good goal.").blocked).toBe(0);
  });
});

describe("a reference written wrong", () => {
  it("is still filled, whatever brackets the model closed it with", () => {
    for (const ref of ["{{f1]]", "[[f1}}", "{f1}", "[f1]", "{{ f1 }}", "{{f1]"]) {
      const ledger = new FactLedger();
      ledger.add({ id: "a", label: "مصروف النهارده", value: 3771, source: "ledger" });
      const out: string[] = [];
      const guard = new NumberGuard(ledger, (piece) => out.push(piece));
      guard.push(`صرفت النهارده ${ref}.`);
      guard.flush();
      expect(out.join(""), ref).toBe("صرفت النهارده 3,771 جنيه.");
    }
  });
});

describe("a split of a sum the person named", () => {
  const answer = (message: string, text: string) => {
    const ledger = new FactLedger();
    const theirs = noteUserNumbers(ledger, message);
    const out: string[] = [];
    const guard = new NumberGuard(ledger, (piece) => out.push(piece), undefined, "ar", theirs);
    guard.push(text);
    guard.flush();
    return out.join("");
  };

  it("lets round shares of it through as a proposal", () => {
    const split = "4,000 جنيه للأساسيات، و2,400 جنيه للمعيشة، و1,600 جنيه تحوّشهم.";
    expect(answer("لو مرتبي 8000 أنظمه إزاي؟", split)).toBe(split);
  });

  it("never lets one through as something recorded, or a figure that is no round share", () => {
    expect(answer("مرتبي 8000", "صرفت 4,000 جنيه الشهر ده.")).toBe("");
    expect(answer("مرتبي 8000", "حوّش 3,137 جنيه.")).toBe("");
    expect(answer("أنظم مرتبي إزاي؟", "حوّش 1,600 جنيه.")).toBe("");
  });
});

describe("the small model's slips in Arabic", () => {
  const answer = (text: string) => {
    const ledger = new FactLedger();
    ledger.add({ id: "a", label: "فواتير", value: 7426, source: "ledger" });
    ledger.add({ id: "b", label: "عدد العمليات", value: 8, unit: "count", say: "8", source: "ledger" });
    const out: string[] = [];
    const guard = new NumberGuard(ledger, (piece) => out.push(piece));
    guard.push(text);
    guard.flush();
    return out.join("");
  };

  it("puts the name back where a figure was written twice", () => {
    expect(answer("أكبر بند {{f1}} بـ {{f1}}.")).toBe("أكبر بند فواتير بـ 7,426 جنيه.");
  });

  it("counts three to ten in the plural, and separates with the Arabic comma", () => {
    expect(answer("عندك {{f2}} عملية, أكبرهم فواتير.")).toBe("عندك 8 عمليات، أكبرهم فواتير.");
  });
});

describe("subject, strict approximation, and stale facts", () => {
  it("holds a figure from another subject, a loose approximation, and a figure read before records changed", () => {
    const ledger = new FactLedger();
    ledger.add({ id: "income", label: "دخل الشهر", value: 12000, source: "snapshot" });
    ledger.add({ id: "food", label: "مصروف الأكل", value: 2400, source: "snapshot" });

    // Income stated as food spending is held, in Arabic and English.
    expect(guarded(ledger, ["صرفت 12,000 جنيه على الأكل."]).text).toBe("");
    const enOut: string[] = [];
    const enGuard = new NumberGuard(ledger, (chunk) => enOut.push(chunk), undefined, "en");
    enGuard.push("You spent EGP 12,000 on food.");
    enGuard.flush();
    expect(enOut.join("")).toBe("");

    // A loose approximation (12.5% off) is held in text channels; the exact figure still passes.
    expect(guarded(ledger, ["صرفت حوالي 2,700 جنيه على الأكل."]).text).toBe("");
    expect(guarded(ledger, ["صرفت 2,400 جنيه على الأكل."]).text).toBe("صرفت 2,400 جنيه على الأكل.");

    // Once records change, previously read figures are stale and held.
    ledger.markRecordsChanged();
    expect(guarded(ledger, ["صرفت 2,400 جنيه على الأكل."]).text).toBe("");
  });
});
