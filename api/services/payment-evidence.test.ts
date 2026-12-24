import { describe, expect, it } from "vitest";
import { namesAccount, namesOtherPayment, statedPaymentMethod } from "./payment-evidence";

describe("how an entry says it was paid", () => {
  it.each([
    "عشاء 400 بالكارت", "عشاء 120 بالفيزا", "عشا ڤيزا 200", "بنزين 300 من الكارت", "بنزين 300 على الكارت", "سوبر ماركت كارت 250",
    "جزمة 900 بالكريدت", "جزمة 900 كريديت", "دفعت 200 انستا باي", "دفعت 200 إنستا باي", "دفعت 200 انستا", "إنستاباي 100",
    "مطعم 300 من CIB", "مطعم 300 من بنك مصر", "مطعم 300 من البنك", "إيجار 3000 من حسابي", "نت 300 فودافون كاش", "نت 300 اورنج كاش",
    "نت 300 اتصالات كاش", "نت 300 وي باي", "موبايل 5000 فاليو", "صيدلية 150 بالبطاقة", "صيدلية 150 من المحفظة", "حولت 500 لأحمد", "عشاء 200 عالكارت",
    "dinner 200 with my card", "dinner 200 on card", "dinner 200 credit", "groceries 300 by card", "visa 120", "lunch from my bank account", "paid 90 instapay",
    "كارت فودافون كاش 50",
  ])("«%s» was not paid in cash", (text) => expect(namesOtherPayment(text)).toBe(true));

  it.each([
    "غداء 200", "كارت شحن 50", "كارت فودافون 20", "كارت الشحن 100", "شحنت كارت الكهربا 200", "كهرباء فوري 200", "تاكسي للبنك 40", "تاكسي لبنك مصر 40",
    "اشتريت محفظة جلد 300", "قهوة كاش 30", "عيش وي جبنة 40", "تجديد بطاقة 200", "phone credit 50", "gift card 200", "we pay the doorman 100", "بنزين 300",
    "شاي على القهوة 20", "كرتونة مية 90", "حسبت الحساب 80",
  ])("«%s» names no other way of paying", (text) => expect(namesOtherPayment(text)).toBe(false));

  it("reads the method the entry carries, then its receipt's", () => {
    expect(statedPaymentMethod({ parsedMetadata: { receipt: { paymentMethod: "card" } } })).toBe("other");
    expect(statedPaymentMethod({ parsedMetadata: { receipt: { paymentMethod: "cash" } } })).toBe("cash");
    expect(statedPaymentMethod({ paymentMethod: "auto_debit" })).toBe("other");
    expect(statedPaymentMethod({ paymentMethod: "نقداً" })).toBe("cash");
    expect(statedPaymentMethod({ parsedMetadata: { receipt: { paymentMethod: null } } })).toBeNull();
  });

  it("knows the person's own accounts by their names", () => {
    expect(namesAccount("غدا 200 من كليفر", ["كليفر", "CIB (الرئيسي)"])).toBe(true);
    expect(namesAccount("غدا 200 من cib (الرئيسي)", ["CIB (الرئيسي)"])).toBe(true);
    expect(namesAccount("تاكسي لكليفر 40", ["كليفر"])).toBe(false);
    expect(namesAccount("غدا 200", [])).toBe(false);
  });
});
