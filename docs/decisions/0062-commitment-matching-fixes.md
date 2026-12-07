# 0062. A payment pays its own month, its person is evidence, and a price may move

Status: accepted. Refines [0051](0051-commitments-ecosystem.md).

## Context

Four rules of the commitments matcher made it wrong or silent in ordinary cases (the 2026-12 capture and
commitments review):

- A commitment with a contact (the landlord, a family member) refused every payment that did not carry the same
  contact. Bank transfers almost never carry one, so rent never linked, not even by hand.
- A payment settled the oldest open date. One month that was never recorded (a Shortcut that did not run, a message
  never captured) made every later payment settle the month before it.
- A new price applied to every date, past ones included: a raise reopened months already paid, a lower price was
  refused, and a charge above the old price could not be linked even by hand.
- A bill whose amount varies treated its estimate as the exact amount owed.

## Decision

1. A commitment's contact is evidence, not a requirement. A payment with no contact may pay it; a payment naming a
   different person never does. For rent, the word «إيجار» itself names the commitment.
2. A payment pays the open date nearest to it within ten days either way; with none that near, the oldest open
   date (a late payment).
3. A repeating commitment's new price starts with the next date: every date up to today keeps the price it was
   billed at, as an `amount` override on that date. One-off amounts and debts keep one amount.
4. A subscription or bill charged at a price that moved by at most 15% is linked on its own: that date takes the
   amount paid, and the app is told the price moved so it can offer the new price. Beyond 15%, or for installments,
   it is a question.
5. A bill that varies is paid by any amount, and the amount paid becomes that date's amount. A charge the person
   links by hand to a subscription or bill does the same.
6. A commitment whose own amount is known and differs from the payment does not compete with one whose amount is
   exact (two plans of one service).

## Consequences

Rent and family allowances link from bank transfers. A missed month stays open on its own instead of shifting the
year. Price history lives in the per-date overrides that already existed, so no table was added. The 15% band is a
guess at how much a service's price moves in one step; it is one constant (`PRICE_DRIFT` in
`api/services/coach/matcher.ts`).
