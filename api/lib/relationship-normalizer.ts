/**
 * SmartSpend Relationship Normalizer
 * Normalizes Egyptian Arabic colloquial relationship terms into standard terminology
 * and generates appropriate suffixes for categorization.
 */

import { comparableArabic } from "./category-registry";
import { EGYPTIAN_MALE_NAMES, EGYPTIAN_FEMALE_NAMES } from "./egyptian-names-dictionary";

export interface NormalizedRelationship {
  normalized: string;
  category: string;
  subCategory: string; // The base subCategory without the person's name
}

// Map of normalized terms to their canonical Arabic relationship forms
const RELATIONSHIP_MAP: Record<string, string> = {
  // Family - Immediate
  اخ: "أخ",
  اخويا: "أخ",
  اخوي: "أخ",
  اخوك: "أخ",
  اخواتي: "أخ",
  اخوات: "أخ",
  اخت: "أخت",
  اختي: "أخت",
  اب: "أب",
  ابويا: "أب",
  بابا: "أب",
  والدي: "أب",
  ام: "أم",
  امي: "أم",
  ماما: "أم",
  والدتي: "أم",
  ابن: "ابن",
  ابني: "ابن",
  بنت: "ابنة",
  بنتي: "ابنة",

  // Family - Extended
  عم: "عم",
  عمي: "عم",
  عمه: "عمة",
  عمتي: "عمة",
  خال: "خال",
  خالي: "خال",
  خاله: "خالة",
  خالتي: "خالة",
  جد: "جد",
  جدي: "جد",
  جدو: "جد",
  جده: "جدة",
  جدتي: "جدة",
  تيته: "جدة",
  تيتا: "جدة",
  قريب: "قريب",
  قريبي: "قريب",
  قرايبي: "قريب",

  // Spouse / Partner
  زوج: "زوج",
  جوزي: "زوج",
  زوجه: "زوجة",
  مراتي: "زوجة",
  خطيب: "خطيب",
  خطيبي: "خطيب",
  خطيبه: "خطيبة",
  خطيبتي: "خطيبة",

  // Friends & Social
  صاحب: "صديق",
  صاحبي: "صديق",
  اصحابي: "صديق",
  أصحابي: "صديق",
  صديق: "صديق",
  صديقي: "صديق",
  اصدقائي: "صديق",
  أصدقائي: "صديق",
  صاحبه: "صديقة",
  صاحبتي: "صديقة",
  صحبتي: "صديقة",
  صحبه: "صديقة",
  صديقه: "صديقة",
  صديقتي: "صديقة",
  زميل: "زميل",
  زميلي: "زميل",
  زملائي: "زميل",
  زميله: "زميلة",
  زميلتي: "زميلة",
  جاري: "جار",
  جارتي: "جارة",

  // Work
  مدير: "مدير",
  مديري: "مدير",
  موظف: "موظف",
  "موظف عندي": "موظف",
  شغال: "عامل",
  بواب: "حارس",
  سواق: "سائق",
};

// Suffix mapping to create natural sounding subcategories (e.g. "مروان صاحبك")
const SUFFIX_MAP: Record<string, string> = {
  أخ: "أخوك",
  أخت: "أختك",
  أب: "والدك",
  أم: "والدتك",
  ابن: "ابنك",
  ابنة: "بنتك",
  عم: "عمك",
  عمة: "عمتك",
  خال: "خالك",
  خالة: "خالتك",
  جد: "جدك",
  جدة: "جدتك",
  زوج: "جوزك",
  زوجة: "مراتك",
  خطيب: "خطيبك",
  خطيبة: "خطيبتك",
  صديق: "صاحبك",
  صديقة: "صاحبتك",
  زميل: "زميلك",
  زميلة: "زميلتك",
  مدير: "مديرك",
  موظف: "موظفك",
  جار: "جارك",
  جارة: "جارتك",
};

/**
 * Normalizes a relationship word (e.g., "اخويا") into a standard form (e.g., "أخ")
 */
