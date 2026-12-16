# AI Center

The chat assistant answers finance questions from the user's ledger, helps record completed transactions, remembers
what the user said across conversations and answers how-to questions from a built-in guide. The kernel plans questions
without a model and checks the numbers in its optional model-written answers against ledger facts. Recording uses the
same sentence reader as the entry form when the understanding engine is enabled. Actions such as goals, budgets,
wallet changes and unsettled recordings wait for confirmation.

- Facts generated from the code, with diagrams: [docs/atlas/systems/ai-center.md](../atlas/systems/ai-center.md)
- The same story for readers who do not read code: [docs/ar/systems/ai-center.md](../ar/systems/ai-center.md)
- Folder rules while editing: `api/AGENTS.md`, `src/AGENTS.md`

## The pieces
| Piece | Where | What it does |
| --- | --- | --- |
| Page | `src/pages/AICenter.tsx#AICenter` | Two tabs kept mounted once opened: chat and the monthly analysis of [insights](insights.md) (`ai_tab` in the address). The [live voice call](voice-calls.md) is the Flutter app's; the parked website's call was removed with v3 |
| Chat screen | `src/components/ai/AIChatbot.tsx#AIChatbot` | Conversations, quick prompts, answers with artifacts (cards, tables, charts, quick replies), confirm and cancel buttons, the memory manager |
| Chat API | `api/chat-router.ts` (`chat.sendMessage` and the conversation, action and memory procedures) | Limits, conversation storage, the kernel call, action drafts, memory writes, cost records |
| Agent | `api/services/agent/` | The assistant of decision 0077: the call's tools in a streamed model loop, the number guard, cards and receipts, the chat channel's limits and budget; answers when `chat_engine` is `agent` |
| Kernel | `api/services/ai-kernel/` | Intent routing, the turn plan, data needs, deterministic answers, the optional model call and its guards |
| Finance semantic layer | `api/services/finance-semantic-layer/` | Exact facts from the ledger, with period resolution and a per-user cache |
| AI memory | `api/services/ai-memory/` | Conversation capsules, extracted memories, optional embeddings, retrieval |
| Site guide | `api/services/site-guide/` | How-to answers from a fixed knowledge base |
| Action runtime | `api/services/action-runtime/` | Pending actions, confirmation, execution, undo, audit |

## The agent (when `chat_engine` is `agent`, decision 0077)
- **Entry.** `chat.sendMessage` and `POST /api/chat/stream` (`api/services/agent/channels/chat-stream.ts#streamChatTurn`,
  server-sent events `status`, `delta`, `block`, `done`, `error`, signed in like tRPC and limited like `aiProcedure`)
  both run `api/services/agent/channels/chat.ts#runChatTurn`.
- **Before any cost** (`assertAgentAllowed`): the plan's `chatbot_enabled_<plan>`, the chat's stop (`ai_off_chat`), the
  daily messages (`chatbot_daily_limit_<plan>`), the month's AI spend of the chat and WhatsApp channels from the AI
  ledger against `agent_monthly_budget_egp_<plan>`, and `assertAiBudget`. A retried `clientTurnId` returns the stored
  answer (Redis, a day); one turn runs at a time per user (`stateClaim` lock, waited for up to 20 seconds).
