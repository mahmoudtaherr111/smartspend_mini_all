import { describe, expect, it } from "vitest";
import { cardKindOf, declineKeyOf, looksLikeSenderId, messageKeyOf, startingKind } from "./accounts-from-messages";
import type { CaptureCatalog, CaptureSource } from "./catalog";

const source = (slug: string, kind: CaptureSource["kind"], nameAr: string, nameEn: string): CaptureSource =>
  ({ slug, kind, nameAr, nameEn, status: "active", androidPackages: [], senderIds: [], aliases: [] } as unknown as CaptureSource);
const catalog = { sources: [
  source("qnb", "bank", "بنك QNB", "QNB"),
  source("vodafone_cash", "wallet", "فودافون كاش", "Vodafone Cash"),
  source("instapay", "payment_network", "إنستاباي", "InstaPay"),
  source("valu", "fintech", "ڤاليو", "valU"),
  source("google_messages", "sms_app", "رسائل Google", "Google Messages"),
] } as unknown as CaptureCatalog;

describe("the kind of card a message names", () => {
  it("reads credit, debit and prepaid cards in Arabic and English", () => {
    expect(cardKindOf("تم خصم 450.00 جم من بطاقة الائتمان رقم 4821 عند Talabat")).toBe("credit");
    expect(cardKindOf("Your credit card ending with 4821 was charged for EGP 450.00")).toBe("credit");
    expect(cardKindOf("تم خصم 120 جم من بطاقة الخصم المباشر 1234")).toBe("debit");
    expect(cardKindOf("Purchase of EGP 99 with debit card **1234")).toBe("debit");
    expect(cardKindOf("تم شحن بطاقتك مسبقة الدفع بمبلغ 500 جم")).toBe("prepaid");
  });

  it("says nothing when the message names no kind, or two", () => {
    expect(cardKindOf("تم خصم 250 جم من كارتك المنتهي بـ 4821")).toBeNull();
    expect(cardKindOf("Your account was credited with EGP 5,000")).toBeNull();
    expect(cardKindOf("Credit Agricole: purchase of EGP 100 with card **1234")).toBeNull();
    expect(cardKindOf("credit card payment from your debit card")).toBeNull();
  });
});

describe("what a sender is to the person's accounts", () => {
  it("makes accounts of banks, wallets and fintechs, never of ways to pay or messaging apps", () => {
    expect(messageKeyOf(catalog, "qnb", "QNB")).toMatchObject({ accountable: true, rail: false });
    expect(messageKeyOf(catalog, "vodafone_cash", "VF-Cash")).toMatchObject({ accountable: true, rail: false });
    expect(messageKeyOf(catalog, "valu", "valU")).toMatchObject({ accountable: true });
    expect(messageKeyOf(catalog, "instapay", "InstaPay")).toMatchObject({ accountable: false, rail: true });
    expect(messageKeyOf(catalog, "google_messages", null)).toMatchObject({ accountable: false, rail: false });
  });

  it("keeps a sender id the catalog does not know as the account's key and name", () => {
    expect(messageKeyOf(catalog, null, "Orange Cash")).toMatchObject({ sourceSlug: null, sender: "Orange Cash", accountable: true });
    expect(messageKeyOf(catalog, null, null)).toMatchObject({ sender: null, accountable: false });
  });

  it("tells a sender id from a phone number or a long name", () => {
    expect(looksLikeSenderId("VF-Cash")).toBe(true);
    expect(looksLikeSenderId("BanqueMisr")).toBe(true);
    expect(looksLikeSenderId("19777")).toBe(false);
    expect(looksLikeSenderId("+201001234567")).toBe(false);
    expect(looksLikeSenderId("Mohamed Abdelrahman Ali")).toBe(false);
    expect(looksLikeSenderId("أحمد")).toBe(false);
  });

  it("remembers a deleted account by its sender and the last three digits", () => {
    expect(declineKeyOf({ sourceSlug: "qnb", sender: null }, "1234")).toBe("qnb:234");
    expect(declineKeyOf({ sourceSlug: null, sender: "Orange Cash" }, null)).toBe("s:orangecash:");
    expect(declineKeyOf({ sourceSlug: null, sender: null }, "1234")).toBeNull();
  });

  it("starts an account with the balance type its message shows", () => {
    const bank = messageKeyOf(catalog, "qnb", "QNB");
    expect(startingKind(messageKeyOf(catalog, "vodafone_cash", null), null, false, false)).toBe("cash");
    expect(startingKind(bank, "credit", true, false)).toBe("credit");
    expect(startingKind(bank, "prepaid", true, false)).toBe("prepaid");
    expect(startingKind(bank, null, false, true)).toBe("bank");
    expect(startingKind(bank, null, true, false)).toBe("unknown");
  });
});
