# Server platform and data

The floor everything else stands on: the Hono server and its middleware, the request context that turns a
token into a user, the tRPC builders that carry the rate limits and role checks, environment validation, the
MySQL pool and schema, the Redis cache, the settings cache, Cairo business time, the scheduled-job lock, file
storage, the contracts shared with the web app, and the retention job that prunes old rows.

- Facts generated from the code, with diagrams: [docs/atlas/systems/platform.md](../atlas/systems/platform.md)
- The same story for readers who do not read code: [docs/ar/systems/platform.md](../ar/systems/platform.md)
- Folder rules while editing: `api/AGENTS.md`, `api/lib/AGENTS.md`, `db/AGENTS.md`

## The pieces
| Piece | Where | What it does |
| --- | --- | --- |
| Server | `api/boot.ts` | The Hono app: middleware, Google OAuth start and callback, the OTP stream, the Paymob webhook, `/api/trpc/*`, `/health`, the known services' logos (`/api/brand-logos/:file`, [bank messages](bank-messages.md)), the admin console at `/admin` (`dist/admin`), the live-call WebSocket (`/api/voice/v2`) in production, the cron registrations, and the router hooks it installs (provider health, the shared prompt cache of [AI providers](ai-platform.md#prompt-caching)). The website is parked (decision 0050): only with `SERVE_WEB_APP=true` does it serve `dist/public`, the sitemap and an indexable `robots.txt`; otherwise `/` answers `{ service, console }`, crawlers are refused, and `/sw.js` is a worker that removes the website's old service worker from a browser that once opened the website on this host (that worker answered `/admin/` with the old console stored inside the website): it empties the stored copies, unregisters itself and reloads the open pages. `npm run dev` passes `/sw.js` to the server too (`admin/vite.config.ts`) |
| API-only entry | `api/server.ts` | The same app without the admin console (`npm run backend:*`); the product runs `api/boot.ts` |
| Request context | `api/context.ts` | Resolves `ctx.user` from the Bearer header (an invalid Bearer header does not fall back to a cookie), the `smartspend_token`/`local_session` cookie or the `google_session` cookie, and the client IP |
| Builders | `api/middleware.ts` | The procedure builders, their rate limits and their role, network (`ADMIN_ALLOWED_IPS`), staff second-step (`staffDoorProcedure`, `sessions.staff_until`, decision 0100) and plan checks; every mutation through `adminProcedure` or `moderatorProcedure` reaches the audit log (`auditStaffMutations`): a procedure that wrote its own entry marks `ctx.audit`, any other is recorded by its path and whether it succeeded, never by its input |
| Server status | `api/services/server-status.ts`, `adminConsole.status` | The database and its pending migrations (the build's journal against `__drizzle_migrations`), Redis, whether jobs ran in the last 10 minutes, push (Firebase, and the devices seen in 30 days or failing; [notifications](notifications.md#the-devices)), refused sends of the last hour for push and WhatsApp with the number's quality and the stopped templates among those we send, object storage (`warn` in production when only local disk is used for service logos), Sentry, Turnstile, the secrets production should have, the AI connectors and the number of admins, each `ok`, `warn` or `fail`; the console's «حالة السيرفر» words them |
| Admin alerts | `api/services/admin-alerts.ts` | `notifyAdmins` (an in-app notification to every admin, once per quiet period), the 15-minute `ops-watch` job and the admin's alert list |
| Root router | `api/router.ts` | Mounts every `*-router.ts` under its name |
| Environment | `api/lib/env.ts` | One Zod schema parsed at import (`parseServerEnv`): the server refuses to start without the required values, or in production with `JWT_SECRET`, `AI_GATEWAY_SECRET` or `RATE_LIMIT_KEY_SECRET` under 32 characters; validates `TRUSTED_PROXY_IPS`, `ADMIN_ALLOWED_IPS`, `STAFF_SESSION_HOURS` and `STORE_TEST_ACCOUNTS` |
| Database | `api/queries/connection.ts`, `db/schema.ts`, `db/relations.ts`, `db/table-classes.ts` | The MySQL pool with slow-query logging, the Drizzle schema (decision 0094 sets the primary key of `expenses` to `(user_id, user_type, date, id)` with unique `id`, adds `parent_expense_id`, drops unused indexes, indexes `classification_logs` by `(user_id, user_type, created_at)`, and adds `user_purpose_counts` and `recording_usage_monthly`; decision 0100 adds `staff_second_steps`, `sessions.staff_until`, and `store_purchases.is_test`; migration 0084 adds `recording_activity_daily` and `recording_source_daily` (recording-day activity and source counts) and indexes `chat_messages(role, created_at)`, `expense_daily_rollups(day, user_type, user_id, txn_count)`, `expense_daily_rollups(user_id, user_type, day, txn_count)`, `users(created_at)`, `local_users(created_at)`, `whatsapp_inbound(received_at)`, `notification_logs(sent_at)`, and `user_analytics(event, created_at)`), the relations that stand in for foreign keys, and every table's storage class |
| Cache | `api/lib/redis-client.ts`, `api/lib/cache-keys.ts` | Redis with an in-process fallback, the key shapes, counters and the sliding-window rate limiter |
| Settings | `api/lib/settings-cache.ts`, `api/lib/system-settings-registry.ts` (with the `understanding_*` recording policy of decisions 0052 and 0055, the model trip times `llm_timeout_ms` and `llm_trip_deadline_ms`, the embedding keys, the `memory_*` caps and nightly-pass settings of the AI memory, the assistants' `persona_*` switches and voices (decision 0085), `usd_to_egp_rate`, the mobile store gateway switches `store_google_play_enabled` and `store_app_store_enabled`, the WhatsApp switches `whatsapp_otp_enabled`, `whatsapp_reports_enabled` and `whatsapp_marketing_paused`, the reader's prompt cache `understanding_prompt_cache` and `understanding_prompt_cache_min_per_hour`, the focused context `understanding_context_focus` and the weight of a cached token in the recording allowance `recording_cached_token_weight`, the bank-message model's `sms_ai_enabled` and `capture_ai_daily_cost_cap_usd`, and the ready-made iPhone shortcuts `capture_ios_shortcuts`) | `system_settings` behind one cached read, and the registry of keys, defaults, secrets and `validateSettingValue` (normalizing Arabic-Indic digits, refusing empty strings for numeric settings with non-empty defaults, requiring strictly positive values for `usd_to_egp_rate`, `capture_ai_daily_cost_cap_usd`, `capture_ai_concurrency` in `1..1000`, and `capture_ai_tokens_free`, plus optional positive integer `whatsapp_report_daily_limit` when non-empty, enforcing integer values on `agent_monthly_budget_egp_*`, and capping numeric values at `2_000_000_000`) |
| App language | `contracts/app-language.ts`, `api/context.ts`, `api/middleware.ts`, `api/lib/messages/`, `api/lib/app-language-choice.ts` | The app names its language in `x-app-language` (decision 0088). Messages are written in Arabic where they happen; for an app in English the builders' base procedure translates an answer's top-level `message` and `errorFormatter` an error's, from `api/lib/messages/english.ts`, where `{}` stands for a value and only values of ours (a category, a month, a count, an amount) are translated. A text with no entry stays Arabic, whole. No header means Arabic. The last language is saved in `user_profiles.preferences.language` for what is sent without a request |
| Business time | `api/lib/app-time.ts` | The day and month boundaries of the ledger (and `previousBusinessMonth` for the month that just ended), in `APP_TIMEZONE` (Cairo) rather than the server's clock, and `parseBusinessInstant`, which reads a date the client wrote without a time zone as Cairo wall-clock time, and `businessRangeEnd`, which makes a range that ends on a day include that whole day |
| Job lock | `api/services/scheduler-lock.ts` | A MySQL advisory lock so a job registered on every replica runs on one, held on a connection from its own pool |
| Job runs | `api/services/job-runs.ts`, table `scheduled_job_runs` | Every run that took the lock, with its duration and, on failure, the error's class; the console's «التشغيل» shows each job's last run, last success, failures and whether it is late |
| Retention | `api/jobs/data-retention-job.ts` | Rolls up and prunes telemetry, conversation and ephemeral tables |
| File storage | `api/services/storage/` | One driver interface over local disk (a key can never leave the base folder) or S3-compatible storage signed with AWS Signature V4 (checked against AWS's published example; it fails instead of returning a link when it is not configured or the upload fails). Used for fetched service logos; receipt photos are never stored |
| Shared contracts | `contracts/` | Input limits, plan prices and plan features, the category taxonomy (`contracts/categories.ts`, with the map from old category names), taxonomy v2 of purposes with stable ids and guide lines, which the understanding engine, its saved reading metadata and Flutter review use, and the kind a chosen purpose gives a row (`contracts/taxonomy.ts`, decision 0052), the live call's wire protocol (`contracts/voice-protocol.ts`), the two assistants' ids, names, gender and default voices (`contracts/personas.ts`, decision 0085), what a parsed item carries into a save from any channel (`contracts/expense-save.ts`), the shape of the chat's suggested questions (`contracts/chat-starters.ts`), the Gemini models it may use (`contracts/voice-models.ts`; same per-token prices, labelled without a cost factor), the purposes a model can serve (classification, chat, reports, embeddings, bank messages, receipt image parsing `ocr`, the live call's analyst `voice_analyst`) and the published model prices with Gemini's cache storage price and the break-even of a paid cache (`contracts/ai-models.ts`), the structured receipt v2 payload and saved `receiptMetaSchema` (`contracts/receipts.ts`, decision 0082), the profile questions the app asks and why (`contracts/profile-fields.ts`), each notification type and the page it opens (`contracts/notification-types.ts`), the kinds of capture sources, of catalog entries (subscriptions, app stores and the companies commitments are paid to, decision 0066) and subscription cycles, the ready-made iPhone shortcuts with their default words and links, and an account's balance types with those of the person's own money (`contracts/capture.ts`, decision 0069), and shared types the web app imports |
| Error log | `api/lib/error-logger.ts` | Classifies provider errors (recognizing expired/revoked/invalid API keys as `invalid_key`, checking specific quota/billing phrases before generic 429 while keeping transient per-minute and `"rate limit exceeded"` bursts as `rate_limited`, and recognizing credit-balance errors as `insufficient_credit`), records at most one unresolved row per connector key per hour in `api_key_errors` for the admin console, invalidates `admin:today` on log and resolve, and notifies the provider-health throttle hook when an error is resolved |
| Logging | `api/lib/log.ts` | The server logger. It redacts the fields that carry message text, codes, tokens and phone numbers (`text`, `body`, `code`, `token`, `phone` and others, three levels deep; a phone keeps its last four digits, and a `code` without a run of four digits, such as an error's code or a tool's refusal, is kept), and writes an error with its codes and statement but without the values of a failed query |
| Error reporting | `api/lib/error-reporting.ts`, `api/lib/request-errors.ts` | Sentry, when `SENTRY_DSN` is set. Every line the server logs at `error` goes to it, with its ids (module, event, path, user id and type, request id); the tRPC endpoint's `onError` logs each internal error that way, and a scheduled job that fails does too. Under the same rule as the log: console breadcrumbs are dropped, query strings, request bodies, cookies and credentials are removed, and a failed query's values are cut before an event leaves. Traces and profiles cover `SENTRY_TRACES_SAMPLE_RATE` of requests (10% by default); errors are always sent |
| The app's crashes | `api/client-report-router.ts` (`clientReport.crash`), `mobile/app/lib/src/core/crash_reporter.dart` | The phone app sends the class of an unhandled Dart error, its stack frames, the route pattern, the version and the platform, never its message; the server keeps only lines shaped like Dart frames, takes 30 an hour from one address and 600 from everybody, and logs it as an error |
| Alerts | `api/services/admin-alerts.ts`, `scripts/vps/watch.sh` | An admin alert is an in-app notification and a message to `ALERT_WEBHOOK_URL`; its quiet period holds only when it reached somebody. Beside the server, `watch.sh` looks every minute at readiness, jobs, disk, certificate and the age of the copies off the server ([deploy](../guides/deploy.md#backups-and-alerts)) |

## A request, end to end
1. HTTPS redirect (production; a malformed host or one outside the hosts of `APP_URL`, `FRONTEND_URL` and `ALLOWED_ORIGINS` is refused), path-only structured HTTP request log (`createLogger("http")`, dropping query strings; Nginx's `docker/nginx/nginx.conf` logs `$request_method $uri $server_protocol` instead of `$request` for the same reason), compression, security headers (in production, inline script hashes are read once at startup from `dist/public/index.html` via `builtIndexScriptHashes()`, logging `csp.no_inline_scripts` if none are found), the forwarded-IP warning when
   `TRUST_PROXY` is off, then the origin policy: CORS and WebSocket origins come from `APP_URL`,
   `FRONTEND_URL` and `ALLOWED_ORIGINS`, never a wildcard.
2. `/api/trpc/*` mounts tRPC with `allowMethodOverride: true`, so the admin console (`admin/src/main.tsx`) and Flutter
   API client (`mobile/packages/smartspend_api/lib/src/trpc_client.dart`) send query inputs in `POST` JSON bodies
   instead of URL query strings. It builds the context: a Bearer header wins over cookies; the token's SHA-256 hash is
   looked up in the Redis principal cache first and only then in `sessions` plus the user table
   ([accounts](accounts.md)). Redis sliding-window rate-limit fallback logs only the limiter prefix (`rateLimiterName`),
   never the full key.
3. `authedProcedure` also notes, once per person per Cairo day, the platform and app version the request came from
   (`noteAppSeen` in `api/lib/client-platform.ts`, never blocking the request). The console counts the versions in use from those events (`versionsInUse`, checked against `contracts/app-version.ts`). The procedure's builder applies its
   limit and checks: anonymous traffic 3,000 requests a minute per IP (mobile carriers put many customers behind one address),
   sign-in and registration 300 per quarter hour, a signed-in user 300 a minute, and an AI call another 100 a
   minute on top, and only after the person agreed to AI reading (`assertAiConsent`,
   [accounts](accounts.md#the-yes-to-ai-reading-and-the-public-pages)). `proProcedure`, `proAiProcedure` and `ultraProcedure` check the plan, and the per-feature builders
   (`businessProcedure`, `receiptsProcedure`, `proReportProcedure`, `goalAnalysisProcedure`, `commitmentsProcedure`) read the admin's
   `feature_<feature>_<plan>` switch (`contracts/plan-features.ts`); an admin passes all of them.
   `moderatorProcedure` and `adminProcedure` check the role.
4. Errors leave as `TRPCError`; in production an internal error is replaced by one Arabic sentence and the
   stack is dropped. Before that, `onError` of the endpoint logs each internal error with the procedure, the person's
   id and type and a request id (Nginx's `X-Request-ID` when there is one), which is what reaches Sentry. A database
   that did not answer in time leaves as 503 with its own sentence. A session that cannot be looked up, because the
   database is busy or cannot be reached, also leaves as 503 from `createContext`, never as "not signed in".
5. Outside tRPC, `POST /api/chat/stream` (the chat's streamed answers, decision 0077) builds the same context with
   `createContext`, applies the same AI limit (`aiRateLimiter`, exported by `api/middleware.ts`) and answers with
   server-sent events; compression leaves event streams alone, and the route sends `Cache-Control: no-transform`
   and `X-Accel-Buffering: no` so no proxy holds the stream back. The entry point registers the app's procedures for
   the agent once at startup (`registerAgentApp` in `api/boot.ts`), as it does for the voice call. The agent's answer
   blocks are a shared contract, `contracts/agent-blocks.ts`, and its plan number `agent_monthly_budget_egp` joins the
   others in `contracts/plan-features.ts`; its settings (`chat_engine`, `agent_*`) are in the settings registry.

## Data
- MySQL through one pool: thirty connections in production, ten elsewhere, `utf8mb4`, keep-alive, and every
  query timed — anything over `SLOW_QUERY_THRESHOLD_MS` is logged.
- Server status reports `storage` as `warn` (not `fail`) when production runs without S3/R2, because only fetched service logos are kept in the persistent `app_storage` volume and receipt photos are never stored.
- `mysqlConnectionConfig` in `db/sign-in.ts` accepts separate `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_NAME` values (passed by Compose) and skips URL parsing when all five are supplied, so database passwords containing URL-reserved characters (`$`, `#`, `/`, `@`, `?`, `%`) connect verbatim with `allowPublicKeyRetrieval` enabled.
- `scripts/db-doctor.ts` supports `--check-journal` (verifying DB connectivity and that `__drizzle_migrations` matches a valid prefix of `db/migrations/meta/_journal.json` without comparing against future unapplied `db/schema.ts` changes) alongside `--strict` and `--strict --allow-pending`; CI continues to run plain `--strict` against `mysql:8.4` and `redis:7.4-alpine` and notifies `ALERT_WEBHOOK_URL` on `main` failures when configured.
- Production containers run with `mem_limit` and `oom_score_adj` priorities (`mysql` and `redis` protected ahead of `app` and `worker`), share a tagged image (`${SMARTSPEND_IMAGE:-smartspend-api}:${SMARTSPEND_IMAGE_TAG:-latest}` published by `.github/workflows/docker-image.yml` after green CI on `main`), and execute as the non-root `node` user with `/app/storage/uploads` owned by `node:node`. `scripts/vps/update.sh` pulls registry images when configured (or warns and builds locally under a strictly 7-character git SHA via `git rev-parse HEAD | cut -c1-7`, plus `:latest`), prefers the 7-character SHA with `--build` when no explicit `--tag` is given even if `.env` sets `SMARTSPEND_IMAGE_TAG=latest`, warns when active and target image references match, and records `ACTIVE_IMAGE`/`PREV_IMAGE` in `.deploy-state`. `scripts/vps/rollback.sh` supports `--previous`, verifies/pulls the target image before checkout or restore, checks every `app_stops` migration inside the target image when `--git-ref` is omitted, uses strictly 7-character git SHA tags, fails closed when a local tag is missing without `--git-ref`, and polls `/ready`.
- `scripts/vps/preflight.sh` checks schema drift against the running `smartspend-app` container (`--strict`), runs `--check-journal` against the incoming image (resolved from `--image`/`--tag`, environment, running container, or `.deploy-state`), distinguishes connection failures from schema/journal mismatches, and prints the full `db-doctor` output.
- **A database that does not finish is answered** (`api/queries/limits.ts`). A caller waits `DB_POOL_WAIT_MS` for a
  connection and `DB_STATEMENT_TIMEOUT_MS` for a statement, and at most two thirds of the pool can be writing, so
  reads go on while writes are stuck. A connection given up on returns to the pool when MySQL finishes with it, and
  an open transaction is rolled back then; a single write or a `COMMIT` MySQL is holding still happens. So tRPC answers
  503 with "try again" for a read, and for a change asks the person to check whether it was saved first. The call's and
  the assistant's writes say the same.
  `/ready` stores a row in `readiness_probes`, so it says no when the database reads but cannot write, and checks
  `migrationsReady()` (`areMigrationsCurrent()` against `db/migrations/meta/_journal.json`, checking `process.cwd()`,
  one level up from the bundled entry under `dist/`, and two levels up from `api/queries/`) so it answers 503 while any
  migration is pending.
- **The wait for a connection is shared** (`fairTurns` in the same file, decision 0098). When all are taken, finding out
  whose request it is (`askingFirst`, in `api/context.ts`) goes first; then the accounts are served in a circle, whatever
  each has waiting, and the reads of one account hold at most a quarter of the pool. `askingFor` in `api/middleware.ts`
  says whose a procedure's statements are; those of somebody not signed in, a job or another route stand in the circle by
  themselves.
- A failed query carries every value it was writing: Drizzle puts them in its message, and the mysql2 error
  inside keeps the statement with the values filled in. `api/queries/connection.ts` installs
  `hideQueryValuesFromConsole()`, so `console.*` prints such an error without them, as the logger does. The
  error object itself is untouched — code that recognises a duplicate by its message still does — so text built
  from `error.message` keeps the values.
- The migrations in `db/migrations` build what `db/schema.ts` declares. They did not until
  `0027_reconcile_schema.sql`: a database built from them stopped at 0021 and lacked the business tables, several
  columns and unique indexes, and the session columns the sign-in code writes. 0027 checks `information_schema`
  before each change, so it changes nothing on a database that already matches (one made with `drizzle-kit push`).
  `scripts/db-doctor.ts` (`npm run db:doctor`) compares a live database with the schema (tables, column types and
  NULL, indexes) and with the migration journal, and says what to run; `-- --baseline` records every migration as
  applied on a database that matches the schema but has no journal. CI builds a second database from the
  migrations and fails when the doctor finds any difference.
- An insert names every column of its table, defaults included, so a build whose schema has a column the database lacks
  fails on every insert into that table. Migration 0063 (`capture_markers.hits`, `last_hit_at`) is one: apply it before
  the build serves traffic, or every account mark, account link and ignore rule fails to save.
- `scripts/db-migrate.ts` applies the migrations beside the running release. One that release cannot work beside carries
  the line `-- needs: app stopped` (`db/app-stop.ts`; 0074 is one): on a database that already has migrations nothing is
  changed until the program is run with `--app-stopped`, which `scripts/vps/update.sh` does after stopping the app and the
  jobs. Before its first change the migration's name goes into the journal as a row without a time, and from there into
  the manifest of each full backup; `scripts/vps/rollback.sh` refuses a release that lacks a named migration, unless the
  backup it restores is from before it.
- There are no foreign keys (golden rule 4). `db/relations.ts` describes the relations for Drizzle's query
  API, and integrity lives in application code. Every table has a storage class in `db/table-classes.ts`,
  from A (identity and configuration) to G (conversations), and `tests/table-classes.test.ts` fails when a new
  table has none.
- **The process stays up.** Both entries start through `api/lib/http-server.ts`: a call request whose target is no
  address is refused, an error nobody caught is logged, and a server that cannot take its port ends. On SIGTERM the
  requests in hand and the running jobs finish (`finishScheduledJobs` in `api/services/scheduler-lock.ts`, 25 seconds at
  most), no new job starts, and live calls are cut at once so the phone resumes them. `/health` says the process is up;
  `/ready` asks the database to store a row, Redis to answer, and `migrationsReady()` to confirm no migration is pending. A read ends in the database after `DB_READ_TIMEOUT_MS`
  (`api/queries/connection.ts`), and a Redis that stops answering is dropped after a second and a half
  (`watchRedis` in `api/lib/redis-client.ts`), so callers go on as with a dead one. Production runs the jobs in a
  process of their own ([deploy](../guides/deploy.md)).
- The retention job runs daily at 05:00 and walks `RETENTION_POLICIES` in `api/jobs/data-retention-job.ts`, one
  policy per table (some per kind of row), each with a cut-off in days: thirty to ninety for telemetry, ad clicks,
  notification logs, token ledgers, voice
  usage and live-call incidents, and captured bank notifications (`capture_signals`, and a captured payment nobody answered); seven days for
  the model's queue of captured messages (`capture_ai_jobs`), thirty for a reading still waiting for missing evidence
  (an `outcome` of `waiting_*`) or a message nobody could read (`expired_*`, `invalid_reply`); a year for redacted message samples kept with consent (`capture_samples`, decision 0048); 90 days for WhatsApp messages we sent (`whatsapp_messages`,
  whose recipient number is cleared after 30); 30 days for messages people sent the assistant (`whatsapp_inbound`, decision 0078, whose words and number are cleared once handled); 60 days for a
  captured payment held over the free monthly limit; 400 days for an
  answered captured payment's keys (`capture_events`); a year for the action audit
  trail and live voice calls; 180 days for the app's notification inbox (`in_app_notifications`), 30 for ad views
  (`ad_impressions`, of which only today's are counted) and 400 for messages admins sent to many people (`notification_sends`), sent commitment reminders and answered questions, except the answer that a payment is of no commitment, which
  stays as long as the payment because stopping a debt reads it (`claimRepayments`); chat messages after ninety
  days once the conversation has a summary; expired challenges and pending actions, answered clarifications after 30 days, and unanswered pending clarifications after 30 days. Token ledgers and ad clicks are rolled up into `ai_cost_monthly` (grouped with `channel`) and `ad_stats_daily` before the rows
  go, and deletes run in chunks with a pause between them. Read the list in the file for each table's days.

## Cache
- `getRedisClient` connects once with a two-second timeout and backs off after failures. Without Redis the
  cache falls back to an in-process map — but only outside production, unless
  `AI_ALLOW_MEMORY_CACHE_IN_PRODUCTION` is set, because one replica's memory is not a shared cache.
- Keys are versioned: `sess:<hash>` for a resolved session, `authver:<type>:<id>` to invalidate them all at
  once, `cachegen:<type>:<id>` to invalidate a user's derived statistics, and `rl:` for the rate limiter.
- A generation bump (`cacheIncr`) that a configured Redis misses, because it was down or refused the command, is
  kept and replayed as soon as Redis answers again, so the entries cached before a write made during an outage are
  not served once Redis is back.
- `deleteCacheByPattern` deletes every key matching a pattern, one SCAN page at a time; a page with no match is
  skipped (before, an empty page made the whole delete fail on a busy server, and the cached entries stayed).
- Shared state is not cache: `stateSet`, `stateGet`, `stateTake` (read and delete in one step), `stateClaim` (mark a
  value used, true only for the first caller: `SET NX`), `stateLease` (a lock its holder renews while it lives and only
  its holder frees, so it expires soon after a process stops) and `stateDel` keep what every replica must see and nobody can
  recompute — the phone-change codes and the spent Google sign-in nonces of [accounts](accounts.md). Redis holds it; without Redis it stays in the process's
  memory even in production, because one process without Redis is a supported deployment.
- A per-process copy of shared data reloads on a Redis generation through `api/lib/shared-generation.ts#watchGeneration`: the settings
  (`settingsgen`), the admin's AI providers, models and prices (`aiconfiggen`), and the capture catalog of banks, wallets
  and subscriptions (`capturecataloggen`, [bank messages](bank-messages.md)), checked at most every ten seconds.
- `appConfig.get` (`api/app-config-router.ts`, public) tells a client the oldest mobile build the server works with,
  where to update, which AI features an admin stopped, where someone who cannot sign in writes to, and the Cairo date, so the app never works out a ledger month from the phone's clock.
  To the person signed in it also gives the version of their records (`ledgerVersion` in `api/lib/ledger-version.ts`, the
  Redis generation their statistics are cached under) and their unread in-app notification count (`unreadNotifications`,
  computed over the same 50 personal / +30 admin window as `profile.getInAppNotifications`),
  so the app asks for them again on a return only when they moved. Whatever
  changes an entry, an account, a person or a waiting question moves it (`invalidateFinanceUserCache`).
- `system_settings` is read through `getSystemSettings()`, cached in the process for five minutes and cleared
  by `invalidateSettingsCache()` (golden rule 5), which also bumps the Redis generation `settingsgen`; every other
  process compares it at most every ten seconds and reloads. Every cache in the system, with its key, lifetime and
  what keeps it current: `docs/decisions/0013-caching-as-one-system.md`.
- `getSystemSettings()` fills every key never saved with its non-empty default from
  `api/lib/system-settings-registry.ts` (`settingDefaults`), the same defaults the console shows, so the server applies
  what the admin sees. A default of `""` leaves the key absent for readers with their own fallback (`ai_model_pro`,
  the speech and report models). A keyed read inside a transaction returns stored rows only.

## Jobs
Registered in `api/boot.ts` and only where `ENABLE_CRONS=true`; each takes a MySQL advisory lock named after
the job, so every replica may register it and one runs it (golden rule 7). The lock lives on its connection for the
whole run, so it comes from a pool of its own (`jobLockConnections()` in `api/queries/connection.ts`: up to forty, made
on first use, idle ones closed after a minute), never from the pool the job's queries use: when they shared one, ten
jobs starting in the same minute took all ten connections of a development pool and waited forever for more, and
every request behind them hung (`tests/scheduler-lock.test.ts`). The process that took the lock writes the
run to `scheduled_job_runs` (start, duration, `ok`, `interrupted` on clean shutdown stop, or `failed` with the error's code or class, never its message, and
the host), kept 45 days; a write that fails, as before migration 0048 is applied, never fails the job and is logged once
(`job_runs.write_failed`). Every process registers the schedules (`registerJobSchedule`), crons on or off, so
`adminConsole.jobs` can name what should run whichever process answers. A job counts as late when its last success is older than its interval plus a grace window (up to 2 hours for hourly/daily jobs and 1 day for weekly/monthly jobs, at least 1 hour total), counted from the first recorded run; fixed-minute hourly and daily hour-window schedules are recognized alongside minute, daily, weekly and monthly expressions. `withScheduledJobLock` records a run as `failed` (`JOB_PARTIAL_FAILURE`) when items fail (or templates fail when template counts are reported) and either nothing succeeded or at least 10% failed, and records `interrupted` when a job stops early for graceful shutdown. `job-catch-up` (at boot and every hour, both under its advisory lock) runs fixed-schedule and evening-window jobs whose latest scheduled Cairo fire time was missed, backing off after failures (6-hour cooldown, up to 3 failures per missed schedule) while immediately resuming `interrupted` runs. `ops-watch` (every 15 minutes) tells the admins (in the app, and at `ALERT_WEBHOOK_URL`) about a late job (once per 6 hours), a failed one (once an hour), elevated AI call failure rates over the last hour (`ai-failures`, once an hour), and a server check that fails on two passes in a row (once per 6 hours; a refused credential, payment or template on the first), so a Redis or database a moment from connected after a restart wakes nobody; the console's «النهارده» lists the alerts. The hours are Cairo time: node-cron schedules each job in `APP_TIMEZONE`, not the server's clock. The list, with each schedule, is in [docs/atlas/entrypoints.md](../atlas/entrypoints.md). In short: session, challenge and phone-code cleanup (daily), admin messages, now or scheduled (every minute; see [notifications](notifications.md#messages-to-many-people)) and the smart activity check (spread over 20:00–21:59 Cairo time by account id), coaching reminders (every five minutes), commitment reminders (every five) and the matching of payments
from bank messages to commitments (every ten; see [money](money.md#commitments-hub-التزاماتي)), the known services' logos (04:23), the captured messages left for the model (every minute), the
capture breaker (every fifteen) and the silent capture phones (11:00; see [bank messages](bank-messages.md)), the ledger's cashflow cutover (every ten, until it is active; [money](money.md)), the taxonomy migration (every thirty, until a run finds nothing), the memory embedding
backfill (every twenty), the live calls' memory (every ten) and the calls no server holds (every five; see [voice calls](voice-calls.md)), the AI memory's nightly consolidation (an hourly tick that runs in one Cairo hour; see [AI Center](ai-center.md#memory)), the monthly
behaviour snapshot (1st at 01:00) and report (1st at 02:00), the rollup reconciliation (04:00), data retention
(05:00), renewal reminders (09:00), and subscription expiry every hour, which asks the app stores first. With crons on, boot also seeds the default
notification templates and the capture catalog, and runs the cashflow cutover once.

## Where to change what
| To change | Edit | Check with |
| --- | --- | --- |
| A configuration value | `api/lib/env.ts` (golden rule 8) | `tests/knowledge/architecture.test.ts`, `api/lib/env.test.ts` |
| Who may call a procedure, or its rate limit | `api/middleware.ts` | `tests/knowledge/architecture.test.ts` |
| A new router | the file plus `api/router.ts` | `tests/knowledge/architecture.test.ts` |
| A table | `db/schema.ts`, `db/relations.ts`, `db/table-classes.ts`, then `npm run db:generate` (applied by `scripts/db-migrate.ts`) | `tests/table-classes.test.ts`, `npm run db:doctor` on a database built with `npm run db:migrate` |
| A scheduled job | `api/boot.ts` with `scheduleProtectedJob` | `tests/knowledge/architecture.test.ts` |
| How long telemetry is kept | `RETENTION_POLICIES` in `api/jobs/data-retention-job.ts` | `tests/data-retention-job.test.ts` |
| Where files are stored | `api/services/storage/` | `tests/storage-driver.test.ts` |
| Day and month boundaries | `api/lib/app-time.ts` (golden rule 6) | `api/lib/app-time.test.ts` |
| What may reach the log or Sentry | `api/lib/log.ts`, `api/lib/error-reporting.ts` (golden rule 10) | `tests/security/logging-redaction.test.ts` |

## Rules for changes here
1. Read configuration through `api/lib/env.ts`, never `process.env` (golden rule 8).
2. Ledger days and months come from `api/lib/app-time.ts`, not from server-local `Date` arithmetic
   (golden rule 6).
3. Background work is registered with `scheduleProtectedJob` (golden rule 7).
4. Anything that must hold across replicas belongs in Redis or MySQL; in-process caches are per replica
   (`api/AGENTS.md`, rule 6).
5. Log through `createLogger()` from `api/lib/log.ts`: an event name and ids, never content, and a phone only as
   `phoneTail()` (golden rule 10). `no-console` rejects a new `console.*` in `api/**`; the calls that predate
   the logger are frozen in `eslint-suppressions.json`.

## Tests
`tests/table-classes.test.ts`, `tests/data-retention-job.test.ts`, `tests/storage-driver.test.ts`,
`tests/error-reporting.test.ts`, `tests/admin-alert-channel.test.ts`, `tests/database-limits.test.ts` and
`tests/database-migrate.test.ts` (MySQL), `tests/backup-restore.test.ts` (`npm run test:backup`),
`tests/release-settings.test.ts`,
`tests/auth-hot-path.test.ts`, `tests/auth-session-verification.test.ts`, the suites in `tests/security/` and
the rule checks in `tests/knowledge/`.

## Known issues
Checked against the code; each one names where it lives.
1. **Debt.** Configuration read straight from `process.env` instead of `api/lib/env.ts` (golden rule 8):
   `api/services/storage/index.ts` and the S3 driver read the storage driver, bucket, endpoint, keys and
   public URL; `GROQ_API_KEY` in `api/ai-router.ts`, `GEMINI_API_KEY` in `api/lib/ai-gateway.ts`, and `NODE_ENV` in `api/chat-router.ts`, `api/local-auth-router.ts` and
   `api/middleware.ts` are read directly too.
2. **Debt.** `db/seed.ts` is an empty stub that nothing runs: no npm script calls it.
3. **Debt.** `getPoolMetrics` reads private fields of the mysql2 pool (`_allConnections` and friends), which a library
   update can silently turn into zeroes.
4. **Debt.** The static files, the voice WebSocket and the production server only start when `api/boot.ts` is the
   entry and `NODE_ENV=production`; `api/server.ts` runs the API alone, without the console. Both start through
   `startHttpServer` in `api/lib/http-server.ts`.
5. **Debt.** The `console.*` calls that predate the logger are frozen in `eslint-suppressions.json`, not rewritten:
   they write plain text without event names, and only an error handed to them whole is scrubbed. The ones that
   print `error.message` as text print provider, socket and storage errors today, or failed reads whose values
   are ids and dates (`api/ai-router.ts`,
   `api/services/storage/s3-driver.ts`); moving a file to `createLogger()` removes the difference.

## Voice capacity settings
Live calls run on the Google projects in `voice_projects` (decisions 0086, 0087 and 0089): each with its sealed key, its cap of calls at once and its input tokens a minute, managed under «مشاريع جوجل» in the admin call page. Capacity is the sum of the projects; `voice_max_concurrent_calls` caps the settings key only. `voice_reserved_paid_seats` keeps the last seats for paid plans, `voice_free_project_cost_caps` holds calls on free projects to the dollar caps too, and `voice_free_projects_for` (`everyone` or `staff`) with `voice_settings_keys_paid` says whose calls may run where Google is not paid. `voice_line_stats` (counts, kept 60 days) and `voice_line_waiters` (cleared after two hours) belong to the `voice-line-watch` job. With no active project, the settings key is one project whose seats come from `voice_standard_input_tpm` and `voice_standard_reserved_tpm` (65,000 and 20,000 by default: two seats) with 20% headroom. Every other voice limit is per plan, with per-user exceptions in `voice_user_overrides` (see [voice calls](voice-calls.md#who-may-call)). Values are editable in the admin voice section and require review against the active project’s AI Studio limits; an estimate is not a guarantee for unlimited conversation context.

## Market data settings
The registry defines the `market_*` settings of the market data service (`api/services/market`, decision 0072): a
switch and a cache lifetime in minutes per kind (`market_enabled_*`, `market_ttl_*_minutes`), the model with Google
Search (`market_model`), sanity bounds as JSON (`market_bounds`, merged over the defaults in `contracts/market.ts`),
the lookup quotas and the per-query search fee, the backoff after a refused search, the search sites and topics, and
the certificates table as JSON (`market_certificates_table`). The service reads them through `getSystemSettings()`
with its own defaults for a blank or malformed value; the plans page has a "السوق" tab that edits them.

## Related systems
- [Accounts, sign-in and security](accounts.md): sessions, the principal cache and the auth version.
- [Admin console, support and growth tools](admin.md): the settings screen and the error log.
- [AI providers and usage limits](ai-platform.md): the settings and environment keys the providers use.
- [Notifications and WhatsApp](notifications.md), [Reports, insights and the smart
  profile](insights.md), [Plans and payments](billing.md): the scheduled jobs registered here.
- [Money: expenses, wallets, budgets, goals and businesses](money.md): the rollups the reconciliation job
  repairs, and the taxonomy migration job.

## Capture resource accounting
Capture's v4 path has dedicated daily cost, per-owner monthly token and leased reservation tables, introduced by
additive migrations 0044/0045. Daily-row locks coordinate admission and settlement across replicas; unknown billed
usage remains reserved while capacity expires after a minute. They have 60-day retention and owner-pair indexes;
account deletion removes user-owned budget rows but preserves the anonymous aggregate daily cost. Optional-table
retention policies first check schema availability, so deploying disabled feature code before its migration does
not generate missing-table retention failures. Pending capture model jobs no longer expire at seven days.


The settings accessor accepts an existing transaction for an uncached read on that same connection. The financial writer requests a shared lock on the cutover flag, held to commit; activation takes its exclusive lock before counting legacy rows. Uncommitted settings never enter the process cache.


Capture duplicate-evidence waiting events share the 30-day review retention policy. The settings accessor share-lock mode also gates post-provider writes against an operator stop or qualification change.


Migration 0076 adds the reading each message took to `capture_ai_reservations`, and `capture_drop_days`, how many bank messages were dropped as one-time codes by Cairo day and
catalog source, kept 90 days; it holds no person and no message.

Migration 0046 adds only `capture_questions`, with owner/event uniqueness and owner/status/day plus retention indexes,
relations in application code and storage class E. Optional-table checks in the existing purge transaction cover
new questions/resource counters before additive migrations are installed. The question flag remains false by
default; only a disposable local MySQL was migrated. Question display/answers and contact alias changes share the
identity lock with ledger writes. No network/model call is made while that transaction is held.

Authenticated clients can read the purpose catalog through taxonomy.get, including its version, stable ids, Arabic and English labels, icons and group. Version 2.1 adds packaged snacks and drinks under groceries and marketing and shipping under work. Marketing and shipping also have stored work subcategories. Shared save inputs retain the stated direction of investment movements.

Migration 0053 adds versioned purpose ids to expenses. When the saved evidence establishes a purpose, the ledger writer stores the ids alongside the existing filing. Nullable ids retain broad historical meanings. The maintenance command `npx tsx scripts/agent/backfill-recording-purpose.ts local 123` previews one account. Adding `--apply` locks each batch, sets only unversioned purpose fields and preserves ledger dates, amounts and update timestamps. Repeating the command skips completed rows.

Migration 0054 adds the versioned purpose of an explicit user correction to a learned rule. This preserves the selected leaf when two leaves share an accounting name.

Migration 0055 adds recording_requests. A request belongs to the signed-in identity pair and has a replay key, a Cairo billing period and a time-limited reservation. The admission transaction locks the account before checking its remaining recording allowances. Retention removes old request records after sixty days.

Migrations 0056 and 0057 add a nullable recording payload digest and `ledger_commitment_jobs` respectively.
The queue keeps an owner, a ledger entry and its next attempt time. Completion, deletion of the entry, or
account erasure clears the job. Apply both additive migrations before serving traffic with the new build.

The commitment matching scheduler consumes the durable ledger queue for both typed and captured payments.
The capture-specific plan feature is checked when bank jobs run. A recent scan covers rows written by an
older build before they were added to the queue at ledger commit time.

Migration 0069 adds `scheduled_cashflows.opening_recorded`, `user_contacts.archived_at` and
`cashflow_settlements.client_request_id` with its unique key per owner, and `cashflow_settlements.closes_due`
(decision 0093). Migration 0070 adds `readiness_probes` for `/ready`'s write check. Migration 0071 gives
`expenses` its layout by owner and date (decision 0094). Migration 0072 adds `local_users.phone_verified_at`,
`installation_id` with owner-installation indexes on `sessions` and `push_subscriptions`, and
`capture_ai_days.free_cost_usd`, what the Free plan's bank-message readings cost in a day; it clears unlinked
`whatsapp_contacts.bsuid` rows. Migration 0073 adds `store_accounts`, the values an account buys with in the stores.
Migration 0074 gives `expenses` the columns that say what an entry is and adds `ledger_day_checks` (decision 0095). Migration 0075 adds
`ai_consents`, each yes to AI reading with its version, the companies it named and when it was taken back (decision 0096). Migration 0077 adds
`local_users.google_union_id`, the Google account that opens a phone account, and `goal_contributions`, what was put aside for a goal. Migration 0078 adds
`scheduled_cashflows.stopped_on`, the day a commitment was paused or ended. Migration 0079 adds the
indexes the app's bounded reads use and `user_wallets.settled_from`, `settled_to` and `settled_moved`, the older part of a balance (decision 0098). Migration 0080
adds `notification_sends`, a message to many people and how far it got, `scheduled_cashflows.next_reminder_at`, what became of each reminder and
notification, and an index on the WhatsApp messages Meta bills. Migration 0082 adds `ai_token_ledgers.outcome`,
`ai_cost_monthly.channel` (with its updated unique key and `billing_period` index), `capture_events.corrected_at`,
`capture_events_user_linked_idx` on `capture_events`, and `clarifications_status_created_idx` on `pending_clarifications`.
Migration 0083 adds `last_streak_at` indexes on `users` and `local_users`.

The tRPC error formatter in `api/middleware.ts` forwards `limitKind` alongside `retryAfterSeconds` on structured error
responses, and `resolveRecordedAt` in `api/lib/app-time.ts` bounds client-supplied offline timestamps to within 30 days
in the past and 5 minutes ahead of server time. In the Flutter app, `AccountScope` configures a root Riverpod retry
policy (`appProviderRetry`) that never retries server answers (`ApiException`) and caps lost-connection retries at two
with jitter.

## Mobile output contracts
Every procedure in `MOBILE_OUTPUT_PROCEDURES` and `MOBILE_AI_OUTPUT_PROCEDURES` (ledger, money, wallet, commitment,
calendar, budget, goal, contact, capture and monthly insights) declares its Zod output schema in
`contracts/ledger-entry.ts` and `contracts/mobile-outputs.ts` and enforces it with `.output(...)` in its router so
`tsc -b` and runtime tRPC validation reject renamed, missing or mistyped fields. `npm run atlas`
(`scripts/atlas/emit/dart.ts`) emits matching Dart DTOs into
`mobile/packages/smartspend_api/lib/src/generated/contracts.g.dart`, backed by strict decoders in
`mobile/packages/smartspend_api/lib/src/json_parse.dart` (`ApiContractException`, including `requirePayloadObject`,
`requirePayloadList` and `requireDynamic`) so required fields fail loudly rather than defaulting to zero. Live MySQL
responses for every contracted procedure are verified by `tests/mobile-contracts-db.test.ts` (checking key coverage
across all array elements, not only index `0`) against `contracts/mobile-contract-fixtures.json`, which Flutter's
`mobile/app/test/contract/recorded_contract_test.dart` decodes on every mobile CI run.
