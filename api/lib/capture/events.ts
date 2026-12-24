/**
 * One payment, one event (decision 0029). A payment can reach the server as several signals: the bank's SMS and its
 * app's notification, an InstaPay notification, the same notification from two phones. `matchSignal` decides which
 * event a new signal belongs to, or that it starts one.
 *
 * The rules lean one way on purpose: a wrong merge loses a real payment without anyone noticing, a duplicate is one
 * tap away. So two signals from the same channel are never merged on a guess (two identical coffees are two
 * payments); when they say exactly the same thing within minutes the user is asked. A way to pay (InstaPay) is not a
 * second bank: its message and the bank's announce one payment, joined when the reference, the account or the person
 * proves it and asked about when only the amount and the minutes agree. Pure: no database, no clock.
 */
import Decimal from "decimal.js";

/** The other side when it is a person: a phone's keyed hash, or the name as the message wrote it. */
export interface PersonKey { phone: string | null; name: string | null }

/** What a new signal is matched on. */
export interface SignalKeys {
  principalEgp?: number | null;
  /** The reading's kind: a reversal or refund undoes a payment and is never the other leg of one. */
  kind?: string | null;
  sourceSlug?: string | null;
  /** The device and the way it arrived ("12:sms:CIB", "12:notification:com.bank.app"). */
  channelKey: string;
  deviceId: number;
  receivedAt: Date;
  textHmac: string;
  direction: "in" | "out" | "internal" | null;
  amount: number;
  currency: string;
  amountEgp: number | null;
  /** The message gave its own time (not the phone's receipt time). */
  timeFromMessage: boolean;
  occurredAt: Date;
  cardSuffix: string | null;
  accountSuffix: string | null;
  merchantKey: string | null;
  referenceHmac: string | null;
  balanceAfter: number | null;
  /** The message or the user's wallets show the account is the user's own. */
  ownAccount: boolean;
  /** Its sender is a way to pay (InstaPay, Fawry), not a bank or a wallet. */
  rail?: boolean;
  /** The message writes its own clock time. */
  statesTime?: boolean;
  person?: PersonKey | null;
  /** Its "shop" is a way to pay (a bank writes FAWRY for any bill paid through it): it names no shop. */
  merchantIsNetwork?: boolean;
}

/** An event already kept for the user, with what its signals said. */
export interface EventKeys {
  principalEgp?: number | null;
  kind?: string | null;
  sourceSlug?: string | null;
  id: number;
  status: string;
  direction: "in" | "out" | "internal" | null;
  amount: number;
  currency: string;
  amountEgp: number | null;
  occurredAt: Date;
  firstReceivedAt: Date;
  cardSuffix: string | null;
  accountSuffix: string | null;
  merchantKey: string | null;
  referenceHmac: string | null;
  balanceAfter: number | null;
  ownAccount: boolean;
  /** The channel that started the event first, then each one that joined it. */
  channels: string[];
  rail?: boolean;
  person?: PersonKey | null;
  merchantIsNetwork?: boolean;
}

/** Another signal of the user with the same text, and the event it went to. */
export interface SameText {
  eventId: number;
  deviceId: number;
  channelKey: string;
  receivedAt: Date;
}

export type MatchRule =
  | "reference"
  | "same_text_other_device"
  | "same_text_again"
  | "payment_network"
  | "cross_channel"
  | "pound_posting"
  | "own_transfer";

export type Match =
  | { type: "merge"; eventId: number; rule: MatchRule }
  /** It may be the payment before it, and nothing proves it either way: kept as its own event, and the user is asked. */
  | { type: "possible_duplicate"; eventId: number }
  | { type: "new" };

const MINUTE = 60_000;
export const MATCH_WINDOWS = {
  reference: 24 * 60 * MINUTE,
  sameTextOtherDevice: 10 * MINUTE,
  sameTextSameChannel: 5 * MINUTE,
  /** An app may post its notification again hours later (marked read, a restart). */
  sameTextAgain: 24 * 60 * MINUTE,
  crossChannel: 5 * MINUTE,
  /** When both messages give their own time and it is the same minute. */
  crossChannelSameMinute: 15 * MINUTE,
  poundPosting: 3 * 24 * 60 * MINUTE,
  ownTransfer: 60 * MINUTE,
  /** InstaPay's message and the bank's: joined on proof, or asked about when only the money agrees. */
  paymentNetwork: 5 * MINUTE,
  paymentNetworkAsk: 15 * MINUTE,
} as const;

