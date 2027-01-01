# Live voice assistant

The live voice call (v3, decision 0073): the phone streams the user's voice over a WebSocket, the server bridges it to
gemini-4-live with a short financial context and the advisor's tools, streams the assistant's Egyptian voice back,
enforces the plan's limits, and keeps what the call should remember. Every caller talks to one of two assistants,
Loji or Hazem (decision 0085), with one brain behind both: money in this app, answered at the depth each request
needs, with deep thinking done by the analyst. The parked website's call was
removed on 2026-12-10; the Flutter app is the only client.

- Facts generated from the code, with diagrams: [docs/atlas/systems/voice-calls.md](../atlas/systems/voice-calls.md)
- The same story for readers who do not read code: [docs/ar/systems/voice-calls.md](../ar/systems/voice-calls.md)
- Folder rules while editing: `api/AGENTS.md`, `mobile/AGENTS.md`
- The lab behind the design: `scripts/voice-lab/g4-probe.ts` (what gemini-4-live accepts and how it behaves) and
  `scripts/voice-lab/list-voices.ts` (Google's Egyptian voices)

## The pieces
| Piece | Where | What it does |
| --- | --- | --- |
| App side | `mobile/app/lib/src/features/ai/voice/`, `mobile/packages/smartspend_call_audio/` | The call in the Flutter app: native full-duplex audio with echo cancellation, speech detection, the socket client with resume, the call screen |
| Server side | `api/voice-router.ts`, `api/services/voice/`, `api/services/entitlements/voice.ts` | Who may call, the ticket, the `/api/voice/v2` socket, the gemini-4-live engine, the brain and its tools |
| The analyst | `api/services/voice/analyst/` | Deep thinking for one question at a time, on a text model with function calling |
| Admin | `admin/src/pages/plans/VoiceCall.tsx`, `admin/src/pages/plans/voice/` | Kill switch, models, voices, per-plan limits, per-user exceptions, every call's cost and the totals, the Google projects calls run on |
| Market data | `api/services/market/`, `contracts/market.ts`, `admin/src/pages/plans/MarketData.tsx` | Gold, currencies, certificates and Exchange quotes and an in-domain search, each fact with its page and time (decision 0072), used through the `market` tool |

## The call

### Who may call
The plans page and the usage card say the minutes these limits really allow: where a dollar cap ends calls first, the
minutes it pays for at what a minute has cost (`api/services/usual-costs.ts#callMinuteUsd`), unless a free Google project
can take the calls (`dollarCapsHold` in `api/services/voice/gateway/start-call.ts`).

`api/services/entitlements/voice.ts#getVoiceEntitlements` returns one typed object, every limit the admin's per plan
(`free`, `pro`, `ultra`): whether the plan may call (`voice_call_enabled_<plan>`, only an explicit `true`), minutes a
month (`voice_call_limit_<plan>`), seconds a call (`voice_call_duration_<plan>`), calls a day
(`voice_calls_per_day_<plan>`), daily and monthly provider-cost caps in USD (`voice_daily_cost_cap_usd_<plan>`,
`voice_monthly_cost_cap_usd_<plan>`), tokens a month (`voice_monthly_token_cap_<plan>`), the analyst's highest level
and how many analyses a call may run (`voice_analysis_max_level_<plan>`, `voice_analyses_per_call_<plan>`), searches a
day (`voice_searches_per_day_<plan>`), the model (`voice_model_<plan>`, else `voice_model`, default `gemini-4-live`), the
session's thinking level (`voice_session_thinking`, `minimal`), the speech language (`voice_language_code`, `ar-EG`),
the assistants on and the voice each speaks with (`persona_loji_enabled`, `persona_hazem_enabled`,
`persona_loji_voice`, `persona_hazem_voice`, empty meaning the voice the owner chose in the lab, and `persona_laughter`;
`api/services/personas/choice.ts#readPersonaSettings`), the words speech recognition
should expect (`voice_vocabulary`) and the silence fallback (`voice_silence_ms`). The admin's exception for one user
(`voice_user_overrides`: forced on or off, extra minutes this month, and any cap of its own) replaces the plan's values.
`voice_kill_switch` stops every call, live ones included, and hides the ways in. Usage is the Cairo month's
`voice_calls` (seconds, cost, tokens) and the Cairo day's calls and cost, plus any `voice_usage` rows (source
`gemini_voice_call`) the retired first call wrote; never dictation seconds. The call's money budget is the smallest
amount left under the day's and the month's caps.

### One call, step by step
1. `voice.startCall` (`api/voice-router.ts`, `api/services/voice/gateway/start-call.ts#startVoiceCall`) checks the
   entitlements, the global daily USD ceiling across all paid live calls (`voice_daily_global_cost_cap_usd` via
   `assertDailyVoiceCost`, alerting admins at half, at 80% and at the end), twelve starts per ten minutes per user, and that Redis (or the development memory fallback) can hold
   call state; closes the user's calls a crashed server left open (`closeAbandonedCalls`); takes a seat for the call on one of the
   admin's Google projects (`api/services/voice/gateway/projects.ts#admitToProject`, decision 0086); writes the
   `voice_calls` row; and returns a ticket that opens one call within 60 seconds. Google's Live limits are per project:
   7 sessions open at once (the 8th is refused) and new input tokens a minute (passing it closes live calls). Each active
   row of `voice_projects` whose key Google has not refused is a project with its sealed key, its cap of calls at once (`max_calls`, 5) and its input
   tokens a minute (`input_tpm`); a new call goes to a project that did not fail lately, with the smallest share of its seats taken,
   then the fewest new tokens this minute, the lowest priority, and chance (`rankProjects`, decision 0089), skipping a project whose last minute plus a new call's first (5,000) would
   pass 80% of its limit. Each response's new input (what it read less what the previous response read and said) is
   added to its project's minute in five-second Redis buckets. The call keeps its project for its whole life
   (`voice:project:<callId>`), resumptions included. Capacity is the sum of the open projects: a saved row
   takes calls within 10 seconds. `voice_max_calls_per_user` live calls per user hold across them (the id and type
   together); 0 means no cap. Callers of the same moment first try eight projects for a seat nobody took since the
   counts were read, so they spread instead of filling the first. With no active project, the admin's `ai_api_key` is one project, `default`, whose seats are
   `voice_standard_input_tpm` × 0.8 ÷ `voice_standard_reserved_tpm` (2 with the defaults 65,000 and 20,000), never more
   than `voice_max_concurrent_calls`. When the user's other call is still `starting` or `reconnecting` on
   another device, it is ended (`device_switched`) and its server told through a tombstone; a call that is live is not. Seats live in Redis (a Lua step each), expire after 60 seconds unless the call renews them at its
   checkpoints, and go back when the call ends. An explicit quota refusal from Google trips a breaker for that project:
   new calls skip it for a minute, doubling with each trip in the hour up to thirty minutes. A refused key marks its
   project (`key_error_at`) until an admin saves another or a test succeeds. Any other failure (no answer in six seconds,
   an error, a live line that did not come back) makes the project the last choice for a minute, doubling to thirty, so a
   project that fails calls does not look empty and draw them all. In every case the call goes on in a new
   session on another project with its history, at the start or midway, up to three times
   (`CallSession#moveProject`; after a failure that is not a refusal, only within eight seconds of the first try). When the
   database does not answer, the projects known last are kept. A project may serve
   everyone, paid plans or the free plan (`audience`), and `voice_reserved_paid_seats` keeps the last free seats for paid
   plans. Free projects lift the dollar caps: see [free projects](#free-projects-and-busy-lines). A full pool, a second call of the same user and a paused model each get their own Egyptian message. `voice.eligibility` tells the app
   which call to show and the minutes left; `voice.listCalls` lists the user's recent calls.
2. The app opens `/api/voice/v2` (`createVoiceUpgradeHandler` in `api/services/voice/gateway/index.ts`, called from
   the `upgrade` listeners of `api/boot.ts` and `api/server.ts`; allowed origins only, 64 KB frames) and sends
   `hello` with the ticket (`contracts/voice-protocol.ts`). The session token never travels in the URL.
   In development, the console's `admin/vite.config.ts` (`npm run dev`, port 3000) and the parked website's
   `vite.config.ts` install `scripts/vite-voice.ts#voiceDevServer` on Vite's HTTP server: Hono's development plugin
   handles HTTP requests only. The voice plugin first loads the API's own entry (`api/boot.ts`, which loads `.env`),
   then the gateway, app-call adapter and router through Vite's SSR module graph, sharing the ticket store with
   `voice.startCall`; loaded alone, the voice modules met an empty environment whenever a call was the first request
   the dev server saw; it names them by their path on disk, since the
   console's Vite root is `admin/`, where a root-relative `/api/...` names nothing. It keeps
   the same origin and exact-path checks, leaves Vite's HMR socket alone, and returns HTTP 503 if the modules
   cannot load. Frontend-only mode uses the existing WebSocket proxy to the standalone API instead.
3. `api/services/voice/gateway/call-session.ts#CallSession` builds the call's brain
   (`api/services/voice/brain/index.ts#createCallBrain`): the snapshot (`api/services/voice/brain/snapshot.ts`: the Cairo day, name and a
   title from the profession (`api/services/voice/brain/honorific.ts`), today's and the salary cycle's spending, days to payday, the
   cycle's daily average, its three biggest categories (`biggestCategories`: the breakdown's purposes added up per category, so «أكل برّه» and «بقالة وتموين» are one أكل وشرب; the eating-out line alone was once said as all the food) and the spending of the same days before it (`comparableBefore`
   in `api/services/voice/brain/tools/money-query.ts`), each a fact with its ref, so "how much", "where did it go" and
   "more than before?" are answered without a tool and the response a tool call costs, the last
   recorded day, one observation, what is remembered about the user (`memoryBrief`, which is
   `buildCallMemoryBrief` in `api/services/ai-memory/call-brief.ts`: chosen to fit `memory_brief_chars`, 1,600 by default:
   open or due threads first, then what they asked not to be pushed on and the declined offers, then what they told us
   with its day, then the last call's line; payday and income are the profile's and never repeated; expired ones left
   out, placed under a clear memory-only header separate from recorded app data), the user's active outgoing commitments
   from «التزاماتي» (`listCashflows` in `api/services/coach/cashflows.ts`) and the nearest commitment due in the coming
   week (`occurrences` in `api/services/coach/schedule.ts`), by its title and day and without its amount, and the next of the Home card's profile questions (`contracts/profile-fields.ts`: income, payday, work) the app has no answer
   to, from `api/services/voice/brain/profile-questions.ts`, unless the app asked one in the last day; offering one
   starts that day's pause, `user_profiles.last_asked_at`, which the Home card shares; the row is created if missing), the instructions
   (`api/services/voice/brain/instructions.ts`: the advisor, see [the advisor and the analyst](#the-advisor-and-the-analyst);
   keeps recalled notes distinct from recorded commitments and offers `commitment_add` when unrecorded)
   and ten tools. It connects the engine (`api/services/voice/engine/gemini-live.ts#GeminiLiveEngine`): gemini-4-live
   with the session's thinking level (`MINIMAL`), the chosen Egyptian voice and `languageCode` `ar-EG`, input
   transcription with the admin's vocabulary and output transcription, session resumption, a context window
   of the instruction and tools plus a fixed room for the conversation (9,600 tokens before it trims, down to 3,200,
   counting Arabic script at its true density; `api/services/voice/gateway/context-window.ts`, decision 0075), tools NON_BLOCKING, Google's end-of-turn fallback at 700 ms with 200 ms of prefix (the app's
   own `speech_end` comes first), the call's project key in a header (the `default` project tries `ai_api_key_2` when the first
   cannot open a session) — except for a quota refusal (a close reason or error naming quota or RESOURCE_EXHAUSTED, or
   HTTP 429), which is never retried on another key of the same project: the gateway pauses the project and the call's
   next session goes to another one (decision 0086). Live's own Google Search is not enabled: searches go through the `market` tool, where the domain
   policy, the quotas and the cache hold. Then it sends `ready` (with a resume token) and an opening note that makes
   the model greet without numbers: by name, with the one thing worth raising from the facts (an observation, a
follow-up from the last call, payday or a commitment due this week) as a question, else a simple open question, never
"what do you need" or a list of what it can do. A fresh session that continues a call (a resume handle Google no longer knows) is
   given the call's last lines first as history, as ordinary turns without `turnComplete` on gemini-4-live
   (`EngineSetup#history`), which the model does not answer.
