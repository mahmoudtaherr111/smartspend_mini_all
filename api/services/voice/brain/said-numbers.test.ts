import { describe, expect, it } from "vitest";
import { saidNumbers } from "./said-numbers";

describe("the numbers a person said", () => {
  it.each([
    ["I paid forty five for coffee", 45],
    ["forty-five pounds", 45],
    ["rent was two thousand five hundred", 2_500],
    ["a hundred and fifty on groceries", 150],
    ["fifteen hundred for the phone", 1_500],
    ["two and a half thousand", 2_500],
    ["2 thousand for the course", 2_000],
    ["5k rent", 5_000],
    ["I gave him a pound", 1],
    ["جبت شاي بجنيهين", 2],
    ["جبت شاي بجنيهين ونص", 2.5],
    ["العيش بجنيه", 1],
    ["العيش بجنيه ونص", 1.5],
    ["جنيه", 1],
    ["جنيهين", 2],
    ["دفعت خمسة وأربعين قهوة", 45],
    ["دفعت ٤٥ قهوة", 45],
  ])("reads «%s»", (text, amount) => {
    expect(saidNumbers(text)).toContain(amount);
  });

  it.each(["I bought a coffee", "the one from yesterday", "a pound of meat", "اشتريت قهوة", "دفعت كام جنيه؟", "مش فاكر كل جنيه راح فين"])(
    "finds none in «%s»",
    (text) => {
      expect(saidNumbers(text)).toEqual([]);
    },
  );

  it("keeps two amounts apart", () => {
    expect(saidNumbers("sixty for lunch and forty for the taxi")).toEqual([60, 40]);
    expect(saidNumbers("twenty and thirty")).toEqual([20, 30]);
  });
});
