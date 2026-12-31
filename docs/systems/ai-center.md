# AI Center

The chat assistant (shared with WhatsApp, decision 0077) answers finance questions from the user's ledger, records
completed transactions using the same sentence reader as the entry form, remembers what the user said across
conversations, and answers how-to questions from a built-in phone-app guide. Every figure is grounded through
`FactLedger` and enforced mid-stream by `NumberGuard`. Clear recordings auto-save immediately with a receipt and undo
window (`understanding_auto_save=true`); other changes (goals, budgets, wallets, stops) wait for explicit confirmation.

- Facts generated from the code, with diagrams: [docs/atlas/systems/ai-center.md](../atlas/systems/ai-center.md)
- The same story for readers who do not read code: [docs/ar/systems/ai-center.md](../ar/systems/ai-center.md)
- Folder rules while editing: `api/AGENTS.md`, `src/AGENTS.md`

## The pieces
| Piece | Where | What it does |
| --- | --- | --- |
| Page | `src/pages/AICenter.tsx#AICenter` | Parked website tabs: chat and monthly analysis of [insights](insights.md). The Flutter phone app (`mobile/app/lib/src/features/ai/`) streams chat replies over SSE and renders agent blocks, receipts, charts and WhatsApp threads |
| Chat API | `api/chat-router.ts` (`chat.sendMessage`, `chat.turnStatus`, `chat.agentInfo`, `chat.draftAction`, `chat.undoReceipt`, conversations and memory) | Routes all chat turns to `runChatTurn`; keeps legacy `confirmAction`/`cancelAction` for older pending actions and historical message decoding |
| Suggested questions | `chat.getQuickActions` in `api/chat-router.ts`; `api/services/agent/starters/`; the opening in `mobile/app/lib/src/features/ai/ai_chat_view.dart` | Four questions chosen from the person's own records, in the app's language, each `{id, label, prompt, icon}`; code answers them ([below](#suggested-questions-decision-0091)) |
| Agent | `api/services/agent/` | The sole assistant for chat and WhatsApp (decision 0077, model selection in decisions 0080 and 0081): the call's tools in a streamed model loop, `NumberGuard`, cards and receipts, per-plan limits and monthly budget |
| Shared fact types | `api/services/ai-kernel/types.ts` | Shared TypeScript interfaces (`Artifact`, `DataNeed`, `ResolvedFact`, `AIResponse`) imported by the semantic layer, memory, site guide and action runtime; the legacy keyword kernel was retired after cutover |
| Finance semantic layer | `api/services/finance-semantic-layer/` | Exact facts from the ledger, with period resolution and a per-user cache |
| AI memory | `api/services/ai-memory/` | Conversation capsules, extracted memories, optional embeddings, retrieval |
| Site guide | `api/services/site-guide/` | How-to answers from a fixed phone-app knowledge base verified against `mobile/app` strings and routes |
| Action runtime | `api/services/action-runtime/` | Pending actions, confirmation, execution, undo, audit |

## The agent (sole chat engine, decisions 0077 & 0080)
- **Entry.** `chat.sendMessage` and `POST /api/chat/stream` (`api/services/agent/channels/chat-stream.ts#streamChatTurn`,
  server-sent events `accepted`, `status`, `delta`, `block`, `done`, `error`, and a `ping` every 15 seconds, signed in
  like tRPC and limited like `aiProcedure`, and like it refused without the person's yes to AI reading, [accounts](accounts.md#the-yes-to-ai-reading-and-the-public-pages))
  both run `api/services/agent/channels/chat.ts#runChatTurn`.
- **Whether they have it** (`assertAgentOn`): the plan's `chatbot_enabled_<plan>` and the chat's stop (`ai_off_chat`).
- **Before any cost** (`assertModelAllowed`): the daily messages (`chatbot_daily_limit_<plan>`), the month's AI spend of the chat, WhatsApp and their sub-model tool
  channels (`chat_analyst`, `whatsapp_analyst`, `chat_market`, `whatsapp_market`, `chat_market_search`,
  `whatsapp_market_search`) from the AI ledger against `agent_monthly_budget_egp_<plan>`, the day's AI cost ceiling
  and the burst guard. The assistant takes nothing from the plan's general token credit. Over a limit, what code answers
  by itself still is (`answeredByCode`: a suggested question, a switch of assistant); anything else is refused before
  the message is stored. One turn or draft/undo action (`actOnDraft`, `undoReceipt`) runs at a time per user (`takeTurnLock`, waited for up to 20
  seconds).
- **A message is answered once.** It carries a key (`clientTurnId`; WhatsApp makes it from Meta's id of the batch's last
  message). While it is answered the key and the user's turn are locked by leases (`stateLease`) that the process
  renews, so a server that stops frees both within half a minute. The conversation keeps a record per message
  (`metadata.agentTurns`, `api/services/agent/turn-record.ts`): the stored message and, before and after every write,
  what the turn has done (`AgentTurnInput.keep`); once answered, the answer's id. The same key sent again gets the same
  answer (Redis for a day, then the record). When the server stopped in the middle, `runAgentTurn` starts from the
  record (`begun`): a draft left `executing` is looked up in the ledger, what was done is shown with its receipt, and
  the answer says that only what the receipt lists was recorded, so a second expense or a question of the same message is
  sent on its own (`interruptedText`), with no model call. The same happens inside one turn when
  the model or the time limit fails after a write. A turn that failed with nothing done keeps no record, so the message
  can simply be sent again. What a message saves at once is kept under keys made from the message
  (`requestKey` in `api/services/voice/brain/tools/record.ts`: the message, the amount, which entry of that amount), so
  reading the same message again finds its entries.
- **A lost connection.** `chat.turnStatus` answers what became of a message by its key: `done` with the answer,
  `running`, `stopped` or `none`. The app (`mobile/app/lib/src/features/ai/chat_turns.dart#ChatTurns`) sends one message
  at a time and ties it to the conversation it was sent in: another chat opened meanwhile is never drawn over. When the
  stream ends without `done`, or says nothing for 45 seconds, what arrived stays on the screen and the app asks for the
  rest; only `none` puts the words back in the composer. Other words are not sent before a lost message is settled, and
  a key kept on the phone (no words) finds the answer after the app was closed.
- **Someone in danger** (`api/services/voice/brain/distress.ts`): words that say the person wants to die, may hurt
  themselves or is being hurt, in Arabic, English or Franco (`distressIn`), get a fixed answer in their language with
  the numbers to call (`distressReply`: 16328, 123, 122), with no model, no tool and no figure, whatever the plan, the
  limits, WhatsApp's daily caps or the chat's stop say. Neither that message
  nor its answer reaches the conversation's summary or what is remembered (`withoutDistress`). The same rule opens the
  assistants' instructions for what the words do not catch.
- **The assistant** (decision 0085): Loji or Hazem answers, the person's own choice
  (`api/services/personas/choice.ts#currentPersona`: `user_profiles.preferences.assistant`, else Loji, skipping one the
  admin turned off). A short message that asks for the other one («عايز أكلم حازم»، «حوّلني للوجي») is read by code
  before any model (`api/services/personas/switch.ts#switchRequest`: one name, a verb of asking, at most eight words,
  no question mark, not «يا حازم …» to the one already there): the choice is saved and the new assistant answers with
  a fixed line, with no model call and no cost. The reply carries `persona`, and the app's header follows it.
- **The turn** (`api/services/agent/turn.ts#runAgentTurn`): the user's facts from the compact text-mode snapshot
  (`loadCallSnapshot` with `mode: "text"`, skipping `lastAskedAt` and memory `touch`), listing recorded commitments
  from «التزاماتي» apart from recalled memory notes so the assistant never presents a remembered installment or debt as
  a registered commitment and offers `commitment_add` instead, reused from
  `metadata.agentState.cachedSnapshot` whenever `financeCacheGen` and the Cairo day (`businessDateKey`) are unchanged
  so multi-turn `[fN]` refs stay byte-identical and provider prompt caching hits (invalidated immediately on writes,
  including commitment changes),
  the last `agent_history_turns` turns, then at most `agent_max_steps` model steps
  (`api/services/agent/model.ts#agentModelStep`: the admin's `chat` routes, the older chatbot key, Gemini; streamed,
  validating outbound provider URLs via `assertSafePublicHttpsUrl` with redirects disabled; auth, billing/credit, and
  quota-429 failures — including invalid-key and credit-balance HTTP 400 replies — are reported via `reportProviderKeyError`
  so they surface in the console without tying the agent module to the database;
  prompt caching on every provider, cached tokens priced; the plan's `chatbot_max_tokens` caps the reply, and Gemini
  and OpenAI-shaped reasoning routes get `THINKING_ALLOWANCE` (1,024 tokens) on top, because they count thinking in
  the same limit and a reply that thought ended empty or cut) over `AGENT_TOOLS` (the call's tools without voice-only
  `memory:answer` and `analyze:audio_context`, with the guide by topic, plus `amend_receipt`). Read-only tool batches in
  one step execute in parallel (`Promise.all`). A reply cut at its output limit (`MAX_TOKENS`, `length`, `max_tokens`)
  leaves its unfinished sentence out; an empty reply is asked again once. A suggested question is answered before the
  loop, by code. A conversation stays on the route that
  answered it (`metadata.agentState.route`), but a turn whose first step finds that route busy (`overloaded`, `quota`,
  `network`) takes the next one: earlier turns reach the model as plain text, and only within a turn do the model's own
  parts (thought signatures) tie it to one route. Each step is written to the AI ledger with the channel and the
  conversation.
- **The advisor** (`api/services/agent/instructions.ts#agentInstructions`, after the assistant's text block from
  `api/services/personas/index.ts#textPersonaBlock`: who it is, that it is an AI, its character; Loji may use «ههه» or
  one emoji now and then; one fixed text per assistant and channel, so each keeps its provider cache, whose key also
  names the assistant): every answer is the answer, what it means and one next step,
  never only a question, with short ways to answer what people ask most (a greeting, «مخنوق», «مستقر؟», saving an
  amount, affording a purchase or a goal, a goal out of reach, cancelling a subscription), from the month picture.
  Ending a commitment is `change_draft` `commitment_stop`, never `commitment_paid`. An offer is one thing to say yes
  to, never «X ولا Y؟». «تفاصيل» or «على إيه؟» about spending is the period's transactions (each with its category),
  never the total again, and a line's category, shop or reason is said only as a tool or the opening gave it. «لا مش
  صح» after an answer is first checked against the records: an answer that matches them is neither apologized for nor
  repeated (the assistant says what the records hold and asks what looks wrong); a mistake of the assistant's own is
  admitted and never turned into an offer to change a record that already matches. On 2026-12-19 (conversation 164)
  it said a charger filed under تسوق was «أكل وشرب», then offered to "fix" it to تسوق.
- **Figures** (`api/services/agent/guard.ts#NumberGuard`): the model writes `{{f12}}` (also read as `{f12}` or `[f12]`;
  a figure in braces, `{{500}}`, is shown bare and checked as typed) and the guard writes the figure with its unit,
  taking in a unit word the model added after it, so «جنيه» is never written twice. Figures read the way people say
  them (`formatFact`): recorded amounts keep their piasters, a worked-out amount above a hundred and a rate are whole
  pounds, a percent from ten up has no decimals, months are years and months («حوالي 16 سنة و9 شهور», also for a ratio
  the model calls months), a figure the model typed is written with its separators («33,000») and a rate's «في اليوم»
  is said once. `noteUserNumbers` takes the numbers of the person's message however they put them (`saidNumbers` in
  `api/services/voice/brain/said-numbers.ts`: digits, `"33 ألف"`, `"خمسمية"`, `"بجنيهين"`, "forty five", "5k"). The model's own words are read the same way before they are checked (`numbersInDigits`): «9 آلاف»,
  «خمسة آلاف» and "8k" are the figures they say, never a small count, while «ألف مبروك» and «مية مية» are no
  figures, «المية» is the water unless an amount goes on after it, and ten minutes or ten people are a count. A sentence with a number it typed is held to its end and let through only when
  a current non-stale fact of the matching subject (`allowsClaim` with `factMetric`, strict speech rounding for approximations rather than a loose percentage band), the user's words, a date, a small count or a stretch of time («في 10 شهور», at most 120) backs it. The
  first sentence that fails in a turn, with the rest of its step, is not shown: the turn hands it back to the model
  once with the figures nothing backs and what the reader already saw (`repairNote` in `api/services/agent/turn.ts`,
  marked as the app's and not to be answered), and the model continues from there, using refs, `calculate`, a read or
  no figure. A sentence the reader already has is not shown again, nor a figure the model typed next to its own ref. A
  sentence that says a draft made in this turn is done («كده اتسجل هدف…») while it still waits for a yes is held the
  same way (`claimsDone` from the call), so the repair reads the draft back instead, and so is a sentence carrying the
  model's own notes or tool names («NB: `change_draft` is available…»), which the repair writes plainly. After that one repair a failing sentence is dropped;
  a turn left with no words says it will not give a figure it cannot confirm and asks which period or line is meant.
  What the small model gets wrong is put right on the way out: a ref closed with the wrong brackets is still filled, a
  ref written where the name belongs («7,426 جنيه بـ 7,426 جنيه») becomes the fact's name, a second minus after «ناقص»
  goes, three to ten take the plural («8 عمليات»), and a closing offer of nothing («تحب نراجع حاجة؟») is dropped. A
  sentence with letters of another script, or one that reports a change of its own («شلت الخطة القديمة»,
  `claimsActed` in `api/services/voice/brain/claims.ts`) in a turn where no writing tool ran, is held for the repair. Round
  shares of a sum the person named in this message («مرتبي 8,000») pass as a proposal, never as something recorded.
- **Writes.** A clear recording (`auto_save` from the reader) is saved at once and shown as a receipt whose undo
  (`chat.undoReceipt`) works for `agent_undo_minutes`; other changes are drafts confirmed by a tap
  (`chat.draftAction`) or a typed yes after the read-back, through the call's gate and the app's procedures. A
  recording with a line this conversation saved in the last half hour (same line, same amount) is never saved by
  itself: it waits as a draft and the model is told it may be a correction or a question (`repeats_saved`, in
  [voice calls](voice-calls.md#the-same-tools-in-text-channels)). A correction of a saved line («لا الأوبر كان 120 مش
  140») or «امسحها» goes through `amend_receipt` (`api/services/agent/amend-receipt.ts`): the line is found by the ref
  its save gave, the user's word and its old amount, and changed (`expense.update`, an amount the user wrote,
  or a day) or deleted (`expense.delete`) as the user, only among the entries this conversation saved. Everything the
  user named must fit, with a ref or without: a name or an old amount no line has answers `not_saved_here` and changes
  nothing, a ref of one line with the words of another asks which one, and the only saved line is taken as the one
  meant only when nothing was named. A deletion shows a card (`deleted`) with an undo of its own.
  `chat.undoReceipt` is told which card was tapped. With `deleted` it brings the entry back as it was, once
  (`restoreExpense` in `api/services/voice/app-calls.ts`, from the row kept in `metadata.agentState.removed`). Without
  it, it cancels the recording: whatever is left of its entries is deleted, one that had been deleted stays deleted, and
  one that had come back goes again. The receipt stored in the earlier message follows a correction, a deletion and a
  restoration (`amendedReceipt` in `api/services/agent/channels/chat.ts`); the answer says so (`receiptsChanged`) and the
  app reads the thread again in place, so the cards further up show it too.
- **A recording alone ends the turn** without another model step: the receipt sentence is written from the receipts.
- **WhatsApp** runs the same turn from `api/services/agent/channels/whatsapp.ts` (decision 0078, on the
  [notifications](notifications.md#the-assistant-on-whatsapp-decision-0078) page); a message that asks to link is read before
  any existing account match, welcomes with the linked account's name and masked contact plus a «مش أنا» button that
  unlinks immediately, and asks for confirmation before switching an already-linked WhatsApp to a different account. It reaches receipts and speech through
  the app's procedures as the user (`agentCaller`, registered with the app calls in `api/boot.ts`), summarizing
  Receipt Engine v2 category groups when a receipt needs confirmation instead of auto-saving. Lines that do not make up the
  total are not passed as a split: the assistant gets the total and is told that the lines do not match it. A turn whose words came
  from a voice note is marked `spoken` (`ChatTurnRequest.spoken`, carried to the tools' `ToolContext.spoken`), so the
  recording reader treats them as speech and shows a loan to a person it may have misheard first.
- **The console.** «الباقات والحدود» › «المساعد والواتساب» (`admin/src/pages/plans/AgentChat.tsx`) toggles
  `understanding_auto_save`, sets the limits per plan, the loop, WhatsApp's acknowledgement, pace, global daily cap and
  the reports, and shows what the assistant cost from `adminAgent.stats` (`api/admin-agent-router.ts`): model cost per
  channel from the AI ledger with the cached share, WhatsApp messages sent per purpose with what Meta billed (priced at
  `whatsapp_rate_usd_<category>`, Egypt's rate card when empty), messages received by kind and outcome, links and
  report consents, and the quality of the answers: average time and how many took over 8 seconds, answers with a held
  figure and how many were repaired, cut or fallback answers, failed turns, and how many user messages said an answer
  was wrong (counted by a pattern in SQL, never read). Counts and money only.
- **Stored.** The assistant message keeps `persona` (who answered, decision 0085), `toolResults.agent` (`contracts/agent-blocks.ts`, versioned blocks) and
  `toolResults.quality` (time, steps, held and cut sentences, repaired, retried empty, fallback, failed), updated
  when a draft is confirmed/cancelled or a receipt is undone; the conversation keeps `metadata.agentState` (ledger,
  drafts, open question, `openClarifications`, `recordsSeen`, `cachedSnapshot`, route, deleted entries), the records of
  its latest messages in `metadata.agentTurns`, and a rolling
  `metadata.agentSummary` refreshed on long threads for the next turn;
  memory is written as below. `chat.getConversation` returns the latest messages, oldest first, with `agent` and the
  channel.

- **Any question about the entries** (`api/services/agent/explore-entries.ts`, over
  `api/services/finance-semantic-layer/ledger-explore.ts`): `explore_entries` lists, counts, averages, sorts or groups
  the period's entries (or all of them, `period: all`) by category, shop, day, weekday, week or month, filtered by
  category, words, weekday and amount. `money_query` keeps totals, comparisons, balances, budgets and people.
- **Nothing recorded is not zero.** In text channels a read of a period with no entries returns no figure and no card
  (`outcome` in `api/services/voice/brain/tools/money-query.ts`), and the opening facts say that today or yesterday has
  nothing recorded, so the answer says that instead of «صرفت 0 جنيه».
- **Alerts** (`api/services/agent/alerts.ts`): the month picture's alerts (a charge recorded twice, a wallet below zero)
  belong in an answer only when the question is about them. One told is remembered in Redis for three days
  (`agent:alerts-told:<type>:<id>`) and the model is told not to bring it up again.

## Suggested questions (decision 0091)
- **Which ones** (`api/services/agent/starters/pick.ts#pickStarters`): `loadStarterContext` reads the month picture, the
  cycle's entries and the same days before, budgets over a whole category, and the first name. Of the eighteen in
  `api/services/agent/starters/catalog.ts`, each with its condition and score, the opening shows four: one status, one
  insight, one plan and the next best, with the basics filling a new account. One used today
  (`chat:starters:used:<type>:<id>:<day>` in Redis) goes behind the others.
- **The answer** (`api/services/agent/starters/prepare.ts#prepareStarter`, `api/services/agent/starters/answers/`): code writes it in
  the answer's language, with no model step. Its figures go into the turn's fact ledger. When an answer cannot be
  given (a price is missing, a draft is refused) it returns null and the turn goes on with the model.
- **In other words** (`api/services/agent/starters/ways.ts#wayOf`): the whole message has to be a known way of asking,
  so «فلوسي راحت فين؟» is answered here and «فلوسي راحت فين امبارح؟» by the model. A salary or a saving named in the
  message is used («لو مرتبي 8,000 أنظمه إزاي؟»).
- **Next questions** (`api/services/agent/starters/next.ts#nextQuestions`): a `quick_replies` block with a yes when the
  answer offered something, then at most two suggestions near what was read. None is offered twice in a conversation
  (`offered` in `metadata.agentState`), and an answer that read nothing gets none, except a greeting.
- `toolResults.quality.starter` names the suggested question a stored answer came from.

**Language (decisions 0088 and 0091).** An answer is in the app's language, except that a message with more Arabic
letters than Latin ones is answered in Arabic, and an English sentence (two everyday English words or more, half of
the message or more) in English from an Arabic app too; Franco stays Arabic (`api/services/agent/language.ts#replyLanguage`).
WhatsApp takes the language last used in the app (`savedAppLanguage`). English is one fixed block after the unchanged Arabic instructions, with its own provider cache key (`-en`).
`NumberGuard` then writes units in English ("EGP 1,200", "2 days"), claims of something done are checked in English
too, and `app_help` gives its steps in English (`api/services/site-guide/english.ts`). Cards are stored in Arabic and
translated when sent or read (`payloadIn` in `api/services/agent/channels/chat.ts`): titles, labels, categories and
notes, never the words a person gave an entry.

## Actions (legacy & shared action runtime)
Actions are `goal.create`, `goal.update`, `goal.stop`, `expense.create`, `expense.recategorize`, `budget.create`,
`profile.update`, `wallet.create`, `wallet.update` and `action.undo`. A draft is validated
(`api/services/action-runtime/extended-actions.ts#validateRuntimeAction`), stored in `ai_pending_actions` with a
summary and an expiry 30 minutes later (`expiresAt` in `api/services/action-runtime/index.ts`; Drizzle writes and reads
the column as UTC), and shown as a confirmation card. New recording turns run through Understanding.
Previously opened expense actions retain their proposed filing and confirmation. A write bumps the ledger generation
and checks budget alerts; the chat refreshes every ledger view
after a confirmed action (`src/lib/ledger-refresh.ts#refreshLedgerViews`). `expense.recategorize` keeps the old subcategory only if the new
category has it, and records the change as the user's correction (`recordCorrection`), as the edit dialog does. A new goal respects the plan's active-goal limit
(`goals_active_limit_<plan>`, the same setting `goals.create` reads).

`api/services/action-runtime/index.ts#confirmAction` (the card's button, `chat.confirmAction`, or a typed
confirmation):
1. loads the action for this user, requires it to be pending, unexpired, and from the same conversation when one is
   given;
2. for a high-risk action (`goal.stop`, `action.undo`) requires the words its card shows — «أوقف الهدف», «تراجع عن
   العملية» — compared without hamza, spacing or punctuation, and refuses with `PRECONDITION_FAILED` and an audit row
   otherwise. The card keeps its button shut until they are typed; a typed «تمام» gets an answer naming them instead of
   running the action; the phrase typed in the chat confirms it. The server checks them whatever the channel;
3. moves it to `confirmed` in one conditional update, so a second confirmation fails instead of running twice;
4. executes it (`executeGoalCreate` or `executeRuntimeAction`), records the result, writes `ai_action_memory` and
   an audit row, and after a new goal drafts a matching budget, unless the caller passes `suggestFollowUp: false`
   (the voice call, which has no card to show that draft on);
5. on failure marks it `failed`. `cancelAction` marks it `cancelled`.

A draft the assistant or the call runs whose save the database stopped answering is told as "check before trying
again", never as "not saved" (`executeDraft`): the database may still write it. On WhatsApp a turn that fails with a
permanent refusal (`TRPCError` other than `CONFLICT`, `INTERNAL_SERVER_ERROR` or `SERVICE_UNAVAILABLE`) is answered
with the server's own refusal; any other failure (including a busy database) retries the batch and, on the last try,
answers with one plain sentence.

`action.undo` looks at the most recent executed actions (newest first, the id breaking a tie in the same second) and
reverses the newest one that can be undone: creating, changing or stopping a goal, recording an expense, recategorizing
an expense, creating a budget, creating or changing a wallet, or a profile change. The undone action is marked `undone`
in `ai_action_memory`, so the next undo reaches the one before it. Undoing an AI-recorded expense removes it with its
rollup delta in one transaction and frees any due date it paid ([commitments](money.md#commitments-and-plans)). A wallet balance
an action sets is stamped as the assistant's, with its time.

An AI-recorded expense is inserted in a transaction with its details and daily rollup delta, then the finance caches are cleared.

## Memory
- **The chat's memories** (`api/services/agent/chat-memory.ts`): after a chat or WhatsApp turn in which the user said
  something about themselves and not a question (`worthRemembering`: a payday, a debt, a recurring bill, a family event, a plan, a liking, «افتكر»…, recognized across Arabic, English, and Franco while skipping questions and requests in all three), and
  which did not already use the `memory` tool, the memory model (`voice_memory_model`) reads the last turns with what
  is already remembered and the call's rules (`chatMemorySystem`, from the call's `MEMORY_SYSTEM`), and keeps a few
  third-person facts with slots, refusals and follow-ups that expire, closing settled follow-ups; written as the call
  writes them (`putMemory`, caps), source the channel, `extractedBy: agent_model`, the assistant that heard it
  (`metadata.persona`, decision 0085), cost in the AI ledger as
  `chat_memory` / `whatsapp_memory` (counted in the assistant's monthly budget). The word rules below then keep only
  the conversation's capsule and summary (`wordRuleMemories: false`).
- **Writing** (`api/services/ai-memory/memory-writer.ts#writeConversationMemory`), after every chat turn and at the
  end of a voice call: a capsule and a running summary per conversation in `ai_conversation_summaries`; for other
  callers, up to five memories per turn, picked by word rules from the user's messages (preferences such as "بحب", commitments and limits
  such as "متنفذش غير لما أأكد" or a budget cap, interest in linking a card or bank messages, kept as a statement
  such as «سأل إزاي يربط رسايل البنك (SMS) بالتطبيق.», and an assistant plan the user agreed to) into `ai_memory_items`.
  A question or a request to the assistant is never kept (`isQuestionOrRequest`), and «بكره» is not a preference word
  (in Egyptian Arabic it is first «بكرة», tomorrow); `scripts/ops/purge-question-memories.ts` removed the ones kept
  before (dry run by default, `--apply` deletes them with their vectors). Memories are deduplicated by content (a voice call adds its own, some with a slot that keeps
  one current value per subject and an end date for declined offers and follow-ups, `api/services/ai-memory/slots.ts`;
  [after the call](voice-calls.md#after-the-call)); and, unless `ai_memory_embedding_enabled` is
  `false`, a vector of each memory in `ai_memory_embeddings`, written in the background with the model that made it.
  Vectors come from `api/lib/embedding-provider.ts`: the providers the admin assigned to "embedding" in the console, in
  their priority order, then Google's `gemini-embedding-2` with each Gemini key (`ai_embedding_model` may name another
  Google model); a provider out of quota or failing rests for a minute (a quarter of an hour for a refused key) and the
  next answers. The `memory-embedding-backfill` job (every 20 minutes, in `api/boot.ts`) gives up to 40 memories a run, of
  people whose yes to AI reading holds, the vector of the current model they lack, so changing the model fills in older memories without a burst, returning its run counts (`inserted`, `failed`, etc.) so `withScheduledJobLock` records failures accurately.
- **Sections and caps** (decision 0071; `api/services/ai-memory/sections.ts`, `api/services/ai-memory/caps.ts`, `api/services/ai-memory/episodes.ts`). Before, nothing
  bounded `ai_memory_items`: every call added a summary and up to six facts, the chat up to five items a turn, and the
  readers looked only at a recent window, so an old thing that mattered fell out of it unseen. Now every row has a
  `section` (a column; `sectionOf` files it by slot, then type): **profile** (a slot of the closed registry with no
  home in the app, one value each, 20), **thread** (plans, agreements and follow-ups, 10), **boundary** (preferences and
  declined offers, 10; a declined offer lasts 30 days), **episode** (call summaries: the newest 5 whole, older ones
  folded into one digest per Cairo month, 12 digests at most) and **note** ("افتكر إن…" with no slot, 20; one no call or
  search ever used leaves first, then the one used longest ago). The caps are `memory_cap_profile`, `memory_cap_threads`, `memory_cap_boundaries`,
  `memory_cap_notes`, `memory_episodes_detailed` and `memory_episode_digests_max` in the settings registry. `putMemory`
  (the voice call and its `memory remember`) and `writeConversationMemory` (the chat) both call `enforceMemoryCaps` in
  the transaction that wrote, so no writer can leave a section over its cap; the row just written is never the one pushed
  out, and what a full section loses becomes `expired` (deleted after `memory_inactive_retention_days`, 30). A folded
  episode is deleted at once with its vector: its words live in the digest. Two columns support this beyond `section`:
  `valid_until` (the end date as a column, beside `metadata.validUntil`) and `last_used_at` (set when a call's brief or a
  recall used it, without moving `updated_at`). `MemoryType` now lists `refusal` and `followup`, which the call always wrote.
- **The profile owns payday and income** (`api/services/ai-memory/profile-route.ts`). A statement in the `income.payday`
  or `income.monthly` slot is written to the profile through `applyOnboardingAnswer` and `saveSmartProfile` (the path of
  `profile.submitOnboardingAnswer`) and is not kept as a memory; a sentence with no single clear number is kept as said.
  When the profile already differs, the newer wins by time; a delayed older statement is dropped. `housing.rent` has no
  profile field, so it stays a profile-section memory until one exists (one line in `PROFILE_ROUTES`).
- **The nightly pass** (`api/services/ai-memory/consolidation.ts`, job `memory-consolidation`, ticking hourly and running in
  the Cairo hour `memory_consolidation_hour`, 3 by default; off with `memory_consolidation_enabled`). For users with
  something to do (an end date passed, a section over its cap, a payday or income memory still to move, a digest to
  rewrite, a change in the last day and a half), loaded in deterministic `(userType, userId)` cursor-ordered batches
  within a five-minute time budget while reporting remaining users (or a non-zero lower bound when stopped after a full
  batch) on early stop without re-querying during
  shutdown: it expires what is past its
  end (a finished follow-up closes), keeps the newest statement of a slot, merges repeats in a section (same words
  or nearly, same numbers), moves old payday and income memories to the profile (or flags one the profile disagrees with
  and cannot date as `metadata.profileConflict`, which the brief leaves out), enforces the caps, rewrites a joined
  digest with a text model (`api/services/ai-memory/digest-model.ts`: `voice_memory_model` through `askTextModel`, only while the person's yes to AI reading holds, the daily AI cost cap checked
  first, at most `memory_digest_max_calls` a run, recorded in the AI ledger as channel `memory_digest`, the answer held
  to a strict shape, nothing never-kept, and no number that was not in its input), and deletes inactive rows past
  retention with their vectors. Every step reads what is there and converges, so a rerun changes nothing; it logs counts only.
- **For the call and agent**: `buildCallMemoryBrief` (`api/services/ai-memory/call-brief.ts`) picks what opens a session
  within `memory_brief_chars` (1,600): open or due threads first, then boundaries, other threads, profile facts the
  profile snapshot does not already say, and the newest call's line (text-mode snapshots pass `touch: false` to avoid
  per-message DB writes). `recallMemory` asks one question of the same store through the retriever below (reusing the
  retrieved `section` without an extra DB round-trip, and racing voice embeddings against a 250 ms timeout).
- **Reading** (`retrieveMemoryContext`): cached for five minutes per user and query, and invalidated by a generation
  counter. It scores recent capsules, active memories (leaving out a declined offer or follow-up past its end) and
  executed actions by words, importance and recency, and adds
  vector similarity from the stored embeddings only when embeddings are on and no strong word match was found (short
  specific queries such as one or two domain words can satisfy a strong lexical match without an embedding call),
  against the vectors of the model that embedded the question only. Query embeddings are cached in Redis for two weeks;
  with no provider answering or on timeout (`embeddingTimeoutMs`), lexical results are returned cleanly.
- **Managing**: `chat.listMemories`, `chat.forgetMemory` and `chat.clearAllMemories`, behind the memory manager.
  Forgetting deletes the memory and its embedding; nothing the user can see is kept behind a status (rows the caps or
  the nightly pass retired are invisible to every reader and deleted after the retention days). Deletion shares the account-row transaction lock with memory writers. A live call whose summary is not
  written yet is suppressed durably when a memory is forgotten, and its temporary words are deleted. The whole unfinished summary is omitted; finalization and delayed writers cannot reactivate it. Forgetting also clears conversation capsules and advances their processed-message watermark, so old chat messages cannot recreate the deleted memory. New messages may create new memories
  (`api/services/voice/post-call.ts#forgetInPendingCalls`) (migration
  `db/migrations/0024_purge_forgotten_memories.sql` removed the ones earlier versions kept as `forgotten`). The manager is
  `src/components/ai/AIMemoryManager.tsx`. `chat.listMemories` also says whether a memory came from a live call
  (`fromCall`, from its metadata, which does not leave the server otherwise) and leaves out what has passed its end; the
  manager labels a call's summary, a plan, an agreement, a declined offer and a follow-up. The [voice call](voice-calls.md) opens the same manager from its end screen.
  `chat.clearConversation` deletes a conversation's messages and summary; the memories taken from it stay until they
  are deleted.

## The finance semantic layer
- **The month picture** (`api/services/finance-semantic-layer/money-picture.ts`): `getMoneyPicture` reads the salary
  cycle (the app's "this month", named by its dates, «من 6 ديسمبر (يوم القبض)…»), its category breakdown, the previous
  cycle, wallets, active goals, commitments due and the first recorded day; `buildMoneyPicture` (pure) splits spending
  into fixed (subscriptions, bills, instalments, home, education, fees: paid once a month) and variable, and works out
  the variable pace a day and per category (a purchase far above the person's usual one, whose size does not keep
  coming back in its category, food and transport aside, `oneOffPurchases`, is counted once and left out of the pace;
  a phone and a watch in one month are two of them), the projection to payday (spent + variable pace × days left + what is due
  before payday; in the first seven days it is marked `early` and the answers say it is too early to judge), what is left on payday, what can still be spent a day, what a month leaves (`monthlyCapacity`: the average of
  the last three whole recorded months; without one, this month's own projection once ten days have passed; before
  that it is unknown, and said so), the months what remains of a goal (its target less what was put aside) takes at it, cash wallets below zero (a credit card's balance is not one), a subscription recorded more than
  once with the same amount and on which days (possibly one payment recorded twice, never called a double charge), and whether recording began inside the previous cycle. `addMoneyPictureFacts` writes it as facts
  (read figures `snapshot`, worked-out ones `computed` and record-backed, so the guard says them rounded) and lines.
  The chat and WhatsApp open with it (`loadCallSnapshot` in text mode, in place of the average of all spending a day),
  `money_query` `metric: "picture"` shows it as the card «وضعك الشهر ده», `analyze` hands it to the analyst, and
  `getGoalProgress` and `getGoalFeasibility` read the same figure through `getMonthlyCapacity` (a business's from its
  own whole months): a deficit stays negative and is rated `challenging`, an unknown one is rated `unknown`. Before
  it the analyst projected a cycle's bills over every remaining day (21,874 for a 13,000 cycle) and read November for
  «الشهر ده». The month's income (`monthIncome`) is what was recorded once the salary is in (`salaryRecorded`: filed as
  salary, or incomes that together come near its size); until then the profile's salary stands when it is the larger, and the answer
  says which was used.
- Periods (`api/services/finance-semantic-layer/period-resolver.ts#resolveFinancePeriod`): today, yesterday, this
  week, this month or salary cycle (from the salary day in the profile), last month, or custom dates. They are Cairo
  business days (`api/lib/app-time.ts`, golden rule 6) whatever timezone the server runs in: the calendar arithmetic
  happens on business days and only the boundaries become instants, and a custom "YYYY-MM-DD" is read as that
  business day. Chart buckets (`api/services/finance-semantic-layer/row-aggregators.ts`) and the dates of
  transactions in facts (`api/services/finance-semantic-layer/resolvers.ts`) use the same business day.
- Categories are matched through `api/services/finance-semantic-layer/category-matcher.ts`. Breakdowns, charts and
  transaction facts prefer the stored category and subcategory purpose. A question naming a specific purpose can
  use its taxonomy id or name. Broad queries such as "أكل" or "الدخل" can still use the legacy category registry
  (`financeCategoryIds`). Rows with no known purpose retain their legacy filing, including the existing fallback
  for uncategorized rows. They do not gain a specific purpose from their descriptions.
- Spending is an expense row, as on Home (`isSpendingRow` in `api/services/finance-semantic-layer/row-aggregators.ts`):
  breakdowns, charts, comparison drivers and the business cash flow leave transfers (a gam3eya payment, a loan, an
  ATM withdrawal) and investments out.
- A period's totals (`getFinanceSummary`) are one SQL aggregate over `expenses`, so they hold for any number of
  entries. Breakdowns, lookups and category totals read the period's entries instead: only the columns they use, and
  the newest 10,000 at most (`ROW_LIMIT` in `api/services/finance-semantic-layer/resolvers.ts`). Both cover the
  personal ledger only, as Home does: an expense with a `business_id` belongs to that business. A context that names
  a business (`FinanceContext#businessId`, set by a caller that checked the business is the user's and their plan has
  businesses) reads that business's rows instead, still filtered by the user, and its cached answers carry the
  business in their key, so personal and business results never share an entry.
- Wallet balances (`getWalletSummary`) are each card's balance now, the last known one moved by the transactions
  after it (`walletBalancesNow`, the same number the app shows, decision 0067), and carry the day that known balance
  was entered and by what (`observedDay`, `source`), null for balances saved before that was kept. A credit card's
  fact says what its balance means (`creditMeaning`): `owed=` for a card that keeps its position (decision 0069),
  `available_credit=` for an older one; it never enters the total.
- Every filter applies to the whole period before a list is cut: `getFinanceTransactions` filters by type, category,
  an amount (within half a pound, a refund by its size) and a text (its description, words, shop and category, or
  the same catalog service named another way: "ChatGPT" finds «شات جي بي تي», decision 0074) before `limit`, and says `partial` when the period held more than `ROW_LIMIT` entries. `getTextSpendingTotal` sums
  the spending whose text holds a shop's name over every entry of the period, with the places it matched; when the
  words match nothing, the closest word of the user's own records (one letter apart, two for longer words, never a
  tie) is counted and named in `matchedAs` (`closestRecordWord`).
  `getPersonTotal` gives a contact's spending and income apart (`totalExpense`, `totalIncome`); `listPersonNames` lists
  the names it can match (the user's contacts that are not silenced, at most twenty).
- Results are cached per user (`api/services/finance-semantic-layer/cache.ts#withFinanceCache`): a minute for today,
  ten minutes for yesterday, five minutes for any other period that still holds today, an hour for a closed one
  (`financeCacheTtl`), a minute for wallet balances and five minutes for goals and the
  profile snapshot. After writing, the expense, receipt and bank-message routers, the budget, goal and business
  routers and the action runtime bump the user's generation (`invalidateFinanceUserCache`, also exported as
  `bumpFinanceCacheGen`), which drops these results and the expense caches. The keys also carry a schema version
  (`CACHE_SCHEMA_VERSION` in `api/services/finance-semantic-layer/cache.ts`, with the category taxonomy's version),
  raised whenever a result's shape or meaning changes, so a deploy never serves an older kind of result. A key part
  that is not plain ASCII (an Arabic category or shop name) keeps a readable stub and a hash of its exact value
  (`api/services/finance-semantic-layer/cache.ts#sanitizePart`), so two names of the same length never share a key.
- The same layer serves the voice call's tools and prefetch, and the monthly report, month comparison and yearly
  summary of [insights](insights.md), including its WhatsApp monthly report job.

## Where to change what
| To change | Edit | Check with |
| --- | --- | --- |
| A suggested question: its words, when it fits, its answer, the ways of asking it | `api/services/agent/starters/catalog.ts`, `api/services/agent/starters/answers/`, `api/services/agent/starters/ways.ts` | `api/services/agent/starters/` tests |
| The agent's words, scope and rules (chat, WhatsApp) | `api/services/agent/instructions.ts` | `api/services/agent/turn.test.ts` |
| Which models answer, streaming and caching | the console's `chat` routes; `api/services/agent/model.ts` (`AGENT_DEFAULT_GEMINI_MODEL`, `gemini-3.5-flash-lite`, decision 0081) | `api/services/agent/model.test.ts`, `api/qa/agent-eval/conversations.ts` (whole conversations, `npm run qa:agent-conversations`), `api/qa/agent-eval/run.ts` |
| What the chat remembers | `api/services/agent/chat-memory.ts` | `api/services/agent/chat-memory.test.ts` |
| How figures are checked and written, and the one repair of a held sentence | `api/services/agent/guard.ts`, `repairNote` in `api/services/agent/turn.ts` | `api/services/agent/guard.test.ts`, `api/services/agent/turn.test.ts`, `api/qa/agent-eval/golden-integrity.test.ts` |
| Correcting or deleting what the chat saved | `api/services/agent/amend-receipt.ts`; the repeat check in `api/services/voice/brain/tools/record.ts` | `api/services/agent/amend-receipt.test.ts`, `api/services/voice/brain/tools/record.test.ts` |
| The chat's limits, budget, lock and replay | `api/services/agent/channels/chat.ts`; settings `agent_max_steps`, `agent_history_turns`, `agent_undo_minutes`, `agent_monthly_budget_egp_<plan>`, `understanding_auto_save` | `api/services/agent/turn.test.ts`, `tests/security/agent-whatsapp-security.test.ts` |
| How a fact is computed from the ledger | `api/services/finance-semantic-layer/resolvers.ts` and its helpers | `api/services/finance-semantic-layer/` tests |
| The month picture (fixed and variable, the projection, alerts) | `api/services/finance-semantic-layer/money-picture.ts` | `api/services/finance-semantic-layer/money-picture.test.ts` |
| What is remembered and how it is found | `api/services/ai-memory/memory-writer.ts`, `api/services/ai-memory/memory-retriever.ts` | `api/services/ai-memory/` tests |
| How-to answers: one topic per thing the phone app does, written from its screens (every tab, every «المزيد» and settings entry, bank messages on Android and iPhone, budgets, commitments, people and debts, the work account, the plan, export, security, privacy, WhatsApp linking). Each topic lists the screens its steps name, with their string keys and routes, and the test fails when the app renames a screen, drops a route or gains a menu entry with no topic | `api/services/site-guide/knowledge-base.ts` | `api/services/site-guide/knowledge-base.test.ts`, `api/services/site-guide/retriever.test.ts` |
| What an action does, and what undo can reverse | `api/services/action-runtime/extended-actions.ts`, `api/services/action-runtime/goal-create.ts` | `api/services/action-runtime/` tests |
| The chat screen | `mobile/app/lib/src/features/ai/` (Flutter) and `src/components/ai/AIChatbot.tsx` (parked web) | `mobile/app/test/agent_blocks_test.dart`, `tests/ai-chatbot-resilience.test.ts` |

`npm run qa:ai-center` runs `api/qa/ai-center-qa-runner.ts` against a seeded account (`npm run qa:seed`) and a real
database.

## Rules for changes here
1. Money numbers come from resolved facts. A model may write `{{fN}}` refs, never fabricate unbacked figures; keep `NumberGuard`.
2. Clear recordings auto-save with a receipt and undo window; other mutations are always drafts first and execute only after explicit tap (`chat.draftAction`) or clear typed yes after read-back through `DraftBook`.
3. Every turn checks plan enablement, kill switches, daily limits and monthly EGP budget (`assertAgentOn`, `assertModelAllowed`) before calling a model.
4. Everything reads and writes by `userId` and `userType`, including memory, contacts, drafts and pending actions.
5. A write to the ledger from here must bump the finance cache generation.
6. Never log a message, a memory or a draft (golden rule 10). Always log structured events and IDs through `api/lib/log.ts`.

## Tests
The agent & golden sets: `api/services/agent/turn.test.ts`, `api/services/agent/model.test.ts`,
`api/services/agent/guard.test.ts`, `api/services/agent/amend-receipt.test.ts`, `api/services/agent/starters/`,
`api/services/agent/explore-entries.test.ts`, `api/services/agent/alerts.test.ts`, `api/qa/agent-eval/golden-integrity.test.ts` (220 chat + 65 WhatsApp golden cases),
`tests/security/agent-whatsapp-security.test.ts`, `api/chat-router.phase6.test.ts` (memory controls & privacy),
`api/services/ai-memory/`, `api/services/finance-semantic-layer/`, `api/services/action-runtime/`,
`api/services/site-guide/`, and `tests/ai-chatbot-resilience.test.ts`. With MySQL (`npm run test:db`):
`tests/whatsapp-agent.test.ts`, `tests/chat-turns.test.ts`, `tests/assistant-limits.test.ts` and `tests/action-undo.test.ts`. Load test: `scripts/load/agent-whatsapp-load.ts`.

## Known issues
Checked against the code; each one names where it lives.
1. **Debt.** The Qdrant, quantized on-disk and in-memory vector stores exported by `api/services/ai-memory/index.ts` are
   used only by tests. Embedding calls reach the AI cost ledger (`channel: "embedding"`) with an estimated input of one
   token per three characters, because the providers report no count here; the backfill job's calls carry the same estimate.
2. **Gap.** A breakdown, lookup or category total over a period with more than 10,000 entries reads only the newest
   10,000 (`ROW_LIMIT` in `api/services/finance-semantic-layer/resolvers.ts`). Breakdowns and category totals mark
   it (`partial`, a `partial_read` fact for the chat), and the call and the chat say so; lookups and the other readers
   of those rows do not. Only the period's totals are exact at any size.
3. **Gap.** Memory sections (decision 0071): the call's `memory` tool (`api/services/voice/brain/tools/memory.ts`) searches
   through `recallMemory` and lists the newest active memories that have not passed their end, but nothing in the app yet closes a thread when
   the thing it waits for happens (a thread closes by its end date, by a call that settles it, or by the nightly pass).
   A chat capsule (`ai_conversation_summaries`) is one row per conversation and is not capped. `housing.rent` has no
   profile field, so it is kept as a memory.

## Related systems
- [Live voice assistant](voice-calls.md): uses the finance layer, memory and action runtime from a call.
- [Reports, insights and the smart profile](insights.md): the monthly analysis tab and the profile the kernel reads.
- [Money](money.md): the ledger, goals, budgets and wallets the facts and actions touch.
- [Recording spending](expense-capture.md): classification traces the kernel explains, and the typed entry flow.
- [AI providers and usage limits](ai-platform.md): the cost policy and cost metrics.
- [Server platform and data](platform.md): Redis, the settings cache and the storage classes of the chat tables.

### Atomic memory updates
`api/services/ai-memory/slot-store.ts` locks the identity row for the user id/type during writes, deletion and account purge. A slotted fact carries an exact observation timestamp; older delayed facts do not replace newer ones, and replacement/insertion roll back together. Conversation memory processes stored message ids after a durable watermark in the conversation metadata, skips deleted conversations, and checks active memory again after asynchronous embedding work. `tests/voice-memory-slots.test.ts` exercises concurrency, rollback, deletion and delayed writes on migrated MySQL, and `tests/memory-sections.test.ts` the sections, caps, profile routing, nightly pass, digests, purge and the brief.

Embeddings of a memory or a question are recorded in the AI ledger (channel `embedding`) with an input estimated from the
text's length (the provider reports no count here), so their cost shows next to the rest.


Confirmed expense-create and recategorize actions now use the shared ledger writer. Create carries an action-scoped idempotency key and preserves place/date. Recategorization and undo apply rollup deltas, keep later unrelated fields, and restore financial nature from the prior snapshot. Finance transaction filters and facts use economic buckets, excluding internal movement from ordinary spending queries.


Wallet facts now identify credit availability separately and exclude known credit from the reported cash total.
Cache keys distinguish financial cutover mode; changing wallet policy invalidates the owner's finance facts. The
ledger lookup/list layer annotates a captured principal/fee display bundle without nesting or changing the existing
flat row shape. Loan standing and cashflow matching use validated economic nature rather than category wording.

A recording reply that asks for a fresh statement replaces its original text when the user answers. When there is
no financial event to finish, chat shows the reader's explanation without creating a pending recording question.
A completed narration can include a missing-price aside. A short named amount answers the pending item only
when its subject matches the question.
