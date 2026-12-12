# 0075. The voice call pays only for the context it needs

Date: 2026-12-11. Builds on 0073 (gemini-4-live at MINIMAL).

## Context
A measured 333-second call cost $0.52, about 9 US cents a minute. Google bills a Live session's whole context again on
every model response, and the call's own split showed where it went: the user's earlier audio re-read on every turn
about 49% ($0.25, 84,484 tokens), text input about 34% ($0.18, 235,656 tokens, of which about 5,200 per turn were the
fixed instruction and tool declarations: 2,517 + 2,664 tokens by Google's counter), the model's voice 12%, thinking 5%.
Live has no context caching (Google's forum, 2026-10). The owner asked for less waste with no loss of accuracy.

## Decision
1. **A shorter instruction, every rule kept.** `api/services/voice/brain/instructions.ts` went from 10,364 to about
   8,950 characters by merging sections that said the same thing and leaving the details the tool descriptions already
   give (how deep `analyze` goes, what `money_query` compares, when `memory` is used) to those descriptions. It shipped
   apart from the rest, after the live evaluation. The tool declarations were not changed: they are already tight and
   are what the model picks a tool by.
2. **Rules stay in the instruction, not in tool answers.** Moving domain rules into the answers of the tools that need
   them would shrink the fixed text further, but a rule that arrives with a tool answer arrives after the model chose
   the tool, and the choice is where most of the rules matter. Accuracy came first.
3. **The window is the fixed text plus a fixed room.** The sliding window counts the instruction and tools, so with a
   fixed 16,000/8,000 window a shorter instruction would only be refilled with older audio and save nothing. The window
   is now the fixed text's estimated size plus 10,200 tokens before it trims, down to 2,200
   (`api/services/voice/gateway/context-window.ts`): the room the conversation had before, held constant.
4. **Each response's context is recorded** (`voice_calls.metrics.context`: text and audio tokens re-read, the largest
   context, how often it shrank, the newest 60 responses), so a call's trace shows where its cost went turn by turn and
   whether Google honours the window for audio, which a forum report doubts.
5. **Renewal, off until measured.** With `voice_context_renewal_audio_tokens` above 0, once that much earlier audio is
   in the context, the call opens a fresh session beside the live one, carrying the last 12 lines as text history and
   the figures read so far with their refs (`api/services/voice/brain/call-so-far.ts`), and moves to it only while the
   call is quiet: the model idle with nothing owed, no tool running, no note or answer held, the user not speaking, and
   no draft waiting for the user's yes (its id lives in a tool answer the new session would not have). The old session
   closes after the swap, so the user never waits. A failed open tries again a minute later. The setting defaults to 0.

## Consequences
- With the shorter instruction, the fixed text is about 350 tokens a turn smaller, roughly 3% of the measured call's
  cost; the conversation keeps the same room either way.
- Renewal is the larger saving (estimated 20 to 40% on long calls, depending on how much old audio Google really keeps),
  not yet measured: run `npx tsx scripts/voice-eval/run.ts --arms v3,v3-renew --reps 2` with the project's keys and
  compare the pass rate and cost per minute, then a live call on a phone with the setting at 1500.
- After a renewal the model no longer hears the user's earlier tone, only their words; the figures and the thread
  stay. A renewed session that gets a new instruction (`contextUpdate`) gets the figures read so far with it.
