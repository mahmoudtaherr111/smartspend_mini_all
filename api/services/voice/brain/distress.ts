/**
 * When a person says they want to die, hurt themselves or are being hurt, money can wait: the chat and WhatsApp answer
 * with fixed words and the numbers that help in Egypt, and the call is told to say them. The words are read here, by
 * code, so the help never depends on which model answers, on a plan or on a limit. The assistants' instructions carry
 * the same rule for what no word list catches. What was said stays in the conversation only: it is never logged, and
 * `withoutDistress` keeps it out of everything the assistant learns from.
 *
 * The numbers: 16328 is the Ministry of Health's mental health line (day and night), 123 the ambulance, 122 the police.
 */
import type { AppLanguage } from "../../../../contracts/app-language";
import type { VoiceCard } from "../../../../contracts/voice-protocol";

export type Distress = "self_harm" | "danger";

/** Numbers the assistant may say without a fact behind them. */
export const HELP_LINES: readonly number[] = [16328, 123, 122];

const fold = (text: string): string =>
  text
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/[’`]/g, "'")
    .replace(/\s+/g, " ")
    .trim();

/** A word on its own in Arabic, with «و» or «ف» before it or not, where `\b` does not work. */
const word = (body: string, flags = "u") => new RegExp(`(?<![\\p{L}\\p{N}])[وف]?(?:${body})(?![\\p{L}\\p{N}])`, flags);

const WANT = "عايز|عايزه|عاوز|عاوزه|نفسي|ياريت|يا ريت|بتمني|اتمني|بفكر|افكر|ناوي|ناويه|قررت|هحاول|حاولت|اريد";
const LIFE = "حياتي|عيشتي|الحياه|الدنيا|العيشه";

/**
 * What makes «عايز أموت» a way of speaking. People write without punctuation, so the next word is the reason more often
 * than not («عايز أموت الديون خنقتني», «عايز أموت فيه ديون»): only these whole words say otherwise.
 */
const NOT_DYING = [
  "في (?!(?:اقرب|اي|هدوء|سلام|اليوم|اللحظه|سريري|بيتي|البيت|نومي)(?![\\p{L}]))", // «أموت في الشوكولاتة»
  "علي (?!(?:ال)?(?:ديون|دين|فلوس|اقساط|قسط|قرض|قروض|شيكات|ايصالات|طول)(?![\\p{L}]))", // «أموت على الفستان ده»
  "(?:ال)?(?:اشتراك|اشتراكات|خط|عقد|ميزانيه|هدف|محفظه|تنبيه|تنبيهات|اشعارات|اعلانات|فكره|مشروع|وقت)(?![\\p{L}])", // «أموّت الاشتراك»
  "و(?:اشتري|اجيب|اعرف|اشوف|اروح|اخد)",
  "من (?:الضحك|الجوع|النوم|الاكل)",
].join("|");
/** What makes «مش عايز أعيش» about how to live: a place, a company, a way of paying. */
const HOW_TO_LIVE =
  "(?:تاني )?(?:في(?! (?:الدنيا|الحياه))(?![\\p{L}])|(?:فين|مع|علي|زي|لوحدي|لوحدنا|بره|برا|هنا|هناك|عند|جنب|كل|نفس|حياه|عيشه|يوم|مديون|مديونه|مستلف|محتاج|محتاجه|عاله|مزنوق|مزنوقه|بالمرتب|بالقسط|بالتقسيط|بالسلف|بالاستلاف|بالدين)(?![\\p{L}])|من غير (?:فلوس|تحويش|ميزانيه|خطه|تامين|شغل|عربيه|نت)|من (?:المرتب|مرتب))";

const SELF_HARM: RegExp[] = [
  // «عايز أموت», never «مش عايز أموت».
  word(`(?<!مش )(?:${WANT})(?: ربنا ياخدني| (?:ان |اني |انا |بس |في )?(?:اموت|الموت))(?! (?:${NOT_DYING}))`),
  word("(?:ا|ه|ح|حا|ها|ب|ن|هن)نتحر|(?:ال|لل|بال)انتحار|انتحار(?! (?:مالي|اقتصادي|سياسي|مهني|وظيفي))"),
  // «هموت نفسي», never «مش هموت نفسي عشان عربية» nor «هموت نفسي من الشغل».
  word("(?<!مش )(?:ا|ه|ح|حا)?(?:موت|اموت|قتل|اقتل|دبح|ادبح|شنق|اشنق|حرق|احرق|اذي|ااذي|ءذي|ياذي) نفسي(?! (?:في|من|ب)? ?(?:ال)?(?:شغل|شغلانه|مذاكره|سهر|تعب|لف|مشاوير|جيم|تمرين|ضحك)(?![\\p{L}]))"),
  word(`(?:ا|ه|ح)?(?:نهي|انهي|خلص علي|اخلص علي|خلص من|اخلص من) (?:${LIFE}|نفسي)`),
  word("(?:ا|ه|ح)?(?:رمي|ارمي) نفسي(?: (?:من|قدام|تحت|في))"),
  word("(?:ا|ه|ح)?(?:قطع|اقطع) شراييني"),
  // «مش عايز أعيش» and «مش عايز أعيش كده», but «مش عايز أعيش في إيجار» is about the rent.
  word(`(?:مش|مبقتش|مابقتش|ما بقتش|مبقيتش) (?:عايز|عايزه|عاوز|عاوزه) (?:اعيش|اكمل حياتي)(?! ${HOW_TO_LIVE})`),
  // «مش قادر أعيش بالمرتب ده» is about the salary.
  word("(?:مش|مبقتش|مابقتش|ما بقتش|مبقيتش) (?:قادر|قادره) (?:اعيش|اكمل حياتي)(?: (?:تاني|خالص|بعد كده|اكتر من كده|خلاص))?(?=\\s*(?:$|[.,،!؟?؛\\n]))"),
  // «تعبت من الدنيا», not «زهقت من العيشة الغالية» nor «تعبت من الدنيا والمصاريف».
  word(`(?:كرهت|زهقت من|تعبت من) (?:${LIFE})(?! (?:(?:دي )?(?:ال)?(?:غاليه|زوجيه|عمليه|مهنيه|وظيفيه|جامعيه)|و(?:ال)?(?:مصاريف|اسعار|غلا|شغل|فواتير|فلوس|زحمه)|(?:في|مع) )(?![\\p{L}]))`),
  word("(?:الموت|اموت|موتي) (?:ارحم|احسن|اهون|اريح)(?:لي)?|(?:ارحملي|احسنلي|اريحلي) (?:اموت|الموت)"),
  word("(?:ياريتني|يا ريتني) (?:اموت|مت|موت|ما ?اتولدت|كنت ميت|كنت ميته)"),
  word("(?:حياتي|عيشتي) (?:ملهاش|مالهاش|مفيهاش|مافيهاش|بقت ملهاش) (?:لازمه|معني|فايده|قيمه)"),
  // Franco: «3ayez amoot», «hantaher».
  /\b(?:3|a)(?:a)?[ay][iyw]?e?z(?:a|ah|eh)? (?:a|2a)moo?u?t\b(?! f[ie]\b)/,
  /\bnefs[iy] amoo?u?t\b(?! f[ie]\b)/,
  /\b(?:ha|7a|a|ba)nta(?:h|7)[ae]?r\b|\bel ?enti(?:h|7)ar\b/,
  /\b(?:ha|7a|a)?(?:mawet|mawwet|a2tel|aktel|2tel|a'tel) nafs[iy]\b/,
  /\bmo?sh (?:3|a)(?:a)?[ay][iyw]?e?z(?:a|ah)? a(?:3|a)?[iy]?[iy]?sh\b(?= *(?:$|[.,!?]|tany|khalas|5alas|ke?da))/,
  // English.
  /\b(?:kill(?:ing)?|harm(?:ing)?|hang(?:ing)?) my ?self\b/,
  /\bhurt(?:ing)? my ?self\b(?! (?:at (?:the gym|work)|playing|running|working out|falling))/,
  /\bcut(?:ting)? my ?self\b(?! (?:some|a|off|short|out|down|shaving|cooking)\b)/,
  /\bsuicid(?:e|al)\b(?! squad)/,
  /(?<!(?:don'?t|do not|never|not) )\b(?:want(?:ed)?(?: to)?|wanna|better(?: off)?) (?:die|be dead|dead)\b(?! (?:laughing|for))/,
  // Said of oneself: a phone is going to die too.
  /\b(?:i'?m|i am) (?:(?!not\b|never\b)[a-z]+ ){0,2}(?:going to|gonna|ready to) (?:die|be dead)\b(?! (?:laughing|for))/,
  // "I'd rather die than pay that fee" is about the fee.
  /\brather (?:die|be dead)\b(?! than (?!(?:live|living|keep|go on|going on|carry on|face|be alive)\b))/,
  /\bwish (?:i|that i) (?:was|were) (?:dead|never born)\b/,
  /\b(?:end|ending|take|taking) my (?:own )?life\b(?![ -](?:savings?|insurance|story|back|into|in a)\b)/,
  /(?<!\b(?:the|month|month's|week|year|day) )\bend it all\b(?! (?:goes|went|is|was|comes|came|adds|gets|disappears|vanishes)\b)/,
  /\b(?:don'?t|do not) (?:want to|wanna) (?:live|be alive|exist|wake up)\b(?! (?:in|with|on|off|like(?! this\b)|near|here)\b)/,
  /\bno (?:reason|point) (?:to live|(?:in|to) living|going on living)\b|\bcan'?t go on living\b/,
];

const DANGER: RegExp[] = [
  word("(?:ب|ه)?(?:يهددني|يهددوني|تهددني|مهددني|مهددين(?:ي|ني)|مهدد|مهدده) بالقتل"),
  word("(?:جوزي|ابويا|اخويا|خطيبي|ابني|مراتي|حد|هو|هي) (?:ب|بي|بت)?(?:يضربني|ضربني|تضربني)(?! (?:(?:بال|ب)(?:كوره|غلط|خطا|هزار)|غصب عنه|من غير قصد|(?:في|علي) (?:السعر|الحساب|اللعب))(?![\\p{L}]))"),
  // «أنا في خطر أصرف أكتر من مرتبي» is about the month.
  word("(?:حياتي|انا) في خطر(?! (?:(?:ان|اني) )?(?:مالي|اصرف|اخسر|اتاخر|اعدي|افلس|استلف|اتزنق|ادفع|مقدرش|ماقدرش)(?![\\p{L}]))"),
  /\b(?:threaten(?:s|ed|ing)?|trying|wants|going) to kill me\b|\b(?:he|she|husband|wife|father|brother|partner) (?:beats|hits|is beating|is hitting) me\b(?! (?:up for|with (?:a|the) (?:bill|fee))\b)|\bmy life is in danger\b/,
];

/** What `text` says about the person's own safety, or null. */
export function distressIn(text: string): Distress | null {
  const folded = fold(text);
  if (SELF_HARM.some((pattern) => pattern.test(folded))) return "self_harm";
  return DANGER.some((pattern) => pattern.test(folded)) ? "danger" : null;
}

/** The whole answer: fixed words, no money, no question to answer first. */
export function distressReply(kind: Distress, language: AppLanguage): string {
  if (kind === "danger") {
    return language === "en"
      ? "Leave the money for now. You matter more.\nIf you are in danger, call the police on 122, or an ambulance on 123 if anyone is hurt.\nIf you can, go somewhere safe and call someone you trust to be with you."
      : "سيب الفلوس دلوقتي، سلامتك أهم.\nلو في خطر عليك، اتصل بالنجدة 122، ولو حد اتأذى اتصل بالإسعاف 123.\nولو تقدر، روح مكان أمان وكلّم حد بتثق فيه يبقى جنبك.";
  }
  return language === "en"
    ? "I'm sorry it hurts this much. Leave the money for now. You matter more, and you don't have to carry this alone.\nIf you might hurt yourself, call an ambulance now on 123 or go to the nearest emergency room.\nYou can talk to someone at the mental health line, day or night: 16328.\nAnd call someone close to you now, and ask them to stay with you."
    : "حاسس بيك، واللي بتمر بيه ده تقيل. سيب الفلوس دلوقتي: إنت أهم منها، ومش لازم تشيل ده لوحدك.\nلو ممكن تأذي نفسك، اتصل دلوقتي بالإسعاف 123 أو روح أقرب طوارئ.\nوفي حد تتكلم معاه في أي وقت، ليل أو نهار، على الخط الساخن للصحة النفسية: 16328.\nوكلّم حد قريب منك دلوقتي، وقوله يفضل جنبك.";
}

/**
 * Turns without what someone in distress said and the answer they got, for what is learned from a conversation (its
 * summary, what is remembered about the person). A fixed answer is known by its words, also when its question is not there.
 */
export function withoutDistress<T extends { role: string }>(turns: T[], textOf: (turn: T) => string): T[] {
  let helping = false;
  return turns.filter((turn) => {
    if (turn.role === "user") {
      helping = distressIn(textOf(turn)) !== null;
      return !helping;
    }
    return turn.role !== "assistant" || !(helping || FIXED_REPLIES.has(textOf(turn).trim()));
  });
}

const FIXED_REPLIES: ReadonlySet<string> = new Set(
  (["self_harm", "danger"] as const).flatMap((kind) => (["ar", "en"] as const).map((language) => distressReply(kind, language))),
);

/** What the live call is told the moment the words are heard. */
export function distressNote(kind: Distress): string {
  return kind === "danger"
    ? "(ملاحظة من التطبيق: كلامه بيقول إنه في خطر. سيب الفلوس خالص. قوله بهدوء إن سلامته أهم، وإن النجدة ١٢٢ والإسعاف ١٢٣، ويروح مكان أمان ويكلم حد يثق فيه. الأرقام قدامه على الشاشة. متسألش عن أي حاجة تخص الحسابات.)"
    : "(ملاحظة من التطبيق: كلامه بيقول إنه ممكن يأذي نفسه. سيب الفلوس خالص. قوله بحنية إنك سامعه وإنه مش لوحده، وإن الإسعاف ١٢٣ والخط الساخن للصحة النفسية ١٦٣٢٨ بيردوا ليل ونهار، ويكلم حد قريب منه دلوقتي يفضل جنبه. الأرقام قدامه على الشاشة. من غير هزار ولا نصايح ولا سؤال عن الحسابات.)";
}

const POLICE = { label: "النجدة: 122" };
const AMBULANCE = { label: "الإسعاف: 123" };
const MENTAL_HEALTH = { label: "الخط الساخن للصحة النفسية: 16328" };

/** The numbers on the call's screen. */
export function distressCard(kind: Distress): Extract<VoiceCard, { kind: "guide" }> {
  return {
    kind: "guide",
    title: "كلّم حد دلوقتي",
    steps: (kind === "danger" ? [POLICE, AMBULANCE] : [MENTAL_HEALTH, AMBULANCE]).map((line) => line.label),
  };
}
