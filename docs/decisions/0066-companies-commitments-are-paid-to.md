# 0066. The catalog holds the companies commitments are paid to, with their logos

Status: accepted. Extends [0051](0051-commitments-ecosystem.md).

## Context

The subscription catalog held digital subscriptions only (video, music, AI tools, apps). The largest monthly
commitments in Egypt were missing: phone and home internet lines, installment companies, clubs and gyms, insurers.
The commitment form offered installment companies as plain words and bills as generic kinds, so a commitment named
«النت» or «قسط فاليو» had no logo and no other name to be recognised by.

## Decision

1. Catalog entries have a kind (`SUBSCRIPTION_KINDS`): a subscription service, an app store, or a company of one of
   four kinds (`PROVIDER_KINDS`): `telecom`, `installment`, `club`, `insurance`.
2. The seed adds the companies most people in Egypt pay, each checked against its own Google Play listing and
   website on 2026-12-07: WE, Vodafone, Orange, e&; valU, Contact, Souhoola, aman, Halan, Sympl, Forsa, Premium Card;
   Wadi Degla, Gold's Gym, Smart Gym; AXA, Allianz, MetLife, GIG, Misr Insurance. A company with no app of its own
   gets its logo from its site. Nothing unverified was added; the admin adds more from the console, choosing the kind.
3. The logo job fetches every kind's real icon except app stores'.
4. `commitments.subscriptions` takes `kinds`; without it, it returns the subscriptions as before. The commitment form
   shows each type's companies as chips with their logos: installment companies for an installment, lines for a
   phone, internet or landline bill, clubs and insurers for "other". A picked company is the commitment's catalog
   entry, so its names in both scripts recognise its payments (decision 0065) and its logo shows.
5. Companies never file a bank message (`subscriptionForMerchant` skips them): «فودافون كاش» in a transfer is no
   phone bill.
6. «ضيفه لالتزاماتي» on a transaction opens the commitment form with its name, amount and day; the new commitment
   (`originExpenseId`) is paid for its first date by that payment.

## Consequences

The main monthly commitments of Egyptian households can be added with their logos and are recognised in payments.
Utilities (electricity, water, gas) stay generic kinds with generic icons: they have no single brand.