export function normalizeRelationship(
  rawRelation: string,
): NormalizedRelationship {
  if (!rawRelation) {
    return {
      normalized: "شخص معروف",
      category: "تحويلات",   // FIX: neutral fallback — not "العائلة" to avoid wrong classification
      subCategory: "تحويلات شخصية",
    };
  }

  // Remove common prefixes
  let cleanWord = rawRelation.trim().replace(/^[بلكف]/, "");

  // Custom comparability for relations to handle trailing "ي" (my) properly without losing it entirely
  // but comparableArabic already turns ى to ي and ة to ه
  let compWord = comparableArabic(cleanWord);

  let normalized = RELATIONSHIP_MAP[compWord];

  // If not found with stripped prefix, try the original word in case the prefix wasn't a prefix
  if (!normalized) {
    normalized = RELATIONSHIP_MAP[comparableArabic(rawRelation.trim())];
  }

  // Suffix stripping: if not found directly, try stripping possessive suffixes (e.g. "اخوه", "ابوها", "امك")
  if (!normalized) {
    const possessiveSuffixes = ["وهم", "وكم", "وها", "وه", "يا", "ي", "ه", "ها", "ك", "نا", "كم", "هم"];
    for (const suffix of possessiveSuffixes) {
      if (compWord.endsWith(suffix) && compWord.length > suffix.length + 1) {
        const root = compWord.slice(0, -suffix.length);
        if (RELATIONSHIP_MAP[root]) {
          normalized = RELATIONSHIP_MAP[root];
          break;
        }
      }
    }
  }

  // «ابن عمي», «مرات أخويا»: a relative through someone else, not a son or a wife.
  const phrase = rawRelation.trim().split(/\s+/).map(comparableArabic);
  if (!normalized && phrase.length > 1 && RELATIVE_OF.has(phrase[0]) && phrase.slice(1).some((word) => isRelationshipTerm(word))) normalized = "قريب";

  // Fallback: If it's a multi-word phrase (e.g., "مساعد صاحبي"), try to find any known relationship word inside it
  if (!normalized) {
    const words = rawRelation.trim().split(/\s+/);
    for (const w of words) {
      const wClean = w.replace(/^[بلكف]/, "");
      let match = RELATIONSHIP_MAP[comparableArabic(wClean)] || RELATIONSHIP_MAP[comparableArabic(w)];
      if (match) {
        normalized = match;
        break;
      }
    }
  }

  // If still not found, return the raw relation
  if (!normalized) {
    normalized = rawRelation.trim();
  }

  // FIX: Determine category safely — default to "تحويلات" (neutral) not "العائلة"
  // Only assign "العائلة" for explicitly known family relationships
  const FAMILY_RELATIONS = new Set([
    "أخ", "أخت", "أب", "أم", "ابن", "ابنة",
    "عم", "عمة", "خال", "خالة", "جد", "جدة",
    "زوج", "زوجة", "خطيب", "خطيبة", "قريب",
  ]);
  const FRIEND_RELATIONS = new Set(["صديق", "صديقة", "زميل", "زميلة", "جار", "جارة"]);
  const WORK_RELATIONS = new Set(["مدير", "عامل", "حارس", "سائق", "موظف"]);

  let category = "تحويلات"; // FIX: safe neutral default
  if (FAMILY_RELATIONS.has(normalized)) {
    category = "العائلة";
  } else if (FRIEND_RELATIONS.has(normalized)) {
    category = "أصدقاء";
  } else if (WORK_RELATIONS.has(normalized)) {
    category = "موظفين";
  }

  return {
    normalized,
    category,
    subCategory: (normalized === "شخص معروف" || category === "تحويلات") ? "تحويلات شخصية" : normalized,
  };
}

/**
 * Gets the proper suffix for displaying a relationship (e.g., "صديق" -> "صاحبك")
 */
export function getRelationshipSuffix(normalizedRelation: string, personName?: string): string {
  let relation = normalizedRelation;
  
  if (personName) {
    const cleanName = comparableArabic(personName.trim());
    const isMale = EGYPTIAN_MALE_NAMES.has(cleanName);
    const isFemale = EGYPTIAN_FEMALE_NAMES.has(cleanName);
    
    if (isMale && !isFemale) {
      if (relation === "صديقة") relation = "صديق";
      if (relation === "زميلة") relation = "زميل";
      if (relation === "أخت") relation = "أخ";
      if (relation === "عمة") relation = "عم";
      if (relation === "خالة") relation = "خال";
    } else if (isFemale && !isMale) {
      if (relation === "صديق") relation = "صديقة";
      if (relation === "زميل") relation = "زميلة";
      if (relation === "أخ") relation = "أخت";
      if (relation === "عم") relation = "عمة";
      if (relation === "خال") relation = "خالة";
    }
  }

  return SUFFIX_MAP[relation] || relation;
}

export function isRelationshipTerm(word: string): boolean {
  if (!word) return false;
  const clean = word.trim().replace(/^[بلكف]/, "");
  const comp = comparableArabic(clean);
  if (RELATIONSHIP_MAP[comp] || RELATIONSHIP_MAP[comparableArabic(word.trim())]) return true;
  
  const possessiveSuffixes = ["وهم", "وكم", "وها", "وه", "يا", "ي", "ه", "ها", "ك", "نا", "كم", "هم"];
  for (const suffix of possessiveSuffixes) {
    if (comp.endsWith(suffix) && comp.length > suffix.length + 1) {
      const root = comp.slice(0, -suffix.length);
      if (RELATIONSHIP_MAP[root]) return true;
    }
  }
  return false;
}

