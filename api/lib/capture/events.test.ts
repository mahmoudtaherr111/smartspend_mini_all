import { describe, expect, it } from "vitest";
import { matchSignal, type EventKeys, type SignalKeys } from "./events";

const at = (minute: number) => new Date(Date.UTC(2026, 9, 20, 10, minute));

const signal = (overrides: Partial<SignalKeys> = {}): SignalKeys => ({
  channelKey: "1:sms:CIB",
  deviceId: 1,
  receivedAt: at(0),
  textHmac: "text-a",
  direction: "out",
  amount: 50,
  currency: "EGP",
  amountEgp: 50,
  timeFromMessage: false,
  occurredAt: at(0),
  cardSuffix: "1234",
  accountSuffix: null,
  merchantKey: "costa",
  referenceHmac: null,
  balanceAfter: null,
  ownAccount: false,
  ...overrides,
});

const event = (id: number, overrides: Partial<EventKeys> = {}): EventKeys => ({
  id,
  status: "review",
  direction: "out",
  amount: 50,
  currency: "EGP",
  amountEgp: 50,
  occurredAt: at(0),
  firstReceivedAt: at(0),
  cardSuffix: "1234",
  accountSuffix: null,
  merchantKey: "costa",
  referenceHmac: null,
  balanceAfter: null,
  ownAccount: false,
  channels: ["1:sms:CIB"],
  ...overrides,
});

