/**
 * Sentences whose amount and words are right while their meaning is often read wrong, by any model: a purchase on
 * instalments counted at its full price, a wallet topped up read as money that came in, and money to a relative filed
 * as a transfer to a stranger. The guard checks numbers and words, so these are found here by their usual wording and
 * shown before they are saved. They correct nothing: the person sees the entry and says.
 */
import { isRelationshipTerm, normalizeRelationship } from "../relationship-normalizer";
import type { ReadEvent } from "./contract";
import { foldForMatch, normalizeNumbersForMatching } from "./numbers";

export type TrapReason = "bought_on_instalments" | "own_money_direction" | "relative_transfer";

const words = (text: string) => ` ${foldForMatch(normalizeNumbersForMatching(text))} `;

const ON_INSTALMENTS = / [وف]?(?:بالتقسيط|تقسيط|بالقسط|قسطته|قسطتها|قسطتهم|متقسط|متقسطه|مقسطه?) | علي \d+ (?:شهور|شهر|اقساط|قسط|دفعات) /;
// «دفعت 750 تقسيط الموبايل» pays one; «دفعت 900 جزمة تقسيط» and «دفعت 900 تقسيط على 3 شهور» buy.
const PAID_ONE_INSTALMENT = / [وف]?(?:دفعت|سددت) (?:(?:\S+ )?(?:ال)?(?:قسط|مقدم|مقدمه)(?: |$)|\d[\d.]* (?:جنيه |ج )?(?:ال)?(?:قسط|مقدم|مقدمه)(?: |$)|(?:ال)?تقسيط (?!علي )|\d[\d.]* (?:جنيه |ج )?(?:ال)?تقسيط (?!علي |\d|$))/;
const TOPPED_UP_WALLET = / [وف]?شحنت (?:ال)?(?:محفظه|محفظتي|فودافون كاش|اورنج كاش|اتصالات كاش|وي باي|انستاباي) /;

/** `sentence` is what the event was read from: the whole sentence when it is the only event, else its own words. */
export function trapsOf(event: ReadEvent, sentence: string): TrapReason[] {
  const said = words(sentence);
  const found: TrapReason[] = [];
  if (event.kind === "spending" && !event.commitment && ON_INSTALMENTS.test(said) && !PAID_ONE_INSTALMENT.test(said)) {
    found.push("bought_on_instalments");
  }
  if (TOPPED_UP_WALLET.test(said) && !(event.kind === "own_transfer" && event.flow === "out")) found.push("own_money_direction");
  if (event.kind === "personal_transfer" && [event.person, event.personRelation].some(isRelative)) found.push("relative_transfer");
  return found;
}

function isRelative(word: string | undefined): boolean {
  const said = (word ?? "").trim();
  return isRelationshipTerm(said) && normalizeRelationship(said).category === "العائلة";
}
