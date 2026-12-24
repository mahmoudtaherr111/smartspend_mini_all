import { describe, expect, it } from "vitest";
import { categoriesNamed, foldSearchText, searchWords } from "./ledger-search";

describe("how search reads a query", () => {
  it("reads the letters people write in several ways as one, however late in the phrase", () => {
    expect(foldSearchText("إيجار الشقة")).toBe(foldSearchText("ايجار الشقه"));
    expect(foldSearchText("المياه بتاعة الشَّقّة")).toBe("المياه بتاعه الشقه");
    expect(foldSearchText("٣,٠٠٠ قـهوة")).toBe("3000 قهوه");
  });

  it("takes the words one by one", () => {
    expect(searchWords("  قهوه   الصبح ")).toEqual(["قهوه", "الصبح"]);
  });

  it("knows a category by its name in either language", () => {
    expect(categoriesNamed("groceries").purposes).toContain("groceries");
    expect(categoriesNamed(foldSearchText("بقالة")).purposes).toContain("groceries");
  });
});
