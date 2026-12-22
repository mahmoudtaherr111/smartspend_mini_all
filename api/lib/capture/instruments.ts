/** Local instrument tails. References and recipient accounts cannot silently become the user's funding wallet. */
import { asciiDigits, endsWithReferenceLabel } from "../anonymizer";
import { labelAmounts, type CaptureFacts } from "./model-contract";
import type { PreparedCaptureText } from "./privacy";

export interface LocalInstrument { kind: "card" | "account"; suffix: string; role: "from" | "to" | "own" | "unspecified" }
const ROLES = /\b(card|visa|mastercard|meeza|account|acct|wallet|ref(?:erence)?|rrn)\b|بطاق[ةه]|بطاقتك|البطاق[ةه]|كارت|فيزا|حساب(?:ك|كم)?|محفظ[ةه](?:ك)?|مرجع/giu;
const FROM = /\bfrom\b|(?:^|[\s:])من(?:\s|$)/giu;
const TO = /\bto\b|(?:^|[\s:])(?:إلى|الى|على|لحساب)(?:\s|$)/giu;
/** Joins a second account to the word that named the first: "from account A to B". */
const JOINED_TO_INSTRUMENT = /\[(?:CARD|ACCOUNT)_\d+\]\s*(?:(?:and|to|from|و|إلى|الى|من)\s*|[-,،/&>]\s*)+$/iu;

/**
 * The words that may name a long number. A masked tail ("****1234", "ending 1234", "المنتهية بـ 1234") says itself that
 * it is a card or an account; a bare long number says nothing, and most of them are the operation's own number, new in
 * every message. So its label must be its own: on its line, with no other number (an amount, a date, a phone) between.
 */
function ownLabel(prefix: string): string {
  const joined = JOINED_TO_INSTRUMENT.exec(prefix);
  if (joined) return ownLabel(prefix.slice(0, joined.index));
  const line = prefix.slice(prefix.lastIndexOf("\n") + 1);
  const near = /\p{L}/u.test(line) ? line : prefix;
  return near.slice(near.search(/\P{Nd}*$/u));
}

const sameTail = (a: string, b: string) => a.slice(-4) === b.slice(-4);

function lastIndex(text: string, pattern: RegExp): number { return [...text.matchAll(pattern)].at(-1)?.index ?? -1; }

export function localInstruments(text: PreparedCaptureText): LocalInstrument[] {
  const found: LocalInstrument[] = [];
  for (const marker of text.markers) {
    if (marker.kind !== "CARD" && marker.kind !== "ACCOUNT") continue;
    const raw = text.localValue(marker.marker) ?? "";
    const digits = asciiDigits(raw).replace(/\D/g, "");
    if (digits.length < 3) continue;
    let at = text.text.indexOf(marker.marker);
    while (at >= 0) {
      const prefix = text.text.slice(Math.max(0, at - 100), at);
      const role = [...(marker.kind === "ACCOUNT" ? ownLabel(prefix) : prefix).matchAll(ROLES)].at(-1);
      if ((marker.kind === "ACCOUNT" && endsWithReferenceLabel(prefix)) || (role && /^(?:ref(?:erence)?|rrn|مرجع)$/iu.test(role[0]))) { at = text.text.indexOf(marker.marker, at + marker.marker.length); continue; }
      if (role || (marker.kind === "CARD" && /[*xX•]{2,}/u.test(raw))) {
        const kind = role && /^(?:account|acct|wallet|حساب|محفظ)/iu.test(role[0]) ? "account" as const : "card" as const;
        const from = lastIndex(prefix, FROM), to = lastIndex(prefix, TO);
        const own = /\b(?:your|my|own)\b|(?:بطاقتك|حسابك|حسابكم|محفظتك)/iu.test(prefix);
        found.push({ kind, suffix: digits.slice(kind === "card" ? -4 : -8), role: from > to ? "from" : to > from ? "to" : own ? "own" : "unspecified" });
      }
      at = text.text.indexOf(marker.marker, at + marker.marker.length);
    }
  }
  return found.filter((item, i) => found.findIndex((other) => other.kind === item.kind && other.suffix === item.suffix && other.role === item.role) === i);
}

export function primaryInstrument(text: PreparedCaptureText, flow: "in" | "out", kind: string): LocalInstrument | null {
  const known = localInstruments(text);
  const direction = flow === "out" ? "from" : "to";
  const directional = known.filter((item) => item.role === direction);
  const owned = known.filter((item) => item.role === "own");
  const candidates = directional.length ? directional : owned;
  if (candidates.length === 1) return candidates[0];
  if (!candidates.length && known.length === 1 && known[0].role === "unspecified" && kind !== "transfer" && kind !== "reversal") return known[0];
  return null;
}

/**
 * The person's own card or account of a message the model has read (decision 0089): the number it named, whatever the
 * redactor had guessed it to be. When it names none, only a card tail the message itself writes as one
 * ("****1234", "ending 1234") still counts; a bare number never does. A reply without the field is read by its words.
 */
export function ownInstrument(text: PreparedCaptureText, facts: Pick<CaptureFacts, "ownAccount" | "flow" | "kind" | "method">): Pick<LocalInstrument, "kind" | "suffix"> | null {
  const byWords = facts.flow ? primaryInstrument(text, facts.flow, facts.kind) : null;
  if (facts.ownAccount === undefined) return byWords;
  if (facts.ownAccount === null) return byWords?.kind === "card" ? byWords : null;
  if (facts.ownAccount.startsWith("N")) {
    // A number the redactor left in the text ("الفيزا رقم 9021"), read again as written: a tail may start with zeros.
    const written = new RegExp(`\\{${facts.ownAccount}:(\\d{3,16})\\}`).exec(labelAmounts(text.text).text)?.[1];
    if (!written) return null;
    const kind = facts.method === "card" ? "card" as const : "account" as const;
    return { kind, suffix: written.slice(kind === "card" ? -4 : -8) };
  }
  const raw = asciiDigits(text.localValue(facts.ownAccount) ?? "");
  const digits = raw.replace(/\D/g, "");
  // An operation's code mixes letters into its digits ("IP2611A9"); an account does not, except an IBAN's country.
  const code = !facts.ownAccount.startsWith("[IBAN_") && /\p{L}/u.test(raw.replace(/x/giu, ""));
  if (digits.length < 3 || code) return null;
  const kind = facts.ownAccount.startsWith("[CARD_") ? "card" as const : "account" as const;
  const suffix = digits.slice(kind === "card" ? -4 : -8);
  // Money sent "to" a card or account is the receiver's, whoever says otherwise: it must not open an account here.
  const sides = localInstruments(text).filter((item) => sameTail(item.suffix, suffix)).map((item) => item.role);
  if (facts.flow === "out" && facts.kind === "transfer" && sides.length > 0 && sides.every((side) => side === "to")) return null;
  return { kind, suffix };
}
