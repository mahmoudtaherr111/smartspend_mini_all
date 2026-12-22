/**
 * «عايز أكلم حازم»: switching assistants in the chat and on WhatsApp is read by words, before any model runs, so it
 * costs nothing and never misfires on a question about the other one («حازم قال إيه؟»). A short message that names
 * one assistant and asks for it (a verb of wanting, bringing or handing over) is a switch; anything else is a turn.
 */
import type { AppLanguage } from "../../../contracts/app-language";
import { PERSONAS, type PersonaId } from "./index";

const NAMES: Record<PersonaId, RegExp> = {
  loji: /(?:^|[\s،,.!؟?]|[لبو])(?:لوجي|لوچي|لوجى|loji|logi|lojy)(?=$|[\s،,.!؟?])/i,
  hazem: /(?:^|[\s،,.!؟?]|[لبو])(?:حازم|hazem|hazim)(?=$|[\s،,.!؟?])/i,
};

/** Words that ask for someone: «عايز/عاوزة أكلم»، «حوّلني لـ»، «رجّعني لـ»، «هات»، «بدّل»، «switch». */
const ASK = /(عايز|عاوز|اكلم|أكلم|نكلم|اتكلم مع|كلمني|حولني|حوّلني|حوّل|رجعني|رجّعني|وديني|ودّيني|هات|هاتلي|بدل|بدّل|switch|talk to)/i;

/** «يا حازم …» speaks to the one already there; it is a turn, not a switch. */
const VOCATIVE = /(^|\s)يا\s*(لوجي|لوچي|لوجى|حازم)/;

/** The assistant a message asks to switch to, or null when it is not a switch. */
export function switchRequest(message: string): PersonaId | null {
  const text = message.replace(/[ًٌٍَُِّْـ]/g, "").trim();
  if (!text || text.split(/\s+/).length > 8 || /[؟?]/.test(text) || VOCATIVE.test(text)) return null;
  const named = (Object.keys(NAMES) as PersonaId[]).filter((id) => NAMES[id].test(text));
  if (named.length !== 1) return null;
  return ASK.test(text) ? named[0] : null;
}

/** What the assistant says when the switch is done, already there, or not possible: fixed lines, no model. */
export function switchReply(target: PersonaId, current: PersonaId, available: boolean, language: AppLanguage = "ar"): { persona: PersonaId; text: string } {
  if (language === "en") {
    const name = PERSONAS[target].nameEn;
    if (!available) return { persona: current, text: `${name} isn't available right now, but I'm here. What do you need?` };
    if (target === current) return { persona: current, text: "I'm already with you. Go ahead." };
    return { persona: target, text: `${name} here. Carry on, I know everything you've said so far.` };
  }
  if (!available) {
    const who = PERSONAS[target];
    return {
      persona: current,
      text: `${who.nameAr} مش ${who.gender === "female" ? "متاحة" : "متاح"} دلوقتي، بس أنا معاك. قولّي محتاج إيه.`,
    };
  }
  if (target === current) {
    return { persona: current, text: target === "loji" ? "ما أنا معاك أهو 😄 قولّي." : "أنا معاك بالفعل. قولّي." };
  }
  return {
    persona: target,
    text: target === "loji" ? "أهلاً أهلاً، معاك لوجي! كمّل، أنا عارفة كل اللي قلته." : "معاك حازم. كمّل، أنا عارف كل اللي قلته.",
  };
}
