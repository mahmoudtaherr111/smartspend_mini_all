# 0076. The call speaks like an Egyptian friend who knows money, and says nothing before a fast tool

Date: 2026-12-15. Builds on 0073 (one advisor on gemini-4-live at MINIMAL) and 0075 (the context the call pays for).
Plan and measurements: the owner's local notes folder for the 2026-12-14 voice quality and cost work (outside git).

## Context
The owner found the call stiff: polite, half-formal Arabic («كلي آذان صاغية»، «بناءً على»، «حالياً»), the same
waiting line before every answer («هبص بصه على…»), and figures read out without saying what they mean. He set the
target at 3 US cents a minute on gemini-4-live (a subscription near 100 EGP) and accuracy above everything else; a
cascade of three models was considered and rejected by the owner on 2026-12-15.

Measured on 30 generated cases (seed 4242, typed turns) before the change: 53% of replies opened with a waiting line,
6% carried formal or scripted words (12% over the 194 replies of 10–11 December), 8% started with cut-off words
(«دلوقتي.تمام، اتسجلت»), 61% glued two sentences, reply length p50/p90 16/50 words, the answer's first audio p50
3.5 s. The instruction was 10,464 characters, 2,541 tokens by Google's counter, re-read on every model response.
A real 333-second call had spent most of its audio context on the model's own earlier speech (5,383 output audio
tokens, about 215 seconds of it), billed again on every response.

## Decision
1. **The voice is written in Egyptian Arabic itself** (`api/services/voice/brain/instructions.ts`): a friend who knows
   money, one or two sentences a reply, numbers rounded the way people say them, the account and category left to the
   card, a list of the formal and call-centre words never to use with what to say instead, and four lines that show
   the spirit (not sentences to repeat). The rules that protect money stay, each stated once; the instruction is about
   7,500 characters and 2,011 tokens.
2. **Nothing is said before a tool.** Reads, `calculate`, `record_draft`, `change_draft`, `confirm` and `cancel` are
   called with no lead-in, and the model never announces what it is about to do; the screen shows the wait. A «ماشي»
   allowed before `record_draft` was tried and dropped: it was sometimes the whole reply, with no draft. `analyze` and
   `market` get one short line. The lead-in cost a
   second of waiting, and its audio was billed again on every later response.
3. **A figure comes with its meaning**, and when a step is obvious, one offered as a short question. The call opens
   by name with the one thing worth raising (an observation, a follow-up, payday, a commitment due this week, now in
   the call facts), never "what do you need".
4. **Short read-backs**: «أسجّل مية وعشرين جنيه فطار؟», with the user's own word for the item; the category and the
   account are on the card. `calculate` says a result with piasters rounded with «حوالي» and keeps every digit.
5. **Fixes found on the way:** the late words of a held lead-in that ended in a tool call are dropped instead of opening
   the receipt; a confirm or cancel with a draft id the call never made means the waiting draft (the gate already
   admits only that draft, after the user's yes); after a draft tool that made no draft, «اتسجلت» is stopped until the
   user speaks again, and the tool asks for the confirmed number alone on the next try; a time or money limit reached
   mid-sentence lets the sentence finish.
6. **The evaluation measures speech and spoken minutes**: `scripts/voice-eval/style.ts` scores every reply, and
   `--audio` speaks each user line (Gemini text-to-speech, cached) and streams it like the phone app, so the cost of a
   minute is measured with audio in the context; `long-call` is a whole ten-turn call.

## Consequences
- On the same 30 cases after the first change: waiting-line openings 0%, formal words 3%, cut-off starts 0%, glued
  sentences 19%, words p50/p90 14/37, the answer's first audio p50 2.6 s, cost per turn $0.0149 against $0.0171, pass
  rate 26/30 as before. With every fix of this record, the same 30 cases passed 27/30 (against 26/30 before), and
  the cases that had failed were re-run until they held: a self-corrected amount, a budget cut (1/3 before, 4/4 after),
  a correction of a waiting record.
- Spoken calls (`--audio`, `long-call`, ten turns): about 1.6 to 1.8 US cents per user turn, so 6 to 8 cents a minute at
  the evaluation's quick pace of four to five turns a minute. The owner's target of 3 cents a minute is not reached on
  gemini-4-live by these changes: every response re-reads the fixed text (about 4,700 tokens) and the call's earlier
  audio, and a turn with a tool is two responses.
- Renewal (0075) was measured spoken: 15 to 33% cheaper per turn, but 3 of 5 renewed long calls said a wrong figure
  (sums done in its head after the swap; the renewed session now gets each figure's exact value and the rule that every
  sum goes through `calculate`), against 4 of 4 without it. It stays off: accuracy comes first.
- The call facts carry the cycle's biggest categories, daily average and the comparison with the same days before, so
  the questions nearly every call asks are answered without a tool call; the fixed text grows by about 150 tokens.
- The model may still choose a lead-in now and then; nothing in the server stops it, because holding every reply to
  check would add latency to all of them. A completion claim around a draft tool is held and checked.
- The read-back no longer names the category or the account aloud: a wrong category is caught on the card or later,
  not by ear. The business ledger is still said («للمشروع»).
