# Notifications and WhatsApp

How the app reaches people outside the screen they are on: push notifications to browsers and phones, the bell of
in-app notifications, notifications sent on a schedule or when something happens (a budget passed, a streak, a quiet
week), and the WhatsApp service that verifies phone numbers, sends messages and runs admin broadcasts.

- Facts generated from the code, with diagrams: [docs/atlas/systems/notifications.md](../atlas/systems/notifications.md)
- The same story for readers who do not read code: [docs/ar/systems/notifications.md](../ar/systems/notifications.md)
- Folder rules while editing: `api/AGENTS.md`, `src/AGENTS.md`

## The pieces
| Piece | Where | What it does |
| --- | --- | --- |
| Engine | `api/notification-engine.ts` | Templates, scheduled and event notifications, the activity checks, the budget alert, push delivery |
| Messages to many people | `api/services/notification-sends.ts` | What an admin sends now or at a set time: kept, sent by the job from a stored position, once per person ([below](#messages-to-many-people)) |
| Firebase | `api/services/firebase.ts` | Firebase Cloud Messaging for tokens from Android, iOS and browsers |
| Push devices | `profile.savePushSubscription` in `api/profile-router.ts`, `src/hooks/usePushNotifications.ts`, `src/components/notifications/PushNotificationPrompt.tsx`, `mobile/app/lib/src/features/notifications/` | Asking for permission and saving the device's token or Web Push subscription, one row per device |
| Destinations | `contracts/notification-types.ts#NOTIFICATION_TYPES`, `resolveNotificationTarget` | Each type and the page it opens; old stored destinations repaired |
| Notification center | `src/components/NotificationBell.tsx`, `src/components/notifications/NotificationList.tsx`, `src/pages/Notifications.tsx`, `profile.getInAppNotifications`, `profile.markInAppNotificationRead`, `profile.markAllInAppNotificationsRead` | The bell with the unread count, the list in a sheet and on `/notifications`, marking one or all read |
| Settings | `mobile/app/lib/src/features/notifications/notification_settings_screen.dart`, `src/components/notifications/NotificationSettings.tsx` | The phone app: this phone's permission and the four push switches; the website: this device's push state and one switch |
| WhatsApp Cloud API | `api/lib/whatsapp/` | Meta's official API: the client, the templates we submit, the signed webhook, and the outbox for verification and queued messages ([decision 0038](../decisions/0038-whatsapp-cloud-api.md)) |
| WhatsApp admin | `api/admin-whatsapp-router.ts`, `admin/src/pages/comms/` | Delivery counts and consent, templates, direct messages, template broadcasts to people who agreed, the verification, report and marketing switches |
| Templates admin | the notification procedures of `api/admin-router.ts`, `admin/src/pages/comms/` | Creating, scheduling and switching templates, running the activity check at once, logs and device statistics; see [admin](admin.md) |

## Delivering a notification
- Every push goes through `sendPushBatch` (`sendPush` and `sendPushToUser` are one-device and one-user forms of it):
  Firebase Cloud Messaging when the device has a token and Firebase is configured (`FIREBASE_PROJECT_ID`,
  `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`), Web Push with the `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` keys
  otherwise (validated in `api/lib/env.ts` and set once, in `api/notification-engine.ts`, with `VAPID_SUBJECT`).
  Firebase gets at most 500 messages a request (`sendEach`) with a pause between requests; Web Push goes a few devices
  at a time.
- Every answer is read (`classifyFcmError`, `classifyWebPushStatus`), following Firebase's token and scale guides: a
  dead token (unregistered, invalid, another project's) removes the device; a refusal of our own message or
  credentials (`INVALID_ARGUMENT` about the payload, a missing APNs key) and a busy or failing service keep it. So a
  mistake in our payload never wipes the phones. Each device row keeps `last_sent_at` and the code of its last refused
  send (`last_error`), and the delivery returns a report (devices, sent, failed, removed, codes, people reached) that
  is logged by ids and counts only (`push.delivery`).
- Nothing retries a refused send yet: a busy Firebase loses that notification (known issues).
- Both carry the title, body, type and destination (`fcmMessage`, `legacyPayload`). The web payload includes the app
  icon, badge, language and type tag. FCM also sets native Android channel, icon, priority, TTL and collapse key, and
  APNs priority, expiry and collapse headers and a badge of 1. The type-specific values come from
  `getNotificationChannelConfig`. No click action is set: the Flutter app declares no activity for one, and without
  it a tap opens the app's launch activity, where the app reads the destination from the data.
- The destination always comes from `contracts/notification-types.ts`: budgets open the statistics at the budgets
  (`/dashboard?tab=stats#budget`), a plan ending and the streak open `/pro`, the activity reminders the record tab,
  coach reminders the calendar (`/calendar`), the passkey suggestion Settings › Security, and anything else the notification center.
- A person has four switches for pushes, each its own profile preference (`notificationPreference` in
  `contracts/notification-types.ts`): budgets, due-date reminders (commitments and plan steps), the recording reminder,
  and offers and news (the Pro offer and admin messages), which is off until chosen. `sendPushBatch`, which every push
  goes through, reads them and reports the people it left out as `muted`. A type without a switch always arrives: the
  plan ending, a WhatsApp recording's receipt, bank capture stopping, a free voice line and `service_notice`. A
  templated notice that is switched off is not written to the bell either; an admin message and a reminder are, without
  the push.
- **Quiet hours (Cairo time).** `sendPushBatch` holds non-urgent pushes between 22:00 and 08:59 Cairo time in a Redis
  sorted set (`push:quiet_queue`, storing device row ids rather than tokens) and logs them as `queued` (both in
  event/template sends and in `notification-sends`). If Redis is unavailable during quiet hours, non-urgent pushes are
  skipped and logged as failed rather than waking users overnight. Urgent notices (`service_notice`, `account_security`,
  `biometric_suggestion`, `bank_capture_stopped`, `voice_line_free`, `expense_receipt`, `support_reply`, and
  security/auth alerts) always leave immediately. Once `!isQuietHours(now)`, `processNotificationSends` flushes waiting
  entries through `flushDeferredQuietPushes` (dropping malformed queue entries, looking up live device rows so signed-out
  devices never receive stale pushes, sending before batched removal from Redis, keeping only transient per-item
  failures for bounded backoff retries via `itemOutcomes`, stopping early during shutdown, and reconciling each group's
  queued `notification_logs` rows independently to `sent`, `in_app`, or `failed`). Queued non-urgent
  admin broadcasts and scheduled messages stay in `notification_sends` until 09:00 Cairo, and `renewal-reminders` runs at
  09:00 Cairo instead of 06:00.
- **Daily reminder cap (Cairo day).** `sendPushBatch` limits non-urgent reminder-class pushes (`inactivity_reminder`,
  `dormant_reactivation`, `commitment_due`) to at most 2 per `(userId, userType)` per Cairo business day via a Redis
  counter (`push:daily_reminders:<day>:<userType>:<userId>`) expiring at next Cairo midnight (failing open only if Redis
  is unreachable during daytime). Suppressed reminders stay in the bell (`in_app`); urgent, security, budget, plan, and
  subscription alerts remain uncapped.
- A template has an Arabic and an English title and body with `{{variables}}`; the text follows `preferences.language`
  in the user's profile, which the app keeps up to date (`api/lib/app-language-choice.ts`), and falls back to Arabic.
- `sendPushToUser` given no language uses the saved one and translates a notice written in Arabic. A row of the bell is
  stored as it was written and `profile.getInAppNotifications` translates it for an app in English (decision 0088).
- A templated notification is also stored in `in_app_notifications` for the bell (kept 180 days) and logged in `notification_logs`,
  one row per person: `push` when they have a device, `in_app` when they have none, and `failed` with the refusal codes
  when no device of theirs took it. An admin's message also passes through `queued` and `sending`.
- `sendPushToPeople` sends many people their own push (the commitment reminders, [Money](money.md)), reading their devices
  and languages together.

## Messages to many people
- A message an admin sends is one row of `notification_sends`: its texts (Arabic, and English when both its title and body
  were written), its audience (one person, or a plan, a least number of entries and a kind of phone) and how far it got.
  `request_key` is unique: the console sends one key per message, so pressing «ابعت» again is the same message, and a
  scheduled template is keyed by its id and time. `queueSend` keeps it and the request answers; one person's message, and
  the admin's own trial, is sent before the answer.
- The job `scheduled-notifications` (`processNotificationSends`, every minute) first turns the templates whose time has come
  into sends, each switched off in the same transaction, then runs what is not finished. `runSend` takes 500 accounts at a
  time by id, Google accounts first. One transaction moves the position, writes a `notification_logs` row per person
  (unique per send and person) and their bell item; the push follows, with a pause between batches.
- A server that stops in the middle is followed by the next run from the stored position. A lease of three minutes keeps two
  processes off one send, and one told to stop ends after its batch and gives the lease back. A person whose push was being
  handed over when a server died is logged as interrupted and not tried again: the bell has the message.
- A scheduled message that went out is not switched on again until it has another time (`wasSentAtItsTime`).
- «آخر الرسايل» in the console follows each one: queued, being sent or finished, with the people and devices reached
  (`admin.getNotificationSends`). Rows stay 400 days.

- A message is offers and news (`admin_broadcast`, or a scheduled template) unless the admin marks it a service notice
  (`kind`, or `service` in a scheduled template's segment), which is sent as `service_notice`.

## The devices
- `push_subscriptions` holds one row per device, found by `token_hash` (SHA-256 of the FCM token, or of the Web Push
  endpoint) under a unique index, and carries the phone's `installation_id` (migration 0072) so signing out or revoking
  sessions deletes the matching push rows on the server at once.
- Every registration moves `last_seen_at` (Firebase's sign of a live device) and keeps the app's version, read from
  the user agent every build of the app sends (`readClient` in `api/lib/client-platform.ts`), so the people on an old
  build can be reached. A phone's token moves to whoever signs in on it; a web endpoint moves only with the same keys,
  and an endpoint sent beside a token is checked the same way.
- `pushDeviceStats` counts the devices by kind, those seen in the last 30 days and those whose last send failed, in
  SQL; the console's numbers and the server status read it.
- The server status (`api/services/server-status.ts`) fails the push check without Firebase and warns when no device
  was seen in 30 days or when most devices failed their last send; Firebase starting is not push working.
  Every delivery is also counted by outcome for the last hour (`api/lib/send-health.ts`, in Redis), and the check fails
  on a refused credential or a high share of refusals; dead tokens do not count.

## What sends notifications
| Trigger | When | Who gets it |
| --- | --- | --- |
| `budget_near_limit`, `budget_category_exceeded`, from `checkUserBudgetExceeded` | after an item is saved | a user with budgets: once per budget cycle when a budget reaches its alert threshold, and once when it passes its limit ([Money](money.md#budgets)) |
| `subscription_ending`, from `runRenewalReminders` in the job `renewal-reminders` | daily at 09:00 | a subscriber whose plan ends in three days, and again on its last day, unless a paid renewal runs past it ([Plans and payments](billing.md)) |
| `budget_exceeded`, from `checkUserBudgetExceeded` | after an item is saved ([Recording spending](expense-capture.md)) | a user without budgets whose personal spending in their own month (payday to payday) passed its income: the one stated in the profile, or what was recorded so far when that is more; once a month |
| `manual_scheduled` templates, from `processNotificationSends` in the job `scheduled-notifications` | every minute, for active templates whose send time has passed | one user, or every user filtered by plan and a minimum number of transactions; the template is then switched off |
| `inactivity_reminder`, from `checkAndTriggerSmartActivityNotifications` in the job `smart-activity-notifications` | daily, spread over 20:00–21:59 Cairo time by account id (indexed on `last_streak_at`, catching up missed evening slots via shared state and ignoring backward clock skew) | users whose streak meets the template threshold (default 1) and whose last recorded Cairo day is yesterday; once a day |
| `pro_conversion_streak` | the same run | Free users with a streak of at least 4 who recorded today; once a week |
| `dormant_reactivation` | the same run | users whose last recorded Cairo day was 7 days ago (`inactivityDays`, two at least); once a week |
| Admin messages from «التواصل والإعلانات», `admin.sendInstantNotification` | on demand | everyone, Free, Pro or Ultra users, one user, or the admin's own devices («أنا (تجربة)»), in the bell; the push goes by the message's kind: offers and news to those who chose them, a service notice to every phone ([above](#messages-to-many-people)); the admin's own trial is sent as a service notice |

The three activity notices are for separate groups by Cairo days (recorded today, last recorded yesterday, stopped days
ago), so nobody gets two of them in one evening. Their thresholds can be changed in a template's segment (`minStreak`, `inactivityDays`). The default
templates (`DEFAULT_TEMPLATES`, short, in the house voice, no emoji) are created when their event type has none, by the
job `seed-default-templates` at boot on replicas with `ENABLE_CRONS=true`, and again before the scheduled and activity
runs; a stored template still holding the previous default title and body is updated, an edited one is left alone.

## Push in the browser
- A prompt asks for permission eight seconds after the app opens while permission is undecided, never in the sign-up
  session or one where the passkey suggestion appeared, and at most once a week after it is dismissed. It promises only
  what is sent (budget alerts, the logging reminder, plan ending); Settings has the same button.
- With the web Firebase configuration (`VITE_FIREBASE_*`), the browser gets a Firebase token; otherwise it subscribes to
  Web Push with `VITE_VAPID_PUBLIC_KEY`, the server's public key built into the app. With neither, the app does not offer
  push (the prompt and Settings read `isSupported` from `src/hooks/usePushNotifications.ts`), and no key is written in the
  code. `profile.savePushSubscription` stores the token or subscription with the device type. A web push endpoint must
  be public HTTPS on a browser's own push service (`isBrowserPushHost` in `api/lib/ssrf-guard.ts`: FCM, Mozilla,
  Windows, Apple) and come with its `p256dh` and `auth` keys, so the server never sends to an address of someone's
  choosing; an endpoint already saved for another account moves only when the same keys are sent, while a phone's FCM
  token moves to whoever signs in on that phone.
- The service worker (`src/sw.js`) reads both payload shapes, shows the notification with its tag and direction, and
  tells an open app to refresh the bell; a tap focuses the app (or opens it) at the resolved destination. The
  Firebase token is requested with the app's own service worker. The prompt does not appear in a session where the
  passkey suggestion already did.
- The bell (`profile.getInAppNotifications`) fetches the latest 50 personal in-app notifications every minute and shows
  the unread count; `appConfig.get` also includes `unreadNotifications` computed over the same 50 personal (+ 30 admin
  for admins) window so the mobile app keeps its bell badge current on resume and when returning to the More tab without
  redundant refreshes. Operational alerts targeting `/admin` are never returned to non-admin users, while admins receive up
  to 30 `/admin` alerts alongside their 50 personal notifications so operational bursts never evict personal finance
  notifications. The list is grouped Today / Yesterday / Earlier using Cairo calendar days and Cairo clock times with an icon per kind (read from the destination, as
  the table has no type), relative time and an unread dot. Opening one navigates immediately and marks it read in the
  background so offline taps still open the destination; "تعليم الكل كمقروء" reports a network or server error if it fails.
- Settings › Notifications shows whether this device gets them (on, off, blocked by the browser, or iPhone where
  only the Home-Screen app can) and one switch for the budget, due-date and recording notices
  together.

## Push in the Flutter app
- Android 13 and newer install apps with notifications off, and iOS asks only once, so the app asks in context:
  `offerPushAfterSave` (`push_permission_offer.dart`) runs after a saved recording, after linking WhatsApp, after
  connecting bank capture when notification access is already granted or once the person returns from Android listener
  settings with access granted, and after completing iOS bank-capture setup — and only when the phone does not allow
  notifications yet. A sheet says what they bring
  (budget alerts, the evening reminder) with «فعّل الإشعارات», which lets the phone ask, and «مش دلوقتي». It comes back
  after a week, three times at most (`pushOfferCount`, `pushOfferedAt` in the phone's preferences). Settings ›
  Notifications can turn them on any time; when the phone refuses permission, the refusal is persisted
  (`pushPermissionDenied`) so reopening Settings › Notifications offers «افتح إعدادات الإشعارات» right away through the
  native notifications method channel (`MainActivity.kt` with fallback to app details settings, and `AppDelegate.swift`).
- `PushNotificationService` (`mobile/app/lib/src/features/notifications/push_notification_service.dart`) starts once
  someone is signed in (`SmartSpendApp`) and only when the phone already allows notifications; it never asks at launch.
  When the app comes back to the foreground (`refreshOnResume`) it starts push if the person turned notifications on
  in the phone's settings meanwhile, and registers the token again when the server has not heard of it for 12 hours.
  A registration the server did not take is tried again after 5 seconds, 30 seconds and 2 minutes, in the background.
  It attaches the handlers first (a new token, a message in the foreground, a tap from the background, the tap that
  opened the app) and then asks for the FCM token, so a late or failed token loses none of them. On iOS FCM has no
  token before APNs gives one: it waits for the APNs token a few times (1, 2, 4 and 8 seconds) and otherwise takes the
  FCM token when `onTokenRefresh` brings it. `profile.savePushSubscription` stores the token for the account; another
  sign-in on the same phone saves it again for the account now signed in. When the account leaves the phone (signing
  out, or the server ending the session, for example from another device) `forget` deletes the FCM token: no
  procedure removes a subscription, so the server's next push finds the token unregistered and drops the row, and the
  phone stops showing that account's notifications. The next sign-in asks FCM for a new token.
- A tap on a push or a bell item opens its page with `openAppRoute` (`mobile/app/lib/src/routing/app_router.dart`): a page
  of its own is pushed above everything; a tab, or a page inside one, first uncovers the tabs. What covers them is left as
  the back button leaves it: a form with something typed asks, and the person who keeps it stays there; a voice call goes on
  behind the tabs; a sheet closes. Then it goes to the tab, or pushes the page inside it. A conversation opened again from
  its notification is selected again, and read again when it is already the open one (`AiCenterScreen.opening`). The
  assistant's cards, the capture notice, the upgrade prompt and an entry's wallet open theirs the same way
  (`mobile/app/test/notification_navigation_test.dart` opens every destination of the contract from every tab,
  `mobile/app/test/open_app_route_test.dart` opens them over a form, a call and a sheet).
- A push's page is the destination of the data (`url`, the `route` of older pushes, else the type) as an app route
  (`resolveTargetRoute`). The server sends no `route` key: Android turns every data key into an extra of the tap's
  intent, and `MainActivity` opens a `route` extra as it is (bank capture's own notifications use it), so a web
  destination landed on a missing page. `MainActivity` also leaves a tap on a Firebase push (`google.message_id`) to
  firebase_messaging.
- In the foreground neither Android nor iOS shows the notification (the app sets no iOS presentation options), so
  `PushNoticeListener` in `mobile/app/lib/src/app.dart` shows its title and body as a notice and refreshes the bell:
  only the title while amounts are hidden, nothing while the app lock covers the screen.
- Settings › Notifications in the app holds four switches (budget alerts, due-date reminders, the recording reminder,
  offers and news), a line saying which messages about the account always arrive, and, when the phone has not allowed
  notifications (iOS, and Android 13 and newer), an explanation and «متابعة», then how to turn them on in the phone's
  settings if it still says no. It reads the permission again when the app comes back to the foreground.
- iOS clears the icon's badge whenever the app becomes active (`AppDelegate.swift`).
- Release workflows validate Firebase configuration on store builds (`scripts/release/require-settings.sh` trims
  whitespace, and `.github/workflows/android-release.yml` and `.github/workflows/ios-release.yml` verify the decoded
  Android JSON and iOS plist files before building).
- Delivery depends on the Firebase configuration of the build and the phone's permission; the tests use a fake
  service (`mobile/app/test/push_notifications_test.dart`), and delivery itself is checked on a phone.

## WhatsApp
Messages use Meta's Cloud API. Verification and queued messages use the outbox below; an admin direct text sends
through the client first, then writes its log (`api/admin-whatsapp-router.ts`). The unofficial client is gone. Verification codes are sent in Meta's authentication template and typed back ([accounts](accounts.md),
[decision 0038](../decisions/0038-whatsapp-cloud-api.md)). The monthly report of [insights](insights.md) is queued only
for people whose `whatsapp_contacts` row holds their reports consent and who have not opted out.

## WhatsApp on Meta's Cloud API
The owner chose Meta's official WhatsApp Business Platform ([decision 0038](../decisions/0038-whatsapp-cloud-api.md)).
Sending needs the Cloud API token and phone-number id; webhook and template operations need their own configuration.
- **Configuration** (`api/lib/env.ts`): `WHATSAPP_CLOUD_ACCESS_TOKEN` and `WHATSAPP_CLOUD_PHONE_NUMBER_ID` to send,
  `WHATSAPP_CLOUD_WABA_ID` for templates, `WHATSAPP_CLOUD_APP_SECRET` and `WHATSAPP_CLOUD_VERIFY_TOKEN` for the webhook,
  `WHATSAPP_CLOUD_API_VERSION` (default `v23.0`). `whatsAppConfig()` is null until the first two are set.
- **Client** (`api/lib/whatsapp/client.ts`): `sendTemplate` (the only message allowed outside the 24-hour window after
  the person last wrote to us), `sendText` inside that window, `businessNumber` (display number, name, quality rating,
  messaging limit), `listTemplates` and `createTemplate`. Numbers go out as international digits (`toWhatsAppNumber`).
  A refusal is a `WhatsAppApiError` that says whether it may pass later (throttling, Meta's own outages) or never will
  (a bad token, a number without WhatsApp, a missing template).
- **Templates** (`api/lib/whatsapp/templates.ts`): `smartspend_verification` (authentication: Meta's own text, a copy
  button, ten minutes), `smartspend_monthly_report` and `smartspend_payment_reminder` (utility), in Arabic. Marketing
  templates will be written by admins in the console.
- **Webhook** (`GET` and `POST /api/webhooks/whatsapp` in `api/boot.ts`): the GET echoes `hub.challenge` only for our
  verify token; a POST is handled only when `X-Hub-Signature-256` is the app secret's HMAC-SHA256 of the raw body, and
  without a secret nothing is. `parseWebhook` reads statuses (with Meta's failure code and pricing category) and
  messages people send, by Meta's business-scoped user id when the person hides their number behind a username.
- **Outbox** (`api/lib/whatsapp/outbox.ts`, table `whatsapp_messages`): outbox messages have a row with their
  purpose, template, non-secret parameters and status — never its text or a verification code. `sendMessageNow` sends a
  code in the request that asks for it; `enqueueMessage` queues the rest for the protected job `whatsapp-outbox`
  (every minute), which first recovers rows left in `sending` past five minutes (re-queuing reports and reminders with
  attempts remaining and failing the rest), sends non-broadcast messages ahead of broadcasts, claims each row with a
  five-minute lease, sends it, and retries what may pass after 1, 5, 30, 120 and 720 minutes before giving up. Status
  webhooks move a row forward only (sent, delivered, read) and end one that failed before delivery.
- **People who write to us** (`recordInbound`, table `whatsapp_contacts`): found by Meta's user id, a linked WhatsApp
  number, or a phone account whose number was proved (`phone_verified_at`), never an unproved phone account; explicit
  link commands are left to the link flow so they never bind a sender's identity to a prior account, and a different
  Meta identity (`bsuid`) writing from a known number is refused rather than overwriting the saved identity. The time
  opens the 24-hour window, which the console reads through `adminWhatsapp.getOpenConversations` and replies to through
  `adminWhatsapp.sendDirectMessage` (by account or phone, matching `whatsapp_contacts.wa_number` and `bsuid` so linked
  Google accounts and non-login numbers work; `phoneTail` masks numbers with a single `***` prefix, and only numeric
  phone recipients are stored in `whatsapp_messages.recipient`). A sentence that means only stop (`consentAsk`: «STOP», «إلغاء الاشتراك», «إيقاف الرسايل» …)
  withdraws marketing consent alone; «إيقاف كل الرسايل» is answered with buttons and stops reports, reminders and offers
  once confirmed. Each is answered inside the window, and an everyday word such as «الغاء» goes to the assistant; while
  a draft waits, typing it cancels the draft, as the button does.
  The text is never stored. The same row holds the report, reminder and marketing
  consents with when and where they were given (Law 151 of 2020).

- **Delivery counts and the month's ceiling.** Every send to Meta is counted by its refusal code for the last hour, a
  failure that arrives by webhook among them; `ops-watch` alerts on a refused token, payment or template at once, and
  asks Meta once a day (every hour while something is wrong) for the number's quality, limit and the stopped templates
  among those we send. `whatsapp_monthly_billed_ceiling` (0 for none) caps the messages Meta billed in a Cairo month
  (`api/lib/whatsapp/ceiling.ts`): at it, as at the daily cap, the assistant stops and tells whoever writes, once a
  day, that the message was not recorded; admin broadcasts wait, and one held more than two days is cancelled; codes,
  reports and reminders still go; admins are told at 80% and at the ceiling.
- **Consent at the moment of sending.** A queued message is checked against the person's consents again before it
  leaves, and is cancelled when they withdrew meanwhile. A button's words count as a stop sentence like typed ones.
- **A queued message with no number** takes the person's linked WhatsApp or proved phone number, and one that cannot be
  sent is marked failed.

## The assistant on WhatsApp (decision 0078)
- **Kept, then handled.** `POST /api/webhooks/whatsapp` hands the events to the outbox (statuses, opt-outs) and then
  to `api/services/agent/channels/whatsapp.ts#acceptWhatsAppMessages`, which writes each message to `whatsapp_inbound`
  (one row per Meta id; a stop request stays the outbox's) and drains the sender's messages after
  `whatsapp_debounce_ms`. When a message or a stop request cannot be kept the webhook answers 500, Meta delivers it again,
  and what was kept already is the same row. Retention removes rows after 30 days.
- **Handled once, sent until it arrives.** `drain` holds the sender's lease in Redis and ties a batch's rows together
  (`batch_id`) before anything runs, so a batch tried again is exactly the same messages under the same keys and never
  takes a newer one with it. `handleBatch` sends nothing: it returns what there is to say, which is kept on the batch's
  last row (`answer`, status `answering`) in the write that clears the words, number and button payload of all of them
  and marks the rest `done` or `ignored`. From then on only the sending is retried (`deliver`), each message until Meta
  takes it or refuses it for good. A failed try, of handling or of sending, is made again after 1, 5 and 30 minutes
  (`next_attempt_at`, by the `whatsapp-inbound` job every minute, `sweepWhatsAppInbound`), and waiting answers go out as
  soon as Meta takes a newer one (a push does not go through Meta and says nothing about it); such an early try that
  fails uses up none of the three. When handling fails every time the person is told to send the message again. A row
  still `processing` when the lease is free was left by a server that stopped, and is picked up first.
- **Who it is.** `ownerOfSender` (`api/lib/whatsapp/outbox.ts`): a message that asks to link is processed first, before any
  existing account match (`api/lib/whatsapp/link-code.ts`): our phrase with a code, or a code alone while the app is
  showing it, so a six-letter word such as «thanks» reaches the assistant. Otherwise it matches Meta's user id in `whatsapp_contacts`, then a linked number (`wa_number`),
  then a phone account whose number was proved (`phone_verified_at IS NOT NULL`). If the matched account already holds
  a different Meta identity (`bsuid`), `ownerOfSender` returns null and asks the sender to link from the app instead of
  answering from the old account. Linking: `whatsapp.linkCode` stores a six-character code for ten minutes and returns
  a `wa.me` link to `whatsapp_business_number` with «اربط حسابي: CODE» typed in; the WhatsApp that sends it is linked
  (and unlinked from any other account) and welcomed once, with up to three questions to tap. «إلغاء الربط» or
  `whatsapp.unlink` unlinks. Anyone not linked gets one pointer to the app every `whatsapp_unlinked_reply_days`.
- **A batch** (`handleBatch`): the plan's `whatsapp_chat`; buttons (`draft:confirm|cancel:<conversation>:<draft>`,
  `undo:<conversation>:<ids>` for a recording, `restore:<conversation>:<ids>` for a deletion) through `actOnDraft` and `undoReceipt` with no model, while a question button
  (`say:<question>`, `api/services/agent/channels/whatsapp-buttons.ts`) goes on as the person's own words; the day's
  `whatsapp_daily_messages_<plan>`; then the words: texts, voice notes through `api/services/recording/speech.ts#hearVoiceNote` (the plan's
  `whatsapp_voice_notes` and voice seconds, by the length of the file's own frames), receipt photos through `image.parseReceipt`
  (the plan's `receipts`; a clear one is saved by the reader under a key made from Meta's message id, `photoKey`, and is
  not read again once saved; an unsure one goes to the agent as words). The words go to `runChatTurn` with channel
  `whatsapp` on the account's conversation (`whatsapp_contacts.conversation_id`), under the batch's own key. A download
  or a server failure, and a turn still running, put the batch back; a plan's limit is the answer.
- **The answer.** Read at once with the typing indicator (renewed every 20 seconds). A batch that only recorded gets
  ✅ on the person's last message and a push (`expense_receipt`, opens the conversation) when the account has a push
  subscription and `whatsapp_ack_mode` is not `text`; otherwise one message, after `whatsapp_typing_*` by its length,
  with confirm and cancel buttons for a waiting draft, an undo button for a recording and one that brings back what was deleted, else up to three next questions
  ([suggested questions](ai-center.md#suggested-questions-decision-0091); a title holds 20 characters, so a button shows
  the short form). Our own words (welcome, limits, buttons) are in the language last used in the app
  (`savedAppLanguage`, decision 0091), with their English in `api/lib/messages/english.ts`. Each reply and reaction is a
  `whatsapp_messages` row (`reply`, `reaction`) whose status webhook sets `pricing_category` and `billable`. A receipt
  push (`expense_receipt`) carries an Android tag and an iOS collapse id, so each one replaces the one before it.
- **The yes to AI reading** ([accounts](accounts.md#the-yes-to-ai-reading-and-the-public-pages)): linking needs it, and an inbound
  message from a person who has not given it is read by no model; WhatsApp answers, at most once in ten minutes, that it
  was not recorded, where to give the yes, and to send it again after.
- **The person's settings** (`api/whatsapp-router.ts`): `whatsapp.status` (linked, masked number, consents, whether
  the business number is set), `whatsapp.setConsents` (reports, reminders, marketing, with when and where).

## Where to change what
| To change | Edit | Check with |
| --- | --- | --- |
| Default templates and their texts | `seedDefaultTemplates` in `api/notification-engine.ts`, or the templates tab of the admin console | |
| Who the activity notifications reach | `checkAndTriggerSmartActivityNotifications` and the template's segment | |
| What an admin sends to many people | `api/services/notification-sends.ts` | `tests/notification-sends.test.ts` |
| Delivery | `sendPush` and `sendPushBatch` in `api/notification-engine.ts`, `api/services/firebase.ts` | |
| Asking for push permission | `src/components/notifications/PushNotificationPrompt.tsx`, `src/hooks/usePushNotifications.ts` | |
| The bell | `src/components/NotificationBell.tsx` | |
| Broadcasts | `api/admin-whatsapp-router.ts` | |
| The Cloud API, its templates, webhook and outbox | `api/lib/whatsapp/` | `api/lib/whatsapp/*.test.ts`, `tests/security/whatsapp-webhook.test.ts` |

## Rules for changes here
1. Send through a template with `triggerEventNotification` or the batch sender, so the notification reaches the bell,
   the log and every device.
2. Never log message text, codes or phone numbers (golden rule 10): the outbox and broadcasts log ids and statuses,
   and a failed push logs the subscription's id, never the device token.
3. Anything sent to many users is paced and runs as a scheduled job, which holds a lock on one replica.

## Tests
`api/lib/whatsapp/client.test.ts` (requests, numbers, which refusals are retried),
`api/lib/whatsapp/webhook.test.ts` (subscription, signature, statuses, messages with and without a visible number,
stop requests), `tests/messaging-consent.test.ts` (switches, stop requests, alerts and the ceiling), `api/lib/whatsapp/outbox.test.ts` (retry delays, status order) and `tests/security/whatsapp-webhook.test.ts` (the route refuses anything unsigned, and asks again for what it could not keep) cover the Cloud API.
`tests/whatsapp-agent.test.ts` (`npm run test:db`) covers the assistant: linking, one answer per batch, and a send, a
download, a turn or a server that fails on the way.

`tests/notification-sends.test.ts` (`npm run test:db`) covers a message to 3,000 people (asked for twice, a server that dies
or is told to stop while sending, a scheduled one switched on again) and who gets each activity notice;
`api/notification-engine.delivery.test.ts`, `api/notification-engine.payload.test.ts` and
`api/notification-engine.sending.test.ts` cover the payloads and the reading of refusals.

## Known issues
Checked against the code; each one names where it lives.
1. **Gap.** No outbox for event pushes: each is sent by the code that caused it. A refused send is not retried (a busy
   Firebase loses it), and two sends of one event for one person are not stopped by a key. Planned: one notification
   outbox with a dedupe key and a dispatcher job, like the WhatsApp outbox.
2. **Gap.** Non-urgent reminder pushes are capped at 2 per user per Cairo day and held during quiet hours
   (22:00–09:00 Cairo), while non-reminder pushes (such as multiple distinct budget alerts or admin messages) have no
   combined daily cap yet.
3. **Gap.** Devices not seen for a long time are never pruned (Firebase suggests a month for staleness; Android
   expires a token after 270 days); a dead token is removed only when a send finds it dead.
4. **Gap.** Budget alerts carry amounts in their text, so they show on the lock screen even when the app hides amounts.
5. **Gap.** The logging reminder reaches whoever last recorded yesterday, so someone who signed up and never
   recorded gets none.
6. **Gap.** A default template an admin edited keeps its old text, which may still carry emoji or the old Pro upsell's 30% discount
   that checkout never gives ([billing](billing.md)); unedited ones were replaced.
7. **Gap.** A device cannot be removed from the web. Bell items keep no
   type, so the icon is read from the destination; the Capacitor shells have no native push of their own. Admin alerts
   (`api/services/admin-alerts.ts`) reach admins only in the app, never as a push.
8. **Gap.** iPhones get no push from a build installed with a free Apple ID: such a build cannot carry the push
   entitlement. It needs the paid developer program, an APNs key in Firebase and a signed build (TestFlight).

## Related systems
- [Accounts, sign-in and security](accounts.md): phone verification and the passkey suggestion.
- [Money](money.md) and [Recording spending](expense-capture.md): the budget alert after a save.
- [Reports, insights and the smart profile](insights.md): the WhatsApp monthly report.
- [Plans and payments](billing.md): the Pro upsell.
- [Admin console, support and growth tools](admin.md): templates and the WhatsApp tab.
- [Server platform and data](platform.md): the job scheduler and its lock.
