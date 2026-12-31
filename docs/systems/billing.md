# Plans and payments

The Free, Pro and Ultra plans, buying Pro through Paymob's hosted checkout or inside the phone stores, the webhooks that
grant a plan, the hourly job that asks the stores and ends subscriptions, and the Ultra members page. There are no discount or referral
codes ([decision 0042](../decisions/0042-no-codes-until-store-offers.md)).

- Facts generated from the code, with diagrams: [docs/atlas/systems/billing.md](../atlas/systems/billing.md)
- The same story for readers who do not read code: [docs/ar/systems/billing.md](../ar/systems/billing.md)
- Folder rules while editing: `api/AGENTS.md`, `src/AGENTS.md`

## Plans and what they gate
- The plan is a column of the user row (`plan`: `free`, `pro` or `ultra`), separate from `role` (golden rule 2).
- What can be bought is `contracts/plans.ts#BILLING_PLANS`: Pro monthly, Pro yearly and Ultra monthly, each with an
  exact amount in piastres, a duration and the plan it grants.
- What each plan includes is decided in the admin console, not in code. Features a plan may or may not have —
  business mode, receipts, the printable Pro report, the goal analysis, the WhatsApp report, commitments and their reminders/capture links, and whether in-app ads are shown (`ads`) — are switches per
  plan (`feature_<feature>_<plan>`), and the numbers that had no setting — active goals, active commitments, the per-minute AI burst
  guard, chat, receipt, goal and business token caps, the offline queue — are `<name>_<plan>` settings. Both are declared once,
  with their defaults, in `contracts/plan-features.ts`; the defaults are the values that used to be hard-coded
  (these features for Pro and Ultra, no ads on Pro and Ultra, three active goals on Free). The monthly number of
  payments recorded from bank messages (`capture_monthly_limit_<plan>`, 50 on Free, none on Pro and Ultra) is one of
  them; while bank-message capture is open the plans screen lists it, and for no limit says that what was missed in
  the last two months is recorded on subscribing ([bank and wallet messages](bank-messages.md)).
- The server gates those features with one builder per feature from `api/middleware.ts` (`businessProcedure`,
  `businessAiProcedure`, `receiptsProcedure`, `proReportProcedure`, `goalAnalysisProcedure`, `commitmentsProcedure`), which read the switch
  for the caller's plan; an admin always passes. `proProcedure` and `ultraProcedure` remain for plan checks without a
  setting. The plan-dependent limits of AI features are settings, described in
  [AI providers and usage limits](ai-platform.md) and the systems that use them.
- `pro.myPlan` reconciles the caller's highest active entitlement (`ultra`, `pro`, or `free`) across `pro_subscriptions` (including timed `admin_grant` rows created by `admin.updateUserPlanV2`) and `store_purchases`, and returns the caller's feature switches (`features`), the store that goes on charging until the person cancels there (`chargingStore`, from `CHARGING_STATES`), numeric `limits` (`goalsActiveLimit`, `commitmentsActiveLimit`, `offlineLimit`, `captureMonthlyLimit`, `captureDevicesLimit`, `dailyParseLimit`, `chatbotDailyLimit`, `voiceMonthlySeconds`, `monthlyTokenLimit`)
  and what the plan includes (`included`); `pro.planCatalog` returns that list for every plan, built by
  `api/lib/plan-catalog.ts#buildPlanCatalog` from the same settings the server enforces, in things a person can count: smart recordings, call minutes and assistant
  messages, each by the limit that is met first. A limit kept in tokens or dollars is turned into those by what one
  usually costs (`api/services/usual-costs.ts`, measured hourly from everybody's use behind the requests that ask, with a known
  figure until there is enough of it), and the line then says "about". Voice recording is said as part of the recordings, and "no limit" only
  where nothing stops the person (`ads` appears inverted as `no_ads` — "بدون إعلانات"; the live call is on for a plan only when
  `voice_call_enabled_<plan>` is exactly "true", read by `api/lib/voice-settings.ts#voiceEnabledSetting` here, in
  `pro.myPlan`'s `voiceCall` feature and in the call's own entitlements), and the mobile (`mobile/app/lib/src/features/plans/plan_screen.dart`) and web plans screens render
  it instead of fixed text.

