# 0095. What an entry is lives in columns, and totals are read by index

Status: accepted (2026-12-24). Second step of the ledger's layout (0094). Extends 0027 and replaces the storage half of
0045: the meaning of kinds, directions and exclusion is unchanged, where they are kept is not. A balance given long ago
keeps its older part since 0098.

## Context

A row's kind (spending, loan, a move between the person's own accounts), its direction and the other account of a move
decide every total: wallets, debts, statistics, budgets. They must be found by index and added up without reading whole
rows, for a person who keeps ten years of entries, and they must have one place each.

## Decision

1. **Three columns say what a row is.** `expenses.movement_kind` and `expenses.movement` (enums of one byte) and
   `expenses.counter_wallet_id`. Both of the first two are named by the types of the shared readers
   (`contracts/ledger-movement.ts`), so a query that forgets to select them does not compile. A row saved before kinds
   were kept has no kind, and only then do its stored names say whether it is a loan or a gam3eya.
2. **One file writes the table.** Every statement that adds, changes or removes a row of `expenses` is in
   `api/services/ledger-writer.ts`: the person's edits, repairs of a stored row (`patchLedgerRowInTx`), and an account,
   a person or a business whose entries move elsewhere. Account deletion alone removes a person's rows at once.
   `tests/ledger-one-writer.test.ts` holds this, and that no query reads the row's JSON.
3. **`parsed_metadata` repeats nothing a column says.** It keeps details nothing filters or adds up: the capture's
   details, a receipt, an answer that is waited for. A reading that agrees with the purpose columns is one mark
   (`asRead`), removed when the person refiles the row; a reading's item id is kept only when its recording held several
   items. An ordinary typed entry has none or a few bytes.
4. **An index that serves a page names `id` last.** `(user_id, user_type, <what>, date, id)`: MySQL stores the id there
   either way, but follows the order `(date DESC, id DESC)` only through columns the index names. The accounts, people
   and purposes indexes do, and so does `expenses_owner_movement_idx (user_id, user_type, movement_kind,
   counter_wallet_id, date, id)`, which serves both the debts and the other side of moves.
5. **An account's page reads its two sides as ranges.** `walletEntryPage` takes one range for what is filed on the account
   and one for each kind of move into it, each in page order, and joins the first entries of each; `nextCursor` is the
   list's own `"<iso>|<id>"`.
6. **Balances and debts are sums over index ranges, not kept totals.** Measured on MySQL 8.4 with the pages in memory,
   an account of 54,750 entries (15 a day for ten years): two balances last given a month ago 3 ms, three years ago
   13 ms, ten years ago 38 ms; the debts from 1,407 loans 22 ms; an account's page 10 ms, 3 ms for an account without
   entries. A balance is given again by most bank messages, so the usual sum is short. A kept total would be one more
   figure that every write must move and a check must repair, for milliseconds.
7. **The nightly check follows the writes.** A change of a day's totals leaves the day in `ledger_day_checks`; the check
   compares those days under the owner's lock and clears them. Each account also has its last sixty days compared once in
   thirty nights.

## Consequences

- Measured on 365,003 entries: 1,024 bytes a row with 0094's layout; with this change and its new index 717 for an entry
  recorded on its own, and 789 for one that keeps its reading's item id. Indexes are 336 of them.
- Migration `0074_ledger_movement_columns.sql` adds the columns in place, fills them 5,000 rows at a time, each step its
  own transaction, then builds the indexes while the table stays writable; it can be run again after an interruption.
  365,003 entries took 17 seconds. The server that reads the old metadata is stopped while it runs, and an older release
  cannot read a migrated ledger, so going back means restoring the data too. The migration says so itself
  (`-- needs: app stopped`, `db/app-stop.ts`): `scripts/db-migrate.ts` refuses it on a database in use until told the app
  is stopped, `scripts/vps/update.sh` stops the app and the jobs for it, and `scripts/vps/rollback.sh` refuses an older
  release on a database that went through it.
- A new kind is added at the end of `MOVEMENT_KINDS`, which MySQL does without rewriting the table.
- `ledger_day_checks` is storage class D: small, emptied every night, and deleted with the account.