- **The turn** (`api/services/agent/turn.ts#runAgentTurn`): the user's facts from the call's snapshot
  (`loadCallSnapshot`, refs), the last `agent_history_turns` turns, then at most `agent_max_steps` model steps
  (`api/services/agent/model.ts#agentModelStep`: the admin's `chat` routes, the older chatbot key, Gemini; streamed;
  prompt caching on every provider, cached tokens priced) over `AGENT_TOOLS` (the call's tools, the guide by topic).
  Each step is written to the AI ledger with the channel and the conversation.
- **Figures** (`api/services/agent/guard.ts#NumberGuard`): the model writes `{{f12}}` and the guard writes the figure
  with its unit; a sentence with a number it typed is held to its end and dropped unless the ledger, the user's words,
  a date or a small count backs it.
- **Writes.** A clear recording (`auto_save` from the reader) is saved at once and shown as a receipt whose undo
  (`chat.undoReceipt`) works for `agent_undo_minutes`; other changes are drafts confirmed by a tap
  (`chat.draftAction`) or a typed yes after the read-back, through the call's gate and the app's procedures.
- **A recording alone ends the turn** without another model step: the receipt sentence is written from the receipts.
- **WhatsApp** runs the same turn from `api/services/agent/channels/whatsapp.ts` (decision 0078, on the
  [notifications](notifications.md#the-assistant-on-whatsapp-decision-0078) page); it reaches receipts and speech through
  the app's procedures as the user (`agentCaller`, registered with the app calls in `api/boot.ts`).
- **The console.** «الباقات والحدود» › «المساعد والواتساب» (`admin/src/pages/plans/AgentChat.tsx`) switches
  `chat_engine`, sets the limits per plan, the loop, WhatsApp's acknowledgement and pace and the reports, and shows
  what the assistant cost from `adminAgent.stats` (`api/admin-agent-router.ts`): model cost per channel from the AI
  ledger with the cached share, WhatsApp messages sent per purpose with what Meta billed (priced at
  `whatsapp_rate_usd_<category>`, Egypt's rate card when empty), messages received by kind and outcome, links and
  report consents. Counts and money only.
- **Stored.** The assistant message keeps `toolResults.agent` (`contracts/agent-blocks.ts`, versioned blocks), updated
  when a draft is confirmed/cancelled or a receipt is undone; the conversation keeps `metadata.agentState` (ledger,
  drafts, open question, route) and a rolling `metadata.agentSummary` refreshed on long threads for the next turn;
  memory is written as before. `chat.getConversation` returns the latest messages, oldest first, with `agent` and the
  channel.

## One message, step by step

### 1. Limits and the conversation
`chat.sendMessage` refuses when an admin stopped the chat (`ai_off_chat`, `api/lib/feature-switches.ts`) and reads its configuration from system settings (`loadChatConfig`). The chat must be enabled for the
plan (`chatbot_enabled_<plan>`), and the user's messages today must be under `chatbot_daily_limit_<plan>` (0 = no limit), counted per
Cairo business day. The model is asked in this order (`chatModels`): the models the admin assigned to "chat" in the
console for the user's plan, in the console's order (a Claude connector through Anthropic's SDK,
`callChatModel` in `api/services/ai-kernel/index.ts`; the others through the OpenAI shape), then the older chatbot settings when they hold a key (`chatbot_api_key`, else
`fireworks_api_key`, with `chatbot_base_url` and `chatbot_model`, Fireworks and a DeepSeek model by default), then
Google's Gemini (the plan's default through Google's OpenAI-compatible endpoint); when one fails, the kernel asks the
next (`AIKernelActiveConfig.fallbacks`). The length of a model reply is capped by the
chat cost policy of [AI providers and usage limits](ai-platform.md), and the answer's model call is written to the
[AI cost ledger](ai-platform.md#how-a-call-is-recorded) at that model's price. The procedure then creates a conversation, or
checks that the given one belongs to the user (`requireOwnedConversation`), loads its latest messages
(`chatbot_max_history`) and stores the user's message.

When `ai_kernel_enabled` is `false`, steps 2 to 5 are skipped and every message gets a fixed reply saying the
assistant is paused.

### Recording a transaction in chat

`chat.sendMessage` separates clear past-tense narration from questions (`isOwnRecordedNarration`; a commitment said
to be paid the passive way, «اشتراك شاهد اتدفع», also counts for the one-tap pay button, `isPaidCommitmentNarration`),
quotes, plans and negations. It passes the recording clause to `readSentence`, with the recording plan's limits and
token budget. A clean narration on a client that supplies a turn ID can save automatically when the automatic-save
setting permits it. An explicit recording command, a review decision or a client without a turn ID gets a preview and
must confirm it. The confirmation uses the server's stored reading. It does not run the classifier again.

A narration with several clearly separated items can save the complete items and ask about an item missing an
amount. Chat keeps those questions in the conversation and only routes matching replies back to recording. A ledger
question asked while a recording question is open still goes through the read-only kernel. A turn with a clearly
separated completed narration and ledger question reports what was recorded or needs review, then answers the
question after the ledger transaction and cache invalidation. Ambiguous wording can require the user to state the
recording separately.

The ledger changes, chat messages, pending questions and undo record commit together. The client turn ID scopes
retries to the owner, so a lost response or a concurrent retransmission replays the same recording result. Confirming
the same preview twice also replays its result. Automatic saves offer the existing phrase-protected undo action.

### 2. A confirmation typed as text
When the message is a short confirmation or cancellation with no numbers ("موافق", "تمام نفذ", "الغي", "لا") and the
conversation has a pending action, `resolveTextActionReply` confirms or cancels the newest one through the action
runtime and answers without a model. A high-risk action is confirmed only by its phrase («أوقف الهدف», «تراجع عن
العملية»); a plain «تمام» gets an answer naming the phrase, and nothing runs.

### 3. The kernel plans the turn
`api/services/ai-kernel/index.ts#runAIKernelActive` loads the user's contacts, then
`api/services/ai-kernel/agent-planner.ts#planAgentTurn`:
- routes the intent with keyword rules (`api/services/ai-kernel/intent-router.ts#routeIntent`): a finance query or
  analysis, goal planning, an action, advice, a how-to question, a memory question, a report, a chart, an expense to
  record, small talk or unknown;
- matches a named person against the contacts;
- asks a clarifying question, with quick replies, when a required detail is missing: the intent is unknown, an
  expense or a goal has no amount, or the person is not a contact;
- chooses the mode: deterministic, or synthesis for advice, goal planning and "why" or "plan" questions, which
  allows one model call;
- compiles the data needs (`api/services/ai-kernel/data-need-compiler.ts#compileDataNeeds`), for example a summary
  for today, a category total, a period comparison with its drivers, transactions as evidence, a goal feasibility,
  a memory search or a guide search.

The capabilities the planner recognises, with their required details and action policies, are listed in
`api/services/ai-kernel/capability-registry.ts#CAPABILITIES`.

### 4. Facts
`resolveShadowFacts` resolves the data needs in parallel, and a failing source only adds an error:
- finance needs through `api/services/finance-semantic-layer/resolvers.ts#resolveKernelDataNeeds`: summaries, period
  comparisons and their drivers, category and person totals, breakdowns, transactions, a transaction lookup, the
  saved classification trace of an expense, category inclusion, business cash flow, goal progress and feasibility,
  the profile snapshot, wallet balances and chart data;
- memory needs through `api/services/ai-memory/memory-retriever.ts#retrieveMemoryContext`;
- guide needs through `api/services/site-guide/retriever.ts#searchSiteGuide`.

### 5. The answer
- Draft actions come from the facts (`proposedActionsFromFacts`): a new goal for goal planning, or recategorizing
  the expense a lookup found.
- `buildDeterministicContent` writes the Arabic answer from the facts for most questions: balances, totals,
  comparisons, breakdowns, goal progress, remembered points, guide steps, charts, and the confirmation text of a
  draft.
- The model is called only when the plan allows one call, a key exists and `shouldUseLLM` agrees: the question is an
  analysis, advice, goal plan, action, report or chart without a deterministic answer, or it asks why or for a plan.
  Explaining a saved classification never uses the model. `api/lib/deepseek-client.ts#callChatCompletionAPI` sends a
  short system prompt with a recipe for the answer's shape and the compacted facts, with no tools.
- Guards on a model reply: a number that does not appear in the facts replaces the reply with a safe message listing
  the confirmed numbers (`safeContentAfterUnsupportedNumbers`); advice that reads as the model's own reasoning or is
  cut off is replaced by an answer built from the facts.
- The response carries the facts, artifacts, draft actions and a debug trace (plan, cache hits, embedding status,
  numeric accuracy, hallucination risk), and `logAITrace` records the turn.

### 6. After the kernel
- A clarifying question is saved as a clarification state under one key of the conversation's metadata
  (`JSON_SET`, the rest of the metadata stays). `requireOwnedConversation` reads the metadata with the id, so the next
  message is taken as the answer while the state is open: a cancelling word («الغاء», «خلاص»...) ends it with a local
  reply, anything else goes through `processClarificationReply` (`api/services/ai-kernel/clarification-machine.ts`).
- A draft is stored as a pending action: the kernel's proposal, or one parsed from the message by
  `api/services/action-runtime/index.ts#maybeCreateActionDraftFromMessage`. The reply is reworded to say that nothing
  has run yet, or why the draft failed (for example the Free plan's goal limit).
- The assistant's message is stored with its structured response, the conversation is written to AI memory (awaited
  when it holds something worth remembering), the provider tokens are added to the user's usage, and a cost metric
  records model calls, embedding calls, tools and numeric accuracy.
- When the kernel throws, the reply says something went wrong and to try again (model `ai-kernel-failed`); the fixed
  "paused" message (model `ai-kernel-disabled`) is kept for an assistant an operator turned off.

## Actions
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

`action.undo` looks at the most recent executed actions (newest first, the id breaking a tie in the same second) and
reverses the newest one that can be undone: creating, changing or stopping a goal, recording an expense, recategorizing
an expense, creating a budget, creating or changing a wallet, or a profile change. The undone action is marked `undone`
in `ai_action_memory`, so the next undo reaches the one before it. Undoing an AI-recorded expense removes it with its
rollup delta in one transaction and frees any due date it paid ([commitments](money.md#commitments-and-plans)). A wallet balance
an action sets is stamped as the assistant's, with its time.

An AI-recorded expense is inserted in a transaction with its details and daily rollup delta, then the finance caches are cleared.

## Memory
- **Writing** (`api/services/ai-memory/memory-writer.ts#writeConversationMemory`), after every chat turn and at the
  end of a voice call: a capsule and a running summary per conversation in `ai_conversation_summaries`; up to five
  memories per turn, picked by word rules from the user's messages (preferences such as "بحب", commitments and limits
  such as "متنفذش غير لما أأكد" or a budget cap, interest in linking a card or bank messages, and an assistant plan the
  user agreed to) into `ai_memory_items`, deduplicated by content (a voice call adds its own, some with a slot that keeps
  one current value per subject and an end date for declined offers and follow-ups, `api/services/ai-memory/slots.ts`;
  [after the call](voice-calls.md#after-the-call)); and, unless `ai_memory_embedding_enabled` is
  `false`, a vector of each memory in `ai_memory_embeddings`, written in the background with the model that made it.
  Vectors come from `api/lib/embedding-provider.ts`: the providers the admin assigned to "embedding" in the console, in
  their priority order, then Google's `gemini-embedding-2` with each Gemini key (`ai_embedding_model` may name another
  Google model); a provider out of quota or failing rests for a minute (a quarter of an hour for a refused key) and the
  next answers. The `memory-embedding-backfill` job (every 20 minutes, in `api/boot.ts`) gives up to 40 memories a run
  the vector of the current model they lack, so changing the model fills in older memories without a burst.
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
  rewrite, a change in the last day and a half), at most `memory_consolidation_max_users`: it expires what is past its
  end (a finished follow-up closes), keeps the newest statement of a slot, merges repeats in a section (same words
  or nearly, same numbers), moves old payday and income memories to the profile (or flags one the profile disagrees with
  and cannot date as `metadata.profileConflict`, which the brief leaves out), enforces the caps, rewrites a joined
  digest with a text model (`api/services/ai-memory/digest-model.ts`: `voice_memory_model` through `askTextModel`, the daily AI cost cap checked
  first, at most `memory_digest_max_calls` a run, recorded in the AI ledger as channel `memory_digest`, the answer held
  to a strict shape, nothing never-kept, and no number that was not in its input), and deletes inactive rows past
  retention with their vectors. Every step reads what is there and converges, so a rerun changes nothing; it logs counts only.
- **For the call**: `buildCallMemoryBrief` (`api/services/ai-memory/call-brief.ts`) picks what the call opens with within `memory_brief_chars` (1,600):
  open or due threads first, then boundaries, other threads, profile facts the profile snapshot does not already say,
  and the newest call's line. `recallMemory` asks one question of the same store through the retriever below. Both mark
  what they returned as used.
- **Reading** (`retrieveMemoryContext`): cached for five minutes per user and query, and invalidated by a generation
  counter. It scores recent capsules, active memories (leaving out a declined offer or follow-up past its end) and
  executed actions by words, importance and recency, and adds
  vector similarity from the stored embeddings only when embeddings are on and no strong word match was found, against
  the vectors of the model that embedded the question only. Query embeddings are cached in Redis for two weeks; with no
  provider answering, a local stand-in vector says so in the trace (`embedding:fallback:…`) and matches nothing stored.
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
| The agent's words, scope and rules (chat, WhatsApp) | `api/services/agent/instructions.ts` | `api/services/agent/turn.test.ts` |
| Which models answer, streaming and caching | the console's `chat` routes; `api/services/agent/model.ts` | `api/services/agent/model.test.ts` |
| How figures are checked and written | `api/services/agent/guard.ts` | `api/services/agent/guard.test.ts` |
| The chat's limits, budget, lock and replay | `api/services/agent/channels/chat.ts`; settings `chat_engine`, `agent_max_steps`, `agent_history_turns`, `agent_undo_minutes`, `agent_monthly_budget_egp_<plan>` | `api/services/agent/turn.test.ts` |
| Which questions map to which intent | `api/services/ai-kernel/intent-router.ts` | `api/services/ai-kernel/intent-router.test.ts` |
| When to ask a question, and when a model may be called | `api/services/ai-kernel/agent-planner.ts`, `api/services/ai-kernel/capability-registry.ts`, `shouldUseLLM` in `api/services/ai-kernel/index.ts` | `api/services/ai-kernel/agent-planner.test.ts`, `api/services/ai-kernel/agent-golden-contract.test.ts` |
| Which facts an intent needs | `api/services/ai-kernel/data-need-compiler.ts` | `api/services/ai-kernel/phase2-resolution.test.ts` |
| How a fact is computed from the ledger | `api/services/finance-semantic-layer/resolvers.ts` and its helpers | `api/services/finance-semantic-layer/` tests |
| The wording of answers without a model | `buildDeterministicContent` in `api/services/ai-kernel/index.ts` | `api/services/ai-kernel/index.test.ts` |
| Which typed words confirm or cancel a draft | `actionReplyKind` in `api/chat-router.ts` | the chat router tests |
| The model, its key, limits and plans | the `chatbot_*` and `ai_kernel_enabled` system settings; the reply cap in [AI providers and usage limits](ai-platform.md) | |
| What is remembered and how it is found | `api/services/ai-memory/memory-writer.ts`, `api/services/ai-memory/memory-retriever.ts` | `api/services/ai-memory/` tests |
| How-to answers: one topic per thing the phone app does, written from its screens (every tab, every «المزيد» and settings entry, bank messages on Android and iPhone, budgets, commitments, people and debts, the work account, the plan, export, security, privacy). Each topic lists the screens its steps name, with their string keys and routes, and the test fails when the app renames a screen, drops a route or gains a menu entry with no topic | `api/services/site-guide/knowledge-base.ts` | `api/services/site-guide/knowledge-base.test.ts`, `api/services/site-guide/retriever.test.ts` |
| What an action does, and what undo can reverse | `api/services/action-runtime/extended-actions.ts`, `api/services/action-runtime/goal-create.ts` | `api/services/action-runtime/` tests |
| The chat screen | `src/components/ai/AIChatbot.tsx` | `tests/ai-chatbot-resilience.test.ts` |

`npm run qa:ai-center` runs `api/qa/ai-center-qa-runner.ts` against a seeded account (`npm run qa:seed`) and a real
database.

## Rules for changes here
1. Money numbers come from resolved facts. A model may word them, never produce them; keep the numeric guard.
2. An action is always a draft first and runs only through `confirmAction`; one that cannot be taken back gets a
   phrase in `api/services/action-runtime/confirmation-phrases.ts` and runs only when it is typed. Choosing an
   action's risk is part of adding it.
3. One model call per turn at most, and only when the plan says synthesis; deterministic answers cost nothing.
4. Everything reads and writes by `userId` and `userType`, including memory, contacts and pending actions.
5. A write to the ledger from here must bump the finance cache generation.
6. Never log a message, a memory or a draft (golden rule 10). A failed kernel call, draft, confirmation or memory
   write is logged as the error itself through `api/lib/log.ts`, never as `error.message` text: a failed write's
   message holds the user's words as the query's values, and only the error object can be written without them.

## Tests
The agent: `api/services/agent/turn.test.ts`, `api/services/agent/model.test.ts`, `api/services/agent/guard.test.ts`.
`api/chat-router.phase0.test.ts` through `api/chat-router.phase9.test.ts`; the kernel tests in
`api/services/ai-kernel/` (`agent-contract`, `agent-golden-contract`, `agent-planner`, `index`, `intent-router`,
`phase2-resolution`, `phase3-memory`, `phase6-site-chart`); the tests in `api/services/ai-memory/`,
`api/services/finance-semantic-layer/`, `api/services/action-runtime/` and `api/services/site-guide/`;
`api/services/ai-center.creative-smoke.test.ts` and `tests/ai-chatbot-resilience.test.ts`. With MySQL (`npm run test:db`):
`tests/chat-clarification.test.ts` (a reply reaches the stored clarification) and `tests/action-undo.test.ts` (undo of
an expense and a budget an action created, newest first, each once).

## Known issues
Checked against the code; each one names where it lives.
1. **Gap.** No AI budget is checked before the model call (`api/AGENTS.md`, rule 5): only the daily message count limits the
   chat. The model id skips `mapModelName` (golden rule 9), and the retry time in the daily-limit error is counted to
   the server's midnight. The reply cap is the console's `chatbot_max_tokens_<plan>` (`replyCap` of
   `api/services/ai-cost-policy.ts#resolveAICostPolicy`), held under the chat's hard ceiling (`replyCeiling`, 1,200).
2. **Debt.** The Qdrant, quantized on-disk and in-memory vector stores exported by `api/services/ai-memory/index.ts` are
   used only by tests. Embedding calls reach the AI cost ledger (`channel: "embedding"`) with an estimated input of one
   token per three characters, because the providers report no count here; the backfill job's calls carry the same estimate.
3. **Debt.** `runAIKernelShadow` in `api/services/ai-kernel/index.ts` has no caller.
4. **Gap.** A breakdown, lookup or category total over a period with more than 10,000 entries reads only the newest
   10,000 (`ROW_LIMIT` in `api/services/finance-semantic-layer/resolvers.ts`). Breakdowns and category totals mark
   it (`partial`, a `partial_read` fact for the chat), and the call and the chat say so; lookups and the other readers
   of those rows do not. Only the period's totals are exact at any size.
5. **Gap.** Memory sections (decision 0071): the call's `memory` tool (`api/services/voice/brain/tools/memory.ts`) searches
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
