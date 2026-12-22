import { describe, expect, it } from "vitest";
import { matchStarter } from "./pick";
import { context, rich } from "./test-kit";
import { wayOf } from "./ways";

const id = (message: string) => wayOf(message)?.ids[0] ?? null;

describe("a suggested question asked in other words", () => {
  it.each([
    ["till_payday", "هو أنا هكمّل لحد المرتب؟", "الفلوس هتكفيني لآخر الشهر؟", "فلوسي هتكفي؟", "will my money last until payday?"],
    ["month_check", "ايه وضعي", "أنا عامل إيه الشهر ده؟", "ايه اخبار فلوسي", "لخصلي الشهر", "How is my month going?"],
    ["per_day", "اقدر اصرف كام", "ممكن أصرف كام كل يوم", "ماشي، يعني فاضلي كام اصرف في اليوم لحد المرتب؟", "how much can I spend daily"],
    ["due_soon", "كام عليا لحد القبض", "الفواتير اللي عليا", "What bills are due"],
    ["where_money", "فلوسي راحت فين الشهر ده", "المرتب بيطير ومش عارف ليه", "بصرف في ايه؟", "أكتر حاجة بصرف عليها ايه", "where did all my money go?", "What do I spend the most on"],
    ["compare", "صرفت أكتر ولا أقل من الشهر اللي فات؟", "قارن بالشهر اللي فات", "Compare with last month"],
    ["subscriptions", "دفعت كام اشتراكات الشهر ده", "اشتراكاتي", "How much did I pay for subscriptions this month?"],
    ["split_salary", "ازاي انظم مرتبي", "اقسم المرتب ازاي؟", "how should I budget my salary"],
    ["save_amount", "عايز احوش فلوس ازاي", "ازاي أوفر؟", "How can I save money?"],
    ["cut_category", "ازاي اقلل مصاريف الاكل", "عايز أقلل صرفي على المواصلات", "How do I spend less on food?"],
    ["what_can_you_do", "بتعمل ايه", "إنت تقدر تعمل إيه؟", "طيب انتا تقدر تساعدني في اي ؟", "what can you do"],
    ["how_to_record", "اسجل مصاريفي ازاي", "How do I add an expense?"],
    ["gold_dollar", "سعر الدولار والذهب النهارده"],
  ])("%s", (expected, ...messages) => {
    for (const message of messages) expect(id(message), message).toBe(expected);
  });

  it("leaves every other question to the model, however near", () => {
    for (const message of [
      "فلوسي راحت فين امبارح؟", "صرفت كام على الأكل؟", "صرفت أكتر من الشهر اللي فات على الأكل؟", "بصرف في ايه عند كارفور",
      "أقدر أصرف كام النهارده؟", "عليا كام لأحمد؟", "ازاي اقلل الفواتير", "سعر الدولار كام", "هكمل اكلي", "عايز أشتري عربية ب 500 ألف",
      "ازاي اوفر في الكهربا", "وضعي ايه السنه دي", "where did my 500 go", "uber 120", "قهوة 50", "مرتبي 8000", "قبضت 8000 النهارده",
    ]) expect(wayOf(message), message).toBeNull();
  });

  it("reads the sum they name", () => {
    expect(wayOf("لو مرتبي 8000 أنظمه إزاي؟")).toEqual({ ids: ["split_salary"], amount: 8000 });
    expect(wayOf("بقبض ١٢ ألف جنيه أقسمهم ازاي")).toEqual({ ids: ["split_salary"], amount: 12_000 });
    expect(wayOf("My salary is 15,000 a month how should I split it?")).toEqual({ ids: ["split_salary"], amount: 15_000 });
    expect(wayOf("عايز أحوّش 3 آلاف في الشهر")).toEqual({ ids: ["save_amount"], amount: 3000 });
    expect(wayOf("هو أنا لو عاوز اوفر 300 جنيه كل شهر اعمل اي ؟")).toEqual({ ids: ["save_amount"], amount: 300 });
    expect(wayOf("I want to save 1500 a month")).toEqual({ ids: ["save_amount"], amount: 1500 });
  });

  it("answers only what the account has the records for", () => {
    const empty = context({ entries: [], income: 0 });
    expect(matchStarter("فلوسي راحت فين الشهر ده", rich())).toMatchObject({ id: "where_money", lang: "ar" });
    expect(matchStarter("فلوسي راحت فين الشهر ده", empty)).toBeNull();
    expect(matchStarter("عايز احوش ازاي", rich())).toMatchObject({ id: "save_amount" });
    expect(matchStarter("عايز احوش ازاي", empty)).toMatchObject({ id: "start_saving" });
    expect(matchStarter("لو مرتبي 8000 أنظمه إزاي؟", empty)).toMatchObject({ id: "split_salary", amount: 8000 });
    expect(matchStarter("ازاي اقلل مصاريف الاكل", empty)).toBeNull();
  });
});
