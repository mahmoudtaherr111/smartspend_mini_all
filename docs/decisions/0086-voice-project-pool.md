# 0086. Live calls run on a pool of Google projects: five calls a project, a stop at 80% of its new input a minute

Date: 2026-12-20. Changes 0018 (capacity) and the rule in the call's gateway that one workload is never spread over
Google projects. Builds on 0005 (sealed provider keys) and 0085 (whose note on the free tier still holds, see below).
Measurements: the lab of 2026-12-20 (the probe script and its results are in the ignored `.agents/` folder).

Corrected by 0087 (2026-12-22): as first shipped, a call refused for quota ended instead of moving; from 0087 on it
moves, as point 5 says.

## Context
The owner has no way to pay Google for now and wants live calls to run on several Google AI Studio projects, five calls
each. Capacity was set by one number: 80% of the project's input tokens a minute divided by an estimate of what one call
takes (20,000), which gave two calls at once on a 65,000 limit.

Measured on gemini-4-live with a free key on 2026-12-20:

- A project holds 7 Live sessions open at once; the 8th is refused (close 1011, "You exceeded your current quota").
  Fourteen sessions opened and closed one after another in 47 seconds were all accepted: the cap is on sessions open,
  not on sessions started. While the project is full, a closed session's seat did not come back at once; idle sessions
  are closed by Google after about two minutes.
- The input-tokens-a-minute limit counts NEW input (the session's instruction, the user's speech, tool results, context
  updates), not the context each response re-reads: three sessions re-reading 1.2 million tokens in a minute were not
  refused, and AI Studio's chart showed about 30,000 at most. Sending 135,000 new tokens within 20 seconds closed the
  live session itself (1011): passing the limit ends calls already running, not only new ones.
- A resumption handle reopened its session even while the project was full.
- From the measured calls of 2026-12-15, one call sends about 12,000 to 14,000 new tokens over six minutes: about
  2,000 to 2,500 a minute, 4,000 to 5,000 in its first minute, 6,000 to 8,000 in its heaviest. So on a 65,000 limit the
  open-session cap, not tokens, is what fills first.

## Decision
1. **Projects are rows.** `voice_projects` holds each project: a label, its key sealed as provider keys are (decision
   0005), free or paid, the calls it takes at once (`max_calls`, 5 by default: two below Google's 7), its input tokens a
   minute (`input_tpm`, 65,000), on or off, and a priority. The admin manages them under «مشاريع جوجل» in the call's page,
   with a button that opens one short session to test a key. With no active project, the admin's `ai_api_key` (and
   `ai_api_key_2` when the first fails for a reason other than quota) is one project, `default`, with the old seat rule
   (`admissionLimits`), so nothing changes until a project is added.
2. **Admission picks a project.** A new call goes to the active project with the most free seats, then the fewest new
   tokens this minute, then the lowest priority number (`api/services/voice/gateway/projects.ts#admitToProject`). Seats are
   the existing per-pool seats in Redis, one pool per model and project (`<model>#p<id>`; `default` keeps the model's own
   pool). `voice_max_concurrent_calls` caps all projects together when there are several (until 0089); one live call per user holds
   across projects.
3. **A call stays on its project** for its whole life, its checkpoints and resumptions included: the project is kept per
   call in shared state (`voice:project:<callId>`), and the engine opens every session with that project's key.
4. **New input is metered per project.** Each response's new input is what it read less what the previous response read
   and said (`InputCounter`); it is added to the project's minute in five-second Redis buckets. A project whose last
   minute plus a new call's first minute (5,000) would pass 80% of its limit takes no new call.
5. **A quota refusal pauses the project, and the call moves.** The project's breaker holds new calls back (a minute,
   doubling within the hour, as before), and the refused call's next session is admitted to another project as a new
   session that continues the call. A live call goes to a paused project only when every project is paused.

## Consequences
- With ten projects of five calls, fifty calls run at once: about 4,600 three-minute calls a day if a peak hour carries
  15% of them, against two calls at once before.
- Spreading calls over projects to get more quota is what Google's API terms ask developers not to do (the terms on
  API limits); Google staff would not rule on it and point to billing for higher limits. A project, or the account that
  owns it, may be suspended. The projects should not belong to the account that owns the Play Console listing.
- The free tier's terms (decision 0085) still hold: Google may use what is sent and asks that no personal data be sent.
  A free project serving real users needs the owner's decision on consent (a screen before the first call, the call
  marked as a trial) and is not part of this change; paid projects have no such limit.
- The meter undercounts after the context window trims and a session that continues a call with its history; the 20%
  headroom and the stop before a new call's first minute cover it. It is per process when Redis is down, like the seats.
- Hosting: fifty calls carry about 14 Mbit/s each way through the server in PCM, more than the current tunnel. The move
  to a server is a condition for opening calls widely (an operational note, not part of this change).
