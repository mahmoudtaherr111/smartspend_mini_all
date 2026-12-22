# 0090. The model says which number is the person's card or account

Status: accepted (owner, 2026-12-22: "the logic must be general, not built for our case"). Completes
[0049](0049-one-capture-path-model-decides.md) and feeds the account choice of
[0063](0063-accounts-and-own-moves.md) and [0069](0069-accounts-from-messages.md).

## Context

The first real Vodafone Cash transfer on an Android phone was recorded, but not on the person's Vodafone Cash account.
The message says "رصيد حسابك فى فودافون كاش" and, two lines later, "رقم العملية" with twelve digits. The code took any
long number for an account when a word like "حساب" stood within a hundred characters before it. The operation's number is
new in every message, so every message looked like an unknown account and asked «من أنهي حساب؟», and an answer would
have taught the account a wrong number.

The model already decided everything else a message means. Whose number it is was the one judgement left to word lists
and distances, and no list covers how every bank, wallet and shop names an operation: some give it no name at all.

## Decision

1. **The model names the number** (`ownAccount`, prompt `sms-v6`): the marker or label of the person's own card or
   account, or null when the message writes none. It still never sees or writes the digits.
2. **A hidden number reaches the model under a neutral name.** The redactor masks a bare long number as `[ACCOUNT_1]`
   and a leftover one as `[REF_1]`: guesses the model believed. Both are shown as `[NUMBER_1]`.
3. **The code keeps it honest without reading words**: the number must be in the message, must not be money (the
   amount, the fee, the balance, anything with a currency), and must be digits. One word of grammar is held: in money
   sent, the number after "to" is the receiver's (a fallback model took it for the sender's card, twice out of twice).
4. **A card tail the message writes as one is never lost.** When the model names none, "****7723" or "ending 7723" on
   the paying side still counts. A bare long number never does.
5. **Words are read only where the model has not answered**: the ignore rules at intake, and a reply without the field.
   There a long number counts only when its own words name it, and never after a reference label.

An account that is not named costs one question at most; a wrong one makes accounts that do not exist. So doubt is null.

## Consequences

- A new bank, or new wording, needs no code.
- The reply has one more field; the prompt is about 200 tokens longer.
- The measure is two sets of invented messages beside the frozen 60: `api/qa/fixtures/capture-own-account-v1.json` (33,
  used while writing the prompt) and `api/qa/fixtures/capture-own-account-v2.json` (14, written after it). Results are in
  `docs/systems/bank-messages.md`.