The plan's monthly AI credit for receipts, goals and reports is shown next to the Free plan's («10 أضعاف المجاني»), never
in tokens. The labels and values of `included` and `pro.planCatalog` follow the app's language (`x-app-language`, decision 0088).

## The pieces
| Piece | Where | What it does |
| --- | --- | --- |
| Mobile plans & store billing | `mobile/app/lib/src/features/plans/plan_screen.dart`, `cancel_plan_screen.dart`, `store_purchases.dart` | Native Google Play (Android) and App Store (iOS) purchases and restores only (no Paymob on mobile), following the store from `mobile/app/lib/src/app.dart`, and opening the store's subscriptions page to cancel |
| Web plans screen (parked) | `src/pages/Pro.tsx#Pro`, `src/hooks/usePro.ts` | The parked website's plan cards, Paymob checkout and cancelling |
| Ultra page | `src/pages/UltraLounge.tsx` | A placeholder for Ultra members |
| Plan API | `api/pro-router.ts` | `pro.myPlan`, `pro.planCatalog`, `pro.storeBilling`, `pro.verifyStorePurchase`, `pro.createCheckoutSession`, `pro.upgrade`, `pro.cancel` |
| Paymob checkout | `api/lib/paymob.ts#createPaymobHostedCheckoutUrl` | The order, the payment key and the hosted checkout address |
| Webhook | the `/api/webhooks/paymob` route in `api/boot.ts` | Verifies Paymob's callback and grants the plan |
| Grant | `api/lib/subscription-service.ts#grantProSubscription` | One transaction: the subscription row, the user's plan, the session refresh |
| Store purchases | `api/lib/store-billing/`, and the `/api/webhooks/google-play` and `/api/webhooks/apple-asn` routes in `api/boot.ts` | What the stores say, verified and written to one ledger |
| Expiry | `api/jobs/subscription-expiry-job.ts#runSubscriptionExpiryJob` | Asks the stores, then ends subscriptions whose period is over |

## Buying Pro, step by step
1. The Pro card's button calls `pro.createCheckoutSession` for `pro_monthly`.
2. When `PAYMOB_API_KEY`, `PAYMOB_INTEGRATION_ID` and `PAYMOB_IFRAME_ID` are set, `createPaymobHostedCheckoutUrl` gets
   an auth token, creates an order for the plan's exact amount and a payment key valid for an hour that carries the
   user id, user type and plan as extras, and returns the hosted checkout address; the screen redirects there.
3. Without Paymob, the answer is `simulate` in development or when `BILLING_SIMULATE=true`, and `unavailable`
   otherwise. On `simulate` the screen calls `pro.upgrade`, which grants the plan only when `BILLING_SIMULATE=true` and
   never in production.
4. Paymob calls `POST /api/webhooks/paymob`:
   - the log gets the transaction id, its success and pending flags, the amount and whether it was signed — never
     the payload, which carries the payer's card metadata and billing details (golden rule 10);
   - without `PAYMOB_HMAC_SECRET` every callback is refused with 503, in every environment, so no callback is believed
     unless its signature can be checked;
   - a body larger than 64 KiB is refused with 413;
   - the `hmac` query value must be a 128-character hex string equal to the HMAC-SHA512 of Paymob's transaction fields,
     compared in constant time;
   - only a settled EGP transaction (`success === true`, `pending === false`, not voided, not refunded, no error) that
     carries a valid user and plan in its extras and the plan's exact integer amount in piastres grants the plan; other
     callbacks are acknowledged and ignored. A grant racing another for the same transaction finds the existing row,
     whether the duplicate-key error comes bare or wrapped by Drizzle.
5. `grantProSubscription`, in one transaction: a transaction id that was already recorded returns the earlier result;
   otherwise the new period starts at the end of a subscription that is still running, or now, and lasts a month or a
   year. It is stored as an active `pro_subscriptions` row, the user's plan is set, the auth version is bumped so
   cached sessions see the plan, and an upgrade event is recorded.

