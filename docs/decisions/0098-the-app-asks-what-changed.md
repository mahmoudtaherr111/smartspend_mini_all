# 0098. The app asks what changed, and a long history is read once

Status: accepted (2026-12-25). Third step of the ledger's layout, after 0094 and 0095; extends point 6 of 0095.

## Context

A person opens the app many times a day for a few seconds, records something, and leaves. What the app asks each time,
multiplied by everybody in the evening, is the load the server must carry; what each question reads must not grow with
the years an account has been in use.

## Decision

1. **Opening asks for each thing once.** What several places need has one provider: the profile (`smartProfileProvider`)
   serves the payday, the streak and the statistics. A page that edits the profile asks for it as it opens
   (`SmartProfile.ask`), and so does the app after the assistant changed something: a form that saves all its fields must
   start from what they are now. The session token says which kind of account it opens, so one question tells who is
   signed in.
2. **Coming back asks one small question** (`ReturnRefresh`). `appConfig.get` carries the version of the person's records
   (`ledgerVersion`, the generation their cached statistics are keyed by, moved by every change whoever made it), and
   `expense.getMonthSummary` the version its totals were read at. Equal: nothing is asked again. Moved: what the screen
   shows is. After an hour or on a new day the plan and the profile are too. A glance under a minute asks nothing. So the
   version moves with everything those screens show, not entries alone: an account made or a balance moved by a bank's
   message, a person, a waiting question (`tests/ledger-version.test.ts`). A question that got no answer is owed: the
   screens say they are offline, and it is asked again when the phone has a network, when another call reaches the server,
   or after a minute, then longer each time.
3. **A save says what it did.** `expense.create`, `expense.batchCreate`, `expense.commitPartialReading` and
   `expense.answerClarification` return the commitments it touched and the bank message that had recorded it, so the app
   loads the list and the totals after it, and the commitments only when one moved. When the server cannot say (the reads
   after the save failed, or an earlier request had saved some of the rows) it leaves this out and the app asks: the save
   stands either way.
4. **Bank messages are asked for when there is one** (`CaptureActivityWatcher`). The phone knows when it caught a message;
   the server is asked then, and again while it reads it. Otherwise every five minutes, and only while the page or tab that
   shows them is in front.
5. **A balance given long ago keeps its older part.** `user_wallets.settled_moved` is what the entries up to `settled_to`,
   forty days ago or more, moved it by, for the balance given at `settled_from`; a reading adds the entries after it. No
   write moves this figure: a write of an entry older than it drops it, a new balance does not match it, and a reading works
   it out again under the owner's lock. So it cannot drift, and nearly every write does nothing for it. This is why 0095
   kept no total, and it still holds: a total that each write moves would be one more figure to repair.
6. **An index for each question asked of a long list**: the newest bank messages, the messages still open, the payments of
   the dates shown, the newest notifications, the last conversations (migration `0077_bounded_reads.sql`). It adds columns
   and indexes in place and can run while the server works. `expenses` is not touched.
7. **The wait for the database is shared** (`fairTurns` in `api/queries/limits.ts`). When every connection is taken, finding
   out whose request it is goes first, then each account in a circle, and one account's reads hold at most a quarter of
   the pool. A transaction is never held back by its own account's reads. Somebody not signed in stands in the circle by
   themselves, not by their address, which a mobile operator shares between many customers.

## Consequences

- Measured on 784,750 entries (21 accounts of ten years, one of them with 15 entries a day, and 300 small ones), rows read
  for the heavy account, before and after: bank messages 14,094 and 102; the calendar's overview 18,544 and 2,771; the
  accounts 11,261 and 627; the questions on opening 2,429 and 69; a month's dates 2,428 and 48; notifications 1,501 and 50;
  conversations 801 and 30.
- One development process with ten connections, the same people doing the same things at an evening's worst rate (24
  actions a second, 234 requests a second as the app asked before): reads p95 4,547 ms before and 221 ms after, saves p95
  16.8 s and 570 ms.
- A build of the app that does not know `ledgerVersion` works as it did; an app without it in the answer loads the
  ledger again on a return.
