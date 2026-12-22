import { describe, expect, it } from "vitest";
import { prepareCaptureText } from "./privacy";
import { localInstruments, ownInstrument, primaryInstrument } from "./instruments";

function prepared(text: string) {
  const result = prepareCaptureText(text);
  if (!result.ok) throw new Error("synthetic preparation");
  return result.value;
}
describe("private instrument roles", () => {
  it("keeps three-digit card/account tails out of the provider text", () => {
    for (const text of ["Paid EGP 85 with card 234", "Paid EGP 85 with card ending ٢٣٤", "Paid EGP 85 from account no. 234", "Paid EGP 85 with ***234"]) {
      const value = prepared(text);
      expect(value.text).not.toMatch(/234|٢٣٤/);
      expect(value.text).toContain("85");
    }
  });
  it("selects the funding account instead of a recipient card", () => {
    const value = prepared("Sent EGP 85 from account no. 12345678 to card ending 4821.");
    expect(primaryInstrument(value, "out", "transfer")).toMatchObject({ kind: "account", suffix: "12345678" });
    expect(primaryInstrument(value, "in", "transfer")).toMatchObject({ kind: "card", suffix: "4821" });
  });
  it("does not turn a reference ending into a wallet", () => {
    const value = prepared("Paid EGP 85. Reference ending 4821.");
    expect(localInstruments(value)).toEqual([]);
    expect(primaryInstrument(value, "out", "purchase")).toBeNull();
  });
  it("never takes an operation's own number for an account, however the sender words it", () => {
    for (const text of [
      // A wallet's receipt: the balance names "حسابك" two lines before the operation's number.
      "تم تحويل 5 جنيه لرقم 01012345678 مصاريف الخدمة 1 جنيه رصيد حسابك فى فودافون كاش الحالي 0.54.\nتاريخ العملية 04:08 26-12-22 :\nرقم العملية 012345678901 :",
      "تم استلام 750 جنيه من 01198765432 رصيد محفظتك 1580.25 جنيه رقم العملية 987654321012",
      "تم الخصم من حسابك بنجاح رقم المعاملة هو 123456789012",
      "تم الخصم من حسابك بنجاح رقم الإيصال: 123456789012",
      "تم سداد فاتورة من محفظتك بمبلغ 90 جنيه كود الدفع 123456789012",
      "Your account was debited EGP 500.00 on 22/12. Trx ID 123456789012",
      "EGP 500.00 sent from your wallet. Transaction number is 123456789012",
      "Your account was debited. Approval code: 1234567890123",
      "Your wallet was charged EGP 40 at 10:15, serial 123456789012",
    ]) expect(localInstruments(prepared(text)), text).toEqual([]);
  });
  it("still reads the card's last four digits, wherever the operation's number stands", () => {
    for (const text of [
      "تم خصم مبلغ 340.50 ج.م من بطاقتكم المنتهية بـ 7723 لدى صيدلية رقم العملية 123456789012",
      "رقم العملية 123456789012 تم خصم 340.50 جنيه من بطاقة رقم 7723",
      "Your CIB Credit Card ending 7723 was used for EGP 2,999.00. Ref 123456789012",
      "EGP 85.00 at ZED on 22/12 with ****7723 txn id 123456789012",
      "تم خصم 100 جنيه يوم 22/12 من فيزا ****7723",
      "EGP 77.00 charged on Visa x7723 at GOURMET. Card fee none",
    ]) expect(localInstruments(prepared(text)).map((item) => [item.kind, item.suffix]), text).toEqual([["card", "7723"]]);
  });
  it("still reads a long account number that its own words name", () => {
    for (const text of [
      "تم إضافة مبلغ 22,500.00 جنيه إلى حسابكم رقم 100012345678",
      "تم خصم 500 جنيه من حساب 100012345678 رقم العملية 987654321012",
      "Your account 100012345678 was debited EGP 500.00, ref no. 987654321012",
      "EGP 500.00 debited from account:\n100012345678",
    ]) expect(localInstruments(prepared(text)).map((item) => [item.kind, item.suffix]), text).toEqual([["account", "12345678"]]);
    const both = prepared("تم تحويل 500 جنيه من حساب 100012345678 إلى 100087654321");
    expect(localInstruments(both)).toMatchObject([{ suffix: "12345678", role: "from" }, { suffix: "87654321", role: "to" }]);
    const reference = prepared("Sent EGP 500 from account 100012345678, transaction 987654321012");
    expect(localInstruments(reference).map((item) => item.suffix)).toEqual(["12345678"]);
  });
  it("follows what the model said a number is, whatever the wording (decision 0089)", () => {
    const facts = (ownAccount: string | null | undefined, method: "card" | "wallet" = "wallet") => ({ ownAccount, method, flow: "out" as const, kind: "purchase" as const });
    // Words no list holds: by its words alone this number looks like the account's.
    const unknown = prepared("تم خصم 75 جنيه من حسابكم لصالح TALABAT المعرّف 778899001122");
    expect(ownInstrument(unknown, facts(undefined))).toMatchObject({ suffix: "99001122" });
    expect(ownInstrument(unknown, facts(null))).toBeNull();
    // An account masked as a leftover reference is still the person's when the model says so.
    const savings = prepared("EGP 200 left your savings 1000123456");
    expect(savings.text).toContain("[REF_1]");
    expect(ownInstrument(savings, facts("[REF_1]"))).toEqual({ kind: "account", suffix: "00123456" });
    // A tail the redactor left in the text keeps its zero.
    expect(ownInstrument(prepared("شراء بمبلغ 610 جنيه بالفيزا بتاعتك 0921"), facts("N2", "card"))).toEqual({ kind: "card", suffix: "0921" });
    // The last four digits a bank writes as a card's are never lost to a missing answer.
    expect(ownInstrument(prepared("Paid EGP 85 with your card ****7723. Code 123456789012"), facts(null))).toMatchObject({ kind: "card", suffix: "7723" });
    expect(ownInstrument(prepared("Sent EGP 85 to card ****8080"), facts(null))).toBeNull();
    // Money sent to a card is not the person's card, even when the model says so; a purchase "charged to" one is.
    const sent = { ...facts("[CARD_1]"), kind: "transfer" as const };
    expect(ownInstrument(prepared("تم إرسال 200 جنيه الى Ahmed Fathy بطاقة رقم 7001"), sent)).toBeNull();
    expect(ownInstrument(prepared("Sent EGP 85 from your card ****2468 to Omar"), sent)).toMatchObject({ suffix: "2468" });
    expect(ownInstrument(prepared("EGP 85 was charged to your card ****7723"), facts("[CARD_1]"))).toMatchObject({ suffix: "7723" });
    // An operation's code with letters in it is no account, whoever says so.
    expect(ownInstrument(prepared("Paid EGP 85. Ref IP2611A9"), facts("[REF_1]"))).toBeNull();
  });
  it("leaves ambiguous instruments unassigned", () => {
    const value = prepared("Paid EGP 85 with card 4821 and card 5678.");
    expect(primaryInstrument(value, "out", "purchase")).toBeNull();
  });
  it("withholds a partially masked number instead of offering its decimal fragment as a payment", () => {
    const result = prepareCaptureText("Paid from card ending 234.50 EGP.");
    expect(result).toMatchObject({ ok: false, codes: expect.arrayContaining(["numeric_fragment"]) });
    const ordinary = prepared("Paid by card 234.50 EGP.");
    expect(ordinary.text).toContain("234.50");
  });
});
