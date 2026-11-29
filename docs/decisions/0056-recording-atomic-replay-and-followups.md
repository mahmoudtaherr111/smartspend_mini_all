# 0056. Atomic recording replay and recoverable commitment matching

Status: accepted.

## Decision

A recording request key is bound to the normalized submitted text or audio and the options that affect the
result. A conflicting retry returns a conflict before provider work. Create the reading log, any clarification
and the replay response in one transaction while the attempt still owns its lease. Account for provider work
even if that transaction fails. Keep a digest of a resolved clarification answer and its saved result so a
lost response can be returned on an identical retry.

Ledger recording writes enqueue commitment matching in the transaction that writes the expense and rollup.
Keep immediate matching for normal requests, with the existing protected sweep as recovery. Apply multiple
automatic allocations for one payment atomically. User deletion or account deletion also removes the queue row.

## Rollout

Apply additive migrations 0056 and 0057 before running the build. Legacy completed text requests can be checked
against their log, while older audio requests continue to replay by key. This decision leaves the automatic
booking release gate in [0055](0055-understanding-runtime.md) in force.
