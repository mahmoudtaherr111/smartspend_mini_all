# 0072. A market data service: facts with a source and a time, never advice

Status: accepted (owner's approval of the voice v3 plan, 2026-12-10; decided by the engineer while the owner slept).
Builds on [0013](0013-caching-as-one-system.md) for the cache and on [0006](0006-gemini-model-chain.md) for the models.

## Context

The voice advisor ("Smart") has to answer questions about gold, currencies, bank certificates and the Egyptian
Exchange. The only code for it was one voice tool (`market_price`): six assets, found with Google Search, a
30-minute Redis entry, nothing about certificates, interest, the Central Bank or the exchange. Two constraints shape
the rest:

- **The law.** FRA Decree 57/2024 reserves automated investment advice on listed securities to licensed portfolio
  managers. The owner's scope is information and calculations only, never a pick or a forecast.
- **The free tier.** Google Search grounding may be refused on the free keys. The first live run on 2026-12-10 showed
  it: with all three project keys, every grounded request answered `429` (quota) on all three text models, while the
  same request without the search tool answered `200`.

## Decision

1. **One service, `api/services/market/`**, with two entry points: `getMarketQuote({kind, asset?, bank?, symbol?})`
   for gold, fx, certificates and egx, and `searchFinance(question)` for in-domain questions the quotes do not cover.
   Both take the caller's identity and return `costUsd`, which the voice server adds to the call's cost.
2. **A fact is a number with its page and its time.** Every fact has `source {name, url}`, `asOf` (ISO) and
   `asOfDisplay` (Cairo), `stale`, and a `basis`: `grounded` (read from a real page through Google Search),
   `computed` (derived from a grounded value by a stated formula), `reference` (a structured world-market source) or
   `admin_table`. A value the model wrote without a page behind it is never returned. A grounded value also has to
   appear in the line the model quotes from the page (`market_require_evidence`), sit inside admin-set bounds per
   asset, and agree with the reference within a tolerance (gold with the world price, a rate with the reference
   rate).
3. **Sources.**
   - Gold: one grounded anchor (a gram of 21 or 24 karat); the rest is computed and says so (21K = 24K x 0.875, 18K =
     24K x 0.75, gold pound = 8 g of 21K, ounce = 31.1035 g of 24K).
   - Currencies: the Central Bank's rate and the buy and sell rates of the big banks, grounded.
   - Certificates and deposits: the admin's table (`market_certificates_table`, a JSON setting edited on the plans
     page, tab "السوق") while its date is within `market_certificates_fresh_days`; otherwise grounded search; the old
     table's rows, marked stale, as the last resort.
   - Exchange: grounded, information only, with a note that it is not a recommendation. A paid licence would replace
     the search without changing the shape.
   - Free structured sources, used to check and as a labelled fallback: the world gold price (`api.gold-api.com`) and
     the daily reference exchange rates (`open.er-api.com`, attribution kept). The Central Bank's own site refuses
     automated requests (a firewall answers "Request Rejected") and the service does not work around that.
4. **When Google Search is refused**, the answer is `{ok:false, reason:"search_unavailable"}` or, for gold and for a
   currency without a bank, a labelled reference value (`degraded: true`, `basis: "reference"`, a note saying it is
   the world price and not a shop's or a bank's). A refusal is remembered for `market_grounding_backoff_seconds`
   so nobody asks again at once, and a lookup that found nothing believable is not repeated for
   `market_failure_cooldown_seconds`. A degraded answer is never cached.
5. **One shared Redis cache** per question (`market:<schema>:<kind>:<fingerprint>:<query>`), the key holding what the
   value depends on (the bounds, tolerances and allowlist, as a fingerprint), copies in and out, and the same TTLs for
   everyone (gold 20 min, fx 60, certificates 24 h, egx 15, search 60; settings). Identical lookups in flight in a
   process share one model call, and only the caller that ran it is billed.
6. **Keys and models.** Text-model work uses `ai_api_key_3`, then `_2`, then `ai_api_key`, moving to the next key only
   when a key is refused (401/403), never on a quota (429), which would be going round the project's documented
   limits. A quota or an overloaded model moves to the next model of the chain (`market_model`, default
   `gemini-3.5-flash-lite`).
7. **Budget and quotas before every model call.** The general daily AI cost cap (`assertDailyAiCost`), the caller's
   own remaining budget (`ctx.budgetRemainingUsd`), then a quota per user per Cairo day, per call and for everyone per
   day (`market_*_lookups`), taken only when a model is about to be asked. `assertAiBudget` is not used: it budgets
   chat and recording tokens by plan, and the call has its own daily cost cap. Each call is priced from its tokens and
   its search queries (`market_search_fee_usd`) and written to the AI ledger with channel `voice_market` or
   `voice_market_search`, with no question text.
8. **Search policy.** `searchFinance` refuses before spending anything a request for advice or a forecast
   (`advice_refused`) and a question about none of the admin's topics (`out_of_domain`); it keeps only sources from the
   allowlist of Egyptian finance sites (`market_search_domains`), refuses an answer that reads as advice, and caches by
   the question as normalised.
9. **Inputs said aloud are never prompt text.** A name or symbol is reduced to letters, digits and a few joiners; a
   bank must be one the service knows.
10. **No projections.** The service gives the numbers the calculator needs (price per gram per karat, a rate per
    currency, a certificate's return and term); the calculator does the arithmetic.

## Consequences

- On the free keys today, gold and currencies answer with labelled reference values and certificates answer from the
  admin's table; the exchange and the free-form search answer `search_unavailable` until grounding has quota (a paid
  key). The grounded paths are covered by tests with mocked Google answers; they have not been run live.
- Reference values can differ from a Cairo gold shop's price or a bank's counter rate; the notes in each answer tell
  the caller to say so.
- Without Redis in production there is no shared cache (decision 0013), so every request would look up; the quotas
  still bound the spend.
- The old `market_price` voice tool and `voice_price_model` setting are left to the voice rebuild to remove; the
  admin page names the new settings under "السوق".
- Adding a kind means an entry in `contracts/market.ts`, a handler in `api/services/market/`, a switch and a TTL
  setting, and a cluster/system line if it adds a host (`docs/architecture/externals.json`).
