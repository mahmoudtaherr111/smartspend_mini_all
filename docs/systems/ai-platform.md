# AI providers and usage limits

Everything between "this feature needs a model" and a provider's HTTP endpoint: which provider and model serve
a request, the chain that takes over when one fails, the circuit breaker that stops asking a dead provider,
the per-plan token budget every paid call is measured against, and the two places a call is recorded.

- Facts generated from the code, with diagrams: [docs/atlas/systems/ai-platform.md](../atlas/systems/ai-platform.md)
- The same story for readers who do not read code: [docs/ar/systems/ai-platform.md](../ar/systems/ai-platform.md)
- Folder rules while editing: `api/AGENTS.md`, `api/lib/AGENTS.md`

## The pieces
| Piece | Where | What it does |
| --- | --- | --- |
| Admin routes | `api/lib/ai-gateway.ts` | Reads `ai_providers` and `ai_models` into a per-process cache that reloads when the shared generation `aiconfiggen` moves, opens the keys (moving any on an older secret to the current one), and answers "which models did the admin give this purpose and plan, in what order" (`orderRouteModels`) |
| Claude | `api/lib/anthropic-client.ts` | Calls Claude through Anthropic's SDK for every caller (router, gateway, chat, model discovery) with call-time `assertSafePublicHttpsUrl` checks and redirects disabled, including inline image content blocks for multimodal requests |
| AI setup | `api/ai-setup-router.ts` (`aiSetup.*`), the console page «إعداد الذكاء» | The order of the models of each purpose and plan, the models of each connector, and one real call to check a model ([admin](admin.md)) |
| Provider keys | `sealProviderKey` and `openProviderKey` in `api/lib/provider-key-crypto.ts` | AES-256-GCM over the keys stored in `ai_providers`, sealed with `AI_GATEWAY_SECRET` (or `JWT_SECRET` while it is unset) and opened with any secret the server still holds |
| Model discovery | `discoverRemoteModels` in `api/lib/ai-gateway.ts` | Validates the provider URL via `assertSafePublicHttpsUrl` with redirects disabled, then asks the provider for the models a key can reach ([admin](admin.md)) |
| Provider chain | `api/lib/llm-provider-chain.ts` | Builds the ordered list of routes: the admin's rows first, then every built-in provider whose key is present |
| Router | `api/lib/llm-router.ts` | Sends text or multimodal (`images`) requests across Gemini, OpenAI-compatible (validated via `assertSafePublicHttpsUrl` with redirects disabled), and Anthropic routes, classifies failures, moves to the next route, opens the breaker, and reports what every attempt cost |
| Prompt cache | `promptCache` in `api/lib/llm-router.ts`, `api/lib/prompt-cache.ts` | Has each provider bill a long system prompt that repeats (the recording reader's instructions) at its cached rate, in its own way (see Prompt caching) |
| Provider health | `api/lib/provider-health.ts` | Writes what the breaker learns into `ai_providers.healthStatus`, at most once a minute per provider |
| Model names | `api/lib/model-mapper.ts` | Maps shorthand and retired names, tells a provider's models apart, and gives each provider a default per plan |
| Model catalogue | `api/lib/ai-provider-registry.ts` | A hand-written list of models with tiers, purposes and prices, plus the retired-name map |
| Parse fallback | `resolveRoutingConfig` in `api/ai-router.ts` | What the typed and voice parse falls back to after the admin's routes: Gemini with the plan's model (`ai_model_free`, `ai_model_pro`, `ai_model_ultra`) and every built-in provider's key |
| Budgets | `api/lib/ai-usage-policy.ts` | Per-plan monthly limits, per-request ceilings, the burst guard, and the token estimate |
| Cost metrics | `api/services/ai-cost-policy.ts` | A second, lighter accounting of AI work as `ai_cost_*` events |
| Provider clients | `api/lib/fireworks-client.ts`, `api/lib/groq-client.ts` | Direct calls for the key and model audit script (`scripts/audit_models_and_keys.ts`); the server calls providers through the router |
| Limits for the app | `ai.getUserLimits` in `api/ai-router.ts` | What the recorder and the forms check before they start: the recordings used and their limits, voice seconds for the Cairo calendar month (reset at its end), offline items (`offline_limit_<plan>`), and the plan's active-goal, active-commitment and bank-capture caps |
| What is left, for the usage card | `ai.getAllowances` in `api/ai-router.ts`, `api/services/plan-allowances.ts` | One row for each limit that can refuse the person, in recordings, seconds, messages, calls and payments, never in tokens ([Plans and payments](billing.md)) |

## Choosing a provider
1. The caller asks for a purpose and a tier. `resolveAdminRoutes` returns every active model of an active connector
   that serves that purpose for that plan, in one order (`orderRouteModels`): a model still marked as the default
   (rows written before the console ordered models) first, then `ai_models.sort_order`, which the console's
   «إعداد الذكاء» sets, then `ai_providers.priority`. The first is `preferred`; the rest are its fallbacks. A model
   kept for another plan is never a fallback, so a free user is not answered by a Pro-only model. The cache used to
   keep one model per purpose and plan, so the second and third models an admin assigned never ran. A route whose key
   no configured secret opens is left out instead of being tried, and says so (see Provider keys).
2. `buildProviderChain` puts the requested provider first, then the admin's other rows, then the second and third
   Gemini keys (`ai_api_key_2`, `ai_api_key_3`) on the same model. Each key from another Google project has its own
   quota. When the leader is the built-in Gemini (no admin rows), the other models of `geminiFallbackChain` follow on
   the first key, because Google overloads one model at a time (a 503 "high demand" or a minute-long answer). After
   them come every built-in provider that has a key (Gemini, Groq — GPT-OSS 120B on every plan, asked to keep its thinking low; a free-tier
   key's 8,000 tokens a minute are less than one recording prompt —, Fireworks, NVIDIA), then DeepSeek and
   OpenRouter if they have one. A route needs both a key and a model to stay in the list, and a model that
   demonstrably belongs to another vendor is replaced by that provider's default.
   For classification the requested provider is the admin's "classification" model for the plan; without one it is
   Gemini with the plan's own model (`resolveRoutingConfig`). Nothing depends on how many tokens the user has spent:
   the monthly limit is `assertAiBudget`'s, and the per-plan token-range routing (`*_routing_ranges`) is gone.
   Bank messages are the exception to the built-in floor ([decision 0025](../decisions/0025-bank-message-model-through-admin-gateway.md)):
   `api/lib/capture/model-reader.ts#captureRoutes` builds the chain from the admin's "sms" routes, so a message is only
   ever sent to a provider the admin chose for it; with none, the server's Gemini key answers with gemini-3.5-flash-lite
   then gemini-3.1-flash-lite. That call also passes the admin's switch `sms_ai_enabled`, a durable reservation per
   call and a daily cap in USD (`capture_ai_daily_cost_cap_usd`, default 50, `api/lib/capture/admission.ts`) of which Free
   people's own spending may take `ai_daily_free_share_percent`, plus an optional smaller allowance for new accounts
   (`capture_ai_tokens_free_new_account`, 0 for none, during `free_new_account_days`), at the routes'
   prices; an unpriced route is left out ([bank messages](bank-messages.md#the-reading-sms-v6)).
3. `executeLlmChain` tries the routes in order under one deadline for the whole chain. A request with `lowThinking`
   (classification) asks a Gemini 3 model for `thinkingLevel: LOW`, since thinking tokens come out of a small output
   cap, and asks once more without it if the model refuses the setting. Gemini goes through the
   Google SDK and Claude through Anthropic's (`api/lib/anthropic-client.ts`, a connector with protocol `anthropic`):
   the system prompt apart from the turn, the answer held to the schema by `output_config.format` (numeric and length
   constraints removed, `additionalProperties: false` on every object), no sampling parameters, since current models
   reject them, and the least thinking each model allows (`disabled` on Haiku 5.5, `between_tools` on Sonnet 5.5,
   effort `low` everywhere it is accepted; Opus 5.5 and Fable always think, so 1,024 tokens are added to `max_tokens`).
   The SDK's own retries are off; its typed errors map onto the same failure kinds, a refusal moves on as
   `empty_response`, and `max_tokens` as `truncated`. Everything else speaks the OpenAI-compatible shape, which is why
   adding one of those providers is a row and a key rather than code. On that shape `lowThinking` turns thinking off
   wherever the host's dialect is known, whether or not the admin ticked "reasoning" on the model (see When a call
   fails).

The Gemini text models this app uses are `gemini-3.8-flash`, `gemini-3.5-flash-lite` and `gemini-3.1-flash-lite`
(`GEMINI_TEXT_CHAIN` in `api/lib/model-mapper.ts`, built from `contracts/voice-models.ts` so the admin console offers the same list, strongest first; all three answered on Google's API on 2026-09-24).
Google does not serve `gemini-3.1-pro` (it answers 404), so that name, the older Pro names and the `pro`/`ultra`
shorthand map to `gemini-3.8-flash`, which is also Ultra's default. `executeAiGateway`, which the voice call's `think`
tool uses, takes the model named in `forceModelId` (the admin's model by that id, else that Gemini model), else the
admin's route for the purpose and plan (Claude through the same client, without tools), else Gemini with the plan's default (`defaultGeminiModelForPlan`:
`gemini-3.8-flash` for Ultra, `gemini-3.1-flash-lite` otherwise), and passes a Gemini id through `mapModelName`. When
Google answers 429 (a model's quota spent), 500 or 503 (overloaded), or an attempt runs past the caller's
`attemptTimeoutMs`, it tries the next model of `geminiFallbackChain`, lighter ones first and then the stronger ones
nearest first, and logs `ai_gateway.model_overloaded`. A Gemini answer's thinking tokens are counted as
`reasoningTokens`. With `deadlineMs` it stops once less than half a second of the
budget is left. The voice call's post-call summary and price lookup use the same chain through
`api/services/voice/text-model.ts`.

Embeddings go through `api/lib/embedding-provider.ts#embedTexts`: the models the admin assigned to "embedding" in the
console, over Google's native API or the OpenAI-compatible `/embeddings` shape (OpenAI, OpenRouter, Fireworks),
validating each target URL via `assertSafePublicHttpsUrl` with redirects disabled, in
their priority order, then Google's `gemini-embedding-2` with each Gemini key (up to 100 texts a request). Each model
gets the task the way it expects it (`taskText`: a prefix for gemini-embedding-2, a field for the older Google model,
Qwen's instruction). A provider that is out of quota, failing or slow rests for a minute, or a quarter of an hour for a
refused key, and the next answers. The chat also takes its model from the admin's "chat" routes first, a Claude
connector included ([AI Center](ai-center.md)), and the monthly report from the admin's "report" routes before its
own settings ([insights](insights.md)); the WhatsApp monthly report calls no model (decision 0079). Speech-to-text does not read connectors: it uses the server's keys and the
models of the console's «تحويل الصوت لكلام» tab, through `api/lib/speech-routes.ts#resolveSpeechRoutes` for the
app's voice notes and WhatsApp's (`api/services/recording/speech.ts`): the plan's service, model and key slot (Free its own, Pro and Ultra Pro's), then
`stt_fallback_model`, then that fallback on the second Gemini key, without repeats or routes that have no key.
Goal analysis and business suggestions ask the console's models for `goal` and `business`
(`api/lib/feature-routes.ts#resolveFeatureRoutes`), then Gemini on the server's key with the feature's default model.
Receipt images (`ocr`) ask `api/lib/receipts/routes.ts#resolveReceiptRoutes`: the console's `ocr` models for the plan
(any multimodal protocol: Gemini, OpenAI-compatible Vision, or Claude), then the server's Gemini keys (`ai_api_key`,
`ai_api_key_2`, `ai_api_key_3`) across `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` and `gemini-3.8-flash`
([decision 0082](../decisions/0082-receipt-engine-v2.md)).
The live call's analyst asks the console's models for `voice_analyst` (any provider with tool calling: OpenAI-compatible,
Anthropic or Gemini; `api/services/voice/analyst/providers.ts`), then Google with the text-model key and
`voice_analyst_model` (see [voice calls](voice-calls.md#the-advisor-and-the-analyst)).
Classification keeps the console's order route by route (`keepAdminOrder` in `buildProviderChain`), and Free uses
its own classification models once it has some, else Pro's (`api/lib/understanding/routes.ts#classificationTier`).

## Provider keys
- The admin console saves a provider's key sealed with AES-256-GCM under SHA-256 of `AI_GATEWAY_SECRET`, or of
  `JWT_SECRET` while that is unset (`api/lib/provider-key-crypto.ts`). The stored shape, `<iv>:<tag>:<data>`, is
  the one earlier versions wrote, so a rollback reads what this version writes.
- A stored key is opened with `AI_GATEWAY_SECRET`, then `AI_GATEWAY_SECRET_PREVIOUS`, then `JWT_SECRET`; GCM's
  tag makes a wrong secret fail rather than return noise. A value with three colon-separated parts is treated as
  sealed, so a damaged one is never sent to a provider as its key; anything else predates sealing and is read as
  it is.
- Loading the providers — at boot, then whenever the route cache is older than a minute, and on every process within
  ten seconds of an admin saving a provider or a model (`invalidateAiConfig` bumps the Redis generation `aiconfiggen`,
  which the routes and the admin prices of `api/lib/ai-pricing.ts` both watch) —
  reseals every key, active or not, that opened with an older secret or was stored as plain text, with a write
  that lands only if the stored value is unchanged. Setting `AI_GATEWAY_SECRET` and deploying therefore moves
  every key to it. A rotation is: the old value into `AI_GATEWAY_SECRET_PREVIOUS`, the new one into
  `AI_GATEWAY_SECRET`, deploy, and remove the old value once no key shows it.
- A key none of them opens stays stored and is left out of routing; it is logged once per process
  (`ai_gateway.key_unreadable`) and shown on the provider's card, where the admin can enter it again without
  deleting the provider ([admin](admin.md)). In production without `AI_GATEWAY_SECRET`, each process warns once
  that the keys are sealed with `JWT_SECRET` (`ai_gateway.sealed_with_jwt_secret`).

## When a call fails
- Failures are classified: rate limited, auth, unsupported schema (a 400 or 422), server, timeout, network, empty
  response, truncated. Everything but "unsupported schema" moves to the next route. An unsupported schema is asked
  again on the same route more loosely, each step only after the one before was refused: on the OpenAI shape
  `json_schema`, then `json_object`, then no `response_format`; on Gemini and Claude the schema, then none. DeepSeek's
  host starts at `json_object`, the only structure its API lists. The step a route answered with after refusing a
  stricter one is remembered per route and
  per kind of request (with or without a schema) in the process, so a provider that refuses `json_schema` costs that
  400 once rather than on every request; after 30 minutes (`SCHEMA_MEMORY_MS`) the full schema is asked again, since a
  400 is not always about the structure, and `resetCircuitBreakers` forgets it at once. When the last step is refused too, the
  failure counts against the route's breaker and health like any other, and the chain moves on.
- So a schema the provider refuses loses its guarantee, and `degradedSchema` says so for every step after the first
  (DeepSeek's answers to a schema request included). Gemini refuses JSON Schema documents (`$schema`,
  `additionalProperties`, `anyOf` with null, as `z.toJSONSchema` writes them), so `toGeminiSchema` converts a schema
  that carries `$schema` into Gemini's subset; hand-written Gemini schemas pass unchanged.
- Thinking is asked for in each host's own dialect (`applyThinkingSuppression`, keyed on the base URL): DeepSeek's
  host gets `thinking: {type: "disabled"}` and OpenRouter `reasoning: {effort: "none"}` for a `lowThinking` request or
  a model the admin marked as reasoning; an OpenRouter model whose reasoning is mandatory answers 400 and is sent once
  more with `reasoning: {effort: "low", exclude: true}` and 700 more output tokens. Groq refuses
  `chat_template_kwargs`: a reasoning route there gets `reasoning_effort: "none"` for Qwen and
  for gpt-oss, which cannot stop reasoning, `reasoning_effort: "low"` with `include_reasoning: false` and extra output tokens so its reasoning does not cut a short reply off, and `reasoning_format: "hidden"` otherwise (decision 0048);
  without the admin's mark only Qwen 3 and gpt-oss get them for `lowThinking`, since Groq refuses them on a model that
  does not reason. Any other host gets `chat_template_kwargs: {thinking: false}` only for a marked model.
- OpenAI's own host (`api.openai.com`) with a reasoning model (the o-series and GPT-5 onwards, `isOpenAiReasoningModel`)
  gets `max_completion_tokens` instead of `max_tokens`, no `temperature` and never `chat_template_kwargs`; with
  `lowThinking` or the admin's mark it gets `reasoning_effort: "low"` and 700 more tokens, since the reasoning is spent
  from the same allowance, and a 400 about `reasoning_effort` is sent once more without it. GPT-4.x keeps `max_tokens`
  and `temperature`. Claude behind OpenRouter (`anthropic/…`) gets no `temperature`, which current Claude models refuse.
- The console's model check (`aiSetup.test` in `api/ai-setup-router.ts`) words the last attempt's failure; a refused
  request (400 or 422) reads as the provider refusing the request's shape or the model name, not the name alone.
- The breaker is per route (provider plus model), opens after three failures — or immediately on an auth
  failure — and stays open for a minute, ten minutes for an auth failure, or for as long as the provider's
  `Retry-After` says, up to thirty minutes. One shut-out route is probed per request, behind every route that
  is still believed in, so a recovery is noticed without paying for every dead provider. On `auth` (401/403, 402, and invalid-key or billing/credit-balance HTTP 400/422 replies, which skip looser-schema retries) and
  billing/quota failures (429 mentioning quota, billing, insufficient credit, payment required, monthly/spend/hard limits — explicitly excluding transient per-minute/RPM/TPM and generic `"rate limit exceeded"` bursts), the router notifies the key-error
  reporter registered at boot (`installProviderHealthReporter` in `api/lib/provider-health.ts`), which is also shared via `reportProviderKeyError` with the chat/WhatsApp agent and voice analyst clients and records at most
  one unresolved row per connector slug per hour in `api_key_errors` (`api/lib/error-logger.ts`). Resolving a key error clears its in-memory throttle so a new failure on a replaced key is logged right away.
- Each attempt's tokens are added up, including the failed ones, so `attemptTotals` is what the request really
  cost while the top-level numbers describe the call that answered.
- A reply the provider cut short (`finish_reason: "length"`, or Gemini's `MAX_TOKENS`) is a failure, not an
  answer, because the parser cannot tell a truncated JSON object from an invalid one.

## Budgets and limits
- Before anything else `assertAiBudget` obeys the admin's stop for the channel (`ai_off_<name>`; the chat checks its own, `ai_off_chat`) and the daily AI cost
  ceiling of a Cairo day (`assertDailyAiCost` in `api/lib/feature-switches.ts`, read every 10 seconds per process). One
  number holds for everybody (`ai_daily_cost_cap_usd`, 50 USD by default): lowering it stops AI on every plan. A Free
  person's call is also held to the Free plan's share of it (`ai_daily_free_share_percent`, 80 by default), compared with
  what Free people cost, so Free use never stops paying people.
  The ceiling sums `api/lib/ai-ledger.ts#generalCostUsdSince` (excluding bank messages and live calls, which have their
  own daily caps: `capture_ai_daily_cost_cap_usd`, with the same Free share, for bank messages and
  `voice_daily_global_cost_cap_usd` via `assertDailyVoiceCost` for paid live voice calls). Admins are alerted
  once a day (`warnOfDailyCost`) at 50%, at 80% and at the end of each ceiling, bank messages' included, and of the Free share of the AI ceiling and of the bank messages' one.
  A voice note first takes the most it may cost out of the day (`reserveDailyAiCost`, in this process until the ledger
  has its row), so notes sent together stop at the ceiling together. The Operations page also shows what the ceilings
  would need for the active accounts (`api/services/ai-ceiling.ts`, reading `capture_ai_daily_cost_cap_usd` through `captureDailyCaps`): what a person who used AI cost on a day of the last
  week, times everybody who recorded in the last 30 days (kept an hour; a finished day's cost is read once). All of these are edited on the
  console's Operations page.
- `assertAiBudget` runs the burst guard, resolves the budget, and refuses the call when the plan has no
  allowance for that channel, when the input alone exceeds the hard ceiling, or when the monthly limit is
  used up. Callers then shrink the output with `clampOutputTokens`.
- The monthly limit is `<plan>_token_limit` in the settings (50,000, 500,000 and 2,000,000 by default). A
  `user_token_limit_<type>_<id>` setting overrides the general AI budget for one person, kept separate from the smart
  recording override `user_recording_token_limit_<type>_<id>` ([admin](admin.md)); passing `null` to
  `admin.setUserTokenLimit` removes either override back to the plan limit, and `admin.updateUserPlanV2` can clear both
  with `clearTokenOverrides`. A new Free account
  has the plan's whole allowance, unless an admin sets a smaller one for its first `free_new_account_days`
  (`free_new_account_token_limit`, 0 for none).
- What it is compared with is `api/lib/ai-usage-policy.ts#getMonthlyGeneralUsage`: the tokens of the person's rows in
  `ai_token_ledgers` for the current Cairo billing month, so the limit starts again every month and counts what was
  billed. Channels with an allowance of their own are left out (`OWN_ALLOWANCE_CHANNELS`): recordings (`parse`, and
  `speech` for a voice note) have the monthly recording allowance ([recording spending](expense-capture.md)), bank
  messages (`capture`, `sms`) the capture caps, the live call (`voice`, `voice_*`) its voice entitlements, and the assistant (`chat`, `whatsapp` and their `_*`
  channels) its messages a day and pounds a month ([AI Center](ai-center.md)). What counts is receipts, goals, reports and business suggestions. An admin's reset
  (`admin.resetUserTokens`) stores `user_token_reset_<type>_<id>` as the month and the newest ledger id (for the rest
  of that month only later rows count; ids, not times, mark it, since the ledger's clock and the server's may differ)
  and stores `user_recording_reset_<type>_<id>` with the current Cairo month, day, and raw recording counts/tokens so
  smart recording usage resets at the same time.
- A chat reply's cap is the admin's `chatbot_max_tokens_<plan>` (350, 600 and 900 by default), under the chat's hard
  ceiling (`replyCeiling` in `api/services/ai-cost-policy.ts`).
- A recording's reply cap is `recordingOutputCap`: Free and Pro share the larger of their two caps, Ultra keeps its own.
- The per-request ceiling is the admin's `<plan>_max_per_request` (or the report, image, goal and `business_max_tokens_<plan>` settings),
  and then a hard ceiling per plan and channel in the code that the admin's value can only lower (including a 2,048-token ceiling on Free for `business` so turning `feature_business_free` on in the console works).
- The burst guard refuses more than the plan's `burst_limit_per_minute_<plan>` calls of one channel per minute (20, 60
  and 100 by default, editable in the console, `contracts/plan-features.ts`), counted from
  the `ai_<channel>` events of `user_analytics`.
- Tokens are estimated from the text before the call — Arabic letters count heavier than Latin ones — and the
  provider's own numbers replace the estimate afterwards.

## Prompt caching
A request that sets `promptCache` (today only the recording reader, `promptCacheOf` in
`api/lib/understanding/engine.ts`) has a system prompt that is the same on every call: about 9,000 tokens of
instructions in the full detail, with the person's context and the sentence after them in the user message. Each
adapter asks its provider to bill that prefix at the cached rate:

| Provider | What is sent | What it costs |
| --- | --- | --- |
| Gemini | An explicit context cache holding the system prompt, created by `api/lib/prompt-cache.ts` and named by every call (`cachedContent`, no system instruction of its own) | Storage by the hour it exists (USD 1 per million tokens per hour on the Flash-Lite models), then the cached rate on every call |
| Claude | `cache_control` on the system block (five minutes, refreshed by each read) | The write at 1.25x input, each read at 0.1x (0.05x on Sonnet 5.5 and Opus 5.5) |
| OpenAI GPT-5.6 and later | `prompt_cache_options.mode: explicit`, and a `prompt_cache_breakpoint` on the system message | The write at 1.25x input, reads at the cached rate; with no breakpoint nothing is written or read |
| Older OpenAI models | A stable `prompt_cache_key`, so calls with this prompt reach the same cache | Caching is automatic and free to write |
| Claude behind OpenRouter (`anthropic/…`) | The system message as a text part with `cache_control: {type: "ephemeral"}` | Anthropic's prices: the write at 1.25x input, reads at 0.1x |
| DeepSeek and other compatible hosts | Nothing: a strict host answers 400 to a field it does not know | DeepSeek caches a repeated prefix on its own and reports it as `prompt_cache_hit_tokens` |

A cache that costs something to keep or to write is used only once the prompt is busy: `PromptCacheStore.busy`
counts calls per key, model and prompt over the last hour in Redis (`executeSlidingWindowRateLimit`), and the cache is
used after `understanding_prompt_cache_min_per_hour` of them (default 10, 0 from the first). On Gemini the busy call
claims a lock (`stateClaim`) and creates the cache beside the call, which goes without it; the name is shared in Redis
until five minutes before Gemini deletes it, an hour after creation, and is never renewed. A key or model Gemini will
not cache for (400, 403, 404, or a 429 about caching: a free-tier key has no caching on the Flash-Lite models) is left
alone for an hour, and a call whose cache Gemini no longer knows is sent again with the prompt itself. On OpenAI a 400
about the cache fields is sent again without them. The lookup is bounded at 250 ms, so a slow Redis never holds a
recording up. `understanding_prompt_cache` "false" turns all of it off. The store is installed at boot
(`installPromptCache` in `api/boot.ts`); scripts and tests that do not install it send the prompt as before.

The console shows, in «إعداد الفهم», each model's share of recording input billed at the cached rate over the last
24 hours (`adminConsole.promptCache`, from the ledger), and for a Gemini model the recordings an hour from which its
cache costs less than its storage (`promptCacheBreakEvenPerHour` in `contracts/ai-models.ts`: storage per hour over
what each call saves, which does not depend on the prompt's length).

## How a call is recorded
- **What it cost.** `api/lib/ai-ledger.ts#recordAiLedger` is the one writer of `ai_token_ledgers`: a row per sent
  call (including failed, refused and timed-out attempts with zero tokens, recorded with their `outcome` column so
  console failure counts and the hourly `ai-failures` alert see outages) with its provider, model, input, output, cached and thinking tokens, the Cairo billing month, and the cost in
  USD and in EGP at `usd_to_egp_rate` (a setting the admin updates). The price comes from
  `api/lib/ai-pricing.ts`: the price the admin entered for that model in the console (active models require a non-zero input or output price in `aiSetup.saveModel`), else the provider's published
  price (`PUBLISHED_RATES` in `contracts/ai-models.ts`, Google's page as checked on the date it names); a model
  neither knows is written at zero with `metadata.priced` false, logged (`ai_ledger.unpriced_model`), and surfaced on
  the console's home and calls pages, never
  guessed, and a model saved with both prices at zero counts as unpriced. A model saved with an input price and a
  cached price of zero has no cached price entered, so its cached input is billed at the input price, not as free.
  Thinking tokens are billed as output,
  cached input at its own rate, and input written to a cache (Claude's `cache_creation_input_tokens`, OpenAI's
  `cache_write_tokens`, carried as `cacheWriteTokens` on the attempt and kept in `metadata.cacheWriteTokens`) at 1.25x
  input (`costAtRates`).
- **Who records.** Parsing, receipts (one multimodal call per receipt through Receipt Engine v2), goal analysis, business
  category suggestions and the monthly report write one row per sent attempt of their chain, failovers and failures included (skipping only routes never started due to the deadline),
  each under the provider that served it and at its price (`recordModelCalls`). The router's output count includes
  thinking (`completionTokens`, which budgets read) and reports the thinking part apart (`reasoningTokens`: Gemini's
  `thoughtsTokenCount`, Claude's thinking tokens, `completion_tokens_details.reasoning_tokens` on the OpenAI shape), so
  `recordModelCalls` writes the answer and the thinking in their own columns and the price counts the thinking once.
  Bank messages read by the model write a row per sent attempt in their own loop (channel `capture`,
  `api/lib/capture/model-reader.ts`). Speech-to-text, the monthly analysis (with the provider's input and
  output split), the chat (`api/services/agent/turn.ts`, recording both answered steps and failed route attempts), `executeAiGateway` and the voice call (the live session
  at its end, priced per audio and text modality; `think`, a price lookup and the post-call summary on their own
  rows) all write through it too.
- **The plan budget.** The monthly budget reads the ledger above. `trackTokens` in `api/ai-router.ts` still adds the
  tokens to `users.ai_tokens_used`, a lifetime count the budget no longer reads, and records an `ai_<channel>` event,
  which the burst guard reads; bank messages do the same through `trackAiTokens`
  in `api/lib/ai-usage-policy.ts`, and receipts and goals through copies in their routers.
- `recordAICostMetric` separately writes an `ai_cost_*` event into `user_analytics` with tokens, latency, route and
  fallback flags. Nothing reads these events since the old console's cost overview was removed (the console's
  «النداءات» reads the cost ledger); the retention job deletes them.

## Where to change what
| To change | Edit | Check with |
| --- | --- | --- |
| Which provider serves a purpose and plan, and in what order | the console's «الموصلات» and «إعداد الذكاء» ([admin](admin.md)) | `api/lib/admin-model-switch.test.ts`, `api/lib/ai-route-order.test.ts` |
| How Claude is asked | `api/lib/anthropic-client.ts` | `api/lib/anthropic-client.test.ts` |
| The order and contents of the fallback chain | `api/lib/llm-provider-chain.ts` | `api/lib/provider-route-acceptance.test.ts` |
| Retries, the breaker, timeouts, failure classes | `api/lib/llm-router.ts` | `api/lib/llm-router.test.ts` |
| How each provider caches a repeated prompt, and when | `promptCache` in `api/lib/llm-router.ts`, `api/lib/prompt-cache.ts`; the settings in «إعداد الفهم» | `api/lib/prompt-cache.test.ts`, `api/lib/llm-router.test.ts`, `api/lib/anthropic-client.test.ts` |
| A model name, shorthand or per-plan default | `api/lib/model-mapper.ts` | `api/lib/model-mapper.test.ts` |
| Plan limits and per-request ceilings | the settings, then `api/lib/ai-usage-policy.ts` for the hard ceilings | |
| How provider keys are sealed, and which secrets open them | `api/lib/provider-key-crypto.ts`, `AI_GATEWAY_SECRET` in `api/lib/env.ts` | `api/lib/provider-key-crypto.test.ts`, `api/lib/provider-key-reseal.test.ts` |

## Rules for changes here
1. Model ids go through `mapModelName()` (golden rule 9), and a provider's model through
   `coerceModelForProvider`.
2. Before paying for a model call, check the budget with `assertAiBudget`; record the tokens afterwards
   (`api/AGENTS.md`, rule 5).
3. Adding a provider should stay a row plus a key: keep new provider behaviour behind `baseUrl` and the
   OpenAI-compatible shape instead of a new client file. Gemini and Claude are the two exceptions, each through its
   vendor's SDK; never send Claude through an OpenAI-compatible shim.
4. The breaker is per process (`api/AGENTS.md`, rule 6): never assume one replica's view of a provider's health is
   another's. The route and price caches are per process too, but reload on the shared generation; a write to
   `ai_providers` or `ai_models` calls `invalidateAiConfig`.
5. Store a provider key only through `sealProviderKey` and read it only through `openProviderKey`; never log a
   key, and never change the stored shape without a way for the previous version to read it.

## Tests
`api/lib/llm-router.test.ts`, `api/lib/anthropic-client.test.ts`, `api/lib/prompt-cache.test.ts`, `api/lib/ai-route-order.test.ts`,
`api/lib/provider-route-acceptance.test.ts`, `api/lib/admin-model-switch.test.ts`,
`api/lib/model-mapper.test.ts`, `api/lib/ai-pricing.test.ts` (prices and the ledger split) and
`api/services/ai-cost-policy.test.ts`; the provider keys in `api/lib/provider-key-crypto.test.ts` and
`api/lib/provider-key-reseal.test.ts`.

## Known issues
Checked against the code; each one names where it lives.
1. **Debt.** `executeAiGateway` — the execution half of the "universal gateway", with its own price-based cost
   calculation and ledger write — has one caller, the voice call's `think` tool. Elsewhere only its route
   resolution is used, for example by `api/lib/understanding/routes.ts`.
2. **Gap.** Two accountings remain: the `ai_cost_*` events of `recordAICostMetric` estimate tokens on their own and
   the screen that would show them is not mounted ([admin](admin.md)); the ledger is the priced one.
3. **Gap.** Speech-to-text is priced at the model's text input rate although its input is audio, and models the admin adds without a price are recorded as unpriced until a price is entered.
4. **Debt.** `api/lib/ai-provider-registry.ts` carries a model catalogue with tiers, purposes and prices, "last verified"
   in a comment, and nothing reads it: `isKnownModel`, `getModelEntry`, `listModels`, `resolveApiKey` and the
   per-plan defaults have no caller, and only `DEPRECATED_MODEL_MAP` is used. Model defaults live a second
   time in `api/lib/model-mapper.ts` and a third time in the fixed lists of `admin.getAvailableModels`.
5. **Debt.** The breaker is per process, so during an outage each replica learns on its own that a provider is down;
   so is the structure each route was found to accept, so each replica pays its own first refused `json_schema`.
6. **Debt.** The token estimate exists twice with the same formula, in `api/lib/ai-usage-policy.ts` and
   `api/lib/ai-gateway.ts`, and the burst guard only sees channels that call `recordAiUsageEvent` — the chat,
   report and voice paths do not. The running token count and its event are written by four copies of the same
   code (`trackTokens` in `api/ai-router.ts`, `trackAiTokens` in `api/lib/ai-usage-policy.ts`, and one each in
   `api/image-router.ts` and `api/goals-router.ts`).
7. **Limit.** A model has one place in one order and serves the cross product of its purposes and plans: a model
   ranked above another is above it in every list both are in, and a model cannot serve one purpose for Free and
   another for Pro only. The same model id under two connectors is two rows.
8. **Gap.** Nobody has called Claude with a real key from this code yet: the adapter is tested against recorded
   response shapes, and a call with an invented key reached Anthropic and came back as `auth`.
9. **Gap.** The prompt cache has been seen working only as far as a free Gemini key goes: Gemini refused to create a
   cache (429, no caching on the free tier) and the calls went on without one, and its own caching served 5,479 of
   9,012 input tokens on back-to-back calls to 3.1 Flash-Lite and none on 3.5 Flash-Lite (2026-11-30). A created
   cache, Claude's mark (direct and behind OpenRouter) and OpenAI's breakpoint are tested against recorded shapes only.
   DeepSeek's `prompt_tokens` is taken to include the cached part, which its page does not say.
10. **Gap.** A Gemini cache's storage is billed by the hour and no ledger row records it; only the calls' cached
    input is in the ledger. The gate keeps a cache to prompts busy enough to pay for it, but the console's cost is
    short by the storage of each cache that exists.
11. **Gap.** The OpenAI reasoning-model fields, OpenRouter's reasoning switch and its retry for a model whose reasoning
    is mandatory, DeepSeek's thinking switch on `lowThinking`, and the 400 wordings they react to (`reasoning_effort`,
    `reasoning`) are tested against recorded request and error shapes in `api/lib/llm-router.test.ts` only, not with a
    real key. A 400 whose wording differs is handled as a refused structure instead.
12. **Bug.** `executeAiGateway`'s OpenAI-shape branch (`api/lib/ai-gateway.ts`) passes `completion_tokens`, which
    already includes the thinking, and `reasoning_tokens` both to the price and the ledger, so a reasoning model's
    thinking is billed twice on that path.
13. **Bug.** The chat's model from the settings (`api/chat-router.ts`) sends `chatbot_api_key || fireworks_api_key` to
    `chatbot_base_url`, so with no chat key the Fireworks key goes to whatever host that URL names.
14. **Gap.** Gemini has no working fallback vendor for recordings on the current keys (checked 2026-12-09). The
   recording prompt is about 9,500 tokens. A free-tier Groq key allows 8,000 tokens a minute, so Groq answers 413.
   The Fireworks account behind `FIREWORKS_API_KEY` is suspended for billing. Only the other Gemini models of
   `geminiFallbackChain` take over (`api/lib/llm-provider-chain.ts`). A paid Groq key (Dev tier) or a restored
   Fireworks account closes it. Shrinking the prompt for the fallback (`understanding_prompt_detail=compact`) was
   rejected by the owner as less accurate.

## Related systems
- [Recording spending](expense-capture.md): the Understanding reader and its provider chain.
- [AI Center](ai-center.md) and [Live voice assistant](voice-calls.md): the chat and the call, which account
  for their work with cost events.
- [Reports, insights and the smart profile](insights.md): the report and insight calls.
- [Admin console, support and growth tools](admin.md): providers, models, keys, quotas and telemetry.
- [Plans and payments](billing.md): the plan a budget is resolved from.
- [Server platform and data](platform.md): settings, environment variables and the database.

### Cost log privacy
`recordAICostMetric` logs through `createLogger`, with an explicit list of account identifiers, channel and numeric usage counters. Arbitrary routing or trace metadata is never forwarded to server logs, because it can contain raw expense clauses nested beyond redaction depth. The analytics row stores only scoped counters and whitelisted routing codes, never arbitrary nested traces or clauses; `api/services/ai-cost-policy.logging.test.ts` verifies that nested private text does not enter the log.

The understanding reader budgets the system prompt, context, reply schema and output separately from the user sentence limit. Its short structured Gemini 3.1 Flash-Lite calls request minimal thinking. Recorded completion usage includes reported thinking tokens.

The understanding reader uses the same classification routing tier and output allowance for eligible Free and Pro requests. Admission checks the actual subscription, its parse switch, request allowance and remaining tokens. The admin prompt detail selects the full or compact prompt for both. The classification evaluator reports incomplete provider coverage alongside returned answers.

The recording admission service counts logical requests separately from provider attempts. It checks the recording request and token caps under the owner lock. A completed request can replay its saved result. Reconciliation accounts for provider attempts and speech usage against the reserved budget.

A recording retried with a different payload under the same request key fails before it buys another transcription
or reading. If finalizing a paid attempt fails, its paid or estimated tokens remain in the recording allowance, once a recording
however often the phone sends it again.

`FORBIDDEN` limit rejections across `api/lib/ai-usage-policy.ts`, `api/services/recording/admission.ts`,
`api/services/recording/read-sentence.ts`, `api/ai-router.ts` and `api/middleware.ts` attach a typed `limitKind`
(`voice_seconds`, `voice_duration`, `daily_recordings`, `monthly_recordings`, `recording_tokens`, `ai_tokens`,
`feature_<name>`, `plan_pro`, `plan_ultra`) surfaced in tRPC error data so clients display the exact limit message,
check remaining recordings before starting voice capture, and only offer an upgrade plan that lifts that limit.
