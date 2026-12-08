# 0068. A card says which bank messages are its own

Status: accepted (owner, 2026-12-08). Extends [0063](0063-accounts-and-own-moves.md)'s wallet choice and
replaces the wallet form's list of kinds.

## Context

The owner tested the iPhone build on 2026-12-08:

- Bank messages reached the wrong card, or none.
- Adding a card meant picking one of ten "kinds" (Visa, Vodafone Cash, InstaPay, CIB, NBE, Banque Misr, QNB, Fawry,
  Orange Cash, Etisalat Cash). The kind decided only the card's icon. It did not say which messages belong to the card.

A message is matched to a wallet by its bank (`capture_source_slug`) and its last digits ([0063](0063-accounts-and-own-moves.md)).
Until now a wallet learned its bank only from a capture offer, or from the person answering «من أنهي حساب؟» once.

Two cards of one bank whose messages carry no digits could not be told apart. Two such cases:

- a CIB Platinum card next to a CIB debit card;
- a credit card whose messages say "Credit" and nothing else.

The owner asked for a mark set when the card is made: the last four digits where the bank writes them, otherwise a
word only that card's messages carry. The owner also asked to keep one iPhone shortcut per amount word (جم, EGP, جنيه, ج.م),
picked by the person, rather than one shortcut for all four.

## Decision

1. **The card form asks how its messages are told apart.** The form asks three things, in a section of its own:
   - who sends them: a bank or wallet from `capture.sources`, with the phone's own messaging apps left out;
   - the last four digits, if the bank writes them;
   - a word only this card's messages carry.

   The source replaces the list of kinds, and the card's look (`provider`) follows from the source. `wallet.createWallet`
   and `wallet.updateWallet` take `captureSourceSlug` (an active catalog slug, or null) and `captureMark`.
   `updateWallet` also takes `provider`. The card page has a row that shows the link, or invites the person to make one.
2. **The mark is kept like the balance type.** It is a `capture_markers` row of kind `wallet_mark`, with the value
   `<walletId>:<folded word>`. So no schema change is needed.
   - A word every bank message carries is refused with a message: currency words, «تم», «خصم», "card" and the like.
   - Deleting the card removes its mark. "Delete what capture keeps" keeps it, as it keeps the balance type.
3. **The mark is looked for at intake, while the text is whole.** `markedWallet` folds the message and finds the one
   wallet whose mark it carries. Only that wallet's id is kept in the reading (`markedWalletId`), never the text.
   - `chooseWallet` puts that wallet first, before the bank and digits.
   - A mark that two wallets match decides nothing.
   - A wallet tied only by a mark is not a "loose" wallet that triggers the «من أنهي حساب؟» question.
   - A message that only gives a balance moves the marked wallet even without digits.
4. **One iPhone shortcut per word stays.** The setup screen shows a line of the kind of message each word catches. It
   lists the iOS 27 steps: Automation on, Confirm Before Run off, and Allow Running When Locked.
   - iOS 26.5 removed the Notify When Run switch, so one automation's "Running…" banner cannot be turned off.
   - The screen explains the one way left: turning off every Shortcuts notification from Screen Time. SmartSpend's own
     line still says when a message could not be read.

## Consequences

- A person with two cards of one bank whose messages carry no digits can still have each message land on its card.
- A mark is a plain substring of the folded message, so a word that appears in a merchant's name also matches. The
  form asks for a word only that card's messages carry, and the person chooses it.
- Wallets made before this keep their kind until their bank is chosen in the form.
