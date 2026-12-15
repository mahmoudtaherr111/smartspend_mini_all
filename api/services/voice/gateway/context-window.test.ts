import { describe, expect, it } from "vitest";
import { CONVERSATION_ROOM, ContextMeter, compressionFor, estimateFixedTokens } from "./context-window";
import type { EngineUsage } from "../engine/types";

function usage(text: number, audio: number): EngineUsage {
  return { input: { text, audio }, output: {}, thoughts: 0, promptTotal: text + audio, responseTotal: 0 };
}

describe("compressionFor", () => {
  it("matches Google's count for the measured instruction and tools (2,517 + 2,664 tokens)", () => {
    const tools = [{ name: "t", description: "x".repeat(9_163 - JSON.stringify({ name: "t", description: "" }).length), parameters: undefined as never }];
    const fixed = estimateFixedTokens("x".repeat(10_364), tools);
    expect(Math.abs(fixed - (2_517 + 2_664))).toBeLessThan(10);
  });

  it("keeps the same room for the conversation whatever the size of the fixed text", () => {
    const long = compressionFor("x".repeat(10_000), []);
    const short = compressionFor("x".repeat(8_000), []);
    expect(long.triggerTokens - estimateFixedTokens("x".repeat(10_000), [])).toBe(CONVERSATION_ROOM.trigger);
    expect(short.targetTokens - estimateFixedTokens("x".repeat(8_000), [])).toBe(CONVERSATION_ROOM.target);
    // A shorter instruction is a smaller window, not more room for old audio.
    expect(short.triggerTokens).toBeLessThan(long.triggerTokens);
  });

  it("accounts for denser Arabic script when sizing the fixed instruction", () => {
    const latin = estimateFixedTokens("a".repeat(2_600), []);
    const arabic = estimateFixedTokens("م".repeat(2_600), []);
    expect(arabic).toBeGreaterThan(latin * 1.4);
  });
});

describe("ContextMeter", () => {
  it("sums what each response re-read and counts a shrunken context", () => {
    const meter = new ContextMeter();
    meter.add(usage(5_000, 1_000));
    meter.add(usage(5_200, 3_000));
    meter.add(usage(5_100, 500));
    meter.add(usage(0, 0));
    const stats = meter.snapshot();
    expect(stats).toMatchObject({ responses: 3, promptText: 15_300, promptAudio: 4_500, maxPrompt: 8_200, drops: 1 });
    expect(stats.recent).toEqual([[5_000, 1_000], [5_200, 3_000], [5_100, 500]]);
  });

  it("keeps the newest 60 responses only", () => {
    const meter = new ContextMeter();
    for (let i = 1; i <= 70; i++) meter.add(usage(i, 0));
    const recent = meter.snapshot().recent;
    expect(recent).toHaveLength(60);
    expect(recent[0]).toEqual([11, 0]);
  });

  it("survives a move to another server", () => {
    const meter = new ContextMeter();
    meter.add(usage(5_000, 2_000));
    const copy = ContextMeter.restore(JSON.parse(JSON.stringify(meter.snapshot())));
    expect(copy.snapshot()).toEqual(meter.snapshot());
    expect(ContextMeter.restore(undefined).snapshot().responses).toBe(0);
  });
});
