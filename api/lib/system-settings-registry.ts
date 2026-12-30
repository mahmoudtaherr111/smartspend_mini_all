/**
 * One declaration per setting: its key, its default, and whether it is a secret.
 *
 * This replaces three hand-maintained lists that had to agree and did not:
 *
 *   - the defaults literal inside `getSettings`,
 *   - the `allowedKeys` set inside `updateSettings`,
 *   - the fields the admin components actually render.
 *
 * Some provider keys were in the third list and neither of the first two. An admin typed a key, clicked
 * save, and got a success toast; the value was dropped with a `console.warn` nobody
 * reads, and NVIDIA classification silently kept using the environment variable. That
 * is not a missing entry to add, it is a design that guarantees the next one.
 *
 * Deriving both server behaviours from this file makes the drift impossible rather than
 * fixed: a key that is not declared cannot be saved, and a key that is declared is
 * always saveable.
 */
import { env } from "./env";
import { westernDigits } from "../../contracts/arabic-text";
import {
  PLAN_IDS,
  planSettingDefinitions,
} from "../../contracts/plan-features";

export interface SettingDef {
  key: string;
  /** Evaluated lazily so environment-derived defaults are read at call time. */
  default: string | (() => string);
  /**
   * Never leaves the server in cleartext. `getSettings` sends a mask, and a mask sent
   * back is ignored rather than written — otherwise saving an untouched form would
   * overwrite every key with dots.
   */
  secret?: boolean;
}

const AI_SYSTEM_PROMPT_DEFAULT =
  "[Persona] مستشار مالي مصري ذكي ومتعاطف. لغتك عامية مصرية راقية ومبسطة، وتتحدث وكأنك إنسان حقيقي.\n[Rules]\n1. لا تستخدم العناوين الآلية (مثل التطبيع أو السببية).\n2. واجه المستخدم بالأرقام الحقيقية.\n3. قدم نصائح عملية مصممة خصيصاً للمستخدم بناءً على سلوكه المالي.";

