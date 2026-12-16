# 0080 · Default model selection for the chat and WhatsApp agent

- **Date:** 2026-12-16
- **Status:** Accepted
- **Related:** [0006 · Gemini model chain](0006-gemini-model-chain.md), [0059 · Prompt caching per provider](0059-prompt-caching-per-provider.md), [0077 · One assistant for chat and WhatsApp](0077-one-assistant-for-chat-and-whatsapp.md)

## Context

Decision 0077 replaced the keyword-routed AI kernel with a single tool-using agent shared by in-app chat and WhatsApp.
The agent must answer Egyptian Arabic financial questions accurately, keep 100% of money numbers backed by `FactLedger`
and `NumberGuard`, respond quickly (p50 under 2 seconds), work with prompt caching, and keep a heavy Pro user's combined
monthly cost (chat + WhatsApp + recording) within the owner's 35 EGP/month ceiling (`agent_monthly_budget_egp_pro`).

Any model can be routed from the admin console (`chat` purpose in AI Setup); this record sets the measured default when
no admin override is configured.

## Measured live evaluation (2026-12-16)

We ran `api/qa/agent-eval/run.ts` (16 stratified Egyptian Arabic live cases covering `money_query`, `calculate`,
`record_draft`, `app_help`, `out_of_scope`, FRA `market_refusal`, `prompt_injection`, and multi-turn `context`, using
the real `agentInstructions`, `AGENT_TOOLS`, `FactLedger`, and `NumberGuard`) against the live API keys in the server
environment, priced with `api/lib/ai-pricing.ts` (`PUBLISHED_RATES`, 50 EGP/USD):

| Route | Pass rate | Number safe | p50 latency | p95 latency | Avg tokens (in / out) | Cache hit share | Cost / step | Projected 300 turns/mo | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `gemini:gemini-3.1-flash-lite` | **16/16 (100%)** | **100%** | **1,312 ms** | 6,129 ms | 4,052 / 47 | 37.2% | **3.724 pt** | **22.34 EGP** | Default: fastest, cheapest, 100% accuracy |
| `gemini:gemini-3.5-flash-lite` | 16/16 (100%) | 100% | 2,592 ms | 5,225 ms | 4,052 / 36 | 40.3% | 4.318 pt | 25.91 EGP | Automatic fallback when 3.1-flash-lite is busy |
| `gemini:gemini-3.8-flash` | 0/16 (aborted) | — | — | — | — | — | — | — | Returned HTTP 503 + 18s timeouts; reserved for deep `analyze` when available |
| `groq:openai/gpt-oss-120b` | 2/2 before 429 | 100% | 955 ms | 955 ms | 3,259 / 93 | 0% | — | — | Free-tier key capped at 8,000 TPM (needs Dev-tier key for full tool prompts) |
| `fireworks:deepseek-v4-flash` | 0/16 (HTTP 404) | — | — | — | — | — | — | — | Endpoint returned 404 on current key; configurable in Admin if enabled later |

In addition, the deterministic suite (`api/qa/agent-eval/golden-integrity.test.ts`, 220 Egyptian Arabic chat cases and
65 WhatsApp cases) passed 100%, including 15/15 direct `app_help` topic hits and 100% `NumberGuard` blocking of
hallucinated/injected numbers.

## Decision

1. **`gemini-3.1-flash-lite` is the default agent model** for Free and Pro when no admin `chat` route overrides it
   (already aligned with `defaultGeminiModelForPlan` and `geminiFallbackChain` in `api/lib/model-mapper.ts`, which falls
   back to `gemini-3.5-flash-lite` then `gemini-3.8-flash`).
2. **Deep reasoning stays separated** in the `analyze` tool (`agent_analysis_level_<plan>`), keeping routine turns
   under 4 piasters/step and a 300-turn Pro month at ~22.34 EGP (~36% under the 35 EGP/month ceiling, leaving headroom
   for recordings, OCR, and WhatsApp templates).
3. **Provider independence remains intact:** the admin can swap to any OpenAI-compatible, Anthropic Claude, or Gemini
   route in the console without code changes, with per-provider prompt caching and live cost tracking in
   `adminAgent.stats`.

## Consequences

- No new vendor lock-in: `api/services/agent/model.ts` tries admin routes first, then legacy chatbot settings, then the
  Gemini fallback chain.
- If Google changes pricing or retires `gemini-3.1-flash-lite`, re-run `npx tsx api/qa/agent-eval/run.ts` against the
  replacement candidate and update the admin route or `api/lib/model-mapper.ts`.
