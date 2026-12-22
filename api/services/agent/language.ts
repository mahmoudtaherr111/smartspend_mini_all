/**
 * The language of one answer (docs/decisions/0088-the-interface-language-is-the-whole-language.md): the app's, unless
 * the message itself is plainly in the other one. Arabic letters are Arabic whatever the app is in; in an Arabic app
 * only an English sentence is answered in English, and Franco («3ayz a3raf sraft kam») stays Arabic.
 */
import type { AppLanguage } from "../../../contracts/app-language";

/** Everyday words of an English sentence that Franco does not write. */
const ENGLISH_WORDS = new Set(
  ("the my is are was were did do does have has had can could should would will how what when where which who why " +
    "much many of for from with this that last next month week today yesterday year spend spent spending save saving savings " +
    "money pay paid buy bought balance budget goal income expenses and or not than more most less biggest give show tell " +
    "make set compare help me you your it on at to").split(" "),
);

/** Two English words or more, and at least half of the sentence: a shop's name or one borrowed word is not English. */
function plainEnglish(message: string): boolean {
  const words = message.toLowerCase().match(/[a-z\u0621-\u064A0-9']+/g)?.filter((word) => !/^\d+$/.test(word)) ?? [];
  const known = words.filter((word) => ENGLISH_WORDS.has(word)).length;
  return known >= 2 && known * 2 >= words.length;
}

export function replyLanguage(app: AppLanguage, message: string): AppLanguage {
  if (app !== "en") return plainEnglish(message) ? "en" : "ar";
  const arabic = message.match(/[\u0621-\u064A]/g)?.length ?? 0;
  const latin = message.match(/[a-z]/gi)?.length ?? 0;
  // «how much at كارفور»: the shop's name does not make the question Arabic.
  return arabic > latin ? "ar" : "en";
}