export const SETTINGS: SettingDef[] = [
  // ── Provider API keys ──
  { key: "ai_api_key", default: () => env.GEMINI_API_KEY || "", secret: true },
  { key: "ai_api_key_2", default: "", secret: true },
  // A third Gemini key from another Google project; recordings try it after the second (`buildProviderChain`).
  { key: "ai_api_key_3", default: "", secret: true },
  { key: "groq_api_key", default: "", secret: true },
  {
    key: "fireworks_api_key",
    default: () => env.FIREWORKS_API_KEY || "",
    secret: true,
  },
  // Previously renderable and unsaveable: the field existed, the write was discarded.
  { key: "nvidia_api_key", default: "", secret: true },

  // ── Live voice call (api/services/voice; docs/systems/voice-calls.md). Every plan limit below is the admin's, per plan. ──
  // Whether the plan may call, minutes a month, seconds a call, calls a day.
  { key: "voice_call_enabled_free", default: "true" },
  { key: "voice_call_limit_free", default: "10" },
  { key: "voice_call_duration_free", default: "180" },
  { key: "voice_calls_per_day_free", default: "3" },
  { key: "voice_call_enabled_pro", default: "true" },
  { key: "voice_call_limit_pro", default: "120" },
  { key: "voice_call_duration_pro", default: "600" },
  { key: "voice_calls_per_day_pro", default: "20" },
  { key: "voice_call_enabled_ultra", default: "true" },
  { key: "voice_call_limit_ultra", default: "600" },
  { key: "voice_call_duration_ultra", default: "1200" },
  { key: "voice_calls_per_day_ultra", default: "50" },
  // Money caps per plan in USD (provider cost at Google's published rates: the live session, the analyst, searches,
  // the summary). 0 means no cap. Tokens a month per plan, 0 means no cap.
  { key: "voice_daily_cost_cap_usd_free", default: "0.10" },
  { key: "voice_daily_cost_cap_usd_pro", default: "0.75" },
  { key: "voice_daily_cost_cap_usd_ultra", default: "2.00" },
  { key: "voice_monthly_cost_cap_usd_free", default: "0.50" },
  { key: "voice_monthly_cost_cap_usd_pro", default: "6" },
  { key: "voice_monthly_cost_cap_usd_ultra", default: "25" },
  { key: "voice_monthly_token_cap_free", default: "0" },
  { key: "voice_monthly_token_cap_pro", default: "0" },
  { key: "voice_monthly_token_cap_ultra", default: "0" },
  // Deep analysis (the analyst, api/services/voice/analyst): the highest level a plan gets (off | low | medium | high)
  // and how many analyses one call may run.
  { key: "voice_analysis_max_level_free", default: "medium" },
  { key: "voice_analysis_max_level_pro", default: "high" },
  { key: "voice_analysis_max_level_ultra", default: "high" },
  { key: "voice_analyses_per_call_free", default: "3" },
  { key: "voice_analyses_per_call_pro", default: "10" },
  { key: "voice_analyses_per_call_ultra", default: "20" },
  // Market lookups and in-domain web searches a user may run a day, per plan.
  { key: "voice_searches_per_day_free", default: "5" },
  { key: "voice_searches_per_day_pro", default: "30" },
  { key: "voice_searches_per_day_ultra", default: "60" },

  // "true" stops every call at once, live ones included (they end within a checkpoint).
  { key: "voice_kill_switch", default: "false" },
  // The Live model and the session's thinking level. gemini-4-live at MINIMAL: measured 2026-12-10, it called the
  // tool in 8 of 8 tries in ~1 s, against 3 of 8 in ~15 s at LOW (lab under .agents/designs/2026-12-10-voice-v3).
  // Measured again on a free key on 2026-12-22: at LOW no call of the evaluation used a tool (decision 0087).
  // Deep thinking belongs to the analyst, whose level is chosen per question.
  { key: "voice_model", default: "gemini-4-live" },
  { key: "voice_model_free", default: "" },
  { key: "voice_model_pro", default: "" },
  { key: "voice_model_ultra", default: "" },
  { key: "voice_session_thinking", default: "minimal" },
  // The speech language of the call.
  { key: "voice_language_code", default: "ar-EG" },
  // The two assistants (decision 0085, contracts/personas.ts): which are on, the Google Egyptian voice each speaks
  // with (ids from scripts/voice-lab/list-voices.ts; empty = the voice the owner chose in the lab of 2026-12-20), and
  // whether the call may laugh ("false" drops the one line that allows it).
  { key: "persona_loji_enabled", default: "true" },
  { key: "persona_hazem_enabled", default: "true" },
  { key: "persona_loji_voice", default: "" },
  { key: "persona_hazem_voice", default: "" },
  { key: "persona_laughter", default: "true" },
  // Words the speech recognition should expect, one per line or comma (Egyptian money words, wallets, banks).
  {
    key: "voice_vocabulary",
    default: "لوجي,حازم,جمعية,فودافون كاش,إنستاباي,اتصالات كاش,أورنج كاش,فوري,ميزة,البنك الأهلي,بنك مصر,سي آي بي,تمنمية,ربعمية,خمسمية,ستمية,سبعمية,تسعمية,جنيه,قرش",
  },
  // Silence (ms) after which Google ends a turn itself; the app's own speech end comes first.
  { key: "voice_silence_ms", default: "700" },
  // Capacity of the settings key, when no Google project is added (api/services/voice/gateway/admission.ts): live calls
  // at once, from its input tokens a minute (AI Studio → Rate limits) and what one call needs a minute; 0 means no cap.
  // With projects, capacity is the sum of theirs (decision 0089). The calls one user may hold count either way.
  { key: "voice_max_concurrent_calls", default: "20" },
  { key: "voice_standard_input_tpm", default: "65000" },
  { key: "voice_standard_reserved_tpm", default: "20000" },
  { key: "voice_max_calls_per_user", default: "1" },
  // Calls on free Google projects (decision 0087): no money is spent on them, so minutes limit them, not the dollar
  // caps, unless the admin turns the caps back on.
  { key: "voice_free_project_cost_caps", default: "false" },
  // Whose calls may run on a Google project nobody pays for, where Google may use what is said: "everyone", or "staff"
  // (admins and moderators) so that everyone else calls on paid projects only.
  { key: "voice_free_projects_for", default: "everyone" },
  // "true" once the Google project of the AI setup's own keys is billed; until then those keys count as unpaid.
  { key: "voice_settings_keys_paid", default: "false" },
  // Seats kept for Pro and Ultra: a free-plan call starts only while more than this many are free (0 = none kept).
  { key: "voice_reserved_paid_seats", default: "0" },
  // The analyst's text model (a Gemini id; an admin AI route for purpose `voice_analyst` takes precedence) and the
  // fallbacks the chain tries when it is busy.
  { key: "voice_analyst_model", default: "gemini-3.8-flash" },
  // The text model that writes a call's summary and what to remember after it ends.
  { key: "voice_memory_model", default: "gemini-3.8-flash" },

  // ── Market data for the voice advisor (api/services/market, decision 0072): facts with source and time, never advice ──
  { key: "market_enabled_gold", default: "true" },
  { key: "market_enabled_fx", default: "true" },
  { key: "market_enabled_certificates", default: "true" },
  { key: "market_enabled_egx", default: "true" },
  { key: "market_enabled_search", default: "true" },
  // Minutes a looked-up answer is kept for everyone before it is looked up again.
  { key: "market_ttl_gold_minutes", default: "20" },
  { key: "market_ttl_fx_minutes", default: "60" },
  { key: "market_ttl_certificates_minutes", default: "1440" },
  { key: "market_ttl_egx_minutes", default: "15" },
  { key: "market_ttl_search_minutes", default: "60" },
  // The text model with Google Search that looks prices up; when it is out of quota or overloaded the next model of the
  // shared chain answers. The keys are tried in the fixed order of text-model work (ai_api_key_3, then _2, then
  // ai_api_key), moving to the next key only when one is refused (401/403), never on a quota (429).
  { key: "market_model", default: "gemini-3.5-flash-lite" },
  { key: "market_lookup_timeout_ms", default: "6000" },
  { key: "market_lookup_deadline_ms", default: "10000" },
  // JSON { "usd": [min, max], ... }: the believable range of each value; a number outside it is a misreading.
  { key: "market_bounds", default: "" },
  { key: "market_gold_parity_tolerance_pct", default: "20" },
  { key: "market_fx_tolerance_pct", default: "8" },
  // A grounded number must appear in the line the model quotes from the page.
  { key: "market_require_evidence", default: "true" },
  // When Google Search is refused: answer with a computed, labelled reference price (gold from the world price and the
  // exchange rate, a currency's mid-market rate), or with nothing.
  { key: "market_gold_parity_fallback", default: "true" },
  { key: "market_fx_reference_fallback", default: "true" },
  // Lookups a model answers (a cache hit is free): per user a Cairo day, per call, and for everyone a day (0 = none).
  { key: "market_user_daily_lookups", default: "40" },
  { key: "market_call_lookups", default: "8" },
  { key: "market_global_daily_lookups", default: "500" },
  { key: "market_search_user_daily", default: "10" },
  { key: "market_search_call", default: "3" },
  // USD one Google Search query is counted at (the provider's published price per query), on top of the tokens.
  { key: "market_search_fee_usd", default: "0.014" },
  // Seconds a refused search is not asked again (free key out of quota), and a failed lookup is not repeated.
  { key: "market_grounding_backoff_seconds", default: "300" },
  { key: "market_failure_cooldown_seconds", default: "90" },
  // The search's sites (one per line or comma) and topics; empty keeps the built-in lists (contracts/market.ts).
  { key: "market_search_domains", default: "" },
  { key: "market_search_topics", default: "" },
  // Certificates and deposits the admin keeps: JSON { "updatedAt": "YYYY-MM-DD", "rows": [...] } (contracts/market.ts),
  // used as is while updatedAt is at most this many days old.
  { key: "market_certificates_table", default: "" },
  { key: "market_certificates_fresh_days", default: "7" },

  // ── Legacy model selectors (reports + ultra fallback) ──
  {
    key: "ai_model_free",
    default: () => env.GEMINI_MODEL_FREE || "gemini-2.0-flash",
  },
  // Empty: each reader keeps its own fallback (recordings the plan's built-in Gemini model, goals and receipts
  // GEMINI_MODEL_PRO); a default here would replace the first with a dearer model.
  { key: "ai_model_pro", default: "" },
  { key: "ai_model_ultra", default: "gemini-1.5-pro" },
  {
    key: "ai_model_reports",
    default: () => env.GEMINI_MODEL_REPORTS || "gemini-1.5-flash",
  },

  // ── Token limits ──
  { key: "free_token_limit", default: "50000" },
  { key: "pro_token_limit", default: "500000" },
  { key: "ultra_token_limit", default: "2000000" },
  { key: "free_daily_limit", default: "10" },
  { key: "pro_daily_limit", default: "100" },
  { key: "ultra_daily_limit", default: "500" },
  { key: "recording_monthly_request_limit_free", default: "300" },
  { key: "recording_monthly_request_limit_pro", default: "3000" },
  { key: "recording_monthly_request_limit_ultra", default: "15000" },
  { key: "recording_monthly_token_limit_free", default: "50000" },
  { key: "recording_monthly_token_limit_pro", default: "500000" },
  { key: "recording_monthly_token_limit_ultra", default: "2000000" },
  { key: "free_max_per_request", default: "384" },
  { key: "pro_max_per_request", default: "1024" },
  { key: "ultra_max_per_request", default: "1536" },

  // ── Feature toggles ──
  // AI parsing and AI monthly report analysis per plan. The server reads a missing row as on, so every default is on:
  // a free default of "false" once showed the switch off in the console while free users still got the analysis.
  { key: "free_ai_analysis", default: "true" },
  { key: "pro_ai_analysis", default: "true" },
  { key: "ultra_ai_analysis", default: "true" },
  { key: "free_ai_parse", default: "true" },
  { key: "pro_ai_parse", default: "true" },
  { key: "ultra_ai_parse", default: "true" },

  // ── Voice / STT ──
  { key: "voice_limit_free", default: "300" },
  { key: "voice_limit_pro", default: "1800" },
  { key: "voice_limit_ultra", default: "0" },
  { key: "voice_per_req_free", default: "60" },
  { key: "voice_per_req_pro", default: "180" },
  { key: "voice_per_req_ultra", default: "300" },
  { key: "free_stt_provider", default: "gemini" },
  { key: "free_stt_model", default: "" },
  { key: "free_stt_key_slot", default: "key1" },
  { key: "pro_stt_provider", default: "gemini" },
  { key: "pro_stt_model", default: "" },
  { key: "pro_stt_key_slot", default: "key1" },
  { key: "stt_api_key", default: "", secret: true },
  { key: "stt_api_key_2", default: "", secret: true },
  { key: "stt_model", default: "gemini-1.5-flash" },
  { key: "stt_fallback_model", default: "gemini-2.0-flash" },

  // ── Reports ──
  { key: "report_provider_free", default: "gemini" },
  { key: "report_model_free", default: "" },
  { key: "report_key_slot_free", default: "key1" },
  { key: "report_provider_pro", default: "gemini" },
  { key: "report_model_pro", default: "" },
  { key: "report_key_slot_pro", default: "key1" },
  { key: "report_limit_free", default: "30" },
  { key: "report_limit_pro", default: "14" },
  { key: "report_limit_ultra", default: "1" },
  { key: "report_words_free", default: "550" },
  { key: "report_words_pro", default: "850" },
  { key: "report_words_ultra", default: "1500" },
  { key: "report_max_tokens_free", default: "1800" },
  { key: "report_max_tokens_pro", default: "3500" },
  { key: "report_max_tokens_ultra", default: "8192" },
  { key: "report_subcats_free", default: "15" },
  { key: "report_subcats_pro", default: "20" },
  { key: "report_subcats_ultra", default: "20" },
  { key: "report_top_items_pro", default: "10" },
  { key: "report_top_items_ultra", default: "10" },

  // ── Classification decision thresholds ──

  // ── Provider trips for reading a sentence: the wait for one route, and for the whole chain, in milliseconds ──
  { key: "llm_timeout_ms", default: "8000" },
  { key: "llm_trip_deadline_ms", default: "15000" },

  // ── Recording policy ──
  // The understanding engine's policy (api/lib/understanding/policy.ts). "true" saves clear readings immediately with undo.
  { key: "understanding_auto_save", default: "true" },
  // The share of automatic saves people edit or delete within a day (percent, over the last 24 hours): at the first
  // number the admins are told, at the second automatic saving turns itself off (0: it never does).
  { key: "understanding_auto_save_alert_percent", default: "6" },
  { key: "understanding_auto_save_stop_percent", default: "0" },
  // "true" sends the reader only the commitments and taught words a sentence mentions (decision 0065). Off until
  // measured against the full context on real sentences.
  { key: "understanding_context_focus", default: "false" },
  // At or above this amount (EGP), a category the user never saved before is shown first.
  { key: "understanding_review_amount", default: "5000" },
  // More events than this in one sentence are shown first.
  { key: "understanding_auto_max_events", default: "6" },
  // "true" shows an entry dated on another day before saving it.
  { key: "understanding_review_dated", default: "true" },
  // The guard's limits: the largest amount one event may carry, and how many days back a stated date may be.
  { key: "understanding_max_amount", default: "10000000" },
  { key: "understanding_max_days_back", default: "366" },
  // "compact" sends a shorter prompt (subcategory ids without their wording, fewer examples) for provider tiers
  // with a small tokens-per-minute allowance; "full" is the default.
  { key: "understanding_prompt_detail", default: "full" },
  // Have every provider bill the reader's instructions at its cached rate ("false" turns it off). A cache that costs
  // something to keep or write (Gemini, Claude, GPT-5.6+) is used once there are this many recordings an hour (0: from
  // the first). See `promptCache` in api/lib/llm-router.ts and api/lib/prompt-cache.ts.
  { key: "understanding_prompt_cache", default: "true" },
  { key: "understanding_prompt_cache_min_per_hour", default: "10" },
  // What each provider's project lets recordings send a minute, "gemini=4000000, openai=2000000", from the provider's own
  // limits page. Recordings are spread and briefly held to stay inside it (api/lib/understanding/pace.ts); empty holds none.
  { key: "understanding_tokens_per_minute", default: "" },
  // How much of a recording's input served from a provider's cache counts against the person's monthly recording
  // tokens: 0.1 counts a cached token as a tenth, about what it costs; 1 counts it in full.
  { key: "recording_cached_token_weight", default: "0.1" },

  // ── Prompt settings ──
  { key: "ai_response_length", default: "medium" },
  { key: "ai_focus", default: "balanced" },
  { key: "ai_system_prompt", default: AI_SYSTEM_PROMPT_DEFAULT },
  { key: "ai_advanced_instructions", default: "" },
  { key: "ai_report_structure_override", default: "" },

  // ── Chatbot (renderable and unsaveable before this file) ──
  { key: "chatbot_api_key", default: "", secret: true },
  { key: "chatbot_base_url", default: "" },
  { key: "chatbot_model", default: "" },
  // The agent (chat and WhatsApp): model steps per turn, turns of history it rereads, Gemini model when no route is set.
  { key: "agent_max_steps", default: "6" },
  { key: "agent_history_turns", default: "8" },
  { key: "agent_gemini_model", default: "" },
  // Minutes a receipt's undo works without a confirmation phrase.
  { key: "agent_undo_minutes", default: "10" },
  // How deep the assistant's analysis may go per plan ("" = low for Free, medium for the others; off, low, medium, high).
  { key: "agent_analysis_level_free", default: "" },
  { key: "agent_analysis_level_pro", default: "" },
  { key: "agent_analysis_level_ultra", default: "" },

  // ── Embeddings (api/lib/embedding-provider.ts): the admin's providers for "embedding" first, then Google ──
  // Memory search by meaning; "false" leaves it to word matching.
  { key: "ai_memory_embedding_enabled", default: "true" },
  // Google's embedding model when no provider of the admin's answers; empty means gemini-embedding-2.
  { key: "ai_embedding_model", default: "" },
  // Vector sizes per use (256, 768 or 1024); changing one starts a new family of stored vectors.
  { key: "ai_embedding_dimensions_short", default: "256" },
  { key: "ai_embedding_dimensions_memory", default: "768" },
  { key: "ai_embedding_dimensions_deep", default: "1024" },

  // ── AI memory sections (api/services/ai-memory/sections.ts, decision 0071) ──
  // How many things each part of a user's memory keeps; past it the least useful leaves first. Episodes are the
  // summaries of calls: the newest few stay whole, older ones are folded into one digest per month.
  { key: "memory_cap_profile", default: "20" },
  { key: "memory_cap_threads", default: "10" },
  { key: "memory_cap_boundaries", default: "10" },
  { key: "memory_cap_notes", default: "20" },
  { key: "memory_episodes_detailed", default: "5" },
  { key: "memory_episode_digests_max", default: "12" },
  // The characters the call's opening memory brief may use (about 400 tokens of Arabic).
  { key: "memory_brief_chars", default: "1600" },
  // The nightly pass (api/services/ai-memory/consolidation.ts): expire, close, merge, fold, enforce, purge.
  { key: "memory_consolidation_enabled", default: "true" },
  // The Cairo hour (0-23) the pass runs in, and the most model calls one run may take.
  { key: "memory_consolidation_hour", default: "3" },
  // Deprecated: ignored by consolidation (the pass walks all due accounts in bounded cursor-ordered batches within a time budget).
  { key: "memory_consolidation_max_users", default: "300" },
  { key: "memory_digest_max_calls", default: "40" },
  // Days a replaced, closed, expired or folded memory is kept before it is deleted for good.
  { key: "memory_inactive_retention_days", default: "30" },

  // ── Misc ──
  // The model that reads every bank message (api/lib/capture/model-reader.ts, decision 0049). "false" stops
  // every call.
  { key: "sms_ai_enabled", default: "true" },
  // USD a Cairo day across all AI work; past it AI stops for everybody until midnight (api/lib/feature-switches.ts). 0
  // means no cap.
  { key: "ai_daily_cost_cap_usd", default: "50" },
  // How much of that ceiling, and of the bank messages' one, the free plan may use: past it free use waits for the next
  // day and paying people go on. 100 means no share of its own.
  { key: "ai_daily_free_share_percent", default: "80" },
  // Global daily USD ceiling across all paid live voice calls (api/lib/feature-switches.ts). 0 means no cap.
  { key: "voice_daily_global_cost_cap_usd", default: "25" },
  // A smaller AI allowance, in tokens, during a free account's first days. 0 tokens means the plan's own allowance.
  { key: "free_new_account_days", default: "3" },
  { key: "free_new_account_token_limit", default: "0" },
  // "true" stops one AI feature for everyone (api/lib/feature-switches.ts, read by clients through appConfig.get).
  { key: "ai_off_parse", default: "false" },
  { key: "ai_off_chat", default: "false" },
  { key: "ai_off_speech", default: "false" },
  { key: "ai_off_image", default: "false" },
  { key: "ai_off_report", default: "false" },
  { key: "ai_off_goal", default: "false" },
  { key: "ai_off_business", default: "false" },
  // The oldest mobile build the server still works with, and where to update; empty requires nothing.
  { key: "mobile_min_version_android", default: "" },
  { key: "mobile_min_version_ios", default: "" },
  { key: "mobile_store_url_android", default: "" },
  { key: "mobile_store_url_ios", default: "" },
  // Capture from phones (/api/capture/v1, decision 0028). "false" refuses every signal; phones keep
  // what comes meanwhile and send it once it is open again.
  // Capture for everyone who installs the app and agrees (decision 0049); the admin can turn it off at once.
  { key: "capture_enabled", default: "true" },
  // Who capture is open to while capture_enabled is on (decision 0033): the platforms ("android,ios"), and when not
  // empty, only these users ("local:12,oauth:7") for a closed beta.
  { key: "capture_platforms", default: "android,ios" },
  { key: "capture_beta_users", default: "" },
  // Signals one user's phones may send a Cairo day; past it the phone is told to wait until midnight. 0 means none.
  { key: "capture_daily_signal_limit", default: "1000" },
  // Sources whose payments are never recorded on their own (a bank that changed its messages), comma separated slugs.
  { key: "capture_paused_sources", default: "" },
  // Kept by the breaker (api/lib/capture/operations.ts): from when each stopped bank is judged again.
  { key: "capture_breaker_since", default: "" },
  // The ready-made iPhone shortcuts, one per word a bank writes (decision 0061): a JSON list of
  // {word, url, version, common, sources}. An empty url means "not published yet": the app shows the manual setup.
  { key: "capture_ios_shortcuts", default: "" },
  // Question notifications a user gets a Cairo day; the rest wait in the app.
  { key: "capture_daily_question_notices", default: "2" },
  // "cashflow-v1" once the ledger's two-kind cutover ran (decision 0045); boot runs it on a clean ledger.
  { key: "capture_financial_version", default: "" },
  // Whether the app may ask "what was this for?" after saving; each user turns it on for themselves (decision 0049).
  { key: "capture_questions_enabled", default: "true" },
  // Keep redacted messages and their readings (v7 §8) from users who gave the `message_samples` consent. Off until the
  // retention period is approved by the lawyer.
  { key: "capture_samples_enabled", default: "false" },
  // USD a Cairo day across all users for reading bank messages, priced from the admin's model prices; past it the
  // messages wait for the next day. Must be above 0.
  { key: "capture_ai_daily_cost_cap_usd", default: "50" },
  // Messages of one person read a Cairo day, on Free and on a paid plan; the rest wait for the next day. 0 means none.
  { key: "capture_ai_daily_reads_free", default: "40" },
  { key: "capture_ai_daily_reads_paid", default: "200" },
  { key: "capture_ai_tokens_free", default: "2000000" },
  // The same for bank messages in a free account's first days (`free_new_account_days`). 0 means the plan's own allowance.
  { key: "capture_ai_tokens_free_new_account", default: "0" },
  { key: "capture_ai_concurrency", default: "64" },
  // Off until WhatsApp Cloud is set up: on without it, every phone sign-up fails.
  { key: "whatsapp_otp_enabled", default: "false" },
  // Daily cap on verification codes sent across all users; alerts admins at half and at full capacity. 0 means no cap.
  { key: "whatsapp_otp_daily_global_cap", default: "1000" },
  // Hours a new password by code waits for the answer of the phones signed in to the account
  // (api/services/account-security.ts). 0 means no wait.
  { key: "password_reset_wait_hours", default: "24" },
  { key: "whatsapp_reports_enabled", default: "true" },
  { key: "whatsapp_marketing_paused", default: "false" },
  // The assistant on WhatsApp (decision 0078): off stops it answering; the business number's digits make the link
  // the app opens to link an account; how a recording is acknowledged (reaction, text, both); pacing.
  { key: "whatsapp_agent_enabled", default: "true" },
  { key: "whatsapp_business_number", default: "" },
  { key: "whatsapp_ack_mode", default: "reaction" },
  { key: "whatsapp_debounce_ms", default: "1500" },
  { key: "whatsapp_typing_min_ms", default: "900" },
  { key: "whatsapp_typing_max_ms", default: "3500" },
  { key: "whatsapp_typing_ms_per_char", default: "12" },
  { key: "whatsapp_unlinked_reply_days", default: "7" },
  { key: "whatsapp_global_daily_cap", default: "0" },
  { key: "whatsapp_monthly_billed_ceiling", default: "0" },
  // The monthly report (decision 0079): sent when each person's own month closes, from this Cairo hour until 21:00,
  // at most this many per hourly run (pair with whatsapp_report_daily_limit to bound total sends per Cairo day).
  { key: "whatsapp_report_hour", default: "10" },
  { key: "whatsapp_report_max_per_run", default: "200" },
  // Optional Cairo-day cap across all hourly monthly-report runs; empty leaves only the per-run batch cap.
  { key: "whatsapp_report_daily_limit", default: "" },
  { key: "whatsapp_yearly_report_enabled", default: "true" },
  // What Meta charges per message by category, in US dollars (Egypt's rate card when left empty), for the console's costs.
  { key: "whatsapp_rate_usd_marketing", default: "" },
  { key: "whatsapp_rate_usd_utility", default: "" },
  { key: "whatsapp_rate_usd_authentication", default: "" },
  { key: "whatsapp_rate_usd_service", default: "" },
  // Native mobile store billing switches (Google Play on Android, App Store on iOS).
  { key: "store_google_play_enabled", default: "true" },
  { key: "store_app_store_enabled", default: "true" },
  // Comma-separated accounts (`local:<id>`, `oauth:<id>`, email, or phone) allowed to use sandbox/test store purchases.
  { key: "store_test_accounts", default: "" },
  // EGP per USD for the AI cost ledger's EGP column (api/lib/ai-pricing.ts); the admin updates it as the rate moves.
  { key: "usd_to_egp_rate", default: "48.5" },

  // ── Per-plan features and limits (contracts/plan-features.ts) ──
  // The console rendered the chat switches and limits per plan, and saving them was
  // silently dropped because the keys were not here.
  ...PLAN_IDS.map((plan) => ({
    key: `chatbot_enabled_${plan}`,
    default: "true",
  })),
  // ── Commitments (docs/decisions/0051-commitments-ecosystem.md): defaults the user can change per commitment ──
  { key: "commitments_remind_days_default", default: "3" },
  { key: "commitments_remind_hour_default", default: "10" },
  /** Weekly reminders after the day-after one, while a date stays unpaid. */
  { key: "commitments_overdue_followups", default: "2" },
  /** Ask "was it paid?" when the app opens on or after a due date that has no payment. */
  { key: "commitments_due_prompt_enabled", default: "true" },
  /** Link a recorded payment on its own when the five rules hold; off: always ask. */
  { key: "commitments_auto_link_enabled", default: "true" },
  { key: "commitments_whatsapp_enabled", default: "false" },
  /** The approved Meta template the reminders use, and its language code. */
  { key: "commitments_whatsapp_template", default: "" },
  { key: "commitments_whatsapp_template_lang", default: "ar" },
  /** Cairo hours WhatsApp reminders may go out, "from-to". */
  { key: "commitments_whatsapp_hours", default: "9-21" },
  { key: "commitments_whatsapp_daily_cap", default: "3" },
  ...planSettingDefinitions(),
];

