# Recording spending

How SmartSpend turns what a person types, says or photographs into categorized transactions and saves them:
the entry form, the classification pipeline and the Arabic text handling it relies on, the questions it asks
when it is unsure, and the writes that put items in the ledger.

- Facts generated from the code, with diagrams: [docs/atlas/systems/expense-capture.md](../atlas/systems/expense-capture.md)
- The same story for readers who do not read code: [docs/ar/systems/expense-capture.md](../ar/systems/expense-capture.md)
- Folder rules while editing: `api/lib/AGENTS.md`, `api/AGENTS.md`, `src/AGENTS.md`

## From input to ledger

- The Flutter app on Android and iOS submits a sentence through `ai.parseExpense` and finished audio through
  `ai.parseVoiceExpense`. Audio passes media and voice quotas before transcription. The live call uses
  `ai.parseExpense` to prepare a draft and requires confirmation. Chat routes recording turns to the same service
  and keeps financial questions on its ledger query path.
- The model returns events with purpose ids. The server checks the evidence and chooses save, review or ask.
  The default is review. Installed clients can continue to use `expense.previewCategory`, which returns null
  without loading user context or calling a model. Manual filing and offline submission remain available.
- Receipt images (`image.parseReceipt` in `api/image-router.ts`; a caller that saves may name the photo with
  `clientRequestId`, and the same photo is then one entry) run through Receipt Engine v2
  (`api/lib/receipts/engine.ts#readReceipt`, [decision 0082](../decisions/0082-receipt-engine-v2.md)): a single
  multimodal call through `api/lib/llm-router.ts` (compact short-key schema in `api/lib/receipts/contract.ts`, static
  taxonomy-v2 prompt in `api/lib/receipts/prompt.ts`) with no second Understanding call. Routes come from
  `api/lib/receipts/routes.ts#resolveReceiptRoutes`: the console's `ocr` models for the plan (any multimodal protocol:
  Gemini, OpenAI-compatible Vision, or Claude), then the server's Gemini keys (`ai_api_key`, `ai_api_key_2`,
  `ai_api_key_3`) across `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` and `gemini-3.8-flash`. Deterministic
  verification (`api/lib/receipts/verifier.ts#verifyReceiptReply`) accepts Egyptian-pound receipts (explicit EGP or no
  printed currency with no foreign signal), rejects foreign-currency receipts with a clear Egyptian Arabic message,
  cross-checks Arabic written totals (`تفقيط`), reconciles tax/service/delivery/discount math, and allocates extras
  across category groups or line items with `Decimal.js` Largest Remainder so split totals match the final paid total
  to the exact piastre. When tax, service and discount do not explain the difference, lines are missing or misread: the
  single total is proposed, the lines keep their printed prices, and what is left of the total is a line of its own
  (`RECEIPT_REST_ID`); lines that add up to more than the total offer no split. The reply preserves legacy fields and adds `receiptV2` (`contracts/receipts.ts`). Old OCR hints
  are accepted on the wire.
- The bank reader owns the event identity, amount and direction. A free-text answer about purpose uses
  Understanding to classify that owned payment. A deliberate category selection bypasses model inference.
- The shared writer applies the ledger movement, stores the item and updates its downstream effects. A confirmed
  or corrected item can keep its original reading by id.

The [release decision](../decisions/0055-understanding-runtime.md) disconnects the older classifier from the API.
The historical implementation remains available in QA through `npm run bench:classify` and
`npm run bench:classify:live` for paired comparisons. The production paths no longer load its Redis caches or
accept a setting to switch back to it.

## Understanding

The [engine design](../decisions/0052-understanding-engine.md) uses a model to read the sentence and code to verify
the reading. The accounting movement and the spending purpose are independent fields.

