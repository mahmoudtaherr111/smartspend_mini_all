# Admin console, support and growth tools

The admin console of the phone apps at `/admin` (people and plans, support tickets, subscriptions, AI connectors,
models and costs, bank messages, the learned dictionary, notifications, WhatsApp, ads, settings and the audit log), the
support tickets users open from the app, the ads shown in the app, the SEO metadata of the parked website's public pages
and the usage events the app records.

- Facts generated from the code, with diagrams: [docs/atlas/systems/admin.md](../atlas/systems/admin.md)
- The same story for readers who do not read code: [docs/ar/systems/admin.md](../ar/systems/admin.md)
- Folder rules while editing: `api/AGENTS.md`

## The console (admin/)
There is one admin console, and it is a site of its own ([decision 0041](../decisions/0041-separate-admin-console.md)):
`admin/`, built to `dist/admin` and served by `api/boot.ts` at `/admin` (`/admin` redirects to `/admin/`, every path
under it opens the console's page, `no-store` and `noindex`). It runs the product the phone apps (`mobile/`) use; the
website in `src/` is parked (decision 0050) and the console uses none of it: no code, no stylesheet, no Tailwind
config (`admin/tailwind.config.cjs` carries the product's theme itself), no build step.
- Where it runs: `npm run dev` (Vite with the API from `api/boot.ts` and the voice WebSocket mounted) serves it at
  `http://localhost:3000/admin/`, and through the phone test tunnel at `APP_URL` + `/admin/`; in production `dist/boot.js`
  serves the build at `/admin/` on the API's own host. `npm run backend:dev` and `backend:start` (`api/server.ts`) run
  the API alone, without the console, so `/admin/` answers 404 there.
- The website keeps a redirect: an admin who opens `/admin` inside it is sent to `/admin/`, the console (`src/App.tsx`),
  and its service worker leaves `/admin/` to the server. It holds no admin screen.
- `admin/src/App.tsx` asks `staffAccess.status` (`staffDoorProcedure`); signed-out visitors and non-staff see the
  sign-in page (Google `/api/auth/google/start?next=/admin/` or phone+password), and signed-in staff complete an
  authenticator-app second step (`api/staff-access-router.ts`, [decision 0100](../decisions/0100-staff-second-step.md))
  before the console opens for `STAFF_SESSION_HOURS` (8 hours by default). Enrollment keeps one-time recovery codes
  visible until the staff member explicitly acknowledges saving them, an expired console window returns immediately to
  the second-step prompt, and when `ADMIN_ALLOWED_IPS` is configured, `/admin` and all staff procedures answer only from
  those addresses or ranges (showing a dedicated network message otherwise).
- The side list (`GROUPS` in `admin/src/shell/Shell.tsx`) puts the pages in seven groups, each page a short label with
  its hint on hover: «النهارده»; الناس («الحسابات», «الدعم»); التسجيلات («الجمل», «رسايل البنوك», «القاموس
  والأسئلة»); الذكاء والتكلفة («النداءات», «الموديلات», «الموصلات والمفاتيح»); الفلوس والباقات; النمو والتواصل; and
  النظام («التشغيل», «حالة السيرفر», «سجل الأدمن», «كل الإعدادات»). Every page keeps its address. A moderator sees
  «الدعم» only.
- «النهارده» (`admin/src/pages/Today.tsx`, `adminConsole.today`): who recorded today, yesterday and this week (counted from
  `recording_activity_daily` by Cairo recording day, not `expense_daily_rollups` or transaction dates), sign-ups, the share of
  last week's recorders who came back, today's three AI cost figures each against its own daily cap (general AI from `generalCostUsdSince` vs `ai_daily_cost_cap_usd`, bank messages from `capture_ai_days` vs `capture_ai_daily_cost_cap_usd` — returning `null` with a configuration warning when unreadable instead of treating it as unlimited, and live voice calls from `voiceCostUsdSince` vs `voice_daily_global_cost_cap_usd`), active store subscriptions, open tickets
  and the oldest one's age, AI calls and failures in the last hour (counted by `outcome` as well as HTTP status, with a link to `/ai/calls`), unpriced AI calls in the last day (with a link to `/ai/setup`), unresolved key errors (counted via `resolved = false` on `api_key_errors_resolved_idx`, with a link to `/ai/connectors`), and a real check of the
  database and Redis. The heavy aggregate counts are cached for 60 seconds (`admin:today`, cleared when key errors are logged or resolved), while `activeStoreSubs`, the daily caps, and database/Redis health checks are read live on every call. `adminConsole.today` also returns `recordingRefusalsDay` (smart-recording refusals for the current Cairo day from `user_analytics`, broken down by reason). A count that fails reads as unknown, never as 0. «محتاج تدخلك» lists only what needs action, and the page polls every 5 minutes without polling hidden tabs or refetching on window focus (`admin/src/main.tsx`).
- «الناس» (`admin/src/pages/People.tsx`, `adminConsole.searchPeople`) finds a person by name, phone or email across Google
  and phone accounts, newest first, 50 at a time with «هات كمان», with filters by role (the whole team, admins, support)
  and plan. A number typed in Arabic digits, with spaces or dashes, with the country code, or with the hidden marks a paste carries finds the same account
  (`phoneSearchText`). It downloads everyone as CSV or JSON, the same columns on every row, after a warning that it is personal
  data (`POST /api/admin/export/users?format=csv|json`, streamed directly over HTTP with staff second-step, network and
  rate-limit checks, writing `EXPORT_ALL_USERS` to the audit log; `export.allUsers` remains available for programmatic callers). A person's page (`admin/src/pages/Person.tsx`, `adminConsole.person`) shows their numbers this
  month, their general AI tokens this Cairo month against the plan's or their own limit (`used / limit`, read from the
  ledger by `getMonthlyGeneralUsage`, recordings, bank messages and the live call left out), their AI use this Cairo
  month by purpose and model (`adminConsole.personUsage`: calls, failures, input, cached and output tokens and the
  recorded cost, with links to their sentences and their calls), their last 20 operations and last 10 AI calls with tokens and cost, their devices (platform read from the
  user agent) with a sign-out per device, store subscriptions (highlighting an active store subscription, refusing manual downgrades below it in `admin.updateUserPlanV2`, and explaining that the store controls the plan until it ends), manual `pro_subscriptions` grants, bank-message capture state via `captureAdmin.timeline` (devices and health state, consents, quota, recent events and model jobs without message text), active blockers (`blockedReasons`), recent recording refusals, and tickets; plan (with a selectable grant duration in days for `pro`/`ultra` and an option to clear personal token overrides via `clearTokenOverrides`), role, separate removable monthly token limits for general AI (`scope: "general"`) and smart recording (`scope: "recording"`) through `admin.setUserTokenLimit` (passing `null` removes the override back to the plan limit), resetting AI usage (resets both general AI usage and smart-recording daily/monthly counters and tokens; [AI providers](ai-platform.md#budgets-and-limits)) and deleting go through the existing admin procedures after a confirmation that says what will happen, and making someone an admin or deleting asks for a typed word.
- «النداءات» (`admin/src/pages/AiCalls.tsx`, `adminConsole.aiCalls`) lists every row of the cost ledger (including failed and timed-out attempts by `outcome`, and unpriced calls marked `priced: false`) with
  who, what for, provider and model, tokens each way and the cost, filters by period, purpose, model (a click on the
  model's line), person (`?person=local:31`, from a person's page) and failures, totals by purpose and by model with
  average latency, opens one call's token anatomy (system prompt, memory, history, user input, tools, cached and
  thinking tokens), and links to «الفلوس» for monthly cost history beyond 90 days. Every channel the ledger writes has a label (`CHANNEL` in `admin/src/ui/words.ts`).
- «الجمل» (`admin/src/pages/Classifications.tsx`, `adminConsole.classifications`) has four tabs (`?tab=`). The
  first lists every typed or spoken sentence (from `classification_logs`, 30 a page, filters by period up to 90 days,
  outcome, text or voice, part of the model id and person): the items with their category, the decision, whether the
  person corrected it, and what reading it took, from the trace its log keeps for 30 days (`readingUsage`): input,
  cached and output tokens, the speech tokens of a voice note, and each model call with its provider and model,
  answer or failure kind, latency and tokens, priced at the model's current rates (`costAtRates`; an unpriced model
  says so). A reason per item shows only for logs of the retired pipeline, which stored one. A failed reading has no
  log, so it is not listed; its calls are in «النداءات». The other tabs (`admin/src/pages/ClassificationTools.tsx`):
  «الجودة», the quality of the
  period beside the one before (`admin.getClassificationQuality`: saved on its own, the silent mistakes — saved on its
  own and changed later —, review, questions and the time; for the live reader also the entries
  saved without asking that were edited or deleted within a day, `adminConsole.understandingQuality`), and «جرّب جملة», which sends a
  sentence through `ai.parseExpense` as the admin with `skipClarification`, so nothing is saved and no question is left. An admin who has not said yes to AI reading is asked
  there first ([accounts](accounts.md#the-yes-to-ai-reading-and-the-public-pages)).
- «الموصلات» (`admin/src/pages/Connectors.tsx`) adds a provider from a short list of known services (Claude first,
  then Gemini, OpenRouter, Groq, DeepSeek, Fireworks, NVIDIA) or any OpenAI-compatible address after testing the key
  (`admin.validateApiKey`, which lists the models the key reaches; adding another key for the same service automatically numbers its slug such as `gemini-2`, keeping room for `-<n>` inside the 50-character slug limit), pauses, re-keys, checks the health of all
  (`admin.checkProviderHealth`) and removes them, shows each provider's models, purposes and prices (without the retired default/reserve label), and lists
  unresolved key errors recorded by the router on auth and billing/quota failures (at most one unresolved row per connector slug per hour; resolving an error clears the throttle so a later failure is recorded right away).
- «إعداد الذكاء» (`admin/src/pages/ai/`, `aiSetup.*` in `api/ai-setup-router.ts`): «الوظايف» shows, for each purpose
  and plan, the models in the order the server asks them (the first answers, the next takes over), what answers when
  there is none (the server's Gemini key, or a red line when there is no key either), moves a model up or down
  (`aiSetup.reorder`, one order shared by every purpose) and calls a model once for real (`aiSetup.test`: the reply, the
  time and the cost, or the failure in words). «الموديلات» lists each connector's models, adds one from the list the
  connector's saved key reaches (`aiSetup.discover`) with the published price filled in, edits its purposes, plans,
  price and switch (`aiSetup.saveModel`, which refuses activating a model with both input and output prices set to zero) and removes it (`aiSetup.removeModel`). «تحويل الصوت لكلام» sets the voice-note
  model per plan and its fallback, and «مفاتيح السيرفر» the server's own keys, both through `admin.updateSettings`. The
  previous screen's RAG fields and processing mode were dropped: nothing reads them.
- «النمو» (`admin/src/pages/Growth.tsx`, `adminConsole.growth`, cached 5 minutes per Cairo day and window): per Cairo day, who recorded and who signed up; the
  share of new accounts that recorded on their signup Cairo day or the next Cairo day (checked via chunked `recording_activity_daily` lookups anchored at Cairo start-of-day + 36h so DST fall-back never shrinks the window); weekly cohorts of the last six weeks bucketed by Cairo calendar days and the share of each
  that recorded in each later Cairo week; how operations were recorded (`growth.sources` returns exact `SUM(cnt)` totals by source from `recording_source_daily`, not a sample); people per platform in the last 7 days
  and the mobile versions in use, from the `app_seen` events `noteAppSeen` (`api/lib/client-platform.ts`) writes once
  per person per Cairo day from `authedProcedure`, read from the app's user agent
  (`SmartSpend-Mobile (android; production; 1.4.0)`), kept 30 days like other usage events; store subscriptions by
  store and status. Pre-existing databases need a one-time backfill to populate the new Class C tables (`recording_activity_daily`, `recording_source_daily`) for historical days.
- The retention query names the outer table in full inside its `EXISTS` subquery over `recording_activity_daily`, and activation/cohorts compute Cairo days in application code from chunked `recording_activity_daily` lookups instead of correlated subqueries or UTC `DATE()`.
- «الدعم» (`admin/src/pages/Support.tsx`): the oldest waiting ticket first, how long each has waited, the person's
  message and any reply, and the reply box, 50 at a time with «هات كمان»; `support.listAll` orders the waiting ones from
  the oldest and every other view from the newest, and filters «اللي معايا» itself, so both reach every ticket; `support.listAll` and `support.respond` take `moderatorProcedure`, so
  support moderators answer tickets and land on this page, while every other page stays with admins. Ticket owners can
  append a follow-up on non-closed tickets with `support.followUp` (using a language-neutral `---` separator, keeping
  earlier replies and reopening the ticket; closed tickets are rejected), and `support.respond` appends new replies
  (capped at 5,000 characters per reply) instead of overwriting earlier ones; both `support.followUp` and
  `support.respond` cap the accumulated UTF-8 text at 60,000 bytes before writing, and `support.create` trims input and
  enforces minimum subject (3) and message (10) lengths with translated validation messages. An admin also
  closes a ticket (`support.close`, which refuses anyone but the ticket's owner or an admin).
- «التشغيل» (`admin/src/pages/Operations.tsx`): the AI switches, the daily cost cap with what the active accounts would need of it (`adminConsole.aiCeilings`, kept ten minutes), and the mobile versions and store
  links, saved through `admin.updateSettings` from a bar that appears with the count of unsaved changes (and a
  warning before leaving the page with them). The oldest version allowed (`mobile_min_version_android`, `_ios`) must be
  three numbers and no newer than the newest version anyone used in the last 7 days (with nobody seen yet, any version
  is taken, and the question before saving says the number cannot be checked), and before saving one the console asks, saying how many of those phones it stops
  (`adminConsole.minVersionImpact`, `admin/src/ui/VersionGuard.tsx`); the background jobs (`adminConsole.jobs`, `admin/src/pages/Jobs.tsx`):
  each job in words with how often it runs, its last run and how long it took or the error's class, its last success,
  its runs and failures in the last day, the late and failing ones first ([platform](platform.md#jobs)); and the last
  30 entries of the audit log in plain words. A settings change is logged and shown with each key's value before and
  after; a secret is only named as changed.
- «الفلوس» (`admin/src/pages/Money.tsx`, `adminConsole.money`): a monthly revenue estimate from the list
  prices in `contracts/plans.ts` (yearly divided by 12) over the store subscriptions a person is paying in now (active or
  in grace within 48 hours of their end date, or cancelled and not yet ended: the states and margin of `grantsAccess`, the
  same count «النهارده» shows), before the store's share; a monthly economics table (`adminConsole.monthlyEconomics`, up to 24 Cairo months) putting estimated revenue beside total and per-channel AI cost (from `ai_cost_monthly` rollups plus unrolled `ai_token_ledgers` rows without double-counting), billable WhatsApp messages, active recorders, and AI cost per active person; active subscriptions by store plus active manual grants; subscriptions started this month and those
  that expired or were refunded this month; switches for the Google Play (`store_google_play_enabled`) and App Store (`store_app_store_enabled`) mobile billing gateways alongside their server credential readiness (`gateways`) and `usd_to_egp_rate`; the latest 40 store subscriptions, the latest 20 manual/web `pro_subscriptions` rows, and the latest 20 store webhook events (`store_events`).
- «الباقات والحدود» (`admin/src/pages/plans/`): one table per kind of setting, a row per setting and a column per plan
  (`PlanMatrix`), saved with the save bar through `admin.updateSettings`. «المميزات»: AI parsing (`<plan>_ai_parse`, turning it off stops sentence recording by text and voice after confirming how many accounts are on that plan via `adminConsole.planCounts`), the AI monthly report (`<plan>_ai_analysis`, while deterministic month comparisons and yearly summaries stay available), the chat (`chatbot_enabled_<plan>`) and the switches of
  `contracts/plan-features.ts` (including `feature_ads_<plan>`). «الحدود»: monthly tokens, daily parses, the reply caps of parsing, chat, receipts,
  goals and business category suggestions (`business_max_tokens_<plan>`), AI calls a minute, voice-note seconds a month and per note, the wait between monthly analyses and their length,
  active goals, active commitments, offline items, payments recorded from bank messages and the phones that may send them.
  «إعداد الذكاء» (`aiSetup.overview`) also lists receipts (`ocr`, any multimodal provider reads the image; the built-in
  Gemini fallback starts at `gemini-3.5-flash-lite`), goal analysis and
  business suggestions as purposes, each with the default model its feature falls back to. It shows, for classification, the server's own providers that follow the admin's
  models or answer without them, and says when Free uses Pro's models because it has none of its own.
  Under the AI limits, «التوكنز دي تكفي كام تسجيل ذكي؟» (`admin/src/pages/plans/RecordingReach.tsx`, `adminConsole.recordingReach`)
  turns each plan's monthly recording tokens into a number of recordings as the admin types, and says when they end
  before the plan's monthly recording limit and how many tokens would cover it: a reading starts only when what is left
  covers one reading's reservation (`api/services/recording/read-sentence.ts#ordinaryReadingReserve`, with the saved
  prompt detail and the plan's reply cap) and is then charged what it used, the average of the last 30 days' finished
  recordings (`api/services/usual-costs.ts#averageRecordingTokens`) once there are 20 of them, else the
  reservation itself. «المكالمة
  الصوتية»: the kill switch, per plan whether calls are on, minutes a month, the longest call, the daily cost cap, «تفكير
  أعمق» and the model; the call, coach, thinking-tool, price-tool and memory models; the coach's rollout and test
  accounts; the capacity caps; and `voice.adminStats` for the last day, 7 or 30 days, with no word said in a call.
- «رسايل البنوك» (`admin/src/pages/bank/`): «جرّب رسالة» sends a typed or example message through capture into the
  admin's own ledger and shows what the user meets (the phone's notice, then the row in the app's list, with the details
  behind it); «الأرقام» per bank and kind over 1, 7 or 30 days with the undo and user-correction rate, the banks the breaker stopped with a button that lets one
  go, the model's queue with a button that reads again what was given up, and the bulk undo of one bank's recordings (`captureAdmin.bulkUndo`), counted first (reporting how many user-corrected rows stay untouched), confirmed with a typed word, drained in 500-row batches with progress, and sending one in-app notification per affected user; the banks and
  wallets (each bank with a per-bank pause switch through `captureAdmin.setSourcePaused`) and the subscriptions of the catalog, editable without a deploy; and capture's switches and limits (with a validated bank picker for `capture_paused_sources`)
  (`captureAdmin.*`, `admin.updateSettings`, [bank messages](bank-messages.md)). Admins also get in-app alerts when the
  breaker stops a bank, the model's queue waits more than five minutes, or 70% of the day's reading money is used.
- «القاموس والأسئلة» (`admin/src/pages/rules/Rules.tsx`): what the app learned from people (`admin.getLearnedRules`:
  the active rules their corrections left in `user_correction_rules`, then the words in `user_dictionaries`, 50 at a
  time), with the owner and a delete that makes the app read such a sentence afresh (`admin.deleteLearnedRule`; the
  words themselves stay out of the audit log); the same list for one person is on their page. And the
  questions the app asked about an unfinished sentence (`admin.getPendingClarifications`, paged newest-first with SQL counts and without `contextData`; unanswered questions older than 30 days are removed by data retention), closed as solved or left
  (`admin.resolveClarification`).
- «التواصل والإعلانات» (`admin/src/pages/comms/`): push notifications — send one now to everyone, a plan, one person
  or the admin's own devices («أنا (تجربة)»), with the phone's preview and a confirmation
  (`admin.sendInstantNotification`: kept and sent in the background, one key per message so a second press is the same one;
  a message is offers and news or a service notice
  ([notifications](notifications.md)); an English text is optional; `admin.getNotificationSends` lists the latest with how far each got; the device counts come from `admin.getNotificationStats`, counted in SQL), the
  automatic texts per event with the values each may use and a switch, the scheduled ones (Cairo time, plan, device,
  minimum activity) and the last 100 sent; the WhatsApp number — whether it is configured, consent and today's
  delivery, the code, report and marketing switches, the templates and their review at Meta, the outbox with masked
  numbers, a confirmation dialog before turning phone verification off, and a reply box built on open 24-hour conversations (`adminWhatsapp.getOpenConversations`, supporting linked Google accounts and non-login WhatsApp numbers through `whatsapp_contacts.wa_number` and `bsuid`); and the sponsored card's campaigns with views, presses and their
  rate.
- «سجل الأدمن» (`admin/src/pages/Audit.tsx`, `admin.getAuditLogs`): every audit entry, filtered by action and Cairo
  day, 50 a page, each action in words (`auditAction` in `admin/src/ui/words.ts`); «التشغيل» shows the last 30. Every
  staff mutation is in it: one without an entry of its own is recorded by `api/middleware.ts` by its procedure and
  whether it succeeded, and an admin
  closing a ticket writes `CLOSE_SUPPORT_TICKET`.
- «حالة السيرفر» (`admin/src/pages/Status.tsx`, `adminConsole.status`): each outside system and setting the server
  needs, green, amber or red, with what it means for the app and what to set ([platform](platform.md)), refreshed every
  minute; a red one also appears on «النهارده».
- «كل الإعدادات» (`admin/src/pages/AllSettings.tsx`, `adminConsole.settingsCatalog`): every key of the registry,
  searchable, by group (`plans`, `voice`, `capture`, `parser`, `ai`, `commitments`, `whatsapp`, `money`, `operations`), with its default and a reset to it, the right control for its value (a switch, a number, a
  choice for the settings that take a few values, a masked field for a secret) and the page that explains it; the
  settings no other page edits carry Arabic words. `capture_financial_version` is shown and never edited: the cutover
  sets it. `admin/src/pages/AllSettings.test.ts` fails on a label for a key the server does not have.
- The bell in the header (`admin/src/shell/AlertsBell.tsx`) follows an admin through every page: the last 20 alerts
  (`adminConsole.alerts`, every 20 seconds), how many are new, a pop-up for one that arrives while the console is open, and
  «اتقرت كلها» (`adminConsole.markAlertsRead`). «النهارده» lists them too, with a red server check and the late or failing
  jobs.
- «الدعم»: an admin gives a ticket to an admin or support moderator, or takes it back (`support.assign`, by id and
  account type, refusing anyone without a staff role; the ticket keeps its status), and «اللي معايا» shows one's own
  (`adminConsole.supportTeam`). Assignments live in `support_assignments` (migration 0049) apart from the ticket, so
  tickets read and write as before until it is applied; the page then hides the assignment controls.
- «الجمل» › «الإعدادات» carries «إعدادات الفهم»: the auto-save, review and model thresholds, the shares of changed automatic
  saves that alert the admins or turn it off, each provider's tokens a minute beside the last minute's use
  (`adminConsole.readingPace`), and the three local steps of the
  parser, the length of the reader's instructions (`understanding_prompt_detail`, full or compact), and their prompt
  cache: the switch (`understanding_prompt_cache`), the recordings an hour from which a cache that costs to keep or
  write is used (`understanding_prompt_cache_min_per_hour`, 0 from the first), how much a cached token counts against a person's
  monthly recording tokens (`recording_cached_token_weight`, 0.1 by default), and each model's share of recording
  input billed at the cached rate over the last 24 hours (`adminConsole.promptCache`,
  [AI providers](ai-platform.md#prompt-caching)). «الفلوس» carries the dollar rate the AI cost's EGP column uses (`usd_to_egp_rate`).
- Pages load on demand (`React.lazy` in `admin/src/App.tsx`), and the console's Tailwind (`admin/tailwind.config.cjs`)
  scans only `admin/`: the first load is a 193 kB script and a 37 kB stylesheet instead of 460 kB and 219 kB.
- The old console that lived in the website is gone. The rule `console-and-server-without-website`
  (`scripts/knowledge/architecture-rules.ts`, run by `tests/knowledge/architecture.test.ts` and `npm run agent:finish`)
  fails when `api/` imports `src/`, or when any file under `admin/` (code, the Vite and Tailwind configs, the
  stylesheet) imports, requires or `@import`s the website: `src/`, `public/`, `android/`, `ios/`, or the root
  `index.html`, `tailwind.config.js`, `postcss.config.js`, `vite.config.ts` or `capacitor.config.*`.
- Settings sections are hosted by `admin/src/ui/SettingsEditor.tsx`: the saved values with the admin's edits on top,
  only changed keys sent to `admin.updateSettings`, and the same save bar. `updateSettings` keeps only registry keys,
  so `tests/knowledge/settings-read.test.ts` fails when a screen edits a key outside the registry, or when a registry
  key is read by no server code (a switch that does nothing).
- Each page sits in `admin/src/ui/ErrorBoundary.tsx`, keyed by path: a page that throws shows a reload button, and a
  page file missing after a deploy says a new version is out.
- `scripts/dev/seed-admin.ts` makes a phone admin on a throwaway database on port 3399.

## Who gets in
- The console opens only after the signed-in staff member passes their authenticator-app second step
  (`staffAccess.status`, `staffAccess.beginSetup`, `staffAccess.confirmSetup`, `staffAccess.verify`,
  [decision 0100](../decisions/0100-staff-second-step.md)), which stamps `sessions.staff_until` for
  `STAFF_SESSION_HOURS` (8 hours by default). Without an active second-step window — or from an IP outside
  `ADMIN_ALLOWED_IPS` when set — every `adminProcedure` and `moderatorProcedure` answers `FORBIDDEN`.
- `api/admin-access.test.ts`, `api/admin-router.security.test.ts`, `api/admin-authentication.security.test.ts`, and
  `tests/staff-second-step.test.ts` verify role checks, second-step gating, one-time recovery codes, last-admin
  protection (`assertOtherAdminRemains`, refusing demotion or deletion of the last admin and self-deletion), and read
  auditing (`VIEW_PERSON`, `VIEW_PERSON_USAGE`, `VIEW_CLASSIFICATIONS`, `SEARCH_PEOPLE` without storing query text).
- The `moderator` role answers support and nothing else: `support.listAll` and `support.respond` use
  `moderatorProcedure` (decision 0041), and every other staff procedure stays `adminProcedure`.

## The pieces
| Piece | Where | What it does |
| --- | --- | --- |
| Console | `admin/src/App.tsx`, `admin/src/shell/Shell.tsx`, `admin/src/pages/`, its own kit in `admin/src/kit/` | The pages above, on the API only |
| Console API | `api/admin-console-router.ts`, `api/ai-setup-router.ts`, `api/capture-admin-router.ts` | The console's own reads and the AI setup |
| Admin API | `api/admin-router.ts`, `api/admin-whatsapp-router.ts` | Users, sessions, settings, AI providers, learned rules, notification templates, WhatsApp |
| Support | `api/support-router.ts` | Tickets users open from the app, answers from the team |
| Ads | `api/ads-router.ts`, `mobile/app/lib/src/features/ads/sponsored_card.dart` | Campaigns and the sponsored card in the app |
| SEO | `api/seo-router.ts` | The title and description of a public page, and a sitemap |
| Usage events | `api/analytics-router.ts` | Events the app records in `user_analytics` |
| User export | `POST /api/admin/export/users` (`streamAdminUsersExport`) and `export.allUsers` in `api/export-router.ts` | Every account (OAuth then local) paged 1,000 at a time by id (`exportUserPages`) with phone numbers preserved for local accounts: `POST /api/admin/export/users` streams CSV or JSON directly over HTTP for the console download; `export.allUsers` returns a buffered JSON, CSV or Excel payload over tRPC |

The legacy web-app admin page and tab components were deleted once every workflow moved to `admin/`; visiting `/admin` in the parked website (`src/App.tsx`) redirects verified admins to `/admin/` ([decision 0050](../decisions/0050-backend-and-console-without-the-website.md)).

## How the important actions work
- **Settings.** `admin.getSettings` starts from the registry defaults, overlays the saved values and replaces
  every secret with dots plus its last four characters (`maskSettingsForClient`). `admin.updateSettings`
  accepts only registry keys, validates and normalizes every non-masked value with `validateSettingValue` (converting Arabic-Indic digits to Western digits and refusing unreadable, negative, or out-of-range numbers before writing anything), skips a value that is still masked — so saving an unrelated field cannot
  overwrite a working key with dots — upserts the rest and clears this process's settings cache. Daily cost cap readers (`dailyAiCapUsd`, `dailyVoiceCapUsd`) fail closed to registry defaults on unreadable values so only an explicit `0` disables a cap.
- **Role, plan and sessions.** `admin.updateUserRole`, `admin.updateUserPlanV2` (which locks the owner row before updating `pro_subscriptions`, and records or expires an `admin_grant` row in `pro_subscriptions` for the chosen `durationDays` so `pro.myPlan` preserves manual trials and grants until their end date), `admin.revokeSession` and
  `admin.deleteUser` go through `api/lib/access-control.ts`, which writes the row and invalidates the cached
  principal in the same call: a changed role, a changed plan and a revoked session take effect on the next
  request rather than up to fifteen minutes later.
- **Deleting a user.** `admin.deleteUser` runs `purgeUserData` in a transaction ([accounts](accounts.md)).
- **Messaging one user.** The dialog in the users tab sends through WhatsApp (`adminWhatsapp.sendDirectMessage`,
  server side) or, for email, opens the admin's own mail application with a `mailto:` link: nothing is sent or
  recorded by the server.
- **AI providers.** Keys are stored encrypted and listed masked; connector addresses are validated as public HTTPS URLs
  (`assertSafePublicHttpsUrl`) on save and on call, and changing a connector's address or protocol in
  `admin.updateAiProvider` requires supplying the API key again. Adding, editing or deleting a provider, or
  saving its models, refreshes the gateway cache that routes model calls ([AI providers and usage
  limits](ai-platform.md)). Each provider's card says which secret its key is sealed with — a warning while it is
  `JWT_SECRET`, in red when no configured secret opens it — and "تغيير المفتاح" saves a new key through
  `admin.updateAiProvider` without deleting the provider or its models. The dot beside the name follows
  `ai_providers.healthStatus`: grey until the breaker has seen the provider, and red for a key nothing opens. `admin.validateApiKey` proves a key the cheapest way there is — by listing the
  models it can reach — and works for any provider, not a fixed list. Discovery lists every model the key reaches,
  with a search box; only the ones the admin ticks are saved, with no purpose and the provider's published price when
  one is known (`contracts/ai-models.ts`). Editing a saved model (`admin/src/pages/ai/`)
  sets what it serves (classification, chat, reports, embeddings, reading bank messages), its plans, whether it is the
  default, whether it is active, and its price per million tokens, which the [AI cost ledger](ai-platform.md#how-a-call-is-recorded)
  charges; a model without a price is marked so. The models table names each purpose by its label. Only the models
  given the bank-message purpose (`sms`) read bank messages ([bank messages](bank-messages.md)).
- **Support.** Users open tickets from `src/pages/Support.tsx` (`support.create`, which prepends an optional
  phone or email to the message text) and see their own list (`support.listMine`); a ticket is readable and
  closable only by its owner or an admin.

## Ads, SEO and usage events
- `ads.list` is public: returns `[]` for admins or when the admin turned `feature_ads_<plan>` off, and otherwise returns only the card fields (`id`, `title`, `content`, `imageUrl`, `linkUrl`) of active campaigns inside their dates for a placement, targeted at `all` or at the caller's own
  plan — `free` for a visitor or a Free account, `pro` for Pro and Ultra (the `userPlan` the request names is ignored). `ads.recordImpression` requires a signed-in user, accepts `{ adId }`, checks that the campaign is active, and deduplicates once per user, campaign and clock hour on the server. `ads.click` also verifies the campaign is active before recording. `ads.update` edits title, text, links, placement, target plan, platform, daily cap, dates and active state (`admin/src/pages/comms/Ads.tsx`). `mobile/app/lib/src/features/ads/sponsored_card.dart` and `src/components/ads/AdBanner.tsx`
  show one and report views and clicks.
- Store test/sandbox purchases (`store_purchases.is_test = true`) are excluded from `adminConsole.money`, `adminConsole.today` active store counts, and `adminConsole.growth` subscription counts.
- `seo.getPage` returns the saved metadata of a path, or a default Arabic title, description, keywords and
  canonical address; `SEOMeta` writes them into the document head of the public pages. `seo.sitemap` builds an
  XML sitemap of fixed routes and saved pages.
- `analytics.trackEvent` stores an event in `user_analytics`: only the names in `CLIENT_ANALYTICS_EVENTS`
  (`session_duration` today), with at most ten metadata keys holding short strings, numbers or booleans; `src/hooks/useSessionTracker.ts`
  calls it from the app shell. The same table carries the AI usage events of `api/lib/ai-usage-policy.ts` and
  the upgrade events of `api/lib/subscription-service.ts`; the founder metrics count upgrades from `pro_subscriptions`
  instead, since these events are pruned after thirty days.

## Where to change what
| To change | Edit | Check with |
| --- | --- | --- |
| Who may call an admin procedure | the builder in `api/admin-router.ts` | `api/admin-access.test.ts`, `api/admin-router.security.test.ts` |
| What an admin answer may contain | `api/lib/admin-safe-fields.ts` | `api/admin-router.security.test.ts` |
| A setting the console can edit | `api/lib/system-settings-registry.ts` | `api/lib/system-settings-registry.test.ts` |
| A console page | `admin/src/pages/`, its route in `admin/src/App.tsx` and its entry in `admin/src/shell/Shell.tsx` | `tests/knowledge/architecture.test.ts` |
| Support tickets | `api/support-router.ts`, `admin/src/pages/Support.tsx` | `api/admin-router.security.test.ts` |
| Ads, SEO, events | `api/ads-router.ts`, `api/seo-router.ts`, `api/analytics-router.ts` | |

## Rules for changes here
1. Anything that reads or changes other users uses `adminProcedure` (`api/AGENTS.md`, rule 1).
2. Admin answers select explicit fields through `api/lib/admin-safe-fields.ts`; never return password hashes,
   session tokens or unmasked keys.
3. A settings write goes through `admin.updateSettings` or calls `invalidateSettingsCache()` (golden rule 5,
   checked by `tests/knowledge/architecture.test.ts`).
4. Role, plan and session writes go through `api/lib/access-control.ts`; nothing else may make them
   (`tests/knowledge/architecture.test.ts`).

## Tests
`api/admin-access.test.ts`, `api/admin-router.security.test.ts`, `api/admin-authentication.security.test.ts`,
`api/lib/admin-model-switch.test.ts`, `api/lib/ai-route-order.test.ts`, `admin/src/ui/words.test.ts` (times typed in
the console are Cairo time) and the console rule of `tests/knowledge/architecture.test.ts`.

## Known issues
Checked against the code; each one names where it lives.
1. **Gap.** `logAdminAction` in `api/lib/admin-audit.ts` records actions in `admin_audit_logs` and the audit tab shows them, but
   not every procedure of `api/admin-router.ts` calls it yet, and a failed write of the trail does not stop the action.
2. **Gap.** Nothing backs up the database from the console; backups are the server's scripts
   ([deploy](../guides/deploy.md)).
3. **Gap.** No screen edits SEO pages; `seo.getPage` reads saved metadata and the sitemap is served
   at `/sitemap.xml` from the app's address.
4. **Gap.** Ads show only in the mobile app (`mobile/app/lib/src/features/ads/sponsored_card.dart`), which records
   impressions and clicks; the website shows none.
5. **Gap.** Procedures in `api/admin-router.ts` and `api/admin-console-router.ts` are checked by
   `api/admin-router.security.test.ts` so every `admin` and `adminConsole` procedure refuses anyone who is not an admin (a moderator gets `adminConsole.session`
   and `adminConsole.supportTeam`), and the people search and a person's page leave out passwords, identities and
   session tokens.

## Voice capacity and release controls
The voice settings expose per-model input TPM and the per-call reservation, in addition to seat caps. The effective cap reserves 20% headroom; 65k TPM and 30k reserved allows one standard call. A quota below one reservation refuses calls. Extended defaults to 65k TPM and 60k reserved and stays off until task qualification and capacity permit it. All capacity inputs have accessible names. Model-segment statistics attribute switched-call time and cost to each effective model. A hidden apology or a successful tool invocation is not a task-qualification result.

## Related systems
- [Accounts, sign-in and security](accounts.md): roles, sessions and account deletion.
- [AI providers and usage limits](ai-platform.md): the gateway, the cost ledger and the limits the AI tab reads.
- [Recording spending](expense-capture.md): clarifications, learned rules and the parser the sandbox calls.
- [Bank and wallet messages](bank-messages.md): the capture catalog tabs.
- [Notifications and WhatsApp](notifications.md): templates and the WhatsApp tab.
- [Plans and payments](billing.md): subscriptions and plans.
- [Web and mobile app shell](web-app.md): the route guards, and the ads and events in the app shell.


Financial analytics now uses the shared financial bucket for income/spending. Export labeling follows that bucket; internal movements are named as transfers/investments even when physically stored as income or expense.

The classifications page reports understanding decisions by model and reading version over a selectable Cairo-day window. Linked readings and confirmed category corrections are measured from surviving ledger links. A missing link does not establish a deletion or an incorrect reading.

The plan matrix exposes monthly recording allowances. User expense exports can include the same canonical purpose used by the ledger.

The recording settings in the classifications console edit automatic booking, dated-entry review, the review
amount and the maximum number of items. Its current-version label uses the Understanding reading version; older
logs retain their original version.