The journey is drawn as `flow_paymob_upgrade` in `docs/architecture/flows/paymob-upgrade.c4`.

## Ending and cancelling
- `pro.cancel` marks the user's active web subscriptions `cancelled`; the plan stays until the end date. A store subscription renews at the store whatever this row says, so the mobile app never offers Paymob checkout or `pro.cancel`: `cancel_plan_screen.dart` opens the person's subscriptions page in Google Play or the App Store.
- `subscription-expiry` runs every hour on replicas with `ENABLE_CRONS=true`. Paymob periods and admin grants past their end
  date are expired per owner inside the same transaction that recomputes and updates the account's plan (`expireWebSubscriptionsForOwner`). A store subscription renews at the store, so for one past its date the job asks the store first
  (`refreshStorePurchase`: Google's `subscriptionsv2`, Apple's App Store Server API) and writes the answer through the
  ledger; a renewal nobody announced keeps the plan. While the store says nothing new, a renewing subscription and a grace
  period keep the plan for 48 hours past the date (`RENEWAL_MARGIN_MS`, which covers the day Google retries a declined
  renewal without a notice), and a cancelled one ends on its date (`grantsAccess`). Each affected store purchase's plan is then set
  from everything the person still pays for (`endStorePurchase`), with the auth version bumped.
- `renewal-reminders` runs at 09:00, paging through all matching `pro_subscriptions` rows within a five-minute time budget, and reminds holders whose plan ends in three days, and
  again on its last day (`runRenewalReminders`, event `subscription_ending`, opening the plans screen), unless a paid
  renewal already runs past it or a `subscription_ending` entry already exists in `notification_logs` for that Cairo
  business day (keeping catch-up retries idempotent).
- `pro.myPlan` also expires past-due `pro_subscriptions` rows among the user's recent ones, shows a store subscription that
  no longer grants anything as expired without writing it, reconciles the user's stored plan with what they pay for, and
  returns the plan, role, effective subscription, `features`, `limits` and `included` catalog rows.

## Discount and referral codes
There are none ([decision 0042](../decisions/0042-no-codes-until-store-offers.md)): no screen asks for or shows a code,
and no procedure creates or applies one. The `discount_codes` and `referrals` tables and each account's
`referral_code` (still given at sign-up) are kept for a later offer, and account deletion still clears them. Phone
sign-up ignores a `referralCode` an older build sends.

## Where to change what
| To change | Edit | Check with |
| --- | --- | --- |
| Prices, durations and what a plan grants | `contracts/plans.ts` | `api/lib/billing-plans.test.ts` |
| The plans screen | `src/pages/Pro.tsx` | |
| Checkout | `api/lib/paymob.ts`, `pro.createCheckoutSession` in `api/pro-router.ts` | |
| Webhook verification | the Paymob route in `api/boot.ts` | `tests/security/paymob-webhook.test.ts` |
| What a payment grants | `api/lib/subscription-service.ts` | |
| When plans end | `api/jobs/subscription-expiry-job.ts` and its schedule in `api/boot.ts` | |
| Which plan gets a feature, or a plan's limit | the admin console (Settings → plans), no code | `api/lib/plan-features.test.ts` |
| A new per-plan feature | `contracts/plan-features.ts`, a builder in `api/middleware.ts`, and `api/lib/plan-catalog.ts` for the plans screen | `api/lib/plan-features.test.ts` |

## Rules for changes here
1. Paid plans are granted only by `applyStoreEvent` (verified Google Play or App Store purchases), `grantProSubscription` (verified Paymob webhook or development simulation), or `admin.updateUserPlanV2` (explicit timed `admin_grant` rows from the admin console).
2. Prices live in `contracts/plans.ts`, and the webhook accepts only the exact amount.
3. Compare `plan` with plan names and `role` with roles, never across (golden rule 2, checked by
   `tests/knowledge/architecture.test.ts`).
4. Plan writes go through `setPlan` in `api/lib/access-control.ts` — with the caller's transaction when the
   plan must commit with something else, as the grant does — so the cached session never keeps a plan the
   row no longer has (`tests/knowledge/architecture.test.ts`).

