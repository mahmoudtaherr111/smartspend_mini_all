# Money: expenses, wallets, budgets, goals and businesses

The ledger after an item is saved: the home screen with its summary, statistics and calendar, the expense list and
search, daily rollups and their nightly repair, wallets, budgets, savings goals, business mode, the people the user
deals with, and the expense export. Saving a new item belongs to [Recording spending](expense-capture.md).

- Facts generated from the code, with diagrams: [docs/atlas/systems/money.md](../atlas/systems/money.md)
- The same story for readers who do not read code: [docs/ar/systems/money.md](../ar/systems/money.md)
- Folder rules while editing: `api/AGENTS.md`, `src/AGENTS.md`

## The pieces
| Piece | Where | What it does |
| --- | --- | --- |
| Home screen | `src/pages/Home.tsx#Home` | Three tabs (record, statistics, calendar) for one month, the summary cards, business mode, and the onboarding card (the [voice call](voice-calls.md) button lives in the Flutter app since v3) |
| Header and summary | `src/components/dashboard/HomeHeader.tsx`, `src/components/dashboard/HomeSummaryCards.tsx` | Month switcher, tabs, business toggle, streak, the month's spending as a share of income, income and spending totals |
| Record tab | `src/components/expenses/RecentExpenses.tsx`, `src/components/expenses/EditExpenseDialog.tsx`, `src/components/goals/FinancialGoalsPanel.tsx#FinancialGoalsPanel` | Beside the entry form: the entries waiting for an answer to their question ("محتاج ردك", [recording spending](expense-capture.md#clarifications)), the month's latest items, each with details, an edit dialog (amount, kind, category, date, description; `expense.update` stores the category through the registry and records a changed one as the user's correction) and delete, each category badge in the colour the taxonomy gives it, and the goal creation card |
| Statistics tab | `src/components/dashboard/StatsView.tsx#StatsView`, `src/components/dashboard/ExpenseChart.tsx#ExpenseChart`, `src/components/dashboard/BehaviorInsights.tsx`, `src/components/dashboard/GlobalSearch.tsx#GlobalSearch` | Daily average, change, top category and personality; charts by category, family, electronic payments, budget and timing; search; bank-message totals; top categories |
| Calendar tab | `src/components/dashboard/MonthlyCalendar.tsx` | Spending per day of the calendar month, and the items of a chosen day |
| Ledger API | `api/expense-router.ts` (`expense.list`, `expense.searchTransactions`, `expense.getById`, `expense.update`, `expense.delete`, `expense.getMonthSummary`, `expense.getMonthlyStats`, `expense.getYearlyStats`) | Reads, edits and deletes items and computes the month and year figures |
| Ledger writer | `api/services/ledger-writer.ts` | Adds, changes and removes a row with everything that moves with it (decision 0027) |
| Shared entry contract & projection | `contracts/ledger-entry.ts`, `api/services/ledger-columns.ts` | One Zod definition of a ledger entry for create/update inputs and wire output, plus `entryColumns` / `entryExportColumns` (compact projection omitting `rawText`) / `entryStatsColumns` (compact projection for `expense.getMonthlyStats`) / `entryFullColumns` / `entrySearchColumnsOf` / `entryFreeTextValues` / `entrySearchTextValues` shared across list, search, stats, export, the finance semantic layer, explore and voice (including `placeHint` and `paymentMethod`); clarified items forward `placeHint` and `paymentMethod` too, and the mobile API and offline ledger store round-trip them alongside save/update while dropping stale cached read models without losing pending outbox or removal entries |
| Daily rollups | `api/services/expense-rollups.ts`, `api/services/rollup-reconciliation.ts`, `api/jobs/rollup-reconciliation-job.ts#runRollupReconciliationJob` | Per-day totals kept in step with every write, and compared with the ledger every night |
| Taxonomy migration | `api/jobs/taxonomy-migration-job.ts#runTaxonomyMigrationJob` | Moves stored rows still filed under an old category to the current taxonomy |
| Financial month | `api/services/financial-month.ts#getFinancialMonthDayRange` | Month boundaries from a salary day, in Cairo business days |
| Wallets, budgets, goals, business | `api/wallet-router.ts`, `api/budget-router.ts`, `api/goals-router.ts`, `api/business-router.ts` | Their own records and rules |
| Cards and wallets screen | `src/pages/WalletsPage.tsx`, route `/wallets`, linked from the More page and the sidebar; `src/components/wallets/DigitalBankingSuite.tsx#DigitalBankingSuite` | The user's cards and wallets through `wallet.*`: add one (name, kind, last four digits, balance), delete one, and a chosen one's transactions with its money in and out (`wallet.getWalletMonth`). A balance is what the user entered. A wallet may name the bank its messages come from (`capture_source_slug`, decision 0063); answering «من أنهي حساب؟» on a captured payment sets it through `updateLedgerEntryInTx` (`teachWalletSource`). `createWallet` and `updateWallet` also take it, and a word only the wallet's messages carry (`captureMark`, kept as a `wallet_mark` marker, decision 0068); the Flutter card form asks for both in place of a list of kinds |
| Commitments and plans | `api/coach-router.ts`, `api/services/coach/`, the page `src/pages/PlanPage.tsx#PlanPage` at `/plan` | Scheduled commitments and expected income (`assertOwned` verifies ownership of `installmentPlanId`, `contactId`, `beneficiaryContactId`, `businessId` and `originExpenseId` on create and update), which payment paid which due date, what is free until payday, the coaching plan the user accepted, and its reminders ([below](#commitments-and-plans)) |
| Commitments hub (التزاماتي) | `api/commitments-router.ts`, `api/services/coach/commitments.ts`, `api/services/coach/matcher.ts`, `api/services/coach/reminders.ts`; the app's `mobile/app/lib/src/features/commitments/` | Installments, subscriptions, school fees, rent, bills, debts and gam3eyas in five shapes, payments linked to them on their own only when certain, the questions asked otherwise, and reminders before each date ([below](#commitments-hub-التزاماتي), decision 0051) |
| People | the contact procedures in `api/profile-router.ts` (`profile.listContacts`, `profile.addContact`, `profile.updateContact`, `profile.deleteContact`, `profile.mergeContacts`) | The people behind transfers and family spending |
| Export | `export.myExpenses` in `api/export-router.ts`, the "نزّل مصاريفك" card of the More page (`src/components/expenses/ExportExpensesCard.tsx`) | Every item of the user, newest first with no limit on how many, as Excel or CSV (JSON too through the API), protected against spreadsheet formulas. The entries are read a page of 1,000 at a time (`exportPages` via `entryExportColumns`, which omits the off-page `raw_text` column) and written as they come; the Excel file is written by `api/lib/xlsx-writer.ts` (right-to-left for Arabic, left-to-right for English), and one process prepares three files at once while the others wait. A date range counts whole Cairo days, its last one included. Each row carries its Cairo day and time, kind, signed amount, category and subcategory labels, description, place (`المكان`/`Place`), payment method (`طريقة الدفع`/`Payment method`), account, person, scope (personal or business name), and source, localized to Arabic or English from `ctx.language`. The labels come from the saved purpose when known and the original filing otherwise. An API caller may specify a business, personal-only, or both. |

Screens of other systems use these APIs: people in `src/components/settings/PeopleSettingsView.tsx`, the business in
`src/components/settings/BusinessSettingsView.tsx`.

## The ledger and its daily rollups
- An item is a row of `expenses` with a stored type (legacy: income, expense, transfer, investment; cashflow-v1: income or expense), an amount, a category and
  subcategory, a date, a source, a status, and optional wallet, business and contact, with its original text
  (`raw_text`) and parsed metadata (`parsed_metadata`) on the same row. A side table that copied those two,
  `expense_details`, was read by nothing and kept the text of deleted expenses; migration
  `db/migrations/0025_drop_expense_details.sql` removed it.
- **What a row is** lives in three columns the ledger writer fills: `movement_kind` (spending, loan, own_transfer...),
  `movement` (`in` or `out`) and `counter_wallet_id`, the other account of a move between the person's own (decision
  0095). Totals, debts and wallets read these columns; `parsed_metadata` keeps only details that nothing filters or adds
  up, and `asRead` when the row is filed as its reading proposed.
- **Refunds.** An expense whose money came back (direction `incoming`) is stored with a negative amount in the
  category it was bought from (`ledgerAmount` in `api/services/expense-rollups.ts`), so the rollups, the category
  breakdown, budgets and the AI Center net it without knowing about refunds. `expense.update` takes `refund` and keeps
  the stored sign in line with the kind; the list, calendar, search and edit dialog show the magnitude as "مرتجع"
  (docs/decisions/0010-refunds-net-their-category.md).
- **Saved purposes.** A transaction can carry a taxonomy version and category and subcategory ids alongside its
  original ledger filing. The Flutter manual record and edit pickers load the shared `taxonomy.get` catalog for
  spending, income and investment, and cache it on the device. The app can queue a chosen purpose with a manual
  entry. A transaction with no known purpose keeps its original filing in reports. (decision 0054)
- Every write that adds, changes or removes an item runs in a transaction that applies a delta to
  `expense_daily_rollups`, one row per user, business (0 for personal) and Cairo business day
  (`expenseToRollupDelta`, `applyExpenseRollupDelta`). Only confirmed items count; items recorded from bank messages
  (source `sms`, saved by the old intake) also count as automated income or spending. A day whose refunds exceed its spending is negative, and stays so. Each change also leaves its day in `ledger_day_checks` for the nightly check.
- **The ledger writer** (`api/services/ledger-writer.ts`, decision 0027) holds these steps for `expense.create`,
  `expense.batchCreate`, `expense.update`, `expense.delete` and the clarification saves. `createLedgerEntry` inserts
  the row with its signed amount, rollup delta, `user_purpose_counts` delta, contact count and (unless the caller says
  the save does not count) the streak in one transaction, gives back the row already saved under the same
  `clientRequestId` instead of writing again, then runs the caller's `afterCommit` and clears the caches and checks
  budgets for new spending.
  Changing the category of a row recorded from a bank message also teaches the user's capture memory where that
  merchant goes ([bank and wallet messages](bank-messages.md)).
  `insertLedgerEntriesInTx` and `bumpStreakInTx` are the same steps inside a caller's own transaction;
  `patchLedgerRowInTx` writes what a rule or a repair changes on a stored row, and `moveWalletEntriesInTx`,
  `moveContactEntriesInTx` and `moveBusinessEntriesToPersonalInTx` move the entries of an account, a person or a
  business. No other server code writes the table, except account deletion (`tests/ledger-one-writer.test.ts`). The caller
  still checks ownership, finds or creates the contact and normalizes the category.
- `expense.update` checks that a referenced wallet, business or contact belongs to the user and normalizes the
  category through the registry; `updateLedgerEntry` locks the row, keeps its sign in line with its kind and refund,
  reconciles what it paid toward, backs out the old row's delta and applies the new one. Then the procedure adds a contact for a person category, and when the category changed marks
  the classification log as corrected and records a correction rule. An edit or a deletion of an entry that was saved
  without asking is counted for a day ([recording](expense-capture.md#what-people-change-after-an-automatic-save)).
- `expense.delete` (`deleteLedgerEntry`) locks the row, deletes it, releases what it paid toward, backs out its delta,
  lowers the contact's count. Its fee rows are found by two plain lookups, one per index (`linkedFeeIdsInTx`). The writer
  holds the owner's lock first, then changes a row it has read by its whole primary key (`ledgerRowKey`), so one person's
  edit or deletion does not hold the place where the accounts stored beside them save. A row recorded from a bank message also marks its capture
  event deleted in the same transaction, so a late message of the same payment does not bring it back.
- **One payment written twice.** After adding rows the writer looks for the same amount and direction within three days on
  the other side, the person's own entries against their bank's messages (`proposeSamePayments`), and leaves the question
  on both; deleting one of the two closes it. [Bank messages](bank-messages.md#the-ledger-row)
- After a write, the user's cache generation is bumped (`invalidateLedgerCaches`), which drops the month summaries and
  statistics cached in Redis and the finance facts of the [AI Center](ai-center.md). So do deleting a wallet and
  deleting or merging a person, which change expense rows too.
- **Nightly check.** `nightly-rollup-reconciliation` runs at 04:00 on replicas with `ENABLE_CRONS=true` and compares
  with the confirmed items the days written since the last run, however old (`ledger_day_checks`), and for each account
  once in thirty nights its last 60 days. `reconcileRollupsForRange` (`api/services/rollup-reconciliation.ts`) reads and
  repairs one person in one transaction under the same lock every ledger write takes, so an entry saved meanwhile waits
  and is counted: missing days are inserted, wrong days rewritten, days without items deleted, the compared days cleared
  from `ledger_day_checks`, and the caches bumped when anything changed. The log names the account and how many days.
- **Streak.** Saving an item updates the user's streak in the same transaction (`bumpStreakInTx`): the same Cairo
  day keeps it, the next day adds one, a gap restarts it. The writer's caller decides whether a save counts
  (`countsForStreak`); every save the user makes does.
- **Money movements.** A gam3eya payment or payout, a loan given, taken or repaid, and an ATM withdrawal are
  `transfer` items (تحويل/جمعية, تحويل/دين/سلفة, تحويل/سحب ATM), so they count as neither spending nor income. Which
  way the money went is in `movement` (`in` or `out`)
  (docs/decisions/0008-money-movements-and-taxonomy.md).
- **Taxonomy migration.** `taxonomy-migration` runs every 30 minutes on replicas with `ENABLE_CRONS=true` and moves
  up to 500 stored items still filed in an old place (`LEGACY_TAXONOMY` in `contracts/categories.ts`: a retired
  category, a merged subcategory, a money movement booked as spending or income) to where they live now. Each item
  moves in its own transaction: it keeps its old category, subcategory and type in
  `parsed_metadata.legacy_taxonomy`, and when its type changes the rollup delta moves
  with it. User dictionaries, correction rules and budgets that name a retired category follow. Once a run finds
  nothing, `runScheduledTaxonomyMigration` remembers it for this set of rules and reads the ledger no more. Undoing it means restoring the three values from `legacy_taxonomy` and moving the
  rollup delta back.

## The home screen
- **Month and cycle.** The month comes from the address, or else the month that holds today. When the profile has a
  fixed salary with a salary day (set in Settings, the profile or the onboarding question), the summary and statistics
  use the salary cycle from `getFinancialMonthDayRange`, and a cycle is named after the calendar month it starts in, so
  before payday the month that holds today is the previous one; the calendar draws and counts the same cycle. The
  health badge compares spending with the month's recorded income, or the profile's income when none is recorded. The tab
  bar carries a month only when the user picked one. A budget alert opens the statistics tab at the budgets card
  (`#budget`).
- **Summary cards** (`expense.getMonthSummary`): income, spending, transfers, investments, net flow and count of the
  period's rollups, personal or, in business mode, the active business's, cached per cache generation for five
  minutes while the month (or the salary cycle spilling into it) is open and a day once it is closed
  (`ledgerCacheTtl`); the year's figures likewise.
- **Statistics** (`expense.getMonthlyStats`, cached the same way, for personal items or the active business):
  - totals and automated totals from the rollups, and the previous period's totals;
  - category and subcategory breakdowns from the confirmed items, with their change from the previous period, and
    likely recurring items (subscriptions, packages, instalments, internet, electricity);
  - `purposeBreakdown` groups those same spending rows by stored purpose ids, with a group for each remaining
    legacy filing. Flutter uses it for the category list and passes its selector to `expense.list` for drilldown.
    The selector uses confirmed spending from the same personal or business ledger. The legacy breakdown is still
    available for clients using the original filing;
  - spending per day, week of the month and weekday, and per Cairo hour from all of the month's items;
  - one comparison with the previous period (`compareWithMonthBefore` in `api/lib/month-comparison.ts`): a running month
    over the same number of days of both, a finished one whole, with both figures, which the mobile screen says in words;
  - money sent to and received from each family member;
  - the daily average: the month's spending over the Cairo calendar days of the month so far, from its first day or
    from the user's first item when that is later (`dailyAverageDays` in `api/expense-router.ts`), so a clock change
    does not add a day;
  - the month's items (the columns the charts read, up to `MONTH_ITEMS_BOUND`, 5,000).
- **Search** (`expense.searchTransactions`, `api/lib/ledger-search.ts`): standalone items of the user on which every word
  of the query is found, on the item or its linked bank fee: in the category, subcategory, description or original text,
  in the category's purpose name in Arabic or English, in the name of the person or wallet on it, or, for a number, as its
  amount. A number is found in the text whether it was written in Latin or Arabic digits, with or without the thousands
  comma, and a currency written beside it in the query is left out. Letters written in several ways (the alefs, ه and ة, ي and ى, the harakat) are read as one on both sides.
  Results are newest first (`date DESC, id DESC`), 20 to a page.
  Each request reads a bounded date window (180 days, or an explicit month/date range capped at 366 days) under a
  per-user sliding-window rate limit (30 searches/minute). `nextCursor` goes on after the last item of a full page, then
  from the newest entry older than the window, and is null after the first entry; `searchedFrom` says how far the page
  looked. The mobile search screen offers a month filter and a button that adds the older results under the ones shown
  (decision 0094). `businessId` keeps the search, and the entry it goes on from, in a business or (`null`) in the
  personal ledger only.
- **Record tab list** (`expense.list`): the user's items ordered by when the money moved (`date DESC, id DESC`), page by
  page using a two-part cursor `"<iso>|<id>"` over the owner's clustered primary key; the calendar asks the same
  procedure for one day, whose bounds it writes without a time zone and the server reads as Cairo's day
  (`api/services/ledger-semantics.ts#ledgerDateRange`, shared with the export; an end that names only a day includes
  that whole day). Linked bank fees carry `parent_expense_id` pointing to their principal entry so fee grouping filters
  standalone rows with `COALESCE(parent_expense_id, 0) = 0` (keeping MySQL on the clustered primary key). Every read of an
  entry with its fee goes through `selectLedgerBundles` (`api/services/ledger-bundles.ts`), which names
  `expenses_owner_parent_idx` for the join: a page costs one index lookup per entry however few fees the table holds. An answer
  carries `nextCursor`, where the next page starts, or null after the earliest entry; `total` is counted only when the
  call asks with `count`. `businessId` scopes the list to a business or (`null`) the personal ledger only, the personal
  side written as `COALESCE(business_id, 0) = 0` so MySQL stays on the clustered key (`ledgerScope`); `contactId` filters
  a person's linked rows, or (`null`) the rows linked to nobody; `loanOnly` keeps loans, both legacy transfers and
  `cashflow-v1` loan rows. A person's sheet in the mobile app (`PersonTransactions` in
  `mobile/app/lib/src/features/ledger/ledger_providers.dart`) pages their linked rows and, beside them, the unlinked rows
  found by the search that hold the name as a word of its own (`namesPerson`), both in the ledger the person works in.
  `expense.getMonthlyStats` finds the earliest entry through `expenses_owner_business_date_idx` and returns
  `firstEntryMonth` shifted for `salaryDay` so the mobile month picker on Stats, Calendar, Transactions and Search
  reaches any month in three taps (decision 0094).
- **Year chart** (`expense.getYearlyStats`): accepts `salaryDay` and `businessId` so each month point matches
  `expense.getMonthlyStats` under the person's payday cycle and active ledger scope (`yearMonths` in
  `api/services/expense-rollups.ts`, which the yearly analysis reads too); the mobile statistics screen shows
  the cycle dates under the month name when a payday is set.
- **Deleting in the mobile app.** An entry swiped away or deleted from its page leaves every list at once and can be
  undone for eight seconds (thirty with a screen reader), on whatever screen the person is by then. The deletion is
  in the phone's file from the first moment (`RemovalQueue` in
  `mobile/app/lib/src/features/ledger/offline/removals.dart`): the server gets it when the undo ends or the app goes to
  the background, and after a lost network or a closed app at the next chance. Signing out sends it first, and warns
  when it cannot. Only a deletion the server refuses brings the entry back, with a notice; one the server fails on
  waits for the next try while the others go. A captured payment's fee leaves with it (`LedgerEntry.goneWith`). The
  lists that load page by page keep their pages and the person's place (`deletedEntryIdsProvider`), and a category's
  total leaves a deleted entry out once: `MonthStats.withoutEntries` names what the server's figures already leave out.
- **Business mode.** A Pro user with a business can switch Home, recent and all transaction lists, a person's
  transactions, transaction search,
  monthly and yearly statistics, the calendar, manual and receipt recording and expense export to that business
  (`businessId`); personal mode sends `businessId: null` on lists and search and leaves business rows out of every
  personal total, list and offline search. The switch stays as the person left it when the app is closed, for their
  account alone (`WorkModeRecord` in the phone's preferences, forgotten on sign-out and when someone else signs in), and names the business, so an entry
  made without a network goes to it too (`activeBusinessProvider`). In work mode everything earned or spent by typing, a
  voice note, the form or a receipt is the business's, whatever its category; money lent, borrowed or moved between
  accounts stays personal, with people's balances (`toParsedItem`, `submitManual`). The form and the receipt review say
  so in the same banner as Home. Entries read from bank messages are personal, and the business screen says so. The assistant files under the business when the person says the entry is for it.
- **Budget alert.** After a save (typed, spoken or from a receipt), `checkUserBudgetExceeded` in
  `api/notification-engine.ts` runs. A user with budgets gets `budget_near_limit` once per cycle when a budget reaches
  its alert threshold and `budget_category_exceeded` once when it passes its limit (`checkBudgetAlerts`; the cycles
  already warned are kept in the budget's metadata). A user without budgets gets `budget_exceeded` once a month when
  the personal spending of their own month (payday to payday when they have one) passes its income: the monthly income in
  the profile, or what was recorded so far when that is more.

## Wallets
`wallet.getWallets`, `wallet.createWallet` (name, provider, last four digits, balance: an amount, Arabic digits and
thousands separators read, anything else refused by `walletBalanceSchema`), `wallet.updateWallet` and
`wallet.deleteWallet`, which detaches the wallet from the user's items in the same transaction
(`deleteWalletInTx` in `api/lib/capture/account-removal.ts`: its capture links, its place as the other side of moves,
and the wallet its rows name; an account made from messages is never made again). «مش بتاعي» on a wallet's page is not
a delete: it ignores the card's messages from then on, and removes its rows and the wallet only when the person asks
([bank messages](bank-messages.md), decision 0084).
`wallet.getWalletTransactions` answers the items filed on one wallet and the moves into it from the person's other wallets
(seen from it, so their direction turns), newest first, with the `nextCursor` of the next page; the mobile wallet page
adds the older ones with a button. Each side is read as a range of an index in the page's order (`walletEntryPage` in
`api/services/ledger-bundles.ts`), so a page of a wallet used once in ten years costs no more than one of the main card.
`wallet.getWalletMonth` sums a wallet's money in
and out over one Cairo month (from payday when the caller passes a salary day): income and refunds are money in,
spending and outgoing transfers are money out, incoming transfers are money in, and items waiting for confirmation are left out. The web card and the
mobile wallet screen both show this sum, over every row of the month rather than a page of them. The [AI Center](ai-center.md) can also create and
change wallets through confirmed actions. The last known balance is what the user entered or a bank message said:
each one given is stamped with when and by what (`balance_observed_at`, `balance_source`: `user` from these procedures,
`assistant` from a confirmed action, `bank_message` when a captured payment on the wallet is recorded and its message was
received later, [bank and wallet messages](bank-messages.md)). The balance shown is that one moved by every confirmed transaction
on the wallet after its time, the receiving side of a move between own accounts included
(`api/services/wallet-balance-now.ts`, decision 0067): for an entry dated on the same Cairo day with a noon-UTC
day-only stamp (times are bound as the columns store them, whatever zone the server runs in), the recording timestamp (`created_at`,
written by the ledger writer) decides
whether it happened before or after the balance was entered, and entries dated today carry their real timestamp. A captured payment dated by the
earlier day its late message states keeps when that message was received (`capture.receivedAt` in `parsed_metadata`), and that
is compared with the balance's time, on whichever account the entry is filed now or later; a balance a person gave after that day already holds it, so it is left out. Personal spending recorded without naming a wallet and
without card or bank evidence defaults to the person's hand-cash account when one exists (`defaultsToHandCash` in
`api/services/ledger-writer.ts`), shown on the entry and changeable on edit. The evidence
(`api/services/payment-evidence.ts`) is the way of paying the entry carries (a receipt's printed method, or the
commitment's own when «دفعته» names no account), else its words: a card, a bank account, a mobile wallet, a payment
app, or one of the person's own accounts by name. A deleted entry brought back keeps the account it had, or none. `wallet.getWallets` returns it as
`currentBalance`, with `balanceMoved`, beside the stored `balance`; the AI Center's and voice assistant's wallet
summary and the money left before payday read the same function. A balance saved before times were kept has an unknown
age: no transaction moves it, and it is said so, never taken for today's.
A balance given long ago is not added up from years of entries: what the ones at least forty days old moved it by is kept
on the account (`settled_moved` up to `settled_to`, for the balance given at `settled_from`), and only the later ones are
summed. A reading works that part out under the owner's lock once ninety days have gathered (`settleBalances`); a write of
an older entry drops it (`forgetSettledBalances`, called by the ledger writer), and none moves it (decision 0098).

Decision 0069 adds what an account is and how messages find it. `wallet.createWallet` and `wallet.updateWallet` take
the balance type (`balanceKind`), more last digits (`extraDigits`, 3 or 4 each), a credit card's limit
(`creditLimit`) and what it owes (`owed`, kept as the balance negated with `credit_position`). A card that already
held a balance keeps its old meaning (the credit available) until its debt is given. `wallet.updateWallet` refuses a plain balance on a card that keeps its debt, and
`owed` is refused on any account that is not a credit card; a new account given `owed` and no kind is one. Last digits are 3 or 4.
`wallet.getWallets` adds `captureSender`, `extraDigits`, `fromMessages` (`new` for an account made from messages until
`wallet.reviewWallet`, then `seen`), `creditLimit`, `creditPosition`, and a credit card's `owed` and `available`
(null until a balance was ever given).
`wallet.mergeWallet` joins one account into another: its rows, counter links, capture events, digits, sender and word
move, a move between the two loses its counter account, and it is deleted. `wallet.seenDigits` lists the last digits seen in one source's messages in 90 days, with the
account holding each. Deleting an account made from messages remembers it (`no_wallet`) so it is not made again. The
ledger writer gives a cash withdrawal or deposit the person's cash account as its counter account when they chose
so (`atm_cash`); a cash account made for it starts at zero from just before the first withdrawal, a balance nobody gave (`OPENED_AT_ZERO`) until someone does. The mobile form asks what the account is first (cash, a debit, credit or prepaid card, a bank
account, a mobile wallet), then its sender, digits and word, and a credit card's limit and debt. A debit card at a
bank whose account is kept may join it. The mobile list groups cash, banks and cards, and mobile wallets. The account
page reviews an account made from messages, joins one into another, and shows a credit card's debt and what is
available.

## Budgets
A budget has a title, an optional category, a monthly limit, the day its cycle starts (defaulting to the person's
payday when set and following payday changes through `updateSmartProfile` and `listBudgetStatuses`), an alert threshold
(80% by default), an optional linked goal and a status. `budget.list` returns every budget with what was spent in its
current cycle, counted in Cairo business days, and whether it is near or over its limit. `budget.create`,
`budget.update` and `budget.delete` check ownership and bump the finance cache. A budget can select a saved purpose id
in Flutter. Its cycle counts confirmed personal spending with that purpose, including refunds. A legacy category budget
still matches the original filing, including its historical rows. The statistics tab shows them first
(`src/components/budgets/BudgetsPanel.tsx`): a progress bar per budget, a form to add one for a category or for all
spending, and delete. The assistant can also create them. The standing of each budget comes from
`api/services/budget-status.ts#listBudgetStatuses` (expense rows only, in the budget's own cycle).

## ليك وعليك (who owes whom)
`expense.getDebtBalances` gives one figure per person (`api/services/debt-ledger.ts`, decision
[0093](../decisions/0093-one-balance-per-person.md)), from two sources:
- every confirmed personal loan in the ledger (transfer under تحويل/دين/سلفة with a direction): money that went out (lent,
  or a debt repaid) raises what the person owes the user, money that came in lowers it;
- the debts kept as [commitments](#commitments-hub-التزاماتي): `debtOpening` adds the part of a debt no ledger row carries
  (its total, less `opening_recorded`, less what was repaid off the records). It is never written to the ledger, where
  borrowed money would count as income. The repayments of a debt are ledger loans like any other, so what is left of the
  debt and the person's balance move together. A stopped debt asks for nothing more: what was still open of the part it adds
  goes, and a repayment typed to its person since it was added and linked to nothing is claimed as the debt's when leaving
  it out would turn the lender into the borrower (`claimRepayments`), unless the person answered that it is of no
  commitment.

`openingInLedger` decides, when a debt is added, how much of it the ledger already holds, so it counts once: all of it
when the person's open balance (less their other debts) is exactly the debt or what is left of it, when a loan entry is
exactly its amount, or when their loans add up to it. When less than the debt is open, the repayments since that loan are
linked to the debt's first dates as it is saved (`linkRepayments`), so both screens show the same rest, and only the dates
the records do not show are asked about. The answer to "which of these were paid?" is read the same way as what the person
says was repaid so far (`recognizeOpening`). A loan of that amount and person recorded afterwards for a day not after the one it was added
on becomes the debt's origin (`recordsOpening`); deleting that entry leaves the debt standing on the commitment alone. The answer says
how much of a balance comes from commitments (`fromCommitments`), and the person's sheet in the app says it too.

People are the loan's contact, or the contact of the debt a nameless payment is linked to, else "من غير اسم" (carrying
the unlinked loan's note and, when a single row, its expense id so the mobile app can show and open it directly).
Settled people are left out.
The statistics tab shows the open balances under the budgets (`src/components/debts/DebtsPanel.tsx`), with the totals
owed to and by the user. The same procedure reads both loans and gam3eyas in one scan over `expenses`
(`getDebtAndGam3eyaStanding`: installments paid in,
payouts taken, and what the gam3eya still holds for the user, from transfers under تحويل/جمعية), shown in the same
panel; nothing renders without loans or a gam3eya.

## Installments (فاضل كام قسط)
An installment plan (`installment_plans`: title, the keyword the user writes when paying, monthly amount, number of
installments, installments paid before the plan was added) is added from the panel under the budgets
(`src/components/installments/InstallmentsPanel.tsx`, `expense.createInstallmentPlan`). `expense.listInstallmentPlans`
counts the user's expenses under أقساط وفوايد since the plan was added whose description or subcategory contains the
keyword, adds the ones paid before, and returns paid, remaining and the remaining amount
(`api/services/installments.ts#installmentProgress`, capped at the plan's count). A plan that has a schedule of due
dates ([commitments](#commitments-and-plans)) is counted from the payments linked to them instead
(`installmentProgressFromLinked`): a partial payment counts for what it paid, an installment is paid once its whole
amount is in, and a payment whose words also name another plan is not counted twice. `countedBy` says which. `expense.deleteInstallmentPlan`
archives a plan. Since decision 0051 each plan is moved into a `fixed` commitment the first time the commitments hub
opens (`migrateInstallmentPlans`: its title, monthly amount, count and installments paid before, with the payments
already counted declared as paid); the app's installments screen is gone and its route opens the hub.

## Seasons (رمضان كلفني كام)
A season is a date range, not a category (`api/lib/seasons.ts`): Ramadan and the two Eids come from the Hijri calendar
(Umm al-Qura, from the runtime's ICU), the school start (1 September to 15 October) and summer (June to August) are
fixed, and days are Cairo business days. `expense.getSeasonSpending` sums the user's personal expenses between the
dates by category (refunds net, being stored negative), for the given year or the latest season that has started, with
the same season a year earlier; `src/components/seasons/SeasonsPanel.tsx` shows it with a tab per season.

## Commitments and plans
What the user expects to pay or receive on a schedule lives in `scheduled_cashflows` (`api/services/coach/cashflows.ts`):
rent, bills, subscriptions, school fees, an installment, a debt repayment, a gam3eya turn, a salary or freelance
income, with a direction, an amount or none (unknown), a recurrence (once, weekly, monthly, yearly), a first due day or
none (unknown), and a certainty (`confirmed`, or `estimated` for income that varies). An installment plan has at most
one schedule (`scheduled_cashflows_plan_unique`), so the same installment is never a second commitment. It is a
promise about the future, never a ledger row.
Dates must be real calendar days, with an end on or after the start; invalid legacy anchors yield no occurrences
instead of entering a recurrence loop. The page preserves piastres and accepts Arabic decimal/thousands separators.
Debt commitments can carry an owned contact id, displayed with the current contact name. The form lets the user
choose whether they will repay or receive a repayment, and which personal contact it concerns. The voice coach
resolves the exact normalized name the user said; duplicate names require a choice, an unknown name remains
explicitly unlinked, and no person or loan is created implicitly. Merging contacts moves both expenses and schedules
to the primary contact; deleting one clears them in the same transaction, leaving the commitment itself, except on a
debt, which keeps its person ([People](#people)).
For duplicate names the tool returns owned contact choices with their relationships; the coach asks the user to
identify one before preparing a draft. An unknown person's name is retained in the commitment title.
- **Due dates** (`api/services/coach/schedule.ts#dueDays`, pure, Cairo day keys): a monthly 31st falls on a short
  month's last day and comes back to the 31st; a yearly 29 February is the 28th in other years; no start day means no
  dated occurrence. Creating, updating, or changing the status of a commitment bumps the user's finance cache generation
  (`invalidateFinanceUserCache`) so the AI Center snapshot sees updated «التزاماتي» immediately.
- **Paid or not** (`occurrences`): `cashflow_settlements` links a payment to one due date, `linked` to a ledger row or
  `declared` when the user says it was paid off the records. `settle` checks, in one transaction with row locks, that
  the schedule and the expense are the user's (same id and type), that the day is one of the schedule's due dates (by its
  key, wherever it was moved: `occurrenceOn`),
  that the confirmed personal expense is money going the right way (a transfer needs explicit incoming/outgoing
  metadata, and a refund or income never pays a rent), and that the expense is not allocated beyond its amount; a partial
  payment leaves the rest owed. An exact date takes more than it asks only when the person said so (`acceptMore`, a late
  fee); an estimate or an unknown amount takes whatever was paid, since a guess is never a limit. A paid date comes to
  what was paid for it. Several payments off the records can pay parts of one date, each under its `clientRequestId`
  (`cashflow_settlements_request_unique`). A due date is `paid`,
  `partial`, `due`, `overdue`, or `unconfirmed`. A debt, dated fees, a fixed plan, a gam3eya and its payout, and an amount due once owe every date
  from the first one, whenever they were added (`owedFromStart`). Rent, bills and income start on the day they were added:
  the last due date before it (within 45 days) is
  asked about, never owed or overdue, and earlier ones are not tracked. Deleting a paying expense releases its
  settlements inside the same transaction; editing a paying expense downwards trims its valid settlements to the new
  amount (clearing `closesDue` so the date becomes partly paid, and returning `adjustedCommitments` from
  `expense.update`, which the mobile edit sheet displays in a notice naming the commitment and trimmed amount) rather than dropping the link. Edits that change the contact, kind, scope
  or direction also release incompatible links (`releaseSettlementsOf`,
  `reconcileSettlementsOf`, called from `expense.delete`, `expense.update` and the action runtime's undo).
  A commitment's contact is evidence, not a requirement: a payment with no contact may pay it, and a payment naming
  another contact is never linked on its own, only when the person says it is the one («عم حسن» who is «الحاج حسن»), and
  never to a debt (`canPayCashflow`). A debt repayment must be a loan transfer (`تحويل/دين/سلفة`). An off-record declaration
  writes no ledger row; on a debt it brings the person's balance down like any repayment. Changing a schedule so an existing payment
  no longer fits, reducing a one-off or debt below the paid amount, or moving a paid date on a one-off commitment or fixed-date schedule
  is refused until its settlements are unlinked. Moving the due day of a repeating commitment (`recurring`, `fixed`, `gam3eya`, or a debt in installments)
  keeps paid historical dates on their original days (`historicalSettledDays`) and applies the new due day from the next unpaid date onward (`nextDueAfter`, advancing to the next month for monthly rules when moved forward inside an already-paid month),
  preserving total installment counts on counted plans; unrelated edits (such as renaming) leave `startDay` and unpaid dates untouched, and windowed readers load pre-`startDay` settlements of counted rows (`listSettlementsForSchedules` / `historicalSettlementConditions`) so moved counted plans never produce extra dates. Ended commitments refuse new settlements in `payDue` and `settleInTx` until reopened.
  A repeating commitment's new price applies to every unpaid date (past, today and future): `updateCashflow` pins only
  dates that already have a settlement to the price they were billed at (an `amount` override via `planRepriceOverrides`),
  clears any stale unpaid `amount` override up to today, so a raise never reopens paid months, a lower price never
  conflicts with them, and unpaid dates take the new price immediately (a one-off or a debt keeps the refusal). A gam3eya's
  payouts not yet received follow its amount, months and first day (`alignPayouts`), and stop, pause and come back with
  it. A bill that varies (`amountVaries`) states an estimate until it is paid. A charge the person links by hand is the
  whole of a subscription's or a bill's date, and of any other date when it is within 15% of its amount (`settleInTx`);
  when that is less than the price, the settlement closes the date (`closes_due`): the date comes to what was paid while it
  is linked, and asks for its price again once a payment of it is unlinked or deleted (`dropSettlements`), or the amount the
  person gives it.
  The allocated amounts are read with `FOR UPDATE` after taking the expense lock, so concurrent settlements for
  different schedules cannot reuse the older transaction snapshot and allocate that payment twice.
- **Free until payday** (`cashPosition`): the wallets as last entered, minus what is due and unpaid before the next
  payday (the profile's salary day, else the first of next month), with confirmed income added apart and estimated
  income apart again; unknown amounts, unconfirmed dates and undated commitments are listed, never subtracted. Of the
  dates of the last 400 days that passed, a commitment owes its latest one, those partly paid, and those the person said
  are not paid («لسه», left unticked in `settlePast`, or not covered by the `paidSoFar` given with the commitment, `restUnpaid`).
  Older ones nobody marked, and the latest unpaid one when a later date was paid, are returned as `unmarked`, and the
  calendar shows them as one line that opens the hub. While no wallet has a balance somebody gave (`wallets.known`, `balanceGiven`),
  `freeBeforeIncome` is null: the calendar's headline is what is due, with a button to add a balance, and the voice call
  names no figure. Decimal throughout.
- **Without a network** the calendar keeps the last plan it received and says it is old; with none it says it could not
  load it, and a month whose spending did not arrive says so above the grid (`coachOverviewProvider`,
  `calendarMonthStatsProvider`).
- **Suggestions** (`suggestPayments`): eligible payments from ten days before a due date to today (two months after it at most), using the amount still
  free after all allocations, that carry a sign of it: what is owed to the pound, its very person, a word of its title,
  or the commitment's own filing at close to its amount. A payment that names someone else needs close to the amount and
  either the word or the filing. Exact amounts come first, then the closest to the date.
  Fully allocated, unconfirmed and wrong-direction payments are excluded. An entry of the business pays a commitment like
  a personal one and keeps its own category; only a debt takes personal entries alone (`canPayCashflow`). Multiple schedules on the same
  day are selected by schedule id; nothing is linked without the user's tap or consent.

A coaching plan (`coaching_plans`, `coaching_steps`, `api/services/coach/plans.ts`) is what the user accepted with the
coach: a title, a goal in their words, the figures it rests on (`evidence`), up to eight steps (a spending limit a day
for a category, a saving, a payment, recording, a review), and a review day. `acceptPlan` saves it as the one active
plan in a transaction; a plan it replaces ends as `replaced` and its reminders stop. A step is done by the user's word
or the records, never inferred from a balance. A reminder is its own consent: `setReminder` (a future time, the day and
hour read on Cairo's clock) raises the step's reminder revision; the `coaching-reminders` job (every five minutes,
`scheduleProtectedJob` in `api/boot.ts`) delivers each due one as an in-app notification, then a push that opens the calendar; the notification is written in the same transaction that
moves it from `scheduled` to `sent` for that revision (`deliverDueReminders`), so a restart, a retry or a second
replica sends nothing twice and a moved or cancelled reminder never fires the old one. Due reminders are processed in
pages within a three-minute time budget, returning delivered, failed and remaining counts. The notification says a step is
due, never an amount.

The page «خطتك والتزاماتك» (`/plan`, linked from the More page) shows what is free until payday
with every unknown named, the active plan with its steps (done, skipped, back), a reminder per step (set on Cairo's
clock, cancel), the due dates of 45 days either side with a payment to confirm from the suggestions or "paid off the
records", and a form to add a commitment or expected income. A partial date shows the amount paid and remaining;
paid dates can be opened to inspect and unlink each settlement (`coach.unsettle`), which never deletes or changes
the ledger payment. `coach.overview` reads schedules and settlements once each (`loadCashflowsAndSettlements`, reusing
settlements for varying-bill estimates), includes settlement ids scoped to the same account and 90-day window, and
returns no schedules, dues or settlements when the plan's `commitments` feature is off (`coach.addCashflow`,
`updateCashflow`, `settle`, `unsettle` and `paymentSuggestions` use `commitmentsProcedure`). The [voice call](voice-calls.md)'s coach reads the same
figures and saves plans, steps, reminders and commitments through the same services after the user's consent.

## Commitments hub (التزاماتي)
Decision 0051 makes every scheduled payment one system on `scheduled_cashflows`, used by the app's «التزاماتي»
(`commitments.*`, `commitmentsProcedure`: the `commitments` plan feature the admin turns on per plan).
- **Five shapes** (`api/services/coach/schedule.ts`, pure, Cairo days): `fixed` (N equal installments from `startDay`, counting
  `paidBeforeCount`), `schedule` (its own `items` of day and amount: school fees), `recurring` (rent, bills,
  subscriptions, salary; an amount, or `amountVaries`), `balance` (a debt of `totalAmount` repaid once, in
  installments, the last of which is what is left of the total, or undated: its one open "date" is keyed by `trackedFrom` and stays open until paid) and `gam3eya`
  (the monthly share; each payout is a row, `direction` in, whose `parentId` is the share's: one per share). An occurrence
  carries its number of the total, its label, and `effectiveDay` after a move. `commitment_overrides` skip a date,
  move it or change its amount this time, keyed by the day the rule computed, so links stay put; editing a schedule's dates
  (`replaceScheduleItems`) replaces those moves and amounts on its unpaid dates; a skipped date is
  `skipped`, never owed. `wholeSchedule` lists every date of a commitment, first to last (five years ahead when it has no
  end), and `progressOf` reads what was paid and what is left from that whole list, never from a window of it; what is left
  of a debt is its total less everything paid.
- **Creating** (`createCommitment`): each shape checks its own fixed fields (`commitments.create`); a person named in the
  form («فريدة اختي», «محمد ابني») becomes or reuses a contact (`contactName`, `beneficiaryName`). The row, its dated
  items, its gam3eya payouts and what was paid before it are written in one transaction, so a failure leaves nothing
  half-made. The app sends one `clientRequestId` per form, the same on every tap (a flat's second commitment gets
  `<key>:1`); a save under a key that already made a commitment returns that commitment
  (`scheduled_cashflows_client_request_unique`, migration 0058), so a save whose answer was lost and is tried again
  is stored once, and two tries at the same moment meet the unique index and return the first. The voice call's
  `commitment_add` sends its draft's key (`vc:<call>:<draft>`). A save whose answer did not arrive tells the person
  another tap is safe (`cmSaveUnsure`). Rows made before the key, and callers that send none (the parked website's
  `coach.addCashflow`), are not protected; duplicates made before it are left as they are. When dates had already passed
  and nobody said what was paid so far, `create` returns them as `past` and the app asks once «أنهي دول اتدفع؟»
  (`PastDatesSheet`): `commitments.settlePast` declares the ticked ones and marks the rest unpaid, so nothing asks about
  them again. A debt or an amount due on one day is not asked about: it is entered because it is still owed.
- **Editing** sends a commitment as it is stored, by its shape: the name as typed, the count in all with what was paid
  and what is left beside it, a debt's total and way of repaying, a schedule's own dates. Whom it is with, the direction
  and a gam3eya's turns are set when it is added, and the form says so. A schedule's date that has a payment is shown and
  not editable until the payment is unlinked, and `replaceScheduleItems` refuses a list that moves, reprices or drops one;
  a date without its day or amount is asked about before anything is saved.
- **Pausing and coming back** (`setCommitmentStatus`, `updateCashflow`): `stopped_on` keeps the day a commitment was paused
  or ended. A stopped rent, bill, subscription or income asks for nothing meanwhile, and on resuming its unpaid dates since
  that day are skipped (`commitment_overrides`); what was late before stays late. An installment plan, a debt or a gam3eya
  still owes its dates, so resuming returns the unpaid ones as `past` and the app asks which were paid
  (`PastDatesSheet`).
- **The hub** shows each date that waits on the person under «محتاجة رد منك», then the next five dates coming up with
  one row per commitment, leaving out a commitment that is already waiting, then every active and paused commitment's
  card; ended commitments are included in `commitmentsOverview` (excluded from active dues, monthly totals and remaining
  installments) and can be opened from the hub's «منتهية» filter to review their payment history or reopen them (while hiding pay buttons, say-to-pay hints, reminder controls and open-date mutations until reopened). A
  commitment saved without a picked brand gets one when its title or company names a catalog entry of a fitting kind in any form («اشتراك تشات جي بي تي» is ChatGPT; a debt, rent or salary never gets one; a tie gets none; `api/services/coach/commitment-brand.ts`, decision 0074). A
  subscription can carry a `catalogSlug` from `subscription_catalog` (and is then filed under the catalog's own subcategory, «منصات مشاهدة» for Netflix, by `catalogFiling`, unless the person chose a category) (name, Arabic name, match tokens, brand colour
  and real logo, `commitments.subscriptions`, in the seed's order with its section as `group`). A debt can say what
  was repaid before it was added (`paidSoFar`, declared over its first dates by `declarePaidOnDates`), as a school's
  fees can. The app's form for each type is `mobile/app/lib/src/features/commitments/commitment_form.dart` (normalizing Arabic-Indic digits on count and turn fields as well as amounts): a
  subscription's renewal (monthly, every 3 months, yearly), next charge, automatic or by hand (`paymentMethod`) and
  free trial; an installment's financing company or a loan's bank, what is left and how many in all; a flat paid
  every 1, 3, 6 or 12 months (`intervalCount`) with its one-off payments saved as a second `schedule` commitment;
  named school fees and what was paid; lessons monthly or weekly until an end; rent with its landlord and contract
  end; a bill by type with an estimate when it varies (`amount` with `amountVaries`); a card's due date; a debt's
  person from the contacts; a gam3eya's holder, its shares (one to three: one share's amount is paid per share every month, and each share collects on its own turn, `gam3eyaTurns`, one payout row per share) and payouts; income by kind. Each type starts with a fitting reminder
  (a day before an automatic charge, two before a trial ends, a week before a flat's or a school's amount), and the
  same service or name is asked about before it is added twice.
- **Where payments are filed** (`filingOf`): the commitment's own category if set, else its kind's: installment, loan
  and property under أقساط وفوايد › أقساط, school, university and lessons under تعليم, rent under سكن › إيجار,
  subscriptions under اشتراكات, a debt or gam3eya as its financial movement (`movementKind` loan or gam3eya), a card
  as a card payment.
- **Paying from the app** (`payDue`, `commitments.pay`): writes the payment through the ledger writer filed as above
  (with the outbox item's `clientRequestId` when a sentence asked for it), on the day (`date`, never a coming one) and
  account (`walletId`) it was paid, and settles the date in the same
  transaction, so a payment the date refuses (already paid, more than it owes) leaves no ledger row. An amount nobody
  stated is refused for a bill that varies. Above a debt's installment the rest pays the next ones (`partsOf`).
  One sheet does it everywhere, the hub, a commitment's page, the calendar and the open-app question (`PaySheet` in
  `mobile/app/lib/src/features/commitments/commitment_ui.dart`): when `commitments.paymentsFor` finds payments already
  recorded that could be it, they come first, and one of them is linked or «لأ، سجّلها دلوقتي» chosen before anything is
  recorded; then the amount, the day (the due day when it has passed) and the account are shown, and more than what is due
  is confirmed once. The sheet sends one `clientRequestId`: a
  payment sent again under its key returns the one the first try recorded (linked again if that link was undone).
  `record: false` declares it paid off the records. `commitments.link` and `commitments.unlink` link or unlink a
  recorded payment; unlinking never touches the ledger row, and a link sent again after a lost answer returns the one made.
- **Linking what is saved** (`matchSavedExpenses`, called by `expense.create`, `expense.batchCreate` and
  `expense.answerClarification`, `expense.commitPartialReading`, which return `commitmentLinks` and, for a payment the
  bank's message had recorded, `samePayments`: the app says it and asks nothing more; `commitments.linksFor` reads the
  result again for a save whose answer was lost, or came without them because an earlier request had saved some of its rows): `decideMatch` (`api/services/coach/matcher.ts`, no model, no category) links only when one commitment is named strongly (title
  or catalog alias in any script and spelling by the consonant key `sameName` (decision 0065), also read without a fused «و» «ب» «ل» «ف», or said in pieces («دفعت تشات جي بي تي» for ChatGPT, decision 0074); a learned phrase; the payment's
  matching contact; or, for rent, the word «إيجار» accompanied only by home words, a month, or the commitment's own title/landlord (`isHomeRentOnly`, checked even when the title such as «إيجار» or «إيجار الشقة» or a learned phrase matches — sentences naming extra nouns or another landlord such as a car, shop, pitch, beach flat or different person ask instead of auto-linking), no rival is named too (a commitment whose own amount is known and
  differs is not a rival of one whose amount is exact), the
  amount is exact (k installments when the sentence says «قسطين» or «2 قسط»; any part of a debt repaid by its contact, however early, over its installments from the nearest and never above what is left; any amount for a bill that varies; a subscription or bill price that moved by at
  most 15%, which that date takes, and `priceChange` is returned for the app to offer the new price),
  `canPayCashflow` allows it, and the date is open (ten days early, or late). The date paid is the open one nearest
  the payment within ten days either way, else the oldest open one, so one missed month never shifts the next.
  Installment kinds also need «قسط», «اقساط», «قسطين», «تقسيط» or «مقدم» in the sentence. A near match becomes a
  question (`commitment_questions`, `kind` link, candidates); anything weaker is nothing. With
  `commitments_auto_link_enabled` off every match is a question. A link teaches its phrase (+1 in
  `commitment_hints`; the naming words only, without verbs, numbers or generic words). Unlinking an automatic or answered link takes 2. The model's proposal and a learned
  bank sender are weaker evidence. An exact amount with one such clue can produce a question. The matcher reads
  the owning item's clause for a multi-item reading. It never uses the rest of the sentence as evidence for
  that item's commitment. Cash and own-account movements cannot settle obligations, and a card repayment
  can only settle a card commitment.

  The `commitment-match-sweep` job (every ten minutes) runs the same matcher on the durable ledger queue for
  bank and typed payments. For bank entries it rechecks the plan's `commitment_capture_link` feature. The
  recent scan over the last 20 minutes covers bank rows created before durable queuing. A bank payment the capture
  worker just recorded does not wait for it: `matchCapturedNow` (`api/services/coach/reminders.ts`) runs the matcher
  for it at once under the same plan rule, and the sweep only picks up what that missed.
- **Naming without an amount** (`commitmentForSentence`, `commitments.forSentence`; the active or the passive way,
  «اشتراك شاهد اتدفع», `isPaidCommitmentNarration`): «دفعت نتفليكس» returns the one
  commitment it names strongly and its open date, so the app offers one button that pays it; not when what it came to is
  unknown or a guess.
- **Questions when the app opens** (`pendingQuestions`, `answerQuestion`): dates of the last 60 days that passed
  (starting the day after the due date, never on the due day itself) with
  no payment (`commitments_due_prompt_enabled`), five at most, and open link questions, which offer only dates still open.
  A date an open link question names is not asked about apart. «دفعته» opens the pay sheet; «اتدفع بره التسجيل» declares
  it (through the sheet when the amount is a guess); «لسه» (`not_yet`) says it is not paid, snoozes for three days and
  asks once more, then stops on the second «لسه» (`not_yet_final`, also written by `settlePast`) while remaining counted
  as unpaid in `cashPosition`; the app's
  skip only stops asking (`skip`); a link answer is a candidate's `cashflowId:dueDay` or `none`.
- **Hub and page** (`commitmentsOverview`, `commitmentDetail`, `commitmentsMonth`): each commitment with its progress
  (paid of total, what is left, the next date, how many are overdue), the open dates of 60 days ahead and those
  overdue, this month's due, paid and left (counted over the person's running payday cycle when a payday is set); one
  commitment with every date to its end (a year ahead for an open recurrence) and the payment linked to each with how
  it was linked; a month's dates with the service's colour and logo for the calendar. The page says what to say when
  paying it (`sayHint`, with «قسط» added for an installment kind whose title lacks it).
- **Reminders** (`api/services/coach/reminders.ts`, job `commitment-reminders`, every five minutes in `api/boot.ts`, for plans with
  `commitment_reminders`): for each open date, the stages
  `before` (the commitment's `remindDaysBefore`, else `commitments_remind_days_default`), `due`, `after` (the next
  day) and `week1`/`week2` (`commitments_overdue_followups`), from the hour `commitments_remind_hour_default` unless the
  commitment sets one, each told once per date, stage and channel (`commitment_reminders`, unique).
  `scheduled_cashflows.next_reminder_at`, under an index, says when each commitment is looked at next: the coming stage of
  its dates, or a month ahead. A pass takes those whose moment has come, 300 at a time, until none is left; one
  transaction writes the bell item, the `commitment_reminders` rows and the next moments, and the push follows from the
  rows' `delivery`, so a pass cut anywhere is finished by the next one (what was queued on an earlier day stays in the
  bell only). A change of the dates, the price or the reminder settings writes null (`REMIND_AGAIN` in
  `api/services/coach/cashflows.ts`), which is "at the next pass"; a change of the admin's defaults does it for everybody
  (`remindAllAgain`).
  Several dates due together become one notification (`commitment_due`, to `/commitments`) in the inbox and by push; money
  to pay and money to receive are named and added up apart («عليك: … ليك: …»), and dates of one direction use the same line for theirs.
  A charge taken automatically (`paymentMethod` card, auto_debit or app) is worded as one: «هيتخصم قريب، اتأكد إن في
  رصيد كفاية، ولو عايز تلغيه ده وقته».
  WhatsApp sends only with `commitments_whatsapp_enabled`, a template (`commitments_whatsapp_template`, two body
  variables: title and text), the plan's `commitment_whatsapp` feature, inside `commitments_whatsapp_hours` and under
  `commitments_whatsapp_daily_cap`; the WhatsApp outbox (`enqueueMessage`) then checks the person's consent and
  opt-out.
- **The app** (`mobile/app/lib/src/features/commitments/`): the hub from More and the Record tab's card; a commitment's
  page with its reminder sheet (days before, hour, off) and each date's actions; adding by type with that type's
  fields, the companies of each type as logo chips (`commitments.subscriptions` with `kinds`: installment companies,
  phone and internet lines for those bills, clubs and insurers for "other", decision 0066; a picked one is the
  commitment's catalog entry), «ضيفه لالتزاماتي» on a transaction (the form opens with its name, amount and day, and
  `originExpenseId` makes that payment pay the first date), a subscription picked from the catalog with its logo (else its initials on its brand colour,
  `mobile/app/lib/src/features/commitments/subscription_brands.dart`); the calendar's day cells with the first commitment's mark and the day's sheet with
  «دفعته», and its list of due dates, which pays, unlinks and stops through the same `commitments.*` procedures (its grid
  shows a calendar month whatever the payday is; when the plan's `commitments` feature is off, the calendar hero hides the commitments total and `DayTransactionsSheet` skips `commitments.month` and hides dues); the record flow's notice after a certain link (undo unlinks; at a moved price it offers «خليه السعر
  الجديد», which updates the commitment's price from the next date), or a notice with «اختار» that opens the question
  sheet only when tapped (nothing opens on its own; an unanswered choice waits on the commitments page), and the
  «دفعت Netflix · 240 ج.م» button on a clarification. `CommitmentPromptHost` in the app shell asks the open-app
  questions at start and after six hours away.

## Goals
- `goals.list` returns the user's goals, each with what is saved toward it, what is left and what that asks of each
  month until its date (`api/services/goal-savings.ts`), and, when the plan has no goal analysis, an upsell.
- `goals.addContribution` records money put aside (`goal_contributions`; a request sent again with its id is stored
  once), `goals.contributions` lists the newest and `goals.removeContribution` takes one back. A contribution moves
  nothing in the ledger or the wallets. The mobile goal card and sheet show the progress; the assistant and the call read
  the same figures, and the month picture and the suggested question about a goal plan from what remains.
- `goals.create`: a title, a description of up to 120 characters, a target amount and date. The number of active
  goals is the plan's `goals_active_limit_<plan>` (3 on Free by default, 0 = no limit); the assistant's goal action
  applies the same limit.
- `goals.analyze` (the plan switch `feature_goal_analysis_<plan>`, Pro and Ultra by default): asks the console's models for «تحليل الأهداف», then Gemini with `ai_model_pro` (`api/lib/feature-routes.ts#resolveFeatureRoutes`, after `assertAiBudget`) for a plan,
  weekly actions, alerts and progress from the goal, this month's spending and the profile summary, records the
  tokens and saves the plan on the goal.
- `goals.update` changes the title, note, amount and date in place: the id, status, analysis, creation date and linked
  budgets stay, and the plan's limit of active goals does not apply. It takes notes of up to 2,000 characters, because
  the assistant writes longer ones than the form.
- `goals.setStatus` (active, completed, paused) and `goals.delete`, which also unlinks the goal's budgets. These and
  `goals.update` answer `NOT_FOUND` when the user has no such goal.
- On the home screen the goal card shows only while the user has no active goal and has not dismissed it; the list
  with statuses is in the profile view.

## Business mode
A plan feature (`feature_business_<plan>`, Pro and Ultra by default; `businessProcedure`). A user has one active business with categories that Understanding considers in
business mode:
- `business.suggestCategories` asks the console's models for «اقتراحات فئات النشاط التجاري», then Gemini on the server's key (`resolveFeatureRoutes`, after `assertAiBudget`, reply capped by `business_max_tokens_<plan>`) for categories with Egyptian keywords and examples from the business
  description;
- `business.create`, `business.update`, `business.addCategory`, `business.updateCategory`, `business.removeCategory`
  (a soft delete) and `business.linkContact` change the categories the classification cache key carries, so the
  next parse sees them;
- `business.delete` removes the categories, turns linked contacts back into personal ones, moves the business rollups
  and items to personal, and deletes the business in one transaction.

A plan without the feature is told on the first screen of Settings → business: `pro.myPlan` returns `features.business`
from the same settings the server gate reads, and `src/components/settings/BusinessSettingsView.tsx` shows the lock and a
link to the plans instead of the setup steps, without calling `business.get`. A FORBIDDEN answer from `business.get` (the
plan changed meanwhile) locks it too, and an answer without `features` (an older server) leaves the decision to
`business.get`. The home screen (`src/pages/Home.tsx`) also asks for the business only when the plan includes it, so a
free account sends no request the server refuses; without `features` it asks for none.

The business types of `business.types` come in the app's language (decision 0088).

## People
- `profile.listContacts` counts each person's items from `expenses` and filters personal, business or silenced people.
- `profile.addContact` refuses a name already there in any spelling (`contactNamed`); `profile.updateContact` changes the name, relation, type, business
  or silence.
- A name is kept exactly as given: «أبو علي», «أم محمد» and «الحاج علي» are whole names, and so is someone known by
  another's relation («ابن عمي», «مرات أخويا», «محمد ابن خالي») (`splitNameAndRelation` in
  `api/lib/relationship-normalizer.ts`); a relation comes from its own field, or from "my" or "your" someone said beside
  the name («سلمى أختي»). Only a preposition or «و» the sentence fused to the name is taken off («لأحمد», `withoutPreposition`).
  `addDynamicContact` finds a person in any spelling of the whole name. Two people of one name are told apart by relations
  that cannot both be (`meansAnother`): beside محمد the brother, «محمد صاحبي» is added as «محمد صاحبك».
- `profile.deleteContact` removes the name from the profile's older people lists, detaches the person's items and
  deletes the contact. With loans or debts between them the row stays with `archived_at` and keeps those, so what was
  lent and repaid still nets and an open balance stays under the name; the person leaves every list, and naming or adding
  them again brings them back. `profile.mergeContacts` moves the second person's items and commitments to the first and
  keeps the richer relation, type and business.
- The person's sheet in the app lists the entries linked to them and those that only mention their name and are linked to
  nobody else (`personTransactionsProvider`), and a button goes on to the older ones until both are finished.
- Understanding reads the owner's current contacts when it processes the next sentence. Adding, changing, deleting and merging a person bump the ledger generation, as every change of an account does: it is the version the app compares when it comes back (decision 0098).

## Where to change what
| To change | Edit | Check with |
| --- | --- | --- |
| What moves with a saved, edited or deleted row | `api/services/ledger-writer.ts` | `tests/ledger-writer.test.ts`, `tests/ledger-row-locks.test.ts`, `tests/expense-rollups.test.ts` (`npm run test:db`) |
| How a write updates the daily totals, and the nightly check | `api/services/expense-rollups.ts`, `api/services/rollup-reconciliation.ts` | `tests/expense-rollups.test.ts`, `tests/ledger-totals-scale.test.ts` |
| What a wallet's page, balances and debts read | `api/services/ledger-bundles.ts#walletEntryPage`, `api/services/wallet-balance-now.ts`, `api/services/debt-ledger.ts` | `tests/ledger-totals-scale.test.ts`, `tests/wallet-balance-now.test.ts`, `mobile/app/test/wallets_screen_test.dart` |
| Where old categories move, and how stored rows follow | `LEGACY_TAXONOMY` in `contracts/categories.ts`; the job in `api/jobs/taxonomy-migration-job.ts` | `api/jobs/taxonomy-migration-job.test.ts`, `tests/taxonomy-migration.test.ts` (`npm run test:db`) |
| The month summary or the statistics | `expense.getMonthSummary`, `expense.getMonthlyStats` in `api/expense-router.ts` | |
| Search and the expense list | `expense.searchTransactions`, `expense.list` in `api/expense-router.ts` | `api/expense-router.test.ts`, `tests/ledger-paging-and-export.test.ts` and `tests/ledger-scale-explain.test.ts` (`npm run test:db`), `mobile/app/test/ledger_paging_test.dart`, `mobile/app/test/transaction_search_screen_test.dart` |
| The export | `export.myExpenses` in `api/export-router.ts`, `api/lib/xlsx-writer.ts` | `api/export-router.test.ts`, `api/lib/xlsx-writer.test.ts`, `tests/ledger-paging-and-export.test.ts` |
| Deleting with an undo in the mobile app | `mobile/app/lib/src/features/ledger/offline/removals.dart` | `mobile/app/test/removals_test.dart` |
| Salary-cycle boundaries | `api/services/financial-month.ts` | |
| The home tabs and cards | `src/pages/Home.tsx` and `src/components/dashboard/` | `src/components/dashboard/NativeTabPanels.test.tsx` |
| Budget rules | `api/budget-router.ts`; the alert in `api/notification-engine.ts` | |
| Goals, their limits and the goal analysis | `api/goals-router.ts` | `tests/goals.test.ts` (`npm run test:db`), `mobile/app/test/goals_test.dart` |
| Business categories | `api/business-router.ts` | |
| People | the contact procedures in `api/profile-router.ts`; the screen `src/components/settings/PeopleSettingsView.tsx` | |
| Due dates, payments, what is free until payday | `api/services/coach/schedule.ts`, `api/services/coach/cashflows.ts` | `api/services/coach/schedule.test.ts`, `tests/coach-follow-up.test.ts` (`npm run test:db`) |
| Plans, steps and reminders | `api/services/coach/plans.ts`, the job in `api/boot.ts`, the page `src/pages/PlanPage.tsx` | `tests/coach-follow-up.test.ts` |
| The shapes of commitments and their dates | `api/services/coach/schedule.ts` | `api/services/coach/schedule.test.ts` |
| When a saved payment links to a commitment, or asks | `api/services/coach/matcher.ts` | `api/services/coach/matcher.test.ts`, `tests/commitments-ecosystem.test.ts` (`npm run test:db`) |
| Where a commitment's payments are filed | `filingOf` in `api/services/coach/commitments.ts` | `tests/commitments-ecosystem.test.ts` |
| Commitment reminders and their WhatsApp gates | `api/services/coach/reminders.ts`, the `commitments_*` settings | `api/services/coach/reminders.test.ts`, `tests/commitment-reminders-scale.test.ts`, `tests/commitments-ecosystem.test.ts` |
| The app's commitments screens | `mobile/app/lib/src/features/commitments/` | `mobile/app/test/commitments_test.dart`, `mobile/app/test/calendar_test.dart`, `mobile/app/test/ledger_test.dart` |

## Rules for changes here
1. Every write to `expenses` runs in a transaction with its rollup delta (`api/AGENTS.md`, rule 4) and bumps the
   cache generation afterwards; the nightly check is a safety net, not the mechanism. A new write goes into
   `api/services/ledger-writer.ts` (decisions 0027 and 0095), which is the only file that writes the table.
2. Filter by `userId` and `userType`, and check referenced wallets, businesses, goals and contacts with
   `api/lib/ownership-guard.ts`.
3. Build alternatives with `or(...)`: `and()` does not parenthesize a raw fragment, and an `OR` left bare inside it
   returns other users' rows (`api/AGENTS.md`, rule 3, checked by `tests/knowledge/architecture.test.ts`).
4. Days and months are Cairo business days (golden rule 6): use `api/lib/app-time.ts` or
   `getFinancialMonthDayRange`, never server-local dates.

## Tests
`api/expense-router.test.ts` (including the search's user filter and the person a saved item names),
`tests/ledger-writer.test.ts` (retries, the streak choice, refunds, several rows for one contact, edits, deletes and
the user-type pair), `tests/ledger-row-locks.test.ts` (other accounts save while one ledger is being written),
`tests/ledger-scale-explain.test.ts` (what a page, a search and a deletion read in a ten-year ledger), `tests/ledger-totals-scale.test.ts` (the same for a
wallet's page, balances, debts, the first suggestions and the budget check, and the nightly check beside a save),
`tests/ledger-one-writer.test.ts`, `tests/expense-rollups.test.ts`, `tests/taxonomy-migration.test.ts` and `tests/coach-follow-up.test.ts` (partial and
over-allocated payments, release on delete and edit, another account's ids, one schedule per installment plan, one
active plan, a reminder delivered once under two concurrent runs and never after it moved or was cancelled), whose
database cases run with
`npm run test:db` (`docs/guides/testing.md`), `api/jobs/taxonomy-migration-job.test.ts`, and
`src/components/dashboard/NativeTabPanels.test.tsx`. The commitments: `api/services/coach/schedule.test.ts`,
`api/services/coach/matcher.test.ts` and `api/services/coach/reminders.test.ts` without a database, `tests/commitment-standing.test.ts`
on MySQL (one balance per person whichever screen recorded the debt, long and late plans, partial, larger and varying
payments, a payment typed before it was asked about, links undone, relatives and people of one name, a deleted person), and `tests/commitment-reminders-scale.test.ts` on MySQL (6,000 people due the same day told once each across a server that stops,
an idle pass, a moved date), and `tests/commitments-ecosystem.test.ts` on MySQL
(a fridge linked on its own and undone, «دفعت نتفلكس», «دهان الشقة» left alone, two schools and a question, a debt
repaid in parts, a passed date answered «لسه» then «دفعته», a gam3eya's payout, a reminder sent once, an installment
plan moved in).

## Known issues
Checked against the code; each one names where it lives.
1. **Gap.** The chart's "budget" tab compares the month's spending with the user's budget for all spending
   (`budget.list`); with none it falls back to the profile's income or the month's income, and with neither it asks
   the user to make a budget. A user with only category budgets sees the income comparison there.
2. **Gap.** The Pro goal analysis is saved but no screen shows it; a goal created without a cost gets a target of 50,000 EGP
   (`src/components/goals/FinancialGoalsPanel.tsx`).
3. **Gap.** `business.get` returns the user's first business even when it is inactive.
4. **Gap.** Refunds the old bank-message intake recorded netted their category only when the merchant was one the
    engine knew well; the others were saved as income under دخل آخر and keep that filing, as do rows saved before
    decision 0010. A category can show net negative
    spending in a month when the purchase fell in an earlier one.
5. **Gap.** A commitment, a plan or a wallet cannot belong to a business: `business_id` exists on
    `scheduled_cashflows` and `coaching_plans` but nothing writes or reads it yet (`api/services/coach/`).
7. **Gap.** A service an admin adds without an Android app, a Microsoft Store app or a site icon shows its initials on
    its brand colour until the admin sets a logo (`mobile/app/lib/src/features/commitments/subscription_brands.dart`,
    [bank messages](bank-messages.md)); every service the seed ships has its real logo.
8. **Gap.** WhatsApp commitment reminders stay off until the admin sets an approved Utility template
    (`commitments_whatsapp_template`) and turns them on; the template's two variables are the title and the text
    (`api/services/coach/reminders.ts`).
9. **Gap.** The parked website's «خطتك والتزاماتك» page (`src/pages/PlanPage.tsx`) still adds and settles through
    `coach.*` and knows nothing of shapes, overrides or questions (decision 0050 parks it).

## Related systems
- [Recording spending](expense-capture.md): creates the items this system reads, and triggers the budget alert.
- [Bank and wallet messages](bank-messages.md): the wallet screens and the automated items.
- [AI Center](ai-center.md): answers questions from the same ledger and creates goals, budgets and wallets.
- [Reports, insights and the smart profile](insights.md): the salary day, the profile and the monthly report.
- [Notifications and WhatsApp](notifications.md): the budget alert template and delivery.
- [Plans and payments](billing.md): the Pro plan that business mode and goal analysis need.

### Installment attribution
`expense.listInstallmentPlans` groups linked settlements by plan and due date: partial payments on two dates never count as a fully paid installment on either. Unlinked keyword payments use net recorded personal amounts, not row counts, and remain estimates. A word shared by two plans is ambiguous; no final remaining amount is claimed by voice and the installment panel requests linking instead of displaying false precision. Business ledger payments and schedules are excluded from personal installment progress. `tests/coach-follow-up.test.ts` holds these boundaries on migrated MySQL.

## Versioned financial meaning and guarded cutover
`contracts/ledger-movement.ts` separates physical direction from economic kind. With
`capture_financial_version=cashflow-v1`, every new shared-writer row is income or expense, with
its kind and direction in `movement_kind` and `movement`. Loans and gam3eya payments/payouts enter expense/income respectively.
Own-account, cash, card-repayment and investment movements are excluded from those totals; their real direction
still enters wallet movement. Linked refunds remain negative expense in the purchase category. The SQL lens,
rollup deltas/reconciliation, direct expense/analytics/budget/goal queries, AI finance facts, export filters and
web chart use the same buckets. The legacy default remains compatible until cutover. The `cashflow-cutover` job
(`api/jobs/cashflow-cutover-job.ts`) runs the migration at boot and every ten minutes and turns the flag on once no
legacy row is left; with rows it cannot resolve it tells the admins (decision 0049). Rows the capture model wrote
(`promptVersion` sms-v4 or later) keep their linked fee and canonical kind.

Every ledger mutation locks the identity first. Both wallets of an internal movement are checked against the
owner pair; the destination is `counter_wallet_id` of the same row, not a second ledger row. Wallet views reverse that leg, and wallet
month sums include internal movement. Deleting a wallet removes its reverse links and balance-kind policy under
the same identity lock. Debt/gam3eya readers retain direction without requiring the old physical transfer type.
Taxonomy migration re-reads locked rows and does not rewrite canonical rows back to legacy types.

`npm run ledger:cashflow` previews bounded batches. `--apply` converts only known legacy directions; unresolved ids
and reasons are reported without financial text or amounts. `--apply --activate` takes the financial-flag exclusive
lock, waits for the writers' shared locks, and checks for any remaining unsupported type before enabling new writes.
`--apply --rollback` disables that flag and restores only authenticated migration snapshots whose financial fields
have not since changed. Snapshots are HMAC-bound to row and owner and tolerate MySQL JSON key order; edits and forged
snapshots are skipped. Keep compatible readers deployed during rollback; ordinary new canonical rows are retained.
This tool has only been exercised on a disposable local MySQL. No production conversion or activation has run.

Wallet balance semantics are deliberately explicit: `capture.walletKind` and `capture.setWalletKind` store a scoped marker
(cash/bank/debit/prepaid/credit/unknown) without changing the existing wallet table. A model observation changes the
balance only for known cash, bank, debit and prepaid accounts. On a credit card with `credit_position` and a known
limit it sets the position from the credit available; otherwise a credit limit or an unknown balance never overwrites
available cash.
Web and Flutter read the kind and direction of a row from its columns, and Flutter keeps them in its offline copies. A category-only edit preserves
economic nature; a deliberate kind change can supply `movementKind`. A chosen taxonomy purpose decides the kind with
one rule (`kindForPurpose` in `contracts/taxonomy.ts`, applied by `updateLedgerEntryInTx`): a transfer or investment
purpose names its kind (own_money/card_payment is a card repayment, own_money/cash a cash move, debts a loan); else
the sent or stored kind stays when the purpose allows it, and otherwise a spending purpose makes the row spending
(a refund when the money came in) and an income purpose income. So a bank transfer read as "to a person" can be
filed under groceries from the edit sheet, and an income purpose on money that went out is refused.

Real MySQL coverage: `tests/cashflow-ledger.test.ts`, `tests/financial-migration.test.ts`, writer, rollup, debt,
taxonomy and action undo suites. The cashflow fixture checks salary, rent, loans/repayment, two-wallet ATM movement,
purchases, fees, refund, gam3eya, owner-pair checks, old-editor compatibility and zero reconciliation drift.


The writer now exposes transaction-scoped edit/delete primitives. `linkedFeeAmount` edits a captured bundle in the same transaction; zero deletes the fee, date/wallet changes propagate, and parent deletion follows adopted fee events into tombstones. Caller-level undo can therefore release capture quota atomically with the deletion.


## Exact amounts, display bundles and wallet balance type
The new opt-in ledger/transaction lists group a captured fee with its parent without changing either stored amount.
`api/services/ledger-bundles.ts` uses an owned one-to-one SQL join, so concurrent edits cannot mix principal and fee
from different read snapshots. Orphan fees remain visible. `expense.getById` and search return flat rows with optional
bundle details. Flutter keeps those details offline and its editor sends principal plus `linkedFeeAmount` atomically.
Web and Flutter display up to two decimal places; summaries and speech do not discard piastres.

`wallet.getWallets` exposes balance kind and whether the reported balance enters cash totals after cashflow cutover.
The separate kind is not inferred from Visa/Mastercard branding. Known credit availability is excluded from the AI
wallet cash total and the coach's cash position, with owner-cache invalidation after a policy change. Its value can
still be displayed as available credit. Legacy untyped manual balances retain their existing behavior; automatic
observations still require a known kind. Conflicting policies do not make known credit into cash.
Wallet-kind data is retained when capture data is erased because the wallet itself remains.

Loan/gam3eya standing follows the stored kind instead of mutable category text; legacy categories speak only for a row
without a kind. MySQL sums each person's loans, all of them (`getDebtAndGam3eyaStanding`), and a loan that names nobody is
listed on its own. A deliberate nature change can remove the standing. Unlinked rows without a complete private phone
identity no longer cancel unrelated people. An explicitly chosen owned contact can teach a private full-phone alias;
plain names never make that link. Contact counts follow reassignment, and contact merge/delete take the identity
lock before updating ledger links. These rules are exercised against the disposable MySQL, not customer data.

Edits/deletion of a captured entry also clear a still-undelivered obsolete model-job notice in the same transaction.
This is cancellation, not a fabricated delivery timestamp; already delivered notices retain their historical receipt.

A category or subcategory edit marks the classification log linked to the original expense. In a multi-item reading, correction learning uses the uniquely matched clause.
Saved ledger entries return purpose labels, and the purpose's category and sub ids (`reportPurposeCategoryId`, `reportPurposeSubId`), when the current taxonomy version and the stored filing agree, `needsPurpose` for a captured payment saved without knowing what it was for, `needsWallet` when its wallet could not be told and `needsOwnPair` when it may be one leg of a move between the user's own accounts, `needsSameCheck` when a bank message may repeat a payment the user wrote (decision 0064) (`ledgerEntryWithPurpose` in `api/services/ledger-bundles.ts`). Flutter's edit sheet files a row with one choice, the purpose, beside the way the money moved (out, in, and in as money back from a purchase); the server derives the kind (`kindForPurpose`). A row filed before purposes keeps its old name until one is picked, and the person's own categories stay offered for money out. Flutter lists, details and save notices use these labels. Editing the category, subcategory or row type supersedes the original reading for display. Older entries and entries without a matching reading use their accounting category. Budget and reporting totals still use the stored filing.

The parked web statistics screen reads the purpose breakdown and asks the server for its matching transactions. Its manual and edit forms can send the selected purpose, and a transfer also specifies its financial kind and direction.

Ledger writes from the entry form and recording clarifications enqueue commitment matching with the expense
and its rollup in the same transaction. The normal path matches immediately. The protected sweep resumes a due
job if the request stopped after the ledger commit, refreshes the finance cache, and retries failed jobs.
When an automatic match allocates a payment to several dates, the allocations commit together. Deleting the
payment clears its pending job and releases its settlements.

Season totals and the previous-year comparison use signed net spending, so a category whose refunds exceed its
purchases is still included in the total and listed with its negative net.

The one-tap commitment suggestion for a recording clarification requires a completed first-person payment with
no stated amount. An existing question requesting a fresh statement suppresses the shortcut. The schedule cannot
fill a contradicted amount or stand in for a planned payment.

In `insertLedgerEntriesInTx` (`api/services/ledger-writer.ts`), an investment entry without an explicit direction
defaults to `outgoing` before `selectPurpose` validates its chosen purpose, matching the manual form's outgoing/incoming
direction selector for transfers and investments. Repeated saves under an existing `clientRequestId` return the existing
row only when the saved payload matches, throwing `CONFLICT` when details differ, and `expense.byClientRequestIds`
exposes owned rows by request key for lost-reply reconciliation.
