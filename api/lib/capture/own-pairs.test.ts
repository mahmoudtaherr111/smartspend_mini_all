import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { samePrincipal } from "./own-pairs";

describe("two legs of one move between the person's accounts", () => {
  it("are the same amount, or the sending one is larger by InstaPay's folded fee", () => {
    expect(samePrincipal(new Decimal(2000), new Decimal(2000))).toBe(true);
    expect(samePrincipal(new Decimal(2002), new Decimal(2000))).toBe(true);
    expect(samePrincipal(new Decimal(100.5), new Decimal(100))).toBe(true);
    expect(samePrincipal(new Decimal(50020), new Decimal(50000))).toBe(true);
  });

  it("are not two amounts further apart, or a received leg larger than the sent one", () => {
    expect(samePrincipal(new Decimal(2010), new Decimal(2000))).toBe(false);
    expect(samePrincipal(new Decimal(50040), new Decimal(50000))).toBe(false);
    expect(samePrincipal(new Decimal(2000), new Decimal(2002))).toBe(false);
  });
});
