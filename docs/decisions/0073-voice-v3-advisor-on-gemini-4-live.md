# 0073. The voice call is one advisor on gemini-4-live at MINIMAL, with an analyst for deep thinking

Date: 2026-12-10. Supersedes 0016 (the coach rollout), 0017 (Ultra Thinking) and the Live-model part of 0006. Keeps
0018 (production boundaries) and 0019 (consent speech verified before playback).

## Context
The owner tested the call: absent on iOS (the Flutter call had no audio on either platform), weak and costly on
Android. The v2 brain was 3.8 Live speaking, with every calculation or judgement sent to `think` on the lightest text
model with a nine-second limit, and about 2,300 lines that patched 3.8's behaviour. Google released gemini-4-live on
2026-12-02. The owner asked for a full rebuild: a money advisor that handles any request by what it needs, never by
scripted scenarios, with full control from the admin console.

## Measured before deciding (scripts/voice-lab/g4-probe.ts, free keys, 2026-12-10)
- gemini-4-live accepts our setup, `languageCode` `ar-EG`, `customVocabulary`, `contextUpdate` (it used the new facts),
  and offers 92 Egyptian Arabic prebuilt voices.
- At MINIMAL it called the tool 8 of 8 times in about a second; at LOW 3 of 8, in about 15 seconds, with "بحاول تاني"
  retries: the same lost-tool failure 3.8's extended model had. The thinking level is fixed for a session.
- A tool answer sent while the model was still saying its line before the tool was taken in silently in 5 of 6 tries;
  held until that line ended, the number was said in 6 of 6.
- Four sessions opened and answered at once on each free key.

## Decision
1. Every call runs gemini-4-live with the session at MINIMAL (`voice_session_thinking`, admin can change it).
2. Deep thinking is the analyst (`api/services/voice/analyst`): a text model with native function calling, at the
   level the question needs (low, medium, high; never above the plan's `voice_analysis_max_level_<plan>`), with hard
   step and time budgets, reading and computing with the call's own read-only tools. Every figure it uses enters the
   call's fact ledger; a sentence with a money figure from nowhere is dropped.
3. One advisor for every user: the coach's rules became the instruction, with a scope (money in this app; other topics
   get one friendly sentence), effort routing by what a request needs, and investment boundaries (information and
   calculations, no picks, no predictions; FRA decree 57/2024).
4. Market facts come from the market service (decision 0072) through the `market` tool; Live's own Google Search is
   not enabled, so the domain policy, quotas and cache hold on the server.
5. Tool answers are held until the model's current line ends (`CallSession#flushHeldResults`).
6. Plan limits, per-user exceptions (`voice_user_overrides`), and every call's cost are the admin's.
7. Keys: one Google project per workload; live calls on `ai_api_key` (`ai_api_key_2` only when the first cannot open a
   session for a reason other than quota), text models on `ai_api_key_3` first; a quota answer never moves a workload
   to another project.

## Consequences
- The guards that existed only for 3.8 (lost-tool guard for the extended model, mode switching, coach rollout, Ultra)
  are deleted; the draft read-back hold of 0019 stays.
- The free tier has no Google Search grounding quota on our keys (429 on every grounded request), so certificates,
  bank rates and stock prices need a paid key or the admin's certificates table; gold and the dollar fall back to a
  labelled reference value.
- Free-tier terms forbid personal data: until the paid key, only testers with their consent and synthetic data.
