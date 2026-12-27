/**
 * Which of a person's contacts a name means. The writer that files an entry under someone and the readers that answer
 * «دفعت لمؤمن كام؟» ask here, so a name that saves to a contact also finds it (decision 0103).
 */
import { foldWords } from "../../../contracts/arabic-text";
import { getRelationshipSuffix, meansAnother, normalizeRelationship, splitNameAndRelation, withoutPreposition } from "../relationship-normalizer";
import { personResolver } from "../understanding/reading-context";

export interface NamedContact {
  name: string;
  relation?: string | null;
  aliases?: unknown;
  id?: number;
  transactionCount?: number | null;
  archivedAt?: Date | null;
}

/** One key for a person's name however it is typed: hamza, ة and ى, and the space in «ابو علي» or «عبد الرحمن». */
export const contactKey = (name: string): string => foldWords(name.normalize("NFKC")).replace(/\s+/g, "");

/** What a clarification answer can put before a name («دول», «التوضيح:», «هو»), none of it part of one. */
const ANSWER_LEAD_IN = /^(?:الناس(?:\s+دول)?|دول|ال[اأ]شخاص|التوضيح\s*:|التوضيح|توضيح|مين|يا|هو|هي|هم|احنا|يكون|تكون|بيقولي|بيقول\s+لي|بيقول)\s+/;
export const withoutLeadIn = (text: string): string => {
  let rest = text.trim().replace(/\s+/g, " ");
  while (ANSWER_LEAD_IN.test(rest)) rest = rest.replace(ANSWER_LEAD_IN, "");
  return rest;
};

/** The name as the person said it, without what the sentence put before it. */
export const givenName = (name: string): string => withoutPreposition(withoutLeadIn(name));

/**
 * The contact with this name, whichever way it is spelled: a listed one first, then the exact spelling, then the one
 * with more transactions. With a relation said, a contact it cannot be of is another person.
 */
export function pickContact<T extends NamedContact>(rows: readonly T[], name: string, said?: string | null): T | null {
  const key = contactKey(name);
  if (!key) return null;
  const same = rows.filter((row) => contactKey(row.name) === key && !meansAnother(row.relation, said));
  return same.sort((a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)) || Number(b.name === name) - Number(a.name === name)
    || (b.transactionCount ?? 0) - (a.transactionCount ?? 0) || (a.id ?? 0) - (b.id ?? 0))[0] ?? null;
}

/** «محمد» said to be a friend, as the app writes it beside another محمد: «محمد صاحبك». */
export const nameWithRelation = (name: string, said: string): string =>
  `${name} ${getRelationshipSuffix(normalizeRelationship(said).normalized)}`.slice(0, 255);

/**
 * The contact a question names, or null when none is certain. The whole name is compared, never a part of a word or of
 * a longer name: «علياء» and «أم علي» are not «علي». A first name or an alias finds a contact only when it fits one.
 */
export function contactAsked<T extends NamedContact>(rows: readonly T[], asked: string): T | null {
  const given = givenName(asked);
  const { name, relation } = splitNameAndRelation(given);
  return pickContact(rows, given)
    ?? (relation ? pickContact(rows, name, relation) ?? pickContact(rows, nameWithRelation(name, relation)) : null)
    ?? personResolver(rows)(given) ?? null;
}
