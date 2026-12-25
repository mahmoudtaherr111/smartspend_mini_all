# 0098. Recording is checked by replaying a real model's answers, kept inside each provider's minute, and watched after a save

Status: accepted (2026-12-25). Extends [0052](0052-understanding-engine.md) and [0055](0055-understanding-runtime.md).

## Context

The app reads a sentence through `api/lib/understanding/`, a model and exact checks in code. Three things have to hold for
people who never see the reading: a change of the code must not change what is saved unnoticed, the evening peak must
fit in what the providers take a minute, and an entry saved without asking must be one people leave as it is.

## Decision

1. **CI replays a real model's answers.** `api/qa/understanding/recorded-replies.json` holds them for the labelled
   sentences; `api/qa/understanding/replay.ts` sends them through the parser, guard, policy, bridge and items, and `api/qa/understanding/replay-baseline.json` holds
   every outcome and ledger row, the totals and a fingerprint of the instructions. Any difference fails until somebody
   reviews and freezes it; at most 4% of automatic saves may be wrong. New instructions need a new `PROMPT_VERSION` and a
   real run, since a replay cannot say what a model does with them. The retired reader's benchmark is no longer a gate.
2. **Known traps are shown first.** Three wordings that models read wrongly with right words and a right amount (a
   purchase on instalments, a wallet top-up as money in, a relative as a stranger) are found by code
   (`api/lib/understanding/traps.ts`) for whatever model answers, and the entry is shown before it is saved.
3. **Recordings are paced.** The admin writes what each provider's project takes a minute
   (`understanding_tokens_per_minute`). A recording takes its tokens from the first provider with room, waits up to five
   seconds for room, and only then goes to one with no written number (`api/lib/understanding/pace.ts`). The count is in
   Redis. Nothing written means nothing is held. The instructions are not shortened to fit: accuracy first.
4. **Changes after an automatic save are counted.** An edit of the amount, kind, direction, filing or day, or a deletion, within a
   day marks the reading once. The `auto-save-watch` job tells the admins from 6% (`understanding_auto_save_alert_percent`)
   and turns automatic saving off only at a number the admin sets (`understanding_auto_save_stop_percent`, 0 by default). Turned on again, it counts from then. Readings that wait for a yes (a live call) are not counted.

## Consequences

- `npm run eval:understand` keeps each reply as the model wrote it, so a finished run becomes the next recording with
  `npm run eval:understand:replay -- --from <run folder>`.
- An allowance belongs to a provider's project and model. Extra Gemini keys count on the first key's number unless they
  have their own.