- `api/lib/understanding/contract.ts`: the reply a model returns for one sentence (`READING_SCHEMA`: short keys, and
  an optional field left out when it has nothing to say, since output tokens cost the most; the quote, the person and
  the doubt are required with their "nothing" values, `q` "*" for an event that is the whole sentence and `db` "none",
  because models left them out where they were needed, [decision 0070](../decisions/0070-the-reading-always-says-its-quote-and-doubt.md)) and
  `parseReply`, which turns any reply into a well-formed `Reading` or null. A reply with several events and no quotes
  (a provider that ignores the schema, as Gemini Flash Lite did before quotes were required) has each event's clause
  cut from the sentence between its written amounts at a «و» or a comma (`clausesByAmount`); when that cut is not
  certain the quotes stay the whole sentence and the guard asks. Each event carries the person's own
  words, the amount, the ledger kind and flow (`contracts/ledger-movement.ts`), a category and subcategory id of
  taxonomy v2 (`contracts/taxonomy.ts`), the person, role and relation, a reference to a commitment and a wallet, a
  date and the model's own doubt.
- `api/lib/understanding/numbers.ts`: what the code reads without a model: the numbers of the sentence through the
  Arabic number parser (`numberMentions`), whether a quote is the person's words (`quoteIsFromText`), and whether an
  amount is stated, derived or absent (`sourceOfAmount`).
- `api/lib/understanding/guard.ts#guardReading`: exact checks that put named flags on an event: an amount not in the
  sentence, a derived amount, a quote that is not the person's, a category that does not exist or cannot hold that
  kind of money, an impossible flow, a reference that was not offered, a date in the future, the local negation
  detector disagreeing, and, for the reply, a number of the sentence nothing accounts for. A number the model lists
  that the sentence never writes (the two of «سندوتشين») is passed over, not doubted.
- `api/lib/understanding/policy.ts#decide`: save, show or ask, with no confidence number. A clean ordinary event is
  saved. A large amount in a category the user never saved or an entry dated on another day is shown first when the
  evidence still supports the proposed movement. So is a wording models often read wrong with a right amount
  (`api/lib/understanding/traps.ts`): a purchase on instalments, a wallet top-up read as anything but own money going
  out, and money to a relative read as a transfer to a stranger. A loan or a transfer to a person (`person_needed`) is shown first only
  when nobody is named, when the sentence was spoken (`UnderstandInput.spoken`: the phone's recording, the live call, a
  WhatsApp voice note) and the person is not one of the user's, or when a typed name may be one of the user's people
  written in the other script («a7med» beside a saved «أحمد», `personLookalike` in
  `api/lib/understanding/reading-context.ts`, Franco digits read by `personNameKey` in `api/lib/names/name-key.ts`).
  A typed name of someone new is the user's own spelling: it saves, and the save adds the person. Showing it first
  never stopped a wrong name (a confirm adds it all the same) and lost the loan when the user moved on unanswered. "Saved" counts a purpose
  saved twice from `user_purpose_counts` (`loadFamiliarPurposeCounts` in `api/lib/understanding/context.ts`, maintained
  atomically by the ledger writer in `api/services/ledger-writer.ts`, decision 0094), so recording never scans ledger
  rows. Conflicting evidence requires a fresh statement without any savable draft.
- `api/lib/understanding/prompt.ts`: the static system prompt built from the taxonomy's guide lines and worked
  examples, and the per-request prompt with today's date, the user's people, commitments, wallets and own words, and
  the sentence fenced and last.
- `api/lib/understanding/bridge.ts#storedShape`: a v2 answer as the category names, row type and direction the
  ledger stores today.
- `api/lib/understanding/context.ts#loadReadingContext`: what the engine knows about the user for one reading, each
  part bounded and filtered on the user: their contacts, active commitments with what is due next and a reference
  (`c1`…) for each, wallets with references, the words they taught (correction rules and dictionary, translated to
  v2 ids by `api/lib/understanding/bridge.ts#v2OfStored`), the stored pairs they saved at least twice, and the
  business's categories in business mode (then every item of the sentence but a transfer carries the business). A part whose query fails is left empty. The pure half
  (`api/lib/understanding/reading-context.ts#assembleContext`) has no database, so the engine imports only that.
  `toPromptContext` writes it into the prompt; with `understanding_context_focus` on (off until measured, decision
  0065) it keeps only the commitments and taught words the sentence names, by name in any spelling
  (`api/lib/names/name-key.ts`) or by the commitment's kind word, instead of all of them.