## Store subscriptions
Google Play (Android) and the App Store (iOS) sell `pro_monthly`, `pro_yearly` and `ultra_monthly` (`STORE_PRODUCT_IDS` in `api/lib/store-billing/entitlement.ts`) inside the Flutter mobile app. The code lives in `api/lib/store-billing/`, and nothing sells until
the owner configures a store and leaves its gateway switch (`store_google_play_enabled`, `store_app_store_enabled`) on in the console's «الفلوس» page; `pro.storeBilling` tells the app which ones are available.
- **Trust.** What a request says is never believed. A Google notification passes only with a Google-signed OIDC token for
  this endpoint and service account (`verifyGooglePlayWebhookAuth`), and even then the state is read from the Play
  Developer API (`fetchGoogleSubscription`). An Apple transaction or notification passes only when its signature chains to
  Apple's root (`decodeAndVerifyJWS`). `BILLING_SIMULATE=true` refuses to start in production.
- **State.** `store_purchases` holds one row per purchase, unique per store and key, and `store_events` one row per event.
  `api/lib/store-billing/ledger.ts` is the only writer: `applyStoreEvent`, in one transaction, records the event, locks
  the purchase, refuses another account, drops an older delivery, and sets the plan (`ultra`, `pro`, or `free` via
  `entitlementForStoreProduct`) from everything the person pays for, `pro_subscriptions` included. An event is dated by when
  what it says happened: the moment Google was asked, the purchase or refund date inside an Apple transaction, or the date
  Apple signed a notice. So a transaction a phone kept cannot undo a later renewal or refund. Apple refunds one payment, not
  the subscription (`takenBackPaymentAt`): the refund of an earlier payment leaves the current one as it is, a payment made
  after the refunded one still gives the plan, and a refunded payment never comes back. Nothing is kept in process
  memory, so replicas agree; two deliveries that meet in MySQL go one after the other.
- **Ownership.** `pro.storeBilling` gives the app a value for the account (`storeAccountToken`) and keeps it in
  `store_accounts`; the app asks for it at the moment of buying and passes it to the store. A store's notice carries it back,
  so a purchase finds its account even when no phone reported it. A purchase carrying another account's value is refused.
- **Test and sandbox purchases.** Apple's `environment` field (and the sandbox Server API) and Google Play's `testPurchase`
  field mark test purchases (`store_purchases.is_test`). `api/lib/store-billing/testers.ts#isAllowedTestBuyer` gates
  access-granting and access-extending test events to accounts listed in `STORE_TEST_ACCOUNTS` or the
  `store_test_accounts` setting (such as testers and store reviewers); unlisted accounts receive `FORBIDDEN`, while
  revocations, refunds, expirations, and non-extending cancellations still apply to downgrade an account removed from
  the tester list. Test purchases are excluded from the admin console's revenue and subscriber counts.
- **Acknowledging.** Google refunds a purchase left unacknowledged for three days. The server acknowledges every paid one it
  can tie to an account, from the phone's report and from the notice, for as long as Google says it has not been told; a
  notice whose acknowledgement failed is answered with 503, so Google delivers it again.
- **Asking Apple** needs App Store Connect's In-App Purchase key (`APPLE_IAP_ISSUER_ID`, `APPLE_IAP_KEY_ID`,
  `APPLE_IAP_PRIVATE_KEY`). Without it the server only listens to Apple's notices and to the phone.

### In the app
- `InAppStorePurchases` (`mobile/app/lib/src/features/plans/store_purchases.dart`) follows the store's stream from sign-in
  to sign-out and sends each purchase to `pro.verifyStorePurchase`, one at a time. It finishes a purchase at the store only
  after the server answered. A payment the server did not confirm is told as being confirmed, sent again after a wait, and
  again whenever the app starts or comes back; on Android the app then asks Google Play for the purchases the account holds.
- Every answer of the store's sheet ends the purchase: closed, refused, unavailable, pending, or already owned, which
  confirms the earlier purchase instead. The App Store refuses to sell a product whose payment is not finished; that payment is
  then sent to the server again, and its answer is the answer. "Restore purchases" sends what the phone's store account holds.
