# 0095. A way to pay is not a second bank, and proof of a repeat is written in the message

Status: accepted (2026-12-24). Extends [0029](0029-one-payment-one-event.md) and [0049](0049-one-capture-path-model-decides.md).

## Context

One InstaPay transfer is announced by InstaPay and by the bank, under two sources. The same notification may be posted
by its app more than once. And two different payments of one amount may share a hotline, an account number or a date.
Joining too little counts money twice; joining too much loses a payment without anyone noticing.

## Decision

1. **A reference is what the message calls one.** Only a number right after a reference word identifies the operation.
   Dates and clock times are never hidden as numbers. Signals never join, whatever they share, when the person, the
   shop or the balance differs.
2. **A payment network pairs with a bank.** A source of kind `payment_network` and any other sender are one payment when
   they share the reference within a day, or the account's digits or the person within five minutes, with one direction
   and one amount (InstaPay's folded fee apart). The bank's account wins. Each event takes one message of each channel, so
   two transfers of one amount stay two.
   A bank that writes the network itself as the shop ("FAWRY") names no shop. A channel already on a payment that says it
   again with the same reference is that payment.
3. **No proof, no guess.** When only the money (InstaPay's folded fee apart) and fifteen minutes agree, the second waits as a possible duplicate and is
   not counted until the person answers.
4. **The same words again** from one channel are one message when they state a balance, or a clock time that has passed.
   Otherwise the person is asked: within five minutes for an SMS, within a day for an app's notification.
5. **A one-time code is recognised by what names the number**, not by a warning. A payment that tells the person to
   keep a secret is kept, whatever branch or machine number it carries. Drops are counted per bank, with nothing of the message.

## Consequences

- Two identical purchases within a day from an app whose messages give neither balance nor time ask one question.
- The windows and the word lists in `handsOverCode` hold for any bank; they name codes and money, never a bank's template.