- `api/lib/understanding/routes.ts#resolveUnderstandingRoutes`: the admin's `classification` models for the plan, in
  the console's order (Free's own once the admin gave it some, else Pro's), then the built-in providers that have a
  key, with up to three Gemini keys (`ai_api_key`, `ai_api_key_2`, `ai_api_key_3`). A voice note's length is measured from its own frames (`api/lib/audio-length.ts`: m4a, Ogg Opus, AAC, MP3 and WAV; a file whose length cannot be read is refused, and what follows the last readable frame counts as sound), held to the plan's seconds (`api/lib/voice-intake-gate.ts`), and only then transcribed by the console's speech settings (`api/services/recording/speech.ts`, `api/lib/speech-routes.ts#resolveSpeechRoutes`); the phone's own figure is not used.
- `api/lib/understanding/pace.ts#pacedChain`: keeps recordings inside what each provider's project takes a minute, as the
  admin wrote it in `understanding_tokens_per_minute` ("gemini=4000000, openai=2000000"). A recording takes its tokens
  from the first provider in the console's order with room in the last minute (counted in Redis for all servers), waits
  up to five seconds for room, then goes to a provider with no written number. With no number for the first provider the
  chain runs as it is. «إعدادات الفهم» shows each allowance beside the last minute's use (`adminConsole.readingPace`).
- `api/lib/understanding/engine.ts#understand`: one chain call with the static prompt and the schema, `parseReply`,
  the guard, the policy, and the references resolved to ids. An unreadable reply is asked again on the routes that
  remain; when nothing answers it throws `UnderstandingUnavailableError` and never falls back to a local guess.
  Empty or over-long text is answered without a model. The engine does no database work and no budget check: its
  caller admits the call and records it.
### Behind the entry points

- `ai.parseExpense` and `ai.parseVoiceExpense` call `api/services/recording/read-sentence.ts#readSentence`: admission
  (the plan's parse switch, the daily limit (0 = none) and the token budget, for voice as for text; a reading reserves its whole
  prompt per route, `readingRouteTokens`, and the console shows what that leaves of each plan's tokens) while the settings and
  `loadReadingContext` load; `understand`; the cost recorded as every parse records it; one slim
  `classification_logs` row whose `finalResult` holds the items with their reading; and, for a question, one
  `pending_clarifications` row found by its own insert id. When no provider can read the sentence the person is
  told to try again shortly and nothing is guessed. `api/services/recording/items.ts#toParsedItems` maps events to
  the items the apps read: the stored category names from the bridge, a date only when the sentence named one (keeping
  the real timestamp when that day is today, and noon UTC for earlier days, as receipt saves also do), the matched
  wallet name (`walletName`) when the reading resolved a wallet, the person and relation, and an optional `reading` (v2 ids, kind, flow, commitment and wallet ids, flags).
- `expense.create` and `expense.batchCreate`: an item saved with its `classificationLogId` is matched to its reading
  in the user's own log row (`api/services/recording/saved-reading.ts#readingItemFor`: the only item, or the item with its server-issued id when supplied, or for older clients the one
  item with the same amount). When the person kept the reading's category, subcategory and type, the row gets the
  reading's ledger kind, its wallet when none was sent, its purpose ids, and the mark `asRead` in `parsed_metadata` (the
  reading itself only when the purpose columns say something else). A `reading` a client sends is
  dropped: only the log's is used. Both procedures also accept an optional `receiptMeta` (`contracts/receipts.ts#receiptMetaSchema`)
  and persist the structured receipt summary and line items under `parsed_metadata.receipt`.
- The review card: the person may change an item's amount, category, person or date, or leave an item out, before saving
  (the Flutter app's `ReviewSheet` in `mobile/app/lib/src/features/ledger/record_flow.dart`, as the web's review card).
  A named person is linked to a contact on save even when no relationship was stated.
  A changed category is learned after the save by `learnFromReview`; a chosen purpose is compared and learned by its
  stored filing (`reviewedFiling` in `api/expense-router.ts`), whatever display names the client sent. For Receipt Engine
  v2 responses (`receiptV2`), the Flutter app opens `ReceiptReviewSheet`
  (`mobile/app/lib/src/features/ledger/receipts/receipt_review_sheet.dart`) with a smart default mode (`single` for
  utility bills, payment slips, and single-category receipts; `by_category` for mixed baskets), a one-tap mode switcher
  (`single` / `by_category` / `itemized`), printed-vs-today date toggle, warnings banner, and row editing, saving
  through the outbox with `receiptMeta` so the transaction detail screen displays the itemized receipt breakdown; older
  payloads keep `ReviewSheet`.
