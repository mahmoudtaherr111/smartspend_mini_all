import { describe, expect, it } from "vitest";
import { chooseWallet, sameDigits, type WalletForChoice } from "./wallet-choice";

const wallet = (id: number, lastFourDigits: string | null, captureSourceSlug: string | null = null): WalletForChoice => ({ id, lastFourDigits, captureSourceSlug });

describe("which wallet a captured payment belongs to", () => {
  it("prefers the same bank and digits over the same digits elsewhere", () => {
    const wallets = [wallet(1, "1234", "cib"), wallet(2, "9234", "nbe")];
    expect(chooseWallet(wallets, "cib", "234")).toEqual({ walletId: 1, ask: false });
    expect(chooseWallet(wallets, "nbe", "9234")).toEqual({ walletId: 2, ask: false });
  });

  it("never lands a payment of one bank on another bank's card with the same digits", () => {
    expect(chooseWallet([wallet(1, "1234", "cib")], "nbe", "234")).toEqual({ walletId: null, ask: false });
  });

  it("asks when two unlinked cards end with the same digits, instead of choosing silently", () => {
    expect(chooseWallet([wallet(1, "1234"), wallet(2, "5234")], "cib", "234")).toEqual({ walletId: null, ask: true });
  });

  it("finds a wallet with no digits by its source, and asks when an unlinked one could be it", () => {
    expect(chooseWallet([wallet(1, null, "vf-cash"), wallet(2, "1234", "cib")], "vf-cash", null)).toEqual({ walletId: 1, ask: false });
    expect(chooseWallet([wallet(3, null), wallet(2, "1234", "cib")], "vf-cash", null)).toEqual({ walletId: null, ask: true });
    expect(chooseWallet([wallet(2, "1234", "cib")], "vf-cash", null)).toEqual({ walletId: null, ask: false });
    expect(chooseWallet([], "cib", "234")).toEqual({ walletId: null, ask: false });
  });

  it("puts a message on the wallet whose own word it carried, before the bank and digits", () => {
    const wallets = [wallet(1, "1234", "cib"), { ...wallet(2, "1234", "cib"), marked: true }];
    expect(chooseWallet(wallets, "cib", "1234", 2)).toEqual({ walletId: 2, ask: false });
    // A mark of a wallet that is gone is no answer.
    expect(chooseWallet([wallet(1, "1234", "cib")], "cib", "1234", 9)).toEqual({ walletId: 1, ask: false });
    // A wallet tied by its word alone is not a loose one to ask about.
    expect(chooseWallet([{ ...wallet(3, null), marked: true }], "vf-cash", null)).toEqual({ walletId: null, ask: false });
  });

  it("compares four digits when both sides have four", () => {
    expect(sameDigits("1234", "5234")).toBe(false);
    expect(sameDigits("1234", "234")).toBe(true);
    expect(sameDigits(null, "234")).toBe(false);
  });
});
