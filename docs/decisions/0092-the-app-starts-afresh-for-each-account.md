# 0092. The mobile app starts afresh for each account, and a deletion is durable from the first moment

Status: accepted (2026-12-23). Builds on [0022](0022-flutter-mobile-app.md), [0023](0023-mobile-app-lock.md) and
[0028](0028-capture-intake-from-phones.md).

## Context

Phones are shared, sold and handed down, so two accounts meet on one phone without the app restarting. The app holds
answers in dozens of Riverpod providers, and a rule that each of them must watch the session is a rule every new screen
can forget. The same goes for deletions: a call that waits for an undo notice to close depends on the notice, the
screen and the process all living long enough.

## Decision

1. **One scope of providers per account.** `AccountScope` (`mobile/app/lib/src/core/account_scope.dart`) keys the
   app's `ProviderScope`. When a session ends, or another account takes its place, the scope is thrown away and a new one
   starts with only what belongs to the phone: how the session ended and the phone's own choices. No provider has to
   clear itself, and an answer that arrives late lands in a scope nobody reads and is not written to disk.
2. **What is on disk names its account.** The ledger copy, the app lock, bank message capture and the unsent message to
   support go on sign-out. An expired session leaves them for the same person; the next sign-in compares accounts and
   drops what is someone else's. The native capture side tells the app whose token it holds
   (`CaptureStatus.ownerKey`).
3. **A deletion is written down before its undo is offered.** `RemovalQueue`
   (`mobile/app/lib/src/features/ledger/offline/removals.dart`) keeps it beside the outbox, hides the row everywhere, and
   sends it when the undo ends, when the app goes to the background, or at the next chance after a lost network or a
   closed app. A list that loads page by page keeps its pages and the person's place. A waiting sentence leaves the outbox at once and an undo puts it back.
4. **A notice with an undo ends by itself**, after eight seconds, or thirty with accessible navigation.

## Consequences

- Signing out rebuilds the whole widget tree; the sign-in screen follows within a frame.
- State outside providers (static fields, global keys, files) is not covered: rule 16 of `mobile/AGENTS.md`.
- During the undo the server still counts the entry, for a few seconds.
- `mobile/app/test/account_switch_test.dart` walks every tab with two accounts; `mobile/app/test/removals_test.dart`
  closes the app, loses the network and leaves the screen in the middle of an undo.
