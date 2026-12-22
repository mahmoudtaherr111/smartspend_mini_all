/**
 * The English name of every category and subcategory the server files under, by the Arabic name it stores
 * (docs/decisions/0088-the-interface-language-is-the-whole-language.md). `contracts/taxonomy.ts` is what reports group
 * by and wins where both lists share a name; `contracts/categories.ts` is what `expenses.category` stores. The phone
 * app reads the same names from the file `npm run atlas` generates; the server reads them here.
 */
import { CATEGORIES, RETIRED_CATEGORY_NAMES, resolveLegacyTaxonomy } from "./categories";
import { TAXONOMY } from "./taxonomy";

export interface CategoryNames {
  categories: Map<string, string>;
  /** Category (Arabic) to its subcategories: Arabic name to English name. */
  subCategories: Map<string, Map<string, string>>;
}

export function englishCategoryNames(): CategoryNames {
  const categories = new Map<string, string>();
  const subCategories = new Map<string, Map<string, string>>();
  const add = (category: string, english: string, list: ReadonlyArray<readonly [string, string]>) => {
    if (!categories.has(category)) categories.set(category, english);
    const own = subCategories.get(category) ?? new Map<string, string>();
    for (const [sub, subEnglish] of list) if (!own.has(sub)) own.set(sub, subEnglish);
    subCategories.set(category, own);
  };
  for (const item of TAXONOMY) add(item.nameAr, item.nameEn, item.subs.map((sub) => [sub.nameAr, sub.nameEn] as const));
  for (const item of CATEGORIES) add(item.name_ar, item.name, item.subcategories.map((sub) => [sub.name_ar, sub.name] as const));
  for (const retired of RETIRED_CATEGORY_NAMES) {
    const home = resolveLegacyTaxonomy(retired, "*");
    const english = home && categories.get(home.category);
    if (home && english) add(retired, english, [...(subCategories.get(home.category) ?? [])]);
  }
  return { categories, subCategories };
}
