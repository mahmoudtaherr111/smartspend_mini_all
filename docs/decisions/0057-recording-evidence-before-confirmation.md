# 0057. Recording evidence before confirmation

Status: accepted.

## Decision

A recording proposal needs evidence for the transaction, its amount, and its financial movement. The guard
detects superseded prices, unsupported arithmetic, contradictions and incomplete groups. Material conflicts
require a fresh statement and produce no ledger items. A supported proposal can still require review for an
unfamiliar category or a derived amount with an explicit calculation. A natural-language question from the
model about the sole missing amount can accompany an independently bookable purchase if the existing split
checks pass.

Recording responses carry whether a follow-up replaces its source. Text, voice and chat reuse this decision.
Completed drafts are not inferred from non-financial narration. Previously queued confirmation routes refuse
proposals whose recorded reasons conflict with this boundary, and commitment shortcuts apply only to a completed
payment without a stated amount.

The image path can keep the independently verified printed Egyptian-pound total as a manual review when its
components cannot be reconciled. It cannot auto-file that receipt on the basis of the rejected reading.

## Rollout

The event schema and model prompt are unchanged. Version the decision policy in the trace and saved reading
version. Automatic booking remains governed by existing release settings and acceptance evidence.
