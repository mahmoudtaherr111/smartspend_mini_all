import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hourly } from "./usual-costs";

const settled = () => vi.advanceTimersByTimeAsync(0);

describe("a usual cost", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is answered at once with what is known, and measured behind the request once an hour", async () => {
    const answers = [10, 20];
    const measure = vi.fn(async () => answers.shift() ?? null);
    const cost = hourly("test", 5, measure);
    expect(cost()).toBe(5);
    await settled();
    expect([cost(), cost()]).toEqual([10, 10]);
    expect(measure).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3_600_000);
    expect(cost()).toBe(10);
    await settled();
    expect(cost()).toBe(20);
    expect(measure).toHaveBeenCalledTimes(2);
  });

  it("is not asked of a struggling database by every request", async () => {
    const measure = vi.fn<() => Promise<number | null>>().mockRejectedValueOnce(new Error("slow")).mockResolvedValue(30);
    const cost = hourly("test", 5, measure);
    cost();
    await settled();
    expect([cost(), cost(), cost()]).toEqual([5, 5, 5]);
    expect(measure).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5 * 60_000);
    cost();
    await settled();
    expect(cost()).toBe(30);
  });
});
