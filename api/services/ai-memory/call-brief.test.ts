import { describe, expect, it } from "vitest";
import { selectBrief, type BriefRow } from "./call-brief";

const NOW = new Date("2026-12-10T10:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const daysAhead = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
const dayOf = (date: Date) => date.toISOString().slice(0, 10);

let nextId = 1;
function row(extra: Partial<BriefRow> & Pick<BriefRow, "section" | "content">): BriefRow {
  return {
    id: nextId++,
    type: "fact",
    importance: 60,
    createdAt: daysAgo(2),
    updatedAt: daysAgo(2),
    lastUsedAt: null,
    validUntil: null,
    metadata: {},
    ...extra,
  };
}

const brief = (rows: BriefRow[], budget = 1600) => selectBrief(rows, budget, NOW, dayOf);

describe("selectBrief", () => {
  it("says nothing when there is nothing", () => {
    const result = brief([]);
    expect(result.text).toBe("");
    expect(result.lines).toEqual([]);
    expect(result.items).toEqual([]);
  });

  it("groups what it knows under headers, the last call at the end", () => {
    const result = brief([
      row({ section: "profile", content: "بيشتغل مهندس في شركة", metadata: { slot: "work.type", day: "2026-12-01" } }),
      row({ section: "thread", type: "followup", content: "هيشوف قيمة القسط", validUntil: daysAhead(10), metadata: { slot: "followup:installment" } }),
      row({ section: "boundary", type: "refusal", content: "مش عايز ميزانية للأكل", validUntil: daysAhead(20), metadata: { slot: "refusal:food_budget" } }),
      row({ section: "boundary", type: "preference", content: "بيحب الأرقام بالتقريب", metadata: { slot: "preference.numbers" } }),
      row({ section: "episode", type: "summary", content: "مكالمة 5/12: اتكلموا عن الأكل" }),
    ]);
    expect(result.lines[0]).toContain("اللي قاله قبل كده");
    expect(result.lines).toContain("- بيشتغل مهندس في شركة (1/12)");
    expect(result.lines.some((l) => l.startsWith("مفتوح من قبل كده"))).toBe(true);
    expect(result.lines.some((l) => l.startsWith("رفض قبل كده"))).toBe(true);
    expect(result.lines.some((l) => l.startsWith("بيحب الكلام كده"))).toBe(true);
    expect(result.lines.at(-1)).toBe("آخر مكالمة: مكالمة 5/12: اتكلموا عن الأكل");
    expect(result.items.map((item) => item.group).sort()).toEqual(["episode", "preference", "profile", "refusal", "thread"]);
  });

  it("never repeats payday or income, which are the profile's", () => {
    const result = brief([
      row({ section: "profile", content: "بيقبض يوم 25", metadata: { slot: "income.payday" } }),
      row({ section: "profile", content: "مرتبه 15000", metadata: { slot: "income.monthly" } }),
      row({ section: "profile", content: "بيدفع إيجار 4000", metadata: { slot: "housing.rent" } }),
    ]);
    expect(result.text).not.toContain("25");
    expect(result.text).not.toContain("15000");
    expect(result.text).toContain("إيجار 4000");
  });

  it("leaves out a memory flagged as disagreeing with the profile, and what has expired", () => {
    const result = brief([
      row({ section: "profile", content: "قديم", metadata: { slot: "work.type", profileConflict: true } }),
      row({ section: "thread", type: "followup", content: "انتهى", validUntil: daysAgo(1) }),
      row({ section: "boundary", type: "refusal", content: "انتهى كمان", metadata: { slot: "refusal:x1", validUntil: daysAgo(3).toISOString() } }),
    ]);
    expect(result.items).toEqual([]);
  });

  it("does not use notes: they are for recall on demand", () => {
    expect(brief([row({ section: "note", content: "افتكر إن عنده قطة" })]).items).toEqual([]);
  });

  it("puts the thread that is due first when the budget is tight", () => {
    const due = row({ section: "thread", type: "followup", content: "قسط الجمعية بعد يومين", validUntil: daysAhead(2), importance: 40 });
    const far = row({ section: "thread", type: "plan", content: "بيحوش لعربية على سنة", validUntil: daysAhead(300), importance: 90 });
    const budgetForOne = "مفتوح من قبل كده (افتحه لو جه في سياقه):".length + due.content.length + 20;
    const result = brief([far, due], budgetForOne);
    expect(result.items.map((item) => item.id)).toEqual([due.id]);
  });

  it("stays inside the budget, whatever the number of memories", () => {
    const rows = Array.from({ length: 40 }, (_, i) =>
      row({ section: i % 2 ? "profile" : "thread", type: "fact", content: `معلومة رقم ${i} ${"كلام ".repeat(20)}`, metadata: { slot: i % 2 ? `life:topic_${i}` : `goal:thing_${i}` } }),
    );
    for (const budget of [400, 800, 1600]) {
      const result = brief(rows, budget);
      expect(result.chars).toBeLessThanOrEqual(budget);
      expect(result.chars).toBe(result.text.length);
    }
  });

  it("limits each group, so one kind does not fill the brief", () => {
    const rows = Array.from({ length: 10 }, (_, i) =>
      row({ section: "thread", type: "plan", content: `خطة ${i}`, metadata: { slot: `goal:thing_${i}` } }),
    );
    expect(brief(rows).items.filter((item) => item.group === "thread")).toHaveLength(3);
  });

  it("ranks by importance and recency inside a group", () => {
    const fresh = row({ section: "profile", content: "حديث ومهم", importance: 80, updatedAt: daysAgo(1), metadata: { slot: "work.type" } });
    const stale = row({ section: "profile", content: "قديم وعادي", importance: 40, updatedAt: daysAgo(300), createdAt: daysAgo(300), metadata: { slot: "family.support" } });
    const result = brief([stale, fresh], 120);
    expect(result.items[0].id).toBe(fresh.id);
  });

  it("says the newest whole call, and a digest only when there is none", () => {
    const older = row({ section: "episode", type: "summary", content: "مكالمة 1/12: قديمة", createdAt: daysAgo(9), id: 900 });
    const newer = row({ section: "episode", type: "summary", content: "مكالمة 8/12: جديدة", createdAt: daysAgo(2), id: 901 });
    const digest = row({ section: "episode", type: "summary", content: "خلاصة مكالمات نوفمبر 2026: كلام", metadata: { kind: "digest", month: "2026-11" } });
    expect(brief([older, newer, digest]).lines.at(-1)).toContain("جديدة");
    expect(brief([digest]).lines.at(-1)).toContain("خلاصة مكالمات نوفمبر 2026");
  });
});
