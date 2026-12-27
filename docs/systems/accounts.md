# Accounts, sign-in and security

How people get in and stay in: Google sign-in, phone numbers with passwords, passkeys, sessions and logout, the app
lock on the device, the sign-in of the Flutter app in `mobile/`, and the protections every request passes through (origins, headers, client IP, rate limits, login
protection, ownership checks, upload checks, bot protection). Also account changes and account deletion.

- Facts generated from the code, with diagrams: [docs/atlas/systems/accounts.md](../atlas/systems/accounts.md)
- The same story for readers who do not read code: [docs/ar/systems/accounts.md](../ar/systems/accounts.md)
- Folder rules while editing: `api/AGENTS.md`, `api/lib/AGENTS.md`, `src/AGENTS.md`

## Two kinds of account
Google users are rows of `users` and phone users rows of `local_users`. `ctx.user.type` is `oauth` or `local`, and
every user-owned row carries both the id and the type (golden rule 1). A phone account can add a Google account as a
second way in (`local_users.google_union_id`): `auth.linkGoogle` and `auth.unlinkGoogle` take the account's password,
a Google account that already opens another account is refused, and signing in with it then opens the phone account.
A new password, changed or reset, takes the added Google account off and the notice says so.

## The pieces
| Piece | Where | What it does |
| --- | --- | --- |
| Login screen | `src/pages/Login.tsx#Login`, `src/lib/api-url.ts` | Phone login, phone sign-up with optional WhatsApp verification, Google and passkey sign-in (resolving OAuth and OTP SSE URLs against `VITE_API_URL` for Capacitor shells and split deploys) |
| Settings | `src/pages/Settings.tsx#Settings`, `src/components/auth/PasskeySettings.tsx#PasskeySettings`, `src/components/settings/LanguageSettings.tsx` | Passkeys, app lock PIN, appearance and interface language |
| Profile | `src/components/profile/ProfileScreen.tsx#ProfileScreen`, `src/components/profile/UserAvatar.tsx`, `src/components/auth/SignOutDialog.tsx` | Photo or initials, name (editable), phone or email and plan; the onboarding answers (`contracts/profile-fields.ts`) with the same control as the Home card; call minutes left; sign out and account deletion (`profile.deleteMyAccount`) |
| Sign-in suggestion | `src/hooks/useBiometricOnboarding.ts`, `src/components/auth/BiometricOnboardingModal.tsx`, `src/hooks/usePasskeyEnrolment.ts` | The sheet that offers fingerprint / Face ID sign-in and registers the passkey in place |
| Client session | `src/hooks/useAuth.ts`, `src/providers/trpc.ts` | Who is signed in, the offline identity, tab sync, logout; the token header on every call |
| Google sign-in | the `/api/auth/google/start` and `/api/auth/google/callback` routes in `api/boot.ts`, `api/auth-router.ts` | OAuth with a state cookie, account creation, the `google_session` cookie |
| Google sign-in from the mobile app | `auth.signInWithGoogle` in `api/auth-router.ts`, `api/lib/google-id-token.ts` | Checks the ID token of the phone's Google SDK and answers a session token |
| Mobile app sign-in | `mobile/app/lib/src/features/auth/` | Phone login, sign-up with WhatsApp verification and Google in the Flutter app; the token in the Keychain or Keystore; the route guard |
| Phone accounts | `api/local-auth-router.ts`, `api/local-auth-utils.ts` | Register, login, WhatsApp verification codes, logout |
| Passkeys | `api/webauthn-router.ts` | Register a passkey while signed in, sign in with it |
| Sessions | `api/context.ts#createContext`, `api/lib/session-validation.ts`, `api/session-router.ts` | Resolving the caller from a token, the Redis cache, revocation |
| Login protection | `api/lib/login-protection.ts`, `api/lib/security-logger.ts` | Failure limits and backoff for phone logins, security events |
| Request security | `api/lib/security-headers.ts`, `api/lib/ssrf-guard.ts`, `api/lib/http-origin-security.ts`, `api/lib/origin-policy.ts`, `api/lib/get-client-ip.ts`, `api/lib/rate-limit.ts` | HTTPS (the redirect refuses a malformed or unknown host), headers, a check that a URL the server will call is public HTTPS, allowed origins, client IP, rate limits |
| Data guards | `api/lib/ownership-guard.ts`, `api/lib/image-magic-bytes.ts`, `api/lib/anonymizer.ts`, `api/lib/admin-safe-fields.ts` | Referenced ids belong to the caller (both `userId` and `userType` are required, and an unknown type is refused), uploads are real images, sensitive text is redacted, admin answers leave out credentials |
| Bot protection | `api/services/turnstile-service.ts` | The Cloudflare Turnstile check before a verification code |
| Consent to AI reading | `api/lib/ai-consent.ts`, `api/privacy-router.ts`, `contracts/ai-consent.ts`, `mobile/app/lib/src/features/privacy/ai_consent.dart` | Asks before anything a person writes, says, photographs or asks goes to a model, and keeps the yes ([below](#the-yes-to-ai-reading-and-the-public-pages)) |
| Public pages | `api/public-pages.ts` | `/privacy`, `/terms` and `/delete-account`, open without the app |
| Account deletion | `api/services/user-purge-service.ts#purgeUserData` | Removes every row a user owns |

## Signing in

### Google
1. The Login screen asks `auth.googleUrl`, which points at `/api/auth/google/start` when Google is configured, and
   navigates to `getApiUrl(googleUrl)` (`src/lib/api-url.ts`) so Capacitor shells also reach the API host. A
   `next` path under `/admin/` is kept in an `oauth_next` cookie and the callback returns there instead of
   `/dashboard`; any other value is ignored. In development the origin policy trusts ports 3000 (the console's dev
   server, which mounts the API) and 5173 (the parked website's).
2. The start route builds the redirect address from the request's origin, which must be an allowed web origin, sets a
   random `oauth_state` cookie and the redirect address for ten minutes, and redirects to Google
   (`api/auth-router.ts#buildGoogleAuthorizationUrl`).
3. The callback route compares the state with the cookie in constant time and calls `auth.googleCallback`, which
   exchanges the code, finds the user by Google id or creates one (with a `referral_code` kept for later offers), updates the last sign-in and
   creates a session.
4. The route sets the `google_session` cookie (HttpOnly, seven days) and redirects to the dashboard; any failure
   returns to the login screen.
5. Both Google flows share the account step (`findGoogleAccount`: a phone account that added this Google id, else the
   `users` row with it in `union_id`) and the session step (`startGoogleSession`).

### Google, in the mobile app
A native app has no cookie to receive, so it signs in with the phone's own Google SDK (`google_sign_in`: Credential
Manager on Android, the Google Sign-In SDK on iOS) and sends the ID token it gets to `auth.signInWithGoogle`
(`strictPublicProcedure`, input `{ idToken, nonce }`).
1. `verifyGoogleIdToken` (`api/lib/google-id-token.ts`) checks the RS256 signature against Google's published keys
   (fetched with `jose` and cached; an unknown key id fetches them again), the issuer `accounts.google.com`, the expiry
   with a minute of tolerance, and a verified email.
2. It checks who the token was issued to. The app asks for a token for the server, so its audience (`aud`) is the web
   client `GOOGLE_CLIENT_ID`, or the iOS client when the iOS SDK signs in on its own; its authorized party (`azp`, or
   the audience when absent) must be one of `GOOGLE_ANDROID_CLIENT_IDS` or `GOOGLE_IOS_CLIENT_IDS` (comma-separated,
   for the store and dev builds). A token the website obtained for itself is refused.
3. It checks that the token belongs to this sign-in. For each sign-in the app makes a random value (32 bytes,
   base64url, `newGoogleNonce` in `mobile/app/lib/src/features/auth/google_identity.dart`), gives Google only its
   SHA-256 in hex, and sends the value itself as `nonce` (32 to 128 characters). The token's `nonce` claim must equal
   that hash (`googleNonceHash`), so a token that leaked without the value signs no one in. After the checks the
   procedure marks the hash as used for an hour and a minute (`stateClaim` in `api/lib/redis-client.ts`, `SET NX`), so
   the same token and value sent again are refused as `replayed`, on any replica ([decision 0036](../decisions/0036-google-sign-in-nonce.md)).
4. With neither variable set the procedure answers `SERVICE_UNAVAILABLE`; a token that fails a check, or a value used
   before, answers `UNAUTHORIZED`, and Google's keys being unreachable `SERVICE_UNAVAILABLE`. It logs `auth.google_id_token.*` with the
   reason or the user id, never the token or the email.
5. The account and session are found as in the redirect flow, and the token comes back in the answer; no cookie is set.
   A Google account that opens nothing yet is answered `newAccount` and nothing is made: the app asks whether to open a
   new account or sign in by phone number, and sends the same token with `createNew` for the first.

The sign-in screen and the password-reset sheet show the WhatsApp number and address of `SUPPORT_WHATSAPP` and
`SUPPORT_EMAIL` (read from `appConfig.get`) to someone who cannot get in.

The app shows the Google button only when the build has `GOOGLE_SERVER_CLIENT_ID` (the web client id) and, on iOS,
`GOOGLE_IOS_CLIENT_ID` with its reversed form in `mobile/app/ios/Flutter/GoogleSignIn.xcconfig`.

### Phone number and password
- **Register** (`localAuth.register`): an Egyptian mobile number starting with 010, 011, 012 or 015
  (`api/local-auth-utils.ts#validatePhone`, Arabic digits accepted); a
  password of at least six characters, hashed off the main thread with Node `scrypt` (`$scrypt$...`); an optional
  referral code of another phone user. When `whatsapp_otp_enabled` is `true`, the request must carry the ticket of a
  challenge verified for this very number, the challenge is spent in the transaction that creates the account, and
  `local_users.phone_verified_at` is stamped. When a proved number already belongs to an account that never proved it,
  the answer is `PRECONDITION_FAILED` and nothing changes: the app asks whose account it is, because most often it is the
  person's own, forgotten. Only with `startNew` does the number move (`releaseUnprovedNumber`): the earlier account keeps
  its entries and signed-in phones under the placeholder number `u_<id>` and is told to add its own. When
  `whatsapp_otp_enabled` is `false`, registration still passes Cloudflare Turnstile (`guardOtpGeneration`).
- **Login** (`localAuth.login`): the attempt passes login protection first; an unknown number is compared with a fixed
  hash, so it fails with the same message and takes as long as a wrong password. Legacy bcrypt hashes still verify and
  are upgraded transparently to `scrypt` on a successful sign-in.
- **Change password** (`localAuth.changePassword`): a signed-in phone account confirms its current password (five
  tries per 15 minutes from one session, counted before the password is compared: `api/lib/password-guesses.ts`), saves
  the new `scrypt` hash, signs out other devices, refuses a new password someone was waiting for by code
  ([below](#forgotten-password)), takes off an added Google account and notifies the account. In the app: `ChangePasswordSheet`, from the profile.
- Both sign-in and registration create a 90-day session (sliding forward whenever fewer than 60 days remain), set the `smartspend_token` cookie (`sessionCookie` in `api/local-auth-utils.ts`: HttpOnly,
  `SameSite=Lax`, 90 days, `Secure` in production or over https) and return the token. The website signs in with the
  cookie alone and never stores, reads or sends the token; the mobile app keeps it in the Keychain or Keystore and
  sends it as a Bearer header ([decision 0037](../decisions/0037-website-session-cookie-only.md)) alongside its stable
  `x-installation-id` header. A passkey sign-in (`webauthn.verifyAuthentication`) and a WhatsApp code sign-in set the
  same cookie.

### WhatsApp verification
We send a six-digit code to the number's WhatsApp and the person types it back (`api/services/phone-challenge.ts`,
[decision 0038](../decisions/0038-whatsapp-cloud-api.md)). Delivery to that WhatsApp account proves the number, also
when the person hides it behind a WhatsApp username.
1. Every verification code — sign-up, password reset, code sign-in and `profile.requestPhoneChange` — goes through one
   sender (`sendPhoneVerificationCode` in `api/services/phone-challenge.ts`): Turnstile first
   (`api/services/turnstile-service.ts`: in production only a token Cloudflare accepts, and nothing at all without
   `TURNSTILE_SECRET_KEY`), WhatsApp availability (`whatsAppConfig()`), then limits across replicas: one per minute
   and five per day per receiving number, one per minute and five per day per asking account, 25 per ten minutes per IP
   (accommodating mobile carrier NAT), and a global daily ceiling (`whatsapp_otp_daily_global_cap`, default 1,000) that
   alerts admins at half and full capacity. A code that was refused, or that WhatsApp did not take, is given back to every
   count but the minute's (`RateLimiter.giveBack`); a number without WhatsApp keeps its count. Password reset codes (`purpose: "reset"`) go out whenever WhatsApp is
   configured, even while `whatsapp_otp_enabled` is `false`.
2. It opens a challenge in `whatsapp_otp_codes`, valid for ten minutes, holding only an HMAC of the code under a key
   derived from `JWT_SECRET`, and sends the code in the `smartspend_verification` authentication template
   (`sendMessageNow`, recorded in `whatsapp_messages` without the code). The answer is the `ticket` (an HMAC of the row),
   the ten minutes and `resendInSeconds` (60), never the code. A number without WhatsApp (Meta's 131026) answers
   «الرقم ده مش عليه واتساب»; any other refusal asks to try again later.
3. `localAuth.confirmVerificationCode` takes the ticket and six digits (Arabic-Indic digits read as the same code)
   and marks the challenge verified. A wrong code is counted in the same statement that checks the limit, so five wrong
   codes close the challenge even when guessed in parallel; the answer says how many tries are left, then asks for a
   new code.
4. `localAuth.register` then takes the ticket; `localAuth.verifyOtp` does the same for an existing account and returns
   a session. It asks for the password too, five tries per 15 minutes, and tells the account when it is signed in on
   another installation or was left for 90 days (`codeAloneIsNotEnough`). Both spend the challenge with a conditional delete, so a ticket works once. Challenges nobody
   finished are deleted by the nightly `daily-auth-cleanup`.

The Login screen shows a six-box code field (`autocomplete="one-time-code"`) that confirms itself when full, the time
left and a resend button after the wait. The mobile app's sign-up (`RegisterScreen`) runs the same steps with a code
field the keyboard fills (`AutofillHints.oneTimeCode`; Android suggests WhatsApp's authentication codes), and shows the
Turnstile widget whenever `TURNSTILE_SITE_KEY` is configured (for both direct sign-up and verification/resend). `src/components/notifications/PushNotificationPrompt.tsx`
only appears once push support (`isSupported`, i.e. Firebase or `VITE_VAPID_PUBLIC_KEY`) is present, so a build without
push keys never offers an unusable permission prompt after sign-in.

### Passkeys
- Passkey registration and authentication in `api/webauthn-router.ts` stay switched off (`SERVICE_UNAVAILABLE`) while
  the website is parked (`SERVE_WEB_APP !== "true"`). When enabled, registering a passkey requires confirming the
  account password for phone accounts and notifies the account of the new passkey.
  Signed-in users can always revoke passkey credentials via `webauthn.deletePasskey`, and revoking sessions deletes
  passkeys automatically.

## Sessions
- **Token.** A JWT signed with `JWT_SECRET` (production refuses to start with one under 32 characters, as with
  `AI_GATEWAY_SECRET` and `RATE_LIMIT_KEY_SECRET` when they are set: `parseServerEnv` in `api/lib/env.ts`) that names the user and its type, carries a random id (`jti`, so two sign-ins in the same second
  never get the same token) and no end date (`generateToken`), plus a `sessions` row storing the SHA-256
  hash of the token with a 90-day sliding expiry, IP, user agent and `installation_id` (`createSession`). The row alone
  decides how long the session lives: it renews to 90 days forward once fewer than 60 days remain
  (`maybeRenewSession`), and no token opens anything without it. A browser's cookie is set again for 90 days each time
  its session is read from the database (`createContext`). Signing in on an installation replaces that person's earlier
  sessions on it (`replaceSessionsOfInstallation`), so the devices list shows a phone once.
- **Resolving the caller** (`createContext`): a Bearer header first, then the `smartspend_token` or older
  `local_session` cookie, then the `google_session` cookie. The resolved user is cached in Redis for up to 15 minutes
  under the token hash together with the user's auth version. Without a cached copy, `validateActiveSessionToken` reads
  the user's `authver` before loading the session row, verifies the JWT and unexpired row (including `staff_until` for
  staff console access, [decision 0100](../decisions/0100-staff-second-step.md)), and caches under that earlier
  `authver` so a session ended or role changed mid-request is never cached under the newer version.
  A database that cannot answer the lookup makes the request fail with 503, which the app treats as "try again" and
  keeps its session.
- **Revocation.** `sessions`, `push_subscriptions` and capture devices share the phone's `installation_id` (sent via
  `x-installation-id`, migration 0072). Logout (`revokeSessionByToken`) and single-device revocation (`revokeSession`)
  delete the session row, remove its cached copy, bump the user's auth version, and stop the matching installation's
  push subscription and capture device unless another live session of the same person runs on that installation
  (`stopInstallationOf`). Staff second-step recovery codes (`api/lib/staff-totp.ts`) verify against `AI_GATEWAY_SECRET`,
  `AI_GATEWAY_SECRET_PREVIOUS`, and `JWT_SECRET` so secret rotation keeps saved codes valid. `assertOtherAdminRemains`
  locks admin rows in `users` then `local_users` inside the role-change or deletion transaction so concurrent changes
  cannot leave zero admins.
  `session.listMine` returns only active (non-expired) sessions and flags the caller's current token. Bumping the auth
  version (`bumpAuthVersion`) drops every cached session of a user at once; phone changes, `session.revokeMine`, and
  `session.revokeOthers` (`revokeOtherSessions`, which ends every other session, other installations' push
  subscriptions and capture devices, and all passkeys while keeping the caller's device) do it. Revoking every session
  (`revokeAllSessions`: sign-out everywhere, password reset) removes all sessions, push subscriptions, passkeys
  (`user_credentials`) and capture devices (`api/lib/capture/devices.ts#revokeAllCaptureDevices`).
- **Cleanup.** `daily-auth-cleanup` deletes expired sessions, passkey challenges and phone challenges every night at midnight
  on replicas with `ENABLE_CRONS=true`.
- **In the browser** (`src/hooks/useAuth.ts`): both `auth.me` and `localAuth.me` are asked; a short offline snapshot
  keeps the name and plan visible without a network; logins and logouts are shared between tabs; logout clears the
  token, the offline queues and both server sessions.
- **In the mobile app** (`SessionController` in `mobile/app/lib/src/features/auth/session_controller.dart`): the token
  sits in `SessionStore` (Keychain or Keystore). On start the app opens the tabs on a stored token at once, even
  offline, and asks `auth.me` and `localAuth.me`; when both answer null, or any call that carried the token is refused
  as `UNAUTHORIZED` (`TrpcClient`'s `onSessionRejected`), it forgets the token and the router shows sign-in with
  «الجلسة خلصت». The router (`sessionRedirect`) lets a signed-out person reach only the sign-in screens. Sign-out calls
  `localAuth.logout`, which revokes the Bearer token's session of either kind, then clears the token.
- **One account at a time on the phone.** Everything the mobile app holds in memory lives in one scope of providers
  (`AccountScope` in `mobile/app/lib/src/core/account_scope.dart`,
  [decision 0092](../decisions/0092-the-app-starts-afresh-for-each-account.md)): when a session ends or another account
  takes over, the scope is dropped whole and a new one starts, keeping only the phone's own choices such as the
  language. On disk, signing out removes the ledger copy, the app lock, bank message capture and a message to support
  that was typed and not sent. A session that merely expired leaves them for the same person coming back; when someone
  else signs in instead, each is dropped (`mobile/app/test/account_switch_test.dart`).
- **App lock.** Settings can turn on a lock screen for this device (`src/providers/BiometricLockProvider.tsx`,
  `src/lib/biometricAuth.ts`): biometrics (using native `LAContext` Face ID / Touch ID via
  `src/lib/native-ios-bridge.ts` and `ios/App/App/Plugins/SmartSpendNativePlugin.swift` on Capacitor iOS, and WebAuthn
  on Web / PWA / Android), or a four-digit PIN whose hash is kept in `localStorage`, with a short
  lockout after repeated wrong PINs. It hides the app on the device; the server session stays valid. Only the user
  turns it on: a passkey on the device no longer does (it used to, with no PIN to fall back on).

## Request security
Every HTTP request passes, in the order `api/boot.ts` mounts them:
1. `httpsRedirect` in production and `securityHeaders`: a content security policy for the app's own files, Cloudflare
   Turnstile, Google fonts and avatars; HSTS in production; no framing or MIME sniffing; the microphone only. In
   production scripts run only from the app's origin, Turnstile, and the two inline scripts of the built `index.html`,
   allowed by their SHA-256 hashes, which `builtIndexScriptHashes` reads once at boot; development keeps
   `'unsafe-inline'` for Vite.
2. `applyOriginSecurity`: a browser origin that is not allowed is refused before any handler runs, then CORS with
   credentials and a CSRF check for allowed origins. Allowed origins are exactly `APP_URL`, `FRONTEND_URL`,
   `ALLOWED_ORIGINS`, the local ports and the Capacitor shells (`createOriginPolicy`).

Then, per procedure:
- **Client IP** (`getClientIp`): the socket address, or the one header named in `TRUSTED_PROXY_HEADER` when
  `TRUST_PROXY` is on and the peer is loopback or listed in `TRUSTED_PROXY_IPS`, as an address or in a range (`api/lib/proxy-list.ts`). The same IP/CIDR matcher (`isIpInAllowlist`) enforces `ADMIN_ALLOWED_IPS` on `/admin` and staff procedures.
- **Rate limits** (`api/middleware.ts`, `createRateLimiter`): per IP for public procedures, a stricter per-IP limit for
  registration, verification and passkey sign-in, and per user for signed-in and AI procedures; each limit counts both
  in Redis and in the process.
- **Login protection** (`beginLoginAttempt` and the functions after it): failures are counted per IP, per account and
  per IP-and-account pair in a sliding window, with a one-minute burst limit, a growing backoff for an account that
  keeps failing, and caps on attempts in flight. Reaching the per-IP burst or window threshold prompts for a Cloudflare
  Turnstile check (`PRECONDITION_FAILED` with `challengeRequired`) instead of refusing valid passwords from other
  accounts sharing a mobile carrier address, while per-account backoff and per-account-IP limits stay hard stops. Keys
  are HMAC fingerprints; Redis holds the state with a bounded in-process fallback, and security events are logged with
  phone numbers, emails and tokens redacted.
- **Ownership** (`assertEntityOwnership` and its batch form): a wallet, business, goal or contact id that is not the
  caller's is refused (`api/AGENTS.md`, rule 2).
- **Uploads** (`verifyImageMagicBytes`): receipts must really be JPEG, PNG or WebP.
- **Redaction** (`redactSensitiveData`, and `redactWithFindings`, which also returns the card endings it removed):
  card and account digits, IBANs, Egyptian phone numbers, reference numbers, e-mail addresses, one-time codes and the
  names after من، إلى، لـ، to, from or Dear are replaced by markers. Explicit holder labels (باسم، بإسم، بأسم، registered as, to name) are read first and also mask lowercase Latin names, while keeping the label and financial values. Amounts, balances, dates and merchants stay. It
  runs on the expense lines a report prompt quotes. Bank-message capture uses it with `names: false`
  ([bank messages](bank-messages.md), decision 0049): names stay for the model, identifying numbers are masked, and
  any leftover run of ten digits becomes a reference marker instead of the message being refused.
- **Admin answers** select fields from `api/lib/admin-safe-fields.ts`, so credentials and session tokens never leave.

## Account changes and deletion
- `profile.updateUserInfo` changes the name and avatar. A new phone number goes through the WhatsApp challenge:
  `profile.requestPhoneChange` refuses a number another account holds and sends a code to the new number, and
  `profile.confirmPhoneChange` takes the code typed back and moves the account in one transaction that spends the challenge.
  Without WhatsApp configured the change is refused with a plain message.
- `purgeUserData` first locks the identity row, which delayed memory writers also lock; it deletes, inside the caller's transaction, every user-owned row (conversations and memory, the ledger,
  goals, contacts, sessions, staff second-step secrets (`staff_second_steps`), passkeys, the profile, logs, voice usage, live calls with their incidents and a wait for a free call line, the capture
  devices, consents, signals, events, monthly use, memory and pairs, the model's queue, the redacted message samples, a message an admin wrote to them alone, the cards and phrases it ignores, the
  WhatsApp messages sent to them, the messages they sent the assistant (`whatsapp_inbound`) and their WhatsApp link and consents, their commitments with their schedule items, overrides,
  learned hints, sent reminders and questions, and referrals, and the assignments of their support
  tickets and, for a staff member, the tickets given to them; before migration 0049 there is no assignment table and
  that step is skipped)
  and then the identity row. `admin.deleteUser`, `localAuth.deleteUser` and `profile.deleteMyAccount` call it, then
  drop the cached principal (`invalidatePrincipal`), so a session resolved before the deletion stops answering at once;
  `tests/knowledge/architecture.test.ts` fails when a user-owned table is left out.
- **Deleting your own account** (`profile.deleteMyAccount`, the profile's "حذف الحساب"): the person types «احذف حسابي»
  (or "delete my account"; `contracts/account-deletion.ts`), and a phone account also gives its password, checked at
  most five times in fifteen minutes (a wrong one answers `BAD_REQUEST`, since the app reads `UNAUTHORIZED` as a
  session that ended). An admin is refused, so the console never loses its last admin by accident. The data is purged
  in one transaction, the session cookies are cleared, and the app then signs out as usual.

## The yes to AI reading, and the public pages
Decision [0096](../decisions/0096-ai-reads-only-after-a-yes.md).
- `ai_consents` keeps one row per yes: the version of the text (`AI_CONSENT_TEXT_VERSION`), the companies it named, when
  it was given and when it was taken back. `assertAiConsent` reads it from the database on each request, for the exact
  identity pair, the current version and every company the server sends to now: switching a new one on asks everyone again. It stands in `aiProcedure`, `proAiProcedure`, the receipt, goal-analysis and business AI builders,
  `voice.startCall`, `whatsapp.linkCode` and the answer to a question about a sentence; the streamed chat and WhatsApp's
  inbound messages check `hasAiConsent`. Confirming, cancelling or undoing what an answer offered needs none
  (`aiFollowUpProcedure`). Work done later on a person's words asks too: memory vectors (`MemoryEmbeddingClient` and the
  backfill's `ownerAgreed`), monthly digests, what the chat keeps, and call summaries, whose waiting words are deleted when
  the yes is gone. The refusal is `FORBIDDEN` with `limitKind` `ai_consent`.
- `privacy.aiConsent` says whether it is given and names the companies (`aiCompanies`: Google, every active provider of
  the console, and the built-in ones with a key); `privacy.setAiConsent` gives it for the version and companies shown, or
  takes it back. The console asks the same question before «جرّب جملة».
- In the app `ensureAiConsent` shows the question the first time a sentence, a recording, a receipt, a question, a call
  or a report would be sent. A known yes is noted in the phone's preferences, named by account and version, and
  forgotten on signing out: with it the app sends at once, online or not, while the server is asked behind it. A refusal
  with `ai_consent` on any call (`onLimit` in `trpcClientProvider`) drops the note, and `withAiConsent` and the chat show
  the question again and send once more. A sentence the server refuses for want of it waits in the outbox and
  goes once it is given. «البيانات والخصوصية» in Settings shows the text again with its switch.
- `/privacy`, `/terms` and `/delete-account` are written by `api/public-pages.ts` in Arabic, or English with `?lang=en`,
  without scripts. Sign-in, sign-up, the terms screen and the consent link to them. `/delete-account` takes a phone number,
  its password and the phrase, signs in through `localAuth.login` (so its limits on guessing hold) and calls
  `profile.deleteMyAccount`; a Google account signs in through `/api/auth/google/start?next=/delete-account` and confirms.
  `SUPPORT_EMAIL` adds an address for someone who cannot sign in.

## Where to change what
| To change | Edit | Check with |
| --- | --- | --- |
| The consent text | `aiConsent*` in `app_ar.arb` and `app_en.arb`, and the version in `contracts/ai-consent.ts` and `ai_consent.dart` | `tests/ai-consent.test.ts`, `mobile/app/test/ai_consent_test.dart` |
| The privacy policy, the terms, deletion on the web | `api/public-pages.ts` | `tests/public-pages.test.ts` |
| Google sign-in | the Google routes in `api/boot.ts`, `api/auth-router.ts` | |
| Google sign-in from the mobile app | `api/lib/google-id-token.ts`, `auth.signInWithGoogle` in `api/auth-router.ts`, the `GOOGLE_*_CLIENT_IDS` variables in `api/lib/env.ts`, `mobile/app/lib/src/features/auth/google_identity.dart` | `api/lib/google-id-token.test.ts`, `api/auth-router.google-id-token.test.ts`, `mobile/app/test/sign_in_screen_test.dart` |
| The mobile app's sign-in, sign-up and route guard | `mobile/app/lib/src/features/auth/`, `mobile/app/lib/src/routing/app_router.dart` | the tests in `mobile/app/test/` (`flutter test`) |
| Phone registration and login | `api/local-auth-router.ts`, `api/local-auth-utils.ts`, `src/pages/Login.tsx` | `api/local-auth-router.security.test.ts` |
| Proving a phone number | `api/services/phone-challenge.ts`, `generateVerificationCode` and `confirmVerificationCode` in `api/local-auth-router.ts`, `src/pages/Login.tsx`, `mobile/app/lib/src/features/auth/register_screen.dart` | `api/local-auth-router.phone.test.ts`, `tests/phone-challenge.test.ts` (database), `mobile/app/test/register_screen_test.dart` |
| The robot check | `api/services/turnstile-service.ts`, `src/components/auth/TurnstileWidget.tsx` | `tests/security/r3-turnstile-defense.test.ts` |
| Login limits | `api/lib/login-protection.ts` and the `LOGIN_*` variables in `api/lib/env.ts` | `api/lib/login-protection.test.ts`, `api/lib/login-protection.integration.test.ts` |
| Passkeys | `api/webauthn-router.ts`, `src/components/auth/PasskeySettings.tsx` | |
| How a request becomes a user | `api/context.ts`, `api/lib/session-validation.ts` | `tests/security/r5-session-hashing.test.ts`, `api/admin-authentication.security.test.ts` |
| Allowed origins and headers | `api/lib/origin-policy.ts`, `api/lib/security-headers.ts` | `api/lib/origin-policy.test.ts`, `tests/security/r7-security-headers.test.ts`, `tests/security/csp-inline-scripts.test.ts` |
| Changing or resetting a password, a number that moves to another account | `api/services/account-security.ts`, `api/lib/password-guesses.ts`, `mobile/app/lib/src/features/account/change_password_sheet.dart`, `sessions_screen.dart` and `phone_change_sheet.dart` beside it | `tests/account-takeover.test.ts` (database), `mobile/app/test/account_password_and_number_test.dart`, `mobile/app/test/sessions_screen_test.dart` |
| Rate limits | `api/middleware.ts`, `api/lib/rate-limit.ts` | `api/middleware.test.ts`, `api/lib/rate-limit.test.ts` |
| Ownership checks | `api/lib/ownership-guard.ts` | `tests/security/r6-bola-idor.test.ts` |
| What account deletion removes | `api/services/user-purge-service.ts` | `tests/knowledge/architecture.test.ts` |
| Deleting your own account | `profile.deleteMyAccount` in `api/profile-router.ts`, `contracts/account-deletion.ts`, `DeleteAccountSheet` in `src/components/profile/ProfileScreen.tsx` | `tests/account-self-deletion.test.ts` (MySQL), `src/components/profile/ProfileScreen.delete.test.tsx` |
| Secrets production accepts | `parseServerEnv` in `api/lib/env.ts` | `api/lib/env.test.ts` |

## Rules for changes here
1. Take the caller from `ctx.user`; never trust a user id from the input.
2. Store only hashes of anything that works as a credential, and select admin fields from the allowlists.
3. Registration, verification and sign-in procedures use `strictPublicProcedure`; phone logins go through login
   protection.
4. Role, plan and session writes go through `api/lib/access-control.ts`, which invalidates the cached
   principal in the same call; a phone change calls `invalidatePrincipal` for the same reason. Nothing else
   may write `role` or `plan` or delete a session (`tests/knowledge/architecture.test.ts`).
5. A new user-owned table is added to `purgeUserData`.
6. Never log tokens, codes or phone numbers (golden rule 10).
7. A phone number is proved only through `api/services/phone-challenge.ts`: the code we sent on WhatsApp, typed back,
   marks the challenge verified, and the ticket of the screen that started it spends it once. Never accept a phone number and a code from the client
   as proof.

## Tests
`api/local-auth-router.security.test.ts`, `api/local-auth-router.phone.test.ts`, `tests/phone-challenge.test.ts`
and `tests/account-takeover.test.ts` (database), `api/admin-authentication.security.test.ts`,
`api/admin-router.security.test.ts`, `api/business-router.security.test.ts`, `api/middleware.test.ts`,
`api/lib/login-protection.test.ts`, `api/lib/login-protection.integration.test.ts`, `api/lib/origin-policy.test.ts`,
`api/lib/get-client-ip.test.ts`, `api/lib/rate-limit.test.ts`, the suites in `tests/security/` and, for the app lock,
`src/providers/BiometricLockProvider.test.tsx` and `src/components/auth/BiometricAuth.test.tsx`. Google ID tokens:
`api/lib/google-id-token.test.ts` and `api/auth-router.google-id-token.test.ts`. The mobile app: `flutter test` in
`mobile/app` (sign-in, sign-up with verification, route guard, answer shapes) and `dart test` in
`mobile/packages/smartspend_api` (the client's session hook and the challenge stream).

## Forgotten password
`localAuth.resetPassword` takes a verified phone challenge and a new password. The challenge is spent in the transaction
that updates the password and stamps `phone_verified_at`; every session, push registration, passkey and capture device of
the account ends, an added Google account is taken off (the account is told), and a new session opens.

A number can pass to someone else, so a code alone is not enough while the account is signed in on another installation
or was left for 90 days (`assertPasswordResetAllowed` in `api/services/account-security.ts`). The first try tells the
account's phones and starts a wait of `password_reset_wait_hours` (24 by default, 0 for none); a code proved after the
wait sets the password. Meanwhile the signed-in phone sees the question in its devices screen
(`localAuth.waitingPasswordReset`, `localAuth.answerPasswordReset`):
- «ده أنا» lets the new password be set within the hour.
- «مش أنا», or signing out the other devices, ends the request and every code open for the number (`stopPasswordReset`);
  asking again starts from the beginning.
- Changing the password with the current one does the same and refuses new requests by code for a week.

The request is shared state in Redis; losing it only starts the wait again.

## Known issues
Checked against the code; each one names where it lives.
1. **Gap.** Verification is the setting `whatsapp_otp_enabled` (shown and switched in the admin console's WhatsApp tab,
   [notifications](notifications.md)): while it is off any number registers without proof that it belongs to the person
   (though unproved numbers never match WhatsApp messages or receive WhatsApp reports, and whoever proves the number can
   take it).
2. **Gap.** In production, verification needs both Turnstile keys: `TURNSTILE_SECRET_KEY` on the server and
   `VITE_TURNSTILE_SITE_KEY` in the web build. With verification on and either missing, nobody can sign up with a phone
   number.
3. **Gap.** Changing a phone number and seeing sessions have screens in the mobile app only; the website shows the number
   read-only and has no sessions screen. A phone change needs WhatsApp to be configured.
5. **Gap.** The `localAuth` admin procedures and `session.trackEvent` have no screen or caller.
6. **Security.** The website's app lock hashes its PIN with PBKDF2 and a random salt, but the hash and the lockout counter sit in
   `localStorage`, so it stops a passer-by and not anyone who can open the browser's tools (`src/lib/biometricAuth.ts`).
7. **Gap.** Google sign-in in the mobile app is off until it is configured on both sides: `GOOGLE_ANDROID_CLIENT_IDS` or
   `GOOGLE_IOS_CLIENT_IDS` on the server, `GOOGLE_SERVER_CLIENT_ID` (and on iOS `GOOGLE_IOS_CLIENT_ID` with the reversed id
   in `GoogleSignIn.xcconfig`) in the app build. None of these values is set yet, so the app hides the button.
8. **Gap.** In the mobile app Turnstile runs in a web view loaded as the API's origin, so the site key must list the
   API's host. A build without `TURNSTILE_SITE_KEY` sends no token, and a production server with verification on then
   refuses its sign-ups, as known issue 2 says for the web.
9. **Gap.** The mobile app has no passkey sign-in, and neither the app nor the web's Login screen offers WhatsApp
    sign-in (`localAuth.verifyOtp`).

## Related systems
- [Notifications and WhatsApp](notifications.md): the WhatsApp Cloud API that sends the codes, and push subscriptions.
- [Server platform and data](platform.md): the Hono app, the order of its middleware, Redis.
- [Admin console, support and growth tools](admin.md): user management, roles and deletion.
- [Plans and payments](billing.md): the plan stored on the user.
- [Money](money.md): the people and business screens inside Settings.
- [Web and mobile app shell](web-app.md): route guards, the More page and the app lock provider.

## Capture token boundary
`redactWithPrivateTokens` uses the same redaction policy with numbered markers per kind. Its local resolver holds
original values in a closure; JSON serialization emits only the redacted text. Repeated equal values reuse their
marker within one call, and no map is shared across calls. Card tails are read through a method returning a copy.
Arabic and Persian digits are supported in fixed Egyptian phone prefixes as well as the rest of the number.
An overlong name sets `incompleteName` rather than claiming the entire name was removed. Existing redaction callers
keep legacy markers. Capture asks for no names to be masked, so the incomplete finding does not refuse its messages.
This bounded matcher is not proof that an arbitrary unlabelled name has been detected.

Capture consent writes now lock the identity row before changing consent, so deletion cannot race a late grant
into recreating user data. Its transactional reader accepts the existing transaction, avoiding a second connection
while holding a user lock. The purge also clears capture AI reservations and per-user resource counters; global daily
cost aggregates contain no identity and remain.


Capture's automatic-consent scope has its own version and never inherits the older unclear-message grant. Renewal
revokes the prior active version atomically. Newly introduced optional capture question/resource tables are checked
through the same transaction before account purge, allowing a disabled expand/contract deployment to retain account
deletion. Private three-digit card/account tails now receive the same redaction treatment as four-digit tails.

Deleting an account also deletes its recording admission rows for the matching identity pair.

Account deletion also removes pending ledger commitment jobs by the owner's id and type.
