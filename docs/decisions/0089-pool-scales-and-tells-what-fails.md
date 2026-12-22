# 0089. The call pool grows with its keys, avoids a project that fails, and tells the admin which key failed and how

Date: 2026-12-22. Completes 0086 and 0087; changes how 0086 chooses a project and what caps the pool.

## Context
The owner is about to add ten Google projects, wants to add more whenever pressure grows, and asked to be told in the
console what failed, on which key and of what kind. Going through what can happen showed gaps:

- `voice_max_concurrent_calls` (20) capped every project together, so an eleventh project would have added nothing.
- Only a quota or a key refusal moved a call. A project that failed in any other way (no answer, a model its project may
  not use, a server error) ended the call, kept looking empty, and so drew every new call and failed them all.
- Callers of the same moment read the same counts and all went to the first project until it filled up.
- A live line that dropped and did not come back ended the call, with other projects free.
- When the database did not answer for a moment, calls fell back to the settings key and off their own projects.
- The same key added twice counted ten seats where Google gives seven.
- An alert existed only for a refused key and for busy lines, came from a job that runs only with `ENABLE_CRONS=true`, and
  showed on «النهارده» only.

## Decision
1. **Capacity is the sum of the projects.** `voice_max_concurrent_calls` holds the settings key only. A saved row takes
   calls within 10 seconds on every server; nothing else is set.
2. **Choice of project:** those that did not fail lately, then the smallest share of seats taken (a project of five and one
   of a hundred fill together), the fewest tokens this minute, the priority, then chance. A new call first tries eight
   projects for a seat nobody took since it read the counts, then any seat left. The projects' states are read together.
3. **Any failure moves the call**, up to three times. A failure that is not a refusal makes the project the last choice for
   a minute, doubling to thirty within the hour, never closed: if Google itself is down, calls are still tried. A session
   that does not open in six seconds is a failure, and after one of those another project is tried only in the first eight
   seconds, inside the fifteen the app waits. A dropped live line that cannot come back moves the same way.
4. **Every failure has a kind** (`contracts/voice-faults.ts`), counted per project and quarter hour as `fault:<kind>`. A quota
   refusal is told apart by the project's load: open calls, tokens this minute, or neither, which means the key is used
   elsewhere, shares its Google project with another key, or spent its day.
5. **The admin is told at once** (`api/services/voice/gateway/project-faults.ts`), without the jobs: the project's name, the kind,
   its load then, Google's own words with any key removed, and what to do. One alert per project and kind an hour (a refused key a
   day, or again after it is fixed); the same kind on three projects within half an hour is one alert about Google or
   the settings. Pressure is told too: nearly full (80%), full, refusals, and no project left; these are checked every
   minute by the job and also when a call is refused.
6. **Alerts follow the admin through the console:** a bell with the new ones on every page, and a pop-up for one that arrives.
   The projects page shows the state of the lines now and the faults of the last day.
7. **A key is added once**, under a name of its own, and is tried as soon as it is saved.

## Measured
On real Redis with 100 projects, ten of them failing, 400 calls in waves of 50 at the same moment: every call got a working
project, 4 or 5 calls on each of the 90, 12 or 13 first tries met a failing one, and the slowest seat took 0.4 seconds
(0.8 with the whole test suite running beside it). A real call that began on a wrong key moved to the good one and was
ready in 1.2 seconds, and its alert reached the console with Google's answer in it.

## Consequences
- Two keys of one Google project cannot be told from their text. They show as «الحصة خلصت من غير ضغط مننا».
- The server's own limit of live calls has not been measured; the pool no longer stops at 20 to protect it.
- A pause and a trouble mark belong to a model's pool: changing `voice_model` starts them afresh.
- Only one valid Google key was at hand: the spread over several real projects is proven by the tests above, not by Google.
- The alerts stay inside the console and the app; nothing reaches an admin who opens neither.
