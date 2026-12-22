/**
 * The language of one answer (docs/decisions/0088-the-interface-language-is-the-whole-language.md): the app's, unless
 * the message itself is plainly in the other one. Arabic letters are Arabic whatever the app is in; Latin letters in
 * an Arabic app stay with the Arabic instructions, which know Franco from English.
 */
import type { AppLanguage } from "../../../contracts/app-language";

export function replyLanguage(app: AppLanguage, message: string): AppLanguage {
  if (app !== "en") return "ar";
  const arabic = message.match(/[\u0621-\u064A]/g)?.length ?? 0;
  const latin = message.match(/[a-z]/gi)?.length ?? 0;
  // «how much at كارفور»: the shop's name does not make the question Arabic.
  return arabic > latin ? "ar" : "en";
}
