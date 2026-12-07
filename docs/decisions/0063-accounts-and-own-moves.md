# 0063. A wallet knows its bank, an unclear account is asked once, and own moves are paired

Status: accepted.

## Context

A captured payment found its wallet by the last three digits of the card or account, whatever the bank. Two cards at
two banks ending alike landed on no wallet, or on the wrong one, silently; a card of bank B with the digits of a
wallet at bank A moved that wallet's balance. Wallets whose messages carry no digits (Vodafone Cash, InstaPay) never
got a wallet at all. A move between the person's own accounts at two banks was spending plus income: each message
knows only its side, and no model can know that the name on it is the person. A purchase the bank cancelled
(a reversal) was recorded as income.

## Decision

1. A wallet may name its source (`user_wallets.capture_source_slug`, migration 0059). The wallet is chosen by one
   rule (`chooseWallet` in `api/lib/capture/wallet-choice.ts`): the same source and digits; else the same digits on a
   wallet naming no source; else, with no digits, the one wallet of that source. Digits are compared on four when
   both sides have four, else on three. The balance from a message follows the same rule.
2. When no wallet can be chosen while one could be it, the payment is recorded without a wallet and marked
   (`walletPending`, `needsWallet`): the app asks «من أنهي حساب؟» inside the transaction. The answer goes through the
   ledger writer and teaches that wallet the payment's source and digits, so it is asked once.
3. Capture offers a wallet for a source whose messages carry no digits after two payments, and every accepted offer
   names its source.
4. An outgoing and an incoming transfer of the same principal, at two different sources, within an hour, both
   recorded, are offered as one move (`api/lib/capture/own-pairs.ts`): «ده تحويل بين حساباتك؟» in the transaction.
   "Yes" makes both rows `own_transfer` (out of the totals, each with the other's wallet) and remembers the name on
   them as the person's own (`capture_markers` kind `self_identity`, a keyed hash, never the name); a later transfer
   to or from that name is a move between accounts on its own. "No" is remembered for that pair.
5. A reversal is tied to its purchase like a refund: by the shop, or, when it names none, by the card and the very
   amount within 30 days. It takes the purchase back instead of being income.

## Consequences

No model call is added. A wallet created by hand and never answered for stays unlinked until a question or an offer
links it. The own-move question needs both legs captured; a leg from a bank the phone does not capture is a single
transfer, as before.