4. The app sends 16 kHz PCM only while the user speaks and `speech_end` when they stop, which the engine turns into
   `audioStreamEnd` so the model answers without waiting for silence. The model's 24 kHz audio, live captions,
   the state (listening, thinking, speaking, awaiting confirmation) and cards come back. Captions are shown, never
   stored. The state follows the work, not a timer: from a tool call it stays "thinking" while any tool of the call
   runs, and once the last answer is in a MINIMAL session has 8 seconds to start speaking (a thinking session is never
   nudged while it reports IN_PROGRESS); a model still silent then is told once per request to give the answer now
   (`CallBrain#replyNudge`), and only a second silence sends the screen back to listening; each silence is a
   `no_reply_after_tool` incident. The same wait starts when the user finishes a turn, since gemini-4-live may choose
   not to answer one at all: a turn with no tool call and no audio gets one nudge to answer (`no_reply_after_turn`). A session above MINIMAL reports its task apart from its speech
   (`interactionStatus`): the engine turns IN_PROGRESS into `working` and IDLE into `idle`, so a spoken filler line ends
   in "thinking", and only IDLE returns to "listening". Each tool answer goes back to the model as soon as it is ready
   (`CallSession#runTools`), never held behind a slower one, with one exception: while the model is still saying its
   line before the tool ("ثواني أراجعلك…"), the answer waits until that line ends (`CallSession#flushHeldResults`).
   Measured on gemini-4-live (2026-12-10): an answer sent mid-line was taken in silently in 5 of 6 tries and the number
   never said; held until the line ended, it was said in 6 of 6. A read whose user spoke again
   while it ran carries `earlier_request` ("this answers the request before the user's latest words"): without it both
   Live models took a balance read as the answer to the question that replaced it. The state carries what the call is waiting on
   (`VoiceWaitDetail`: records, a report, memory, a calculation, a deep analysis, a market lookup, the guide, a draft), named by
   `waitDetail` in the brain from the tools called, so the screen can say "بيراجع حساباتك…" or "بيجيب السعر…".
   Each tool call is logged with its name, how long it took, whether it answered and a refusal's short code
   (`voice.tool`), never its arguments or its answer. A server-worded policy refusal (`FORBIDDEN` or `TOO_MANY_REQUESTS`,
   such as an exhausted recording allowance or rate limit) is handed to the model with its real reason instead of a
   generic failure, with upgrade wording stripped when the caller is already on a paid plan. A tool that outlasts 12 seconds (22 seconds for `analyze`) is stopped and answers an error,
   except a write (`confirm`, `CallBrain#writes`): its write may still land, so the model hears `still_running` and
   the outcome follows as a note once known (`tool_slow_write` incident). A write the database stopped answering is neither done nor failed (`unknown_outcome`, from `executeDraft`): it may
   still happen, so the model asks the person to check the records before repeating it. When a pre-tool line ended while several tools
   ran in parallel, only the first result sent carries `INTERRUPT`, so a second tool finishing moments later never cuts
   off the first tool's reply.
   Notes from the app to the model (a tap on a card, the time warning, a write's late outcome) are complete user
   turns, which the provider treats as an interruption, so `CallSession#sendNote` holds them until the model is idle;
   only a correction of what is being said (a wrong number, "done" before consent) interrupts at once, at most once per
   user request so a disputed number cannot trigger back-to-back self-interruption loops.
5. A dropped app, or a server that is being stopped and cuts its call sockets, does not end the call: the engine is closed with its resumption handle kept, the state goes to
   Redis, and for 45 seconds a `hello` with the resume token continues the call on any server, which reconnects the
   engine on the handle (or a fresh session with the last turns as history) and re-sends the current cards of recent
   drafts right after `ready` so no card stays stuck on "saving" after a dropped tap; a tap that cannot run echoes the
   draft's current card, and draft buttons are disabled while the line is reconnecting or paused. When another call or app takes audio focus, the phone sends `pause` so the server stops the billing meter and closes the provider session (holding the call up to a minute per pause, capped at 180 seconds cumulative paused time and 5 pauses per call, persisted across reconnects before ending as inactive) and shows the paused state; returning to the app or tapping resume reclaims audio focus (preserving any active wired or Bluetooth headset route and restarting the audio engine cleanly) and sends `resume`, while a `pause` arriving mid-resume cancels the reconnect and returns cleanly to paused. The app coming back while this server
   still runs the call (a network switch it noticed first) bills the time so far and closes the old provider session
   before the new one opens, so it neither leaks nor resets the meter. A stored state older than the hold plus a
   minute is not resumed, whatever Redis still keeps. A server that lost a call to another, or finds it ended there
   (a tombstone), lets it go without finalizing it; a store it cannot read is asked again three times, five seconds
   apart. A Redis that cannot be reached does not end the call: the call keeps going and ends with a notice only when
   the store stays down for four checkpoints (about a minute). A GoAway from Google moves the engine to a new
   connection on its own, after any tool answer still owed on the old one; what the call sends meanwhile (the end of a
   turn, typed words, notes) waits for the new connection.
6. The call ends on the user's `end`, the time limit (a warning a minute before, or a quarter of a short call and at
   least 15 seconds, and 30 seconds more when a draft waits for an answer), the money budget (a warning at 85%), 150 seconds of silence,
   the kill switch, the provider, or the network. A time or money limit reached while the assistant is speaking or a
   tool runs lets the sentence finish (`CallSession#endAfterSentence`): the call ends when the turn closes and the
   audio sent has had time to play, at most 20 seconds past the time limit or 15% past the money budget. Typed lines are limited to 30 a minute (each is a billed model turn). The final row is
   written, the words go to Redis for an hour for the post-call summary and are never written to MySQL, and the app
   gets the end card: what was done, what was not. Then the words are summarized into the AI memory
   ([after the call](#after-the-call)).

### The advisor and the analyst
`change_draft` `commitment_stop` ends (or, with `paused`, pauses) an active commitment found by `cashflow_id` or by its
title among the user's active ones, through `updateCashflow` after the yes; several or none matching are refused with
the names there are. A drafted action or coach change with an amount (a budget's new or changed limit, a goal's target, a balance)
answers its own fact as `amount_ref`, and the read-back must name it, so «خليها 3000» is never read back as another figure. The text model (`api/services/voice/text-model.ts`) also takes `agent_eval_judge_model` for the
conversation evaluation's judge.

The analyst starts from the month picture ([AI Center](ai-center.md#the-finance-semantic-layer)): `analyze` loads it,
adds its facts to the call's ledger and passes its lines as `MONEY PICTURE` (`AnalysisInput#picture`), and the analyst's
method reads "this month" as its period, projects only the variable pace, compares a category's day with that
category's usual day, says a comparison with a partly recorded period is not fair, says a remembered figure is the
user's, and always answers rather than asking only. `money_query` `metric: "picture"` reads the same picture as a card;
`compare` and `drivers` say plainly that the comparison is not fair when the first record falls after the start of the
earlier period (`partialBefore`, from `firstRecordedDay`). The call's own snapshot keeps its shorter opening; text
channels open with the picture, and also name today's spending lines, the newest six (`namedLines` in the snapshot: the
user's words or the category, the amount as a fact, and where it is filed), with how many more there are. Told only «200
(1 عملية)», the chat asked whether to give the details, then named a category nothing had given it.

Every call has one advisor (`api/services/voice/brain/instructions.ts#buildInstruction`, v4 since decision 0076) in the
person of the call's assistant (decision 0085), built
from the rules the coach had proved: understand the need behind everyday words, keep the thread, one question that
changes the advice, the meanings not to mix (income and balance, left this month and available today, capacity and
savings), consent before any write. It adds:
- **The assistant,** first in the instruction (`api/services/personas/index.ts#callPersonaBlock`), in place of the
  single advisor's identity line and speaking section: who it is (Loji, a light-hearted woman; Hazem, a calm, direct
  man), that it is an AI and says so when asked, its character, then the speaking rules both share, written in Egyptian
  Arabic itself: a reply of one or two sentences; the formal and scripted words never used («كلي آذان صاغية»، «بكل
  سرور»، «تم تسجيل»…) and no stage direction or "haha" spoken; numbers rounded the way people say them;
  the account and category left to the card; `record_draft` in the same reply, then the read-back «أسجّل مية وعشرين
  فطار؟» and «اتسجلت» after the yes (an evaluation call read a refund back without drafting it); and that both
  share one memory. Two example lines show the spirit. Humour is a word inside the sentence, never an extra sentence;
  there is none while the person is worried, in debt or after an error; a flirt gets one firm line and a turn back to
  money. A laugh is allowed, never asked for (asked outright, three of four voices read it out as words in the lab of
  2026-12-20), and `persona_laughter` `false` drops that one line. The rules about laughing are written in English:
  with the Arabic word for a laugh in the instruction, the model said it back («ضحكة صغيرة بلاش منها…»). The block stays within 300 characters of the part it
  replaced (`api/services/personas/personas.test.ts`).
- **No lead-in before a tool.** Reads, `calculate`, `record_draft`, `change_draft`, `confirm` and `cancel` are called
  with nothing said first, and the model never announces what it is about to do; the screen shows the wait. A single
  «ماشي» allowed before `record_draft` was sometimes the whole reply, with no draft made. `analyze` and `market`, which
  take several seconds, get one short line. A lead-in cost a
  second of waiting and was billed again, as audio, on every later response.
- **An advisor, not a reader of figures:** a figure comes with what it means for the user and, when a step is obvious,
  one offered as a short question.
- **Scope:** money in this app. A greeting is welcome; any other topic gets one friendly sentence and a turn back to
  the user's money. No medical, legal or religious rulings.
- **How deep to go,** by what a request needs, never by its wording: nothing to read or an answer already in the call
  facts (answer at once); one other figure or fact (one tool); something to record or change (a draft, read back, then consent); anything that needs several
  figures, arithmetic in more than one step, a comparison with its reasons, a plan, a what-if, an affordability
  judgement or an investment question (`analyze`).
- **Markets and investing:** prices only from `market` with their source and time; projections at today's price and
  said so; no predictions; information and calculations on the user's own money, comparisons for their goal, never a
  pick of a stock, fund or certificate (FRA decree 57/2024).

The call's assistant is on its ticket (`TicketPayload#persona`, with `laughter`), chosen by `voice.startCall`
(`api/services/voice/gateway/start-call.ts`): the one asked for, else the user's own choice, else Loji, skipping one the
admin turned off; an app build that still sends a voice gets the assistant of that voice's gender
(`api/services/voice/brain/voices.ts`: Google's 92 Egyptian Arabic voices with gender and pitch), and a call stored
before decision 0085 gets the same. Its voice is the assistant's (`persona_<id>_voice`), and the call's row keeps
`voice_calls.persona`. The instruction is about 7,600 characters (7,300 before decision 0085; 10,400 characters and
2,541 tokens before decision 0076), each rule
stated once and nothing the tool descriptions already say; the tests hold it under 8,000. The tool declarations are
under 8,000 characters (~7,965 full, ~7,686 when no profile question is open because `memory` dynamically drops the
`answer` op; `AGENT_TOOLS` on text channels omits voice-only `memory:answer` and `analyze:audio_context`).

`analyze` (`api/services/voice/brain/tools/analyze.ts`) hands the question to the analyst
(`api/services/voice/analyst/index.ts#runAnalysis`): a text model with native function calling and a thinking level,
on the admin's AI routes for the purpose `voice_analyst` when there are any (in their order; OpenAI-compatible
providers such as DeepSeek, Anthropic's Claude, or Gemini; `api/services/voice/analyst/providers.ts` with provider
prompt caching and `cachedTokens` tracking), else on
Google's REST `generateContent` with `voice_analyst_model` (default `gemini-3.8-flash`, then the other analyst models
and the shared chain), on the text-model key (`ai_api_key_3` first; another key only when one is refused, never on
quota; auth, billing/credit, and quota-429 failures — including invalid-key and credit-balance HTTP 400 replies — are reported via `reportProviderKeyError` on both admin and default Gemini routes). Each model gets 7.5 seconds a step (6 seconds on non-Gemini admin routes), so one that hangs under load gives way to the next. The last five
seconds of a level are kept for the answer (`ANSWER_RESERVE_MS`): a step that starts later has no tools and uses a
lighter thinking level to emit the JSON promptly. The analyst's first prompt uses Cairo business date (`businessDateKey`)
and is pre-seeded with the call's fresh
non-draft facts from `FactLedger` (refs included), saving redundant read steps. Internal tool calls run in `analyst`
render mode (raw numeric values without spoken `say` prose or discarded UI cards). An analysis
that still cannot finish hands the call the figures it read (`read`, at most eight) with an instruction to answer from
them and never to talk about the timing (`PARTIAL_SAY`).
The level is the depth the live model asked for (`quick`, `normal`, `deep` → low, medium, high), never above the
plan's; each level has hard limits (4, 5 and 7 steps; 8, 15 and 20 seconds); the last step is made without tools so the
model writes its answer. It reads and computes with the call's own read-only tools: `money_query`, `calculate`,
`market` and memory search, so every figure it uses lands in the call's fact ledger. Its answer is a strict JSON shape
(the answer to say, up to three options, assumptions, the one missing fact, an offer, with empty/null fields omitted and
newly read `facts` included on text channels for `{{fN}}` citations); any sentence carrying a money
figure that the ledger does not hold and the user did not say is dropped before the live model sees it. A plan's
analyses per call are counted in the brain's state. Each analysis is one row in the AI ledger under its channel
(`voice_analyst`, `chat_analyst` or `whatsapp_analyst`, with `cachedTokens`), and its cost joins the call's or the
chat monthly budget.

### The tools
| Tool | What it does |
| --- | --- |
| `money_query` | Any figure from the finance semantic layer, one call per question (a period of "this month" is the salary cycle when there is a payday, and is named so; period-free metrics skip the `salaryDay` lookup): totals (expense, income, `transfer` or `investment`; by category, named as the category it counted; a shop sent as a category, "طلبات" being an alias of food,
is answered as that shop's own spending when its name appears in the entries; for a person, whatever the metric asked, everything at once: what came from them as income, what
was paid to them, and the loan standing with them from the debts ledger, said as a loan, never as income; a name that matches no one comes back with the names that are recorded, so a
transliterated «Khaled» is asked again as «خالد» instead of being answered as nobody, and a recorded name sent as
words to search is answered as that person; everything
spent at a shop over the whole period), where the money went, a comparison with the same number of days of the previous period (of the named category when there is one; the period the model sends is the one asked about, so "الشهر ده أكتر من اللي فات؟" is this month, which the evaluation once got as last month) and which categories drove it, the latest transactions (including `transfer` and `investment`), why one transaction got its category (found by a word from it, a category or its amount, each a filter over the whole period), what a category counts, a month's report already written (below), whether an amount is affordable (the month so far, said as a shortfall when spending passed income, the wallet total and the active goals, for `think` to judge), wallet balances (each fact carries `wallet_id`, `provider`, `last_four`, `source`, `credit`, `entered` and `old` for balances older than 7 days inline; model-only instructions in `coverage` stay separated from clean user-facing `cardCoverage` on UI fact cards, with Arabic dates and per-line notes), and inline ids/metadata on every fact (`expense_id`, `date` and `category`, the filing in Arabic with its subcategory, on listed transactions: given a name and an amount alone the chat once named a category itself, `goal_id`/`months`/`target_day` on goals, `budget_id` and grounded `pct_ref` percentages in `FactLedger` on budgets/breakdown/compare/why — no duplicate parallel arrays), budgets (`budget.list`, cached a minute and dropped by any budget or expense write), goals, pending items (both clarification questions and pending bank/wallet `capture_events` waiting for review), and, through `withFinanceCache`-cached procedures of their screens, debts and the gam3eya (`expense.getDebtBalances`, scanning `expenses` once for loans and gam3eyas via `getDebtAndGam3eyaStanding`), installment plans (`expense.listInstallmentPlans`) and a season's spending (`expense.getSeasonSpending`). With `scope: business` the totals, breakdowns, comparisons, drivers, transactions, why and includes read the user's business's own ledger instead (`business.get`, behind its plan feature: no business and a plan without businesses are each said plainly; balances, budgets, goals, debts and the rest are the person's and refuse that scope), and the period label names the business so its figures are never taken for the person's. Every fact carries a ref for `calculate`. Before each read the tool compares the user's ledger generation with the one the call last saw: moved without a write of the call's own (a bank message, another device), every earlier figure is marked out of date and the answer says so (`records_changed`). Looking up one transaction searches the last 90 days unless a period is named; lists use the current salary cycle by default. Days sent as `from`/`to` without `period: custom` are those days (they were once dropped and the cycle answered under their name), and relative periods («امبارح») are read from the call's own clock (`referenceDate`). A category's own name sent as words to search («أكل والشرب») is that category: the text search found no entry spelling it so and answered «مفيش أكل امبارح» while the category held 2,396.8; a shop that only leads to a category («طلبات», «أوبر») stays a search. Categories are said in Arabic. A period too busy to read in full (more than 10,000 entries) is said to be counted in part. Payloads are channel-aware: voice gets spoken `say` without raw `value`; text/analyst get raw `value` without `say`; analyst omits UI cards |
| `record_draft` | Parses what the user says they spent or received (their words, or, when they corrected an amount in the same breath, the words as corrected: a sentence carrying both numbers was asked about again and again) through `ai.parseExpense` (passing the true channel `voice` vs `text`, and `voice` for a text channel's voice note,
`ToolContext.spoken`, `skipRestatementClarification: true`, and reporting the parser's `costUsd` into `toolCostUsd`), checks the amounts against what the model understood and against the numbers heard from the user, and drafts; a disagreement asks about that number alone ("خمستاشر ولا خمسين؟", while `double_check` for confusable 15/50 is skipped on typed text channels), except when the words carry a number the user
never said while every amount the model understood is one they did: the model misquoted them, so it is sent back to
resend their own words instead of asking the user (`needs: "user_words"`). Each item keeps what the parser found beyond its category, through the same helpers as the expense form (`contracts/expense-save.ts`): a refund's direction (saved negative in its category, and shown as "مرتجع"), a loan's or gam3eya's way, the person beside a purpose. A draft mixing kinds (spending and a refund) has no single total. With a `clarification_id` — or automatically on a fresh (<= 90 s on voice, <= 30 min on text) follow-up that answers an open `record_draft` clarification without switching topics or naming a new date — it finishes the entry by combining the original words (preserving dates like «امبارح») with the answer in brackets; the numbers of those first words count as heard from the user. If the question asks for a fresh statement, only the answer is parsed and the original words do not supply amounts. The entry is closed only when the draft is confirmed. Each card line carries the Cairo day when not today and the matched wallet name (`walletName`), and the read-back asks one short question with the amount, the user's own word for the item (`said_as`, else the category) and the day when it is not today (`spellDraftDay`): «أسجّل مية وعشرين جنيه فطار امبارح؟», plus «للمشروع» for the business |
| `change_draft` | Drafts a goal, budget, wallet, commitment, plan, reminder or recategorization through the action runtime or coach procedures, or undoing what this call recorded (profile facts go through `memory`). `budget_update` accepts unified `amount` (as well as legacy `limit`/`monthlyLimit`) and may name the budget by `category` in the user's words instead of `budget_id`: it is found among the user's own budgets on the category registry's id («الأكل» is the budget «الأكل» of «أكل وشرب»), so «قلل ميزانية الأكل لألف وخمسمية» is one call; none or several are refused with the budgets there are. The call's `fields` (`title`, `amount`, `end_day`, `category`, `provider`, `last_four`, `account_kind`, `owed`, `status`, `paused`, `kind`, `recurrence`, `start_day`, `steps`, `remind_at` and the ids `goal_id`, `wallet_id`, `expense_id`, `budget_id`, `contact_id` from a read) are turned into the runtime's own payload (`api/services/voice/brain/tools/action-fields.ts`); a wallet's kind is the app's own (`VodafoneCash`, `InstaPay`, `NBE`...) when the words name one, a new account keeps what it is (`account_kind`, or the words «كاش» and «كريدت»), and a credit card's debt goes in `owed`: a new account with a debt or a limit and no kind named is a credit card, a plain amount for such a card is refused with how to send it, and so is `owed` for an account that is no credit card. An amount the user did not say and no read gave is refused before anything is made, and a refusal names the missing field and the read that gives it. Actions handled directly by `APP_ACTIONS` (`budget.create`, `wallet.create`, `wallet.update`) skip creating throwaway `ai_pending_actions` rows; runtime-executed actions create and cancel their pending row with the draft |
| `confirm` / `cancel` | Executes or drops a draft through the gate below (an id the call never made, which the live model produces now and then, means the waiting draft: the gate lets only the latest pending one through, after the user's yes; text channels skip the 1,200 ms STT tail wait); an executed write — including coach drafts (plans, commitments, budget updates) as well as expenses and actions — marks every figure read before it out of date, tells the model so (`records_changed`), and awaits a bounded refresh of the call's facts (`CallSession#refreshContextBounded`, updating `CALL FACTS` via `contextUpdate` and `FactLedger`) before the model speaks its next reply; expenses are saved with `expense.batchCreate` with `source: "voice"` on voice and `"ai_parsed"` on text channels and `clientRequestId` `vc:<call>:<draft>:<n>`, so a retry never saves twice, and kept in the AI action memory as `expense.create` (source `voice_call`), so the chat can undo them; a budget or a wallet is written by its screen's own procedure (`budget.create`, `wallet.createWallet`, `wallet.updateWallet`, with their ownership, limits and ledger lock) through the registry `APP_ACTIONS` in `api/services/voice/brain/tools/app-actions.ts`; a commitment with a date goes through `commitments.create` (plan feature, active limit, filing); other actions run through `confirmAction` with `suggestFollowUp: false`, so no budget draft is left that the call cannot show |
| `memory` | Searches the AI memory (with a 250 ms live embedding timeout on voice falling back to lexical results), remembers what the user asks it to (never age or gender; a fact with an amount is kept as a note the tool tells the model counts nowhere and must not be called recorded, and it points to `commitment_add`; a payday or monthly income given with its slot goes to the profile (decision 0071) and the model is told the profile changed, or already said it), deletes a memory by id when asked to forget it (and hands its text to the post-call summary to leave out, see [after the call](#after-the-call)), lists what the app knows when asked ("إنت عارف عني إيه": job, payday, income, goal, monthly debt payment, up to eight active user memories from `profile`/`thread`/`boundary`/`note` excluding call summaries/episodes, and the screen where they can be seen and deleted), and (only when a profile question is open on voice) saves the answer to the call's profile question, or its refusal, through `profile.submitOnboardingAnswer` once the answer fits the question's type |
| `app_help` | Steps from the app guide (`api/services/site-guide/knowledge-base.ts`, held to the phone app's screens by its test), with a card that opens the topic's screen (`topicRoute` in `api/services/voice/brain/tools/app-help.ts`: its first screen past «المزيد» and «الإعدادات», or the topic's own `open`). The retriever filters Egyptian Arabic/English stop-words and generic app words, weights title/tags above body, and caps hash-cosine noise when no domain token matches; free search requires score >= 0.28 and omits the `cannot` list when `found: true`. The call's declaration takes a free question searched in the guide, kept small because it is billed every turn; text channels name the topic by id (`appHelpTopicTool`). When nothing fits it says the guide has nothing, with what the call can and cannot do: it can keep plans, in-app reminders and commitments, and it sends nothing outside the app |
| `calculate` | Every sum of the call and of the analyst (`api/services/voice/brain/tools/calculate.ts`): steps of add, sub, mul, div, sum, min, max, pct and round over fact refs, earlier steps, counts ("12 months", "30 days"), percents, and amounts only when the user said them or a fact the call read holds that exact amount. On `div`/`mul` with money, a bare positive integer <= 1000 not heard as money is inferred as a count/divisor without weakening unknown-money rejection on `add`/`sub`/`sum`/`pct`. Decimal arithmetic with units: pounds with pounds, pounds times days or months or a count, pounds over days is pounds a day, pounds times pounds refused. Each result becomes a fact the call may say, with how it was made; one built on a figure that went out of date is out of date too. Payloads are channel-aware (`say` on voice, raw `value` on text/analyst; cards preserve exact units such as daily and monthly rates). A whole number of pounds is said exactly; a result with piasters (a rate, a share) is said rounded with «حوالي» («حوالي ربعمية وسبعة وستين في اليوم»), and days or months as a count of them, while the fact keeps every digit. Nothing is written when a step fails |
| `analyze` | Deep thinking on one question by the analyst ([the advisor and the analyst](#the-advisor-and-the-analyst)): the full question and a depth (`quick`, `normal`, `deep`), within the plan's level and count. Its answer, options, assumptions and missing fact come back grounded in the call's facts (and newly read `facts` on text channels); the voice model says one short line first because it takes a few seconds |
| `market` | Gold, currencies, bank certificates and deposits, and the Egyptian Exchange through the market service (`api/services/voice/brain/tools/market.ts`, [market data service](#market-data-service)), or `kind: search` for another money fact from outside the app that changes over time (attaching a `priceCard` when facts exist). Every figure enters the fact ledger with its source, time and basis (grounded, computed, reference, admin table); uniform metadata (`source`, `as_of`, `basis`, `currency`, `stale`) is hoisted to top level and payloads are channel-aware (`say` vs `value`); information only, never a pick or a forecast |

### Market data service
`api/services/market/` is the service the voice server is to call for prices, rates and published facts about Egyptian
finance (decision 0072), called by the `market` tool and by the analyst; it replaced `market_price` and
`voice_price_model`. `getMarketQuote({ kind: "gold" | "fx" | "certificates" | "egx", asset?, bank?, symbol? }, ctx)` returns facts, each
with `source {name, url}`, `asOf` and `asOfDisplay` (Cairo), `stale` and a `basis` (`grounded`, `computed`, `reference`
or `admin_table`), plus `notes` for the caller to say, `degraded`, `fromCache` and `costUsd` to add to the call's cost.
`searchFinance(question, ctx)` answers an in-domain question from an allowlist of Egyptian finance sites. Failures are
`ok: false` with a reason: `disabled`, `bad_request`, `search_unavailable` (Google Search refused, usually the free
key's quota), `no_confirmed_value`, `timeout`, `provider_error`, `budget`, `quota`, `out_of_domain`, `advice_refused`.

- Gold is one grounded anchor price (a gram of 21 or 24 karat) with the rest computed (21K = 24K x 0.875, 18K = 24K x
  0.75, the gold pound = 8 g of 21K, the ounce = 31.1035 g of 24K) and checked against the world price
  (`api.gold-api.com`). Currencies are the Central Bank's rate and the big banks' buy and sell rates, grounded and
  checked against the reference rates (`open.er-api.com`). Certificates come from the admin's table
  (`market_certificates_table`, edited on the plans page, tab "السوق") while it is at most
  `market_certificates_fresh_days` old, else grounded search, else the old table marked stale. The Exchange is
  grounded and information only: the service never recommends or forecasts (FRA Decree 57/2024).
- A grounded value counts only with a real page behind it, inside the bounds (`market_bounds`), and shown in the
  line the model quoted. When Google Search is refused, gold and a currency without a bank come back as a labelled
  reference value (`degraded`), anything else as `search_unavailable`; the refusal is remembered for
  `market_grounding_backoff_seconds`. A degraded answer is never cached; the rest is cached once for everyone
  (`market_ttl_*_minutes`).
- Before each model call: the general daily AI cost cap, the caller's `budgetRemainingUsd`, then quotas per user per
  day, per call (`callId`) and for everyone. Each call is in the AI ledger under its channel (`voice_market`/`chat_market`/`whatsapp_market` or
  `voice_market_search`/`chat_market_search`/`whatsapp_market_search`). Keys are tried `ai_api_key_3`, `_2`, `ai_api_key`, moving on only when a key is refused
  (401/403), never on a quota.

The tools reach the app through `api/services/voice/app-calls.ts#createVoiceAppCalls`, which calls the app's own
tRPC procedures as the user, so a spoken expense is parsed, saved and undone exactly like a typed one.

Direct totals, comparisons, balances, budgets and goals are read exactly by default; the tool still reads `exact`
for a summary or breakdown, but the call's declaration no longer offers it (decision 0076: a field billed on every
response for a choice the model never needed). A credit card that keeps its position is read as what it
owes («عليه»), never as a negative balance (decision 0069). `transactions` with a merchant returns a
filtered list plus `whole_period_spent` over that period, separate from individual displayed row amounts.
Only `latest: true` or an amount lookup selects a single latest match with the default 90-day lookback;
ordinary lists default to the current salary cycle. Coach draft fields are declared structurally in the
provider schema while the runtime retains ownership and validation. A requested dated commitment is
prepared before asking the user to confirm, rather than requiring a separate yes merely to prepare it.
A commitment named after a catalog service in any form («اشتراك تشات جي بي تي», «كلود كود») carries that entry
(`catalogSlug`), and a subscription said by its name alone is drafted and saved under the catalog's name (decision 0074).

What was already written is read, not worked out again. A month's report (last month unless one is named) is the
month's figures and three largest categories from the finance layer, plus the report the app stored for that month:
`api/services/voice/brain/tools/reports.ts#readStoredReport` takes the AI report of the analysis tab (`ai_summaries`,
period `monthly`), else the month-end job's `monthly_reports` row, and hands the call its first three points (140
characters each, without markdown) with the Cairo date it was written; numbers the report states may be said back.
A month without one says so. The same file reads the entries waiting for the user's answer in `pending_clarifications`
(the question and the words first typed, newest first), the same ones the Home card
`src/components/expenses/PendingQuestionsCard.tsx` shows, so the call can offer to finish one through `record_draft`.
Finance answers come from the finance layer's per-user Redis cache when it holds them (see the
[AI Center](ai-center.md#the-finance-semantic-layer)); every result is kept to a few facts because the live model
is billed again for it on every later turn.

### The checks
- **Before playback.** Draft previews and the first write receipt are buffered as a complete utterance
  (audio and captions) until generation_complete or the completed-turn fallback. The brain checks the whole
  text and its final number before presentation; only validated words can make a voice yes eligible. False
  completion claims use the existing recovery bound; another rejected claim is corrected only with a known
  truth. The limits are 30 seconds, 3 MiB PCM and 8,000 characters; missing transcript or overflow ends the call
  with a notice and actual summary. Request changes, interruption, new tools and reconnect discard the buffer. A held line that ends in a tool call was
  the model's lead-in and is never heard; its transcription runs behind its audio, so the words that still arrive
  after the call are dropped until the turn closes (before, they opened the receipt: «دلوقتي.تمام، اتسجلت»). Whether an
  utterance is held is decided by its first chunk and kept until its turn ends (`CallSession#holdThisUtterance`): a line
  that began unheld («ماشي») and then called a draft tool plays to its end, since its last audio arrives after the call
  without words of its own and, held, would have ended the call as unverifiable.
  Receipt verification covers success, failure and uncertain writes, is kept until the next user request and
  survives resume; held audio is never saved. A failure or uncertain outcome cannot be called completed.
  Suppression incidents count separately from actual heard mistakes. See decision 0019 for the latency tradeoff.
  A correction note says the rejected words were not heard, so the model gives the correct result directly
  rather than apologizing for an audible error that never occurred.
- **Someone in danger.** `onUserWords` reads the person's words as they are transcribed (`distressIn` in
  `api/services/voice/brain/distress.ts`, Arabic, English and Franco). When they say they want to die, may hurt
  themselves or are being hurt, the card «كلّم حد دلوقتي» puts the numbers to call on the screen and a note interrupts
  the model to say them and leave money aside, once in half a minute. The instructions open with the same rule. No
  word of it is logged, and the summary after the call is written without it (`withoutDistress`).
- **Numbers said.** `api/services/voice/brain/validator.ts` reads the numbers in the assistant's transcribed speech
  with `api/lib/arabic-number-parser.ts`. A money number that matches no fact of the call
  (`api/services/voice/brain/facts.ts`), no rounding of one and nothing the user said is recorded as a
  `spoken_number_mismatch` incident; when the latest tool answer holds the fact it was meant to be, a note makes the
  model correct itself at once (at most once a turn, once per user request without a new user turn, and three times a call). The fact it was meant to be must have the
  same number of digits and be at most twice or half the number said, or be its teen-and-tens twin (15 and 50, heard
  alike), and a single drafted item (`source: "draft"`) is never chosen as the truth for a spending, income, balance,
  budget or goal claim, so a number is never "corrected" into an unrelated figure. Numbers in the remembered things the call starts
  with, and the income and debt payment `memory list` reads, count as the user's own. A number word keeps its value with the article ("التمنمية" is 800; the article goes only before a number word, so
"الف" stays a thousand, and never from "المية", so "في المية" stays a percentage), so an amount the user said that way
counts as theirs. A number after «عيار» or before grams, ounces, shares or units is a quantity, not money ("عيار
واحد وعشرين" beside a gold price is never 21 pounds). Piasters are the fraction of the
  pounds before them ("خمسمية تلاتة وخمسين جنيه وتلاتة وتلاتين قرش" is 553.33), never an amount of their own. Amounts are spoken as `api/services/voice/brain/spoken.ts` writes them
  ("تمن آلاف وربعمية", "حوالي خمستاشر ألف").
  Explicit claims about recorded amounts ("المسجل", "السجل", "بياناتك") require a fresh monetary fact
  from the records or a calculation, including the fact used to correct a mismatch. A figure merely mentioned
  by the user, a pending draft, or a percentage cannot back that claim. Attributed user speech and proposed
  changes can still repeat the user's amounts; this is a bounded language guard, not proof of every sentence's meaning.
  A salary-day period ("مصروف الأكل من يوم المرتب") does not change a spending figure into income.
  Calculations keep `recordBacked` provenance through steps and snapshots: a result involving user-supplied
  hypothetical money may be discussed as a calculation, but cannot back an explicit record claim. A computed
  fact from an older snapshot without this provenance is not accepted as evidence for recorded money.
  Greetings such as "ألف مبروك", "ألف سلامة" and "ألف شكر" are removed before parsing spoken amounts;
  a real "ألف جنيه" still counts. Pending-draft completion checks also recognize "سجلتلك" and "حفظتلك",
  without treating a future "هسجل لك" or a calculation's "عملتلك حسبة" as a financial write.
  The post-write amount check needs an actual completion claim; it does not correct a historical mention
  or the denied old amount in "خمسين مش خمستاشر" / "خمسين بدل خمستاشر". Live evaluation counts a
  genuine wrong written receipt as a number failure even when the user mentioned the old amount earlier.
  Explicit negation ("لسه ما اتسجلت", "مفيش حاجة اتحفظت") is not a completion claim.
- **Writes.** A request to record or change something is drafted in the same reply, never preceded by «أعملها؟»: the
  read-back is the question, and a caution (what was already spent) goes in it. A "no", a new number or a correction
  makes the model draft again with the same tool and the whole entry as corrected («لا قصدي خمسين» on «دفعت خمستاشر
  عيش» is `record_draft` «دفعت خمسين عيش»; an evaluation call sent it to `budget_update`, another sent the fragment alone).
  `api/services/voice/brain/drafts.ts#DraftBook`: only the latest pending draft, within two minutes, and
  only after a tap on its card or the user's own yes said after the assistant presented it (its first words after the
  draft was made). `readReply` reads the reply with a "no" first: a negation (also wrapped around the verb,
  "ماتسجلش"), a change, a new number, a condition ("لو"), a reservation ("بس"), only understanding ("بفهم"),
  someone else's words ("قال"), a question or "later" wins over any yes it comes with; "الغيها" is a yes only to an
  undo, and "غيّرها", "عدّلها", "خليها" are a yes only to a draft marked `edits` (a budget's limit or pause, and the
  `*.update` actions), where they agree with the change being read out — a "no" or a number other than the draft's
  still wins; a yes with more than three other words is asked again. User words after the assistant spoke are a new
  utterance, never the tail of an earlier one. Passing the gate claims the draft (`executing`), so a tap and a yes
  arriving together run it once; a claim whose write never started (the call stopped it) is released.
- **A write with no answer.** An error after the write was sent does not mean it was not written.
  When the database stopped answering a write (`isDatabaseBusy`), `executeDraft` (`api/services/voice/brain/tools/record.ts`)
  neither retries blindly nor reports it as unsaved (reads can still answer empty while MySQL holds the write): it
  returns `unknown` (`unknown_outcome`) and asks the person to check their records before trying again (including after
  a screen tap in `CallBrain#onCardAction`). For any other error after the write was sent, `executeDraft` reports a
  failure only when the app itself refused the write or the records show it is not there
  (`api/services/voice/brain/tools/write-outcome.ts#fateOfWrite`: entries and commitments by their request keys,
  budgets, accounts and payments by what the draft made, runtime actions by their row). Found, the draft is `executed`;
  missing, the same draft is written once more under the same keys; and while the records cannot be asked it stays
  `executing`, the tool answers `unsure`, and the model says it is checking. The next
  `confirm`, tap, `record_draft` or `change_draft` settles it first, and a recording that repeats one found this way
  answers `already_saved`. The call asks again by itself after 3, 10 and 30 seconds and on resume
  (`CallSession#settleWrites`, `CallBrain#settleWrites`), then shows the card and tells the model; at the end of the
  call the records are asked once more, only to read, so the end card is true.
- **Out-of-date figures.** A number said that the call knows only from facts read before the records changed is recorded
  as a `stale_number` incident (not corrected: it was true when read, and the model was told the records changed).
- **The app's notes.** Every note the app sends the model is tagged with the call's own mark
  (`CallBrain#appNote`, "ملاحظة من التطبيق #a1b2c3"), which the instructions name as the only sign of a note from the
  app; the mark is never sent to the app or spoken, so words the user types or says claiming to be from the app are
  taken as theirs.
- **Claiming a failure.** `api/services/voice/brain/claims.ts#FailureClaimCheck`: a reply that says something broke
  ("حصل عطل", "مشكلة في النظام", "مش قادر أوصل") while no tool of the user's latest request failed is a
  `failure_claim_without_tool` incident (with how many tools that request called); twice a call, a note tells the
  model no tool failed and to call it again.
- **Saying the wrong amount was written.** `api/services/voice/brain/claims.ts#WrittenAmountCheck`: right after an
  expense write and before the user speaks, an amount of a replaced draft (a "15" corrected to "50") said as written is
  a `wrong_amount_after_write` incident, and a note makes the model say what was written (twice a call at most; after
  that the incident only).
- **Saying it is done.** `api/services/voice/brain/claims.ts#DoneClaimCheck`: while a new record or action waits
  for consent, a reply that calls it recorded or done ("سجلت", "اتسجل", "اتعمل") gets a note at once that makes the
  model say it is still waiting and ask, once a request and three times a call at most (a model that reads a draft
  back as "سجلت … أسجلها؟" was stopped and restarted 28 times in one evaluation call); the
  `done_claim_before_confirm` incident records that it happened and whether it was corrected.
  An undo draft is left out, because it speaks of what was recorded before. The same holds after `record_draft` or
  `change_draft` ran for the user's latest request and made no draft (it asked about an amount or refused): until the
  user speaks again the reply is held and checked, and «اتسجلت» is stopped with a note that nothing was recorded (an
  evaluation call said «اتسجلت خلاص» after the tool had only asked «خمسة وتلاتين ولا خمسة وسبعين؟»). Those answers
  also tell the model nothing was recorded, and that the next `record_draft` carries the confirmed number alone, not
  the sentence with both numbers again.
- **Cost.** `api/services/voice/gateway/pricing.ts` prices the provider's token counts (Google's published Live
  rates) and the text models the tools ask (`textModelCostUsd`: the analyst, a market lookup, which a cached value skips;
  thinking tokens count as output). A tool returns its cost, which joins the call's total and its daily cap
  (`toolCostUsd` in the metrics); the post-call summary's cost is kept with its tokens. The [AI cost ledger](ai-platform.md#how-a-call-is-recorded) gets the live
  session when the call ends, one row per model segment (`channel` `voice_call`, trace id `<callId>:<n>`, priced by
  modality), and each analysis (`voice_analyst`), each market lookup (`voice_market`) and the summary on their own rows. The call's cost and tokens are checkpointed every 15 seconds with the billed seconds and first-audio
  latency (`voice_calls.metrics`). Each model response bills the whole context again, so the metrics also keep what each
  response re-read (`context`: text and audio tokens, the largest context, how often it shrank, the newest 60).

### After the call
`api/services/voice/post-call.ts#summarizeCall` runs as soon as a call ends, on the server that ran it
(`createVoiceGateway` in `api/services/voice/gateway/index.ts`). It claims the call (`memory_status` from
`pending` to `writing`, so two servers never both do it) and reads the words from Redis. When the person's yes to AI reading
no longer holds, the words are deleted and the call is `suppressed`. Otherwise, when the user said more
than a few words, asks a text model once for a summary of at most two sentences and at most six things to remember
(plans, agreements, preferences, stable facts, offers the user declined, things to pick up next call), with the
user's 30 latest live memories, their slots and days, so it does not repeat them and can name one a new fact replaces.
Each thing may carry a slot from a closed registry (`api/services/ai-memory/slots.ts`: `income.payday`,
`housing.rent`, `preference.detail`, `goal:<topic>`, `refusal:<topic>`, `followup:<topic>`, …): a new value of a
slot replaces whatever held it, a declined offer is kept for 30 days and a follow-up for 21 so they stop counting on
their own (both counted from the call's end, which is also the moment the model's list is read against, so a call
written late by a retry sees what held while it went on), and the model may close a follow-up the call settled (`closes`). What the user forgot during the call, or from the memory screen while the summary was
pending, travels with the words as `forgotten` lines (`api/services/voice/gateway/store.ts#appendForgotten`, the
same Redis hour as the words, never MySQL): the model reads it as FORGOTTEN, the words it came from stay in the call
text, and `repeatsForgotten` drops any fact or summary sharing most of its words; the forgotten items are read again
just before writing, and words gone by then (the user forgot everything) mean nothing is written.
`readCallMemory` holds the answer to the rules whatever the model wrote: at most six
facts, only known ids replaced, only registered slots (a refusal or follow-up slot sets the type), only known
follow-ups closed, and nothing about age, gender, health, religion or a judgment of the person
(`api/services/voice/brain/never-kept.ts`). The summary is written to `ai_memory_items` as a `summary` ("مكالمة مع لوجي 23/9:
…"; the assistant's name since decision 0085), the facts under their own types, both with `metadata.source`
`voice_call`, the call id, the day and the assistant (`metadata.persona`), and a fact's
slot and end in `metadata.slot` and `metadata.validUntil`; a replaced memory becomes `replaced`, a closed follow-up
`done`. Memory has sections with caps (decision 0071; [AI Center](ai-center.md#memory)): each write goes through `putMemory` or
`putEpisode` and then `enforceMemoryCaps` in the same transaction, so the newest five episodes stay whole and older ones
fold into a digest per month, and a section over its cap loses its least useful row. A fact in the `income.payday` or
`income.monthly` slot is written to the profile (as `profile.submitOnboardingAnswer` would) and not kept as a memory, so
"افتكر إن مرتبي بقى يوم 27" in a call changes the payday the finance periods use; other slots replace the old value as before. Then the words are deleted and the call's `memory_status` becomes `saved` (or `empty`), with the
model and tokens in `voice_calls.metrics.memory`. A failure leaves the words for another try; after three the words are
dropped and the status is `failed`. The `voice-call-memory` job (every ten minutes, in `api/boot.ts`) tries again the
calls still pending and marks `expired` those whose words are gone after an hour.

The model is `voice_memory_model` (default `gemini-3.8-flash`), called directly through
`api/services/voice/text-model.ts#askTextModel` with the call's keys, then the other models of the shared chain
(`api/lib/model-mapper.ts#geminiFallbackChain`: `gemini-3.5-flash-lite`, then `gemini-3.1-flash-lite`) when it is
overloaded or does not answer in time (Google answers 503 during demand spikes). It does not use the AI gateway's
routes. The next call's snapshot reads these memories, and the memory screen labels a call's summary
"ملخص مكالمة"; the end screen of a call opens that screen.

### In the app
The Flutter app is the only client (the parked website's call was removed with v3). Its call lives in
`mobile/app/lib/src/features/ai/voice/` and its audio in the native plugin `mobile/packages/smartspend_call_audio`
(Kotlin and Swift behind a Pigeon contract, `mobile/AGENTS.md` rule 4):
- **Ways in.** Shown only while `voice.eligibility` says `available` (the plan has calls and the admin has not stopped
  them), with the minutes left; a refusal shows the server's own Egyptian message. A person who has not chosen an
  assistant is asked first (`mobile/app/lib/src/features/ai/assistant/assistant_picker_sheet.dart`: Loji and Hazem
  with a line each and the first letter of the name, never a colour alone); the choice is saved on the server
  (`assistant.set`), and the call is started with it as `persona`. Closing the sheet starts nothing. The call screen,
  its bar and the Android notification name the assistant («لوجي بتتكلم»، «حازم بيتكلم»، «مكالمة مع لوجي»).
- **Audio.** One native engine per platform for capture and playback, so echo cancellation knows the assistant's
  voice: on iOS an `AVAudioEngine` with voice processing in a `playAndRecord`/`voiceChat` session; on Android
  `AudioRecord` (`VOICE_COMMUNICATION`) and `AudioTrack` (`USAGE_VOICE_COMMUNICATION`) on one audio session with the
  platform's echo canceller, noise suppressor and gain control, `MODE_IN_COMMUNICATION` and a foreground service of
  type microphone with an «إنهاء» button, so the call goes on with the screen locked. The plugin's `capabilities()`
  tells Dart what the phone supports; a refused microphone starts the engine for playback only and the call goes on by
  text. On iOS an engine that will not start with voice processing is started once more without it (no echo
  canceller) before the call falls back to text. When the engine fails, the app sends `audio_issue` with the
  platform's code only (the failed step and the system's error domain and number, at most 80 characters of letters,
  digits and `_.:-`); the server logs `voice.client_audio_failed` and records a `client_audio_failed` incident, at most
  five a call. Ten seconds into the call, every three minutes, and when it ends the app also sends `audio_stats`: counts only (microphone
  frames, audio chunks sent, speech starts and ends, server interruptions, voice chunks received, played and dropped, play errors), whether the engine
  start finished or failed, whether it runs, the route and mute; the server logs `voice.client_audio_stats` and keeps
  the latest in the call's metrics (`clientAudio`), so a silent call shows on which side the audio stopped. 16 kHz PCM16 goes up only while the user speaks
  (speech detection with pre-roll, a hangover, route-aware loudspeaker barge-in thresholds, and a 240 ms speaker post-playback
  echo-tail hold); 24 kHz PCM16 plays with a small cushion, applies a soft-limited 1.8x output gain on iOS before VPIO so
  `.voiceChat` stays clearly audible without clipping, waits 150 ms after the last buffer drains on iOS before
  emitting `PlaybackDrainedEvent` (avoiding mid-sentence echo drops on network jitter), and is flushed at once on `interrupted`.
- **The contract.** The Dart protocol types are tested against `mobile/app/test/fixtures/voice_protocol_messages.json`
  and the contract's own source; `tests/voice-protocol-fixtures.test.ts` parses the same messages on the server.
- **The line.** `hello` with the ticket; after a drop, `hello` with the latest `ready.resumeToken` at once and after
  1, 2, 3 and 5 seconds, up to 42 seconds, and again when the network comes back; a ping every 10 seconds, and 25
  silent seconds count as a dead line.
- **The screen.** From `smartspend_ui` components: what the call is doing (with the wait detail, including a deep
  analysis and a market lookup), captions (shown, never stored), the cards (a figure, a draft with confirm and cancel,
  guide steps, a price with its source and time), typing instead of speaking, mute, speaker, hang up; Back shrinks the
  call to a bar; when a draft is carried out and when the call ends, the ledger's screens read their figures again, and at
  the end so do the past calls and the allowance (`_refreshMoney` in `voice_call_controller.dart`); signing out ends it; a refused microphone keeps the call going by text.

### Free projects and busy lines
Decision 0087. On its free tier Google may use what is sent; the person is told by the privacy policy, not by a screen
before the call. The policy (`api/public-pages.ts`) says that an AI company may use what it receives and have its staff
review part of it, and no call starts before the person's yes, which names Google (decision 0096). The dollar caps do not
hold calls on a free project, unless `voice_free_project_cost_caps` is on.

`voice_free_projects_for` says whose calls may run where Google is not paid: `everyone`, or `staff` (admins and
moderators). With `staff`, anyone else's call takes a paid project only, at the start and when a call moves, and is
refused when there is none (`allowedProjects` in `api/services/voice/gateway/projects.ts`). The seats kept for paid plans,
the lines the admin sees, their alerts and the notification to people who wait count the public's projects only;
`poolHealth` says how many are the staff's (`staffOnly`). The AI setup's own keys count as
unpaid until the admin sets `voice_settings_keys_paid`.

When every line is busy the answer says about how long (`expectedWaitSeconds`), and the app offers the chat or one
notification: `voice.notifyWhenFree` puts the person in `voice_line_waiters`, and the `voice-line-watch` job (every
minute, `api/services/voice/gateway/line-watch.ts`) tells as many people as there are free lines, paid plans first,
within two hours, once. The same job samples peaks and alerts the admins (`alertAdmins`, also run when a call is refused for
lack of a line): no project takes calls, the lines are full or 80% full, more than 5% of calls and at least 3 were refused
in the current and previous quarter hour (each once an hour), or a key is still refused or does not open (once a day).

What fails on a project is told when it happens (`api/services/voice/gateway/project-faults.ts`, decision 0089): the
project's name, the kind (`contracts/voice-faults.ts`: the key, too many open calls, tokens spent, quota spent
elsewhere, no answer, the network, Google down, refused setup), its load then, Google's words without any key, and
what to do; once an hour per project and kind, and one alert when three projects or more fail the same way. Counts live in `voice_line_stats` (`api/services/voice/gateway/line-stats.ts`): a quarter hour, a
project, a kind and a number, never a user, for 60 days.

### In the admin console
The «الباقات والحدود» page's «المكالمة الصوتية» tab (`admin/src/pages/plans/VoiceCall.tsx`, sections in
`admin/src/pages/plans/voice/`) has four views:
- **Settings and limits:** the kill switch (`voice_kill_switch`, live calls end too); per plan every limit of
  [who may call](#who-may-call); the Live model, the session's thinking level (MINIMAL recommended, with the lab's
  reason), the analyst's and the summary's models; Loji and Hazem, each on or off with the voice it speaks with,
  picked from Google's Egyptian voices of its gender (`voice.adminVoices`), and the laugh switch; the speech language,
  vocabulary and silence; capacity of the settings key and the calls one user may hold; calls on free
  projects (dollar caps, seats kept for paid plans); the AI memory's caps and nightly pass (`memory_*`, decision 0071).
- **Cost and calls:** totals over 1, 7, 30 or 90 days (`voice.adminTotals`: calls, callers, minutes, tokens, USD split
  into the live session, the tools' text models and the post-call summary, USD per minute, per day, and the cost a
  minute per assistant beside the calls before them), the speed and
  problems of `voice.adminStats`, and every call with its exact cost (`voice.adminCalls`: length, turns, tools,
  analyses, searches, tokens, USD and its split), filtered by person.
- **Per-user exceptions:** `voice.adminOverrides`, `voice.adminSetOverride`, `voice.adminDeleteOverride`, with the
  person's effective limits beside the form (`voice.adminUserLimits`); every change is in the admin audit log. The
  person page shows their voice limits and links here.
- **Google projects (decisions 0086, 0087 and 0089):** how the lines are now (`poolHealth`: fine, a key in trouble, nearly
  full, full or down, with calls, free seats and what holds seats back), the faults of the last day by project and kind, the last day and hour of the lines (started, refused as busy, the most
  at once, moved, refusals by reason), then `voice.adminProjects` lists `voice_projects` without keys, each with its calls
  now, its new input tokens this minute, any pause after a quota refusal or a refused key, its day, and a suggested
  `max_calls` from the heaviest call minute of the last 7 days (refreshed every 5 seconds);
  `voice.adminSaveProject` adds or edits one (a key left empty keeps the stored one; a key or a name already used is
  refused; a new key is tried at once), `voice.adminDeleteProject`
  removes one (refused while calls are on it: turn it off first), `voice.adminTestProject` opens one short Live session
  with a stored or typed key, and marks or clears a stored key by the answer.
  Changes reach other servers within 10 seconds (each process keeps the projects that long) and go to the audit log.
All of it reads `voice_calls`, `voice_call_incidents` and `voice_user_overrides`: counts, times and costs, never what
was said. Costs are Google's published rates applied to the tokens Google reported; the AI ledger keeps one row per
model segment of a call (`<callId>:<n>`), one per analysis (`voice_analyst`) and per market lookup (`voice_market`).
The market tab («السوق») is decision 0072's.

**The app's language (decision 0088).** The voice always speaks Egyptian Arabic. The app names its language in `hello`,
and `api/services/voice/gateway/socket.ts#inLanguage` translates what the call writes on an English screen: errors,
notices, cards and the closing summary; captions stay what was said. An older app names none and gets Arabic. A spoken
or typed yes, no or change is understood in English too (`api/services/voice/brain/drafts.ts`), and the call reads the
month's latest report in whichever language it was written.

## The same tools in text channels
The chat and WhatsApp agent (decision 0077, [AI Center](ai-center.md)) runs these tools with `ToolContext.channel`
set to `chat` or `whatsapp`. There, an amount must come from the person: with no number in their words of the last 30
minutes the model's own amount is not taken (`needs: "amount"`, the assistant asks how much), unless the words it passes
are the person's own, which only the reader can price («بأستك»). Their numbers are read by `saidNumbers`
(`api/services/voice/brain/said-numbers.ts`): digits, Arabic and English number words, «بجنيه» and «بجنيهين», "5k". They
are asked once (`ToolContext.amountAsked`): an answer with no number it can read becomes a draft that waits for their
yes. `record_draft` saves at once when the reader decides
`auto_save`, under keys made from the message (`ToolContext#message`), and answers
`saved` with each item's fact ref (the call still reads every draft back), unless a line repeats one the same
conversation saved in the last 30 minutes (`repeatsOfSaved` in `api/services/voice/brain/tools/record.ts`: same line,
same amount): then nothing is saved, the draft waits for a yes and the answer lists `repeats_saved` and tells the model
a correction is `amend_receipt` and a question is answered, not recorded (in the chat a correction typed as the whole
sentence again, and a question taken for a recording, had saved every line two and three times). Its read-back names
figures by ref; `memory` marks what it keeps with the channel as its source; and the agent's `DraftBook` waits 30
minutes for a typed yes (the call's two minutes stay the default of its constructor). `saveExpenses` answers the ids in
the order of the items, so a receipt's line N is its entry N, and `updateExpense` corrects one entry's amount or day
through `expense.update` for the agent's `amend_receipt` ([AI Center](ai-center.md)); `ToolContext#amended` carries
what a correction changed back to the turn.

A text channel's snapshot also gives yesterday's spending, and says that a day has nothing recorded instead of giving
its 0. There `money_query` answers a period with no entries with `empty` and no figure or card (the call still hears the
coverage note), and the agent has `explore_entries` besides these tools. In every channel a step `calculate` was not
given an Arabic label for stays off the card, instead of showing the step's own name («inst_6»).

## Where to change what
| To change | Edit | Check with |
| --- | --- | --- |
| Which origins may open the socket | `api/lib/origin-policy.ts` | |
| Who may call and every plan limit, the kill switch, per-user exceptions | `api/services/entitlements/voice.ts`, the `voice_*` settings and `voice_user_overrides`, set in `admin/src/pages/plans/VoiceCall.tsx` and `admin/src/pages/plans/voice/` | `api/services/entitlements/voice.test.ts` |
| the admin's dashboard, every call's cost, totals, exceptions | `api/services/voice/admin-stats.ts`, `voice.admin*` in `api/voice-router.ts`, `admin/src/pages/plans/voice/` | `api/services/voice/admin-stats.test.ts`, `admin/src/pages/plans/voice/helpers.test.ts` |
| Which Gemini models can be chosen | `contracts/voice-models.ts` | `api/lib/model-mapper.test.ts` |
| the socket, resume, time and cost limits, checkpoints | `api/services/voice/gateway/` | `api/services/voice/gateway/gateway.test.ts` |
| seats per model and per user, the quota breaker | `api/services/voice/gateway/admission.ts` | `api/services/voice/gateway/admission.test.ts` |
| which Google project takes a call, its new input a minute, moving after a refusal | `api/services/voice/gateway/projects.ts`, `CallSession#moveProject` | `api/services/voice/gateway/projects.test.ts`, `api/services/voice/gateway/gateway.flow.test.ts` |
| what counts as which fault, and its alert | `contracts/voice-faults.ts`, `api/services/voice/gateway/project-faults.ts` | `contracts/voice-faults.test.ts`, `tests/voice-lines.test.ts` |
| the wait list, line counts and admin alerts | `api/services/voice/gateway/line-watch.ts`, `api/services/voice/gateway/line-stats.ts` | `tests/voice-lines.test.ts`, `api/services/voice/gateway/line-stats.test.ts` |
| the connection to Gemini Live | `api/services/voice/engine/gemini-live.ts` | `api/services/voice/engine/gemini-live.test.ts` |
| how much context each turn re-reads | `api/services/voice/gateway/context-window.ts` | `api/services/voice/gateway/context-window.test.ts` |
| the calculator | `api/services/voice/brain/tools/calculate.ts` | `api/services/voice/brain/tools/calculate.test.ts` |
| instructions, snapshot, how numbers are spoken | `api/services/voice/brain/instructions.ts`, `api/services/voice/brain/snapshot.ts`, `api/services/voice/brain/spoken.ts` | `api/services/voice/brain/spoken.test.ts` |
| the tools | `api/services/voice/brain/tools/`, and `api/services/voice/app-calls.ts` for the procedures they call | `api/services/voice/brain/tools/*.test.ts`; `api/services/voice/brain/tools/declarations.test.ts` holds every field typed and all declarations under 6,500 characters |
| the stored reports and waiting questions it reads | `api/services/voice/brain/tools/reports.ts` | `api/services/voice/brain/tools/reports.test.ts` |
| which profile questions a call may ask, and how an answer is checked | `api/services/voice/brain/profile-questions.ts` | `api/services/voice/brain/profile-questions.test.ts` |
| what the screen says while a tool runs | `waitDetail` in `api/services/voice/brain/index.ts`, the call screen in `mobile/app/lib/src/features/ai/voice/` | |
| deep thinking: when it runs, its levels, budgets and grounding | `api/services/voice/analyst/`, `api/services/voice/brain/tools/analyze.ts`, the `voice_analysis_*` and `voice_analyst_model` settings | `api/services/voice/analyst/analyst.test.ts` |
| the advisor's scope, effort routing and investment rules | `api/services/voice/brain/instructions.ts` | `api/services/voice/brain/coach.test.ts`, `api/services/voice/brain/tools/tools.test.ts` |
| the assistants: who they are, how they talk, their voices and the laugh | `api/services/personas/`, `contracts/personas.ts`, the `persona_*` settings; voice ids from `scripts/voice-lab/list-voices.ts`; listening lab `scripts/voice-lab/persona-probe.ts` | `api/services/personas/personas.test.ts`; `scripts/voice-eval/run.ts --arms loji,hazem` |
| In the app: audio, the line, the screen | `mobile/packages/smartspend_call_audio/`, `mobile/app/lib/src/features/ai/voice/` | the package and app tests (`mobile/README.md`) |
| the number check and the confirmation gate | `api/services/voice/brain/validator.ts`, `api/services/voice/brain/drafts.ts` | `api/services/voice/brain/validator.test.ts`, `api/services/voice/brain/drafts.test.ts` |
| Messages between the app and the server | `contracts/voice-protocol.ts` | `tests/voice-protocol.test.ts` |
| prices, rates, certificates, the Exchange, the finance search | `api/services/market/`, `contracts/market.ts`, the `market_*` settings (`admin/src/pages/plans/MarketData.tsx`) | `api/services/market/*.test.ts`; live: `npx tsx scripts/voice-lab/market-smoke.ts` |
| what is remembered after a call, and what never is | `api/services/voice/post-call.ts`, `api/services/voice/brain/never-kept.ts`, the `voice_memory_model` setting | `api/services/voice/post-call.test.ts` |
| saying a waiting draft is done | `api/services/voice/brain/claims.ts` | `api/services/voice/brain/claims.test.ts` |

## Rules for changes here
1. A socket opens a call only with the single-use ticket `voice.startCall` gave the signed-in user: keep the ticket
   check before anything that reads user data or spends money.
2. Never invent numbers in voice: exact figures come from `money_query`, `calculate`, `market` or the analyst's grounded
   answer, never from the model.
3. Actions stay two-step: a draft, then an explicit confirmation. High-risk actions must not run by voice.
4. Never log what the user or the assistant said (golden rule 10 in the root `AGENTS.md`): the handler logs the user's
   events with the call id, tool names, times, counts and short codes — never a transcript, a reply or a tool's
   arguments.
5. Session state belongs in Redis; the memory fallback exists for development and single-process setups.

## Tests
`tests/vite-voice.test.ts` starts a real Vite server and checks voice upgrades on its port, SSR routing, origin and
path rejection, coexistence with HMR, an HTTP failure when the gateway cannot load, and that the modules it loads are
named by paths that exist on disk.

`api/services/voice/post-call.test.ts` (the rules on what is kept, a summary written and its
words deleted, a call another server took, words already gone, a call with almost nothing said, retries); `api/services/voice/gateway/gateway.test.ts` runs whole calls over a real socket against
`tests/helpers/fake-gemini-live.ts` (a ticket, a tool call, captions, the end card, a ticket used twice, a dropped
call resumed on its handle, a wrong resume token, a socket gone silent, the grace period, the time limit, and
"thinking" held from a tool call until the answer is spoken);
`api/services/voice/engine/gemini-live.test.ts` (setup, key fallback, no second key after a quota refusal, what counts
as a quota refusal, GoAway, reconnects); the tests in
`api/services/voice/brain/` and `api/services/voice/brain/tools/` (among them the number check leaving an unrelated
figure alone, the profile questions and their answers, the stored reports, and every kind of `money_query`);
`api/services/entitlements/voice.test.ts` and `tests/voice-protocol.test.ts`.
`api/services/voice/gateway/gateway.flow.test.ts` runs turns over a real socket: a quick answer sent before a slow
one, "thinking" held while a tool outlasts the reply wait, IN_PROGRESS and IDLE of a session that thinks, a tap's note
held until the model is idle, a read that answers a replaced request marked as such, and a slow write reported as still
running and then as done. `api/services/voice/gateway/admission.test.ts` holds the pool, the one
call per user (id and type together), renewal of a held seat, expiry of a dead server's seat and the breaker;
`api/services/voice/gateway/projects.test.ts` holds the choice of project, a call kept on its project, the stop at 80%
of a project's minute, the refusals by quota and by key, the audience, the cap over all projects and the
`default` project; the same seats on real Redis are in `api/services/voice/gateway/projects.integration.test.ts` (`npm run test:redis`), and
`tests/voice-lines.test.ts` holds the wait list, the counts and the alerts on MySQL (`npm run test:db`).
`scripts/voice-eval/run.ts` evaluates the call against the real Gemini Live model: the cases of
`scripts/voice-eval/corpus.ts` (a tuning set and a held-out set), or cases drawn per run from a seed by
`scripts/voice-eval/generated.ts` (`--split generated`: the request families, varied phrasing, and figures checked
against the fixture's own rows), each on a fresh fabricated user
(`scripts/voice-eval/fixtures.ts`: a salaried user with loans, a gam3eya, an installment plan, wallets, a goal, a
budget and a business with its own spending) in a database whose name must end in `_eval`, typed turn by turn through
`CallSession`, the brain, the analyst and the app's own procedures, with each arm (`v3`, `v3:<level>`, `v3-noanalyst`)
run back to back in a shuffled order; the traces go under the ignored `.agents/` folder. It checks tools, writes (expenses, new goals and budgets, every budget's limit and status, and commitments after the
call), incidents and false failure claims, and keeps every trace
(failed and timed-out ones too) and a summary under the ignored `.agents/` folder: the pass rate over every attempt
with its 95% interval (the rate without provider failures apart), per turn the first audio, tools done, the answer's
first audio, listening again and the estimated end of playback, incidents, the cost at paid rates (an estimate,
not a bill) per case and per turn, and how the replies sound (`scripts/voice-eval/style.ts`: replies opening with a
waiting line, formal or scripted words, glued or cut-off starts, leaked tool names, piasters, length; also run alone on
old run folders). Typed turns measure understanding and tools, not the microphone. With `--audio` each user line is
spoken by Gemini's text-to-speech (`scripts/voice-eval/speak.ts`, `VOICE_EVAL_TTS_MODEL`, cached under `.agents/`) and
streamed in real time like the phone app, followed by `speech_end`, so the model is billed for audio as in a real call
and the summary gives the call's length and its cost per minute. `long-call` is a whole ten-turn call (greeting, worry,
reads, a record, a plan, goodbye), the case that shows what a minute costs as the context grows.
`api/services/voice/app-calls.test.ts` holds a refund's direction and a person from parse to save;
`api/services/voice/brain/tools/record.actions.test.ts` holds that an action drafted in a call runs once, a budget
through the budget screen's own procedure. `api/services/entitlements/voice.test.ts` holds every plan limit, the order
they block in, the money budget and a user's exception. In the app, the package and app tests of `mobile/` cover the
audio plugin's contract, the speech detector, the line and the call's state; the microphone, the speaker and the screen
are checked by hand on phones.

## Known issues
Checked against the code; each one names where it lives.
1. **Gap.** The speech detector's thresholds (in the Flutter call) are tuned on synthetic audio in tests; they have not
   been checked against recordings of real users on phones in noisy places, nor have the native echo cancellation,
   Bluetooth routes and the lock-screen service been heard on real phones. The plugin's Swift was written without a
   Mac: CI's iOS job is its first compile (`mobile/packages/smartspend_call_audio`).
2. **Gap.** Dated repayments can be saved as commitments linked to an owned contact by exact name/id; debt reads
   expose contact ids, and unknown names stay explicitly unlinked. Due dates live in commitments, separately from
   the loan ledger; off-record settlements never change a loan balance. The debts ledger aggregates multiple gam3eyas (`api/services/debt-ledger.ts`).
   Installment keyword matching remains an amount-based estimate (`api/services/installments.ts`); overlapping
   names are ambiguous, while linked progress counts fully paid due dates separately.
3. **Gap.** The opening context (CALL FACTS) is refreshed after both voice and card-tap writes (`CallSession#refreshContextBounded`)
   and when `money_query` detects an external ledger change (`records_changed`, preserving `latestBatch`), though an
   external change is only detected on the next read rather than pushed by an event bus (`api/services/voice/brain/validator.ts`).
4. **Debt.** An action draft that expires untouched, or that an expense or coach draft replaces, leaves its runtime
   action pending until the runtime's own expiry (`api/services/voice/brain/tools/record.ts#dropRuntimeAction` runs on
   cancel, on a newer action draft, on a confirm that finds it expired and after an app-procedure write); nothing can
   confirm it from the call.
5. **Gap.** Google Search grounding was refused on every project key and text model on 2026-12-10 and 2026-12-15 (HTTP 429,
   project billing/plan quota). `askGrounded` now fails fast on project-level zero grounding quota instead of burning
   round-trips across every fallback model; until a key has grounding quota, the market service answers gold and
   currencies with labelled reference values and certificates from the admin's table, and the Exchange and the finance
   search with `search_unavailable`. Its grounded paths are tested against mocked Google answers only
   (`api/services/market/grounded-model.ts`).

6. **Gap.** A spoken minute on plain `v3` costs about 6 to 7.4 US cents at the evaluation's pace (~1.47 cents a user
   turn after the fixed-text trim, decision 0076), above the owner's target of 3. Both cheaper context modes — session
   renewal (2/5 long calls passed) and a smaller sliding window (2/10 long calls passed, 0/6 after the trim, against
   8/10 for plain `v3`) — lost accuracy and were removed on 2026-12-15 by the owner's decision; accuracy comes first,
   and cost is controlled through per-plan minute and cost caps (`api/services/voice/gateway/context-window.ts`).
7. **Gap.** The seats kept for paid plans are read before the seat is taken, so a burst can
   pass them by a call or two; each project's own cap is atomic (`admitToProject` in `api/services/voice/gateway/projects.ts`).
8. **Gap.** The project pool carries the voice only. Recording, the analyst, the market lookup and the summary use the text
   routes, where a free project allowed 20 `gemini-3.8-flash` requests a day (Ultra's default model, and the analyst's)
   and 15 `gemini-3.1-flash-lite` a minute (the default of Free and Pro), measured 2026-12-22: past them recording fails (`api/services/recording/read-sentence.ts`, decision 0087).
9. **Gap.** How many live calls one server carries has not been measured, and nothing caps the pool but its projects
   (`api/services/voice/gateway/projects.ts`, decision 0089).

## Production boundaries
- The first PCM of a new spoken request advances its epoch; the old read carries `earlier_request` even before speech ends. A spoken yes is not usable while the user speaks or for 500 ms after their last transcription; a draft must actually have its amounts read back. A tap remains an explicit confirmation.
- The 8/16-second post-tool wait never sends an interrupting nudge while a thinking session reports IN_PROGRESS. A separate 90-second deadline covers reasoning before tools; it gives a clear notice and ends an unanswered request, while a write already started remains an unknown outcome until its result.
- Connection generations close engines opened after cancellation; a re-attach on the same server closes the old engine and bills the time before the new one opens.
- Redis call state uses owner/epoch/revision comparisons and a content-free tombstone after ending. A stale owner cannot overwrite a takeover. Every try of a confirmed draft claims its own durable one-time write permission in `voice_calls.metrics.writeClaims` before execution (`<draft>`, then `<draft>-2`); checkpoints preserve those claims. A refused permission means another server may hold the write, so its outcome is looked up, never assumed.
- Model segments carry the effective model, thinking level, time, provider tokens and tool cost through resumption. The AI cost ledger gets one row per segment (`<callId>:<n>`), and a call no server holds is closed by the `voice-abandoned-calls` job with its checkpointed cost.
- Capacity: one seat pool per Live model and Google project (decision 0086): up to `max_calls` a project (5, under Google's 7 open sessions measured 2026-12-20), no new call once a project's new input this minute nears 80% of its limit, and with no project the old rule on the settings key (80% of input TPM divided by the per-call reservation: two seats by default). The meter undercounts after the window trims and after a session continues a call with its history; the headroom covers it. Call rows are written only while the call is open (`starting`, `live`, `reconnecting`); finalize runs once.
- Claim checks recognize explicit technical failures instead of a bare «عطل». Number checks bind explicit financial nouns to the fact metric and reject stale facts as correction targets: a fact of another metric (a salary for a spending claim) never backs a number, while a fact whose label names no metric (a category total labelled «أكل وشرب») still can, since silence about the subject is not a different subject. A number the user said is always theirs to hear back:
checked only against the old figure of the same subject, "قللها لألف وخمسمية" was corrected toward the old limit of
2,000, four times in one evaluation call. This is a guard, not a complete proof of every sentence’s meaning.
- Memory writes use the account-row transaction lock, compare precise observation times before replacing a slot and roll back replacement with insertion. Forgetting suppresses pending/active voice summaries durably; finalization cannot undo the barrier.
- Regression evidence: `tests/voice-production-regressions.test.ts`, draft/record tests, real Redis `api/services/voice/gateway/shared-state.integration.test.ts`, and migrated MySQL `tests/voice-memory-slots.test.ts`. Real Egyptian microphone recordings, physical phone/Bluetooth testing and repeated live-model qualification remain release requirements.

### Complete financial previews
Both models hold the beginning of a pending draft preview briefly using a separate preview guard. A premature «سجلنا» or «حفظت» is suppressed and corrected once per request, with `done_claim_suppressed` counted separately from claims the user heard. A second suppressed completion claim ends the call with a notice to inspect the draft in the app. A preview without its amounts is re-requested once, and only after the model spoke since the draft was made: Live
closes the turn as the tool call goes out, and a note sent then interrupted a correct read-back that followed (the user
heard the draft twice). Words of the same reply said while the tool was still making the draft count toward the
read-back; nothing said before the user last spoke does. The re-request never grants voice consent. The hold is bounded and transcripts have no guaranteed exact alignment with audio, so live-model and device qualification remains necessary.

## Related systems
- [AI Center](ai-center.md): the finance semantic layer, AI memory and action runtime the tools call, and the page
  the call lives in.
- [AI providers and usage limits](ai-platform.md): the cost policy and cost metrics.
- [Accounts, sign-in and security](accounts.md): sessions and the origin policy.
- [Recording spending](expense-capture.md): voice dictation of expenses is a different feature with its own quota
  check.
- [Server platform and data](platform.md): Redis and the settings cache.

A call's confirmed expense draft passes the stable item id from the understanding reader to the ledger. This keeps two equal-value expenses separated when their purposes or commitments differ.

A recording notice with no financial event is spoken as an explanation and opens no draft or follow-up.
