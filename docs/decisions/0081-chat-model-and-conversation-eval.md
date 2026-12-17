# 0081 · The chat runs on Gemini 3.5 Flash Lite, judged on whole conversations

- **Date:** 2026-12-17
- **Status:** Accepted (supersedes the default model of [0080](0080-agent-model-selection.md))
- **Related:** [0077 · One assistant for chat and WhatsApp](0077-one-assistant-for-chat-and-whatsapp.md), [0080](0080-agent-model-selection.md)

## Context

Decision 0080 chose `gemini-3.1-flash-lite` after 16 single-message cases scored on tool choice (16/16). The owner's
review of real conversations on 2026-12-17 found what that measure cannot see: replies cut or empty, a figure of the
wrong month, a day's food compared with all spending, a correction saved twice, sentences repeated, a draft called done.
Most were fixed in code (the guard's repair, the month picture, the repeat check, `amend_receipt`, model memory); what
was left was the small model's judgement. The app runs on the free Gemini API, so a stronger paid model was not the
answer the owner chose.

## Decision

1. **`gemini-3.5-flash-lite` is the chat's and WhatsApp's model** when the console names none
   (`AGENT_DEFAULT_GEMINI_MODEL` in `api/services/agent/model.ts`, every plan; `agent_gemini_model` still overrides).
   The chain falls back to `gemini-3.1-flash-lite`, then `gemini-3.8-flash`, when it is busy, also on the first step
   of a turn pinned to it. Thinking gets `THINKING_ALLOWANCE` above the plan's reply cap.
2. **The assistant is judged on whole conversations.** `npm run qa:agent-conversations -- --user local:<id>`
   (`api/qa/agent-eval/conversations.ts`) sends the six scenarios of `api/qa/agent-eval/conversations.json` through `runChatTurn` on a
   test account, checks by code (no empty, cut, failed or repeated answer; entries left saved as expected; time) and
   has `agent_eval_judge_model` (default `gemini-3.8-flash`) score the eight criteria of the review. It runs before a
   change of the instructions or the model; `api/qa/agent-eval/run.ts` stays for tool choice.

## Measured (2026-12-17, the test account, after phases 0–2)

| Scenario | Weighted score / 5 | Median answer |
| --- | --- | --- |
| S1 friend on a bad day | 4.85 | 1.8 s |
| S2 recording, correction, deletion | 5 (3.75 on a re-run: the judge took real entries for invented ones; its prompt now says they are records) | 2.7 s |
| S3 purchase and investment | 3 → 5 after the "left so far" line and one form of address | 2.3 s |
| S4 short follow-ups | 4.15 → 4.9 | 2.1 s |
| S5 trust, memory, limits | 4.75 | 2.9 s |
| S6 "am I stable", saving 300 | 5 | 2.3 s |

The six cost 4.32 EGP of model calls in all (about 0.13 EGP an answer). The owner's own scale before the changes,
on the same kind of conversation, was about 2.1.

## Consequences

- An answer costs a little more than on 3.1 Flash Lite and stays inside the Pro budget of 35 EGP a month for a
  heavy user; the console shows cost and answer quality side by side (`adminAgent.stats` `quality`).
- The judge is a model too: read its worst line before trusting a low score.
