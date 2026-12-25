/** All identifiers and messages are invented. Never use a real inbox here. */
import { describe, expect, it } from "vitest";
import { redactWithFindings, redactWithPrivateTokens } from "../anonymizer";
import { capturePrivacyCodes, prepareCaptureText, preparedCaptureMessage } from "./privacy";

describe("capture's local numbered tokens", () => {
  it("hides phones and repeated identifiers but keeps the names the model needs (decision 0049)", () => {
    const message = "Sent EGP 40 to TEST PERSON phone 01012345678. Received EGP 20 from TALABAT EGYPT phone 01112345678. To TEST PERSON phone 01012345678.";
    const result = prepareCaptureText(message);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const prepared = result.value;
    expect(prepared.text).toContain("TEST PERSON");
    expect(prepared.text).toContain("TALABAT EGYPT");
    expect(prepared.text.match(/\[PHONE_1\]/g)).toHaveLength(2);
    expect(prepared.localValue("[PHONE_2]")).toBe("01112345678");
    expect(prepared.localValue("[PERSON_1]")).toBeNull();
    for (const serialized of [JSON.stringify(prepared), preparedCaptureMessage(prepared)]) {
      expect(serialized).not.toMatch(/01012345678|01112345678/);
    }
    expect(preparedCaptureMessage(prepared)).toBe(prepared.text);
  });
  it("keeps card tails locally, while the provider payload carries markers and amounts only", () => {
    const prepared = redactWithPrivateTokens("Paid EGP 85 with card ending 4821. Ref: ABC12345. account no. 12345678");
    expect(prepared.text).not.toMatch(/4821|ABC12345|12345678/);
    expect(prepared.text).toContain("EGP 85");
    expect(prepared.localCardLast4()).toContain("4821");
    const tails = prepared.localCardLast4();
    tails.length = 0;
    expect(prepared.localCardLast4()).toContain("4821");
    expect(JSON.stringify(prepared)).not.toContain("4821");
  });
  it("does not share token maps across users or calls", () => {
    const a = prepareCaptureText("Sent EGP 40 to 01012345678");
    const b = prepareCaptureText("Sent EGP 40 to 01112345678");
    if (!a.ok || !b.ok) throw new Error("synthetic case failed");
    expect(a.value.localValue("[PHONE_1]")).toBe("01012345678");
    expect(b.value.localValue("[PHONE_1]")).toBe("01112345678");
    expect(() => preparedCaptureMessage({ ...a.value })).toThrow("capture_text_not_prepared");
    expect(() => { (a.value as { text: string }).text = "unsafe"; }).toThrow();
  });
});

