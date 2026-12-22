/**
 * The other ways people ask the suggested questions: «المرتب بيطير على إيه» is «فلوسي بتروح فين؟». A message matches
 * only when all of it is one of these: a word left over («امبارح», a shop, a person) makes it another question, and the
 * model answers it. So a common question gets its prepared answer however it is worded, and no other one ever does.
 */
import { westernDigits } from "../guard";
import type { StarterId } from "./catalog";
import { CUTTABLE } from "./words";

/** Lower case, one spelling of each letter, digits in Western form, words one space apart. */
export function plainWords(text: string): string {
  return westernDigits(text)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ؤ/g, "و")
    .replace(/[ئى]/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ء/g, "")
    .replace(/(\d)[,٬](?=\d{3})/g, "$1")
    .replace(/['’]/g, "")
    .replace(/(\d)(?=[^\d.\s])/g, "$1 ")
    .replace(/[^\p{L}\p{N}.]+/gu, " ")
    .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    // Spellings of the same everyday words.
    .replace(/(^| )عاوز(ه?)(?= |$)/g, "$1عايز$2")
    .replace(/(^| )اي(?= |$)/g, "$1ايه")
    .replace(/(^| )انتا(?= |$)/g, "$1انت");
}

const BEFORE = "(?:(?:طب|طيب|ماشي|تمام|هو انا لو|هو|هي|بص|يعني|بقولك|معلش|لو سمحت|من فضلك|عايز اعرف|عايزه اعرف|نفسي اعرف|قولي|قوليلي|احسبلي|شوفلي|يا لوجي|يا حازم|please|ok|so|hey|can you tell me|tell me) )*";
const AFTER = "(?: (?:بقي|كده|لو سمحت|من فضلك|يا لوجي|يا حازم|please|now|دلوقتي))*";
const PAYDAY = "(?:القبض|لاخر الشهر|للقبض|للمرتب|يوم القبض|المرتب|المرتب الجاي|اخر الشهر|نهايه الشهر)";
const MONTH = "(?: الشهر ده| الشهر| this month| so far)?";
const MONEY = "(?:فلوسي|الفلوس|مرتبي|المرتب|مصاريفي|القبض)";
const SALARY = "(?:مرتبي|المرتب|المرتب بتاعي|القبض|دخلي)";
const SPLIT = "(?:ا|ه)?(?:قسم|نظم|وزع|وزن|ظبط)(?:و?(?:ه|هم|هولي))?";
const AMOUNT = "(\\d+(?:\\.\\d+)?)(?: (الف|الاف|k|thousand))?(?: (?:جنيه|ج|egp|pounds?))?";

const WAYS: Array<[StarterId, string[]]> = [
  ["till_payday", [
    `(?:انا )?هكمل (?:الشهر|(?:لحد|لغايه|ل) ?${PAYDAY})`,
    `(?:${MONEY}|اللي معايا|اللي فاضل(?: معايا)?) (?:هتكفي|هيكفي|هتكفيني|هيكفيني|تكفي|يكفي)(?: (?:لحد |لغايه |ل ?)?${PAYDAY})?`,
    "will (?:i|my money|it) (?:make it|last)(?: (?:to|until|till) (?:payday|(?:the )?(?:end of the month|month end)))?",
    "am i going to make it (?:to|until|till) (?:payday|the end of the month)",
  ]],
  ["month_check", [
    `(?:ايه )?وضعي(?: المالي)?(?: (?:ايه|عامل ايه|ازاي))?${MONTH}`,
    `(?:انا )?(?:عامل|ماشي) (?:ايه|ازاي) (?:في فلوسي|ماليا|في المصاريف|الشهر ده)`,
    `(?:ايه )?اخبار (?:فلوسي|مصاريفي|الشهر)(?: ايه)?${MONTH}`,
    "(?:اديني |هات |اعمل )?(?:ملخص|لخصلي|لخص)(?: ليا)? (?:الشهر|الشهر ده|شهري)",
    "how (?:am i doing|is my month(?: going)?|are my finances)(?: this month)?",
    "(?:give me )?(?:a )?(?:summary of |sum up )(?:my|this|the) month",
  ]],
  ["per_day", [
    "(?:اقدر|ينفع|المفروض|مسموحلي|ممكن) (?:ا|ان )?صرف كام(?: (?:في|كل) ?(?:اليوم|يوم))?",
    "(?:(?:يعني )?فاضلي كام )?(?:ا|ب)?صرف(?: كام)? (?:في اليوم|كل يوم) (?:لحد|لغايه) (?:القبض|المرتب|اخر الشهر)",
    "how much can i spend(?: (?:a|per|each|every) day| daily)?(?: (?:until|till|before) (?:payday|the end of the month))?",
  ]],
  ["due_soon", [
    `(?:ايه|كام) (?:اللي )?(?:لسه )?عليا (?:لحد|لغايه|قبل) ${PAYDAY}`,
    `(?:لسه )?عليا (?:ايه|كام) (?:لحد|لغايه|قبل) ${PAYDAY}`,
    "(?:ايه )?(?:الفواتير|الاقساط|الالتزامات|التزاماتي)(?: اللي)? (?:عليا|جايه|الجايه|عليا الشهر ده|جايه الشهر ده)",
    "what (?:do i (?:still )?owe|bills (?:do i have|are due|are coming))(?: (?:before|until|till|by) (?:payday|the (?:month ends|end of the month)))?(?: this month)?",
  ]],
  ["where_money", [
    `${MONEY} (?:بتروح|بيروح|راحت|راح|رايحه|رايح|بتطير|بيطير|طارت|طار|بتخلص|بيخلص) (?:فين|في ايه|علي ايه)${MONTH}`,
    `${MONEY} (?:بتطير|بيطير|بتخلص|بيخلص|بتخلص بسرعه|بيخلص بسرعه)(?: و ?(?:مش عارف|مش عارفه|معرفش|ماعرفش))?(?: (?:ليه|فين|ازاي|في ايه))?`,
    `(?:انا )?(?:بصرف|صرفت|صارف) (?:فلوسي |اكتر حاجه |اكتر )?(?:في ايه|علي ايه|فين)(?: اكتر)?${MONTH}`,
    `(?:ايه )?اكتر حاج(?:ه|ات) (?:بصرف|صرفت|صارف) (?:عليها|فيها)(?: فلوس)?(?: ايه)?${MONTH}`,
    `where (?:does|did|is|has) (?:all )?my (?:money|salary) (?:go|going|gone)(?: to)?${MONTH}`,
    `what (?:do|did|am) i (?:spend|spending) (?:the )?most on${MONTH}`,
  ]],
  ["compare", [
    "(?:انا )?(?:صرفت|بصرف|صارف) (?:اكتر|اقل)(?: ولا اقل| ولا اكتر)? (?:من|عن) (?:الشهر اللي فات|اللي فات)",
    "(?:قارن|قارنلي|مقارنه)(?: الشهر ده| مصاريفي| ليا)? (?:ب|مع |بال)? ?(?:الشهر اللي فات|شهر اللي فات)",
    "(?:did i|am i) spen(?:d|ding) (?:more|less) than last month",
    "compare (?:this month |my spending )?(?:to|with) last month",
  ]],
  ["subscriptions", [
    `(?:انا )?(?:بدفع|دفعت) كام (?:في |علي )?(?:ال)?اشتراكات(?:ي)?${MONTH}`,
    `(?:ايه )?(?:اشتراكاتي|الاشتراكات (?:بتاعتي|اللي عندي|اللي عليا))(?: (?:ايه|كام|بكام))?${MONTH}`,
    `how much (?:do|did|am) i (?:pay|paying|spend|spending) (?:for|on) (?:my )?subscriptions${MONTH}`,
    "what (?:are my subscriptions|subscriptions do i have)",
  ]],
  ["goal_pace", [
    "(?:هوصل|اوصل|هحقق) ل?هدفي (?:امتي|ازاي)",
    "امتي (?:هوصل|اوصل|هحقق) ل?هدفي",
    "when (?:will|do|can) i reach my goal",
  ]],
  ["split_salary", [
    `(?:ازاي )?${SPLIT} ${SALARY}(?: ازاي)?`,
    "how (?:should|do|can) i (?:split|divide|manage|budget) my salary",
  ]],
  ["what_can_you_do", [
    "(?:انت |انتي )?(?:بتعمل|بتعملي|بتعرف تعمل|تقدر تعمل|تقدر تعملي|ممكن تعمل|ممكن تعملي|تعرف تعمل) (?:ايه|ايه بالظبط)",
    "(?:انت |انتي )?(?:تقدر|ممكن|هت?)(?: )?(?:تساعدني|ساعدني|تفيدني) (?:في ايه|ازاي|بايه)",
    "what can you (?:do|do for me|help(?: me)? with)",
    "how can you help(?: me)?",
  ]],
  ["how_to_record", [
    "(?:ازاي )?(?:اسجل|اضيف|ادخل|اكتب) (?:مصروف|مصاريف|مصاريفي|مصروفاتي|المصاريف|عمليه|العمليات)(?: ازاي)?",
    "how (?:do|can) i (?:add|record|log|enter) (?:an |my )?(?:expenses?|spending|transactions?)",
  ]],
  ["gold_dollar", [
    "(?:سعر |اسعار )?(?:الدولار والدهب|الدهب والدولار|الدولار والذهب|الذهب والدولار)(?: (?:بكام|كام|عامل كام|عاملين كام))?(?: النهارده)?",
    "(?:what (?:are|is) )?(?:the )?(?:dollar and gold|gold and dollar)(?: prices?)?(?: today)?",
  ]],
  ["bank_messages", [
    "(?:ازاي )?(?:اشغل|افعل|اربط|اسجل) (?:رسايل|رسائل|رسايل ال|تسجيل رسايل) ?(?:ال)?بنك(?: ازاي)?",
    "how (?:do|can) i (?:turn on|enable|connect|record) (?:my )?bank messages",
  ]],
];

const SAVE = [
  `(?:عايز|عايزه|محتاج|نفسي|حابب) (?:اوفر|احوش|ادخر) ${AMOUNT}(?: (?:في الشهر|كل شهر|شهريا))?(?: (?:اعمل ايه|ابدا منين|ازاي|اعملها ازاي))?`,
  `(?:ازاي|كيف) (?:اوفر|احوش|ادخر) ${AMOUNT}(?: (?:في الشهر|كل شهر|شهريا))?`,
  `(?:i want to|how (?:do|can) i) save (?:egp )?${AMOUNT}(?: (?:a|per|each|every) month| monthly)?(?: (?:where do i start|how))?`,
];
const SAVE_ANY = [
  "(?:ازاي |عايز |عايزه |نفسي |محتاج )?(?:اوفر|احوش|ادخر)(?: فلوس| من مرتبي| من المرتب)?(?: (?:ازاي|منين|اعمل ايه|ابدا منين))",
  "ازاي (?:اوفر|احوش|ادخر)(?: فلوس| من مرتبي| من المرتب)?",
  "how (?:do|can) i (?:start (?:saving|to save)|save(?: money| more)?)(?: from my salary)?",
];
const SPLIT_AMOUNT = [
  `(?:انا )?(?:لو )?(?:${SALARY}|قبضت|بقبض|باخد|معايا) ${AMOUNT}(?: في الشهر)? (?:و ?)?(?:عايز |عايزه |محتاج )?(?:ازاي )?${SPLIT}(?: ازاي)?`,
  `(?:ازاي )?${SPLIT} (?:مرتب |${SALARY} )?${AMOUNT}(?: ازاي)?`,
  `(?:if )?(?:my salary is|i (?:earn|make|get)) (?:egp )?${AMOUNT}(?: a month)?(?: and i want to| how (?:should|do|can) i) (?:split|divide|manage|budget) (?:it|them)`,
  `how (?:should|do|can) i (?:split|divide|manage|budget) (?:a salary of )?(?:egp )?${AMOUNT}(?: a month)?`,
];
const CUT = [
  "(?:ازاي |عايز |محتاج )?(?:اقلل|اخفض|اوفر في|اوفر من) (?:صرفي |مصاريفي |مصاريف |مصروف |الصرف )?(?:علي |في )?CATEGORY(?: ازاي)?",
  "how (?:do|can) i (?:spend less on|cut(?: down)?(?: on)?|reduce) (?:my )?CATEGORY(?: spending)?",
];

/** Shorter names people use for a category in these questions. */
const SHORT: Record<string, string[]> = {
  food: ["الاكل", "اكل", "الاكل والشرب", "food"],
  transport: ["المواصلات", "مواصلات", "transportation"],
  shopping: ["التسوق", "الشوبنج", "الهدوم"],
  entertainment: ["الخروج", "الخروجات", "الترفيه", "الفسح", "going out"],
  smoking: ["السجاير", "الدخان", "cigarettes"],
  kids: ["الاولاد", "العيال", "kids"],
};

const whole = (core: string) => new RegExp(`^${BEFORE}(?:${core})${AFTER}$`);
const compiled = WAYS.map(([id, cores]) => ({ id, patterns: cores.map(whole) }));
const [save, saveAny, splitAmount] = [SAVE, SAVE_ANY, SPLIT_AMOUNT].map((cores) => cores.map(whole));
const cut = Object.keys(CUTTABLE).flatMap((category) => {
  const names = [...new Set([...(SHORT[category] ?? []), plainWords(CUTTABLE[category].the), plainWords(CUTTABLE[category].en)])];
  return CUT.map((core) => ({ category, pattern: whole(core.replace("CATEGORY", `(?:${names.join("|")})`)) }));
});

export interface Way {
  /** The questions it can be, the first that fits the account being the one answered. */
  ids: StarterId[];
  amount?: number;
  category?: string;
}

function amountIn(patterns: RegExp[], words: string): number | null {
  for (const pattern of patterns) {
    const match = pattern.exec(words);
    if (match) return Number(match[1]) * (match[2] ? 1000 : 1);
  }
  return null;
}

/** Which suggested question a message is, worded its own way; null for anything else. */
export function wayOf(message: string): Way | null {
  if (message.length > 120) return null;
  const words = plainWords(message);
  if (!words) return null;
  for (const { id, patterns } of compiled) if (patterns.some((pattern) => pattern.test(words))) return { ids: [id] };
  const toSplit = amountIn(splitAmount, words);
  if (toSplit !== null) return { ids: ["split_salary"], amount: toSplit };
  const toSave = amountIn(save, words);
  if (toSave !== null) return { ids: ["save_amount"], amount: toSave };
  if (saveAny.some((pattern) => pattern.test(words))) return { ids: ["save_amount", "start_saving"] };
  const less = cut.find(({ pattern }) => pattern.test(words));
  return less ? { ids: ["cut_category"], category: less.category } : null;
}
