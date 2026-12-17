# 0082. Receipt Engine v2: single-call multimodal extraction, deterministic reconciliation, and smart split UX

Date: 2026-12-17
Status: accepted.

## Context
The previous receipt path made two full LLM calls per image:
1. A direct Gemini Vision call in `api/lib/receipt-image-parser.ts` that bypassed `api/lib/llm-router.ts`, set no `thinkingConfig` (letting default dynamic thinking consume the 1,500-token Pro output cap and silently truncate verbatim `ocr_text` JSON), and returned `currency: "unknown"` on Egyptian thermal slips that omit "EGP"/"جنيه".
2. A second call into the spoken-sentence Understanding engine (`api/lib/understanding/engine.ts#understand`) with its ~9,012-token static prompt, where `guardReading()` rejected receipts with dates older than 366 days, dual dates, glued currency suffixes (`14,281.01EGP`), or >20 line items / >40 numbers, and `reconcileReceiptReading()` collapsed multi-category or tax/service receipts into `"متنوعات / عام"` as a single flat transaction.

Across real-world receipts this produced ~95% failure rates while burning ~3,400 tokens on Call-1 failures and ~13,300 tokens on receipts that reached Call 2, with no user-facing logic for single total vs category-grouped vs itemized saving.

## Decision
1. **Multimodal support in `api/lib/llm-router.ts`**: `LlmRequest` accepts optional inline `images` across Gemini, OpenAI-compatible Vision, and Anthropic connectors, giving receipts circuit breakers, multi-provider/multi-key failover, deadlines, `MAX_TOKENS` detection, `thinkingConfig` (`lowThinking: "minimal"`), and prompt caching.
2. **Dedicated single-call Receipt Engine (`api/lib/receipts/`)**:
   - Compact short-key JSON contract (`api/lib/receipts/contract.ts`) with no verbatim `ocr_text` echo.
   - Static receipt-specific prompt (`api/lib/receipts/prompt.ts`) dynamically built from `contracts/taxonomy.ts` (~1,350 tokens, cacheable across all users).
   - High-RPD default vision chain (`api/lib/receipts/routes.ts`): admin-configured `ocr` routes first (any multimodal protocol), followed by built-in Gemini keys (`ai_api_key`, `ai_api_key_2`, `ai_api_key_3`) across `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` → `gemini-3.8-flash` so free-tier 20 RPD ceilings on 3.8 Flash never block receipt scanning.
3. **Deterministic verification and accounting math (`api/lib/receipts/verifier.ts`)**:
   - Egyptian receipts with explicit EGP or no printed currency (`UNKNOWN` with no foreign signal) are accepted as EGP; explicitly or clearly foreign-currency receipts are rejected cleanly with a clear Egyptian Arabic message naming the currency.
   - Utility bills and payment slips never split internal fee components into separate purchases.
   - Arabic written-out totals (`تفقيط`) are cross-checked deterministically (`parseArabicTafqeet`).
   - Tax, service charge, delivery fees, and discounts are reconciled (distinguishing tax-exclusive vs tax-inclusive line prices) and allocated proportionally with `Decimal.js` Largest Remainder so split totals always match the final paid total to the exact piastre.
   - Old or ambiguous dates never fail a receipt: dates within 90 days are suggested, older dates default to today with a one-tap toggle to the printed date.
4. **Backward-compatible API + smart split UX (`ReceiptReviewSheet`)**:
   - `image.parseReceipt` preserves all legacy response fields and adds `receiptV2`.
   - Default mode is `single` for utility bills, payment slips, and single-category receipts (storing the full itemized breakdown in `expenses.parsed_metadata.receipt` via `receiptMeta` on `expense.create` and `expense.batchCreate`), and `by_category` for mixed multi-category receipts, with a one-tap switcher (`single` / `by_category` / `itemized`) and exact server error surfacing in Flutter.
   - Mobile capture resizes receipts to `1024x1536` (84% JPEG) to fit Gemini's `768x768` tiling grid in 2–4 tiles instead of 8–9.

## Consequences
- Receipt token consumption drops from ~13,300 tokens (two calls) to ~2,000–2,500 tokens (one call), cutting per-receipt cost by ~75–88% and halving latency.
- Structured receipt details live inside `expenses.parsed_metadata.receipt` without storing raw image files or adding a new database table.
- A live folder evaluation harness (`npm run eval:receipts -- <folder>`) measures accuracy, token breakdown, latency, and cost on any unseen holdout set.
