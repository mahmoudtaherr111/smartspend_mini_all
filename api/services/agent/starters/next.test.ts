import { describe, expect, it } from "vitest";
import { context, rich } from "./test-kit";
import { isGreeting, nextQuestions, type NextInput } from "./next";

const next = (input: Partial<NextInput> = {}) =>
  nextQuestions({
    ctx: rich(),
    lang: "ar",
    asked: ["فلوسي بتروح فين؟"],
    offered: [],
    starterId: "where_money",
    text: "أكبر جزء رايح للأكل.",
    blocks: [],
    toolsUsed: [],
    ...input,
  });

describe("the chips under an answer", () => {
  it("offers two near the question, never the question itself or one already asked", () => {
    expect(next()).toEqual(["إزاي أقلل صرفي على الأكل والشرب؟", "صرفت أكتر من الشهر اللي فات؟"]);
    expect(next({ asked: ["صرفت اكتر من الشهر اللى فات", "فلوسي بتروح فين؟"] })).not.toContain("صرفت أكتر من الشهر اللي فات؟");
  });

  it("never offers a chip twice in a conversation, whatever its figure", () => {
    const offered = ["إزاي أقلل صرفي على الأكل والشرب؟", "Did I spend more than last month?", "عايز أوفر 900 في الشهر، أبدأ منين؟"];
    expect(next({ offered })).toEqual(["بدفع كام في الاشتراكات؟"]);
    expect(next({ offered: [...offered, "بدفع كام في الاشتراكات؟"] })).toEqual([]);
    // The yes is a reply, not a suggestion.
    expect(next({ offered: ["آه، يلا"], text: "تحب أعملك ميزانية؟" })[0]).toBe("آه، يلا");
  });

  it("has at most two besides the yes", () => {
    expect(next({ text: "تمام. تحب أعملك ميزانية؟" })).toHaveLength(3);
    expect(next()).toHaveLength(2);
  });

  it("puts a yes first when the answer ends by offering something", () => {
    expect(next({ text: "الأكل هو الأكبر. تحب أعملك ميزانية؟" })[0]).toBe("آه، يلا");
    expect(next({ lang: "en", text: "Food is the biggest. Want me to set a budget?" })[0]).toBe("Yes, go ahead");
  });

  it("knows a hello from a question that opens with one", () => {
    for (const hello of ["ازيك", "إزيك يا لوجي", "صباح الخير", "عامل إيه؟", "hi", "Hello, how are you?"]) expect(isGreeting(hello), hello).toBe(true);
    for (const question of ["صباح الخير صرفت كام", "ازيك، فاضل معايا كام؟", "hi what did I spend"]) expect(isGreeting(question), question).toBe(false);
  });

  it("offers nothing after a budget's draft, which has its own buttons", () => {
    expect(next({ starterId: "category_budget" })).toEqual([]);
  });

  it("offers nothing when the answer needs the person's own words", () => {
    for (const text of ["مرتبك كام؟", "عايز توصله امتى؟", "تحب نبص على الأكل ولا الفواتير؟", "How much is your salary?"]) {
      expect(next({ text }), text).toEqual([]);
    }
  });

  it("offers nothing under a pending draft, a receipt alone or a failed turn", () => {
    const draft = { kind: "draft" as const, draftId: "d", title: "t", items: [], status: "pending" as const, expiresAt: "2026-12-22T23:00:00Z" };
    expect(next({ blocks: [draft] })).toEqual([]);
    expect(next({ blocks: [{ kind: "receipt", title: "اتسجل", items: [], expenseIds: [1] }] })).toEqual([]);
    expect(next({ failed: true })).toEqual([]);
  });

  it("places a typed question by what was read", () => {
    const typed = (toolsUsed: string[]) => next({ starterId: null, asked: ["سؤال"], toolsUsed });
    expect(typed(["money_query:compare"])[0]).toBe("فلوسي بتروح فين؟");
    for (const read of ["explore_entries:largest", "explore_entries:count", "explore_entries:category"]) {
      expect(typed([read]), read).toEqual(["فلوسي بتروح فين؟", "إزاي أقلل صرفي على الأكل والشرب؟"]);
    }
  });

  it("offers nothing under an answer that read nothing", () => {
    for (const asked of ["يعني إيه تضخم؟", "شكرا", "مع السلامة"]) {
      expect(next({ starterId: null, asked: [asked], text: "تمام." }), asked).toEqual([]);
    }
  });

  it("offers the repeated charge only after the subscriptions, the month, or a hello", () => {
    const repeatedChip = "ليه اشتراك كلاود متسجل مرتين؟";
    expect(next({ starterId: "subscriptions" })).toContain(repeatedChip);
    expect(next({ starterId: "month_check" })).toContain(repeatedChip);
    for (const id of ["where_money", "till_payday", "compare", "due_soon", "save_amount"]) expect(next({ starterId: id })).not.toContain(repeatedChip);
    expect(next({ starterId: null, asked: ["صرفت كام؟"], toolsUsed: ["money_query:spent"] })).not.toContain(repeatedChip);
  });

  it("offers the opening's own picks after a greeting, even one that is answered with a question", () => {
    const greeting = next({ starterId: null, asked: ["صباح الخير"], text: "صباح النور، عامل إيه؟" });
    expect(greeting).toEqual(["إيه اللي عليا لحد القبض؟", "ليه اشتراك كلاود متسجل مرتين؟"]);
    expect(next({ ctx: context({ entries: [], income: 0 }), starterId: "what_can_you_do", asked: [] })).toContain("أسجّل مصاريفي إزاي؟");
  });
});
