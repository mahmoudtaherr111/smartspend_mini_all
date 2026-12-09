import { describe, expect, it } from "vitest";
import { chooseWallet, foldSender, holdsDigits, sameDigits, type MessageForChoice, type WalletForChoice } from "./wallet-choice";

const wallet = (id: number, lastFourDigits: string | null, captureSourceSlug: string | null = null, more: Partial<WalletForChoice> = {}): WalletForChoice =>
  ({ id, lastFourDigits, captureSourceSlug, ...more });
const msg = (sourceSlug: string | null, suffix: string | null, more: Partial<MessageForChoice> = {}): MessageForChoice => ({ sourceSlug, suffix, ...more });

describe("which wallet a captured payment belongs to", () => {
  it("prefers the same bank and digits over the same digits elsewhere", () => {
    const wallets = [wallet(1, "1234", "cib"), wallet(2, "9234", "nbe")];
    expect(chooseWallet(wallets, msg("cib", "234"))).toEqual({ walletId: 1, ask: false });
    expect(chooseWallet(wallets, msg("nbe", "9234"))).toEqual({ walletId: 2, ask: false });
  });

  it("never lands a payment of one bank on another bank's card with the same digits", () => {
    expect(chooseWallet([wallet(1, "1234", "cib")], msg("nbe", "234"))).toEqual({ walletId: null, ask: false });
  });

  it("asks when two unlinked cards end with the same digits, instead of choosing silently", () => {
    expect(chooseWallet([wallet(1, "1234"), wallet(2, "5234")], msg("cib", "234"))).toEqual({ walletId: null, ask: true });
  });

  it("finds a wallet with no digits by its source, and asks when an unlinked one could be it", () => {
    expect(chooseWallet([wallet(1, null, "vf-cash"), wallet(2, "1234", "cib")], msg("vf-cash", null))).toEqual({ walletId: 1, ask: false });
    expect(chooseWallet([wallet(3, null), wallet(2, "1234", "cib")], msg("vf-cash", null))).toEqual({ walletId: null, ask: true });
    expect(chooseWallet([wallet(2, "1234", "cib")], msg("vf-cash", null))).toEqual({ walletId: null, ask: false });
    expect(chooseWallet([], msg("cib", "234"))).toEqual({ walletId: null, ask: false });
  });

  it("puts a message on the wallet whose own word it carried, before the bank and digits", () => {
    const wallets = [wallet(1, "1234", "cib"), wallet(2, "1234", "cib", { marked: true })];
    expect(chooseWallet(wallets, msg("cib", "1234", { markedWalletId: 2 }))).toEqual({ walletId: 2, ask: false });
    // A mark of a wallet that is gone is no answer.
    expect(chooseWallet([wallet(1, "1234", "cib")], msg("cib", "1234", { markedWalletId: 9 }))).toEqual({ walletId: 1, ask: false });
    // A wallet tied by its word alone is not a loose one to ask about.
    expect(chooseWallet([wallet(3, null, null, { marked: true })], msg("vf-cash", null))).toEqual({ walletId: null, ask: false });
  });

  it("compares four digits when both sides have four", () => {
    expect(sameDigits("1234", "5234")).toBe(false);
    expect(sameDigits("1234", "234")).toBe(true);
    expect(sameDigits(null, "234")).toBe(false);
  });
});

describe("accounts made from messages (decision 0069)", () => {
  it("makes a new account for a sender that fits none and may be one", () => {
    expect(chooseWallet([], msg("qnb", "1234", { mayCreate: true }))).toEqual({ walletId: null, ask: false, create: true });
    // Another card of the same bank is another account, not a question.
    expect(chooseWallet([wallet(1, "1234", "qnb")], msg("qnb", "5678", { mayCreate: true }))).toEqual({ walletId: null, ask: false, create: true });
    // Never without a key, and never when the caller says no.
    expect(chooseWallet([], msg(null, "1234", { mayCreate: true }))).toEqual({ walletId: null, ask: false });
    expect(chooseWallet([], msg("qnb", "1234"))).toEqual({ walletId: null, ask: false });
  });

  it("keys an account by a sender the catalog does not know, however the phone spells it", () => {
    const wallets = [wallet(1, null, null, { sender: foldSender("Orange Cash") })];
    expect(chooseWallet(wallets, msg(null, null, { sender: "ORANGE-CASH" }))).toEqual({ walletId: 1, ask: false });
    expect(chooseWallet(wallets, msg(null, null, { sender: "We Pay", mayCreate: true }))).toEqual({ walletId: null, ask: false, create: true });
    // Once the admin adds that sender to the catalog, its account still gets its messages.
    expect(chooseWallet(wallets, msg("orange_cash", null, { sender: "Orange Cash", mayCreate: true }))).toEqual({ walletId: 1, ask: false });
  });

  it("asks before giving a card's digits to an account of that bank that has none, never guesses", () => {
    expect(chooseWallet([wallet(1, null, "cib")], msg("cib", "4821", { mayCreate: true }))).toEqual({ walletId: null, ask: true });
  });

  it("finds a card by its digits on any account when the phone gave no sender", () => {
    expect(chooseWallet([wallet(1, "4821", "cib")], msg(null, "4821"))).toEqual({ walletId: 1, ask: false });
    expect(chooseWallet([wallet(1, "4821", "cib"), wallet(2, "4821", "qnb")], msg(null, "4821"))).toEqual({ walletId: null, ask: true });
  });

  it("lands a joined card's messages on its account through the account's other digits", () => {
    const account = wallet(1, "1234", "cib", { extraDigits: ["4821"] });
    expect(holdsDigits(account, "4821")).toBe(true);
    expect(chooseWallet([account], msg("cib", "4821", { mayCreate: true }))).toEqual({ walletId: 1, ask: false });
  });

  it("keeps cash kept by hand out of every choice and every question", () => {
    const cash = wallet(5, null, null, { manualOnly: true });
    expect(chooseWallet([cash], msg("vodafone_cash", null, { mayCreate: true }))).toEqual({ walletId: null, ask: false, create: true });
    expect(chooseWallet([cash, wallet(1, null, "vodafone_cash")], msg("vodafone_cash", null))).toEqual({ walletId: 1, ask: false });
  });

  it("puts a way to pay's own message on the one bank account, and never makes an account of it", () => {
    const bank = wallet(1, "1234", "qnb", { bankLike: true });
    expect(chooseWallet([bank], msg("instapay", null, { rail: true, mayCreate: true }))).toEqual({ walletId: 1, ask: false });
    expect(chooseWallet([bank, wallet(2, "9999", "cib", { bankLike: true })], msg("instapay", null, { rail: true }))).toEqual({ walletId: null, ask: true });
    expect(chooseWallet([], msg("instapay", null, { rail: true, mayCreate: true }))).toEqual({ walletId: null, ask: false });
    // An InstaPay account made before keeps its messages.
    expect(chooseWallet([wallet(3, null, "instapay"), bank], msg("instapay", null, { rail: true }))).toEqual({ walletId: 3, ask: false });
    // A cash network's receipt (Fawry, Aman) is no bank's: it never lands on the bank account.
    expect(chooseWallet([bank], msg("fawry", null, { rail: true }))).toEqual({ walletId: null, ask: false });
  });
});
