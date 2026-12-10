import { describe, expect, it } from "vitest";
import { factMetric } from "./facts";

describe("the subject of a spoken figure", () => {
  it("reads a sum the spending reached as spending, not a balance", () => {
    expect(factMetric("مصاريف المواصلات الشهر ده، يعني من يوم القبض، عملت معاكي ميتين وخمسة وستين جنيه")).toBe("spending");
    expect(factMetric("الأكل طلعت معاك ألف وستمية")).toBeUndefined();
  });

  it("still reads what the user has left as a balance", () => {
    expect(factMetric("فاضل معاك في البنك ستة آلاف وخمسمية")).toBe("balance");
    expect(factMetric("معايا كام في الكاش؟")).toBe("balance");
    expect(factMetric("رصيدك ألف وتمنمية")).toBe("balance");
  });
});
