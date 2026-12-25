/**
 * Removes what identifies a person from a text before it leaves the server for a model: a bank or wallet message
 * (`api/lib/capture/ai-reader.ts`) and the expense lines a report prompt quotes (`api/ai-router.ts`). Egypt's data
 * protection law (151/2020) treats financial data as sensitive, so these never reach a model abroad: card and account
 * digits, IBANs, Egyptian phone numbers, reference numbers, e-mail addresses, one-time codes, and the names of the
 * people money went to or came from. Amounts, balances, fees, dates and merchants stay, because the model reads them.
 *
 * Each removal leaves a marker the model can still reason about (`[REDACTED_CARD]` says a card was named). The last
 * four digits of a card or account stay on the server (`redactWithFindings`), so the caller can fill them in after
 * the model answers without the model ever seeing them.
 *
 * Arabic letters are not word characters to JavaScript, so `\b` is useless here; boundaries are lookarounds on letters
 * and digits, and digits are matched in ASCII, Arabic-Indic and Persian forms.
 */

const D = "[0-9\\u0660-\\u0669\\u06F0-\\u06F9]";
const NO_DIGIT_BEFORE = `(?<!${D})`;
const NO_DIGIT_AFTER = `(?!${D})`;
/** Not inside another word or number. */
const START = "(?<![\\p{L}\\p{N}])";
/** A currency right after a number makes it an amount, which stays. */
const CURRENCY = "(?:EGP|LE|L\\.E\\.?|USD|EUR|GBP|SAR|AED|KWD|جنيه|جنية|جنيها|ج\\.م|جم|دولار|يورو|ريال|درهم|\\$)";
/** A number written with a decimal or thousands separator is an amount, not an identifier. */
const NOT_AN_AMOUNT = `(?![.,\\u066B\\u066C]${D})(?!\\s*${CURRENCY})`;

export interface RedactionFindings {
  /** Last four digits (ASCII) of each card or account the text named, in order of appearance, without repeats. */
  cardLast4: string[];
  /** The bounded name reader encountered more words than it could safely mask. */
  incompleteName?: true;
}

export type RedactionTokenKind = "PERSON" | "PHONE" | "CARD" | "ACCOUNT" | "REF" | "IBAN" | "EMAIL" | "OTP";
type MarkerWriter = (kind: RedactionTokenKind, value: string, explicitHolder?: boolean) => string;
const legacyMarker: MarkerWriter = (kind) => `[REDACTED_${kind === "PERSON" ? "NAME" : kind}]`;

export interface RedactedText {
  text: string;
  findings: RedactionFindings;
}

export function asciiDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