- The plans page sells one card per product (`store_offer_card.dart`): the plan, the price and its period, that it renews by
  itself until cancelled and where to cancel, and what it gives, with links to the terms and the data and privacy page. A
  product the app cannot describe is not shown.
- `userPlanProvider` keeps the last plan the server gave this account on the phone. When the server does not answer, the app
  gates from that and the plans page says it is not confirmed; with none kept, the page says it cannot check. It asks again
  within a minute, when another call gets through, and when the app comes back after an hour or on a new day. A person whose plan is unknown is never
  offered Pro.
- The upgrade sheet (`mobile/packages/smartspend_ui/lib/src/upgrade_prompt.dart`) names the limit that was met and lists what
  Pro includes in the server's own lines (`proHighlights` over `pro.planCatalog`); it holds no figure of its own.
- The delete-account sheet says first that a running store subscription goes on charging, with a button to that store's
  subscriptions page (`openStoreSubscriptions`); when the plan cannot be read, it says the same as a condition.
- The usage card (`LimitsCard`) draws `ai.getAllowances` (`api/services/plan-allowances.ts`): one row for each limit that can
  refuse the person — recordings today and this month, voice recording, assistant messages, the assistant's month as a
  percentage, calls, and payments from bank messages. The month's recordings already count what is left of the token budget, by
  what a recording usually costs: the person's average this month, or last month's, or everyone's over the last day. It
  counts call minutes by what the plan's dollar caps still pay for when they end before the minutes do, and the day's calls
  in minutes when the day's cap ends first. A count the plan does not set has no row: the month's row of the same thing says
  what stops the person. The card
  is asked again after a recording or an assistant's answer, when the app comes back, and when the More tab or the plans page opens.
  The card turns to a warning in the last fifth of a limit; the More tab shows only those rows.

## Tests
`api/lib/billing-plans.test.ts` covers the plan contract. `tests/security/paymob-webhook.test.ts` posts callbacks to the
webhook: refused without the secret, unsigned, signed with another secret, changed after signing or with another
amount; granted only when correctly signed, settled and of the plan's amount (the grant itself is mocked).
`tests/store-billing.test.ts` attacks the store verifiers; `tests/store-billing-ledger.test.ts` and
`tests/store-purchase-journey.test.ts` run the ledger, late notices, lost renewals and the expiry job against MySQL with the
stores faked, `tests/plan-allowances.test.ts` the usage card, and `api/lib/plan-catalog.test.ts` every counted line of the plans page. In the app, `store_purchases_test.dart` runs the real
Android store plugin with Google's side faked, and a fake that refuses as the App Store plugin does, and `plan_providers_test.dart` the plans page and `delete_account_test.dart` the store warning.

## Known issues
Checked against the code; each one names where it lives.
1. **Gap.** Ultra cannot be bought: the Ultra card links to `/ultra`, a placeholder page that sends anyone not on Ultra back to
   the plans; no procedure uses `ultraProcedure`; and the yearly Pro plan has no screen.
2. **Gap.** Nothing renews a subscription, since each Paymob payment is a one-time charge: the user is reminded three days
   and one day before the end and pays again; in the last week the subscription card on the plans screen
   (`src/pages/Pro.tsx`) offers the same plan in one tap (`pro.createCheckoutSession` with the current plan), and the
   paid period starts where the current one ends. Charging a stored card needs Paymob's recurring flow. `pro.cancel` only changes the status the plans screen shows, and there is no
   refund path.
3. **Debt.** In development without `BILLING_SIMULATE=true`, checkout answers `simulate` but `pro.upgrade` refuses it.
4. **Debt.** No test covers the grant's transaction (`grantProSubscription` against a database).

## Related systems
- [Accounts, sign-in and security](accounts.md): the user rows that carry the plan, and the auth version.
- [Admin console, support and growth tools](admin.md): subscriptions and plans in the admin console.
- [AI providers and usage limits](ai-platform.md): the plan-dependent AI limits.
- [Server platform and data](platform.md): the Hono app that hosts the webhook, and the job scheduler.
- [Web and mobile app shell](web-app.md): the More page and the route guards.
