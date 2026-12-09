# 0069. Accounts come from messages, and the iPhone is set up one step at a time

Status: accepted (owner, 2026-12-09). Builds on [0061](0061-ready-made-iphone-shortcuts.md),
[0063](0063-accounts-and-own-moves.md) and [0068](0068-a-card-says-which-messages-are-its.md).

## Context

The owner tested the iPhone build on 2026-12-09:

- The setup card in More was long and mixed. It showed the status, three numbered paragraphs with iOS's English
  names inside Arabic sentences, the shortcut rows, a hint, the banner help, the queue and three switches at once.
  Every word's example was the same sentence with the word swapped.
- After setup nothing led to the accounts. Accounts were made by hand, or offered after two payments, and a person
  with a debit card, a credit card and Vodafone Cash had to describe each one before messages landed right.
- The published shortcuts passed the message's text only. On an iPhone the bank is known from the sender alone
  (`admitSignal`), so no message knew its bank. A friend's message holding the word was read by the model. Messages
  carrying no digits, such as Vodafone Cash, never reached their account.
- Checking the code found more gaps. A card whose wallet named its bank but no digits got no wallet and no question.
  Cash kept by hand made every unmatched message ask «من أنهي حساب؟». A credit card's own message «استلمنا سدادك»
  read as money out. ATM withdrawals never raised cash. Moves between two accounts at one bank never paired.
  The form refused three digits. The consent text said names were hidden, but since decision 0049 they are not.

Gemini 4 Neon (High) gave a second view in two rounds, and each of its citations was checked against the code.

## Decision

1. **The shortcuts pass the sender.** Each of the four shortcuts (جم, EGP, جنيه, ج.م) hands the App Intent the
   message, its sender, its word and its version. Version 5, iOS 27. Their links are the defaults in
   `contracts/capture.ts`. A sender written in Arabic letters is a contact's name: the message is ignored as personal.
2. **Accounts are made from messages.** A completed movement that fits no account makes one, inside the placing
   transaction (`api/lib/capture/accounts-from-messages.ts`).
   - It has the sender's name and the last digits, from a catalog bank, wallet or fintech. A sender id the catalog
     does not know makes one too. It is named as the phone wrote it and keyed by its folded form (`wallet_sender`).
     The admin sees those senders in «مرسلين جداد».
   - A way to pay (catalog kind `payment_network`: InstaPay, Fawry, Meeza, Aman, Masary) and a messaging app never
     make an account. InstaPay's own message lands on the one bank account, else it asks.
   - The account starts with the balance type its words show (`cardKindOf`): credit, debit or prepaid card, a bank
     account, or a wallet's cash. It stays marked new (`wallet_auto`) until the person looks at it.
   - One the person deletes is never made again (`no_wallet`).
   - The person's accounts are read again under the lock before one is made, so two messages of one new card make
     one account.
3. **The account choice** (`chooseWallet`) works on keys and has a new order:
   1. the account's word (its mark);
   2. the same key and digits;
   3. an account naming no key, with those digits;
   4. a message with no key and with digits: any account with those digits;
   5. an account of that key with no digits: ask, never guess;
   6. a message with no digits: the one account of that key;
   7. else ask, when an account tied to nothing could be it.

   An account may hold more digits (`wallet_digits`): a debit card joined to its account, a renewed card.
   Answering «من أنهي حساب؟» teaches the sender and the digits. Cash kept by hand never matches and never asks.
4. **A credit card keeps its position.** Its balance is minus what it owes. Purchases push it down and repayments
   bring it back, through the same balance code as every account. The form asks for the limit and what is owed,
   both optional. The app shows «عليك» with «متاح X من Y» under it.
   - A bank message's available credit sets the position when the limit is known (`balanceFromMessage`).
   - Cards saved before keep their old meaning (no `credit_position`) until their debt is given.
   - A card payment's direction comes from the message: the card's own message is money in.
5. **Withdrawals raise cash if the person chose so.** The first withdrawal a message records asks once (`atm_cash`).
   From then on, the ledger writer moves every cash withdrawal or deposit between the card and the cash account. It
   makes «كاش» when there is none. This covers typed and spoken ones too.
6. **The iPhone setup is its own screen** (`IosSetupScreen`), one thing per screen:
   1. consent once, as three promises with the full text behind a link;
   2. the shapes of message, with real examples and several picked at once;
   3. for each word: add, turn on (three numbered pictures), check;
   4. done: each word waits until a message proves it, the person's accounts are the next step, and the banner
      help is optional.

   The pictures are drawn in the app with iOS's words in the iPhone's language (`IosUiLabels`), Arabic where Apple's
   Arabic guide shows them. More shows one row with what is next. The switches stay on the bank messages page.
7. **The account form asks what it is first**: cash, a card (debit, credit or prepaid), a bank account, or a mobile
   wallet. Then it asks the sender (ways to pay hidden) and the digits (3 or 4, with chips of digits already seen).
   The word is behind a link. Joining a debit card to its bank account is offered and optional. An account page can
   join one account into another (`wallet.mergeWallet`).
8. Own moves pair at one bank when they land on two accounts, and across InstaPay's folded fee (0.1%, 0.5 to 20).
   The consent text says which numbers are hidden, at version `2026-12-09`.

## Consequences

- A person who only pays finds their accounts made. They review the kind once, and rarely answer a question after.
- No schema change: the new facts are `capture_markers` rows (`wallet_sender`, `wallet_digits`, `wallet_auto`,
  `wallet_limit`, `credit_position`, `atm_cash`), kept when the person deletes what capture keeps.
- Wallet offers (`capture.walletOffers`) stay for older builds and are nearly always empty now.
- Still to check on a device: whether iOS passes a contact's name or number as the sender (a Latin contact name
  passes as a sender id), and the Arabic labels Apple's guide does not show yet.
