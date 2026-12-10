import { describe, expect, it } from "vitest";
import {
  bareText,
  digestContent,
  digestMonth,
  digestsToDrop,
  joinDigestText,
  monthLabel,
  planFold,
  type EpisodeRow,
} from "./episodes";

const dayOf = (date: Date) => date.toISOString().slice(0, 10);

function episode(id: number, day: string, text = `مكالمة ${id}: كلام ${id}`): EpisodeRow {
  return { id, content: text, createdAt: new Date(`${day}T12:00:00Z`), metadata: { day } };
}

describe("planFold", () => {
  it("keeps the newest few whole and folds the rest by month", () => {
    const rows = [
      episode(1, "2026-09-03"),
      episode(2, "2026-09-20"),
      episode(3, "2026-10-05"),
      episode(4, "2026-11-30"),
      episode(5, "2026-12-01"),
      episode(6, "2026-12-08"),
      episode(7, "2026-12-09"),
    ];
    const plan = planFold(rows, 3, dayOf);
    expect(plan.keep.map((row) => row.id)).toEqual([7, 6, 5]);
    expect([...plan.fold.keys()].sort()).toEqual(["2026-09", "2026-10", "2026-11"]);
    // each month's newest first
    expect(plan.fold.get("2026-09")?.map((row) => row.id)).toEqual([2, 1]);
  });

  it("folds nothing while the episodes fit", () => {
    const plan = planFold([episode(1, "2026-12-01"), episode(2, "2026-12-02")], 5, dayOf);
    expect(plan.fold.size).toBe(0);
    expect(plan.keep).toHaveLength(2);
  });

  it("does not count or fold digests", () => {
    const digest: EpisodeRow = {
      id: 9,
      content: digestContent("2026-08", "كلام"),
      createdAt: new Date("2026-09-01T00:00:00Z"),
      metadata: { kind: "digest", month: "2026-08" },
    };
    const plan = planFold([digest, episode(1, "2026-12-01")], 1, dayOf);
    expect(plan.keep.map((row) => row.id)).toEqual([1]);
    expect(plan.fold.size).toBe(0);
  });

  it("dates an episode by the day it was said, then by when it was written", () => {
    const written: EpisodeRow = { id: 1, content: "x", createdAt: new Date("2026-05-02T12:00:00Z"), metadata: {} };
    const plan = planFold([written, episode(2, "2026-12-01")], 1, dayOf);
    expect([...plan.fold.keys()]).toEqual(["2026-05"]);
  });
});

describe("joinDigestText", () => {
  it("joins the lines without their labels, newest first", () => {
    expect(joinDigestText(["مكالمة 23/9: اتفقنا على حاجة", "مكالمة 2/9: قرر يحوش"])).toBe("اتفقنا على حاجة | قرر يحوش");
  });

  it("cuts where the digest is full and keeps the newest", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `مكالمة 1/9: سطر رقم ${i} ${"ا".repeat(40)}`);
    const text = joinDigestText(lines, 200);
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text.startsWith("سطر رقم 0")).toBe(true);
  });

  it("cuts one line longer than the digest", () => {
    expect(joinDigestText(["ا".repeat(900)], 100)).toHaveLength(100);
  });
});

describe("digests", () => {
  it("labels a month in Arabic", () => {
    expect(monthLabel("2026-11")).toBe("نوفمبر 2026");
    expect(digestContent("2026-11", "كلام")).toBe("خلاصة مكالمات نوفمبر 2026: كلام");
  });

  it("strips both kinds of label", () => {
    expect(bareText("خلاصة مكالمات نوفمبر 2026: كلام")).toBe("كلام");
    expect(bareText("مكالمة 3/12: كلام تاني")).toBe("كلام تاني");
  });

  it("reads a digest's month only from a digest", () => {
    expect(digestMonth({ metadata: { kind: "digest", month: "2026-11" } })).toBe("2026-11");
    expect(digestMonth({ metadata: { month: "2026-11" } })).toBeNull();
    expect(digestMonth({ metadata: { kind: "digest", month: "nov" } })).toBeNull();
  });

  it("drops the oldest months beyond the cap", () => {
    const digests = ["2026-01", "2026-02", "2026-03", "2026-04"].map((month, i) => ({ id: i + 1, month }));
    expect(digestsToDrop(digests, 2).sort()).toEqual([1, 2]);
    expect(digestsToDrop(digests, 12)).toEqual([]);
  });
});
