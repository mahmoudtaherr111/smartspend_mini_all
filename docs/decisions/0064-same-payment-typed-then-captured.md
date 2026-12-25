# 0064. A bank message that repeats a typed payment is asked about once

Status: accepted.

## Context

A person types a payment («دفعت النت 300», or «دفعته» on a commitment's date), and later the bank's message for the
same payment arrives and is recorded on its own. Capture compares a message only with other messages, so both rows
stayed and the month counted the payment twice; the commitment's date, already paid by the typed row, stayed paid,
so nothing pointed at the double.

## Decision

After a captured payment is recorded, a row the person wrote (typed, spoken, photographed, or a commitment's
«دفعته») of the same amount and direction within three days of it is looked for (`api/lib/capture/same-payment.ts`).
With exactly one, both rows carry the question «دي نفس العملية؟» (`samePending`, `needsSameCheck`), asked inside the
transaction, never in a popup. "Yes" keeps the bank's row, which has the exact time, wallet and fee, and moves to it
what the typed row knew: the commitment dates it paid, its purpose or category, its person. The typed row is then
deleted through the ledger writer. "No" keeps both and is never asked again for that pair.

## Consequences

The month counts the payment once and the commitment stays paid. Two payments of the same amount within three days
are asked about, which is the price of not guessing.

Since 2026-12-24 the question works in both orders: the ledger writer looks for the pair whichever row comes second
(`api/lib/capture/same-payment-question.ts`), and a payment typed after its bank message is asked about in the notice of
its saving. Among several rows of that amount, the nearest in time of the same Cairo day is taken. Deleting one of the two rows
closes the question on the other. A message that was given up and then read again is compared with what the person typed
any day since it arrived.
