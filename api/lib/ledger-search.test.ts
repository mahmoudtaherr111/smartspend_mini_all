import { describe, expect, it } from "vitest";
import { categoriesNamed, foldSearchText, searchWords, writtenForms } from "./ledger-search";

describe("how search reads a query", () => {
  it("reads the letters people write in several ways as one, however late in the phrase", () => {
    expect(foldSearchText("إيجار الشقة")).toBe(foldSearchText("ايجار الشقه"));
    expect(foldSearchText("المياه بتاعة الشَّقّة")).toBe("المياه بتاعه الشقه");
    expect(foldSearchText("٣,٠٠٠ قـهوة")).toBe("3000 قهوه");
  });

  it("takes the words one by one", () => {
    expect(searchWords("  قهوه   الصبح ")).toEqual(["قهوه", "الصبح"]);
  });

  it("leaves out the currency written beside an amount", () => {
    for (const query of ["4500 جنيه", "4500ج", "٤٥٠٠ ج.م", "EGP 4,500", "4500 EGP"]) expect(searchWords(query)).toEqual(["4500"]);
    expect(searchWords("جنيه دهب")).toEqual(["جنيه", "دهب"]);
  });

  it("looks for a number in each way it may have been written", () => {
    expect(writtenForms("12000")).toEqual(["12000", "12,000", "١٢٠٠٠", "١٢,٠٠٠", "١٢٬٠٠٠"]);
    expect(writtenForms("قسط")).toEqual(["قسط"]);
  });

  it("knows a category by its name in either language", () => {
    expect(categoriesNamed("groceries").purposes).toContain("groceries");
    expect(categoriesNamed(foldSearchText("بقالة")).purposes).toContain("groceries");
  });
});
