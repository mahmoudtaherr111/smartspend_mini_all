# 0067. A card's balance moves with its transactions, and bank messages leave the record tab

Status: accepted (owner, 2026-12-08). Changes how [0047](0047-post-save-feedback-and-explicit-wallet-semantics.md)
treats a wallet balance; keeps its rule that credit is not cash.

## Context

The owner tested the phone builds on 2026-12-08 and reported three things.

- A card that read 100 still read 100 after a 1,000 electricity bill and a 50 transfer were recorded on it. A
  balance was "what the user entered or a bank message said, not a running total", so it only changed when retyped.
- The record tab carried a large «رسايل البنك» box listing every message with its state («اتسجلت», «اتشالت») and an
  undo, above the person's own transactions. The /swarm plan had asked for what "shows on the screen" to go; only the
  question form inside it had been removed.
- The More tab spent its first screen on the bank messages card even after setup was done.

A card page also opened on a balance-type dropdown («مش محدد، نقدي أو محفظة، حساب بنكي، بطاقة خصم، بطاقة ائتمان»)
that the owner read as noise.

## Decision

1. A card's balance now is its last known balance moved by every confirmed transaction on it after that balance's
   time (`api/services/wallet-balance-now.ts`). A bank message that states the balance resets it, as before; the
   message's own payment shares its time and is not counted twice. A balance of unknown age is left as it is.
   Every reader goes through the same function: `wallet.getWallets` (`currentBalance`, `balanceMoved`, while
   `balance` stays the last known one), the AI Center's and the voice assistant's wallet summary, and the money left
   before payday on the commitments screen.
2. Credit stays out of cash (0047): only a card the person marked as credit is left out of totals. When nobody picked a
   type, the app shows one guessed from the card (a mobile wallet holds cash, a bank's account is a bank account, a
   card is a debit card); the guess never changes a total. The choice is a row that opens a short list.
3. The record tab shows no list of bank messages. A message recorded while the app is open shows as a notice for six
   seconds; a tap opens the card it landed on, or the transaction when it still needs an answer or has no card. One
   line stays only while the newest message could not be read or is late. The full list, with undo, is the bank
   messages page, reached from each card's page and from More.
4. Once capture runs in automatic mode, More shows one row («رسايل البنك · شغّالة») that opens that page, which holds
   the list and every setting. The full card stays while setup needs the person.

## Consequences

- People never retype a balance after paying; the app, the AI Center and the voice assistant tell the same number.
- A transaction recorded on the wrong card moves the wrong balance until it is moved; the transaction's card is
  editable as before.
- A message that arrives while the app is closed is announced only by the phone's own notification (Android) or the
  shortcut's (iPhone), not again when the app opens.
