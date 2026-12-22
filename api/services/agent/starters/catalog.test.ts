import { describe, expect, it } from "vitest";
import { context, entry, rich } from "./test-kit";
import { CATEGORIES } from "../../../lib/category-registry";
import { mainCategory, savingTarget, starterById, STARTERS } from "./catalog";
import { matchStarter } from "./pick";
import { CUTTABLE, englishCategory, theCategory } from "./words";

const words = (id: string, ctx = rich(), lang: "ar" | "en" = "ar") => starterById(id)!.text(ctx, lang);

describe("the suggestions' words", () => {
  it("reads naturally for every category a person can cut", () => {
    for (const [id, names] of Object.entries(CUTTABLE)) {
      const ctx = context({ entries: [entry(id, 500), entry(id, 500), entry(id, 500)] });
      expect(words("cut_category", ctx)).toBe(`إزاي أقلل صرفي على ${names.the}؟`);
      expect(words("cut_category", ctx, "en")).toBe(`How can I spend less on ${names.en}?`);
      expect(words("category_budget", ctx)).toBe(`اعملي ميزانية ${names.for}`);
      expect(words("category_budget", ctx, "en")).toBe(`Set a budget for ${names.en}`);
      expect(englishCategory(id)).toBe(names.en);
    }
    expect(words("cut_category")).toBe("إزاي أقلل صرفي على الأكل والشرب؟");
  });

  it("names the end of the month when there is no salary cycle", () => {
    const ctx = rich({ salaryCycle: false });
    expect(words("till_payday", ctx)).toBe("هكمّل لآخر الشهر؟");
    expect(words("till_payday", ctx, "en")).toBe("Will I make it to the end of the month?");
    expect(words("due_soon", ctx)).toBe("إيه اللي عليا لآخر الشهر؟");
    expect(words("till_payday")).toBe("هكمّل لحد القبض؟");
  });

  it("names the charge recorded twice and a round saving target", () => {
    expect(words("repeated_charge")).toBe("ليه اشتراك كلاود متسجل مرتين؟");
    expect(words("repeated_charge", rich(), "en")).toBe("Why is “اشتراك كلاود” recorded twice?");
    // 5,765 of variable spending over 17 days is 10,513 a month; an eighth of it rounds to 1,500.
    expect(savingTarget(rich())).toBe(1500);
    expect(words("save_amount")).toBe("عايز أوفر 1,500 في الشهر، أبدأ منين؟");
  });

  it("keeps every short label within a WhatsApp button", () => {
    for (const ctx of [rich(), rich({ salaryCycle: false })]) {
      for (const item of STARTERS) {
        for (const lang of ["ar", "en"] as const) expect(item.short(ctx, lang).length, `${item.id} ${lang}`).toBeLessThanOrEqual(20);
      }
    }
  });

  it("does not suggest cutting what is paid once, or a category too small to matter", () => {
    expect(mainCategory(context({ entries: [entry("health", 900), entry("health", 900), entry("health", 900)] }))).toBeNull();
    expect(mainCategory(context({ entries: [entry("food", 100), entry("food", 100)] }))).toBeNull();
    expect(mainCategory(rich())?.id).toBe("food");
    expect(starterById("category_budget")!.eligible(rich({ budgets: ["food"] }))).toBe(false);
  });
});

describe("how a category is said", () => {
  it("reads right for every category of the registry", () => {
    for (const category of CATEGORIES.filter((item) => item.type === "expense")) {
      expect(theCategory(category.id), category.id).toMatch(/^(ال|اللي )/);
      expect(englishCategory(category.id)).toBe(englishCategory(category.id).toLowerCase());
      expect(englishCategory(category.id)).not.toContain("&");
    }
    expect(theCategory("bills")).toBe("الفواتير");
    expect(theCategory("installments")).toBe("الأقساط والفوايد");
    expect(theCategory("family_transactions")).toBe("الأهل");
  });
});

describe("matching what was typed to a suggestion", () => {
  it("ignores spacing, punctuation, hamza, tashkeel and case", () => {
    const ctx = rich();
    expect(matchStarter("  فلوسى بتروح  فين ", ctx)).toEqual({ id: "where_money", lang: "ar" });
    expect(matchStarter("اقدر اصرف كام في اليوم", ctx)).toEqual({ id: "per_day", lang: "ar" });
    expect(matchStarter("هَكمل لحد القبض", ctx)).toEqual({ id: "till_payday", lang: "ar" });
    expect(matchStarter("where does my money go", ctx)).toEqual({ id: "where_money", lang: "en" });
  });

  it("takes whatever saving the message names, within reason", () => {
    const ctx = rich();
    expect(matchStarter("عايز أوفر ١٥٠٠ في الشهر أبدأ منين", ctx)).toEqual({ id: "save_amount", lang: "ar", amount: 1500 });
    expect(matchStarter("عايز أوفر 2,750 في الشهر، أبدأ منين؟", ctx)?.amount).toBe(2750);
    expect(matchStarter("I want to save 800 a month. Where do I start?", ctx)).toEqual({ id: "save_amount", lang: "en", amount: 800 });
    for (const amount of ["50", "90000", "500 و700"]) expect(matchStarter(`عايز أوفر ${amount} في الشهر، أبدأ منين؟`, ctx)).toBeNull();
  });

  it("answers about the category the sentence names, when there is enough to say", () => {
    const ctx = rich({ entries: [...rich().entries, entry("transport", 40)] });
    expect(matchStarter("إزاي أقلل صرفي على المواصلات؟", ctx)).toEqual({ id: "cut_category", lang: "ar", category: "transport" });
    expect(matchStarter("Set a budget for transport", ctx)).toEqual({ id: "category_budget", lang: "en", category: "transport" });
    // One shopping entry is too little, and a category that has a budget is not given a second one.
    expect(matchStarter("إزاي أقلل صرفي على التسوق؟", ctx)).toBeNull();
    expect(matchStarter("اعملي ميزانية للمواصلات", { ...ctx, budgetCategories: ["transport"] })).toBeNull();
  });

  it("matches only what is eligible now, and nothing else", () => {
    expect(matchStarter("هكمّل لحد القبض؟", context({ entries: [] }))).toBeNull();
    expect(matchStarter("صرفت كام النهاردة؟", rich())).toBeNull();
    expect(matchStarter("؟", rich())).toBeNull();
  });
});
