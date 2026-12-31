# Privacy: implementation references

This is a starting point for reviewing privacy disclosures, not a completed App Store or legal questionnaire. Code and
configuration alone do not establish legal bases, statutory retention periods, actual deployment settings, or all
third-party SDK and provider practices. Review those separately before publishing a disclosure.

## Data and retention in code

- The ledger stores transactions in `expenses` (`db/schema.ts`); `api/jobs/data-retention-job.ts` does not impose a
  ten-year expiration on that table. User-owned ledger rows are included in the account purge.
- The retention job lists individual policies in `RETENTION_POLICIES`. For example it targets captured signals after
  30 days and, where enabled with consent, redacted capture samples after 365 days. It runs only when cron jobs are
  enabled, and a failure for one policy is caught and logged. These are code thresholds, not a guarantee of deletion
  at an exact time or a statement of legal obligations.
- The Flutter account deletion screen calls `profile.deleteMyAccount`; the API verifies confirmation and, for local
  accounts, the password, then calls `purgeUserData` in a transaction and invalidates the principal. See
  [accounts](../systems/accounts.md) and `api/services/user-purge-service.ts` for scope. This is not a scheduled
  30-day deletion process. Assess backups and third-party data separately.
- What a person writes, says, photographs and asks goes to an AI company only after their yes (`api/lib/ai-consent.ts`,
  decision 0096). `/privacy` names the companies the server is set up with when it is opened.
- Android bank-message capture and its redaction, consent and provider path are described in
  [bank messages](../systems/bank-messages.md). The app can transmit data to configured AI providers; avoid a blanket
  claim that no data is shared without examining the current provider configuration and disclosure rules.
- Flutter dictation records a temporary audio file, reads and deletes it, then sends the audio for transcription
  (`mobile/app/lib/src/features/ledger/voice/audio_recorder_service.dart`). It is not accurate to say no raw audio file
  is ever stored. Review provider processing and failure paths separately.

- The Flutter app reports its own errors to the server (`api/client-report-router.ts`): the error's class, the stack
  frames, the screen's route pattern, the platform and the app version, never the error's message. A signed-in person's
  user id and type are kept with it, and the server passes it to the error reporter named by `SENTRY_DSN`. Declare it
  as crash data, linked to the person, in both store forms.

## Data flows leaving the phone and external systems

Every external system wired into runtime code is listed in `docs/architecture/externals.json`. Review this table
against actual deployment configuration, enabled providers, and third-party terms before submitting store forms.

| Data / flow | Where it goes | Retention / notes | Switch or consent |
| --- | --- | --- | --- |
| Account profile (name, phone or Google email/photo), password hash, sign-in IP & device | Our server (`mysql`, `redis`); Google Sign-In uses `google-oauth` | Kept until account deletion; backups expire separately (~30 days per `/privacy`) | Required to use an account |
| Financial ledger (transactions, wallets, budgets, goals, commitments, contacts) | Our server (`mysql`, `redis`) | No automatic expiry on `expenses`; removed on account purge | Required for ledger features |
| Assistant chat conversations & long-term memory | Our server (`mysql`, optional `qdrant` vector store); text sent to configured AI provider | User can inspect/delete memory in app; removed on account purge | AI consent (`api/lib/ai-consent.ts`, decision 0096) |
| Typed sentences & dictated voice audio | Temp file on phone (deleted after read) → our server → configured AI provider (`gemini`, `anthropic`, `groq`, `fireworks`, `nvidia`, `deepseek`, `openrouter`) | Voice recordings are not stored on the server after reading | AI consent (`api/lib/ai-consent.ts`) |
| Live voice call audio (`/api/voice/v2`) | Our server → Google Gemini Live (`gemini`) | Spoken transcript words are not stored on the server | AI consent (`api/lib/ai-consent.ts`) |
| Receipt photos | Our server → configured AI provider | Receipt photos are not kept on the server after reading | AI consent (`api/lib/ai-consent.ts`) |
| Android bank & wallet messages | Filtered on phone; sent to our server → configured AI provider for reading | Redacted before storage/AI (phone, card, account numbers hidden; names stay). Signals targeted by 30-day retention (60 days if held for plan limit); see `api/public-pages.ts` | Separate capture + AI-reading consent (`api/lib/capture/consent.ts`) |
| iPhone bank & wallet messages (`RecordBankMessageIntent`) | Shortcuts automation passes message to app → filtered on phone (sent if shortcut omits sender) → our server → configured AI provider | Queued locally outside iCloud backups if offline; same redaction & retention as Android | Separate capture + AI-reading consent |
| WhatsApp messages (OTP codes, reports, reminders, assistant chat) | Meta Cloud API (`whatsapp`) | Delivery/billing status tracked in `whatsapp_messages` | Phone sign-up/reset, WhatsApp linking, marketing opt-in/STOP |
| Push notifications | Firebase Cloud Messaging (`firebase`); Web Push (`web-push`) for parked web | Device push tokens removed on sign-out/purge | Phone notification permission |
| Crash & error reports | Our server → Sentry (`sentry`) when `SENTRY_DSN` is set | Error class, stack frames, route pattern, platform, app version, user id/type; no error message text | Active when `SENTRY_DSN` is configured |
| Bot protection on OTP requests | Cloudflare Turnstile (`turnstile`) | Verification token and client IP sent during OTP generation | Active when `TURNSTILE_SECRET_KEY` is configured |
| Store subscriptions & purchase receipts | Google Play (`google-play`) / Apple App Store (`app-store`) | Purchase/event ledger in `store_purchases` / `store_events` | User initiates purchase |
| Web checkout (parked website only) | Paymob (`paymob`) | Not used by the Flutter mobile app (`docs/systems/billing.md`) | Parked (`SERVE_WEB_APP=false`) |
| Market reference prices (gold, FX) | `gold-api`, `exchange-rates` | Public reference rate fetches; no user data sent | Server-side fetch only |
| Public brand logos | `object-storage` (local disk or S3/R2 when configured) | Stores only public service and bank brand logos (`brand-logos/`); no user personal data | Server-side logo fetch (daily job & admin refresh) |
| First-party in-app sponsored ads & usage telemetry | Our server (`mysql`) via `ads.list`, `ads.recordImpression`, `ads.click` | Records `ad_impressions` (user id/type + client IP), `ad_clicks` (user id/type), and `ai_usage_logs`; no third-party ad network | Controlled per plan by `feature_ads_<plan>` |
| Third-party ads / marketing analytics SDKs | None wired in `mobile/app/pubspec.yaml` | Confirm before adding any ad/analytics SDK | — |

Note: `capacitor` in `docs/architecture/externals.json` belongs only to the parked website shells (`android/`, `ios/`),
which are never deployed (decision 0050).

## iOS manifest

`mobile/app/ios/Runner/PrivacyInfo.xcprivacy` declares tracking false, no tracking domains, and the accessed API
reason codes `CA92.1`, `C617.1` and `35F9.1`. It declares financial information, phone number, email address, name,
user and device IDs, audio data, photos or videos, emails or text messages, other user content, crash data and customer
support as linked, not tracking, for app functionality. Those are manifest declarations;
they are not proof that the declarations cover every app or dependency behaviour.

## Transport and account deletion

The supplied Nginx configuration permits TLS 1.2 and 1.3, not only TLS 1.3. Whether a particular deployment uses it
and how all connections are protected depend on deployment configuration. The Flutter app exposes account deletion
in settings, and the API serves `/delete-account` and `/privacy` (`api/public-pages.ts`), the two addresses the store forms
ask for. Check both on the deployed host before giving them.
