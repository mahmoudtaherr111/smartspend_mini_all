/**
 * Whether a typed reply to "is this right?" is agreement and nothing else.
 *
 * Every word has to be a yes or carry nothing: «تمام» and «أيوه احفظها» agree, while «تمام بس التلاجة ب 5000»,
 * «احفظ في الهدوم» and «مش تمام» say something more and are read as an answer.
 */
import { foldForMatch } from "../../lib/understanding/numbers";

const words = (list: string) => new Set(list.split(" ").map(foldForMatch));

const YES = words(
  "احفظ احفظها احفظه احفظهم سجل سجلها سجله سجلهم تمام نعم ايوه ايوا اه ماشي اوك اوكي اوكيه صح صحيح مظبوط مضبوط موافق موافقة " +
  "اكيد طبعا اكد ok okay yes yeah yep sure save confirm correct right",
);
const FILLER = words("كده كدا يا ريت كله كلها كلهم ده دي دول it that this them please is all");

export function isPlainAgreement(reply: string): boolean {
  if (/[؟?]/.test(reply)) return false;
  if (/^\s*(?:👍|✅|👌)+\s*$/u.test(reply)) return true;
  const said = foldForMatch(reply).split(" ").filter(Boolean);
  return said.some((word) => YES.has(word)) && said.every((word) => YES.has(word) || FILLER.has(word));
}