/** "My sister", "your friend": words that can only say how the named person is related, never be part of a name. */
const RELATION_BESIDE_NAME = new Set([
  "اخويا", "اخوي", "اختي", "امي", "ابويا", "ابويه", "والدي", "والدتي", "ماما", "بابا", "مراتي", "زوجتي", "جوزي", "زوجي",
  "ابني", "بنتي", "ولدي", "صاحبي", "صاحبتي", "صحبتي", "صديقي", "صديقتي", "زميلي", "زميلتي", "قريبي", "قريبتي", "قريبتك",
  "قريبك", "خطيبي", "خطيبتي", "عمي", "عمتي", "خالي", "خالتي", "جدي", "جدتي", "جاري", "جارتي", "مديري",
  ...Object.values(SUFFIX_MAP), "قريب", "حارس", "سائق",
].map(comparableArabic));
/** The same words in front of a name that are how people call that person («عمي حسن», «ماما سعاد»): part of the name. */
const CALLED_BY = new Set(["ماما", "بابا", "عمي", "عمتي", "خالي", "خالتي", "جدي", "جدتي"].map(comparableArabic));
/** Someone's relative: the words after one of these say whose («ابن عمي», «مرات أخويا», «محمد أخو صاحبي»). */
const RELATIVE_OF = new Set([
  "ابن", "بنت", "ولد", "اولاد", "ولاد", "عيال", "بنات", "مرات", "مراة", "حرم", "زوج", "زوجة", "جوز", "خطيب", "خطيبة", "اخو", "اخ", "اخت",
  "اخوات", "اخوه", "حما", "حماة", "حمات", "نسيب", "سلف", "سلفة", "عم", "عمة", "خال", "خالة", "جد", "جدة", "قريب", "قريبة", "قرايب", "اهل", "عيلة",
].map(comparableArabic));
/** Any other word that takes a person after it: «أم صاحبي», «دكتور ابني», «سواق عمي», «شقة أختي». */
const BELONGS_TO = new Set([
  ...RELATIVE_OF,
  ...["ابو", "ام", "صاحب", "صاحبة", "صاحبت", "اصحاب", "صديق", "صديقة", "زميل", "زميلة", "زمايل", "جار", "جارة", "جيران", "حبيب", "حبيبة", "شريك", "شريكة",
    "مدير", "مديرة", "موظف", "موظفة", "عامل", "شغال", "شغالة", "سواق", "بواب", "حارس", "دكتور", "دكتورة", "مدرس", "مدرسة", "مدرب", "مدربة", "محامي",
    "محامية", "مهندس", "محاسب", "سباك", "نقاش", "نجار", "كهربائي", "ترزي", "حلاق", "كوافير", "مربية", "دادة", "ممرض", "ممرضة", "سكرتير", "سكرتيرة",
    "مساعد", "مساعدة", "شقة", "بيت", "محل", "مكتب", "شركة", "عيادة", "عربية", "شغل", "فرح", "هدية", "عيد", "بتاع", "بتاعت"].map(comparableArabic),
]);
/** What follows a relation without naming anyone: «أخويا الكبير», «صاحبي بتاع الموبايلات», «أختي في الشغل». */
const TITLES = new Set(["الحاج", "الحاجة", "الاستاذ", "الدكتور", "الدكتورة", "الشيخ", "المهندس", "الباشمهندس", "المعلم", "الريس"].map(comparableArabic));
const namesNobody = (word: string) => (word.startsWith("ال") && !TITLES.has(word))
  || ["بتاع", "بتاعت", "بتوع", "من", "في", "اللي", "ده", "دي", "و"].includes(word);
/** «صاحبك», «أختك», «قريب»: how the app itself writes a relation after a name (`buildPersonSubCategory`), so it always ends the name. */
const SAID_BY_APP = new Set([...Object.values(SUFFIX_MAP), "قريب", "قريبك", "قريبتك", "حارس", "سائق"].map(comparableArabic));

/**
 * A person's name and, only when it is said beside the name as "my" or "your" someone («سلمى أختي», «صاحبي جلال»), how
 * they are related. Everything else stays the name exactly as given: «أبو علي», «أم محمد», «الحاج علي», «مرات أحمد» and
 * «أحمد سمير» are whole names, and so is a person known by someone else's relation («ابن عمي», «مرات أخويا», «محمد ابن
 * خالي»): taking a part of one of them would make one person out of several.
 */
