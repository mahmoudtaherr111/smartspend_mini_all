import { describe, expect, it } from "vitest";
import { closestRecordWord, editDistanceWithin } from "./resolvers";

const row = (description: string) => ({ description, placeHint: null, rawText: null }) as never;

describe("a text search a letter off", () => {
  it("measures letters apart and stops past the limit", () => {
    expect(editDistanceWithin("طلابات", "طلبات", 1)).toBe(1);
    expect(editDistanceWithin("كارفور", "كرفور", 1)).toBe(1);
    expect(editDistanceWithin("اوبر", "كريم", 1)).toBeNull();
  });

  it("finds the closest word of the user's records, and nothing when two are as close", () => {
    expect(closestRecordWord("طلابات", [row("طلبات عشا"), row("مواصلات")])).toBe("طلبات");
    expect(closestRecordWord("بنزين", [row("بنزينة"), row("بنزيني")])).toBeUndefined();
    expect(closestRecordWord("سوبرماركت", [row("سوبر ماركت")])).toBeUndefined();
  });
});
