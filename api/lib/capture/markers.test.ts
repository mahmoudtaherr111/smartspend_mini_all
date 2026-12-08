import { describe, expect, it } from "vitest";
import { markedWallet, walletMarkValue } from "./markers";

describe("a wallet's own word in its bank messages", () => {
  it("keeps the word folded, and refuses one every bank message carries", () => {
    expect(walletMarkValue(" Platinum ")).toEqual({ value: "platinum" });
    expect(walletMarkValue("بطاقة الإئتمان")).toEqual({ value: "بطاقه الايتمان" });
    expect(walletMarkValue("EGP")).toHaveProperty("error");
    expect(walletMarkValue("جم")).toHaveProperty("error");
    expect(walletMarkValue("x".repeat(41))).toHaveProperty("error");
  });

  it("finds the one wallet whose word the message carries, and none when two match", () => {
    const marks = new Map([[1, "platinum"], [2, "credit"]]);
    expect(markedWallet(marks, "تم خصم 450 EGP من بطاقة PLATINUM رقم 1234")).toBe(1);
    expect(markedWallet(marks, "Credit card ****1234 charged EGP 90")).toBe(2);
    expect(markedWallet(marks, "PLATINUM credit card")).toBeNull();
    expect(markedWallet(marks, "تم خصم 450 جم")).toBeNull();
    expect(markedWallet(new Map(), "anything")).toBeNull();
  });
});
