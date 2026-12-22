/** How categories, counts and days are said in a suggestion's words, in both languages. */
import type { AppLanguage } from "../../../../contracts/app-language";
import { arabicDisplayName, CATEGORIES } from "../../../lib/category-registry";
import { arabicDay } from "../../finance-semantic-layer/money-picture";

/**
 * The categories a person can choose to spend less on, as each sentence says them. Fixed ones are paid once, and
 * health, family, charity, transfers and "other" are not something to suggest cutting.
 */
export const CUTTABLE: Record<string, { the: string; for: string; en: string }> = {
  food: { the: "الأكل والشرب", for: "للأكل والشرب", en: "food and drink" },
  transport: { the: "المواصلات", for: "للمواصلات", en: "transport" },
  shopping: { the: "التسوق", for: "للتسوق", en: "shopping" },
  personal_care: { the: "العناية الشخصية", for: "للعناية الشخصية", en: "personal care" },
  kids: { the: "الأولاد", for: "للأولاد", en: "the kids" },
  entertainment: { the: "الخروج والترفيه", for: "للخروج والترفيه", en: "entertainment" },
  smoking: { the: "التدخين", for: "للتدخين", en: "smoking" },
  pets: { the: "الحيوانات الأليفة", for: "للحيوانات الأليفة", en: "pets" },
};

/** The others, where «ال» in front of the stored name is not how anyone says it, or the English name is a heading. */
const OTHERS: Record<string, { the?: string; en?: string }> = {
  installments: { the: "الأقساط والفوايد", en: "instalments and interest" },
  gifts: { the: "الهدايا والصدقات", en: "gifts and charity" },
  government_services: { the: "الخدمات الحكومية" },
  work: { the: "الشغل" },
  family_transactions: { the: "الأهل" },
  friends_transactions: { the: "الأصحاب" },
  employees_transactions: { the: "الموظفين" },
  miscellaneous: { the: "الحاجات المتنوعة", en: "other things" },
  uncategorized: { the: "اللي من غير تصنيف", en: "uncategorised things" },
  transfer: { the: "التحويلات", en: "transfers" },
};

export function theCategory(id: string): string {
  const own = CUTTABLE[id]?.the ?? OTHERS[id]?.the;
  if (own) return own;
  const name = arabicDisplayName(id);
  return name.startsWith("ال") ? name : `ال${name}`;
}

export function englishCategory(id: string): string {
  return (
    CUTTABLE[id]?.en ??
    OTHERS[id]?.en ??
    CATEGORIES.find((category) => category.id === id)?.name.replace(/&/g, "and").toLowerCase() ??
    "other things"
  );
}

export function timesWord(count: number, lang: AppLanguage): string {
  if (lang === "en") return count === 1 ? "once" : count === 2 ? "twice" : `${count} times`;
  if (count === 1) return "مرة واحدة";
  if (count === 2) return "مرتين";
  return `${count} ${count <= 10 ? "مرات" : "مرة"}`;
}

const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** «16 ديسمبر», "December 16". */
export function dayName(day: string, lang: AppLanguage): string {
  if (lang !== "en") return arabicDay(day);
  const [, month, date] = day.split("-").map(Number);
  return `${MONTHS_EN[month - 1] ?? ""} ${date}`.trim();
}
