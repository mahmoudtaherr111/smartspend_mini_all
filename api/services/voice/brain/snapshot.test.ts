import { describe, expect, it } from "vitest";
import { biggestCategories, namedLines } from "./snapshot";

describe("the opening's biggest categories", () => {
  it("adds a category's purposes up, so eating out alone is never said as all the food", () => {
    // The test account's cycle on 2026-12-18: «الأكل الشهر ده» was answered with أكل برّه alone (2,981.8 of 3,946.8).
    const lines = biggestCategories([
      { name: "فواتير ومرافق", amount: 6226 },
      { name: "اشتراكات رقمية", amount: 3810 },
      { name: "أكل برّه", amount: 2981.8 },
      { name: "بقالة وتموين", amount: 965 },
      { name: "تسوق ولبس", amount: 350 },
    ]);
    expect(lines).toHaveLength(3);
    expect(lines.find((line) => line.name === "أكل وشرب")).toEqual({ name: "أكل وشرب", amount: 3946.8 });
    expect(lines.map((line) => line.amount)).toEqual([...lines.map((line) => line.amount)].sort((a, b) => b - a));
  });

  it("keeps a name no category knows as its own line, and leaves out empty ones", () => {
    expect(biggestCategories([
      { name: "حاجة غريبة خالص", amount: 40 },
      { name: "حاجة غريبة تانية", amount: 30 },
      { name: "مواصلات", amount: 0 },
    ])).toEqual([
      { name: "حاجة غريبة خالص", amount: 40 },
      { name: "حاجة غريبة تانية", amount: 30 },
    ]);
  });
});

describe("the opening's lines of today", () => {
  it("names each line with where it is filed, so «صرفت كام النهاردة؟» is answered whole", () => {
    // Conversation 164 (2026-12-19): told only «200 (1 عملية)», the chat asked whether to give the details, then said
    // the charger was «أكل وشرب».
    const [line] = namedLines([{ amount: 200, category: "تسوق", subCategory: "أجهزة إلكترونية", description: "وايرلس تشارجر" }]);
    expect(line.label).toBe("وايرلس تشارجر");
    expect(line.value).toBe(200);
    expect(line.filing).toMatch(/^تسوق.* \/ أجهزة إلكترونية$/);
    expect(line.filing).not.toMatch(/أكل/);
  });

  it("says a line with no words by its category, in Arabic", () => {
    const [line] = namedLines([{ amount: 40, category: "transport", subCategory: null, description: " " }]);
    expect(line.label).toBe("مواصلات");
    expect(line.filing).toBe("مواصلات");
  });
});