/** Replaces the captured group, which every pattern here ends with, and keeps the words before it. */
function maskTail(match: string, group: string, marker: string): string {
  const at = match.lastIndexOf(group);
  return at < 0 ? match : match.slice(0, at) + marker + match.slice(at + group.length);
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** An IBAN: country, check digits, a bank code, then digits in groups of four (Egypt's is EG and 27 digits). */
const IBAN = new RegExp(
  `(?<![A-Za-z0-9])[A-Z]{2}${D}{2} ?[A-Z0-9]{4}(?: ?${D}{4}){1,6}(?: ?${D}{1,4})?(?![A-Za-z0-9])`,
  "gu",
);

/** An Egyptian mobile number, with or without the country code, with spaces or dashes between digits. */
const PHONE_PREFIX = "(?:(?:\\+|[0٠۰]{2})\\s?[2٢۲][0٠۰][\\s-]?|[0٠۰])[1١۱][0٠۰1١۱2٢۲5٥۵]";
const PHONE = new RegExp(
  `${NO_DIGIT_BEFORE}${PHONE_PREFIX}(?:[\\s-]?${D}){8}${NO_DIGIT_AFTER}`,
  "gu",
);
/** The same number partly masked by the sender, e.g. 010****5678. */
const MASKED_PHONE = new RegExp(
  `${NO_DIGIT_BEFORE}${PHONE_PREFIX}${D}?[*xX•]{3,}${D}{2,4}${NO_DIGIT_AFTER}`,
  "gu",
);

/** Twelve or more digits in groups of four (a card or an account), read before phones so a group is not one. */
const GROUPED_NUMBER = new RegExp(`${NO_DIGIT_BEFORE}${D}{4}(?:[ -]${D}{4}){2,3}(?:[ -]${D}{1,4})?${NO_DIGIT_AFTER}`, "gu");
/** Twelve or more digits together: a card, an account or a national id. */
const LONG_NUMBER = new RegExp(`${NO_DIGIT_BEFORE}${D}{12,}${NO_DIGIT_AFTER}`, "gu");

/** A card or account masked by the bank except its last four digits: **1234, ****1234, XXXX-1234. */
const MASKED_CARD = new RegExp(`(?:[*•]{2,}|[xX]{4,})[\\s-]?(${D}{3,4})${NO_DIGIT_AFTER}`, "gu");

/** "ending with 1234", "ends in 1234", "last 4 digits 1234". */
const ENDING_EN = new RegExp(
  `${START}(?:(?:ending|ends|ended)(?:\\s+(?:with|in|by))?|last\\s+(?:4|four)\\s+digits?(?:\\s+(?:of|are|is))?)\\s*(?:no\\.?|number|#)?\\s*[:#-]?\\s*(${D}{3,4})${NO_DIGIT_AFTER}`,
  "giu",
);
/** "المنتهية ب 1234", "المنتهي برقم ١٢٣٤", "آخر 4 أرقام 1234". */
const ENDING_AR = new RegExp(
  `(?:(?:ال)?(?:منتهي[ةه]?|تنتهي|ينتهي)\\s*(?:بـ?|برقم|بالرقم|بالأرقام|بالارقام|بأرقام|بارقام)?|[آا]خر\\s+(?:${D}|أربع[ةه]?|اربع[ةه]?)\\s+(?:أرقام|ارقام))\\s*[:#-]?\\s*(${D}{3,4})${NO_DIGIT_AFTER}`,
  "gu",
);
/** The letters Arabic writes attached to a word: و، ف، ب، ل، لل ("بالبطاقة" is ب + البطاقة). */
const AR_PREFIX = "(?:[وفبل]|لل)?";
/** "card 1234", "Visa x1234", "بطاقة رقم 1234", "كارت ١٢٣٤", unless the four digits are an amount. */
const CARD_WORD = new RegExp(
  `${START}(?:(?:credit\\s+|debit\\s+|prepaid\\s+)?card|visa|mastercard|meeza|${AR_PREFIX}(?:بطاق[ةه]|بطاقتك|البطاق[ةه]|كارت|الكارت|كارتك|فيزا|ميزة))\\s*(?:no\\.?|number|رقم|برقم|#)?\\s*[:#-]?\\s*[*xX•]?(${D}{3,4})${NO_DIGIT_AFTER}${NOT_AN_AMOUNT}`,
  "giu",
);
/** "account no. 123456", "حساب رقم 1234", "محفظة رقم 5678". */
const ACCOUNT_WORD = new RegExp(
  `${START}(?:account|acct|a\\/c|wallet|${AR_PREFIX}(?:حساب|حسابك|الحساب|محفظ[ةه]|محفظتك|المحفظ[ةه]))\\s*(?:no\\.?|number|رقم|برقم|#)\\s*[:#-]?\\s*(${D}{3,11})${NO_DIGIT_AFTER}${NOT_AN_AMOUNT}`,
  "giu",
);

/** A reference token holds at least one digit, and is taken whole (never the first digits of an amount). */
const TOKEN_CHAR = "[A-Za-z0-9\\u0660-\\u0669\\u06F0-\\u06F9-]";
const TOKEN = `((?=${TOKEN_CHAR}*${D})${TOKEN_CHAR}{4,})(?!${TOKEN_CHAR})${NOT_AN_AMOUNT}`;
const REFERENCE_LABEL_EN =
  "(?:(?:ref(?:erence)?|rrn|txn|trx|utr|stan)\\.?\\s*(?:id|no\\.?|number|code|#)?|(?:transaction|trans|auth(?:ori[sz]ation)?|approval|receipt|confirmation|trace|order|operation)\\s*(?:id|no\\.?|number|code|ref(?:erence)?|#))";
const REFERENCE_LABEL_AR =
  "(?:(?:ال)?رقم\\s*(?:ال)?مرجع(?:ي|ى)?|(?:ال)?مرجع(?:ي|ى)?|رقم\\s*(?:ال)?(?:عملي[ةه]|معامل[ةه]|حرك[ةه]|إيصال|ايصال|تحويل[ةه]?|طلب)|كود\\s*(?:ال)?(?:عملي[ةه]|تحويل))";
const REFERENCE_EN = new RegExp(`${START}${REFERENCE_LABEL_EN}\\s*[:#.]?\\s*${TOKEN}`, "giu");
const REFERENCE_AR = new RegExp(`${START}${REFERENCE_LABEL_AR}\\s*[:#.]?\\s*${TOKEN}`, "gu");
/** The same labels, or the bare word for a transaction, right before a number too long to be an amount. */
const REFERENCE_LABEL_BEFORE = new RegExp(
  `${START}(?:${REFERENCE_LABEL_EN}|${REFERENCE_LABEL_AR}|transaction|(?:ال)?(?:عملي[ةه]|معامل[ةه]))(?:\\s+(?:is|هو|هي))?\\s*[:#.]?\\s*$`,
  "iu",
);

/** Whether the words right before a long number name it as an operation's reference, not a card or an account. */
export function endsWithReferenceLabel(before: string): boolean {
  return REFERENCE_LABEL_BEFORE.test(before);
}

/** Ten or more digits (spaces or dashes between them) that no pattern above named. */
const LEFTOVER_IDENTIFIER = new RegExp(`${NO_DIGIT_BEFORE}${D}(?:[\\s-]?${D}){9,}${NO_DIGIT_AFTER}`, "gu");

/** A one-time code: four to six digits soon after a code keyword. */
const OTP = new RegExp(
  `${START}(?:رمز|كود|التحقق|برقم|otp|code|verification|passcode|pin)[^0-9\\u0660-\\u0669\\u06F0-\\u06F9]{0,30}?${NO_DIGIT_BEFORE}(${D}{4,6})${NO_DIGIT_AFTER}`,
  "giu",
);

// ── Dates and one-time codes in a bank message ──

const MONTH =
  "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|يناير|فبراير|مارس|[اأ]بريل|مايو|يونيو|يوليو|[اأ]غسطس|سبتمبر|[اأ]كتوبر|نوفمبر|ديسمبر";
/** A calendar date, with the clock time after it when there is one: "22-12-2026 14:05", "2026/12/22", "22 Dec 2026". */
const DATE = `(?<!${D}|${D}[-/.])(?:(?:0?[1-9]|[12]\\d|3[01])[-/.](?:0?[1-9]|1[0-2])[-/.](?:20)?\\d{2}|20\\d{2}[-/.](?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\\d|3[01])|(?:0?[1-9]|[12]\\d|3[01])[\\s-]?(?:${MONTH})[\\s,-]*(?:20)?\\d{2})(?:(?:\\s*[T,،-]\\s*|\\s+)\\d{1,2}:\\d{2}(?::\\d{2})?)?${NO_DIGIT_AFTER}(?!-${D})`;
const DATE_TIME = new RegExp(`${DATE}|(?<!${D})\\d{1,2}:\\d{2}(?::\\d{2})?${NO_DIGIT_AFTER}`, "giu");
const WHOLE_DATE = new RegExp(`^(?:${DATE})$`, "iu");
const CURRENCY_AND_NUMBER = new RegExp(`^${CURRENCY}${D}+$`, "iu");

/** The text with its dates and times blanked out at the same length, digits in ASCII: what is left is not a date. */
export function withoutDates(text: string): string {
  return asciiDigits(text).replace(DATE_TIME, (match) => " ".repeat(match.length));
}

/** A calendar date as a message writes it, the day before the month unless the year comes first. */
export interface WrittenDate {
  year: number;
  month: number;
  day: number;
  /** "HH:MM" written beside it, by a 24-hour clock. */
  time: string | null;
  /** Written in digits, day and month each 12 or less: another country's bank may mean the month first. */
  monthMayComeFirst: boolean;
}

const MONTH_NAMES: string[][] = [["jan", "يناير"], ["feb", "فبراير"], ["mar", "مارس"], ["apr", "ابريل"], ["may", "مايو"], ["jun", "يونيو"], ["jul", "يوليو"],
  ["aug", "اغسطس"], ["sep", "سبتمبر"], ["oct", "اكتوبر"], ["nov", "نوفمبر"], ["dec", "ديسمبر"]];
const monthNamed = (word: string) => MONTH_NAMES.findIndex((names) => names.some((name) => word.toLowerCase().replace(/أ/gu, "ا").startsWith(name))) + 1;

/** The dates a message writes, each with the clock time right after it. */
export function datesIn(text: string): WrittenDate[] {
  const plain = asciiDigits(text);
  return [...plain.matchAll(new RegExp(DATE, "giu"))].flatMap((match) => {
    const numbers = /^(\d{1,4})[-/.](\d{1,2})[-/.](\d{1,4})/u.exec(match[0]);
    const named = /^(\d{1,2})[\s-]?(\p{L}+)[\s,-]*(\d{2,4})/u.exec(match[0]);
    if (!numbers && !named) return [];
    const yearFirst = numbers?.[1].length === 4;
    const [year, month, day] = numbers ? (yearFirst ? [numbers[1], numbers[2], numbers[3]] : [numbers[3], numbers[2], numbers[1]]).map(Number)
      : [Number(named![3]), monthNamed(named![2]), Number(named![1])];
    const clock = /(\d{1,2}):(\d{2})(?::\d{2})?$/u.exec(match[0]);
    const half = clock ? /^\s*(?:(am|ص(?!\p{L}))|(pm|م(?!\p{L})))/iu.exec(plain.slice(match.index + match[0].length)) : null;
    const hour = clock ? (half ? (Number(clock[1]) % 12) + (half[2] ? 12 : 0) : Number(clock[1])) : 0;
    return [{
      year: year < 100 ? 2000 + year : year, month, day,
      time: clock && hour < 24 && Number(clock[2]) < 60 ? `${String(hour).padStart(2, "0")}:${clock[2]}` : null,
      monthMayComeFirst: !!numbers && !yearFirst && day <= 12,
    }];
  });
}

/** Whether a message writes a clock time ("14:05", "2:05 PM"). */
export function statesClockTime(text: string): boolean {
  return /(?<!\d)\d{1,2}:\d{2}(?!\d)/u.test(asciiDigits(text));
}

/** Runs a mask on what lies between the dates, so a date and its hour never read as a number that identifies someone. */
function maskBetweenDates(text: string, pattern: RegExp, mask: (match: string) => string): string {
  let out = "";
  let at = 0;
  for (const date of asciiDigits(text).matchAll(DATE_TIME)) {
    out += text.slice(at, date.index).replace(pattern, mask) + text.slice(date.index, date.index + date[0].length);
    at = date.index + date[0].length;
  }
  return out + text.slice(at).replace(pattern, mask);
}

/** Words that only ever name a one-time code. */
const CODE_NAME =
  "(?:otp|one[\\s-]?time\\s+(?:password|passcode|pass\\s?word|pin|code)|passcode|(?:verification|security|activation|authentication|access|login)\\s+(?:code|pin|number)|(?:ال)?(?:كود|رمز)\\s+(?:ال)?(?:تحقق|تفعيل|تأكيد|تاكيد|أمان|امان|دخول|مؤقت|سري)|(?:(?:ال)?رقم|رقمك)\\s+(?:ال)?(?:تحقق|تفعيل|أمان|امان|دخول|مرور|متغير|مؤقت)|كلمة\\s+(?:السر|المرور)\\s+(?:المؤقتة|لمرة\\s+واحدة|المتغيرة)|(?:(?:ال)?رقم|رقمك)\\s+(?:ال)?سري\\s+(?:(?:ال)?مؤقت|(?:ال)?متغير|لمرة\\s+واحدة))";
/** Words that name a code, a card's secret or a shop's number: alone they prove nothing. */
const CODE_WORD = "(?:code|pin|password|confirmation\\s+number|(?:ال)?(?:كود|رمز)|كلمة\\s+(?:السر|المرور)|الرقم\\s+السري|رقم\\s+(?:ال)?ت[أا]كيد)";
const LONE = "(?<![\\d.,*#])\\d{4,8}(?!\\d|[.,]\\d)";
const IS = "(?:is|are|هو|هي|:|=)";
const NAMED_CODE = [
  // "OTP 482913", "verification code: 482913", "رمز التحقق هو 7745"
  `${START}${CODE_NAME}(?:\\s+(?:code|number|الخاص\\s+بك|بتاعك))?\\s*(?:${IS}|#|-|رقم)?\\s*${LONE}`,
  // "password for the purchase of EGP 799.00 at JUMIA is 482913", in one sentence
  `${START}${CODE_NAME}(?:(?![.!?؟]\\s|\\n)[^]){0,160}?${IS}\\s*${LONE}`,
  // "482913 is your code", "482913 هو رمز التحقق", "482913 as your OTP"
  `${LONE}\\s+(?:is|as|هو|هي)\\s+(?:(?:your|the|a)\\s+)?(?:[\\p{L}-]+\\s+){0,3}?(?:${CODE_NAME}|${CODE_WORD})`,
  `${LONE}\\s+(?:your\\s+)?${CODE_NAME}`,
  // "Code 482913 sent for EGP 500 payment"
  `(?:^|[.!?؟:\\n])\\s*(?:your\\s+)?(?:${CODE_NAME}|${CODE_WORD})\\s+${LONE}\\s+(?:(?:has\\s+been|was|is)\\s+)?sent(?!\\p{L})`,
  // "use 482913 to confirm"
  `${START}(?:use|enter|استخدم|استعمل|[اأ]دخل)\\s+(?:(?:the\\s+)?${CODE_WORD}\\s+)?${LONE}`,
].map((pattern) => new RegExp(pattern, "iu"));
const TO_APPROVE = "(?:to\\s+(?:authori[sz]e|confirm|approve|complete|verify)|(?:ل|من\\s+[أا]جل\\s+)(?:ت[أا]كيد|[إا]تمام|اعتماد|تفعيل))(?!\\p{L})";
/** Only a code runs out in minutes. */
const RUNS_OUT = "(?:(?:valid\\s+(?:for|only)|expires?\\s+in)\\s+\\d{1,2}\\s*(?:min|sec)|صالح[ةه]?\\s+(?:لمد[ةه]\\s+)?\\d{1,2}\\s*(?:دقيق|دقائق|ثاني|ثواني))";
/** What the person is to do with the number, while no money has moved: "482913 to authorize …", "approve … by entering 482913", «اكتب 482913». */
const APPROVES_WITH_NUMBER = new RegExp(
  `${LONE}\\s+${TO_APPROVE}|${START}(?:confirm|authori[sz]e|approve|complete|verify)(?!\\p{L})[^.!?؟\\n]{0,120}?\\s(?:with|using|(?:by\\s+)?(?:entering|typing))\\s+(?:(?:the\\s+)?${CODE_WORD}\\s+)?${LONE}`
  + `|${START}(?:[اأ]كتب|ب[إا]دخال|بكتاب[ةه])\\s+(?:${CODE_WORD}\\s+)?${LONE}`,
  "iu",
);
/** A code already hidden as an operation's number: "كود العملية [REF_1] صالح لمدة 5 دقائق", "code [REF_1] to complete". */
const HIDDEN_CODE = new RegExp(`${START}(?:${CODE_WORD})(?!\\p{L})[^.!?؟\\n]{0,30}?\\[REF_\\d+\\][^.!?؟\\n]*?(?:${RUNS_OUT}|${TO_APPROVE})`, "iu");
/** A message about a code, or one that warns to keep it: with a lone number and no money moved, the number is the code. */
const ABOUT_A_CODE = new RegExp(
  `${START}(?:${CODE_NAME}|${CODE_WORD}|رقمك\\s+السري)(?!\\p{L})|${START}(?:one[\\s-]?time|(?:do\\s+not|don'?t|never)\\s+share|لا\\s+تشارك|ما?تشارك)|${START}${RUNS_OUT}`,
  "iu",
);
/** Money that has moved, in the words every bank uses for it: "تم خصم", "تم الخصم", "حوالة واردة", "debited", "was successful". */
const MONEY_MOVED = new RegExp(
  `${START}(?:تم|تمت|اتم)\\s+(?:(?:عملي[ةه]|تنفيذ|إجراء|اجراء|بنجاح|ت[أا]كيد)\\s+){0,2}(?:ال)?(?:خصم|سحب|دفع|سداد|شراء|تحويل|استلام|استقبال|[إا]يداع|[إا]ضاف[ةه]|شحن|رد|استرداد|[إا]رسال\\s+(?:مبلغ|حوال[ةه]))|${START}(?:ال)?(?:حوال[ةه]|تحويل)\\s+(?:ال)?(?:وارد|صادر)[ةه]?(?!\\p{L})|${START}(?:خصمنا|اتخصم|اتحول|وصلك|استلمت|حولت|دفعت|سحبت)(?!\\p{L})`
  + `|(?<!(?:to|will|would|not)\\s+(?:be\\s+)?)${START}(?:debited|credited|spent|paid|received|withdrawn|deposited|transferred|charged|refunded|sent|approved|confirmed|successful(?:ly)?|completed)(?!\\p{L})`,
  "iu",
);
const HAS_AMOUNT = new RegExp(`${CURRENCY}\\s*[:.]?\\s*\\d|\\d\\s*${CURRENCY}|\\d[.,]\\d`, "iu");
/** A sentence that opens with a movement's name states it ("سحب نقدي 2000", "Purchase EGP 500 at"); a request, or the same word inside a sentence, may be about a payment not made yet. */
const STATED_MOVEMENT = new RegExp(
  `(?:^|[.!?؟\\n]|^[\\p{L} ]{1,25}[:-])\\s*(?:(?:(?:debit|credit|prepaid|card|cash|atm|pos|online|your|a|new)\\s+){0,3}(?:withdrawal|purchase|payment|deposit|transfer|debit|credit|refund|salary|transaction|trx|txn)(?!\\p{L})(?!\\s+(?:request|attempt|confirmation|authori[sz]ation|verification|pending|code|otp|pin))`
  + `|(?:عملي[ةه]\\s+)?(?:ال)?(?:سحب|خصم|شراء|دفع|سداد|تحويل|حوال[ةه]|[إا]يداع|[إا]ضاف[ةه]|استرداد|راتب|مرتب)(?!\\p{L}))`,
  "iu",
);
const NOT_SHARED = "(?:(?:do\\s+not|don'?t|never)\\s+share|(?:لا\\s+|ما?)تشارك(?:ش|وا)?|متشاركوش)";
/** The warning is about this very number: "do not share it", "لا تشاركه", "لا تشارك الرقم مع أحد", "don't share 482913". */
const KEEP_THIS_NUMBER = new RegExp(
  `${START}(?:(?:(?:do\\s+not|don'?t|never)\\s+share)\\s+(?:it|this|the\\s+(?:code|number))(?!\\p{L})|(?:لا\\s+|ما?)تشارك(?:ه|ها|هوش|هاش)(?!\\p{L})`
  + `|${NOT_SHARED}\\s+(?:هذا\\s+)?(?:ال)?(?:كود|رمز|رقم)(?!\\p{L})(?!\\s+(?:ال)?(?:سري|بطاق|حساب|تحقق|تفعيل|أمان|امان))|${NOT_SHARED}\\s+(?:(?:${CODE_NAME}|${CODE_WORD})\\s+)?${LONE})`,
  "iu",
);
/** A code word and a number in one sentence, or a message that opens with the number. */
const CODE_BESIDE_NUMBER = new RegExp(
  `${START}(?:${CODE_NAME}|${CODE_WORD})(?!\\p{L})[^.!?؟\\n]*?${LONE}|${LONE}[^.!?؟\\n]*?${START}(?:${CODE_NAME}|${CODE_WORD})(?!\\p{L})|^\\s*${LONE}`,
  "iu",
);
/** The number a receipt ends with, after it stated the payment: «شراء بمبلغ 500 جنيه من نون. رقم التأكيد 482913». */
const CONFIRMATION_NUMBER = new RegExp(`${START}رقم\\s+(?:ال)?ت[أا]كيد\\s*(?:العملي[ةه]\\s*)?${IS}?\\s*${LONE}`, "giu");
/** Numbers with a name of their own: money, a balance, a hotline, a shop's or a bill's number. */
const OTHERWISE_NAMED = [
  // A currency that closes one amount ("500 جنيه 482913") does not name the number after it.
  new RegExp(`(?<!\\d\\s*)${CURRENCY}\\s*[:.]?\\s*${LONE}|${LONE}\\s*${CURRENCY}`, "giu"),
  new RegExp(`(?:balance|limit|رصيد\\p{L}*|المتاح|الحد)\\s*(?:الحالي|المتاح)?\\s*${IS}?\\s*${LONE}`, "giu"),
  new RegExp(`(?:call|dial|contact|hotline|اتصل|كلم(?:نا)?|للاستفسار|الخط\\s+الساخن|خدم[ةه]\\s+العملاء)(?:\\s+(?:us|on|at|by|بنا|على|ب|بـ|برقم|رقم|now|phone)){0,2}\\s*:?\\s*${LONE}`, "giu"),
  new RegExp(`(?:merchant|store|shop|branch|agent|biller|bill|service|promo|payment)\\s+(?:code|number|no\\.?)\\s*${IS}?\\s*${LONE}`, "giu"),
  new RegExp(`(?:كود|رقم)\\s+(?:ال)?(?:سداد|دفع|تاجر|متجر|فاتور[ةه]|خدم[ةه]|فرع|مشترك|عميل)\\s*${IS}?\\s*${LONE}|برقم\\s*${LONE}`, "giu"),
  // The machine or the branch: "ATM 45678", "STORE 4521", "ماكينة 45678", "فرع 4521".
  new RegExp(`${START}(?:atm|terminal|pos|store|shop|branch|(?:ال)?(?:ماكين[ةه]|صراف|فرع|متجر|محل))\\s*(?:id|no\\.?|رقم|[#:])?\\s*${LONE}`, "giu"),
];

/** Numbers a sentence gives as money though no currency stands beside them: "Paid 1500", "بمبلغ 750", "المتبقي 12500". */
const SAID_AS_MONEY = new RegExp(
  `${START}(?:paid|spent|debited|credited|received|charged|withdrawn|transferred|refunded|sent|of|for|amount|total|fees?|avl|avail\\p{L}*|bal|remaining|و?ب?(?:مبلغ|قيم[ةه])|(?:ال)?(?:خصم|سحب|دفع|سداد|شراء|تحويل|[إا]يداع|[إا]ضاف[ةه]|استلام|رسوم|[إا]جمالي|متبقي)|خصمنا|اتخصم|اتحول|وصلك|استلمت|حولت|دفعت|سحبت)\\s*(?:نقدي\\s+)?${IS}?\\s*${LONE}`,
  "giu",
);
/** A shop's own number, written as part of its name: "METRO 4521". A code is not five digits after a shop's name. */
const SHOP_NUMBER = /(?<=\p{Lu}[\p{Lu}\p{N}&'-]*\s)\d{4,5}(?!\d|[.,]\d)/gu;

/** Money beside the payment, not the payment itself: a fee, a balance, a limit, a discount. */
const ASIDE = new RegExp(
  `(?:fees?|charges?|balance|bal|avl|available|limit|remaining|discount|cashback|saved|tax|vat|points|رسوم|مصاريف|عمول[ةه]|رصيد\\p{L}*|المتاح|متاح|المتبقي|الحد|حد|خصم\\s+قدره|بخصم|وفرت|ضريب[ةه]|كاش\\s*باك)(?!\\p{L})[^\\d.!?؟\\n]{0,30}$`,
  "iu",
);
const MONEY = new RegExp(`${CURRENCY}\\s*[:.]?\\s*\\d[\\d.,]*|\\d[\\d.,]*\\s*${CURRENCY}`, "giu");

/**
 * Where a sentence states a movement and gives no money before its first number, that number may be the amount written
 * without a currency: "debited by 2500", «تم سداد فاتورة 2500». Six digits or more count only while no other money in
 * the message can be the payment's. Losing an amount loses the payment, so a doubtful short number stays.
 */
function mayBeTheAmount(text: string, free: string): Set<number> {
  const paid = [...text.matchAll(MONEY)].some((match) => !ASIDE.test(text.slice(0, match.index)));
  const named = free.replace(SHOP_NUMBER, (match) => "¤".repeat(match.length));
  const found = new Set<number>();
  let at = 0;
  for (const sentence of text.split(/(?<=[.!?؟]\s|\n)/u)) {
    const first = new RegExp(LONE, "u").exec(named.slice(at, at + sentence.length));
    if (first && !(paid && first[0].length > 5) && !HAS_AMOUNT.test(sentence.slice(0, first.index)) && (MONEY_MOVED.test(sentence) || STATED_MOVEMENT.test(sentence))) {
      found.add(at + first.index);
    }
    at += sentence.length;
  }
  return found;
}

const blank = (text: string, pattern: RegExp) => text.replace(pattern, (match) => match.replace(/\d/gu, "¤"));

/** The masked text with its dates, its markers and the numbers that have a name blanked out, at the same length. */
function unnamedNumbers(masked: string): { text: string; free: string } {
  const text = withoutDates(masked).replace(/\[[A-Z]+_\d+\]/gu, (match) => ` ${"¤".repeat(match.length - 2)} `);
  return { text, free: OTHERWISE_NAMED.reduce(blank, text) };
}

/**
 * Whether a bank message, its identifiers already masked, hands over a one-time code: a word that only names such a
 * code points at a number, or the message is about a code and holds a number nothing else names while no money moved.
 * A payment that ends with "do not share your PIN" is a payment, whatever branch or machine number it carries.
 */
function handsOverCode(masked: string): boolean {
  const { text, free } = unnamedNumbers(masked);
  // A code may be written in two halves: "OTP 482 913", "482-913 is your code".
  const whole = free.replace(/(?<![\d.,*#-])(\d{3})[ -](\d{3})(?![\d-]|[.,]\d)/gu, "$1$2");
  if (NAMED_CODE.some((pattern) => pattern.test(whole))) return true;
  if (!MONEY_MOVED.test(text) && (APPROVES_WITH_NUMBER.test(free) || HIDDEN_CODE.test(asciiDigits(masked)))) return true;
  if (!new RegExp(LONE, "u").test(free) || !ABOUT_A_CODE.test(free)) return false;
  if (!HAS_AMOUNT.test(text)) return true;
  if (MONEY_MOVED.test(text)) return false;
  if (!STATED_MOVEMENT.test(text) || KEEP_THIS_NUMBER.test(free)) return true;
  const beside = free.replace(CONFIRMATION_NUMBER, (match, at: number) => {
    const before = text.slice(0, at);
    return STATED_MOVEMENT.test(before) && HAS_AMOUNT.test(before) ? match.replace(/\d/gu, "¤") : match;
  });
  return CODE_BESIDE_NUMBER.test(beside);
}

/**
 * In a payment that also speaks of codes or secrets, a number nothing names is nobody's business but the person's: it
 * is hidden like a reference. An amount (`mayBeTheAmount` when no currency stands beside it), a balance, a hotline, a branch and a shop's own number stay.
 */
function hideUnnamedNumbers(masked: string, hide: (value: string) => string): string {
  const { text, free } = unnamedNumbers(masked);
  if (!ABOUT_A_CODE.test(free) || !HAS_AMOUNT.test(text)) return masked;
  const left = [SAID_AS_MONEY, SHOP_NUMBER].reduce(blank, free);
  const amounts = mayBeTheAmount(text, free);
  let out = "";
  let at = 0;
  for (const match of left.matchAll(new RegExp(LONE, "gu"))) {
    if (amounts.has(match.index)) continue;
    out += masked.slice(at, match.index) + hide(masked.slice(match.index, match.index + match[0].length));
    at = match.index + match[0].length;
  }
  return out + masked.slice(at);
}

const LONE_NUMBER = new RegExp(`(?<![0-9\\u0660-\\u0669\\u06F0-\\u06F9.,*#_])${D}{4,8}(?!${D}|[.,]${D})`, "gu");
/** In a payment, the number right after a code word is no amount and nobody's business: it is hidden like a reference. */
const NUMBER_OF_A_CODE = new RegExp(
  `(?:${START}(?:code|pin|password|passcode|otp)|${START}(?:ال)?(?:كود|رمز)(?:\\s+ال\\p{L}+)?|${START}(?:كلمة\\s+(?:السر|المرور)|(?:(?:ال)?رقم|رقمك)\\s+(?:ال)?سري)|${START}برقم)\\s*(?:is|no\\.?|number|هو|هي|رقم|[:=#-])?\\s*(${D}{4,8})${NO_DIGIT_AFTER}${NOT_AN_AMOUNT}`,
  "giu",
);

// ── Names ──
// A name is up to five words after a word that introduces a person: to, from, إلى, من, المستفيد, Dear… A Latin name
// word starts with a capital letter (banks write names "MOHAMED AHMED" or "Mohamed Ahmed"; a lowercase word after
// "to" is a verb). The first word that is not a name ends it: a preposition, an amount word, a bank or a wallet.

const NAME_LEAD =
  "(?:to|from|beneficiary|sender|recipient|receiver|dear|إلى|الى|إلي|الي|من|للسيد[ةه]?|السيد[ةه]?|الأستاذ[ةه]?|الاستاذ[ةه]?|عزيزي|عزيزتي|المستفيد|المرسل|المحول\\s+(?:إليه|اليه)|اسم\\s+(?:المستفيد|المرسل))";
// Diacritics first: a combining mark right after a letter inside a class reads as one character.
const ARABIC_WORD = "[\\u064B-\\u0652\\u0621-\\u063A\\u0641-\\u064A\\u0640]+";
const LATIN_WORD = "[A-Za-z][A-Za-z.'-]*";
const NAME_WORD = `(?:${ARABIC_WORD}|${LATIN_WORD})`;
// Read explicit holder labels first: the general "from wallet ..." matcher can otherwise consume the label.
const HOLDER_NAME = new RegExp(
  `${START}(?:registered\\s+as|to\\s+name|(?:المسجل[ةه]?\\s+)?ب[اإأ]سم)\\s*[:،,]?\\s+(${NAME_WORD}(?:\\s+${NAME_WORD}){0,5})`,
  "giu",
);
const NAME = new RegExp(
  `${START}(?:${NAME_LEAD}\\s*[:،,]?\\s+|لـ\\s*)(${NAME_WORD}(?:\\s+${NAME_WORD}){0,5})`,
  "giu",
);

/** Words that may sit between the lead and the name: "إلى حساب Mohamed", "to Mr Ahmed". */
const NAME_CONNECTORS = new Set(["حساب", "محفظه", "account", "wallet", "mr", "mrs", "ms", "السيد", "السيده", "الاستاذ", "الاستاذه"]);

const LATIN_NOT_NAME = new Set(
  (
    "mr mrs ms via through thru on at for with by in of and or the a an your you my our their his her its this that " +
    "account acct card wallet number no registered as name successfully success amount egp le usd eur gbp sar aed ref reference " +
    "has have was were is are will been be date time balance available avl customer client valued sir madam " +
    "atm pos mobile phone transfer transferred payment purchase merchant cash back cashback fees fee charges " +
    "today yesterday please kindly dear team service services app online international local " +
    "bank instapay vodafone orange etisalat we cib nbe qnb hsbc aaib banque misr alex alexbank fawry meeza valu " +
    "paymob apple google visa mastercard nbk adib saib emirates faisal credit agricole ahly cairo"
  ).split(" "),
);

/** Folded the way the matcher compares (أإآ→ا, ة→ه, ى→ي, no tatweel or diacritics). */
function foldArabic(word: string): string {
  return word
    .replace(/[ً-ْـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي");
}

const ARABIC_NOT_NAME = new Set(
  (
    "حساب محفظه السيد السيده الاستاذ الاستاذه المسجل المسجله " +
    "عبر بنجاح بمبلغ مبلغ المبلغ بقيمه قيمه رصيد الرصيد رصيدك في يوم اليوم بتاريخ تاريخ الساعه رقم برقم حسابك " +
    "حسابكم الحساب حسابي بطاقه بطاقتك البطاقه كارت الكارت كارتك محفظتك المحفظه ماكينه ماكينات الصراف صراف لدي " +
    "عن الي من و جنيه جنيها ج جم دولار يورو خلال بواسطه طريق انستاباي انستا فودافون اورنج اورانج اتصالات وي " +
    "البنك بنك بنكك فوري ميزه التحويل تحويل الخصم خصم ايداع الايداع سحب السحب شراء الشراء عمليه العمليه الرسوم " +
    "رسوم المتاح متاح شهر الشهر فضلك فضلكم قبل بعد الان تطبيق التطبيق خدمه خدمات العملاء عملاء العميل عميل " +
    "عميلنا نقاط النقاط كاش الكاش باك اجمالي حد الحد قسط القسط فاتوره الفاتوره شحن الشحن " +
    "باقه الباقه المرتب مرتب راتب الراتب هذا هذه ذلك تم برجاء يرجي نشكرك شكرا استخدام باستخدام مصر القاهره " +
    "الاهلي الاهلى مصرف المصرف التجاري الدولي فيزا ماستركارد الكتروني الالكتروني اونلاين داخل خارج"
  ).split(" "),
);

function isNameWord(word: string, explicitHolder = false): boolean {
  if (/^[A-Za-z]/.test(word)) {
    return (explicitHolder || /^[A-Z]/.test(word)) && !LATIN_NOT_NAME.has(word.toLowerCase().replace(/[.']/g, ""));
  }
  // The preposition على is compared as written: folded it is علي, which is also a name.
  return word !== "على" && !ARABIC_NOT_NAME.has(foldArabic(word));
}

function maskNames(text: string, replace: (value: string, explicitHolder: boolean) => string, incomplete: () => void): string {
  const mask = (explicitHolder: boolean) => (match: string, words: string, offset: number, input: string) => {
    // After a person preposition, Bassem belongs to the name; let the general pass mask the whole name.
    if (explicitHolder && /^ب[اإأ]سم\s/u.test(match) && /(?:إلى|الى|إلي|الي|من|لـ|\bto|\bfrom)\s*$/iu.test(input.slice(0, offset))) {
      return match;
    }
    // "باسم" is also a person's first name. Preserve it as a label only beside a name we already masked.
    if (!explicitHolder && /ب[اإأ]سم$/u.test(words) && /^\s*[:،,]?\s*\[(?:REDACTED_NAME|PERSON_\d+)\]/u.test(input.slice(offset + match.length))) {
      return match;
    }
    const list = words.split(/\s+/);
    let start = 0;
    const firstKey = /^[A-Za-z]/.test(list[0]) ? list[0].toLowerCase().replace(/\.$/, "") : foldArabic(list[0]);
    if (list.length > 1 && NAME_CONNECTORS.has(firstKey)) start = 1;
    let end = start;
    while (end < list.length && end - start < 5 && isNameWord(list[end], explicitHolder)) end++;
    if (end === start) return match;
    if (end - start === 5) {
      const following = list[end] ?? new RegExp(`^\\s+(${NAME_WORD})`, "u").exec(input.slice(offset + match.length))?.[1];
      if (following && isNameWord(following, explicitHolder)) incomplete();
    }
    const before = match.slice(0, match.length - words.length);
    const kept = list.slice(0, start);
    const rest = list.slice(end);
    return before + [...kept, replace(list.slice(start, end).join(" "), explicitHolder), ...rest].join(" ");
  };
  return text.replace(HOLDER_NAME, mask(true)).replace(NAME, mask(false));
}

/** The redacted text, and the card endings it removed (kept on the server, never sent). */
export function redactWithFindings(text: string): RedactedText {
  return redactCore(text, legacyMarker);
}

/** `names: false` leaves counterparty names in place (bank-message capture, decision 0049); identifiers are always masked. */
function redactCore(text: string, marker: MarkerWriter, options: { names?: boolean } = {}): RedactedText {
  const cardLast4: string[] = [];
  const keepLast4 = (digits: string) => {
    const last4 = asciiDigits(digits).slice(-4);
    if (last4.length === 4 && !cardLast4.includes(last4)) cardLast4.push(last4);
  };
  if (!text) return { text: "", findings: { cardLast4 } };

  let r = text;
  r = r.replace(EMAIL, (match) => marker("EMAIL", match));
  r = r.replace(IBAN, (match) => (match.replace(/ /g, "").length >= 15 ? marker("IBAN", match) : match));
  r = r.replace(GROUPED_NUMBER, (match) => {
    keepLast4(match.replace(/[ -]/g, ""));
    return marker("ACCOUNT", match);
  });
  r = r.replace(MASKED_PHONE, (match) => marker("PHONE", match));
  r = r.replace(PHONE, (match) => marker("PHONE", match));
  r = r.replace(LONG_NUMBER, (match) => marker("ACCOUNT", match));
  r = r.replace(MASKED_CARD, (match, digits: string) => {
    keepLast4(digits);
    return marker("CARD", match);
  });
  for (const pattern of [ENDING_EN, ENDING_AR, CARD_WORD]) {
    r = r.replace(pattern, (match, digits: string) => {
      keepLast4(digits);
      return maskTail(match, digits, marker("CARD", digits));
    });
  }
  r = r.replace(ACCOUNT_WORD, (match, digits: string) => {
    keepLast4(digits);
    return maskTail(match, digits, marker("ACCOUNT", digits));
  });
  for (const pattern of [REFERENCE_EN, REFERENCE_AR]) {
    // "Txn 22-12-2026" and "Trx EGP500" name no operation: a date is every payment's of its day, a price is an amount.
    r = r.replace(pattern, (match, token: string) =>
      WHOLE_DATE.test(asciiDigits(token)) || CURRENCY_AND_NUMBER.test(token) ? match : maskTail(match, token, marker("REF", token)));
  }
  if (options.names === false) {
    // A bank message is dropped whole when it hands over a code (`prepareCaptureText`), so a payment that only
    // mentions one must not look like it.
    if (handsOverCode(r)) {
      const masked = maskBetweenDates(r, LONE_NUMBER, (match) => marker("OTP", match));
      r = masked.includes("[OTP_") ? masked : marker("OTP", masked);
    } else {
      r = r.replace(NUMBER_OF_A_CODE, (match, code: string) => maskTail(match, code, marker("REF", code)));
      r = hideUnnamedNumbers(r, (value) => marker("REF", value));
    }
    // Capture never refuses a payment over a number it cannot name: any run of ten digits left is an identifier.
    r = maskBetweenDates(r, LEFTOVER_IDENTIFIER, (match) => marker("REF", match));
  } else {
    r = r.replace(OTP, (match, code: string) => maskTail(match, code, marker("OTP", code)));
  }
  let incompleteName = false;
  // A name pass stops at the first word that is not a name, so "from AHMED to MOHAMED" needs a second one.
  for (let pass = 0; options.names !== false && pass < 4; pass++) {
    const next = maskNames(r, (value, explicit) => marker("PERSON", value, explicit), () => { incompleteName = true; });
    if (next === r) break;
    r = next;
  }

  return { text: r, findings: { cardLast4, ...(incompleteName ? { incompleteName: true as const } : {}) } };
}

export interface NumberedRedactedText {
  readonly text: string;
  readonly markers: ReadonlyArray<Readonly<{ marker: string; kind: RedactionTokenKind; explicitHolder?: true }>>;
  readonly incompleteName: boolean;
  /** Private values live in a closure, not enumerable fields a request or log could accidentally spread. */
  localValue(marker: string): string | null;
  localCardLast4(): string[];
  toJSON(): { text: string };
}

/** Numbered markers for capture. Never pass localValue's return value to a provider or store it in public telemetry. */
export function redactWithPrivateTokens(text: string, options: { names?: boolean } = {}): NumberedRedactedText {
  const values = new Map<string, string>();
  const byValue = new Map<string, string>();
  const counts = new Map<RedactionTokenKind, number>();
  const markers: Array<{ marker: string; kind: RedactionTokenKind; explicitHolder?: true }> = [];
  const redacted = redactCore(text, (kind, value, explicitHolder) => {
    const key = `${kind}:${value}`;
    const previous = byValue.get(key);
    if (previous) {
      if (explicitHolder) markers.find((entry) => entry.marker === previous)!.explicitHolder = true;
      return previous;
    }
    const index = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, index);
    const token = `[${kind}_${index}]`;
    values.set(token, value);
    byValue.set(key, token);
    markers.push({ marker: token, kind, ...(explicitHolder ? { explicitHolder: true as const } : {}) });
    return token;
  }, options);
  return Object.freeze({
    text: redacted.text,
    markers: Object.freeze(markers.map((entry) => Object.freeze(entry))),
    incompleteName: redacted.findings.incompleteName === true,
    localValue: (token: string) => values.get(token) ?? null,
    localCardLast4: () => [...redacted.findings.cardLast4],
    toJSON: () => ({ text: redacted.text }),
  });
}

export function redactSensitiveData(text: string): string {
  return redactWithFindings(text).text;
}
