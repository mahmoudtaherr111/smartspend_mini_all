# Deploying SmartSpend

Written from `Dockerfile`, `docker-compose.yml`, `package.json`, `api/boot.ts`, `api/server.ts` and `api/lib/env.ts`.
Update this page in the same change when any of them changes.

## What runs in production
`npm run build` builds the admin console into `dist/admin` and bundles `api/boot.ts` into `dist/boot.js`; the website
is parked (decision 0050) and not built. `npm start` runs `node dist/boot.js` with `NODE_ENV=production`: one Node
process on `PORT` (default 3000) that serves

- the API: tRPC, the SMS ingestion sub-app, Google OAuth, the WhatsApp and Paymob webhooks;
- the live voice WebSocket at /api/voice/v2, after an origin check;
- the admin console from `dist/admin` at /admin/;
- `/` with `{ service, console }`, `robots.txt` refusing every crawler, and 404 for any other path. With
  `SERVE_WEB_APP=true` and a `npm run build:web` build it serves the website from `dist/public` again;
- GET /health, which returns `{ status, timestamp }`, and GET /ready, which also stores a row in MySQL, pings
  Redis and checks that no migration in `db/migrations/meta/_journal.json` is pending (`migrationsReady()` /
  `areMigrationsCurrent()`), and answers 503 when any fails.

Every route and scheduled job is listed in [entrypoints](../atlas/entrypoints.md).

The bundle is an ES module, but CommonJS code inside it calls `require`, so the esbuild banner defines one with
`createRequire`. The banner imports it as `__bannerCreateRequire`: esbuild cannot rename around banner text, and a
bundled package that imports `createRequire` itself (sharp 0.35 does) would stop the server with a SyntaxError before
its first request. Sentry and node-cron stay outside the bundle and load from `node_modules`. `npm run test:build`
starts `dist/boot.js` and `dist/server/server.js` and asks each for /health; `npm run test:build:web` checks the
website's build.

## Docker
The image starts from node:22-alpine, matching CI's Node 22 line, runs `npm run build`, and starts `node dist/boot.js`
on port 3000 with `NODE_ENV=production` (not `npm start`, which goes through the development tool `cross-env`) as the
non-root `node` user (UID/GID `1000:1000`), with `/app/storage/uploads` created writable for that user. When upgrading an
existing VPS whose `app_storage` volume was previously created as `root`, run a one-time ownership migration before
restarting the app:

```bash
docker compose -f docker-compose.prod.yml run --rm --no-deps --user 0 app chown -R 1000:1000 /app/storage
```

