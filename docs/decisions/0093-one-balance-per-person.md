# 0093. One balance per person, and one model of a commitment

Status: accepted (2026-12-23). Builds on [0051](0051-commitments-ecosystem.md), which made commitments one system over
`scheduled_cashflows`, and changes how it meets the people screen.

## Context

A debt can enter the app two ways: as a loan in the ledger («استلفت من أحمد 6000») or as a commitment with its repayments.
Whichever way it entered, a person expects one answer to "who owes whom", and expects "what is left" to be what they owe
less what they paid.

Writing a ledger row for a debt entered as a commitment would give the people screen its loan, but the ledger is money
that moved: since the cashflow cutover a loan taken counts as money in, so a debt borrowed last year would appear as this
month's income.

## Decision

1. **A commitment has one model.** What is due comes from its rule, what was paid from its settlements, each naming the
   ledger entry that paid or none, and what is left is the first less the second, read over every date it has
   (`wholeSchedule`, `progressOf`). No screen or sum works from a window of its dates.
2. **A person has one balance**: the ledger's loans plus the opening of each debt kept as a commitment, the part no ledger
   row carries (`debtOpening`). The opening is computed and never stored as money. `opening_recorded` remembers how much
   of a debt the ledger already held when it was added, so it is counted once, and the repayments already recorded are linked
   to it then. A repayment by or to the debt's own person counts toward it, whatever its size; stopping a debt never turns the
   lender into the borrower.
3. **What a person enters as owed is owed from its first date**, also when it is added late: debts, dated fees, fixed plans, gam3eyas and
   one-off amounts. The app asks once which past dates were paid. Rent, bills and subscriptions still start on the day they
   are added.
4. **An estimate is neither a limit nor a fact.** A varying bill takes any amount, and no amount the person did not see and
   confirm is recorded.
5. **"I paid it" looks before it records.** The payments already in the ledger that could be it come first; recording a new
   one is an explicit choice, on its own day and account. Every screen pays through the same sheet and procedure.
6. **A name is a whole.** A person's name is kept as given and matched on all of it, «ابن عمي» included. Two people who share
   a name are told apart by relations that cannot both be. Deleting someone with loans or debts
   archives them, because what was lent and what was repaid only meet under one person.

## Consequences

- Migration 0068 adds `scheduled_cashflows.opening_recorded`, `user_contacts.archived_at` and
  `cashflow_settlements.client_request_id`, which lets one date take several payments off the records safely.
- Migration 0069 adds `cashflow_settlements.closes_due`: a payment that is all of its date although less than the price says
  so itself, so undoing it gives the date its price back.
- Every reader of `user_contacts` that lists people leaves out archived ones; a reader that names the person of a loan or a
  debt does not.
- A debt whose exact amount is already open in the ledger, and is not another debt's, is taken as that same debt.
