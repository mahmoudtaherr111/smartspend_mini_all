/**
 * Lightweight narration helpers shared with commitments matching (decision 0065):
 * recognises when a sentence reports a completed payment for a commitment, actively («دفعت نتفليكس»)
 * or passively («اشتراك شاهد اتدفع», «نتفليكس اتجدد»), while rejecting questions, future plans and negations.
 */
import { detectNegation } from "../../lib/negation-detector";
import { normalizeArabic } from "../../lib/unified-normalizer";
import { parseArabicNumbers } from "../../lib/arabic-number-parser";

const outsideNarration = /(?:^|[^\p{L}])(?:و)?(?:هل|كام|كم|قد ايه|امتي|فين|ليه|ازاي|كيف|صح|لو|اذا|نفترض|مثلا|ناوي|ناويه|كنت عايز|كنت ناوي|ممكن|قلتلك|فاكر|تفتكر|بيقول|بتقول|قال|قالت|قاللي|قالي|سمعت|متسجل|سجلتها|سجلته|اتسجلت|قولي|قل لي|وريني|احسبلي|فكرني|حلل|قارن|الغي|احذف|امسح|غير|اعملي|عايز اعرف)(?=$|[^\p{L}])/u;
const futureOrThirdPerson = /(?:^|[\s،؛,])(?:و)?(?:هدفع|هصرف|هشتري|هسدد|هنزل|هقبض|هجيب|هحول|دفع|دفعتله|اشترى|اشتري|اشترت|صرف|صرفتله|قبض|قبضتله|حول|حولتله)(?=$|[\s،؛,.])/u;
const ownPast = /^(?:(?:انا|النهارده|امبارح|امس|من شويه|الصبح|بالليل)\s+)*(?:دفعت|صرفت|اشتريت|جبت|حجزت|حاسبت|سددت|حولت|سلفت|استلفت|شحنت|قبضت|استلمت|بعت|سحبت|اخدت|خدت|تبرعت|اتبرعت|جددت)(?=$|[^\p{L}])/u;
const paidRide = /^(?:(?:انا|النهارده|امبارح|امس|من شويه|الصبح|بالليل)\s+)*ركبت (?:ال)?(?:تاكسي|اوبر|كريم|ميكروباص|توك توك|مترو|اتوبيس)(?=$|[^\p{L}])/u;
const priceAside = /(?:^|\s)(?:ومش|مش) (?:فاكر|فاكره|عارف|عارفه) (?:(?:كان|كانت) )?(?:بكام|كام)(?=$|[\s،؛,.])/gu;
const recordedSubject = /^(?:دفعت|صرفت|اشترت|جابت|حجزت|سددت|حولت|قبضت|استلمت)\s+(?:هو|هي|احنا|هم|ماما|بابا|امي|ابويا|مراتي|جوزي|اختي|اخويا|صاحبي|صاحبتي)(?=$|[^\p{L}])/u;
const paidPassive = /(?:^|[^\p{L}])(?:اتدفع|اتدفعت|اتجدد|اتجددت|اتخصم|اتخصمت|اتسدد|اتسددت|اتشحن|اتشحنت)(?=$|[^\p{L}])/u;

export function isNonRecordingReference(text: string): boolean {
  const folded = normalizeArabic(text);
  return /[?؟«»“”"]/.test(text) || outsideNarration.test(folded)
    || futureOrThirdPerson.test(folded) || detectNegation(text).negated;
}

export function isOwnRecordedNarration(text: string): boolean {
  const normalized = normalizeArabic(text);
  const narration = ownPast.test(normalized) || (paidRide.test(normalized) && /\d/u.test(parseArabicNumbers(normalized)));
  return narration && !recordedSubject.test(normalized) && !isNonRecordingReference(normalized.replace(priceAside, " "));
}

export function isPaidCommitmentNarration(text: string): boolean {
  if (isOwnRecordedNarration(text)) return true;
  const normalized = normalizeArabic(text);
  return paidPassive.test(normalized) && !isNonRecordingReference(normalized);
}
