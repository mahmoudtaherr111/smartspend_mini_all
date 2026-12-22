import { describe, expect, it } from "vitest";
import { ENGLISH } from "./english";
import { sourceTexts } from "../../../tests/helpers/source-texts";
import { translateBlock, translateLabel, translateMessage, translateNotice, translateText } from "./translate";

const ARABIC = /[\u0600-\u06FF]/;
const texts = sourceTexts();

describe("the English catalog", () => {
  it("has the English of every Arabic text the app can show", () => {
    const missing = texts.filter((item) => !(item.text in ENGLISH)).map((item) => `${item.file}:${item.line} ${item.text}`);
    expect([...new Set(missing)], "add these to api/lib/messages/english.ts").toEqual([]);
  });

  it("keeps no entry whose Arabic is gone", () => {
    const known = new Set(texts.map((item) => item.text));
    expect(Object.keys(ENGLISH).filter((key) => !known.has(key)), "remove these from api/lib/messages/english.ts").toEqual([]);
  });

  it("writes English only, with every value of the Arabic", () => {
    const count = (text: string) => text.split("{}").length;
    const wrong = Object.entries(ENGLISH).filter(([arabic, english]) => ARABIC.test(english) || count(arabic) !== count(english));
    expect(wrong).toEqual([]);
  });

  it("gives every text back in English, values in place", () => {
    // A digit stands for each value: what comes back holds no Arabic at all.
    const left = Object.keys(ENGLISH).map((key) => translateLabel(key.replace(/\{\}/g, "7"), "en")).filter((text) => ARABIC.test(text));
    expect(left).toEqual([]);
  });
});

describe("translating at the edge", () => {
  it("leaves Arabic apps exactly as they were", () => {
    expect(translateText("المحادثة مش موجودة.", "ar")).toBe("المحادثة مش موجودة.");
    const data = { message: "اتلغت." };
    expect(translateMessage(data, "ar")).toBe(data);
  });

  it("puts the values back, translating only what is ours", () => {
    expect(translateText("وصلت حد النهارده (20 رسالة). نكمل بكره، أو تقدر ترقّي باقتك.", "en")).toBe(
      "You've reached today's limit (20 messages). Let's continue tomorrow, or you can upgrade your plan.",
    );
    expect(translateLabel("أحمد عليه ليك", "en")).toBe("أحمد owes you");
    expect(translateLabel("تقرير ديسمبر 2026", "en")).toBe("December 2026 report");
    expect(translateLabel("تسجيل تلات عمليات", "en")).toBe("Record 3 transactions");
    expect(translateLabel("تسجيل عمليتين — مشروع كافيه", "en")).toBe("Record 2 transactions — كافيه business");
  });

  it("puts a wait in words into the busy-line sentence", () => {
    expect(translateText("كل الخطوط مشغولة دلوقتي. غالبًا هيفضى خط خلال دقيقتين تقريبًا، وتقدر تكمل بالكتابة في الشات.", "en")).toBe(
      "All lines are busy right now. One should be free in about 2 minutes, and you can carry on in the chat meanwhile.",
    );
  });

  it("keeps a text nobody translated whole", () => {
    expect(translateText("جملة محدش ترجمها.", "en")).toBe("جملة محدش ترجمها.");
    expect(translateText("المحادثة مش موجودة. جملة محدش ترجمها.", "en")).toBe("المحادثة مش موجودة. جملة محدش ترجمها.");
  });

  it("translates a reminder and keeps the name the person gave", () => {
    expect(translateNotice({ title: "قسط العربية قرّب", body: "1,200 ج.م ميعادها يوم 2026-12-25." }, "en")).toEqual({
      title: "قسط العربية is coming up",
      body: "EGP 1,200 is due on 2026-12-25.",
    });
  });

  it("translates a card's own words and never an entry's", () => {
    expect(
      translateBlock({ kind: "receipt", title: "اتسجل", items: [{ label: "مواصلات", amount: 50, category: "مواصلات" }], expenseIds: [1] }, "en"),
    ).toMatchObject({ title: "Recorded", items: [{ label: "مواصلات", category: "Transport" }] });
    expect(
      translateBlock({ kind: "fact", id: "x", title: "الشهر ده", items: [{ label: "المصروف", value: 5, unit: "EGP" }], coverage: "مفيش ميزانيات متعملة." }, "en"),
    ).toMatchObject({ title: "This month", items: [{ label: "Spending" }], coverage: "No budgets yet." });
  });
});
