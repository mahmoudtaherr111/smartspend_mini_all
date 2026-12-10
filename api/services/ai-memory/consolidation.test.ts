import { describe, expect, it } from "vitest";
import { checkDigest } from "./digest-model";
import { planCleanup, sameStatement, type CleanupRow } from "./consolidation";

const NOW = new Date("2026-12-10T10:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const daysAhead = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

let nextId = 1;
function row(extra: Partial<CleanupRow> & Pick<CleanupRow, "content">): CleanupRow {
  return { id: nextId++, memoryType: "fact", section: "note", importance: 50, validUntil: null, metadata: {}, ...extra };
}

describe("sameStatement", () => {
  it("is the same when the words are, whatever the spelling of the letters", () => {
    expect(sameStatement("بيحب الأرقام بالتقريب", "بيحب الارقام بالتقريب")).toBe(true);
  });

  it("is not the same when a number differs", () => {
    expect(sameStatement("بيدفع إيجار 4000 جنيه", "بيدفع إيجار 5000 جنيه")).toBe(false);
    expect(sameStatement("عنده قسط 1500 كل شهر", "عنده قسط 1500 كل شهر")).toBe(true);
  });

  it("is not the same for different things", () => {
    expect(sameStatement("بيحب الأرقام بالتقريب", "مش عايز ميزانية للأكل دلوقتي")).toBe(false);
    expect(sameStatement("", "x")).toBe(false);
  });

  it("is the same when the words are nearly the same", () => {
    expect(sameStatement("عنده قطة اسمها ميمي في البيت", "عنده قطة اسمها ميمي في البيت دلوقتي")).toBe(true);
  });
});

describe("planCleanup", () => {
  it("expires what is past its end date, by column or by the slot's metadata", () => {
    const byColumn = row({ content: "قسط", memoryType: "followup", section: "thread", validUntil: daysAgo(1) });
    const byMetadata = row({ content: "رفض", memoryType: "refusal", section: "boundary", metadata: { slot: "refusal:x1", validUntil: daysAgo(2).toISOString() } });
    const open = row({ content: "لسه", memoryType: "followup", section: "thread", validUntil: daysAhead(3) });
    const plan = planCleanup([byColumn, byMetadata, open], NOW);
    expect(plan.expire.sort()).toEqual([byColumn.id, byMetadata.id].sort());
    expect(plan.closedFollowups).toBe(1);
  });

  it("keeps the newest statement of a slot and replaces the others", () => {
    const old = row({ content: "بيحوش لموبايل", memoryType: "plan", section: "thread", metadata: { slot: "goal:phone", observedAt: daysAgo(40).toISOString() } });
    const middle = row({ content: "بيحوش لموبايل جديد", memoryType: "plan", section: "thread", metadata: { slot: "goal:phone", observedAt: daysAgo(10).toISOString() } });
    const latest = row({ content: "غير رأيه وعايز لابتوب", memoryType: "plan", section: "thread", metadata: { slot: "goal:phone", observedAt: daysAgo(1).toISOString() } });
    const plan = planCleanup([old, latest, middle], NOW);
    expect(plan.contradicted.sort()).toEqual([old.id, middle.id].sort());
  });

  it("prefers an explicit statement when the times are equal", () => {
    const at = daysAgo(2).toISOString();
    const inferred = row({ content: "بيقبض 25", section: "profile", metadata: { slot: "work.type", observedAt: at } });
    const explicit = row({ content: "بيقبض 26", section: "profile", metadata: { slot: "work.type", observedAt: at, explicit: true } });
    expect(planCleanup([explicit, inferred], NOW).contradicted).toEqual([inferred.id]);
  });

  it("keeps one of two repeats, the more important", () => {
    const low = row({ content: "بيحب الأرقام بالتقريب", importance: 50, section: "boundary", memoryType: "preference" });
    const high = row({ content: "بيحب الارقام بالتقريب", importance: 70, section: "boundary", memoryType: "preference" });
    expect(planCleanup([low, high], NOW).duplicated).toEqual([low.id]);
  });

  it("does not merge repeats across sections, or episodes", () => {
    const a = row({ content: "عنده قطة اسمها ميمي", section: "note" });
    const b = row({ content: "عنده قطة اسمها ميمي", section: "profile", metadata: { slot: "life:pets" } });
    const e1 = row({ content: "مكالمة 1/12: كلام", memoryType: "summary", section: "episode" });
    const e2 = row({ content: "مكالمة 1/12: كلام", memoryType: "summary", section: "episode" });
    const plan = planCleanup([a, b, e1, e2], NOW);
    expect(plan.duplicated).toEqual([]);
  });

  it("does not list a row twice: an expired row is not also a repeat", () => {
    const expired = row({ content: "بيحب الأرقام بالتقريب", section: "boundary", memoryType: "preference", validUntil: daysAgo(1) });
    const live = row({ content: "بيحب الأرقام بالتقريب", section: "boundary", memoryType: "preference" });
    const plan = planCleanup([expired, live], NOW);
    expect(plan.expire).toEqual([expired.id]);
    expect(plan.duplicated).toEqual([]);
  });

  it("moves a row filed in the wrong section", () => {
    const lost = row({ content: "افتكر إن عنده قطة", memoryType: "preference", section: "boundary", metadata: { explicit: true } });
    const right = row({ content: "بيحب التقريب", memoryType: "preference", section: "boundary" });
    expect(planCleanup([lost, right], NOW).reclassify).toEqual([{ id: lost.id, section: "note" }]);
  });

  it("is idempotent: what it plans, applied, plans nothing more", () => {
    const rows = [
      row({ content: "قسط", memoryType: "followup", section: "thread", validUntil: daysAgo(1) }),
      row({ content: "بيحب الأرقام بالتقريب", section: "boundary", memoryType: "preference" }),
      row({ content: "بيحب الارقام بالتقريب", section: "boundary", memoryType: "preference" }),
    ];
    const first = planCleanup(rows, NOW);
    const gone = new Set([...first.expire, ...first.contradicted, ...first.duplicated]);
    const second = planCleanup(rows.filter((r) => !gone.has(r.id)), NOW);
    expect(second.expire).toEqual([]);
    expect(second.contradicted).toEqual([]);
    expect(second.duplicated).toEqual([]);
  });
});

describe("checkDigest", () => {
  const source = "اتفقنا يقلل الأكل برّه لحد 1500 في الشهر | قرر يحوش لعربية";

  it("accepts a clean digest that uses only the numbers it was given", () => {
    const digest = "اتفقنا إنه يقلل الأكل برّه لحد 1500 في الشهر، وقرر يحوش لعربية.";
    expect(checkDigest({ digest }, source)).toBe(digest);
  });

  it("refuses a number the source never had", () => {
    expect(checkDigest({ digest: "اتفقنا إنه يقلل الأكل برّه لحد 2000 في الشهر وقرر يحوش لعربية." }, source)).toBeNull();
  });

  it("refuses what is never kept", () => {
    expect(checkDigest({ digest: "المستخدم بخيل في الأكل وقرر يحوش لعربية على مدى طويل." }, source)).toBeNull();
  });

  it("refuses a wrong shape or length", () => {
    expect(checkDigest({ digest: "قصير" }, source)).toBeNull();
    expect(checkDigest({ digest: "ا".repeat(700) }, source)).toBeNull();
    expect(checkDigest({ digest: "اتفقنا على حاجة مهمة جدا في المكالمة", extra: 1 }, source)).toBeNull();
    expect(checkDigest(null, source)).toBeNull();
    expect(checkDigest("text", source)).toBeNull();
  });
});
