# 0094. Clustered ledger layout, indexed fee links, and bounded reads

Status: accepted (2026-12-23). Shapes `expenses`, its indexes, list and search pagination, and recording admission reads
ahead of public launch.

## Context

Each person keeps up to ten years of transactions in `expenses`, and the app is built to hold hundreds of millions of
rows across accounts. Storing rows clustered by a global auto-increment `id` scatters one person's month across as many
InnoDB pages as they have entries, and owner-less secondary indexes add write amplification while inviting cross-user
scans. At the same time, reading a page of the ledger or admitting a recording must stay bounded in pages read
regardless of how many years of history a person has accumulated.

## Decision

1. **Cluster `expenses` by `(user_id, user_type, date, id)`.** `PRIMARY KEY` moves to `(user_id, user_type, date, id)`
   so one person's entries lie contiguously by date on disk. `id` stays `AUTO_INCREMENT` with its own unique index
   (`expenses_id_unique`, added first in the DDL) for direct single-row lookups and updates.
2. **Keep only indexes named by real queries.** Every owner-less or redundant index on `expenses` is dropped
   (`expenses_date_idx`, `expenses_user_date_idx`, `expenses_type_idx`, `expenses_category_idx`, `expenses_status_idx`,
   `expenses_business_idx`, `expenses_contact_idx`, `expenses_wallet_idx`, `expenses_classification_log_idx`,
   `expenses_covering_rollup_idx`). Secondary lookups start with `(user_id, user_type)`:
   - `expenses_user_client_request_unique (user_id, user_type, client_request_id)` — write idempotency and capture lookup;
   - `expenses_owner_parent_idx (user_id, user_type, parent_expense_id)` — linked bank fee bundling and cascading delete;
   - `expenses_owner_purpose_idx (user_id, user_type, purpose_category_id, date)` — stats category drilldown;
   - `expenses_owner_wallet_idx (user_id, user_type, wallet_id, date)` — wallet history and live balance calculation;
   - `expenses_owner_contact_idx (user_id, user_type, contact_id, date)` — people and debt ledger queries;
   - `expenses_owner_business_date_idx (user_id, user_type, business_id, date)` — personal vs business scope and earliest entry lookup;
   - `expenses_owner_cls_log_idx (user_id, user_type, classification_log_id)` — admin understanding quality linkage.
   Admin dashboard and growth recorder counts read from `expense_daily_rollups` instead of `expenses`.
3. **Store linked fees on a real column.** `expenses.parent_expense_id` links a captured bank fee row to its principal
   entry when written or adopted. Standalone filtering uses `COALESCE(parent_expense_id, 0) = 0` (so MySQL stays on
   the clustered primary key instead of picking the parent index and sorting), and fee bundling joins directly on
   `(user_id, user_type, parent_expense_id)` with no correlated subquery or JSON extraction. The join names its index
   (`selectLedgerBundles`): almost every entry has no fee, so by the table's statistics the link looks no more selective
   than the owner, and MySQL would otherwise read the whole ledger once per listed entry.
4. **Order and page lists by `(date DESC, id DESC)`.** `expense.list` returns and accepts a two-part cursor
   `"<iso>|<id>"` over the clustered primary key so backdated entries appear under their own day and every page reads
   only its slice without a per-page total count unless requested.
5. **Bound search and navigate months directly.** `expense.searchTransactions` runs over the owner's clustered key
   within a bounded date window (180 days by default, capped at 366 days per request) with a per-user sliding-window
   rate limit, and its cursor goes on through full pages and over months without entries to the first one; the mobile app
   adds older results under the ones shown and offers a three-tap year/month picker
   on Stats, Calendar, Transactions, and Search (bounded at `firstEntryMonth` returned by `expense.getMonthlyStats`).
6. **Serve recording reads from compact counters.** `user_purpose_counts` (maintained by the ledger writer) replaces
   the 400-row `expenses` scan for familiar purposes; `recording_usage_monthly` (maintained under the owner lock in
   `api/services/recording/admission.ts`) answers monthly and daily usage in one primary-key lookup; `classification_logs` replaces
   `cls_log_user_idx` with `cls_log_user_created_idx (user_id, user_type, created_at)` and `recording_requests` adds
   `recording_requests_owner_cls_log (user_id, user_type, classification_log_id)`.

7. **Write a row by its whole primary key.** With the owner first in the key, a write by `id` and owner may walk the
   owner's range, and in a small ledger lock the gap where the next account saves its first entry. The writer locks the
   owner, reads the row, then changes it by `(user_id, user_type, date, id)` (`ledgerRowKey`); under that lock a lookup that
   may find nothing (a fee, an idempotency key) is a plain read.

## Consequences

- Migration `0071_ledger_layout_and_scale.sql` rewrites `expenses` once to apply the new primary key, `parent_expense_id`,
  and index set, and creates and backfills `user_purpose_counts` (by a row's current purpose ids, else by names that
  stand for one purpose, as the writer counts them) and `recording_usage_monthly`. It is designed to run
  before public launch (and is a no-op on empty databases).
- Deleting an account (`purgeUserData`) deletes rows from `user_purpose_counts` and `recording_usage_monthly`.
- Both `user_purpose_counts` and `recording_usage_monthly` are storage class C (derived, rebuildable from `expenses` and
  `recording_requests`).