Node 20
has reached end of life ([Node.js release schedule](https://nodejs.org/en/about/previous-releases)). It contains `dist`,
`db/migrations`, `package.json` and a `node_modules` installed with `npm ci --omit=dev` — the bundles read only Sentry,
node-cron and native binaries from it — so no development package reaches it. `dist/migrate.js` and `dist/db-doctor.js`
run the migrations and the schema check from the image (see Database).
The build context excludes environment files, `.agents`, Playwright reports and test results, nested `node_modules`,
and the native projects (`android/`, `ios/`), which the web and server image never uses.

Install with the checked-in lockfile. The gRPC JavaScript override in `package.json` pins `1.14.5` across Firebase's
client and admin dependency trees to close its high-severity advisory; removing it requires rechecking
both trees with `npm audit`. The patched lockfile still reports moderate advisories in Drizzle Kit's
development esbuild tree and ExcelJS's UUID tree. The security gate fails on a High or Critical finding in the
runtime packages (`npm audit --omit=dev --audit-level=high`) and on a Critical one anywhere: Tailwind 3's
development glob tree (chokidar, micromatch, fast-glob) carries a High braces advisory that has no patched release
and that only the content patterns in `tailwind.config.js` reach. Passing the gate does not mean there are zero
advisories. Do not use `npm audit fix --force` to downgrade
those parent packages. Development/test dependencies include Undici 8, requiring Node 22.19 or newer.

`docker-compose.yml` defines the local development stack:

| Service | Image | Host port | Notes |
| --- | --- | --- | --- |
| mysql | MySQL 8.4 | `MYSQL_PORT`, default 3308 | needs `MYSQL_PASSWORD` and `MYSQL_ROOT_PASSWORD` in `.env` |
| redis | Redis 7.4 | `REDIS_PORT`, default 6379 | |
| app | built from the Dockerfile | `APP_PORT`, default 3000 | profile `app`; reads `.env`, and compose points `DATABASE_URL` and `REDIS_URL` at the two services |

Local services for development: `docker compose up -d mysql redis`. The whole stack:
`docker compose --profile app up -d --build`. The app service mounts no volume.

### Production VPS Deployment (`docker-compose.prod.yml`)

| Service | Image | Ports / Network | Notes |
| --- | --- | --- | --- |
| migrate | `${SMARTSPEND_IMAGE:-smartspend-api}:${SMARTSPEND_IMAGE_TAG:-latest}` | none | Applies the pending migrations and ends; `app` and `worker` start only after it succeeded |
| app | the same image | `127.0.0.1:3000:3000` | Answers people; runs no jobs (`ENABLE_CRONS=false`); healthcheck on `/health` |
| worker | the same image | none | Runs the scheduled jobs (`ENABLE_CRONS=true`), with no time limit on the database |
| mysql | MySQL 8.4 | none, internal network | `--innodb-buffer-pool-size=3G`; `mem_limit` defaults to `5g`; reach it with `docker exec smartspend-mysql mysql` |
| redis | Redis 7.4-alpine | none, internal network | `--maxmemory 1gb --maxmemory-policy volatile-lru`; AOF persistence; `mem_limit` defaults to `2g` |
| certs-init | MySQL 8.4 (for openssl) | none | Writes a self-signed certificate once, so the proxy can start before the real one exists |
| proxy | Nginx 1.27-alpine | `80:80`, `443:443` | TLS for `SMARTSPEND_DOMAIN`; loads the certificate again whenever certbot writes a newer one; answers a plain "being worked on" message while the app is stopped |
| certbot | Certbot latest | volume mounted | Issues the certificate for `SMARTSPEND_DOMAIN` and renews it |
| ops | MySQL 8.4 (for its client and openssl) | none | Takes the backups and watches the server ("Backups and alerts") |
| backup-offsite | rclone | none | Copies the backups to `BACKUP_REMOTE`, checks them and prunes old ones |

Every service has a `mem_limit` (sized for a 10 GB host and configurable for `mysql`, `redis`, `migrate`, `app` and
`worker` through `MYSQL_MEM_LIMIT`, `REDIS_MEM_LIMIT`, `MIGRATE_MEM_LIMIT`, `APP_MEM_LIMIT` and `WORKER_MEM_LIMIT`).
`oom_score_adj` keeps `mysql` and `redis` protected ahead of `app` and `worker`. Compose passes `DB_HOST`, `DB_PORT`,
`DB_USER`, `DB_PASSWORD` and `DB_NAME` separately so database passwords with characters like `#`, `/`, `@`, `?`, `%` and
`$` work without URL encoding. Always single-quote `MYSQL_PASSWORD='...'` and `MYSQL_ROOT_PASSWORD='...'` in `.env` so
Docker Compose, `scripts/vps/lib.sh` and `dotenv` preserve `$` and `#` identically.

`.github/workflows/docker-image.yml` builds and publishes the server image to GitHub Container Registry
(`ghcr.io/<owner>/<repo>`) after `CI — SmartSpend AI` succeeds on `main` (tagging both the 7-character commit SHA and
`latest`), on `v*.*.*` tags, and on manual dispatch. For private GHCR packages, authenticate Docker on the VPS once with
a token that has `read:packages` scope (`echo "$GHCR_TOKEN" | docker login ghcr.io -u <github-user> --password-stdin`).
Start or update with `bash scripts/vps/update.sh`: when `SMARTSPEND_IMAGE` names a registry path (or
`--image <repo[:tag]>` is passed), it pulls the tagged image without building on the live host; otherwise it warns and
builds locally tagged with the strictly 7-character git SHA (and updates `:latest`) so the previous image stays available.
With `--build` and no explicit `--tag`, `update.sh` still prefers the 7-character git SHA even if `.env` sets
`SMARTSPEND_IMAGE_TAG=latest`, and warns when the target image reference matches the active image.
Before replacing containers, `update.sh` records the active and previous image references in `.deploy-state` so
`scripts/vps/rollback.sh --previous` can revert cleanly; when `--git-ref` is omitted, `rollback.sh` checks every
`app_stops` migration inside the target image before restoring data or switching containers, and polls `/ready` after
switching. Set `ALERT_WEBHOOK_URL` as a GitHub Actions repository secret so `.github/workflows/ci.yml`'s `notify-failure` job can alert
on `main` failures, and enable GitHub branch protection on `main`. It runs `migrate` on its own while the running app goes on
answering, and replaces the containers only after it succeeded; a failed migration leaves the running release in place.
When a waiting migration is one the running app cannot work beside, the script stops the app and the jobs first and
people are told the server is being worked on until the new release is up. Do not update with `up -d --build`: Compose
removes the old containers before the migration step runs. A `docker compose` command on this file stops with the missing
name when a required setting is absent. The first install and the recovery drill: [VPS Move Plan](vps-move-plan.md).

### What the owner sets up once
In `.env` (see `.env.example`), besides the server's own variables:

| Setting | What it is, and the step that only the owner can take |
| --- | --- |
| `SMARTSPEND_DOMAIN` | The server's domain. Buy it and point its DNS A record at the server before the first start. |
| `CERT_EMAIL` | Where Let's Encrypt writes about the certificate. Setting it accepts Let's Encrypt's terms. |
| `SENTRY_DSN` | A Sentry project (or a compatible service) for errors of the server and of the phone app. |
| `ALERT_WEBHOOK_URL` | Something that rings: a Telegram bot (`https://api.telegram.org/bot<token>/sendMessage?chat_id=<id>`), Slack or Mattermost. |
| `HEARTBEAT_URL` | A check at a monitoring service that alerts when it is not called for 5 minutes. Add a second check there on `https://<domain>/ready` and on the certificate's expiry. |
| `BACKUP_PUBLIC_KEY_FILE` | On your own computer: `openssl genrsa -out backup-private.pem 4096` then `openssl rsa -in backup-private.pem -pubout -out backup.pub`. Copy only `backup.pub` to the server. Keep the private key in a password manager and on a second place: without it no backup opens. |
| `BACKUP_REMOTE` | Storage at another provider than the server's (S3, R2, Backblaze...), such as `offsite:bucket/smartspend`. Its credentials go in `backup-remote.env` beside `.env`, as rclone reads them: `RCLONE_CONFIG_OFFSITE_TYPE`, `RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID` and so on. |

Keep a copy of `.env` itself in the password manager too: `AI_GATEWAY_SECRET` opens the provider keys stored in the
database.

## Database
The schema is `db/schema.ts`. `npm run db:generate` writes SQL migrations to `db/migrations` (configured in
`drizzle.config.ts`); review them, then `npm run db:migrate` (`scripts/db-migrate.ts`) applies them to `DATABASE_URL`
and records them as drizzle-kit does. In production the `migrate` service runs the same program from the image
(`node dist/migrate.js`), from `scripts/vps/update.sh` and on every `up`; to run it alone: `docker compose -f docker-compose.prod.yml run --rm migrate`.
`npm run db:push` is only for a throwaway local database.

The program is written for a database in use. A change waits five seconds for the reads that are running, steps aside
and tries again, so requests behind it are never held longer. On a table of a million rows or more
(`MIGRATE_LARGE_TABLE_ROWS`) it makes a change only with `ALGORITHM=INSTANT`, or `INPLACE, LOCK=NONE`; a change that
would copy the table is refused, to be made with an online schema tool or written with `ALGORITHM=COPY` and run with
the app stopped. A migration adds; what it replaces is removed a release later, so the release before it still runs
and going back is a change of code only (`scripts/vps/rollback.sh --git-ref <ref>`).

A migration that cannot be made that way carries the line `-- needs: app stopped`; `0074_ledger_movement_columns.sql` is
one. On a database in use the program changes nothing and ends with 3 until it is run with `--app-stopped`
(`npm run db:migrate -- --app-stopped` where there is no `update.sh`: stop the server and the jobs first). The migration
leaves its name in the migration journal, and each full backup taken after it carries the name in its manifest, so
`rollback.sh` refuses a release that lacks it unless the data goes back too
([how](vps-move-plan.md#updating-and-going-back)).

`npm run db:doctor` (in production `docker compose -f docker-compose.prod.yml run --rm --no-deps migrate node
dist/db-doctor.js`) reads the database and prints how it differs from `db/schema.ts` and which migrations it has
recorded; it changes nothing. `scripts/vps/preflight.sh` (which accepts `--image` / `--tag` or defaults to the running
container's image) checks live schema drift against the currently running `smartspend-app` container with `--strict`,
then checks database connectivity and the incoming image's migration journal with `--check-journal` (verifying that
`__drizzle_migrations` matches a valid prefix of `db/migrations/meta/_journal.json` and listing pending migrations without failing on
unapplied schema additions). CI continues to run plain `--strict` after `db:migrate`. For a database made with
`drizzle-kit push` or by hand, which has tables and no record of migrations: when the schema matches,
`db-doctor.js --baseline` records every migration as applied; when it does not, the doctor lists the differences to bring
in line first. `0027_reconcile_schema.sql` fails only if `pro_subscriptions.transaction_id` or `users.email` holds
duplicate values, which its unique indexes refuse.

## Backups and alerts
The `ops` service seals every copy with the public key and `backup-offsite` takes it off the server:

- a full logical dump every day at `BACKUP_FULL_HOUR_UTC`, in `BACKUP_DIR/full/<time>/`, moved into place only after
  the dump's closing line was found, with a manifest holding its checksum, when the dump ended, its place in the binary
  log and each table's row count. It is not started when the disk has no room for it, and one that fails is tried again
  an hour later, with an alert;
- the binary logs, closed and copied every five minutes, so the data can be brought back to a chosen minute;
- locally the newest three fulls (`BACKUP_LOCAL_KEEP`), off the server `BACKUP_KEEP_DAYS` days (30). Each file is
  compared with what arrived once, when it is copied.

`scripts/vps/watch.sh` runs every minute and sends to `ALERT_WEBHOOK_URL`, at most once an hour each: no copy off the
server, the newest full older than 26 hours or the newest changes older than 30 minutes, a disk past 70%, the app or
the worker not ready, no scheduled job for 15 minutes, a certificate with under 14 days left. It calls
`HEARTBEAT_URL` only when nothing is wrong. It also keeps a `disk.reserve` file (`BACKUP_DISK_RESERVE_GB`, 5) in
`BACKUP_DIR` and deletes it when the disk passes 95%, which gives the database room to finish what it holds.

Restore with `scripts/vps/restore.sh` (run it with `sudo`; [VPS Move Plan](vps-move-plan.md#restore)). It accepts only
a full with a manifest whose checksum matches and whose dump ends properly, loads it into an empty database while the
app and the jobs are stopped, compares the row counts, replays the binary logs up to `--until` when asked, and switches
the two databases in one `RENAME TABLE`. A restore that stops part way leaves the app stopped and prints how to start
it. A table with far fewer rows than were counted is refused; `--accept-fewer-rows` takes the copy after you checked
why. `--drill` does everything but the switch, and drops the copy.

## Releases
`.github/workflows/android-release.yml` and `.github/workflows/ios-release.yml` build against `https://<SMARTSPEND_DOMAIN>`, read from
the repository variable of that name, and on a `v*.*.*` tag (or a manual store run) they fail when a setting is missing
(`scripts/release/require-settings.sh`) or `/health` on that address does not answer. Variables: `SMARTSPEND_DOMAIN`,
`GOOGLE_SERVER_CLIENT_ID`, `GOOGLE_IOS_CLIENT_ID`, `TURNSTILE_SITE_KEY`. Secrets: `ANDROID_KEYSTORE_BASE64`,
`KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`, `GOOGLE_SERVICES_JSON_B64`, `GOOGLE_SERVICE_INFO_PLIST_B64`,
`APPLE_CERT_BASE64`, `APPLE_CERT_PASSWORD`, `APPLE_PROVISION_PROFILE_BASE64`, `APPLE_TEAM_ID`. A manual test build may
name another server in the `api_url` input and goes without what is missing.

## Environment
The server validates its environment at boot in `api/lib/env.ts` and exits when a required variable is missing. The
current list, with defaults and the files that read each variable, is in [env](../atlas/env.md); `.env.example` is the
template. Decide these explicitly in production:

| Variable | What it controls |
| --- | --- |
| `APP_URL` | The public origin: allowed origins, links in notifications, WebAuthn. The default is http://localhost:5173. |
| `FRONTEND_URL`, `ALLOWED_ORIGINS` | Further exact origins allowed to call the API and open the voice WebSocket. |
| `TRUST_PROXY`, `TRUSTED_PROXY_IPS`, `TRUSTED_PROXY_HEADER` | Client IPs behind a reverse proxy. The list takes addresses and ranges (172.16.0.0/12), and the server refuses to start on an entry it cannot read. Without them per-IP limits see the proxy's address; the server logs a warning. |
| `DB_READ_TIMEOUT_MS` | How long one read may run in the database, 10 seconds unless set; 0 is no limit. |
| `DB_POOL_WAIT_MS`, `DB_STATEMENT_TIMEOUT_MS` | How long a request waits for a database connection (5 seconds) and for one statement (20 seconds) before it is answered with "try again"; 0 is no limit. |
| `ALERT_WEBHOOK_URL` | Where admin alerts also go, so that they ring. |
| `REDIS_URL` | Shared rate limits and caches. Without Redis in production, the cache helpers in `api/lib/redis-client.ts` fall back to memory only when `AI_ALLOW_MEMORY_CACHE_IN_PRODUCTION` is true, and rate limits fall back to per-process memory with a warning. |
| `ENABLE_CRONS` | Scheduled jobs run only where it is true. `.env.example` sets false and development compose does not override it; production compose sets it to true in the `worker` service only; without it nothing expires subscriptions, builds monthly reports, applies retention, reconciles rollups or deletes expired sessions. Each job takes a MySQL advisory lock, so enabling it on several instances is safe. |
| `PAYMOB_API_KEY`, `PAYMOB_INTEGRATION_ID`, `PAYMOB_IFRAME_ID`, `PAYMOB_HMAC_SECRET` | Payments. The webhook answers 503 when `PAYMOB_HMAC_SECRET` is empty, in every environment, so set it wherever Paymob is set up. |
| `BILLING_SIMULATE` | Accepts demo transaction ids in upgrades. Never true in production. |
| `TURNSTILE_SECRET_KEY`, `VITE_TURNSTILE_SITE_KEY` | Cloudflare Turnstile in front of the WhatsApp verification code. In production the code request is refused without the secret, and Cloudflare's test values are not accepted; the site key is built into the web app and shows the widget on the sign-up form. |
| `JWT_SECRET` | Signs sessions. While `AI_GATEWAY_SECRET` is unset it also seals the provider keys saved in the admin console, and rotating it then loses them. Production requires at least 32 characters; generate a long random value. |
| `AI_GATEWAY_SECRET`, `AI_GATEWAY_SECRET_PREVIOUS` | Seal the provider keys saved in the admin console. Set `AI_GATEWAY_SECRET` before rotating `JWT_SECRET`: at the next boot every stored key moves to it, and the providers tab shows which secret each key is on. To rotate it, put the old value in `AI_GATEWAY_SECRET_PREVIOUS` and the new one in `AI_GATEWAY_SECRET`, deploy, and remove the old value once no key shows it. |
| `SUPPORT_EMAIL` | The address shown on the public `/privacy` and `/delete-account` pages for someone who cannot sign in. Without it those pages name only the app. |
| `SUPPORT_WHATSAPP` | A WhatsApp number (international digits, no `+`) shown with the address on the app's sign-in screen and password-reset sheet, and on the public pages. |
| `SENTRY_DSN` | Error reporting: every error the server logs, a request or a job that fails, and the phone app's Dart errors (class, stack frames and screen only). Required by the production compose file. |
| `WHATSAPP_CLOUD_ACCESS_TOKEN`, `WHATSAPP_CLOUD_PHONE_NUMBER_ID`, `WHATSAPP_CLOUD_WABA_ID`, `WHATSAPP_CLOUD_APP_SECRET`, `WHATSAPP_CLOUD_VERIFY_TOKEN`, `WHATSAPP_CLOUD_API_VERSION` | Meta WhatsApp Cloud API for verification codes, reports, reminders and the WhatsApp assistant. Without the token and phone number id nothing is sent; without the app secret and verify token the webhook refuses everything. Step-by-step setup (including Turnstile and `whatsapp_otp_enabled`): [whatsapp-owner-setup-ar.md](whatsapp-owner-setup-ar.md). |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, `GOOGLE_PLAY_PACKAGE_NAME`, `GOOGLE_PLAY_PUBSUB_AUDIENCE`, `GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT` | Google Play Developer API verification and Pub/Sub RTDN webhook authentication for Android subscriptions. |
| `APPLE_STORE_BILLING_ENABLED`, `APPLE_BUNDLE_ID`, `APPLE_IAP_ISSUER_ID`, `APPLE_IAP_KEY_ID`, `APPLE_IAP_PRIVATE_KEY`, `STORE_TEST_ACCOUNTS` | Apple App Store Server API verification for iOS subscriptions and optional comma-separated sandbox/test accounts. |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | Firebase Cloud Messaging (FCM) push notification delivery for mobile and web clients. |
| `GROQ_API_KEY`, `FIREWORKS_API_KEY`, `NVIDIA_API_KEY` | Optional additional AI provider API keys alongside `GEMINI_API_KEY`. |
| `ADMIN_ALLOWED_IPS`, `STAFF_SESSION_HOURS` | Optional IP/CIDR allowlist for `/admin` and staff procedures, and duration (1–24 h, default 8) of staff second-step verification. |
| `SERVE_WEB_APP` | Default `false`. Set `true` only if serving a built parked website (`dist/public`). |
| `LOG_SLOW_QUERIES`, `SLOW_QUERY_THRESHOLD_MS` | Logs SQL queries slower than the threshold (default `true`, `100` ms). |

## More than one instance
State kept in process memory does not cross processes: the classification result cache, muscle memory and the
settings cache (`api/AGENTS.md`, rule 6). Phone challenges for sign-up, WhatsApp sign-in and phone changes are
stored in `whatsapp_otp_codes`, so replicas share their state. Meta sends the code and the person types it back
(`api/services/phone-challenge.ts`); only its HMAC is stored.

## Standalone API and parked website
- API: `npm run backend:build` bundles `api/server.ts` into `dist/server/server.js` with the same banner and the same
  packages left outside, and `npm run backend:start` runs it
  (the script uses POSIX shell syntax for `NODE_ENV`). It loads `.env`, registers the same routes and jobs and serves the
  voice WebSocket, but serves neither the admin console nor the web app: `/admin/` answers 404 there. Production runs
  `dist/boot.js`, which serves the console.
- The website is parked and not deployed (decision 0050). Its separate `frontend:dev` and `frontend:build` scripts remain
  for development. If it is brought back, review the API origin and its `SameSite=Lax` session cookie before deploying it.

## Mobile
- `android/` and `ios/` are the parked website's Capacitor shells (decision 0050), never released; their copied web
  build still carries the old in-website admin screen. The phone apps are `mobile/`.
- `mobile/` is the Flutter app. `.github/workflows/android-release.yml` (a `v*.*.*` tag or a manual run) builds the
  store bundle and APKs, which request no SMS permission, and the SMS build (`--android-project-arg=smartspend.sms=true`,
  artifact `smartspend-sms-apk`) for sideloading until Google Play approves the SMS declaration. Both call
  `https://<SMARTSPEND_DOMAIN>` (see Releases). Both release workflows, Android and iOS, take the store version from the `v*` tag (or
  a manual input, then `mobile/app/pubspec.yaml`) and the build number from the run, so a store build is never older
  than `CAPTURE_MIN_CLIENT_VERSION` in `api/capture-v1-routes.ts`, which refuses bank messages from older builds
  (`tests/knowledge/release-version.test.ts`).

## Bank-message capture in production
Decision 0049; the system is [bank and wallet messages](../systems/bank-messages.md).
- Nothing to switch on: `capture_enabled` and `capture_questions_enabled` are on unless an admin sets them to `false`.
- On the replica with `ENABLE_CRONS=true`, boot runs the `cashflow-cutover` job, then every ten minutes until it is
  active. On a new database it activates at once; with legacy rows it cannot resolve it alerts the admins, and
  `npm run ledger:cashflow` (from a checkout with dev dependencies, not the image) shows them.
- The model is the admin's route for the `sms` purpose in the AI providers screen; without one, the server's
  `GEMINI_API_KEY`. Use a paid tier that does not train on requests: messages carry names. Set a second provider with
  its prices so an outage of one is covered.
- Before opening to people, score real messages on a private machine: `npm run bench:capture -- --cases <file.json>`
  (keys from the environment, or `DOTENV_CONFIG_PATH=<.env>`). It prints case ids and totals, never message text.
