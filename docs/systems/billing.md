# Plans and payments

The Free, Pro and Ultra plans, buying Pro through Paymob's hosted checkout or inside the phone stores, the webhooks that
grant a plan, the daily job that ends subscriptions, and the Ultra members page. There are no discount or referral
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
- `pro.myPlan` reconciles the caller's highest active entitlement (`ultra`, `pro`, or `free`) across `pro_subscriptions` (including timed `admin_grant` rows created by `admin.updateUserPlanV2`) and `store_purchases`, and returns the caller's feature switches (`features`), numeric `limits` (`goalsActiveLimit`, `commitmentsActiveLimit`, `offlineLimit`, `captureMonthlyLimit`, `captureDevicesLimit`, `dailyParseLimit`, `chatbotDailyLimit`, `voiceMonthlySeconds`, `monthlyTokenLimit`)
  and what the plan includes (`included`); `pro.planCatalog` returns that list for every plan, built by
  `api/lib/plan-catalog.ts#buildPlanCatalog` from the same settings the server enforces (`ads` appears inverted as `no_ads` — "بدون إعلانات"; the live call is on for a plan only when
  `voice_call_enabled_<plan>` is exactly "true", read by `api/lib/voice-settings.ts#voiceEnabledSetting` here, in
  `pro.myPlan`'s `voiceCall` feature and in the call's own entitlements), and the mobile (`mobile/app/lib/src/features/plans/plan_screen.dart`) and web plans screens render
  it instead of fixed text.

The plan's monthly AI credit for receipts, goals and reports is shown next to the Free plan's («10 أضعاف المجاني»), never
in tokens. The labels and values of `included` and `pro.planCatalog` follow the app's language (`x-app-language`, decision 0088).

## The pieces
| Piece | Where | What it does |
| --- | --- | --- |
| Mobile plans & store billing | `mobile/app/lib/src/features/plans/plan_screen.dart`, `cancel_plan_screen.dart`, `store_purchases.dart` | Native Google Play (Android) and App Store (iOS) purchases and restores only (no Paymob on mobile), background `purchaseStream` verification in `mobile/app/lib/src/app.dart`, and opening the store's subscriptions page to cancel |
| Web plans screen (parked) | `src/pages/Pro.tsx#Pro`, `src/hooks/usePro.ts` | The parked website's plan cards, Paymob checkout and cancelling |
| Ultra page | `src/pages/UltraLounge.tsx` | A placeholder for Ultra members |
| Plan API | `api/pro-router.ts` | `pro.myPlan`, `pro.planCatalog`, `pro.storeBilling`, `pro.verifyStorePurchase`, `pro.restorePurchases`, `pro.createCheckoutSession`, `pro.upgrade`, `pro.cancel`, `pro.listSubscriptions` |
| Paymob checkout | `api/lib/paymob.ts#createPaymobHostedCheckoutUrl` | The order, the payment key and the hosted checkout address |
| Webhook | the `/api/webhooks/paymob` route in `api/boot.ts` | Verifies Paymob's callback and grants the plan |
| Grant | `api/lib/subscription-service.ts#grantProSubscription` | One transaction: the subscription row, the user's plan, the session refresh |
| Expiry | `api/jobs/subscription-expiry-job.ts#runSubscriptionExpiryJob` | Ends subscriptions whose period is over |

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
- `daily-subscription-expiry` runs at 06:00 on replicas with `ENABLE_CRONS=true`: subscriptions that are active or
  cancelled and past their end date become `expired`, and each affected user's plan is recomputed from any remaining active, `in_grace_period`, or non-expired `cancelled` rows across `pro_subscriptions` and `store_purchases` (`ultra`, `pro`, or `free`), with the auth version bumped. One run handles up to 500 subscriptions per table. The same run then reminds users whose
  plan ends in three days, and again on its last day (`runRenewalReminders`, event `subscription_ending`, opening
  the plans screen), unless a paid renewal already runs past it.
- `pro.myPlan` also expires past-due rows among the user's recent subscriptions, reconciles the user's stored plan with any active `pro_subscriptions` or `store_purchases` entitlement, and returns the plan, role, effective subscription, `features`, `limits` and `included` catalog rows.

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
  `applyStoreEvent` in `api/lib/store-billing/ledger.ts` is the only writer: in one transaction it records the event, locks
  the purchase, refuses another account, drops an older delivery, and sets the plan (`ultra`, `pro`, or `free` via `entitlementForStoreProduct`) from everything the person pays for,
  `pro_subscriptions` included. Nothing is kept in process memory, so replicas agree.
- **Ownership.** `storeAccountToken` is a value derived from the account that the app passes with a purchase; a purchase
  carrying another account's value is refused.
- **Acknowledging.** Google refunds a purchase left unacknowledged for three days, so a confirmed purchase is acknowledged
  (`acknowledgeGooglePurchase`).

## Tests
`api/lib/billing-plans.test.ts` covers the plan contract. `tests/security/paymob-webhook.test.ts` posts callbacks to the
webhook: refused without the secret, unsigned, signed with another secret, changed after signing or with another
amount; granted only when correctly signed, settled and of the plan's amount (the grant itself is mocked).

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
4. **Debt.** No test covers the grant's transaction (`grantProSubscription` against a database) or the expiry job.

## Related systems
- [Accounts, sign-in and security](accounts.md): the user rows that carry the plan, and the auth version.
- [Admin console, support and growth tools](admin.md): subscriptions and plans in the admin console.
- [AI providers and usage limits](ai-platform.md): the plan-dependent AI limits.
- [Server platform and data](platform.md): the Hono app that hosts the webhook, and the job scheduler.
- [Web and mobile app shell](web-app.md): the More page and the route guards.
