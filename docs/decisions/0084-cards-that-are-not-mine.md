# 0084. A card that is not mine: its messages are ignored by who sent them, and its past goes once, if asked

Status: accepted (owner, 2026-12-19). Replaces item 4 of [0033](0033-capture-access-and-ignore-lists.md) and builds on
[0068](0068-a-card-says-which-messages-are-its.md) and [0069](0069-accounts-from-messages.md).

## Context

A competitor lets a person list "ignored cards": last digits, or a phrase, whose messages are skipped. The owner found
it useful. Our capture already had it (decision 0033), and reading the code on 2026-12-19 found:

- An ignored card was kept as its last three digits for every bank. Ignoring ••1234 also dropped the person's own
  ••5234 at any other bank.
- Every card number in a message was compared, the receiving side too. «تحويل 500 من حسابك ••5678 الى بطاقة ••1234»
  was dropped when ••1234 was ignored, though it is the person's own money leaving.
- Both drops are silent: nothing of an ignored message is kept, so nobody could notice.
- Since decision 0069 the first payment of a card makes its account. A family member's or a work card's payments then
  count in the person's totals, budgets, reports and the AI Center's answers. «مش حسابي، امسحه» deleted that account,
  but its messages kept being recorded, with no account.
- Ignoring touched nothing already recorded, the app could not add a phrase (the server accepted one), and nothing
  showed that a rule worked or what it hid.

## Decision

1. **A card that is not mine is named the way accounts are.** A rule names who sent the message (a catalog source, or
   an unknown sender id folded as `wallet_sender` is), and then either the card's or account's last digits as the bank
   writes them (3 or 4), or a word or phrase, or nothing (every message of that sender). A rule may say "any bank".
   - Rules stay `capture_markers` rows: `ignore_card` and `ignore_phrase`, the value `<sender>|<digits or phrase>`,
     where `<sender>` is the slug, `s:<folded sender id>`, or `*` for any bank. Values from before, without `|`, are
     read as "any bank".
   - Digits are compared as account digits are (`sameDigits`): on four when both sides have four, else on three.
   - Two columns count what each rule hid: `hits` and `last_hit_at`. No text of the message is kept.
2. **Ignoring is decided in two places.**
   - At intake, before anything is kept or read: a phrase, or a whole sender, drops the message. Digits drop it only
     when every card or account number the message names belongs to an ignored card.
   - After the model reads it: the account the movement belongs to (the paying side for money out, the receiving side
     for money in) is an ignored card. The signal is deleted, its job ends `user_ignored`, and nothing is recorded.
   - So money the person sends to an ignored card, or receives from one, is still recorded as theirs.
3. **The person says "not mine" where they meet the card**, and is asked once what to do with what was recorded:
   - an account's page, including the card shown for an account made from messages («مش حسابي»);
   - a transaction that came from a bank message, also while it asks «من أنهي حساب؟»;
   - the bank messages settings, by digits or by a phrase, each with the bank or "any bank".
   - When rows were recorded from that card, one sheet shows how many and how much went out, and offers «امسحها هي
     والحساب» or «سيبها». Removing deletes each row through the ledger writer, then the account. Keeping leaves both
     and marks the account looked at. A phrase alone cannot find past rows: bank text never enters the ledger.
   - The sheet warns that a supplementary card the person pays for is their own money and should not be ignored.
4. **Safety.** A rule is refused when it would hide the person's own messages: digits another of their accounts of
   the same sender holds, or a whole sender another of their accounts is tied to. A rule for every message of a
   sender needs that sender. At most 30 rules; removing past rows is limited to 500 at once.
5. **Undo.** Every rule can be removed from the settings («بطّل تتجاهله»). Messages ignored until then do not come
   back: nothing of them was kept.

## Consequences

- A family, work or parent's card on the person's phone stays out of their money, and its past can go in one step.
- A message whose card numbers are all ignored but whose movement is the person's (a third number the reader did
  not see) is dropped at intake. It needs a message that names only ignored cards and moves the person's money.
- An iPhone whose two shortcuts both catch one SMS counts it twice in `hits`.
- Builds before this one list rules by their value only, and still add "any bank" digits.
