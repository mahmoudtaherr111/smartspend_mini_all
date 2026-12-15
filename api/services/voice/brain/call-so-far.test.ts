import { describe, expect, it } from "vitest";
import { callSoFarText } from "./call-so-far";
import type { CallFact } from "./facts";

let n = 0;
function fact(over: Partial<CallFact>): CallFact {
  n += 1;
  return { id: `id${n}`, ref: `f${n}`, label: "المصروف", value: 100, unit: "EGP", say: "مية جنيه", source: "ledger", batch: n, ...over };
}

describe("callSoFarText", () => {
  it("is empty when nothing was read", () => {
    expect(callSoFarText([], "instruction")).toBe("");
  });

  it("carries current figures with their refs, and leaves out stale, draft, opening and already-listed ones", () => {
    const facts = [
      fact({ ref: "f1", label: "المصروف", period: "today", say: "تلتمية" }),
      fact({ ref: "f2", label: "الدخل", stale: true }),
      fact({ ref: "f3", label: "مسودة", source: "draft" }),
      fact({ ref: "f4", label: "الرصيد", source: "snapshot" }),
      fact({ ref: "f5", label: "الإيجار", source: "user", say: "خمسة آلاف" }),
      fact({ ref: "f6", label: "القسط", scope: "business", period: "this_month" }),
    ];
    const text = callSoFarText(facts, "CALL FACTS: [f6] ...");
    expect(text).toContain("READ EARLIER IN THIS CALL");
    expect(text).toContain("- [f1] المصروف (today): تلتمية");
    expect(text).toContain("- [f5] الإيجار, as the user said: خمسة آلاف");
    for (const ref of ["f2", "f3", "f4", "f6"]) expect(text).not.toContain(`[${ref}]`);
  });

  it("gives the exact value beside a rounded spoken form, so a renewed session can still use calculate", () => {
    const text = callSoFarText([fact({ ref: "f30", label: "مصروف الدورة", value: 7555, say: "حوالي سبع آلاف وستمية" })], "");
    expect(text).toContain("- [f30] مصروف الدورة: حوالي سبع آلاف وستمية (= 7555 EGP)");
    expect(text).toContain("every sum still goes through calculate");
  });

  it("keeps only the newest reading of the same figure", () => {
    const text = callSoFarText([
      fact({ ref: "f20", label: "المصروف", period: "today", say: "مية" }),
      fact({ ref: "f21", label: "المصروف", period: "today", say: "ميتين" }),
    ], "");
    expect(text).not.toContain("[f20]");
    expect(text).toContain("- [f21] المصروف (today): ميتين");
  });

  it("carries at most 30 figures, the newest", () => {
    const facts = Array.from({ length: 40 }, (_, i) => fact({ ref: `g${i}`, label: `بند ${i}` }));
    const lines = callSoFarText(facts, "").split("\n").filter((line) => line.startsWith("- ["));
    expect(lines).toHaveLength(30);
    expect(lines[0]).toContain("[g10]");
    expect(lines[29]).toContain("[g39]");
  });
});
