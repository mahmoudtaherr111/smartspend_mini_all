import { describe, expect, it } from "vitest";
import { prepareCaptureText } from "./privacy";
import { localInstruments } from "./instruments";
import { ignoreRuleBody, ignoreRuleOf, ignoreRuleValue, ignoredAtIntake, ignoredCardOf, markedWallet, walletMarkValue, type CaptureIgnoreRules } from "./markers";

// Invented messages; the repository is public.
const rulesOf = (...values: Array<[kind: "ignore_card" | "ignore_phrase", value: string]>): CaptureIgnoreRules => ({
  rules: values.map(([kind, value], index) => ignoreRuleOf({ id: index + 1, kind, value })!),
});

function suffixesOf(text: string): string[] {
  const prepared = prepareCaptureText(text);
  if (!prepared.ok) throw new Error("not prepared");
  return localInstruments(prepared.value).map((item) => item.suffix);
}

describe("what a person asks capture to ignore (decision 0084)", () => {
  it("keeps the digits as the bank writes them, and refuses a word every bank message has", () => {
    expect(ignoreRuleBody("ignore_card", "٫١٢٣٤")).toEqual({ body: "1234" });
    expect(ignoreRuleBody("ignore_card", "567")).toEqual({ body: "567" });
    expect(ignoreRuleBody("ignore_card", "12")).toHaveProperty("error");
    expect(ignoreRuleBody("ignore_phrase", "EGP")).toHaveProperty("error");
    expect(ignoreRuleBody("ignore_phrase", "خصم")).toHaveProperty("error");
    expect(ignoreRuleBody("ignore_phrase", "  Platinum   Card ")).toEqual({ body: "platinum card" });
    expect(ignoreRuleBody("ignore_phrase", "x".repeat(61))).toHaveProperty("error");
  });

  it("reads a rule with its sender, and one kept before as any bank", () => {
    expect(ignoreRuleOf({ id: 1, kind: "ignore_card", value: "cib|1234" })).toMatchObject({ head: "cib", body: "1234" });
    expect(ignoreRuleOf({ id: 2, kind: "ignore_card", value: "s:qnbalahli|" })).toMatchObject({ head: "s:qnbalahli", body: "" });
    expect(ignoreRuleOf({ id: 3, kind: "ignore_phrase", value: "*|platinum" })).toMatchObject({ head: null, body: "platinum" });
    expect(ignoreRuleOf({ id: 4, kind: "ignore_card", value: "234" })).toMatchObject({ head: null, body: "234" });
    expect(ignoreRuleOf({ id: 5, kind: "ignore_phrase", value: "shell | maadi" })).toMatchObject({ head: null, body: "shell | maadi" });
    expect(ignoreRuleOf({ id: 6, kind: "wallet_mark", value: "7:credit" })).toBeNull();
    expect(ignoreRuleValue(null, "1234")).toBe("*|1234");
  });

  it("drops a message of the ignored card at intake, before anything of it is kept", () => {
    const rules = rulesOf(["ignore_card", ignoreRuleValue("cib", "1234")]);
    const text = "تم خصم 250 جنيه من بطاقتك ****1234 لدى CARREFOUR";
    expect(ignoredAtIntake(rules, "cib", suffixesOf(text), text)?.id).toBe(1);
    // A refund to it, or money it received, is its own message too.
    const refund = "تم رد مبلغ 100 جنيه الى بطاقتك ****1234";
    expect(ignoredAtIntake(rules, "cib", suffixesOf(refund), refund)?.id).toBe(1);
  });

  it("keeps the person's money sent to the ignored card, or received from it", () => {
    const rules = rulesOf(["ignore_card", ignoreRuleValue("cib", "1234")]);
    const sent = "تم تحويل 500 جنيه من حسابك ****5678 الى بطاقة ****1234";
    expect(ignoredAtIntake(rules, "cib", suffixesOf(sent), sent)).toBeNull();
    const received = "تم استلام 300 جنيه في حسابك ****5678 من بطاقة ****1234";
    expect(ignoredAtIntake(rules, "cib", suffixesOf(received), received)).toBeNull();
    // After the reading, the side the money moved on decides.
    expect(ignoredCardOf(rules, "cib", "5678")).toBeNull();
    expect(ignoredCardOf(rules, "cib", "1234")?.id).toBe(1);
  });

  it("never drops the person's own card of another bank or other digits", () => {
    const rules = rulesOf(["ignore_card", ignoreRuleValue("cib", "1234")]);
    const otherBank = "تم خصم 90 جنيه من بطاقتك ****1234 لدى TALABAT";
    expect(ignoredAtIntake(rules, "nbe", suffixesOf(otherBank), otherBank)).toBeNull();
    const sameEnding = "تم خصم 90 جنيه من بطاقتك ****5234 لدى TALABAT";
    expect(ignoredAtIntake(rules, "cib", suffixesOf(sameEnding), sameEnding)).toBeNull();
    // A bank that writes three digits is compared on three.
    expect(ignoredCardOf(rules, "cib", "234")?.id).toBe(1);
    // A message whose sender is not known is compared on the digits alone.
    expect(ignoredCardOf(rules, null, "1234")?.id).toBe(1);
  });

  it("keeps a rule from before 0084 working for any bank on three digits", () => {
    const rules = rulesOf(["ignore_card", "234"]);
    expect(ignoredCardOf(rules, "nbe", "1234")?.id).toBe(1);
    expect(ignoredCardOf(rules, "cib", "5678")).toBeNull();
  });

  it("drops every message of an ignored sender, and only of that sender", () => {
    const rules = rulesOf(["ignore_card", ignoreRuleValue("s:qnbalahli", "")]);
    const text = "تم خصم 75 جنيه من حسابك";
    expect(ignoredAtIntake(rules, "s:qnbalahli", [], text)?.id).toBe(1);
    expect(ignoredAtIntake(rules, "cib", [], text)).toBeNull();
    expect(ignoredAtIntake(rules, null, [], text)).toBeNull();
  });

  it("drops a message carrying an ignored phrase of its bank, or of any bank", () => {
    const rules = rulesOf(["ignore_phrase", ignoreRuleValue("cib", "platinum")], ["ignore_phrase", ignoreRuleValue(null, "shell maadi")]);
    expect(ignoredAtIntake(rules, "cib", [], "CIB Platinum: purchase of EGP 300")?.id).toBe(1);
    expect(ignoredAtIntake(rules, "nbe", [], "NBE Platinum: purchase of EGP 300")).toBeNull();
    expect(ignoredAtIntake(rules, "nbe", [], "تم خصم 300 جنيه عند SHELL  MAADI")?.id).toBe(2);
    expect(ignoredAtIntake(rules, "nbe", [], "تم خصم 300 جنيه عند CARREFOUR")).toBeNull();
  });
});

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
