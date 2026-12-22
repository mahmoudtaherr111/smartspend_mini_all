# 0087. Calls on free Google projects: the person agrees first, a refused call moves, and busy lines answer usefully

Date: 2026-12-22. Completes 0086 (the pool of Google projects). Keeps 0005 (sealed keys) and 0085.

## Context
0086 made fifty calls at once possible and left four things open. Google may use what is sent to a free project, so
nobody may be connected to one unasked. A full line answered only «مشغول». The admin saw the lines of this moment and
nothing about yesterday. And the record said that a call a project refuses moves to another one, while the code ended the
call: the project was paused, and only the *next* call went elsewhere. No project had been added yet, so no user met it.

Measured on 2026-12-22: Google accepts the socket of a wrong key and then closes it with 1007, "API key not valid". It
is told apart from a quota refusal (1011), because waiting never cures a wrong key.

The session's thinking level was measured again on a free key: the 33 tuning cases of `scripts/voice-eval/corpus.ts`,
typed, about two runs each (108 runs, 12 lost to openings that timed out while the test machine was loaded). At LOW no
run called a single tool, and the assistant told the user of a technical problem; 1 of 48 passed. At MINIMAL 32 of 48
passed. A bare session with one tool and none of our code did the same: 0 calls at LOW, 6 of 6 at MINIMAL. Five sessions opened at the same
moment on one project were ready within 1.04 seconds, 25 of 25.

## Decision
0. **The live session stays at MINIMAL**, on free and paid projects alike.
1. **Agreement before the first trial call.** With `voice_trial_consent_required` on (the default), `voice.startCall`
   answers `trial_consent` when only free projects have room and the person has not agreed. The app shows what it means
   in plain words, records the answer (`voice.answerTrial`), starts again, and marks the call «مكالمة تجريبية». The
   agreement is a version of the text and a time in `user_profiles.preferences.voiceTrial`; a new text
   (`VOICE_TRIAL_CONSENT_VERSION`) asks again, and the calls tab takes it back. The settings key and paid projects never
   ask. Whoever has not agreed is still sent to a paid project when one has room.
2. **A refused call moves.** On a quota or key refusal, at the start or in the middle, the same call opens on another
   project as a new session that carries its history, up to three times; it ends only when no project takes it. A key
   refusal marks the project (`key_error_at`) until an admin saves a new key or a test succeeds, and a marked project
   takes no calls. If every active project is marked, calls are refused rather than sent to the settings key, which may
   cost money nobody chose to spend.
3. **Who may use a project.** `voice_projects.audience`: everyone, paid plans, or the free plan. `voice_reserved_paid_seats`
   keeps the last free seats for paid plans.
4. **Busy lines.** The refusal says about how long (the average of the last hundred calls shared between the calls on
   now, 30 seconds to 5 minutes), offers the chat, and offers one notification within two hours (`voice_line_waiters`).
   Paid plans are told first, then who asked first, and never more people than there are free lines. A line is not held.
5. **Lines are counted.** `voice_line_stats` keeps quarter-hour counts for 60 days: started, refusals by reason,
   Google's refusals, moves and peaks. No user is in it. From it the admin's page shows the last day and hour, a
   suggested `max_calls` per project, and admins are alerted when over 5% of calls (and at least 3) were refused for lack
   of a line within the last quarter hour or two, or a key was refused. The job is `voice-line-watch`, every minute.
6. **Dollar caps rest on free projects.** A free project costs nothing, so the plans' minutes and calls are the limit
   there; `voice_trial_cost_caps` brings the caps back. The cost at paid rates is still recorded.

## Consequences
- An app build older than this one has no agreement screen: on a free project it shows the server's sentence, which asks
  for an update. While testers hold older builds, keep `voice_trial_consent_required` off or give them the new build.
- `voice_max_concurrent_calls` (20) still caps all projects together: ten projects of five calls need 50.
- The cap over all projects and the reserved seats are read before the seat is taken, not in one step with it, so a burst
  can pass them by a call or two. Each project's own `max_calls` is atomic and holds.
- `voice_calls.project` names the project a call started on, not one it moved to.
- 0086's note on Google's terms about spreading calls over projects still stands, and a sentence of agreement is not a
  legal review under Egypt's data protection law (151 of 2020): that is the owner's to arrange before opening widely.
- **Only the voice is free at this scale, not what the call asks of text models.** Reading a sentence to record it, the
  analyst, the market lookup and the summary use the text routes and keys of the admin's AI setup, not the pool. On a free
  key on 2026-12-22 `gemini-3.8-flash` allowed 20 requests a day for the whole project, `gemini-3.5-flash` answered 503 or
  timed out, and `gemini-3.1-flash-lite` allowed 15 requests a minute for the whole project and answered in about 1 second
  (its daily limit was not reached). In the evaluation 7 of 19 recordings failed, by timeout or because no model answered;
  its users are on Ultra, whose default model is `gemini-3.8-flash`, while Free and Pro default to the lite model. Calls opened widely need a text route that is
  paid or has a known daily limit.
