import { foldWords } from "./arabic-text";

/** What a person types to delete their account: the dialog shows it, and the server checks it. */
export const ACCOUNT_DELETION_PHRASE = "احذف حسابي";
export const ACCOUNT_DELETION_PHRASE_EN = "delete my account";

/** Invisible format characters must not sneak past the typed confirmation check. */
const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/;

function normalize(text: string): string {
  return foldWords(text.normalize("NFKC"));
}

/** Whether the typed text is the phrase, in Arabic or English, however hamza, ى, spaces, punctuation and case fall. */
export function isAccountDeletionConfirmed(typed: string): boolean {
  if (ZERO_WIDTH.test(typed)) return false;
  const value = normalize(typed);
  return value === normalize(ACCOUNT_DELETION_PHRASE) || value === normalize(ACCOUNT_DELETION_PHRASE_EN);
}
