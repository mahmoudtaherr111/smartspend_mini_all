import { describe, expect, it, vi } from "vitest";

vi.mock("../../../queries/connection", () => ({ db: {} }));

import { countLine, slotOf, suggestedCalls, summarizeLines, type LineStat } from "./line-stats";

const slot = slotOf(Date.UTC(2026, 11, 22, 10, 37));
const stat = (kind: string, value: number, project = "p1"): LineStat => ({ slot, project, kind, value });

describe("the call lines' counts", () => {
  it("counts by quarter hour", () => {
    expect(slot.toISOString()).toBe("2026-12-22T10:30:00.000Z");
  });

  it("separates short lines from users who reached their own limits", () => {
    const summary = summarizeLines([
      stat("started", 18),
      stat("refused:pool_full", 2, "all"),
      stat("refused:month_used", 5, "all"),
      stat("fault:quota_tokens", 1),
      stat("fault:timeout", 2, "p2"),
      stat("fault:unknown-kind", 9),
      stat("peak_calls", 4),
      stat("peak_calls", 9, "all"),
    ]);
    expect(summary).toMatchObject({ started: 18, refused: 7, refusedBusy: 2, faults: 3, peakCalls: 9 });
    expect(summary.refusals[0]).toEqual({ reason: "month_used", count: 5 });
  });

  it("suggests calls from the heaviest input per call seen, never above five, and only after enough calls", () => {
    expect(suggestedCalls([stat("started", 19), stat("peak_input_per_call", 9_000)], "p1", 65_000)).toBeNull();
    expect(suggestedCalls([stat("started", 40), stat("peak_input_per_call", 18_000)], "p1", 65_000)).toEqual({ calls: 2, perCall: 18_000 });
    expect(suggestedCalls([stat("started", 40), stat("peak_input_per_call", 3_000)], "p1", 65_000)?.calls).toBe(5);
    expect(suggestedCalls([stat("started", 40), stat("peak_input_per_call", 80_000)], "p1", 65_000)?.calls).toBe(1);
  });

  it("never throws when the count cannot be written", () => {
    expect(() => countLine("started", "p1")).not.toThrow();
  });
});