export function splitNameAndRelation(text: string): { name: string; relation: string | null } {
  const name = text.trim().replace(/\s+/g, " ");
  const words = name.split(" ");
  if (words.length < 2) return { name, relation: null };
  if (/^(موظف|شغال|عامل)[هة]?$/.test(words.at(-2)!) && words.at(-1) === "عندي" && words.length > 2) {
    return { name: words.slice(0, -2).join(" "), relation: words.slice(-2).join(" ") };
  }
  const keys = words.map(comparableArabic);
  const last = keys.at(-1)!;
  if (RELATION_BESIDE_NAME.has(last)) {
    // «مرات أحمد أخويا»: the relation is Ahmed's, and the person is his wife.
    const someoneElses = BELONGS_TO.has(keys.at(-2)!) || (!SAID_BY_APP.has(last) && RELATIVE_OF.has(keys[0]));
    return someoneElses ? { name, relation: null } : { name: words.slice(0, -1).join(" "), relation: words.at(-1)! };
  }
  if (RELATION_BESIDE_NAME.has(keys[0])) {
    return CALLED_BY.has(keys[0]) || namesNobody(keys[1]) ? { name, relation: words[0] } : { name: words.slice(1).join(" "), relation: words[0] };
  }
  return { name, relation: null };
}

/**
 * Whether a relation said of someone means another person than the contact with that name: «محمد أخويا» is not the محمد
 * kept as a friend. A friend and a colleague may be one, and a relation that says nothing certain (none, «قريب», or
 * the word a category stands for when nobody said a relation) never makes a second person.
 */
export function meansAnother(kept: string | null | undefined, said: string | null | undefined): boolean {
  if (!kept || !said || UNSAID.has(said.trim())) return false;
  const [keptKind, saidKind] = [kept, said].map((relation) => RELATION_KINDS[normalizeRelationship(relation).normalized]);
  return keptKind !== undefined && saidKind !== undefined && keptKind !== saidKind;
}
/** What a person's category says of them by itself. */
const CATEGORY_RELATIONS: Record<string, string> = { أصدقاء: "صديق", موظفين: "موظف", العائلة: "قريب" };
const UNSAID = new Set(Object.values(CATEGORY_RELATIONS));
const RELATION_KINDS: Record<string, string> = Object.fromEntries(Object.entries({
  sibling: ["أخ", "أخت"], father: ["أب"], mother: ["أم"], child: ["ابن", "ابنة"], partner: ["زوج", "زوجة", "خطيب", "خطيبة"],
  uncle: ["عم", "عمة"], maternalUncle: ["خال", "خالة"], grandparent: ["جد", "جدة"],
  friend: ["صديق", "صديقة", "زميل", "زميلة", "جار", "جارة"], work: ["مدير", "موظف", "عامل", "حارس", "سائق"],
}).flatMap(([kind, relations]) => relations.map((relation) => [relation, kind])));

const BEFORE_NAMES = new Set([...TITLES, ...["ابو", "حاج", "استاذ", "دكتور", "مدام", "مس"].map(comparableArabic)]);
/** Names that are «و» or «ب» and another name by accident. */
const WHOLE_NAMES = new Set(["وهبه", "واصف", "بهاني"].map(comparableArabic));
/**
 * A name without the preposition or «و» its sentence fused to it: «لأحمد» is أحمد, «وكريم» is كريم, «للحاج علي» is الحاج
 * علي. Only when the word is no name itself and what is left is one, so «ليلى», «وليد» and «بسمة» keep their letters.
 */
export function withoutPreposition(name: string): string {
  const [first, ...rest] = name.trim().split(/\s+/);
  const isName = (word: string) => EGYPTIAN_MALE_NAMES.has(comparableArabic(word)) || EGYPTIAN_FEMALE_NAMES.has(comparableArabic(word));
  if (!first || isName(first) || WHOLE_NAMES.has(comparableArabic(first)) || !/^[لوبف]/.test(first)) return name;
  const bare = first.startsWith("لل") ? `ال${first.slice(2)}` : first.slice(1);
  const key = comparableArabic(bare);
  const names = isName(bare) || (first.startsWith("ل") && (RELATIONSHIP_MAP[key] !== undefined || (rest.length > 0 && BEFORE_NAMES.has(key))));
  return names ? [bare, ...rest].join(" ") : name;
}

/**
 * The person a family, friends or staff subcategory names ("سلمى أختك"), and how they are related: said beside the name,
 * or what the category says. A subcategory that is only a relation ("أخويا") names nobody.
 */
export function parseNameAndRelationship(
  subCategory: string,
  category: string,
): { name: string; relationship: string } {
  const { name, relation } = splitNameAndRelation(subCategory);
  if (relation) return { name, relationship: relation };
  if (name === "موظف عندي" || (!name.includes(" ") && isRelationshipTerm(name))) return { name: "شخص", relationship: name };
  return { name, relationship: CATEGORY_RELATIONS[category] ?? "شخص معروف" };
}