const apart = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime());
const sameMinute = (a: Date, b: Date) => Math.floor(a.getTime() / MINUTE) === Math.floor(b.getTime() / MINUTE);

/** Card suffixes agree on their last three digits: some banks write three, some four. */
function cardsAgree(a: string | null, b: string | null): boolean {
  return !a || !b || a.slice(-3) === b.slice(-3);
}

/** Whether two legs carry one principal: the same amount, or the sending one larger by at most InstaPay's fee. */
export function samePrincipal(sent: Decimal, received: Decimal): boolean {
  const extra = sent.minus(received);
  if (extra.isZero()) return true;
  if (extra.isNegative()) return false;
  const fee = Decimal.min(20, Decimal.max(0.5, received.times(0.001)));
  return extra.lessThanOrEqualTo(fee.plus(0.01));
}

const foldName = (name: string) => name.normalize("NFKC").toLowerCase().replace(/[\u064B-\u0652\u0640]/gu, "").replace(/[أإآ]/gu, "ا").replace(/ة/gu, "ه").replace(/ى/gu, "ي")
  .replace(/[^\p{L}\s]/gu, " ").trim().replace(/\s+/gu, " ");
/** Whole words of two letters or more: a masked name ("M*** A***") has none and is compared with nothing. */
const nameWords = (name: string) => foldName(name).split(" ").filter((word) => word.length > 1);
const isArabic = (words: string[]) => /[\u0600-\u06FF]/u.test(words.join(""));

function samePerson(a: PersonKey | null | undefined, b: PersonKey | null | undefined): boolean {
  if (!a || !b) return false;
  if (a.phone && b.phone) return a.phone === b.phone;
  return !!a.name && !!b.name && nameWords(a.name).length > 0 && foldName(a.name) === foldName(b.name);
}

/** Two people for certain. One sender writes a name one way; two senders may shorten it, or write it in the other alphabet. */
function personsDiffer(a: PersonKey | null | undefined, b: PersonKey | null | undefined, oneChannel: boolean): boolean {
  if (!a || !b) return false;
  if (a.phone && b.phone) return a.phone !== b.phone;
  if (!a.name || !b.name) return false;
  if (oneChannel) return foldName(a.name) !== foldName(b.name);
  const [one, other] = [nameWords(a.name), nameWords(b.name)];
  return one.length > 0 && other.length > 0 && isArabic(one) === isArabic(other) && !one.some((word) => other.includes(word));
}

/** Anything that proves two signals are different payments. */
function conflicts(signal: SignalKeys, event: EventKeys): boolean {
  if (!cardsAgree(signal.cardSuffix, event.cardSuffix)) return true;
  if (signal.merchantKey && event.merchantKey && signal.merchantKey !== event.merchantKey) return true;
  const oneChannel = event.channels.includes(signal.channelKey);
  // An event keeps the person as its first message wrote them.
  if (personsDiffer(signal.person, event.person, event.channels[0] === signal.channelKey)) return true;
  // The same account, or one bank's messages, left at two different balances: two moments, two payments.
  const sameAccount =
    (signal.cardSuffix && event.cardSuffix && cardsAgree(signal.cardSuffix, event.cardSuffix)) ||
    (signal.accountSuffix && event.accountSuffix && signal.accountSuffix === event.accountSuffix);
  const sameSender = oneChannel || (!!signal.sourceSlug && signal.sourceSlug === event.sourceSlug);
  if ((sameAccount || sameSender) && signal.balanceAfter !== null && event.balanceAfter !== null && signal.balanceAfter !== event.balanceAfter) return true;
  return false;
}

