/**
 * How an entry says it was paid, for the ledger writer's hand-cash default: money paid by card, from a bank account or
 * from a mobile wallet never comes out of the person's cash. An entry it cannot tell is left on no account rather than
 * on cash when any way of paying other than cash is named; the person can name the account on the entry.
 */
import { normalizeArabic } from "../lib/unified-normalizer";

const CASH_METHODS = new Set(["cash", "كاش", "نقدي", "نقدا"]);

const START = "(?<!\\p{L})";
const END = "(?!\\p{L})";
/** «بـ»، «بالـ»، «عالـ» and the like written onto a noun. */
const JOINED = "(?:[وف])?(?:بال|عال|لل|ال|ب|ع|ل)?";
/** What says the money came out of the name after it: «من CIB»، «على البنك الأهلي»، "with my card". */
const FROM = `${START}(?:(?:من|علي|ع|عن طريق|عبر)\\s+(?:ال)?|(?:from|with|via|by|on|using|through)\\s+(?:my\\s+|the\\s+)?|ب(?:ال)?-?)`;
const pattern = (source: string) => new RegExp(source, "iu");
const word = (names: string) => pattern(`${START}${JOINED}(?:${names})${END}`);
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Cards that are bought or shown, not paid with. */
const OTHER_CARDS = new RegExp(
  `${START}(?:ال)?(?:كارت|كروت)\\s*(?:ال)?(?:شحن|فكه|موبايل|نت|انترنت|ميموري|ذاكره|باقه|شاشه|هديه|معايده|عضويه|مترو|كهربا|كهرباء|غاز|مياه|ميه|(?:فودافون|اورنج|اتصالات|وي)(?!\\s*كاش))${END}`
  + `|${START}شحن(?:ت)?\\s+(?:ال)?كارت${END}`
  + `|\\b(?:gift|memory|sim|recharge|scratch|business|birthday|greeting|id|graphics|sd|phone|mobile)\\s+(?:cards?|credit)\\b`,
  "giu",
);

const BANKS = "cib|qnb|hsbc|nbe|aaib|adib|fab|enbd|saib|سي اي بي|كيو ان بي|بنك|بنكي|حسابي|حساب البنك|حسابي البنكي|الحساب|حساب|الاهلي|البريد|"
  + "bank|account|bank account";

const PAID_ELSEWHERE = [
  // Cards.
  word("كارت|كريديت|كريدت|كريدي|ديبت|فيزا|ميزه|ماستر\\s*كارد|ماستر(?!\\s*(?:كلاس|شيف))"),
  pattern(`${START}(?:بال|عال|(?:من|علي|ب)\\s+(?:ال)?)بطاق(?:ه|تي)${END}`),
  pattern(`${START}بطاقه\\s*(?:بنكيه|ايتمان|خصم|مشتريات|دفع)`),
  pattern("\\b(?:visa|master\\s?card|meeza|cards?|credit|debit)\\b"),
  // Transfers and payment apps.
  word("ا?نستا\\s*باي|انستا|(?:فودافون|اورنج|اتصالات|وي)\\s*كاش|وي\\s*باي|فاليو|سيمبل|تيلدا|ماي\\s*فوري|(?:ابل|جوجل|سامسونج)\\s*باي|حواله|حولت|حولتله|حولتلها"),
  pattern("\\b(?:insta\\s?pay|(?:vodafone|orange|etisalat|we)\\s*cash|we\\s?pay\\s*(?:app|wallet)|wepay|valu|sympl|telda|my\\s?fawry|(?:apple|google|samsung)\\s*pay|(?:bank|wire)\\s*transfer)\\b"),
  pattern(`${START}(?:ب?تحويل)\\s*(?:بنكي|من|علي)`),
  // A mobile wallet, not one that is bought.
  pattern(`${START}(?:بال|(?:من|علي)\\s*(?:ال)?)محفظ(?:ه|تي)${END}`),
  // An account at a bank: only when the money came out of it («تاكسي للبنك» is a ride).
  pattern(`${FROM}(?:${BANKS})${END}`),
];

const plain = (text: string) => normalizeArabic(text).replace(/ـ/g, "").replace(/ڤ/g, "ف").replace(/ئ/g, "ي").replace(/\s+/g, " ").toLowerCase();

/** The way of paying the entry carries on itself: its own, or the one read off its receipt. */
export function statedPaymentMethod(entry: { paymentMethod?: string | null; parsedMetadata?: Record<string, unknown> | null }): "cash" | "other" | null {
  const receipt = entry.parsedMetadata?.receipt as { paymentMethod?: unknown } | null | undefined;
  const method = entry.paymentMethod?.trim() || (typeof receipt?.paymentMethod === "string" ? receipt.paymentMethod.trim() : "");
  if (!method) return null;
  return CASH_METHODS.has(plain(method)) ? "cash" : "other";
}

/** Whether the words say it was paid by card, from a bank or from a mobile wallet. */
export function namesOtherPayment(text: string): boolean {
  const words = plain(text).replace(OTHER_CARDS, " ");
  return PAID_ELSEWHERE.some((names) => names.test(words));
}

/** Whether the words say the money came out of one of these accounts, by the names the person gave them. */
export function namesAccount(text: string, accounts: string[]): boolean {
  const names = accounts.map(plain).filter((name) => name.length >= 2).map(escaped);
  return names.length > 0 && pattern(`${FROM}(?:${names.join("|")})${END}`).test(plain(text));
}