export const SETTING_KEYS: ReadonlySet<string> = new Set(
  SETTINGS.map((s) => s.key),
);
export const SECRET_KEYS: ReadonlySet<string> = new Set(
  [
    ...SETTINGS.filter((s) => s.secret).map((s) => s.key),
    // Old database rows can still contain this credential after the feature was retired.
    "rag_api_key",
  ],
);

export function settingDefaults(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const def of SETTINGS) {
    out[def.key] =
      typeof def.default === "function" ? def.default() : def.default;
  }
  return out;
}

const SETTING_MAP: ReadonlyMap<string, SettingDef> = new Map(
  SETTINGS.map((s) => [s.key, s]),
);

const DECIMAL_KEY_PATTERN = /_usd(?:_(?:free|pro|ultra))?$|^usd_to_egp_rate$|^whatsapp_rate_usd_|^recording_cached_token_weight$/;
const PERCENT_LIMITS: Readonly<Record<string, { min: number; max: number }>> = {
  ai_daily_free_share_percent: { min: 1, max: 100 },
  understanding_auto_save_alert_percent: { min: 0, max: 100 },
  understanding_auto_save_stop_percent: { min: 0, max: 100 },
  market_gold_parity_tolerance_pct: { min: 0, max: 100 },
  market_fx_tolerance_pct: { min: 0, max: 100 },
};
const HOUR_KEYS: ReadonlySet<string> = new Set([
  "commitments_remind_hour_default",
  "memory_consolidation_hour",
  "whatsapp_report_hour",
]);
const STRICTLY_POSITIVE_KEYS: Readonly<Record<string, number>> = {
  usd_to_egp_rate: 1_000,
  capture_ai_daily_cost_cap_usd: 100_000,
  capture_ai_concurrency: 1_000,
  capture_ai_tokens_free: 2_000_000_000,
  whatsapp_report_daily_limit: 2_000_000_000,
};
const MAX_NUMERIC_SETTING = 2_000_000_000;

