import { describe, expect, it } from "vitest";
import { statedMoment } from "./stated-moment";

const received = new Date("2027-01-02T10:00:00Z"); // 12:00 in Cairo
const at = (text: string, when = received) => statedMoment(text, when)?.at.toISOString() ?? null;

describe("the moment a late bank message states", () => {
  it("reads the day and the clock beside it, however a bank writes them", () => {
    expect(at("تم خصم 250 جنيه في 28-12-2026 14:05 عند ZED")).toBe("2026-12-28T12:05:00.000Z");
    expect(at("تم خصم ٢٥٠ جنيه يوم ٢٨/١٢/٢٠٢٦ ١٤:٠٥")).toBe("2026-12-28T12:05:00.000Z");
    expect(at("Purchase EGP 250 on 28 Dec 2026, 02:05 PM at ZED")).toBe("2026-12-28T12:05:00.000Z");
    expect(at("Purchase EGP 250 on 2026-12-28 at ZED")).toBe("2026-12-28T10:00:00.000Z");
    expect(at("Purchase EGP 250 on 28/12/26 at ZED")).toBe("2026-12-28T10:00:00.000Z");
    expect(at("سحب 500 جنيه 28 ديسمبر 2026")).toBe("2026-12-28T10:00:00.000Z");
    expect(statedMoment("on 28-12-2026 14:05", received)?.withTime).toBe(true);
    expect(statedMoment("on 28-12-2026", received)?.withTime).toBe(false);
  });

  it("keeps the time of receipt when the date is today's, later, older than a month, or not one", () => {
    for (const text of ["تم خصم 250 جنيه", "on 02-01-2027 09:00", "due on 05-01-2027", "since 01-11-2026", "on 28-12-2026, statement of 01-12-2026", "on 31-02-2026", "at 14:05"]) {
      expect(at(text), text).toBeNull();
    }
  });

  it("does not take a date written month first for another month", () => {
    // 11 December, written 12/11/2026 and received that day or the next: not 12 November.
    expect(at("on 12/11/2026", new Date("2026-12-11T10:00:00Z"))).toBeNull();
    expect(at("on 12/11/2026", new Date("2026-12-12T10:00:00Z"))).toBeNull();
    expect(at("on 12/11/2026", new Date("2026-11-20T10:00:00Z"))).toBe("2026-11-12T10:00:00.000Z");
  });

  it("goes by Cairo's day: a payment before midnight told after it is yesterday's", () => {
    expect(at("on 31-12-2026 23:50", new Date("2026-12-31T22:02:00Z"))).toBe("2026-12-31T21:50:00.000Z");
  });
});
