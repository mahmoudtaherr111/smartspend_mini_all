import { describe, expect, it } from "vitest";
import { recordingReachOf } from "./recording-reach";

describe("recordings a plan's monthly tokens allow", () => {
  it("shows the defaults' contradiction: 50,000 tokens end recording long before 300 recordings", () => {
    const reach = recordingReachOf({ tokens: 50_000, monthly: 300, reserve: 13_500, each: 9_000 });
    expect(reach).toEqual({ recordings: 5, needed: 13_500 + 299 * 9_000, state: "short" });
  });

  it("says the tokens are enough when they cover the monthly limit", () => {
    expect(recordingReachOf({ tokens: 3_000_000, monthly: 300, reserve: 13_500, each: 9_000 }).state).toBe("enough");
  });

  it("needs at least one whole reservation to start a reading", () => {
    expect(recordingReachOf({ tokens: 13_499, monthly: 10, reserve: 13_500, each: 9_000 }).recordings).toBe(0);
    expect(recordingReachOf({ tokens: 13_500, monthly: 10, reserve: 13_500, each: 9_000 }).recordings).toBe(1);
  });

  it("treats 0 tokens as recording turned off, and no monthly limit as the tokens deciding", () => {
    expect(recordingReachOf({ tokens: 0, monthly: 300, reserve: 13_500, each: 9_000 })).toMatchObject({ recordings: 0, state: "off" });
    expect(recordingReachOf({ tokens: 100_000, monthly: 0, reserve: 10_000, each: 10_000 })).toEqual({ recordings: 10, needed: 0, state: "tokens_decide" });
  });

  it("falls back to the reservation when there is no history to average", () => {
    // each = reserve: the fewest recordings the tokens can allow.
    expect(recordingReachOf({ tokens: 50_000, monthly: 300, reserve: 13_500, each: 13_500 }).recordings).toBe(3);
  });
});