/**
 * Validates and normalizes a single system setting before saving.
 * Arabic-Indic and Persian digits are converted to Western digits for numeric settings;
 * unreadable numbers, negative numbers, out-of-range values, and invalid booleans are refused.
 */
export function validateSettingValue(
  key: string,
  rawValue: string,
): { ok: true; value: string } | { ok: false; message: string } {
  const def = SETTING_MAP.get(key);
  if (!def) return { ok: false, message: "إعداد غير معروف." };
  if (def.secret) return { ok: true, value: rawValue };

  const defaultValue = typeof def.default === "function" ? def.default() : def.default;

  if (defaultValue === "true" || defaultValue === "false") {
    const trimmed = rawValue.trim();
    if (trimmed === "true" || trimmed === "false") return { ok: true, value: trimmed };
    return { ok: false, message: "لازم تكون القيمة true أو false." };
  }

  const isOptionalDecimal = key.startsWith("whatsapp_rate_usd_");
  const isOptionalPositiveInt = key === "whatsapp_report_daily_limit";
  const isNumericDefault = /^\d+(\.\d+)?$/.test(defaultValue);
  if (!isNumericDefault && !isOptionalDecimal && !isOptionalPositiveInt) {
    return { ok: true, value: rawValue };
  }

  const normalized = westernDigits(rawValue).trim();
  if (normalized === "") {
    if (defaultValue === "") return { ok: true, value: "" };
    return { ok: false, message: "لازم تكتب رقم صالح، ماينفعش الإعداد ده يبقى فاضي." };
  }

  const allowDecimal = defaultValue.includes(".") || DECIMAL_KEY_PATTERN.test(key);
  const pattern = allowDecimal ? /^\d+(\.\d+)?$/ : /^\d+$/;
  if (!pattern.test(normalized)) {
    return {
      ok: false,
      message: allowDecimal
        ? "اكتب رقم صحيح موجب من غير رموز أو حروف."
        : "اكتب رقم صحيح (من غير كسور أو رموز أو حروف).",
    };
  }

  const num = Number(normalized);
  if (!Number.isFinite(num) || num < 0 || num > MAX_NUMERIC_SETTING) {
    return { ok: false, message: `اكتب رقم صحيح موجب لحد ${MAX_NUMERIC_SETTING}.` };
  }

  const percentRule = PERCENT_LIMITS[key];
  if (percentRule && (num < percentRule.min || num > percentRule.max)) {
    return { ok: false, message: `النسبة لازم تكون بين ${percentRule.min} و${percentRule.max}.` };
  }
  if (HOUR_KEYS.has(key) && (num < 0 || num > 23)) {
    return { ok: false, message: "الساعة لازم تكون بين 0 و23." };
  }
  const positiveMax = STRICTLY_POSITIVE_KEYS[key];
  if (positiveMax !== undefined && (num <= 0 || num > positiveMax)) {
    return { ok: false, message: `القيمة لازم تكون أكبر من 0 ولحد ${positiveMax}.` };
  }
  if (key === "recording_cached_token_weight" && (num < 0 || num > 1)) {
    return { ok: false, message: "النسبة لازم تكون بين 0 و1." };
  }
  if ((key === "ai_daily_cost_cap_usd" || key === "voice_daily_global_cost_cap_usd") && num > 100_000) {
    return { ok: false, message: "السقف لازم يكون بين 0 و100000 دولار." };
  }
  if (isOptionalDecimal && num > 100) {
    return { ok: false, message: "سعر الرسالة لازم يكون بين 0 و100 دولار." };
  }

  return { ok: true, value: normalized };
}

/** The dots the client sees in place of a secret. */
const MASK = "••••••••";

/**
 * Enough for an admin to confirm WHICH key is installed without the value leaving the
 * server. `getSettings` used to return every API key in cleartext to the browser, so
 * anyone who could open the admin page — or read its response from a proxy, a log, or a
 * cached devtools session — had the production Gemini key.
 */
export function maskSecretValue(value: string): string {
  if (!value) return "";
  return value.length <= 4 ? MASK : `${MASK}${value.slice(-4)}`;
}

/**
 * True when the client echoed back what we sent it.
 *
 * Without this, an admin who edits one unrelated field and saves would write the mask
 * over every API key on the system — turning a display fix into an outage.
 */
export function isMaskedValue(value: string): boolean {
  return typeof value === "string" && value.startsWith(MASK);
}

/** Applies the mask to a full settings map, leaving non-secrets untouched. */
export function maskSettingsForClient(
  config: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(config)) {
    out[key] = SECRET_KEYS.has(key) ? maskSecretValue(value) : value;
  }
  return out;
}