- Commitments: `matchSavedExpenses` uses the saved item's own quoted clause when one exists. The model's
  proposed commitment can trigger a question when its amount fits. Automatic linking needs independent
  evidence from the payment and the checks in decision 0051. A multi-item reading contributes evidence from
  the matched item only.
- `expense.answerClarification`: a missing detail is added to the sentence. An EGP restatement or a corrected proposal replaces the sentence. A clean reading saves once. A supported review lists the entries and waits for a yes: any plain agreement («احفظ», «تمام», «نعم», "save": `api/services/recording/agreement.ts`) saves the stored entries without a second reading, and the Flutter sheet shows them with a save button. A reply that holds no entry changes nothing: the sentence, its entries and the question stay (`noEntryInAnswer`), and what the reader asked about that reply, such as the amount in pounds, is shown with them (`answerQuestion`). A contradiction asks for a fresh statement, and the answer replaces the original words. Older flagged proposals that contradict financial evidence also require a new reading.
- An answer to a clarification opened by the former reader goes through the same service, preserving prior
  relationship answers. A historical classification log without a reading stays a historical filing.


`understanding_prompt_detail=compact` sends a shorter system prompt (subcategory ids without their wording, fewer
examples) and, beside the sentence, only the guide lines whose usual wording appears in it
(`api/lib/understanding/prompt.ts#hintsFor`), so the system prompt stays the same for everyone. The policy and guard limits are the `understanding_*` settings.
Because the system prompt is the same on every call, the engine asks each provider to bill it at its cached rate
(`promptCacheOf` in `api/lib/understanding/engine.ts`, from `understanding_prompt_cache` and
`understanding_prompt_cache_min_per_hour`; how each provider does it is in [AI providers](ai-platform.md#prompt-caching)).
Anything per request belongs in the user prompt: putting it in the system prompt turns the caching off.

Tests: `api/lib/understanding/understanding-core.test.ts`, `api/lib/understanding/engine.test.ts`,
`api/lib/understanding/context.test.ts`, `api/lib/understanding/routes.test.ts`, `api/lib/receipts/receipts.test.ts`,
`api/lib/receipt-image-parser.test.ts`, `api/services/recording/items.test.ts`,
`api/services/recording/read-sentence.test.ts`, `api/services/recording/saved-reading.test.ts`, the reading cases of
`api/services/coach/matcher.test.ts`, and on MySQL `tests/recording-reading.test.ts`. The labelled development sentences are
`api/qa/understanding/dev-set.json`; `npm run eval:understand` reads them through one named model at a
requests-per-minute limit and writes a report (the share of automatic saves that are wrong, questions, field
accuracy, tokens and time). `api/qa/understanding/replay.test.ts` sends a real model's recorded answers through the parser,
guard, policy, bridge and items against a frozen baseline, with no key or cost, and CI runs it
([decision 0099](../decisions/0099-recording-is-replayed-paced-and-watched.md)). The harness also runs on the locked set. Reports separate provider coverage, wrong automatic saves, errors across all labelled fields, and latency. For receipt images, `npm run eval:receipts` (`api/qa/receipts/run.ts`) evaluates any local folder of receipt photos for parsing success, warnings, latency, tokens, and USD/EGP cost.

## Known issues
Checked against the code; each one names where it lives.
1. **Gap.** Conversational corrections and references still need speaker-level acceptance data, particularly an
   omitted wallet or an ambiguous installment. A suspect amount with no number in the quoted clause is treated
   as missing. Explicit incoming purchase refunds and outgoing loan repayments that conflict with the reading
   require a fresh statement. This guard does not infer a missing counterparty, wallet or direction from a similar amount.
2. **Gap.** `expense.createCategory` and `expense.getCategoryList` have no caller in the web app (a
   corrected category is learned by `expense.update` through `recordCorrection`), and
   The website has no receipt capture. (People a recording names become contacts
   when the entry is saved, as for typed text; voice seconds are counted per Cairo calendar month, `voiceMonth` in
   `api/services/entitlements/voice.ts`.)
3. **Gap.** A doubt that only meaning reveals is still often not raised: on 2026-12-10 Gemini 3.5 Flash-Lite set no
   doubt on «حاسبت على القعدة 400» or «اديت يوسف 50 مصروف» (development set) with prompt 11, and such an event is saved
   when auto-save is on. The guard checks numbers, words and references, not whether a place or a name allows two
   purposes (`api/lib/understanding/guard.ts`); the prompt's rule 10 and its two examples are the only defence.

## Related systems
- [Money](money.md): lists, statistics, wallets, budgets, and the rollups these saves feed.
- [AI providers and usage limits](ai-platform.md): plan limits, budgets, routing, the provider chain and model names.
- [Reports, insights and the smart profile](insights.md): the contacts the reader uses.
- [Bank and wallet messages](bank-messages.md): native bank evidence and its post-save purpose question.
- [Admin console, support and growth tools](admin.md): the recording settings, reading sandbox and clarifications.
- [AI Center](ai-center.md): the assistant can also propose recording an expense.

A filing-only clause such as «سجلها في حساب مشروع ورشة النجارة» after a priced purchase is retained as a rejected instruction, not an incomplete financial event needing another amount. Real unpriced purchases or payments still require clarification. «للمحل» alone can name a merchant and never establishes that the user is recording in their own business ledger.


The classifier keeps its semantic transfer/investment output for compatibility. The shared writer converts it only after the cashflow-v1 cutover, using the explicit direction and storing the kind in its own columns; missing legacy transfer direction is refused rather than inferred from the amount.


Saved capture-purpose feedback edits the already stored row through the shared writer and does not run the entry
parse/save flow again. Lists can opt into fee grouping; existing clients retain ungrouped rows. This does not change
text/voice classification decisions or the explicit review of manually entered drafts.

On a fresh configuration, recording starts in review mode. Automated saving requires an explicit understanding_auto_save=true. The evaluation harness enables that policy for measurement. Under the understanding engine, amount evidence belongs to the quoted event. Unit prices, totals, contradicted dates, dropped events, repaired subcategories and incomplete personal context can require review. An explicitly foreign-currency reading asks for a restatement in Egyptian pounds before producing ledger items. The authenticated taxonomy.get query returns the versioned purpose labels. Flutter review receives these labels alongside the filing used by the ledger, the direction, date and reasons for review. Typed retries and transcribed voice drafts use the outbox.
The reading schema requires the person, their role and stated relationship, with empty values when nobody was named, and every event's quote and doubt. The prompt's examples are written with every required key, and a test holds the examples, the keys the prompt marks (always) and the schema's required list together. A proposed name missing from the sentence requires a fresh statement, except a name the model wrote in the other
script whose every word sounds like a word the user typed («طه» for "ta7a", `nameSaidInOtherScript`): that one is
shown first as a doubt about the person (`model_doubt:person`). Contact matching uses full names and aliases. A first name shared by multiple contacts cannot choose one contact for a payment. A contact whose saved relation cannot be the one the sentence states is not the person named: «محمد صاحبي» is not محمد the brother (`meansAnother`).

### Choosing a spending purpose

Both prompt profiles classify a supermarket bill with one total and unrelated products, or no product details, as groceries/supermarket. A purchase that names a purpose takes its specific leaf: chips at a kiosk are groceries/packaged_snacks, a supermarket detergent purchase is housing/supplies, and an order from a restaurant is dining even when eaten at home. When separate items state separate prices, each gets its own purpose. The classifier retains the basket total when it is the only price. Historical generic grocery corrections enter the reading context as groceries/supermarket. A historic grocery filing alone cannot establish a specific product.

### Independent purchases in one reading

The understanding reader gives each complete item its own server-issued id. The review card and Flutter outbox carry that id when saving, including after a retry. Saves match the owner's recorded items before applying their wallet, commitment or purpose. Clients that only send amounts still use the original unambiguous-match rule.

### What people change after an automatic save

An edit of the amount, type, direction, filing or day, or a deletion, within a day of an automatic save marks its reading once
(`noteAutoSavedChange` in `api/services/recording/auto-save-watch.ts`, called by `expense.update`, `expense.delete` and the
chat's undo). A reading whose caller asks for a yes whatever the decision (a live call, a chat message that asks to review:
`asksBeforeSaving` in the reading's trace) and the admin's trial are no automatic saves and are not counted. «الجودة» in the console counts the marked readings. The hourly `auto-save-watch` job compares the last 24
hours, from 100 automatic saves up, with two settings: at `understanding_auto_save_alert_percent` (6) the admins are told
once a day, and at `understanding_auto_save_stop_percent` (0, never) `understanding_auto_save` is turned off. Once an admin
turns it on again, the job counts only what was read since then.

When a compatible client requests partial booking, automatic saving is enabled and the only missing information is the price of independent purchases, the reader stores a plan in the owner's reading log. Overlapping quotes, missing context, other financial uncertainty or a shared commitment keep the reading together for review. The client persists the log id before requesting `expense.commitPartialReading`. Its transaction books the complete items, opens separate questions for the unpriced clauses and stores the result for replay. An answer continues with the pending clause. A global mismatch or a foreign currency requires a fresh statement for the whole reading.

A long entry with explicit sentence boundaries can be read in bounded pieces. The service budgets for each piece before calling the provider, retains the usage of earlier attempts on a failure, and checks the combined numbers and amounts. A complete combined proposal is shown for review. An unresolved part returns the whole entry to the user for clarification.

The understanding recorder checks a stable request key before buying speech or model work, and reserves the Cairo-month allowance before calling a provider using a single-row monthly/daily counter in `recording_usage_monthly` (maintained under the owner lock in `api/services/recording/admission.ts`, decision 0094), while legacy unreserved checks scan only today's logs via `cls_log_user_created_idx`. Personal recording token overrides live under `user_recording_token_limit_<type>_<id>` (separate from the general AI override), admin resets write a baseline under `user_recording_reset_<type>_<id>` subtracted for the rest of the Cairo month (and day for the daily floor), and refusals (`daily_recordings`, `monthly_recordings`, `recording_tokens`, `feature_parse`) record a `recording_refused` event in `user_analytics` for the admin console without masking the user-facing error. A retry of a completed request can reuse its reading. The reservation includes speech and the same output allowance for eligible Free and Pro recordings. Provider attempts without reliable usage can retain an estimated charge. The charge counts input the provider served from its cache at `recording_cached_token_weight` of its size (default 0.1, `chargeableTokens` in `api/services/recording/read-sentence.ts`); the reservation before the call assumes no cache.

The amount guard distinguishes definite spoken hundreds from references to water. A proposed item that overlaps explicitly reported speech requires a fresh statement, even when the amount and most other fields match.

### Recovering a recording after a lost reply

The owner and request key select the operation. A stored payload digest binds that key to the submitted text and
recording options or the audio and its intake options. A conflicting retry fails before another provider call. For older
text requests, the original log still verifies the text. Older audio requests can replay their completed reading.

The reading log, any new clarification and the replay result commit under the same pending lease. An expired worker
that has lost its lease cannot publish a question or log. When finalization fails, the known cost of the failed attempt
is still charged. A repeated identical answer to a resolved form clarification returns the original saved items.
An answer that changes the content of that resolved question returns a conflict and directs the user to edit the entry.

### Evidence required to confirm a proposal

The guard accounts for actual payment verbs and their amounts. Clear amount corrections such as «٥٠ لأ قصدي
١٥٠» remove the replaced amount from consideration. Arithmetic qualifies for review when the words support a
unit price and quantity or an explicit division. Unsupported computations, conflicting dates or directions,
incomplete groups and statements about events that did not happen ask for new evidence. The response contains
no ledger items while a fresh statement is required. A normal missing amount can still get its own question
while an independent, fully supported purchase is booked on a compatible client.

When a model correctly identifies a question, a future transaction or chatter with no action to finish, the app
gets an explanation without a pending record. Compatible clients (such as the Flutter app) may also pass
`skipRestatementClarification: true` on `ai.parseExpense` and `ai.parseVoiceExpense` so rejected statements
(`restateSentence: true`) return immediately with `askAbout` without opening a persistent `pending_clarifications`
row; older clients and other channels keep the default behavior. On the Flutter Record tab, unclear voice recordings
open an immediate recovery sheet (showing the heard transcript in memory only, with record-again, edit-words, or
dismiss), typed restatements stay in the composer for in-place editing, and waiting outbox items and server
clarifications unify into at most one compact card on the home screen (collapsing two or more entries into a sheet)
with undoable dismissal: a waiting sentence leaves the outbox at once, so nothing sends it while the undo shows, and
`expense.dismissClarification` is sent when the undo ends, even after the app was closed (`RemovalQueue`). Receipt Engine v2 verifies the printed total,
tax/service/discount breakdown, and written Arabic total (`تفقيط`) deterministically; when items do not reconcile
cleanly with the final total, it still returns the verified total for review with a warning, and the app says when lines were not read, while explicitly
foreign-currency receipts are rejected with a clear message naming the currency. The policy version is stored with the
prompt, taxonomy and model contract in each new reading.

### Outbox durability, retries and offline timestamps

- Recording admission (`api/services/recording/admission.ts`) only pauses a third retry of the same request key while
  billed attempts are still inside the active lease window; unbilled provider outages (such as 503) and retries after
  the window pass through under the same key. Attempts that end without a reading, and the speech behind them, take from
  the person's monthly tokens once a recording (`chargedOnce`), and a speech provider that answers with an HTTP error
  takes nothing; the AI ledger holds every call. "Still reading" conflicts carry `retryAfterSeconds`, lasting ones do not.
- `expense.create` and `expense.batchCreate` reject a repeated `clientRequestId` whose content differs from the saved
  row with `CONFLICT`, and `expense.byClientRequestIds` returns the owner's saved rows for a set of keys so the phone
  can reconcile an uncertain save before editing, deleting, or re-saving; `partialLogId` adds the rows a partial booking
  saved. When the reconciled entry names its person by name or no longer names one, `expense.update` with
  `relinkPerson` links them the way a save does.
- `ai.parseExpense`, `ai.parseVoiceExpense`, `expense.create` and `expense.batchCreate` accept an optional `recordedAt`
  timestamp (clamped to 30 days in the past and 5 minutes ahead by `resolveRecordedAt` in `api/lib/app-time.ts`) so
  entries queued offline use the time they were written for relative days ("today", "yesterday") and default dates. The time is kept with the reading log and its question, so
  partly booked items and answered questions are dated by it too; an answer is read as of that day (`asOf`), while a
  sentence written afresh names its days from today.
- Voice seconds are recorded in `voice_usage` only once `readSentence` succeeds; retries of a completed voice key replay
  the stored reading before charging again.
- In the Flutter app, each parsed item receives its own persistent `clientRequestId`, confirmed receipts go through the
  same outbox queue as typed entries. `setbackOf` in
  `mobile/app/lib/src/features/ledger/offline/outbox.dart` sorts a failed call by who waits: no answer
  (a refused certificate and a captive portal included) or an ended session holds everything; a busy provider or the
  daily limit holds only what still has to be read, so manual entries and receipts go on; a 500 or "still reading"
  holds that entry alone, which then goes after the others; any other refusal, monthly limits included, goes back to
  the person with the server's reason. After eight 500s on one reading the entry waits for the person.
- `Outbox.takeBack` is the one way out of the outbox for editing, deleting and clearing the list: an entry whose save
  was never answered is looked up on the server first, stays when the server cannot be asked, and is announced as saved
  with an undo when it is found.
- Finished voice audio is kept in a private `PendingVoiceStore` until the server answers, and is deleted on sign-out,
  when a dismissal can no longer be undone, or after 24 hours; an expired note stays in the list and says so. One
  refused on a monthly limit keeps its audio for that day. The mic reads `ai.getUserLimits` before it opens and asks
  again before it refuses.
- The manual record form includes an outgoing/incoming direction selector for transfers and investments, and
  `selectPurpose` defaults an investment without an explicit direction to outgoing before validating the purpose.
