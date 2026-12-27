# Decisions

Each file records one architecture decision: its context, the decision, and the consequences a contributor must live
with. Records are dated and never rewritten; when a decision changes, add a new record that supersedes the old one and
set the old one's status to "superseded by …".

A record explains why the code looks the way it does. What the code does today is in `docs/atlas/`.

| Record | Decision |
| --- | --- |
| [0001](0001-two-user-tables.md) | Two user tables; a user is the pair of id and type |
| [0002](0002-integrity-in-application-code.md) | No foreign keys; integrity lives in application code |
| [0003](0003-local-first-classification.md) | Local-first classification; a model only chooses categories |
| [0004](0004-commercial-module-scope.md) | Scope of the commercial (B2B) module |
| [0005](0005-provider-key-ring.md) | Provider keys: a key ring over the existing format, resealed on load |
| [0006](0006-gemini-model-chain.md) | Gemini models: a chain of served text models, and the plain Live model for calls |
| [0007](0007-plan-limits-are-admin-settings.md) | What each plan includes is an admin setting, not code |
| [0008](0008-money-movements-and-taxonomy.md) | Purpose before person, money movements as transfers, and one taxonomy |
| [0009](0009-bank-messages-over-the-limit.md) | Bank messages over the monthly limit are kept as suggestions (superseded) |
| [0010](0010-refunds-net-their-category.md) | A refund is spending coming back to its category |
| [0011](0011-embeddings-memory-not-classification.md) | Gemini embeddings serve memory search, not expense classification |
| [0012](0012-classification-without-embeddings.md) | Expense classification has no semantic (embedding) layer |
| [0013](0013-caching-as-one-system.md) | A cache is correct by its key, not by being cleared; one inventory of every cache |
| [0014](0014-migrations-build-the-schema.md) | The migrations build the schema: a guarded reconcile migration, `db:doctor`, and a CI check |
| [0015](0015-roles-before-categories.md) | Every number and every word gets its role before anything is classified |
| [0016](0016-voice-coach-profile.md) | (Superseded by 0073) The coach call: the live model reasons, the app computes and writes, behind a rollout |
| [0017](0017-ultra-thinking-mode.md) | (Superseded by 0073) Ultra Thinking: a mode the user switches to, on the extended model at LOW, off until qualified |
| [0018](0018-voice-production-boundaries.md) | Durable consent, distributed call ownership, recovery, memory forgetting and measured capacity |
| [0019](0019-verify-consent-speech-before-playback.md) | Complete draft previews and write receipts are verified before audio or captions are released |
| [0020](0020-optional-english-interface.md) | Optional English UI mode with Arabic source of truth and data stability |
| [0021](0021-native-viewport-no-zoom.md) | The installed app never zooms, like a native app: zoom locked in the viewport, 16px fields on phones |
| [0022](0022-flutter-mobile-app.md) | One Flutter app in `mobile/` on the same API, native code only where the platform demands it |
| [0023](0023-mobile-app-lock.md) | The mobile app lock: a 6-digit PIN checked by a phone-held key, biometrics bound to the Keystore or Keychain |
| [0024](0024-capture-catalog.md) | The capture catalog: banks, wallets and subscriptions are confirmed data the admin edits |
| [0025](0025-bank-message-model-through-admin-gateway.md) | Bank-message model calls go through the admin gateway, redacted, budgeted, switchable and capped in USD |
| [0026](0026-message-reader-before-the-model.md) | Code-first bank-message reader (superseded by 0049) |
| [0027](0027-one-ledger-writer.md) | One ledger writer: rows of `expenses` are added, changed and removed through `api/services/ledger-writer.ts` |
| [0028](0028-capture-intake-from-phones.md) | Device-token capture intake (confirmation requirement superseded by 0049) |
| [0029](0029-one-payment-one-event.md) | One payment, one event: captured signals are merged by rules that never merge on a guess |
| [0030](0030-capture-memory-and-recording-alone.md) | Capture memory and automatic recording (pair requirement superseded by 0049) |
| [0031](0031-capture-model-queue.md) | Capture model queue (model selection and ask-only behaviour superseded by 0049) |
| [0032](0032-capture-breaker-and-bulk-undo.md) | A bank whose recordings are taken back stops recording on its own, and the admin can undo a bank's recordings in bulk |
| [0033](0033-capture-access-and-ignore-lists.md) | Capture opens per platform and beta list, refuses old builds, caps phones and daily signals, and honours what the user ignores |
| [0034](0034-capture-care-for-the-user.md) | Capture looks after the user: phone health, the upgrade notice, wallet suggestions and deleting their data |
| [0035](0035-capture-merchants-alerts-timeline.md) | Capture merchant handling, alerts and support timeline (merchant handling superseded by 0049) |
| [0036](0036-google-sign-in-nonce.md) | Google sign-in from the app is bound to one sign-in by a nonce the app makes and the server spends once |
| [0037](0037-website-session-cookie-only.md) | The website's session is the HttpOnly cookie alone: the website never stores, reads or sends a token |
| [0038](0038-whatsapp-cloud-api.md) | WhatsApp goes through Meta's official Cloud API, every message through a persistent outbox |
| [0039](0039-clarifications-confirmation-vs-immediate-save.md) | Clarifications use optimistic immediate save with undo banner instead of blocking confirmation modals |
| [0040](0040-real-device-features.md) | Device features are real or hidden |
| [0041](0041-separate-admin-console.md) | The admin console is a site of its own in `admin/`, served by the API at `/admin` |
| [0042](0042-no-codes-until-store-offers.md) | Remove discount and referral code entry points until store offers can be honoured |
| [0043](0043-capture-evidence-before-automatic-recording.md) | Evidence-grounded capture contract (sms-v4 superseded by 0049) |
| [0044](0044-durable-capture-worker-and-admission.md) | Bind queued identity maps cryptographically and reserve capture-only costs and capacity before HTTP |
| [0045](0045-versioned-ledger-cashflow.md) | Versioned ledger cashflow (cutover procedure superseded by 0049) |
| [0046](0046-atomic-capture-bundles.md) | File a captured payment, its fee and its quota in one transaction, and keep later user edits |
| [0047](0047-post-save-feedback-and-explicit-wallet-semantics.md) | Optional purpose questions after saving, renewed automatic consent, and explicit wallet kinds |
| [0048](0048-direct-sms-samples-and-live-contract-fixes.md) | Direct SMS and consented samples (sms-v4 and switch defaults superseded by 0049) |
| [0049](0049-one-capture-path-model-decides.md) | One capture path: the phone sends on keywords, the model decides on labelled numbers, checks that read no words, everything complete recorded on its own |
| [0050](0050-backend-and-console-without-the-website.md) | The server serves the API and the admin console only; the website is parked, and the console has its own styles, kit and client |
| [0051](0051-commitments-ecosystem.md) | Installments, subscriptions, school fees, debts and gam3eyas are one commitments system with five shapes; a payment links on its own only when certain, else the person is asked |
| [0052](0052-understanding-engine.md) | A model reads a sentence into money events and the code verifies the reading with exact checks; taxonomy v2 is the purpose alone; no confidence numbers; stored names kept through a bridge for now |
| [0053](0053-ios-liquid-glass-flutter-unification.md) | Unify Android and iOS on Flutter with platform-adaptive iOS Liquid Glass (`ios_liquid_glass`) |
| [0054](0054-recording-items-and-purpose.md) | Recording item identity and stored spending purpose |
| [0055](0055-understanding-runtime.md) | Understanding is the recording engine on the shared API; the previous classifier stays in QA only |
| [0056](0056-recording-atomic-replay-and-followups.md) | Atomic recording replay, clarification digests, and durable commitment matching queue |
| [0057](0057-recording-evidence-before-confirmation.md) | Recording proposals require evidence for transaction, amount and movement before confirmation or auto-booking |
| [0058](0058-shared-capture-ledger-effects.md) | Shared ledger writer and durable commitment queue effects for captured and recorded payments |
| [0059](0059-prompt-caching-per-provider.md) | Each provider bills the recording reader's fixed instructions at its cached rate in its own way; a cache that costs to keep or write is used only once the prompt is busy |
| [0060](0060-capture-answers-with-the-outcome.md) | A bank message sent alone is read before the answer (up to 8 s) and answered with its result and where it stands; waits that are not the model's keep their attempts |
| [0061](0061-ready-made-iphone-shortcuts.md) | iPhones get one ready-made shortcut per word a bank writes, added from an iCloud link with its automation in two steps; a run proves the automation is on |
| [0062](0062-commitment-matching-fixes.md) | A payment pays the open month nearest it, a commitment's person is evidence not a requirement, a new price starts with the next date, and a price that moved by 15% at most still links |
| [0063](0063-accounts-and-own-moves.md) | A wallet names its bank, an unclear account is asked once and learned, a move between own accounts at two banks is paired and asked once, and a reversal takes its purchase back |
| [0064](0064-same-payment-typed-then-captured.md) | A bank message of the same amount as a payment the person typed within three days asks «دي نفس العملية؟» once; yes keeps the bank row with what the typed one knew |
| [0065](0065-one-name-key.md) | One spelling-proof consonant key for names across Arabic and Latin, used by the commitments matcher and capture's catalog; learning keeps naming words; passive phrasings pay a commitment; an optional focused context |
| [0066](0066-companies-commitments-are-paid-to.md) | The catalog holds the companies commitments are paid to (lines, installment companies, clubs, insurers) with logos, offered in the commitment form; a commitment can be made from a payment |
| [0067](0067-balances-move-and-a-quiet-record-tab.md) | A card's balance moves with the transactions after its last known balance, the same everywhere; bank messages leave the record tab for a six-second notice that opens the card; More keeps one row once capture runs |
| [0068](0068-a-card-says-which-messages-are-its.md) | A card says which bank messages are its own: the form asks who sends them, the last digits and a word only they carry; the word picks the wallet before the bank and digits; one iPhone shortcut per word stays, with the iOS 27 steps |
| [0069](0069-accounts-from-messages.md) | Accounts come from messages: the shortcuts pass the sender, a completed movement makes its account (never a way to pay), the choice works on sender keys and extra digits, a credit card keeps its position, withdrawals raise cash when chosen, and the iPhone is set up one step at a time |
| [0070](0070-the-reading-always-says-its-quote-and-doubt.md) | The reading always says its quote and its doubt: `q` ("*" for the whole sentence) and `db` ("none") are required like the person, the prompt marks the required keys and its examples carry them, three examples added for doubts of meaning and family money |
| [0071](0071-memory-sections-and-caps.md) | Memory has sections with caps: profile, threads, boundaries, call episodes folded into monthly digests, notes; three columns on `ai_memory_items`; caps enforced at every write, a nightly pass for what time does; payday and income belong to the profile; a character-budgeted brief and `recallMemory` for the call |
| [0072](0072-market-data-service.md) | A market data service for the voice advisor: facts with a source and a time, grounded or computed or labelled reference, one shared cache, quotas and a budget before each model call, information only (FRA 57/2024) |
| [0073](0073-voice-v3-advisor-on-gemini-4-live.md) | The voice call is one advisor on gemini-4-live at MINIMAL, deep thinking by an analyst per question, tool answers held until the line ends, plan limits and per-user exceptions from the admin, one key per workload |
| [0074](0074-one-brand-resolver.md) | One brand resolver: a commitment named any way (split, spelled-out letters, a typo, a product, either script) reaches the same catalog entry in the call, new commitments, the matcher, the AI Center and the phone search; admin aliases on the catalog; a tie links nothing; no model cost |
| [0075](0075-voice-context-cost.md) | The voice call pays only for the context it needs: a shorter instruction with every rule kept (after the live eval), a window of the fixed text plus a fixed room for the conversation, each response's context in the call's trace, and renewal to a fresh session at a quiet moment, off until measured |
| [0076](0076-voice-v4-egyptian-advisor.md) | The call speaks like an Egyptian friend who knows money: the voice written in Egyptian with the words it never uses, nothing said before a fast tool, a figure with its meaning, short read-backs, and an evaluation that scores speech and measures a spoken minute |
| [0077](0077-one-assistant-for-chat-and-whatsapp.md) | The chat and WhatsApp are one assistant on the call's tools: any admin-routed model, streamed and cached; figures written from fact refs and unbacked ones held back mid-stream; a clear recording saved at once with a receipt and undo; plan limits and a monthly AI budget before cost |
| [0078](0078-the-assistant-on-whatsapp.md) | The assistant answers on WhatsApp for linked accounts: linked by a code from the app, messages kept in whatsapp_inbound and drained per person, one reply a batch, buttons with no model, voice notes and receipt photos through the app's procedures, ✅ and a push for a recording, typing pace, every sent message measured |
| [0079](0079-reports-when-each-month-closes.md) | The WhatsApp report goes out when each person's own month closes (payday or the 1st), hourly inside Cairo daytime, once per month, figures from the ledger with no model; a year of a paid plan gets a yearly report on its anniversary |
| [0080](0080-agent-model-selection.md) | Default agent model selection (`gemini-3.1-flash-lite`, fallback `gemini-3.5-flash-lite`) from live multi-provider evaluation: 100% pass, 100% number safety, 1.3s p50, 22.34 EGP per 300 turns |
| [0081](0081-chat-model-and-conversation-eval.md) | The chat and WhatsApp run on `gemini-3.5-flash-lite` (falling back to 3.1 Flash Lite, then 3.8 Flash), and the assistant is judged on whole conversations: six scripted scenarios through the phone's own path, checked by code and scored by a judge model on the eight criteria of the owner's review |
| [0082](0082-receipt-engine-v2.md) | Receipt Engine v2: single-call multimodal extraction through `api/lib/llm-router.ts`, high-RPD `gemini-3.5-flash-lite` default chain, deterministic accounting/tafqeet verification, foreign-currency rejection, and smart split UX (`ReceiptReviewSheet`) |
| [0083](0083-typed-loans-to-new-people-save.md) | A typed loan to someone new saves and adds the person; shown first only when nobody is named, the name was spoken, or it may be one of the user's people in the other script |
| [0084](0084-cards-that-are-not-mine.md) | A card that is not mine: ignore rules name the sender with the digits, a phrase or the whole sender; digits drop a message only when the movement is that card's, so money sent to or received from it stays the person's; «مش بتاعي» on the account, the transaction and the settings asks once whether to remove what was recorded; each rule counts what it hid |
| [0085](0085-loji-and-hazem.md) | Two assistants, Loji and Hazem: one brain, rules and memory, each with its own voice and character; the person chooses once and switches by Settings or by words; a character replaces words instead of adding them (cost at most +3%); laughter allowed, never asked for; never claims to be human |
| [0086](0086-voice-project-pool.md) | Live calls run on a pool of Google projects: a call goes to the project with the most free seats (5 a project, Google refuses the 8th session) and stays there; each project meters its new input tokens a minute and takes no new call past 80%, because passing the limit closes live calls; a quota refusal pauses the project and moves the call |
| [0087](0087-free-project-calls-and-busy-lines.md) | A call a project refuses moves to another with its history instead of ending; a full line says how long and can notify once; the admin sees refusals, a suggested size and refused keys; dollar caps rest on free projects; what Google may do with a call is told by the privacy policy, not a screen before the call |
| [0088](0088-the-interface-language-is-the-whole-language.md) | In the mobile app the interface language is the whole language: categories, server messages and the assistant's answers follow it; stored data and a person's own words never change; `x-app-language` on every request, Arabic without it; the live voice stays Egyptian |
| [0089](0089-pool-scales-and-tells-what-fails.md) | The call pool's capacity is the sum of its projects; calls spread by share and avoid a project that fails; any failure moves the call; the admin is told at once which key failed, how and what to do, by a bell on every console page |
| [0090](0090-the-model-says-whose-number-it-is.md) | The model says which number of a bank message is the person's own card or account (`ownAccount`, sms-v6), and sees hidden numbers under a neutral name; the code only checks the number exists and is not money, so new banks and wording need no code |
| [0091](0091-suggested-questions-are-answered-by-code.md) | The chat opens with four questions chosen from the person's own records, and code writes their whole answers (instant, both languages); the same question in other words matches a closed list, `explore_entries` answers any question about the entries, next questions follow the answer (WhatsApp: buttons), an alert is told once in three days, WhatsApp's own words follow the app's language |
| [0092](0092-the-app-starts-afresh-for-each-account.md) | The mobile app starts a new scope of providers for each account, so nothing one person loaded reaches the next on the same phone; what is on disk names its account; a deletion is in the phone's file before its undo is offered and is sent when the undo ends; an undo notice leaves by itself |
| [0093](0093-one-balance-per-person.md) | One balance per person: the ledger's loans plus the part of each debt commitment no entry carries, computed and never stored as money. What is due, paid and left always comes from a commitment's whole schedule and its settlements; "I paid it" shows the payments already recorded before recording one; a guess is never filed; a person's name is kept whole, and deleting someone with loans archives them |
| [0094](0094-ledger-clustered-layout-and-bounded-reads.md) | Clustered ledger layout, indexed fee links, and bounded reads: `expenses` clusters on `(user_id, user_type, date, id)` with `id` unique on its own, drops unused indexes, links fees via `parent_expense_id`, pages lists by `(date, id)`, bounds search to a date window with a three-tap month picker, and serves recording familiarity and monthly usage from `user_purpose_counts` and `recording_usage_monthly` |
| [0095](0095-what-an-entry-is-lives-in-columns.md) | What an entry is lives in columns, and totals are read by index |
| [0096](0096-ai-reads-only-after-a-yes.md) | Nothing a person writes, says, photographs or asks reaches an AI company before their yes, kept with its version and date and checked by the server; the policy, the terms and deleting an account are public pages of the API; on Android the phone itself drops people's messages and asks about unknown senders |
| [0097](0097-a-way-to-pay-is-not-a-second-bank.md) | InstaPay's message and the bank's are one payment on proof (reference, account, person) and a question without it; only a number after a reference word is a reference; an app's notification posted again is not recorded twice; a one-time code is known by what names the number |
| [0098](0098-the-app-asks-what-changed.md) | Opening the app asks for each thing once; coming back asks one small question that carries the version of the person's records and loads them only when it moved; a save says what it did; bank messages are asked for when the phone caught one; a balance given long ago keeps its older part; the wait for the database is shared between accounts |
| [0099](0099-recording-is-replayed-paced-and-watched.md) | CI replays a real model's recorded answers through the live reader against a frozen baseline; known traps are shown before saving whatever the model; recordings are spread and briefly held inside each provider's tokens a minute; edits and deletions within a day of an automatic save are counted, and the admins are told |
| [0100](0100-staff-second-step.md) | Staff accounts enroll an RFC 6238 TOTP authenticator app with eight one-time recovery codes, open the console via a short `sessions.staff_until` window, support an optional `ADMIN_ALLOWED_IPS` allowlist, and always keep at least one admin |
| [0103](0103-one-arabic-folding-and-person-matching.md) | One Arabic folding module (`contracts/arabic-text.ts` and its Dart twin `mobile/app/lib/src/core/arabic_text.dart`) held to shared fixtures, and one whole-name contact matcher (`api/lib/names/contact-name.ts`) shared across saving, totals, and voice/chat lookups |
