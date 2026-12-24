/**
 * The code that links a WhatsApp to an account (decision 0078): the app shows it, and whoever sends it from WhatsApp
 * links that WhatsApp. People also write six-letter words of their own («thanks», «Uber55»), so a word alone is a code
 * only while the app is really showing it; one of our own phrases with it is always a try at linking.
 */
import { stateGet, stateSet, stateTake } from "../redis-client";

const LINK_TTL_SECONDS = 600;
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const PHRASE = /^(?:اربط\s+حسابي|link)\s*:?\s*([A-HJ-NP-Z2-9]{6})$/i;
const ALONE = /^[A-HJ-NP-Z2-9]{6}$/i;
const IN_A_SENTENCE = /(?:^|\s|:)([A-HJ-NP-Z2-9]{6})(?:\s|$)/;

const keyOf = (code: string) => `wa:link:${code}`;
const isLive = async (code: string) => (await stateGet(keyOf(code))) !== null;

/** A new code for an account, good for ten minutes and for one use. */
export async function issueLinkCode(owner: { userId: number; userType: string }): Promise<{ code: string; expiresInSeconds: number }> {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  const code = [...bytes].map((byte) => ALPHABET[byte % ALPHABET.length]).join("");
  await stateSet(keyOf(code), LINK_TTL_SECONDS, JSON.stringify(owner));
  return { code, expiresInSeconds: LINK_TTL_SECONDS };
}

/** Whose code this is, once; null for a wrong, used or expired one. */
export async function takeLinkCode(code: string): Promise<{ userId: number; userType: "oauth" | "local" } | null> {
  const stored = await stateTake(keyOf(code));
  return stored ? (JSON.parse(stored) as { userId: number; userType: "oauth" | "local" }) : null;
}

/** The code of a message that is a request to link, whoever wrote it; null for anything else. */
export async function linkRequestIn(text: string | null | undefined): Promise<string | null> {
  const message = (text ?? "").trim();
  const phrase = PHRASE.exec(message)?.[1];
  if (phrase) return phrase.toUpperCase();
  if (!ALONE.test(message)) return null;
  const code = message.toUpperCase();
  return (await isLive(code)) ? code : null;
}

/**
 * The code in a message of someone we do not know: also one inside a sentence, and one with a digit in it that is wrong
 * or too old, so they can be told.
 */
export async function linkCodeOfStranger(text: string | null | undefined): Promise<string | null> {
  const asked = await linkRequestIn(text);
  if (asked) return asked;
  const code = (text ?? "").toUpperCase().match(IN_A_SENTENCE)?.[1];
  if (!code) return null;
  return /\d/.test(code) || (await isLive(code)) ? code : null;
}
