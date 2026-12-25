import { describe, expect, it } from "vitest";
import { isPlainAgreement } from "./agreement";

describe("isPlainAgreement", () => {
  it.each(["احفظ", "أحفظ", "«احفظ»", "تمام", "نعم.", "أيوة", "ايوه احفظها", "تمام كده", "OK", "save", "yes please", "👍"])("agrees: %s", (reply) => {
    expect(isPlainAgreement(reply)).toBe(true);
  });
  it.each(["", "كده", "مش تمام", "لا", "تمام؟", "تمام بس ب 5000", "احفظ في الهدوم", "تمام اشتريت تلاجة", "ماتحفظش", "don't save", "🤔"])("does not agree: %s", (reply) => {
    expect(isPlainAgreement(reply)).toBe(false);
  });
});
