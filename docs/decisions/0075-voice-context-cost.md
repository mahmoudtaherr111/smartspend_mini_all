# 0075. The voice call pays only for the context it needs

Date: 2026-12-11. Builds on 0073 (gemini-4-live at MINIMAL).

## Context
A measured 333-second call cost $0.52, about 9 US cents a minute. Google bills a Live session's whole context again on
every model response, and the call's own split showed where it went: the user's earlier audio re-read on every turn
about 49% ($0.25, 84,484 tokens), text input about 34% ($0.18, 235,656 tokens, of which about 5,200 per turn were the
fixed instruction and tool declarations: 2,517 + 2,664 tokens by Google's counter), the model's voice 12%, thinking 5%.
Live has no context caching (Google's forum, 2026-10). The owner asked for less waste with no loss of accuracy.

## Decision
1. **A shorter instruction, every rule kept, only after the live eval.** Merging sections that say the same thing and
   leaving to the tool descriptions what they already give takes the instruction from 10,364 to about 8,950
   characters. It changes what the model hears on every turn, so it ships in its own change once the live evaluation
   shows the same pass rate or better. The tool declarations are not changed: they are already tight and are what the
   model picks a tool by.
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
5. **Renewal, off until measured (removed 2026-12-15).** Originally implemented behind
   `voice_context_renewal_audio_tokens`: once that much earlier audio was in the context, the call opened a fresh
   session beside the live one carrying the last 12 lines as text history and the figures read so far, and swapped in
   only while quiet and with no pending draft. Removed on 2026-12-15 after spoken evaluations showed accuracy loss
   (2/5 long calls passed, and the later smaller-window experiment passed 2/10 vs 8/10 for plain `v3`); the owner chose
   plain `v3` at full accuracy.

## Consequences
- With the shorter instruction, the fixed text is about 350 tokens a turn smaller, roughly 3% of the measured call's
  cost; the conversation keeps the same room either way.
- Renewal (and the later smaller-window experiment) saved 15 to 35% per turn on long spoken calls, but both lost
  accuracy (2/5 and 2/10 long calls passed against 8/10 for plain `v3`). Both were removed on 2026-12-15 so the call
  runs plain `v3` with `CONVERSATION_ROOM` (10,200 down to 2,200) and full accuracy.