/** Both sides must say which way the money went: a message whose direction is unknown never joins on a guess. */
function directionsAgree(a: SignalKeys["direction"], b: EventKeys["direction"]): boolean {
  if (!a || !b) return false;
  return a === b || a === "internal" || b === "internal";
}

/** The same money: the same amount in the same currency, or a foreign amount and its pound value within 1.5%. */
function sameMoney(signal: SignalKeys, event: EventKeys): boolean {
  if (signal.currency === event.currency) return signal.amount === event.amount;
  const close = (pounds: number, other: number | null) => other !== null && Math.abs(pounds - other) <= pounds * 0.015;
  if (signal.currency === "EGP") return close(signal.amount, event.amountEgp);
  if (event.currency === "EGP") return close(event.amount, signal.amountEgp);
  return false;
}

/** The digits of one account however many of them each message writes, and whether it calls it a card or an account. */
function digitsAgree(signal: SignalKeys, event: EventKeys): boolean {
  const tails = (keys: SignalKeys | EventKeys) => [keys.cardSuffix, keys.accountSuffix].filter((tail): tail is string => !!tail && tail.length >= 3);
  return tails(signal).some((a) => tails(event).some((b) => {
    const size = Math.min(4, a.length, b.length);
    return a.slice(-size) === b.slice(-size);
  }));
}

/**
 * A payment network's message against the bank's: the same payment, maybe the same, or not. Each payment takes one
 * message of each channel, so two transfers of one amount announced twice each stay two.
 */
function networkVerdict(said: SignalKeys, kept: EventKeys): "same" | "maybe" | null {
  const signal = said.merchantIsNetwork ? { ...said, merchantKey: null } : said;
  const event = kept.merchantIsNetwork ? { ...kept, merchantKey: null } : kept;
  if (!!signal.rail === !!event.rail || event.channels.includes(signal.channelKey)) return null;
  if (!signal.direction || signal.direction !== event.direction || !bothMovements(signal, event) || signal.kind === "fee" || event.kind === "fee") return null;
  const pounds = (keys: SignalKeys | EventKeys) => keys.principalEgp ?? (keys.currency === "EGP" ? keys.amount : keys.amountEgp);
  const [here, there] = [pounds(signal), pounds(event)];
  if (here === null || there === null) return null;
  const [network, bank] = signal.rail ? [here, there] : [there, here];
  if (!(signal.direction === "out" ? samePrincipal(new Decimal(bank), new Decimal(network)) : here === there)) return null;

  const gap = apart(signal.receivedAt, event.firstReceivedAt);
  const conflict = conflicts(signal, event) || (!!signal.accountSuffix && !!event.accountSuffix && !digitsAgree(signal, event));
  const oneReference = !!signal.referenceHmac && signal.referenceHmac === event.referenceHmac;
  if (oneReference && !conflict && gap <= MATCH_WINDOWS.reference) return "same";
  const twoReferences = !!signal.referenceHmac && !!event.referenceHmac && !oneReference;
  const shopAndPerson = (!!signal.merchantKey && !!event.person) || (!!signal.person && !!event.merchantKey);
  if (!conflict && !twoReferences && !shopAndPerson && gap <= MATCH_WINDOWS.paymentNetwork
    && (digitsAgree(signal, event) || samePerson(signal.person, event.person))) return "same";
  if ((conflict && !oneReference) || ["dismissed", "deleted"].includes(event.status)) return null;
  return gap <= MATCH_WINDOWS.paymentNetworkAsk ? "maybe" : null;
}

const UNDOES = new Set(["reversal", "refund"]);
/** A transfer's two legs are both movements; money coming back is a different event even with the same reference. */
const bothMovements = (signal: SignalKeys, event: EventKeys) => !UNDOES.has(signal.kind ?? "") && !UNDOES.has(event.kind ?? "");

