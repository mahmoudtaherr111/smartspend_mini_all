import { describe, expect, it } from "vitest";
import {
  EMPTY_OVERRIDE,
  addVoice,
  clock,
  effectiveSeats,
  makeDefaultVoice,
  overrideFormFrom,
  overrideInputFrom,
  overrideIsEmpty,
  parseList,
  parsePerson,
  removeVoice,
  seatsFromTpm,
  share,
  withCurrent,
} from "./helpers";

describe("seats the token quota carries", () => {
  it("is input tokens a minute × 0.8 ÷ what one call reserves, rounded down", () => {
    expect(seatsFromTpm(65_000, 20_000)).toBe(2);
    expect(seatsFromTpm("1000000", "20000")).toBe(40);
  });

  it("has no token limit when the quota is 0 or empty", () => {
    expect(seatsFromTpm(0, 20_000)).toBeNull();
    expect(seatsFromTpm("", "20000")).toBeNull();
  });

  it("never divides by zero", () => {
    expect(seatsFromTpm(1_000, 0)).toBe(800);
  });

  it("admits the smaller of the concurrent-calls cap and the token seats, where 0 means no cap", () => {
    expect(effectiveSeats(20, 2)).toBe(2);
    expect(effectiveSeats(1, 40)).toBe(1);
    expect(effectiveSeats(0, 40)).toBe(40);
    expect(effectiveSeats(5, null)).toBe(5);
    expect(effectiveSeats(0, null)).toBeNull();
  });
});

describe("the voice list", () => {
  it("reads commas, Arabic commas and lines without blanks or repeats", () => {
    expect(parseList("a, b،c\n\n b ,")).toEqual(["a", "b", "c"]);
    expect(parseList(undefined)).toEqual([]);
  });

  it("adds at the end once, removes, and moves the default to the front", () => {
    expect(addVoice(["a"], "b")).toEqual(["a", "b"]);
    expect(addVoice(["a", "b"], "b")).toEqual(["a", "b"]);
    expect(removeVoice(["a", "b"], "a")).toEqual(["b"]);
    expect(makeDefaultVoice(["a", "b", "c"], "c")).toEqual(["c", "a", "b"]);
    expect(makeDefaultVoice(["a"], "zzz")).toEqual(["a"]);
  });
});

describe("the per-user exception form", () => {
  const form = { ...EMPTY_OVERRIDE, userId: "12" };

  it("sends a blank field as «follow the plan» and no extra minutes as 0", () => {
    const result = overrideInputFrom(form);
    expect(result).toEqual({
      ok: true,
      input: {
        userId: 12,
        userType: "local",
        enabled: null,
        extraMinutesMonth: 0,
        maxCallSeconds: null,
        callsPerDay: null,
        dailyCostCapUsd: null,
        monthlyCostCapUsd: null,
        monthlyTokenCap: null,
        note: null,
      },
    });
    if (result.ok) expect(overrideIsEmpty(result.input)).toBe(true);
  });

  it("keeps a typed 0 as 0: for caps that is «no cap», not «follow the plan»", () => {
    const result = overrideInputFrom({ ...form, dailyCostCapUsd: "0", callsPerDay: "0", enabled: "off", note: " مؤقت " });
    expect(result.ok && result.input).toMatchObject({ dailyCostCapUsd: 0, callsPerDay: 0, enabled: false, note: "مؤقت" });
    if (result.ok) expect(overrideIsEmpty(result.input)).toBe(false);
  });

  it("forces the call on", () => {
    const result = overrideInputFrom({ ...form, enabled: "on", extraMinutesMonth: "30", dailyCostCapUsd: "1.25" });
    expect(result.ok && result.input).toMatchObject({ enabled: true, extraMinutesMonth: 30, dailyCostCapUsd: 1.25 });
  });

  it("says what is wrong instead of sending a value the server refuses", () => {
    expect(overrideInputFrom({ ...form, userId: "" })).toMatchObject({ ok: false });
    expect(overrideInputFrom({ ...form, userId: "1.5" })).toMatchObject({ ok: false });
    expect(overrideInputFrom({ ...form, maxCallSeconds: "9000" })).toMatchObject({ ok: false, error: expect.stringContaining("أطول مكالمة") });
    expect(overrideInputFrom({ ...form, callsPerDay: "2.5" })).toMatchObject({ ok: false });
    expect(overrideInputFrom({ ...form, monthlyCostCapUsd: "-1" })).toMatchObject({ ok: false });
    expect(overrideInputFrom({ ...form, monthlyTokenCap: "abc" })).toMatchObject({ ok: false });
    expect(overrideInputFrom({ ...form, note: "ا".repeat(201) })).toMatchObject({ ok: false });
  });

  it("fills the form from a saved exception, with decimals from the database shown plainly", () => {
    const filled = overrideFormFrom("oauth", 7, {
      enabled: false,
      extraMinutesMonth: 15,
      maxCallSeconds: null,
      callsPerDay: 4,
      dailyCostCapUsd: "0.7500",
      monthlyCostCapUsd: null,
      monthlyTokenCap: 100,
      note: "تجربة",
    });
    expect(filled).toMatchObject({ userId: "7", userType: "oauth", enabled: "off", extraMinutesMonth: "15", maxCallSeconds: "", callsPerDay: "4", dailyCostCapUsd: "0.75", monthlyTokenCap: "100", note: "تجربة" });
    expect(overrideFormFrom("local", 3, null)).toEqual({ ...EMPTY_OVERRIDE, userId: "3" });
  });
});

describe("select options", () => {
  const options: [string, string][] = [["a", "A"]];
  it("adds a saved value that is not offered, and leaves the list alone otherwise", () => {
    expect(withCurrent(options, "a")).toBe(options);
    expect(withCurrent(options, "")).toBe(options);
    expect(withCurrent(options, "custom-model")).toEqual([["a", "A"], ["custom-model", "custom-model (مش في القايمة)"]]);
  });
});

describe("small readers", () => {
  it("reads a person's address", () => {
    expect(parsePerson("local:31")).toEqual({ type: "local", id: 31 });
    expect(parsePerson("oauth:2")).toEqual({ type: "oauth", id: 2 });
    expect(parsePerson("x:2")).toBeUndefined();
    expect(parsePerson(null)).toBeUndefined();
  });

  it("writes a call's length and a share", () => {
    expect(clock(195)).toBe("3:15");
    expect(clock(null)).toBe("0:00");
    expect(share(1, 4)).toBe(25);
    expect(share(1, 0)).toBe(0);
  });
});
