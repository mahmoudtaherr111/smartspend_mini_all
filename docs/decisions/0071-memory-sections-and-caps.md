# 0071. Memory has sections, and each section has a cap

Status: accepted (owner, 2026-12-10, as part of the voice call rebuild, plan section 7). Builds on the slots of the
voice call's memory (`api/services/ai-memory/slots.ts`).

## Context

The AI memory (`ai_memory_items`) only grew, and it was easy to see in the code:

- no cap, no merging, no deleting: a row stayed forever, and "expired" was only a read-time filter on
  `metadata.validUntil` while the row stayed `active`;
- every voice call added a summary and up to six facts, and the chat up to five items a message;
- every reader looked at a recent window (the call's opening read the newest 60), so an old thing that mattered fell out
  of it with nobody noticing, and call summaries crowded the window;
- payday, income and rent lived twice: as memories (`income.payday`) and in the profile (`financialInfo.salaryDay`),
  which is what decides the finance periods, so the two could disagree;
- the call wrote `refusal` and `followup` rows that `MemoryType` did not list;
- embedding calls were not in the AI cost ledger.

## Decision

1. **Five sections, each with a cap an admin sets** (settings registry, `memory_*`), the cap held by every writer:

   | Section | What | Cap | Life |
   | --- | --- | --- | --- |
   | profile | a fact with a slot (work, family support, rent...) the app has no place for | 20, one value per slot | until it changes |
   | thread | agreements, plans, follow-ups | 10 | an end date; closed by a call that settles it |
   | boundary | preferences, declined offers | 10 | a declined offer 30 days |
   | episode | a call's summary | newest 5 whole; older folded into one digest per Cairo month; 12 digests | folded, not dropped suddenly |
   | note | "افتكر إن..." with no slot | 20 | the one used longest ago leaves first |

   `sectionOf(type, slot, explicit)` files a row: its slot first, then its type; a row the user asked outright to
   remember with no slot is a note. What leaves a full section is chosen by `keepScore` (importance, said outright, used
   in the last two months, slow decay); the row just written is never the one pushed out.
2. **Three columns on `ai_memory_items`**, no foreign keys: `section` (`varchar(20)`, default `note`), `valid_until`
   (`datetime`, null) and `last_used_at` (`datetime`, null), with indexes `(user_id, user_type, status, section)` and
   `(status, valid_until)`. `valid_until` makes expiry something a job can query across users; `last_used_at` is what
   "least used leaves first" needs and is written without moving `updated_at`, which readers use as "when it was said".
   `metadata.validUntil` stays, for existing readers.
3. **Caps are enforced where the write happens**: `putMemory` and `putEpisode` (the voice call), `api/services/voice/post-call.ts`, and
   `writeConversationMemory` (the chat) call `enforceMemoryCaps` in the transaction that wrote. The chat's way of writing
   and reading does not change, only the store holds it to the caps.
4. **A nightly pass** (`api/services/ai-memory/consolidation.ts`, job `memory-consolidation`, registered with `scheduleProtectedJob`, ticking
   hourly and running in the Cairo hour `memory_consolidation_hour`) does what time does: expire past end dates, keep the
   newest statement of a slot, merge repeats (same words, same numbers), move payday and income to the profile, fold old
   episodes, rewrite a joined digest with a text model, and delete retired rows after `memory_inactive_retention_days`
   (30). Deterministic rules come first and nothing waits for the model: a digest is first the joined lines, and the model
   rewrites it later. The model call goes through the same text path as the post-call summary (`askTextModel`,
   `voice_memory_model`), after the daily AI cost cap is checked, bounded by `memory_digest_max_calls`, recorded in the AI
   ledger as `memory_digest`, with a strict output shape and two refusals the code enforces: nothing that is never kept,
   and no number that was not in the input. A run is bounded (`memory_consolidation_max_users`), idempotent, and logs counts.
5. **The profile owns payday and income.** A statement in `income.payday` or `income.monthly` is written to
   `user_profiles` through `applyOnboardingAnswer` and `saveSmartProfile` (the path of `profile.submitOnboardingAnswer`) and
   is not kept as a memory; a sentence with no single clear number is kept as it was said. When the profile already holds
   another value, the newer statement wins by time; for old memories, when the profile cannot say when its value was given,
   the memory is flagged `profileConflict` and left, never said in a call, and reported in the pass's counts. Rent has no
   profile field, so it stays a memory; a field later means one line in `PROFILE_ROUTES`.
6. **The call's view of memory**: `buildCallMemoryBrief(identity, { budgetChars })` (default `memory_brief_chars`, 1,600)
   returns the text and the structured items, chosen by relevance (open or due first, then boundaries, then recency times
   importance); `recallMemory(identity, query, limit)` is on-demand retrieval through the retriever the chat uses. The
   snapshot's `memoryBrief` delegates to the first.
7. `MemoryType` lists `refusal` and `followup`. Embedding calls are recorded in the AI ledger (`channel: "embedding"`) with
   an input estimated at one token per three characters, since the provider reports none here.

## Consequences

- The store's size per user is bounded by the caps (about 80 rows at the defaults), so every reader's recent window
  covers all of it, and the call's opening cost is bounded by characters, not by how long the person has been a user.
- A folded episode and a dropped digest are deleted at once, with their vectors. A row a cap or the pass retires is
  `expired`, `replaced` or `done`, invisible to every reader, and deleted after the retention days.
- The chat's capsules (`ai_conversation_summaries`, one row per conversation) are not capped; they are not part of the
  call's memory.
- The migration for the three columns is generated once after the branches merge; the SQL that files the existing rows into
  sections and fills `valid_until` is in `db/backfills/0071-memory-sections.sql` and is appended to it.
  `tests/memory-sections.test.ts` runs it against rows of every kind and checks it files them as `sectionOf` does.
- Nothing yet closes a thread when the thing it waits for happens in the app; a thread ends by its date, by a call that
  settles it, or by the pass.