describe("one payment, one event", () => {
  it("does not merge automatic readings on amount/time alone, nor on conflicting references", () => {
    const next = signal({ sourceSlug: "cib", channelKey: "1:notification:cib", receivedAt: at(1), cardSuffix: null, merchantKey: null });
    expect(matchSignal(next, [event(7, { sourceSlug: "cib", cardSuffix: null, merchantKey: null })], [], true)).toEqual({ type: "new" });
    // The same card and merchant from the other channel minutes later is the same payment (decision 0049).
    expect(matchSignal({ ...next, cardSuffix: "1234", merchantKey: "costa" }, [event(7, { sourceSlug: "cib" })], [], true)).toEqual({ type: "merge", eventId: 7, rule: "cross_channel" });
    // A channel the event already has is a second payment, never the same one again.
    expect(matchSignal({ ...next, cardSuffix: "1234", merchantKey: "costa" }, [event(7, { sourceSlug: "cib", channels: ["1:notification:cib"] })], [], true)).toEqual({ type: "new" });
    expect(matchSignal({ ...next, balanceAfter: 900, referenceHmac: "new-ref" }, [event(7, { sourceSlug: "cib", balanceAfter: 900, referenceHmac: "old-ref" })], [], true)).toEqual({ type: "new" });
  });
  it("uses exact same-account balance evidence for automatic cross-channel repeats", () => {
    expect(matchSignal(signal({ sourceSlug: "cib", balanceAfter: 900, channelKey: "1:notification:cib" }), [event(7, { sourceSlug: "cib", balanceAfter: 900 })], [], true)).toMatchObject({ type: "merge", eventId: 7 });
    expect(matchSignal(signal({ sourceSlug: "cib", balanceAfter: 900, channelKey: "1:notification:cib" }), [event(7, { sourceSlug: "other", balanceAfter: 900 })], [], true)).toEqual({ type: "new" });
  });
  it("does not merge a refund sharing a reference with its purchase or accept approximate FX values", () => {
    const previous = event(7, { sourceSlug: "cib", referenceHmac: "same-ref" });
    expect(matchSignal(signal({ sourceSlug: "cib", direction: "in", referenceHmac: "same-ref", channelKey: "1:notification:cib" }), [previous], [], true)).toEqual({ type: "new" });
    expect(matchSignal(signal({ sourceSlug: "cib", referenceHmac: "same-ref", currency: "USD", amount: 1, amountEgp: 49.5 }), [previous], [], true)).toEqual({ type: "new" });
  });
  it("joins the bank's SMS and its app's notification of the same payment", () => {
    const fromApp = signal({ channelKey: "1:notification:com.cib.app", receivedAt: at(1) });
    expect(matchSignal(fromApp, [event(7)], [])).toEqual({ type: "merge", eventId: 7, rule: "cross_channel" });
  });

  it("keeps two coffees of the same price from the same channel apart", () => {
    const second = signal({ receivedAt: at(2), textHmac: "text-b" });
    expect(matchSignal(second, [event(7)], [])).toEqual({ type: "new" });
  });

  it("asks when the same channel says exactly the same thing twice within minutes", () => {
    const again = signal({ receivedAt: at(2) });
    const sameText = [{ eventId: 7, deviceId: 1, channelKey: "1:sms:CIB", receivedAt: at(0) }];
    expect(matchSignal(again, [event(7)], sameText)).toEqual({ type: "possible_duplicate", eventId: 7 });
  });

  it("treats the same words from the user's other phone as the same message", () => {
    const otherPhone = signal({ channelKey: "2:sms:CIB", deviceId: 2, receivedAt: at(3) });
    const sameText = [{ eventId: 7, deviceId: 1, channelKey: "1:sms:CIB", receivedAt: at(0) }];
    expect(matchSignal(otherPhone, [event(7)], sameText)).toMatchObject({ type: "merge", eventId: 7, rule: "same_text_other_device" });
  });

  it("gives each of two coffees its own app notification, in order", () => {
    const events = [event(7), event(8, { firstReceivedAt: at(2) })];
    const firstPush = signal({ channelKey: "1:notification:com.cib.app", receivedAt: at(3) });
    expect(matchSignal(firstPush, events, [])).toMatchObject({ eventId: 7 });
    events[0].channels.push("1:notification:com.cib.app");
    expect(matchSignal(firstPush, events, [])).toMatchObject({ eventId: 8 });
  });

  it("never joins across a different card, merchant or balance", () => {
    const fromApp = { channelKey: "1:notification:com.cib.app", receivedAt: at(1) };
    expect(matchSignal(signal({ ...fromApp, cardSuffix: "9999" }), [event(7)], [])).toEqual({ type: "new" });
    expect(matchSignal(signal({ ...fromApp, merchantKey: "starbucks" }), [event(7)], [])).toEqual({ type: "new" });
    expect(matchSignal(signal({ ...fromApp, balanceAfter: 900 }), [event(7, { balanceAfter: 950 })], [])).toEqual({ type: "new" });
  });

  it("compares a three-digit card suffix with a four-digit one", () => {
    const fromApp = signal({ channelKey: "1:notification:com.cib.app", receivedAt: at(1), cardSuffix: "234" });
    expect(matchSignal(fromApp, [event(7)], [])).toMatchObject({ type: "merge", eventId: 7 });
  });

  it("joins on the bank's reference whatever the channel and the delay", () => {
    const late = signal({ channelKey: "1:notification:com.instapay", receivedAt: at(90), referenceHmac: "ref-1", merchantKey: null });
    expect(matchSignal(late, [event(7, { referenceHmac: "ref-1" })], [])).toEqual({ type: "merge", eventId: 7, rule: "reference" });
  });

  it("waits longer when both messages give the same minute", () => {
    const late = signal({ channelKey: "1:notification:com.cib.app", receivedAt: at(12), timeFromMessage: true, occurredAt: at(0) });
    expect(matchSignal(late, [event(7)], [])).toMatchObject({ type: "merge", rule: "cross_channel" });
    expect(matchSignal({ ...late, timeFromMessage: false }, [event(7)], [])).toEqual({ type: "new" });
  });

  it("takes a foreign charge's pound posting into it", () => {
    const foreign = event(7, { currency: "USD", amount: 20, amountEgp: null, merchantKey: "openai chatgpt subscr" });
    const pounds = signal({ amount: 1010.5, amountEgp: 1010.5, receivedAt: at(600), merchantKey: "openai chatgpt subscr", channelKey: "1:notification:com.cib.app" });
    expect(matchSignal(pounds, [foreign], [])).toEqual({ type: "merge", eventId: 7, rule: "pound_posting" });
  });

  it("joins a transfer between the user's own accounts, and only then", () => {
    const out = event(7, { direction: "out", amount: 1000, ownAccount: true, merchantKey: null, cardSuffix: null });
    const arrived = signal({ direction: "in", amount: 1000, amountEgp: 1000, ownAccount: true, merchantKey: null, cardSuffix: null, receivedAt: at(20), channelKey: "1:sms:NBE" });
    expect(matchSignal(arrived, [out], [])).toEqual({ type: "merge", eventId: 7, rule: "own_transfer" });
    expect(matchSignal({ ...arrived, ownAccount: false }, [out], [])).toEqual({ type: "new" });
  });

  it("never takes a reversal or refund as the other leg of an own transfer", () => {
    const out = event(7, { direction: "out", amount: 1000, ownAccount: true, merchantKey: null, cardSuffix: null, kind: "transfer_out",
      referenceHmac: "ref-9", sourceSlug: "cib" });
    const back = signal({ direction: "in", amount: 1000, amountEgp: 1000, principalEgp: 1000, ownAccount: true, merchantKey: null, cardSuffix: null,
      receivedAt: at(20), channelKey: "1:sms:CIB", referenceHmac: "ref-9", sourceSlug: "cib", kind: "reversal" });
    expect(matchSignal(back, [{ ...out, principalEgp: 1000 }], [], true)).toEqual({ type: "new" });
    expect(matchSignal({ ...back, kind: "refund" }, [out], [])).toEqual({ type: "new" });
    expect(matchSignal({ ...back, kind: "transfer_in" }, [{ ...out, principalEgp: 1000 }], [], true)).toEqual({ type: "merge", eventId: 7, rule: "own_transfer" });
  });

  it("never joins on a reference when the person, the shop or the balance is another", () => {
    const transfer = { sourceSlug: "cib", cardSuffix: null, merchantKey: null, referenceHmac: "ref-1" };
    const before = event(7, { ...transfer, person: { phone: null, name: "Ahmed Samir" }, balanceAfter: 900 });
    const next = signal({ ...transfer, receivedAt: at(35), person: { phone: null, name: "Ahmed Samir" }, balanceAfter: 900 });
    expect(matchSignal(next, [before], [], true)).toEqual({ type: "merge", eventId: 7, rule: "reference" });
    expect(matchSignal({ ...next, person: { phone: null, name: "Mona Adel" } }, [before], [], true)).toEqual({ type: "new" });
    expect(matchSignal({ ...next, balanceAfter: 850 }, [before], [], true)).toEqual({ type: "new" });
    expect(matchSignal({ ...next, merchantKey: "metro" }, [event(7, { ...transfer, merchantKey: "costa" })], [], true)).toEqual({ type: "new" });
  });

  describe("InstaPay's message and the bank's", () => {
    const bank = (overrides: Partial<EventKeys> = {}) => event(7, { sourceSlug: "cib", cardSuffix: null, accountSuffix: "12345678", merchantKey: null, kind: "transfer_out", person: { phone: null, name: "Mona Adel" }, ...overrides });
    const instapay = (overrides: Partial<SignalKeys> = {}) => signal({ sourceSlug: "instapay", rail: true, channelKey: "1:notification:instapay", receivedAt: at(1), cardSuffix: null, merchantKey: null, kind: "transfer_out", ...overrides });
    const joined = { type: "merge", eventId: 7, rule: "payment_network" };

    it("are one payment when the reference, the account or the person says so", () => {
      expect(matchSignal(instapay({ accountSuffix: "5678" }), [bank()], [], true)).toEqual(joined);
      expect(matchSignal(instapay({ person: { phone: null, name: "MONA ADEL" } }), [bank()], [], true)).toEqual(joined);
      expect(matchSignal(instapay({ referenceHmac: "r", receivedAt: at(40), person: { phone: null, name: "منى عادل" } }), [bank({ referenceHmac: "r" })], [], true)).toEqual(joined);
      // The bank folds InstaPay's fee into its amount.
      expect(matchSignal(instapay({ accountSuffix: "5678" }), [bank({ amount: 50.5, amountEgp: 50.5 })], [], true)).toEqual(joined);
      // InstaPay first, then the bank.
      expect(matchSignal(signal({ sourceSlug: "cib", accountSuffix: "5678", cardSuffix: null, merchantKey: null, receivedAt: at(1) }),
        [bank({ sourceSlug: "instapay", rail: true, channels: ["1:notification:instapay"] })], [], true)).toEqual(joined);
    });

    it("are asked about when nothing but the amount and the minutes agree", () => {
      expect(matchSignal(instapay(), [bank()], [], true)).toEqual({ type: "possible_duplicate", eventId: 7 });
      expect(matchSignal(instapay({ accountSuffix: "5678", referenceHmac: "a" }), [bank({ referenceHmac: "b" })], [], true)).toEqual({ type: "possible_duplicate", eventId: 7 });
      expect(matchSignal(instapay({ receivedAt: at(20) }), [bank()], [], true)).toEqual({ type: "new" });
    });

    it("are asked about when the bank folded the fee into its amount, whichever came first", () => {
      const asked = { type: "possible_duplicate", eventId: 7 };
      const nobody = { person: null, amount: 50.5, amountEgp: 50.5 };
      expect(matchSignal(instapay({ person: { phone: null, name: "Mona Adel" } }), [bank(nobody)], [], true)).toEqual(asked);
      expect(matchSignal(signal({ sourceSlug: "cib", accountSuffix: "5678", cardSuffix: null, merchantKey: null, receivedAt: at(1), ...nobody }),
        [bank({ sourceSlug: "instapay", rail: true, accountSuffix: null, channels: ["1:notification:instapay"] })], [], true)).toEqual(asked);
      expect(matchSignal(instapay({ referenceHmac: "a", person: { phone: null, name: "Mona Adel" } }), [bank({ amount: 50.5, amountEgp: 50.5, referenceHmac: "b" })], [], true)).toEqual(asked);
      // More than the fee is another payment.
      expect(matchSignal(instapay(), [bank({ ...nobody, amount: 53, amountEgp: 53 })], [], true)).toEqual({ type: "new" });
    });

    it("are compared without the shop when the bank writes the network as the shop", () => {
      const fawry = (overrides: Partial<SignalKeys> = {}) => instapay({ sourceSlug: "fawry", channelKey: "1:notification:fawry", kind: "bill_payment", merchantKey: "vodafone", ...overrides });
      const card = bank({ kind: "card_purchase", person: null, accountSuffix: null, cardSuffix: "1234", merchantKey: "fawry", merchantIsNetwork: true });
      expect(matchSignal(fawry(), [card], [], true)).toEqual({ type: "possible_duplicate", eventId: 7 });
      expect(matchSignal(fawry({ cardSuffix: "1234" }), [card], [], true)).toEqual({ type: "merge", eventId: 7, rule: "payment_network" });
      expect(matchSignal(fawry(), [{ ...card, merchantKey: "metro", merchantIsNetwork: false }], [], true)).toEqual({ type: "new" });
    });

    it("stay one payment when either says it again in other words with the same reference", () => {
      const joinedEvent = bank({ referenceHmac: "r", amount: 50.5, amountEgp: 50.5, channels: ["1:sms:CIB", "1:notification:instapay"], person: { phone: null, name: "منى عادل" } });
      const again = instapay({ referenceHmac: "r", receivedAt: at(3), person: { phone: null, name: "Mona Adel" } });
      expect(matchSignal(again, [joinedEvent], [], true)).toEqual({ type: "merge", eventId: 7, rule: "reference" });
      expect(matchSignal({ ...again, amount: 60, amountEgp: 60 }, [joinedEvent], [], true)).toEqual({ type: "new" });
      expect(matchSignal({ ...again, kind: "reversal" }, [joinedEvent], [], true)).toEqual({ type: "new" });
    });

    it("stay two payments for another account, person, direction, amount or a payment already announced on both", () => {
      expect(matchSignal(instapay({ accountSuffix: "9999" }), [bank()], [], true)).toEqual({ type: "new" });
      expect(matchSignal(instapay({ person: { phone: null, name: "Karim Fathy" } }), [bank()], [], true)).toEqual({ type: "new" });
      expect(matchSignal(instapay({ direction: "in", kind: "transfer_in", accountSuffix: "5678" }), [bank()], [], true)).toEqual({ type: "new" });
      expect(matchSignal(instapay({ amount: 60, amountEgp: 60, accountSuffix: "5678" }), [bank()], [], true)).toEqual({ type: "new" });
      expect(matchSignal(instapay({ accountSuffix: "5678" }), [bank({ channels: ["1:sms:CIB", "1:notification:instapay"] })], [], true)).toEqual({ type: "new" });
    });
  });

  it("takes an app's notification posted again as the same message, or asks, but never records it a second time", () => {
    const app = "1:notification:cib";
    const words = [{ eventId: 7, deviceId: 1, channelKey: app, receivedAt: at(0) }];
    const again = signal({ channelKey: app, sourceSlug: "cib", receivedAt: at(6) });
    const first = event(7, { sourceSlug: "cib", channels: [app] });
    expect(matchSignal(again, [first], words, true)).toEqual({ type: "possible_duplicate", eventId: 7 });
    expect(matchSignal({ ...again, balanceAfter: 900 }, [first], words, true)).toEqual({ type: "merge", eventId: 7, rule: "same_text_again" });
    expect(matchSignal({ ...again, statesTime: true }, [first], words, true)).toEqual({ type: "merge", eventId: 7, rule: "same_text_again" });
    // The next day's coffee, and an SMS with the same words hours later, are payments of their own.
    expect(matchSignal({ ...again, receivedAt: at(25 * 60) }, [first], words, true)).toEqual({ type: "new" });
    expect(matchSignal(signal({ receivedAt: at(300) }), [event(7)], [{ ...words[0], channelKey: "1:sms:CIB" }], true)).toEqual({ type: "new" });
  });
});