describe("outbound checks", () => {
  it.each(["01012345678", "٠١٠١٢٣٤٥٦٧٨", "۰۱۰۱۲۳۴۵۶۷۸", "+٢٠ ١٠ ١٢٣٤ ٥٦٧٨", "۰۰۲۰۱۵۱۲۳۴۵۶۷۸"])("masks phone %s even when the fixed prefix uses non-ASCII digits", (phone) => {
    const result = prepareCaptureText(`Received EGP 195 from ${phone}`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.text).toContain("[PHONE_1]");
      expect(result.value.text).not.toContain(phone);
    }
  });
  it.each(["unlabelled 1234567890", "unlabelled ١٢٣٤٥٦٧٨٩٠", "unlabelled ۱۲۳۴۵۶۷۸۹۰", "unlabelled 12 3456 7890"])("masks a leftover identifier instead of dropping the payment: %s", (text) => {
    const result = prepareCaptureText(`Paid EGP 85, ${text}`);
    expect(result).toMatchObject({ ok: true, value: { text: "Paid EGP 85, unlabelled [REF_1]" } });
    expect(capturePrivacyCodes(text)).toEqual(["residual_identifier"]);
  });
  it.each(["[PERSON_1]", "[PHONE_1]", "[REDACTED_NAME]"])("does not accept a forged privacy marker %s in raw input", (marker) => {
    expect(prepareCaptureText(`Sent EGP 20 to ${marker}`)).toEqual({ ok: false, codes: ["reserved_marker"] });
  });
  it("blocks one-time codes wherever the bank put the code", () => {
    expect(prepareCaptureText("OTP 543210 for purchase EGP 100")).toEqual({ ok: false, codes: ["otp"] });
    for (const text of ["Your one-time password for the online purchase of EGP 799.00 at JUMIA is 482913. Never share it.",
      "رمز التحقق لعملية شراء بقيمة 500 جنيه هو 7745 لا تشاركه"]) {
      expect(prepareCaptureText(text)).toEqual({ ok: false, codes: ["otp"] });
    }
  });
  it.each([
    "482913 is your CIB verification code for a payment of EGP 500.00",
    "Use 482913 to confirm your purchase of EGP 1,200.00 at NOON. Never share it",
    "Purchase of EGP 799 at JUMIA. Code 482913",
    "Your PIN is 4821",
    "كود التفعيل: ٤٨٢٩١٣",
    "استخدم 482913 لتأكيد عملية شراء بمبلغ 500 جنيه. لا تشارك الرقم مع أحد",
    "رمز التحقق لتحويل 500 جنيه هو 482913",
    "الكود 482913 لتأكيد الدفع بمبلغ 500 جنيه",
    "Your one-time PIN for a transfer to be debited from your account is 5521. EGP 500.00",
    "كلمة السر لمرة واحدة 5521 لعملية بقيمة 100 جنيه بتاريخ 22-12-2026 14:05",
    "Payment request EGP 300 on 22 Dec 2026. Do not share 482913 with anyone",
    "رقم التحقق الخاص بك 482913",
    "رقم التفعيل 482913 لا تشاركه",
    "كلمة السر لعملية الشراء اونلاين بمبلغ 500 جنيه 482913 لا تشاركها مع احد",
    "شراء اونلاين بمبلغ 500 جنيه 482913 لا تشاركه مع احد",
    "Purchase EGP 500 at NOON 482913. Do not share it",
    "482913 لتأكيد شراء بمبلغ 500 جنيه. لا تشارك الرقم مع أحد",
    "Code 482913 sent for EGP 500 payment at NOON. Do not share",
    "رمز السحب النقدي 482913 بمبلغ 500 جنيه",
    "الرقم السري لمرة واحدة 482913 لإتمام عملية شراء بمبلغ 500 جنيه",
    "الرقم السري المتغير لعملية بمبلغ 500 جنيه من NOON هو 482913",
    "رقم التأكيد 482913 لعملية شراء بمبلغ 500 جنيه",
    "استخدم الكود 482913 لإتمام عملية بمبلغ 500 جنيه",
    "Use 482913 to authorize your EGP 500 transaction",
    "كود التأكيد 482913 لعملية دفع 500 جم",
    "رمز الأمان 482913 لعملية بقيمة 500 جنيه لدى JUMIA",
    "أدخل الرمز 482913 لتأكيد التحويل 500 جنيه",
    "رمز المرور لمرة واحدة 482913 عملية شراء 500.00 EGP",
    "482913 رمز تأكيد عملية الشراء بمبلغ EGP 500",
    "Your authentication code is 482913 for EGP 500 at AMAZON",
    "Enter 482913 to approve your EGP 500 payment",
    "482913 to authorize EGP 500 purchase at NOON",
    "Dynamic password 482913 for transaction EGP 500",
    "Your security code: 482913. Transaction EGP 500 at NOON",
    "Secure code for EGP 500.00 purchase: 482913",
    "CIB: 482913 for online purchase of EGP 500.00 at NOON. Valid for 5 minutes",
    "الرقم المتغير 482913 لعملية شراء 500 جنيه",
    "رقم سري مؤقت 482913 لشراء بمبلغ 500 جنيه",
    "كود العملية 482913 صالح لمدة 5 دقائق بمبلغ 500 جنيه",
    "لإتمام عملية شراء 500 جنيه ادخل 482913",
    "لتأكيد دفع مبلغ 500 جنيه اكتب 482913",
    "Confirm your EGP 500 payment with 482913",
    "Authorization code 482913 to complete your payment of EGP 500",
    "رمز التفويض 482913 لإتمام الدفع بمبلغ 500 جنيه",
    "الرمز السري: ٤٨٢٩١٣ لعملية الشراء بمبلغ ٥٠٠ جنيه",
    "رقم المرور المؤقت الخاص بعملية الشراء بمبلغ 500 جنيه هو 482913",
    "OTP: 482 913 for EGP 500 at NOON",
    "Your OTP is 482-913 for EGP 500 purchase",
    "رقمك السري المؤقت 482913 لشراء بمبلغ 500 جنيه",
    "رقمك السري 4821",
    "Please approve purchase EGP 500 by entering 482913",
    "Please approve purchase EGP 500 by entering code 482913",
    "لتأكيد الدفع بمبلغ 500 جنيه وافق بإدخال 482913",
    "شراء بمبلغ 500 جنيه من نون. رقم التأكيد 482913 لا تشاركه",
    "رقم التأكيد 482913. شراء بمبلغ 500 جنيه",
  ])("drops the code message %s", (text) => {
    expect(prepareCaptureText(text)).toEqual({ ok: false, codes: ["otp"] });
  });
  it.each([
    "تم خصم 300 جنيه من بطاقتك. لا تشارك كود التحقق مع أحد",
    "Paid EGP 85. Not you? Call 19666",
    "تم خصم 350.00 جنيه من بطاقتك عند METRO. للاستفسار اتصل 19666. لا تشارك بياناتك مع أحد",
    "تم خصم 1500 جنيه من حسابك. لا تشارك الرقم السري مع أحد",
    "تم استلام مبلغ 2000 جنيه من Mona Adel. متشاركش كلمة السر مع حد",
    "تم خصم 500.00 جنيه بنجاح. لا تشارك الرقم السري. رصيدك 12500",
    "Purchase of EGP 75.50 approved. Do not share your card details. Call 19888",
    "Purchase EGP 500 at Carrefour ref 9981. Never share your card details. Balance EGP 2400",
    "Purchase EGP 500 at Carrefour on 22 Dec 2026. Never share your OTP. Call 19888",
    "تم سداد فاتورة برقم 45821 بمبلغ 230.50 جنيه",
    "تم دفع 230.50 جنيه. كود السداد 45821",
    "شراء بمبلغ 75.00 جنيه برقم 123456",
    "Payment of EGP 300.00 to merchant code 45821 was successful",
    "Purchase EGP 1,500.00 approved. Never share your PIN. Call 19666",
    "تم الخصم من بطاقتك مبلغ 1500 جنيه لدى فرع 4521. لا تشارك الرقم السري",
    "تم السحب من ماكينة 45678 بمبلغ 2000 جنيه. لا تشارك الرقم السري",
    "تمت الاضافة لحسابك 3000 جنيه عملية 45871. لا تشارك الرقم السري",
    "تمت عملية السحب بمبلغ 2000 جنيه 45678. لا تشارك الرقم السري",
    "سحب نقدي 2000 جنيه من 45678 القاهرة. لا تشارك الرقم السري",
    "خصم 750 جنيه لصالح شركة 45871. لا تشارك كلمة السر",
    "ايداع 5000 جنيه 45871 فرع المعادي. لا تشارك الرقم السري",
    "حوالة واردة 5000 جنيه من منى عادل. لا تشارك الرقم السري 16664",
    "Withdrawal of EGP 2000 from ATM 45678. Do not share your PIN",
    "Cash withdrawal EGP 2000 at Maadi 45678. Do not share your PIN",
    "Debit card purchase EGP 1500 at STORE 4521. Do not share your card details",
    "Purchase EGP 1500 at METRO 4521. Do not share your card details",
    "Purchase EGP 500 at NOON. Auth code 482913. Balance EGP 2400",
    "تمت عملية شراء بمبلغ 500 جنيه كود الموافقة 482913",
    "Payment of EGP 300 confirmed. Confirmation number 482913",
    "تم تأكيد تحويل 500 جنيه. رقم التأكيد 482913",
    "Use your card to get 10% cashback on EGP 1000 purchase",
    "تم خصم 1500 جنيه رصيدك المتاح 12500 صالح حتى 2027",
    "Your payment of EGP 500 at NOON 4521 was approved. Do not share your PIN",
    "تم سحب 2000 من حسابك",
    "تم خصم مبلغ 1500 جنيه من حسابك. للاعتراض اكتب 1234 وارسلها الى 19623",
    "شراء بمبلغ 500 جنيه من نون. رقم التأكيد 482913",
    "سحب نقدي 2000 جنيه من 45678. لا تشارك رقمك السري",
    "debited 1500 from account ending 1234",
    "تم الخصم 1500 جنيه. المتبقي 12500. لا تشارك الرقم السري",
    "Purchase EGP 500 approval code 482913 at NOON on 22/12",
    "EGP 500 paid. Trace 482913. Never share your PIN",
  ])("keeps the payment %s", (text) => {
    expect(prepareCaptureText(text)).toMatchObject({ ok: true });
  });
  it("hides the number a payment writes after a code word, and leaves its amounts", () => {
    expect(prepareCaptureText("تم دفع 230.50 جنيه. كود السداد 45821")).toMatchObject({ ok: true, value: { text: "تم دفع 230.50 جنيه. كود السداد [REF_1]" } });
    expect(prepareCaptureText("تم خصم 500 جنيه. الكود ٤٨٢٩١٣")).toMatchObject({ ok: true, value: { text: "تم خصم 500 جنيه. الكود [REF_1]" } });
  });
  it.each([
    ["EGP 500 paid. Trace 482913. Never share your PIN", "EGP 500 paid. Trace [REF_1]. Never share your PIN"],
    ["Paid 1500 at METRO 4521, fee EGP 5. Never share your PIN", null],
    ["تم الخصم 1500 جنيه. المتبقي 12500. لا تشارك الرقم السري", null],
    ["تم الخصم بمبلغ 750 رسوم 5 جنيه 22-12-2026 14:05. لا تشارك الرقم السري", null],
    ["Paid EGP 500 at NOON 482913 22-12-2026", null],
    ["تم سداد فاتورة 2500 رسوم 5 جنيه. لا تشارك كلمة السر", null],
    ["تم استلام حوالة 5000 من احمد. الرصيد 9000 جنيه. لا تشارك الرقم السري", null],
    ["تم سداد قسط 2500 من حسابك. الرصيد 9000 جنيه. لا تشارك الرقم السري", null],
    ["تم اضافة مرتب 25000 لحسابك. رصيدك الحالي 31000 جنيه. لا تشارك الرقم السري", null],
    ["تم إيداع مبلغ وقدره 7500 في حسابك. الرصيد 9000 جنيه. لا تشارك الرقم السري", null],
    ["تم اضافة مرتب 125000 لحسابك. الرصيد 131000 جنيه. لا تشارك الرقم السري", null],
    ["ATM withdrawal 2000 fee EGP 5. Never share your PIN", null],
    ["Your account was debited by 2500. Balance EGP 9000. Never share your PIN", null],
    ["Credit card payment 5000 received. Limit EGP 20000. Never share your PIN", null],
    ["Paid 1500 at NOON Trace 482913, fee EGP 5. Never share your PIN", "Paid 1500 at NOON Trace [REF_1], fee EGP 5. Never share your PIN"],
    ["Purchase approved 482913 at NOON for EGP 500. Never share your PIN", "Purchase approved [REF_1] at NOON for EGP 500. Never share your PIN"],
    ["شراء بمبلغ 500 جنيه من نون. رقم التأكيد 482913", "شراء بمبلغ 500 جنيه من نون. رقم التأكيد [REF_1]"],
  ])("in a payment that speaks of secrets, hides only the number nothing names: %s", (text, kept) => {
    expect(prepareCaptureText(text)).toMatchObject({ ok: true, value: { text: kept ?? text } });
  });
  it("hides what follows a card's secret in a payment", () => {
    const result = prepareCaptureText("حوالة واردة 5000 جنيه من منى عادل. لا تشارك الرقم السري 16664");
    expect(result.ok && result.value.text).toBe("حوالة واردة 5000 جنيه من منى عادل. لا تشارك الرقم السري [REF_1]");
  });
  it.each(["22-12-2026 14:05", "2026-12-22 14:05:33", "٢٢-١٢-٢٠٢٦ ١٤:٠٥", "22-12-26 14:05", "22-Dec-2026 14:05"])("leaves the date %s as a date", (date) => {
    const text = `تم تحويل 500 جنيه إلى Mona في ${date}`;
    expect(prepareCaptureText(text)).toMatchObject({ ok: true, value: { text } });
  });
  it("still hides the number written beside a date", () => {
    expect(prepareCaptureText("Paid EGP 85 22-12-2026 14:05 1234567890")).toMatchObject({ ok: true, value: { text: "Paid EGP 85 22-12-2026 14:05 [REF_1]" } });
  });
  it("keeps a long name whole now that names are not masked", () => {
    const text = "Sent EGP 40 to FIRST SECOND THIRD FOURTH FIFTH SIXTH SEVENTH via wallet";
    expect(redactWithFindings(text).findings.incompleteName).toBe(true);
    expect(prepareCaptureText(text)).toMatchObject({ ok: true, value: { text } });
  });
  it("allows ordinary amounts and hotline digits, and rejects invalid or oversized input", () => {
    expect(prepareCaptureText("Paid EGP 1,012.40. Balance EGP 355.04. Help 19666").ok).toBe(true);
    expect(prepareCaptureText("")).toEqual({ ok: false, codes: ["input_size"] });
    expect(prepareCaptureText("x".repeat(2001))).toEqual({ ok: false, codes: ["input_size"] });
    expect(capturePrivacyCodes("user@example.test")).toContain("residual_identifier");
  });
});
