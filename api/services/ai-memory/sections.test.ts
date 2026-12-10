import { describe, expect, it } from "vitest";
import {
  DEFAULT_MEMORY_LIMITS,
  keepScore,
  memoryLimitsFrom,
  pickEvictions,
  sectionOf,
  type RankableMemory,
} from "./sections";

const NOW = new Date("2026-12-10T10:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

function row(id: number, extra: Partial<RankableMemory> = {}): RankableMemory {
  return { id, importance: 50, createdAt: daysAgo(1), updatedAt: daysAgo(1), lastUsedAt: null, metadata: {}, ...extra };
}

describe("sectionOf", () => {
  it("follows the slot first", () => {
    expect(sectionOf("fact", "work.type")).toBe("profile");
    expect(sectionOf("fact", "life:moving")).toBe("profile");
    expect(sectionOf("preference", "preference.detail")).toBe("boundary");
    expect(sectionOf("refusal", "refusal:food_budget")).toBe("boundary");
    expect(sectionOf("fact", "goal:phone")).toBe("thread");
    expect(sectionOf("plan", "followup:installment_amount")).toBe("thread");
  });

  it("follows the type when there is no slot", () => {
    expect(sectionOf("summary", null)).toBe("episode");
    expect(sectionOf("followup", null)).toBe("thread");
    expect(sectionOf("plan", null)).toBe("thread");
    expect(sectionOf("agreement", null)).toBe("thread");
    expect(sectionOf("refusal", null)).toBe("boundary");
    expect(sectionOf("preference", null)).toBe("boundary");
    expect(sectionOf("fact", null)).toBe("note");
    expect(sectionOf("whatever", undefined)).toBe("note");
  });

  it("files what the user asked to remember, with no slot, as a note", () => {
    expect(sectionOf("preference", null, true)).toBe("note");
    expect(sectionOf("plan", null, true)).toBe("note");
    // but a follow-up or a refusal is what it is
    expect(sectionOf("followup", null, true)).toBe("thread");
    expect(sectionOf("refusal", null, true)).toBe("boundary");
    // and a slot still decides
    expect(sectionOf("fact", "goal:phone", true)).toBe("thread");
  });

  it("ignores a slot the registry does not know", () => {
    expect(sectionOf("fact", "made.up")).toBe("note");
  });
});

describe("memoryLimitsFrom", () => {
  it("uses the defaults for nothing", () => {
    expect(memoryLimitsFrom({})).toEqual(DEFAULT_MEMORY_LIMITS);
  });

  it("reads the admin's numbers and holds them to a range", () => {
    const limits = memoryLimitsFrom({
      memory_cap_profile: "30",
      memory_cap_threads: "0",
      memory_cap_boundaries: "abc",
      memory_cap_notes: "100000",
      memory_brief_chars: "50",
    });
    expect(limits.profile).toBe(30);
    expect(limits.thread).toBe(1);
    expect(limits.boundary).toBe(DEFAULT_MEMORY_LIMITS.boundary);
    expect(limits.note).toBe(100);
    expect(limits.briefChars).toBe(400);
  });
});

describe("keepScore", () => {
  it("prefers what is important, said outright, used lately and fresh", () => {
    const plain = keepScore(row(1), NOW);
    expect(keepScore(row(2, { importance: 80 }), NOW)).toBeGreaterThan(plain);
    expect(keepScore(row(3, { metadata: { explicit: true } }), NOW)).toBeGreaterThan(plain);
    expect(keepScore(row(4, { lastUsedAt: daysAgo(3) }), NOW)).toBeGreaterThan(plain);
    expect(keepScore(row(5, { createdAt: daysAgo(200), updatedAt: daysAgo(200) }), NOW)).toBeLessThan(plain);
  });

  it("stops the decay at thirty points", () => {
    const old = keepScore(row(1, { createdAt: daysAgo(900), updatedAt: daysAgo(900) }), NOW);
    expect(old).toBe(50 - 30);
  });
});

describe("pickEvictions", () => {
  it("evicts nothing at or under the cap", () => {
    expect(pickEvictions("thread", [row(1), row(2)], 2, NOW)).toEqual([]);
    expect(pickEvictions("thread", [row(1)], 5, NOW)).toEqual([]);
  });

  it("evicts the least deserving, as many as the overflow", () => {
    const rows = [row(1, { importance: 90 }), row(2, { importance: 20 }), row(3, { importance: 60 }), row(4, { importance: 40 })];
    expect(pickEvictions("profile", rows, 2, NOW).sort()).toEqual([2, 4]);
  });

  it("never evicts what was just written", () => {
    const rows = [row(1, { importance: 90 }), row(2, { importance: 10 })];
    expect(pickEvictions("thread", rows, 1, NOW, new Set([2]))).toEqual([1]);
  });

  it("evicts the note used longest ago, whatever its importance", () => {
    const rows = [
      row(1, { importance: 95, createdAt: daysAgo(100), updatedAt: daysAgo(100), lastUsedAt: null }),
      row(2, { importance: 10, createdAt: daysAgo(100), updatedAt: daysAgo(100), lastUsedAt: daysAgo(2) }),
      row(3, { importance: 30, createdAt: daysAgo(10), updatedAt: daysAgo(10), lastUsedAt: daysAgo(40) }),
    ];
    expect(pickEvictions("note", rows, 2, NOW)).toEqual([1]);
    expect(pickEvictions("note", rows, 1, NOW)).toEqual([1, 3]);
  });

  it("is deterministic when scores tie", () => {
    const rows = [row(3), row(1), row(2)];
    expect(pickEvictions("boundary", rows, 1, NOW)).toEqual([1, 2]);
  });
});