export function matchSignal(signal: SignalKeys, events: EventKeys[], sameText: SameText[], strict = false): Match {
  const byAge = [...events].sort((a, b) => a.firstReceivedAt.getTime() - b.firstReceivedAt.getTime());
  const sameSource = (event: EventKeys) => !!signal.sourceSlug && signal.sourceSlug === event.sourceSlug;
  const strictMoney = (event: EventKeys) => signal.principalEgp != null && event.principalEgp != null ? signal.principalEgp === event.principalEgp : signal.currency === event.currency ? signal.amount === event.amount
    : signal.currency === "EGP" ? signal.amount === event.amountEgp : event.currency === "EGP" && event.amount === signal.amountEgp;
  const balanceProof = (event: EventKeys) => sameSource(event) && signal.balanceAfter !== null && signal.balanceAfter === event.balanceAfter
    && (!signal.referenceHmac || !event.referenceHmac || signal.referenceHmac === event.referenceHmac)
    && ((!!signal.cardSuffix && !!event.cardSuffix && cardsAgree(signal.cardSuffix, event.cardSuffix)) || (!!signal.accountSuffix && signal.accountSuffix === event.accountSuffix))
    && signal.direction === event.direction && strictMoney(event) && !conflicts(signal, event);

  // Same-account same-balance evidence is stronger than channel similarity. Never collapse on amount/time alone:
  // across channels the same money must also name the same card, account or merchant (decision 0049).
  const corroborated = (event: EventKeys) => (!signal.sourceSlug || !event.sourceSlug || sameSource(event))
    && (!signal.referenceHmac || !event.referenceHmac || signal.referenceHmac === event.referenceHmac)
    && ((!!signal.cardSuffix && !!event.cardSuffix && cardsAgree(signal.cardSuffix, event.cardSuffix))
      || (!!signal.accountSuffix && signal.accountSuffix === event.accountSuffix)
      || (!!signal.merchantKey && signal.merchantKey === event.merchantKey))
    && directionsAgree(signal.direction, event.direction) && strictMoney(event) && !conflicts(signal, event);
  if (strict) {
    const repeated = byAge.find((event) => balanceProof(event) && apart(signal.receivedAt, event.firstReceivedAt) <= MATCH_WINDOWS.crossChannel);
    if (repeated) return { type: "merge", eventId: repeated.id, rule: "cross_channel" };
    const ownLeg = byAge.find((event) => sameSource(event) && signal.ownAccount && event.ownAccount && signal.referenceHmac
      && signal.referenceHmac === event.referenceHmac && signal.direction !== event.direction && bothMovements(signal, event)
      && strictMoney(event) && apart(signal.receivedAt, event.firstReceivedAt) <= MATCH_WINDOWS.ownTransfer);
    if (ownLeg) return { type: "merge", eventId: ownLeg.id, rule: "own_transfer" };
  }

  const announced = byAge.find((event) => networkVerdict(signal, event) === "same");
  if (announced) return { type: "merge", eventId: announced.id, rule: "payment_network" };

  // A channel already on the event may say its payment again in other words, with InstaPay's fee or without it.
  const saidAgain = (event: EventKeys) => {
    if (!event.channels.includes(signal.channelKey)) return false;
    if (strictMoney(event)) return true;
    if (signal.direction !== "out" || signal.currency !== event.currency) return false;
    const [here, there] = [new Decimal(signal.principalEgp ?? signal.amount), new Decimal(event.principalEgp ?? event.amount)];
    return samePrincipal(Decimal.max(here, there), Decimal.min(here, there));
  };

  // 1. The bank's own reference: the same payment, whatever the channel.
  if (signal.referenceHmac) {
    const found = byAge.find(
      (event) =>
        event.referenceHmac === signal.referenceHmac &&
        // A refund or reversal often repeats the payment's reference: it is a new event, linked later, never merged.
        (bothMovements(signal, event) || signal.kind === event.kind) &&
        (strict
          ? ((sameSource(event) && strictMoney(event)) || saidAgain(event)) && directionsAgree(signal.direction, event.direction) && !conflicts(signal, event)
          : sameMoney(signal, event)) &&
        apart(signal.receivedAt, event.firstReceivedAt) <= MATCH_WINDOWS.reference,
    );
    if (found) return { type: "merge", eventId: found.id, rule: "reference" };
  }

  // 2. The same words from another phone of the user's: the same message, received twice.
  const otherDevice = sameText.find(
    (other) => other.deviceId !== signal.deviceId && apart(signal.receivedAt, other.receivedAt) <= MATCH_WINDOWS.sameTextOtherDevice,
  );
  if (otherDevice && (!strict || byAge.some((event) => event.id === otherDevice.eventId && balanceProof(event)))) return { type: "merge", eventId: otherDevice.eventId, rule: "same_text_other_device" };

  // 3. The same words from the same channel. A second payment would leave another balance, or happen at another time:
  //    with either written it is one message seen twice. Without them, the user says: within minutes for any channel,
  //    within the day for an app's notification, which the app may post again (an SMS arrives once).
  const again = sameText.filter((other) => other.channelKey === signal.channelKey && apart(signal.receivedAt, other.receivedAt) <= MATCH_WINDOWS.sameTextAgain)
    .sort((a, b) => apart(signal.receivedAt, a.receivedAt) - apart(signal.receivedAt, b.receivedAt))[0];
  if (again) {
    const soon = apart(signal.receivedAt, again.receivedAt) <= MATCH_WINDOWS.sameTextSameChannel;
    if (signal.balanceAfter !== null || (signal.statesTime && !soon)) return { type: "merge", eventId: again.eventId, rule: "same_text_again" };
    if (soon || signal.channelKey.includes(":notification:")) return { type: "possible_duplicate", eventId: again.eventId };
  }

  // 4. Another channel, the same money, close in time, nothing in conflict, and that channel not on the event yet.
  for (const event of byAge) {
    if (event.channels.includes(signal.channelKey)) continue;
    if (strict && !balanceProof(event) && !corroborated(event)) continue;
    if (!directionsAgree(signal.direction, event.direction) || !sameMoney(signal, event) || conflicts(signal, event)) continue;
    const window =
      signal.timeFromMessage && sameMinute(signal.occurredAt, event.occurredAt) ? MATCH_WINDOWS.crossChannelSameMinute : MATCH_WINDOWS.crossChannel;
    if (apart(signal.receivedAt, event.firstReceivedAt) <= window) return { type: "merge", eventId: event.id, rule: "cross_channel" };
  }

  // 5. The pound posting of a foreign charge still waiting for its pound value: the same card and merchant.
  if (!strict && signal.currency === "EGP" && signal.direction !== "in") {
    const foreign = byAge.find(
      (event) =>
        event.status === "review" &&
        event.currency !== "EGP" &&
        event.amountEgp === null &&
        Boolean(signal.cardSuffix && event.cardSuffix && cardsAgree(signal.cardSuffix, event.cardSuffix)) &&
        Boolean(signal.merchantKey && signal.merchantKey === event.merchantKey) &&
        apart(signal.receivedAt, event.firstReceivedAt) <= MATCH_WINDOWS.poundPosting,
    );
    if (foreign) return { type: "merge", eventId: foreign.id, rule: "pound_posting" };
  }

  // 6. Money leaving one of the user's accounts and arriving in another: one transfer, only when both sides show
  //    the accounts are the user's. "Sent 1000 to a friend" and "received 1000 from someone" stay two.
  if (!strict && signal.ownAccount && (signal.direction === "in" || signal.direction === "out")) {
    const otherLeg = byAge.find(
      (event) =>
        event.ownAccount &&
        bothMovements(signal, event) &&
        event.direction !== null &&
        event.direction !== signal.direction &&
        event.direction !== "internal" &&
        event.currency === signal.currency &&
        event.amount === signal.amount &&
        apart(signal.receivedAt, event.firstReceivedAt) <= MATCH_WINDOWS.ownTransfer,
    );
    if (otherLeg) return { type: "merge", eventId: otherLeg.id, rule: "own_transfer" };
  }

  // 7. InstaPay and the bank within minutes, the same money and nothing that proves it: the user says.
  const perhaps = byAge.find((event) => networkVerdict(signal, event) === "maybe");
  if (perhaps) return { type: "possible_duplicate", eventId: perhaps.id };

  return { type: "new" };
}
